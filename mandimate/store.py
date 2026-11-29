"""SQLite storage: open (draft) bill, confirmed bills, price memory, utterance log.

Quantities and money are stored as TEXT decimals, never floats. Days are
calendar days in India (Asia/Kolkata), which is what "today" means at a stall.
"""

from __future__ import annotations

import json
import sqlite3
import threading
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path

from mandimate.billing import Bill, Line, Rate, Unit

IST = timezone(timedelta(hours=5, minutes=30))

SCHEMA = """
CREATE TABLE IF NOT EXISTS bills (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    vendor_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('DRAFT', 'CONFIRMED', 'CANCELLED')),
    created_at TEXT NOT NULL,
    confirmed_at TEXT,
    day TEXT,
    payment_mode TEXT,
    total TEXT,
    payable TEXT,
    round_off TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS one_draft_per_vendor
    ON bills(vendor_id) WHERE status = 'DRAFT';
CREATE INDEX IF NOT EXISTS bills_by_day ON bills(vendor_id, day, status);

CREATE TABLE IF NOT EXISTS bill_lines (
    bill_id INTEGER NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    item TEXT NOT NULL,
    qty TEXT NOT NULL,
    unit TEXT NOT NULL,
    rate TEXT NOT NULL,
    rate_unit TEXT NOT NULL,
    rate_per_qty TEXT NOT NULL,
    rate_source TEXT NOT NULL,
    amount TEXT NOT NULL,
    PRIMARY KEY (bill_id, position)
);

CREATE TABLE IF NOT EXISTS prices (
    vendor_id TEXT NOT NULL,
    item TEXT NOT NULL,
    rate TEXT NOT NULL,
    rate_unit TEXT NOT NULL,
    rate_per_qty TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (vendor_id, item)
);

CREATE TABLE IF NOT EXISTS session (
    vendor_id TEXT PRIMARY KEY,
    state TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS utterances (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    vendor_id TEXT NOT NULL,
    at TEXT NOT NULL,
    text TEXT NOT NULL,
    intent TEXT NOT NULL,
    source TEXT NOT NULL,
    reply TEXT NOT NULL
);
"""


@dataclass
class SavedPrice:
    rate: Rate
    updated_at: datetime


@dataclass
class SavedBill:
    id: int
    status: str
    created_at: datetime
    confirmed_at: datetime | None
    payment_mode: str | None
    bill: Bill


class Store:
    def __init__(self, path: str | Path = ":memory:", clock: Callable[[], datetime] | None = None):
        self._conn = sqlite3.connect(str(path), check_same_thread=False, isolation_level=None)
        self._conn.row_factory = sqlite3.Row
        self._conn.execute("PRAGMA foreign_keys = ON")
        self._conn.executescript(SCHEMA)
        self._lock = threading.RLock()
        self.clock = clock or (lambda: datetime.now(IST))

    def now(self) -> datetime:
        return self.clock().astimezone(IST)

    def today(self) -> date:
        return self.now().date()

    @contextmanager
    def tx(self) -> Iterator[sqlite3.Connection]:
        with self._lock:
            self._conn.execute("BEGIN IMMEDIATE")
            try:
                yield self._conn
                self._conn.execute("COMMIT")
            except BaseException:
                self._conn.execute("ROLLBACK")
                raise

    # ------------------------------------------------------------- draft bill

    def load_draft(self, vendor: str) -> tuple[int | None, Bill]:
        row = self._conn.execute(
            "SELECT id FROM bills WHERE vendor_id = ? AND status = 'DRAFT'", (vendor,)
        ).fetchone()
        if row is None:
            return None, Bill()
        return row["id"], Bill(self._lines(row["id"]))

    def save_draft(self, vendor: str, bill: Bill) -> int | None:
        with self.tx() as c:
            row = c.execute(
                "SELECT id FROM bills WHERE vendor_id = ? AND status = 'DRAFT'", (vendor,)
            ).fetchone()
            if not bill.lines:
                if row is not None:
                    c.execute("DELETE FROM bills WHERE id = ?", (row["id"],))
                return None
            if row is None:
                bill_id = c.execute(
                    "INSERT INTO bills (vendor_id, status, created_at) VALUES (?, 'DRAFT', ?)",
                    (vendor, self.now().isoformat()),
                ).lastrowid
            else:
                bill_id = row["id"]
            self._write_lines(c, bill_id, bill)
            return bill_id

    def confirm_draft(self, vendor: str, payment_mode: str) -> SavedBill | None:
        with self.tx() as c:
            row = c.execute(
                "SELECT id FROM bills WHERE vendor_id = ? AND status = 'DRAFT'", (vendor,)
            ).fetchone()
            if row is None:
                return None
            bill = Bill(self._lines(row["id"]))
            now = self.now()
            c.execute(
                "UPDATE bills SET status = 'CONFIRMED', confirmed_at = ?, day = ?,"
                " payment_mode = ?, total = ?, payable = ?, round_off = ? WHERE id = ?",
                (
                    now.isoformat(),
                    now.date().isoformat(),
                    payment_mode,
                    str(bill.total),
                    str(bill.payable),
                    str(bill.round_off),
                    row["id"],
                ),
            )
            # remember what was actually charged (docs: price memory)
            for line in bill.lines:
                self._put_price(c, vendor, line.item, line.rate)
            return self.get_bill(row["id"])

    def cancel_draft(self, vendor: str) -> bool:
        with self.tx() as c:
            return (
                c.execute(
                    "DELETE FROM bills WHERE vendor_id = ? AND status = 'DRAFT'", (vendor,)
                ).rowcount
                > 0
            )

    # ------------------------------------------------------------- history

    def get_bill(self, bill_id: int) -> SavedBill | None:
        row = self._conn.execute("SELECT * FROM bills WHERE id = ?", (bill_id,)).fetchone()
        if row is None:
            return None
        return SavedBill(
            id=row["id"],
            status=row["status"],
            created_at=datetime.fromisoformat(row["created_at"]),
            confirmed_at=datetime.fromisoformat(row["confirmed_at"])
            if row["confirmed_at"]
            else None,
            payment_mode=row["payment_mode"],
            bill=Bill(self._lines(row["id"])),
        )

    def bills_on(self, vendor: str, day: date) -> list[SavedBill]:
        rows = self._conn.execute(
            "SELECT id FROM bills WHERE vendor_id = ? AND status = 'CONFIRMED' AND day = ?"
            " ORDER BY confirmed_at",
            (vendor, day.isoformat()),
        ).fetchall()
        return [b for r in rows if (b := self.get_bill(r["id"])) is not None]

    # ------------------------------------------------------------- prices

    def get_price(self, vendor: str, item: str) -> SavedPrice | None:
        row = self._conn.execute(
            "SELECT * FROM prices WHERE vendor_id = ? AND item = ?", (vendor, item)
        ).fetchone()
        if row is None:
            return None
        return SavedPrice(
            Rate(Decimal(row["rate"]), Unit(row["rate_unit"]), Decimal(row["rate_per_qty"])),
            datetime.fromisoformat(row["updated_at"]),
        )

    def set_price(self, vendor: str, item: str, rate: Rate) -> None:
        with self.tx() as c:
            self._put_price(c, vendor, item, rate)

    def prices(self, vendor: str) -> dict[str, SavedPrice]:
        rows = self._conn.execute(
            "SELECT item FROM prices WHERE vendor_id = ? ORDER BY item", (vendor,)
        ).fetchall()
        return {r["item"]: p for r in rows if (p := self.get_price(vendor, r["item"]))}

    def _put_price(self, c: sqlite3.Connection, vendor: str, item: str, rate: Rate) -> None:
        c.execute(
            "INSERT INTO prices (vendor_id, item, rate, rate_unit, rate_per_qty, updated_at)"
            " VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(vendor_id, item) DO UPDATE SET"
            " rate = excluded.rate, rate_unit = excluded.rate_unit,"
            " rate_per_qty = excluded.rate_per_qty, updated_at = excluded.updated_at",
            (
                vendor,
                item,
                str(rate.amount),
                rate.per_unit.value,
                str(rate.per_qty),
                self.now().isoformat(),
            ),
        )

    # ------------------------------------------------------------- session + log

    def get_session(self, vendor: str) -> dict:
        row = self._conn.execute(
            "SELECT state FROM session WHERE vendor_id = ?", (vendor,)
        ).fetchone()
        return json.loads(row["state"]) if row else {}

    def set_session(self, vendor: str, state: dict) -> None:
        with self.tx() as c:
            c.execute(
                "INSERT INTO session (vendor_id, state) VALUES (?, ?) ON CONFLICT(vendor_id)"
                " DO UPDATE SET state = excluded.state",
                (vendor, json.dumps(state)),
            )

    def log(self, vendor: str, text: str, intent: str, source: str, reply: str) -> None:
        with self.tx() as c:
            c.execute(
                "INSERT INTO utterances (vendor_id, at, text, intent, source, reply)"
                " VALUES (?, ?, ?, ?, ?, ?)",
                (vendor, self.now().isoformat(), text, intent, source, reply),
            )

    # ------------------------------------------------------------- internals

    def _lines(self, bill_id: int) -> list[Line]:
        rows = self._conn.execute(
            "SELECT * FROM bill_lines WHERE bill_id = ? ORDER BY position", (bill_id,)
        ).fetchall()
        return [
            Line(
                item=r["item"],
                qty=Decimal(r["qty"]),
                unit=Unit(r["unit"]),
                rate=Rate(Decimal(r["rate"]), Unit(r["rate_unit"]), Decimal(r["rate_per_qty"])),
                rate_source=r["rate_source"],
            )
            for r in rows
        ]

    def _write_lines(self, c: sqlite3.Connection, bill_id: int, bill: Bill) -> None:
        c.execute("DELETE FROM bill_lines WHERE bill_id = ?", (bill_id,))
        for pos, line in enumerate(bill.lines):
            c.execute(
                "INSERT INTO bill_lines (bill_id, position, item, qty, unit, rate, rate_unit,"
                " rate_per_qty, rate_source, amount) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    bill_id,
                    pos,
                    line.item,
                    str(line.qty),
                    line.unit.value,
                    str(line.rate.amount),
                    line.rate.per_unit.value,
                    str(line.rate.per_qty),
                    line.rate_source,
                    str(line.amount),
                ),
            )

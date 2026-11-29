"""The dialogue: one utterance in, one reply and the updated bill out.

Rules that keep it trustworthy at a busy stall:
- arithmetic only in mandimate.billing (Decimal);
- every reply says which price was used, and where it came from (spoken,
  remembered, or set earlier);
- a correction changes exactly what was named and says so;
- nothing is saved until the vendor confirms.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, timedelta
from decimal import Decimal
from typing import Any, Protocol

from mandimate import parser
from mandimate.billing import (
    Bill,
    BillingError,
    Line,
    Rate,
    Unit,
    convertible,
    describe_qty,
    fmt_money,
    fmt_qty,
    to_base,
)
from mandimate.store import Store
from mandimate.vocab import ITEMS_BY_KEY

PAYMENT_TE = {"cash": "నగదు", "upi": "యూపీఐ", "credit": "అప్పు"}
UNIT_TE = {
    Unit.KG: "కిలో",
    Unit.G: "గ్రాములు",
    Unit.PIECE: "",
    Unit.DOZEN: "డజను",
    Unit.BUNCH: "కట్టలు",
    Unit.L: "లీటర్",
    Unit.ML: "ఎంఎల్",
    Unit.PACKET: "ప్యాకెట్లు",
}


class Extractor(Protocol):
    """Optional second opinion (LLM) for utterances the rules cannot parse."""

    def extract(self, text: str, open_items: list[str]) -> parser.Command | None: ...


@dataclass
class Reply:
    intent: str
    en: str
    te: str
    lang: str
    ok: bool = True
    source: str = "rules"  # rules | llm
    bill: dict[str, Any] | None = None
    notes: list[str] = field(default_factory=list)
    query: dict[str, Any] | None = None
    awaiting_rate: list[dict[str, str]] = field(default_factory=list)
    saved_bill_id: int | None = None
    # what is read aloud: short at a busy stall; the screen shows everything
    short_en: str | None = None
    short_te: str | None = None

    @property
    def text(self) -> str:
        return self.te if self.lang == "te" else self.en

    def as_dict(self) -> dict[str, Any]:
        return {
            "intent": self.intent,
            "ok": self.ok,
            "lang": self.lang,
            "source": self.source,
            "reply": {"en": self.en, "te": self.te},
            "speak": {"en": self.short_en or self.en, "te": self.short_te or self.te},
            "bill": self.bill,
            "notes": self.notes,
            "query": self.query,
            "awaiting_rate": self.awaiting_rate,
            "saved_bill_id": self.saved_bill_id,
        }


def te_name(item: str) -> str:
    return ITEMS_BY_KEY[item].telugu if item in ITEMS_BY_KEY else item


def en_name(item: str) -> str:
    return ITEMS_BY_KEY[item].english if item in ITEMS_BY_KEY else item


_TE_FRACTIONS = {Decimal("0.5"): "అర", Decimal("0.25"): "పావు", Decimal("0.75"): "ముప్పావు"}


def te_qty(qty: Decimal, unit: Unit) -> str:
    """Spoken-style Telugu quantity: 'అర కిలో', '2 కిలోలు', '3 కట్టలు'."""
    word = UNIT_TE[unit]
    if unit is Unit.KG and qty in _TE_FRACTIONS:
        return f"{_TE_FRACTIONS[qty]} కిలో"
    if unit is Unit.KG and qty > 1:
        word = "కిలోలు"
    return f"{fmt_qty(qty)} {word}".strip()


def te_rate(rate: Rate) -> str:
    """'కిలో 35 రూపాయలు' — read aloud naturally, unlike '₹35/kg'."""
    if rate.per_unit in (Unit.KG, Unit.G):
        _, base = to_base(rate.per_qty, rate.per_unit)
        per_kg = rate.amount / base
        return f"కిలో {fmt_money(per_kg)} రూపాయలు"
    if rate.per_unit in (Unit.L, Unit.ML):
        _, base = to_base(rate.per_qty, rate.per_unit)
        return f"లీటర్ {fmt_money(rate.amount / base)} రూపాయలు"
    unit_word = {Unit.PIECE: "ఒక్కటి", Unit.DOZEN: "డజను", Unit.BUNCH: "కట్ట", Unit.PACKET: "ప్యాకెట్"}[
        rate.per_unit
    ]
    if rate.per_qty != 1:
        return f"{fmt_qty(rate.per_qty)} {UNIT_TE[rate.per_unit]} {fmt_money(rate.amount)} రూపాయలు"
    return f"{unit_word} {fmt_money(rate.amount)} రూపాయలు"


def te_bills(n: int) -> str:
    return f"{n} బిల్లు" if n == 1 else f"{n} బిల్లులు"


def plural(n: int, word: str) -> str:
    return f"{n} {word}" if n == 1 else f"{n} {word}s"


def serialize_bill(bill: Bill) -> dict[str, Any]:
    return {
        "lines": [
            {
                "item": line.item,
                "english": en_name(line.item),
                "telugu": te_name(line.item),
                "qty": fmt_qty(line.qty),
                "unit": line.unit.value,
                "qty_label": describe_qty(line.qty, line.unit),
                "rate": fmt_money(line.rate.amount),
                "rate_label": line.rate.label(),
                "rate_unit": line.rate.per_unit.value,
                "rate_per_qty": fmt_qty(line.rate.per_qty),
                "rate_source": line.rate_source,
                "amount": fmt_money(line.amount),
            }
            for line in bill.lines
        ],
        "total": fmt_money(bill.total),
        "payable": fmt_money(bill.payable),
        "round_off": fmt_money(bill.round_off),
        "warnings": bill.warnings(),
    }


def default_basis(unit: Unit) -> Unit:
    if unit in (Unit.KG, Unit.G):
        return Unit.KG
    return Unit.L if unit is Unit.ML else unit


class Assistant:
    def __init__(self, store: Store, extractor: Extractor | None = None):
        self.store = store
        self.extractor = extractor

    # ------------------------------------------------------------------ entry

    def handle(self, text: str, vendor: str = "demo") -> Reply:
        cmd = parser.parse(text)
        source = "rules"
        if cmd.intent == "unknown" and self.extractor is not None:
            _, draft = self.store.load_draft(vendor)
            llm_cmd = self.extractor.extract(text, [ln.item for ln in draft.lines])
            if llm_cmd is not None and llm_cmd.intent != "unknown":
                cmd, source = llm_cmd, "llm"
        reply = self._dispatch(cmd, vendor)
        reply.source = source
        if reply.bill is None:
            _, draft = self.store.load_draft(vendor)
            reply.bill = serialize_bill(draft) if draft.lines else None
        reply.awaiting_rate = self.store.get_session(vendor).get("awaiting_rate", [])
        self.store.log(vendor, text, reply.intent, source, reply.en)
        return reply

    def _dispatch(self, cmd: parser.Command, vendor: str) -> Reply:
        lang = cmd.lang
        if cmd.intent == "cancel":
            self.store.set_session(vendor, {})
            had = self.store.cancel_draft(vendor)
            return Reply(
                "cancel",
                "Bill cleared." if had else "There was no open bill.",
                "బిల్లు రద్దు చేశాను." if had else "తెరిచిన బిల్లు లేదు.",
                lang,
            )
        if cmd.intent == "confirm":
            return self._confirm(vendor, cmd.payment, lang)
        if cmd.intent == "query" and cmd.query is not None:
            return self._query(vendor, cmd.query, lang)
        if cmd.intent == "remove":
            return self._remove(vendor, cmd.removed, lang)
        if cmd.intent == "read_bill":
            return self._read_bill(vendor, lang)
        if cmd.intent == "price_only" and cmd.bare_price is not None:
            return self._answer_rate(vendor, cmd.bare_price, cmd.bare_price_unit, lang)
        if cmd.intent in ("order", "price_only") and cmd.lines:
            return self._order(vendor, cmd, lang)
        msg_en = " ".join(cmd.unresolved) or "Sorry, I could not understand that."
        return Reply(
            "unknown",
            msg_en + " Example: 'tomato 2 kilo, kilo 40'.",
            "క్షమించండి, అర్థం కాలేదు. ఉదాహరణ: 'టమాట రెండు కిలో, కిలో 40'.",
            lang,
            ok=False,
        )

    # ------------------------------------------------------------------ orders

    def _rate_for(self, line: parser.ParsedLine) -> Rate | None:
        if line.price is None:
            return None
        item = ITEMS_BY_KEY.get(line.item or "")
        qty_unit = line.unit or (item.default_unit if item else Unit.KG)
        if line.price_is_total:
            if line.qty is None:
                return None
            return Rate(line.price, qty_unit, line.qty)
        unit = line.price_unit or default_basis(qty_unit)
        return Rate(line.price, unit, line.price_per_qty)

    def _order(self, vendor: str, cmd: parser.Command, lang: str) -> Reply:
        _, draft = self.store.load_draft(vendor)
        session = self.store.get_session(vendor)
        awaiting: list[dict[str, str]] = session.get("awaiting_rate", [])
        en: list[str] = []
        te: list[str] = []
        notes: list[str] = list(cmd.unresolved)
        unclear = False

        for pl in cmd.lines:
            assert pl.item is not None
            item = ITEMS_BY_KEY[pl.item]
            rate = self._rate_for(pl)
            existing = draft.find(pl.item)

            if pl.qty is None:  # a price statement: "tomatoes are 35 per kilo today"
                if rate is None:
                    en.append(f"How much {item.english}, and at what rate?")
                    te.append(f"{item.telugu} ఎంత, ధర ఎంత?")
                    unclear = True
                    continue
                self.store.set_price(vendor, pl.item, rate)
                pending = next((a for a in awaiting if a["item"] == pl.item), None)
                if existing is None and pending is not None:
                    # "tomato 2" ... "what rate?" ... "tomato 40": complete the waiting line
                    waiting = Line(
                        pl.item, Decimal(pending["qty"]), Unit(pending["unit"]), rate, "spoken"
                    )
                    try:
                        amount = waiting.amount
                    except BillingError as exc:
                        notes.append(f"{item.english}: {exc}")
                        continue
                    draft.lines.append(waiting)
                    awaiting = [a for a in awaiting if a["item"] != pl.item]
                    en.append(
                        f"{item.english} {describe_qty(waiting.qty, waiting.unit)} at "
                        f"{rate.label()} = ₹{fmt_money(amount)}."
                    )
                    te.append(
                        f"{item.telugu} {te_qty(waiting.qty, waiting.unit)}, "
                        f"{te_rate(rate)}, {fmt_money(amount)} రూపాయలు."
                    )
                    continue
                if existing is not None:
                    if not convertible(existing.unit, rate.per_unit):
                        notes.append(
                            f"{item.english}: rate is per {rate.per_unit.value} but the "
                            f"bill has {existing.unit.value}; not changed"
                        )
                        continue
                    existing.rate, existing.rate_source = rate, "spoken"
                    en.append(
                        f"{item.english} rate is now {rate.label()}: ₹{fmt_money(existing.amount)}."
                    )
                    te.append(
                        f"{item.telugu} ధర {te_rate(rate)}, {fmt_money(existing.amount)} రూపాయలు."
                    )
                else:
                    en.append(f"Noted: {item.english} {rate.label()} today.")
                    te.append(f"{item.telugu} ఈరోజు ధర {te_rate(rate)}, గుర్తుంచుకున్నాను.")
                awaiting = [a for a in awaiting if a["item"] != pl.item]
                continue

            qty, unit = pl.qty, pl.unit or item.default_unit
            if existing is not None:
                # Naming an item that is on the bill ADDS to it ("tomato 1 kilo" again =
                # one more kilo); "change/cheyyi/only" sets it; "less/taggincu" reduces it.
                mode = "set" if cmd.correction else ("reduce" if cmd.reduce else "add")
                if mode != "set" and not convertible(unit, existing.unit):
                    mode = "set"
                if mode == "reduce":
                    _, cut_base = to_base(qty, unit)
                    _, one = to_base(Decimal("1"), existing.unit)
                    left = existing.qty - cut_base / one
                    if left <= 0:
                        draft.lines = [ln for ln in draft.lines if ln is not existing]
                        en.append(f"Removed {item.english}.")
                        te.append(f"{item.telugu} తీసేశాను.")
                        continue
                    existing.qty = left
                    verb_en, verb_te = "Reduced", "తగ్గించాను"
                elif mode == "add":
                    _, add_base = to_base(qty, unit)
                    _, one = to_base(Decimal("1"), existing.unit)
                    existing.qty = existing.qty + add_base / one
                    verb_en, verb_te = "Added", "కలిపాను"
                else:
                    existing.qty, existing.unit = qty, unit
                    verb_en, verb_te = "Changed", "మార్చాను"
                if rate is not None:
                    existing.rate, existing.rate_source = rate, "spoken"
                try:
                    amount = existing.amount
                except BillingError as exc:
                    notes.append(f"{item.english}: {exc}")
                    continue
                en.append(
                    f"{verb_en} {item.english}: {describe_qty(existing.qty, existing.unit)}"
                    f" at {existing.rate.label()} = ₹{fmt_money(amount)}."
                )
                te.append(
                    f"{item.telugu} {te_qty(existing.qty, existing.unit)} {verb_te}, "
                    f"{fmt_money(amount)} రూపాయలు."
                )
                continue

            if cmd.correction:
                notes.append(f"{item.english} was not on the bill, so I added it.")
            source = "spoken"
            if rate is None:
                saved = self.store.get_price(vendor, pl.item)
                if saved is not None and convertible(unit, saved.rate.per_unit):
                    rate, source = saved.rate, "memory"
                    when = (
                        "today"
                        if saved.updated_at.date() == self.store.today()
                        else f"on {saved.updated_at.date():%d %b}"
                    )
                    notes.append(f"Using the {item.english} price you set {when}: {rate.label()}.")
            if rate is None:
                awaiting = [a for a in awaiting if a["item"] != pl.item]
                awaiting.append({"item": pl.item, "qty": str(qty), "unit": unit.value})
                continue
            line = Line(pl.item, qty, unit, rate, source)
            try:
                amount = line.amount
            except BillingError as exc:
                notes.append(f"{item.english}: {exc}")
                continue
            draft.lines.append(line)
            awaiting = [a for a in awaiting if a["item"] != pl.item]
            memo = " (remembered price)" if source == "memory" else ""
            en.append(
                f"{item.english} {describe_qty(qty, unit)} at {rate.label()}{memo} = "
                f"₹{fmt_money(amount)}."
            )
            memo_te = " (గుర్తున్న ధర)" if source == "memory" else ""
            te.append(
                f"{item.telugu} {te_qty(qty, unit)}, {te_rate(rate)}{memo_te}, "
                f"{fmt_money(amount)} రూపాయలు."
            )

        self.store.save_draft(vendor, draft)
        self.store.set_session(vendor, {**session, "awaiting_rate": awaiting})
        reply = self._with_total(vendor, draft, en, te, notes, awaiting, lang, intent=cmd.intent)
        reply.ok = reply.ok and not unclear
        return reply

    def _answer_rate(
        self, vendor: str, price: Decimal, price_unit: Unit | None, lang: str
    ) -> Reply:
        session = self.store.get_session(vendor)
        awaiting = session.get("awaiting_rate", [])
        if not awaiting:
            return Reply(
                "unknown",
                f"₹{fmt_money(price)} for which vegetable?",
                f"{fmt_money(price)} రూపాయలు ఏ కూరగాయకు?",
                lang,
                ok=False,
            )
        first, rest = awaiting[0], awaiting[1:]
        unit = Unit(first["unit"])
        rate = Rate(price, price_unit or default_basis(unit))
        line = Line(first["item"], Decimal(first["qty"]), unit, rate, "spoken")
        _, draft = self.store.load_draft(vendor)
        try:
            amount = line.amount
        except BillingError as exc:
            return Reply(
                "order",
                f"{en_name(line.item)}: {exc}",
                f"{te_name(line.item)}: లోపం",
                lang,
                ok=False,
            )
        draft.lines.append(line)
        self.store.save_draft(vendor, draft)
        self.store.set_price(vendor, line.item, rate)
        self.store.set_session(vendor, {**session, "awaiting_rate": rest})
        en = [
            f"{en_name(line.item)} {describe_qty(line.qty, unit)} at {rate.label()} = "
            f"₹{fmt_money(amount)}."
        ]
        te = [f"{te_name(line.item)} {te_qty(line.qty, unit)}, {fmt_money(amount)} రూపాయలు."]
        return self._with_total(vendor, draft, en, te, [], rest, lang, intent="order")

    def _with_total(
        self,
        vendor: str,
        draft: Bill,
        en: list[str],
        te: list[str],
        notes: list[str],
        awaiting: list[dict[str, str]],
        lang: str,
        intent: str,
    ) -> Reply:
        if awaiting:
            ask = awaiting[0]
            en.append(f"What is the rate for {en_name(ask['item'])}?")
            te.append(f"{te_name(ask['item'])} ధర ఎంత?")
        if draft.lines:
            en.append(f"Total ₹{fmt_money(draft.payable)}.")
            te.append(f"మొత్తం {fmt_money(draft.payable)} రూపాయలు.")
        ok = bool(en) or not notes
        # Read aloud: one change + total, or just the total (and any question) for a
        # multi-item order the vendor can see on screen.
        detail = len(en) - (1 if draft.lines else 0) - (1 if awaiting else 0)
        short_en = short_te = None
        if detail > 1:
            tail = (1 if draft.lines else 0) + (1 if awaiting else 0)
            short_en, short_te = " ".join(en[-tail:]), " ".join(te[-tail:])
        return Reply(
            intent,
            " ".join(en) or "Nothing changed.",
            " ".join(te) or "ఏమీ మారలేదు.",
            lang,
            ok=ok,
            short_en=short_en,
            short_te=short_te,
            bill=serialize_bill(draft) if draft.lines else None,
            notes=notes + draft.warnings(),
        )

    def _remove(self, vendor: str, items: list[str], lang: str) -> Reply:
        _, draft = self.store.load_draft(vendor)
        removed = [i for i in items if draft.find(i)]
        draft.lines = [ln for ln in draft.lines if ln.item not in items]
        self.store.save_draft(vendor, draft)
        if not removed:
            return Reply("remove", "That item is not on the bill.", "అది బిల్లులో లేదు.", lang, ok=False)
        names_en = ", ".join(en_name(i) for i in removed)
        names_te = ", ".join(te_name(i) for i in removed)
        total_en = f" Total ₹{fmt_money(draft.payable)}." if draft.lines else " The bill is empty."
        total_te = f" మొత్తం {fmt_money(draft.payable)} రూపాయలు." if draft.lines else " బిల్లు ఖాళీ."
        return Reply(
            "remove", f"Removed {names_en}.{total_en}", f"{names_te} తీసేశాను.{total_te}", lang
        )

    def _read_bill(self, vendor: str, lang: str) -> Reply:
        _, draft = self.store.load_draft(vendor)
        if not draft.lines:
            return Reply("read_bill", "The bill is empty.", "బిల్లు ఖాళీ.", lang)
        en = [
            f"{en_name(ln.item)} {describe_qty(ln.qty, ln.unit)} ₹{fmt_money(ln.amount)}."
            for ln in draft.lines
        ]
        te = [
            f"{te_name(ln.item)} {te_qty(ln.qty, ln.unit)} {fmt_money(ln.amount)} రూపాయలు."
            for ln in draft.lines
        ]
        en.append(f"Total ₹{fmt_money(draft.payable)}.")
        te.append(f"మొత్తం {fmt_money(draft.payable)} రూపాయలు.")
        return Reply("read_bill", " ".join(en), " ".join(te), lang)

    # ------------------------------------------------------------------ confirm

    def _confirm(self, vendor: str, payment: str | None, lang: str) -> Reply:
        session = self.store.get_session(vendor)
        awaiting = session.get("awaiting_rate", [])
        if awaiting:
            names = ", ".join(en_name(a["item"]) for a in awaiting)
            return Reply(
                "confirm",
                f"I still need the rate for {names}.",
                f"{te_name(awaiting[0]['item'])} ధర ఇంకా చెప్పలేదు.",
                lang,
                ok=False,
            )
        mode = payment or "cash"
        saved = self.store.confirm_draft(vendor, mode)
        if saved is None:
            return Reply(
                "confirm", "There is no open bill to save.", "సేవ్ చేయడానికి బిల్లు లేదు.", lang, ok=False
            )
        self.store.set_session(vendor, {})
        note = (
            []
            if payment
            else ["Saved as a cash sale. Say 'UPI' or 'credit' to record another payment mode."]
        )
        bill = saved.bill
        return Reply(
            "confirm",
            f"Saved bill #{saved.id}: ₹{fmt_money(bill.payable)}, {mode}.",
            f"బిల్లు {saved.id} సేవ్ అయ్యింది: {fmt_money(bill.payable)} రూపాయలు, {PAYMENT_TE[mode]}.",
            lang,
            bill=serialize_bill(bill),
            notes=note,
            saved_bill_id=saved.id,
        )

    # ------------------------------------------------------------------ notebook

    def _query(self, vendor: str, q: parser.Query, lang: str) -> Reply:
        day = self.store.today() - (timedelta(days=1) if q.day == "yesterday" else timedelta())
        summary = sales_summary(self.store, vendor, day)
        day_en = "today" if q.day == "today" else "yesterday"
        day_te = "ఈరోజు" if q.day == "today" else "నిన్న"
        if summary["bills"] == 0:
            return Reply(
                "query",
                f"No sales saved {day_en} yet.",
                f"{day_te} అమ్మకాలు లేవు.",
                lang,
                query=summary,
            )
        if q.kind == "item" and q.item:
            row = summary["items"].get(q.item)
            if row is None:
                return Reply(
                    "query",
                    f"No {en_name(q.item)} sold {day_en}.",
                    f"{day_te} {te_name(q.item)} అమ్మలేదు.",
                    lang,
                    query=summary,
                )
            return Reply(
                "query",
                f"{day_en.capitalize()} you sold {row['qty_label']} of {en_name(q.item)} for "
                f"₹{row['amount']}.",
                f"{day_te} {te_name(q.item)} {row['qty_label']} అమ్మారు, {row['amount']} రూపాయలు.",
                lang,
                query=summary,
            )
        if q.kind == "bills":
            lines = [f"#{b['id']} ₹{b['payable']} ({b['payment_mode']})" for b in summary["list"]]
            return Reply(
                "query",
                f"{plural(summary['bills'], 'bill')} {day_en}: " + "; ".join(lines) + ".",
                f"{day_te} {te_bills(summary['bills'])}, మొత్తం {summary['total']} రూపాయలు.",
                lang,
                query=summary,
            )
        modes = ", ".join(f"{k} ₹{v}" for k, v in summary["by_payment"].items())
        return Reply(
            "query",
            f"{day_en.capitalize()}: {plural(summary['bills'], 'bill')}, total ₹{summary['total']} "
            f"({modes}).",
            f"{day_te} {te_bills(summary['bills'])}, మొత్తం {summary['total']} రూపాయలు.",
            lang,
            query=summary,
        )


def sales_summary(store: Store, vendor: str, day: date) -> dict[str, Any]:
    bills = store.bills_on(vendor, day)
    total = sum((b.bill.payable for b in bills), Decimal("0"))
    by_payment: dict[str, Decimal] = {}
    items: dict[str, dict[str, Decimal]] = {}
    for b in bills:
        by_payment[b.payment_mode or "cash"] = (
            by_payment.get(b.payment_mode or "cash", Decimal("0")) + b.bill.payable
        )
        for line in b.bill.lines:
            dimension, base = to_base(line.qty, line.unit)
            row = items.setdefault(line.item, {})
            row[dimension] = row.get(dimension, Decimal("0")) + base
            row["amount"] = row.get("amount", Decimal("0")) + line.amount

    def qty_label(row: dict[str, Decimal]) -> str:
        parts = []
        if "weight" in row:
            parts.append(f"{fmt_qty(row['weight'])} kg")
        if "count" in row:
            parts.append(f"{fmt_qty(row['count'])} pieces")
        if "bunch" in row:
            parts.append(f"{fmt_qty(row['bunch'])} bunches")
        if "volume" in row:
            parts.append(f"{fmt_qty(row['volume'])} L")
        if "packet" in row:
            parts.append(f"{fmt_qty(row['packet'])} packets")
        return " + ".join(parts)

    return {
        "day": day.isoformat(),
        "bills": len(bills),
        "total": fmt_money(total),
        "by_payment": {k: fmt_money(v) for k, v in sorted(by_payment.items())},
        "items": {
            k: {
                "english": en_name(k),
                "telugu": te_name(k),
                "qty_label": qty_label(v),
                "amount": fmt_money(v["amount"]),
            }
            for k, v in sorted(items.items(), key=lambda kv: -kv[1]["amount"])
        },
        "list": [
            {
                "id": b.id,
                "time": b.confirmed_at.strftime("%H:%M") if b.confirmed_at else "",
                "payable": fmt_money(b.bill.payable),
                "payment_mode": b.payment_mode,
                "bill": serialize_bill(b.bill),
            }
            for b in bills
        ],
    }

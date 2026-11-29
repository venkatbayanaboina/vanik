"""Deterministic billing engine.

The language layer (rules or LLM) only says WHAT was ordered: item, quantity,
unit, rate and the quantity the rate is quoted for. Every rupee on a bill is
computed here, with Decimal, never by a model.

Money: line amounts are exact to the paisa (ROUND_HALF_UP). The bill total is
the exact sum of the lines; the payable amount is rounded to the nearest rupee
and the difference is shown as round-off, as vendors settle in whole rupees.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from decimal import ROUND_HALF_UP, Decimal
from enum import StrEnum

PAISA = Decimal("0.01")
RUPEE = Decimal("1")

# Sanity limits for one line at a vegetable stall. Outside them we still bill,
# but warn: "200 kg" is more often a mis-heard "2 hundred grams" than a sale.
MAX_SANE_KG = Decimal("50")
MAX_SANE_COUNT = Decimal("200")
MAX_SANE_RATE = Decimal("2000")


class Unit(StrEnum):
    KG = "kg"
    G = "g"
    PIECE = "piece"
    DOZEN = "dozen"
    BUNCH = "bunch"
    L = "l"
    ML = "ml"
    PACKET = "packet"


# Units that can be converted into each other, with the size of one unit in
# the dimension's base (kg for weight, piece for count).
_DIMENSION: dict[Unit, tuple[str, Decimal]] = {
    Unit.KG: ("weight", Decimal("1")),
    Unit.G: ("weight", Decimal("0.001")),
    Unit.PIECE: ("count", Decimal("1")),
    Unit.DOZEN: ("count", Decimal("12")),
    Unit.BUNCH: ("bunch", Decimal("1")),
    Unit.L: ("volume", Decimal("1")),
    Unit.ML: ("volume", Decimal("0.001")),
    Unit.PACKET: ("packet", Decimal("1")),
}


class BillingError(ValueError):
    """A line that cannot be priced (incompatible units, zero quantity...)."""


def to_base(qty: Decimal, unit: Unit) -> tuple[str, Decimal]:
    dimension, size = _DIMENSION[unit]
    return dimension, qty * size


def convertible(a: Unit, b: Unit) -> bool:
    return _DIMENSION[a][0] == _DIMENSION[b][0]


@dataclass(frozen=True)
class Rate:
    """Price for `per_qty` `per_unit`, e.g. ₹40 per 1 kg, or ₹20 per 0.25 kg."""

    amount: Decimal
    per_unit: Unit
    per_qty: Decimal = Decimal("1")

    def label(self) -> str:
        unit = {Unit.G: "kg", Unit.ML: "L", Unit.L: "L"}.get(self.per_unit, self.per_unit.value)
        if self.per_unit in (Unit.G, Unit.ML):
            # ₹ per gram / ml is never how a shop talks: show per kg / litre
            per_base = self.amount / (self.per_qty * Decimal("0.001"))
            return f"₹{fmt_money(per_base)}/{unit}"
        if self.per_qty == 1:
            return f"₹{fmt_money(self.amount)}/{unit}"
        return f"₹{fmt_money(self.amount)} per {fmt_qty(self.per_qty)} {unit}"


@dataclass
class Line:
    item: str
    qty: Decimal
    unit: Unit
    rate: Rate
    rate_source: str = "spoken"  # spoken | memory | edited | llm

    @property
    def amount(self) -> Decimal:
        return line_amount(self.qty, self.unit, self.rate)

    def warnings(self) -> list[str]:
        out: list[str] = []
        dimension, base = to_base(self.qty, self.unit)
        if dimension in ("weight", "volume") and base > MAX_SANE_KG:
            out.append(f"{self.item}: {fmt_qty(base)} kg is unusually large, please check")
        if dimension not in ("weight", "volume") and base > MAX_SANE_COUNT:
            out.append(f"{self.item}: {fmt_qty(base)} is unusually many, please check")
        _, rate_base = to_base(self.rate.per_qty, self.rate.per_unit)
        per_base = self.rate.amount / rate_base
        if dimension == "weight" and per_base > MAX_SANE_RATE:
            out.append(f"{self.item}: ₹{fmt_money(per_base)}/kg is unusually high, please check")
        return out


def line_amount(qty: Decimal, unit: Unit, rate: Rate) -> Decimal:
    if qty <= 0:
        raise BillingError("quantity must be more than zero")
    if rate.amount < 0:
        raise BillingError("rate cannot be negative")
    if rate.per_qty <= 0:
        raise BillingError("rate must be quoted for a positive quantity")
    if not convertible(unit, rate.per_unit):
        raise BillingError(f"cannot price {unit.value} with a rate per {rate.per_unit.value}")
    _, qty_base = to_base(qty, unit)
    _, rate_base = to_base(rate.per_qty, rate.per_unit)
    return (qty_base / rate_base * rate.amount).quantize(PAISA, rounding=ROUND_HALF_UP)


@dataclass
class Bill:
    lines: list[Line] = field(default_factory=list)

    @property
    def total(self) -> Decimal:
        return sum((line.amount for line in self.lines), Decimal("0.00"))

    @property
    def payable(self) -> Decimal:
        return self.total.quantize(RUPEE, rounding=ROUND_HALF_UP)

    @property
    def round_off(self) -> Decimal:
        return (self.payable - self.total).quantize(PAISA)

    def find(self, item: str) -> Line | None:
        return next((line for line in self.lines if line.item == item), None)

    def warnings(self) -> list[str]:
        return [w for line in self.lines for w in line.warnings()]


def fmt_money(value: Decimal) -> str:
    """₹ amounts without trailing zeros: 60, 37.5, 12.25."""
    q = value.quantize(PAISA, rounding=ROUND_HALF_UP)
    text = f"{q:f}"
    return text.rstrip("0").rstrip(".") if "." in text else text


def fmt_qty(value: Decimal) -> str:
    text = f"{value.normalize():f}"
    return text.rstrip("0").rstrip(".") if "." in text else text


def describe_qty(qty: Decimal, unit: Unit) -> str:
    if unit in (Unit.G, Unit.KG, Unit.ML):
        return f"{fmt_qty(qty)} {unit.value}"
    if unit is Unit.L:
        return f"{fmt_qty(qty)} L"
    label = (
        unit.value
        if qty == 1
        else {"piece": "pieces", "dozen": "dozen", "bunch": "bunches", "packet": "packets"}[
            unit.value
        ]
    )
    return f"{fmt_qty(qty)} {label}"

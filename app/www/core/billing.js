// Deterministic billing engine: a line-by-line port of mandimate/billing.py.
// Line amounts are exact to the paisa (half up); the payable amount is the total
// rounded once to the rupee, with the round-off shown. The language layer never
// calculates.

import { F, Frac, ZERO } from "./frac.js";

export const Unit = Object.freeze({
  KG: "kg", G: "g", PIECE: "piece", DOZEN: "dozen", BUNCH: "bunch", L: "l", ML: "ml", PACKET: "packet",
});

const DIMENSION = {
  kg: ["weight", F(1)],
  g: ["weight", F("0.001")],
  piece: ["count", F(1)],
  dozen: ["count", F(12)],
  bunch: ["bunch", F(1)],
  l: ["volume", F(1)],
  ml: ["volume", F("0.001")],
  packet: ["packet", F(1)],
};

export const MAX_SANE_KG = F(50);
export const MAX_SANE_COUNT = F(200);
export const MAX_SANE_RATE = F(2000);

export class BillingError extends Error {}

export function toBase(qty, unit) {
  const [dimension, size] = DIMENSION[unit];
  return [dimension, qty.mul(size)];
}

export const convertible = (a, b) => DIMENSION[a][0] === DIMENSION[b][0];

export function fmtMoney(value) {
  return value.round(2).toString();
}

export function fmtQty(value) {
  return value.toString();
}

export function describeQty(qty, unit) {
  if (unit === Unit.G || unit === Unit.KG || unit === Unit.ML) return `${fmtQty(qty)} ${unit}`;
  if (unit === Unit.L) return `${fmtQty(qty)} L`;
  const label = qty.eq(1) ? unit : { piece: "pieces", dozen: "dozen", bunch: "bunches", packet: "packets" }[unit];
  return `${fmtQty(qty)} ${label}`;
}

export class Rate {
  /** Price `amount` for `perQty` `perUnit`, e.g. ₹40 per 1 kg or ₹20 per 0.25 kg. */
  constructor(amount, perUnit, perQty = F(1)) {
    this.amount = Frac.of(amount);
    this.perUnit = perUnit;
    this.perQty = Frac.of(perQty);
  }

  label() {
    const unit = { g: "kg", ml: "L", l: "L" }[this.perUnit] || this.perUnit;
    if (this.perUnit === Unit.G || this.perUnit === Unit.ML) {
      // ₹ per gram / ml is never how a shop talks: show per kg / litre
      const perBase = this.amount.div(this.perQty.mul(F("0.001")));
      return `₹${fmtMoney(perBase)}/${unit}`;
    }
    if (this.perQty.eq(1)) return `₹${fmtMoney(this.amount)}/${unit}`;
    return `₹${fmtMoney(this.amount)} per ${fmtQty(this.perQty)} ${unit}`;
  }

  toJSON() {
    return { amount: this.amount.toString(), perUnit: this.perUnit, perQty: this.perQty.toString() };
  }

  static fromJSON(j) {
    return new Rate(F(j.amount), j.perUnit, F(j.perQty));
  }
}

export function lineAmount(qty, unit, rate) {
  if (qty.lte(0)) throw new BillingError("quantity must be more than zero");
  if (rate.amount.isNeg()) throw new BillingError("rate cannot be negative");
  if (rate.perQty.lte(0)) throw new BillingError("rate must be quoted for a positive quantity");
  if (!convertible(unit, rate.perUnit)) {
    throw new BillingError(`cannot price ${unit} with a rate per ${rate.perUnit}`);
  }
  const [, qtyBase] = toBase(qty, unit);
  const [, rateBase] = toBase(rate.perQty, rate.perUnit);
  return qtyBase.div(rateBase).mul(rate.amount).round(2);
}

export class Line {
  constructor(item, qty, unit, rate, rateSource = "spoken") {
    this.item = item;
    this.qty = Frac.of(qty);
    this.unit = unit;
    this.rate = rate;
    this.rateSource = rateSource; // spoken | memory | edited | llm
  }

  get amount() {
    return lineAmount(this.qty, this.unit, this.rate);
  }

  warnings() {
    const out = [];
    const [dimension, base] = toBase(this.qty, this.unit);
    if ((dimension === "weight" || dimension === "volume") && base.gt(MAX_SANE_KG)) {
      out.push(`${this.item}: ${fmtQty(base)} kg is unusually large, please check`);
    }
    if (dimension !== "weight" && dimension !== "volume" && base.gt(MAX_SANE_COUNT)) {
      out.push(`${this.item}: ${fmtQty(base)} is unusually many, please check`);
    }
    const [, rateBase] = toBase(this.rate.perQty, this.rate.perUnit);
    const perBase = this.rate.amount.div(rateBase);
    if (dimension === "weight" && perBase.gt(MAX_SANE_RATE)) {
      out.push(`${this.item}: ₹${fmtMoney(perBase)}/kg is unusually high, please check`);
    }
    return out;
  }

  toJSON() {
    return { item: this.item, qty: this.qty.toString(), unit: this.unit, rate: this.rate.toJSON(),
             rateSource: this.rateSource };
  }

  static fromJSON(j) {
    return new Line(j.item, F(j.qty), j.unit, Rate.fromJSON(j.rate), j.rateSource);
  }
}

export class Bill {
  /** discount: null, {kind: "amount", value} (rupees) or {kind: "percent", value}. */
  constructor(lines = [], discount = null) {
    this.lines = lines;
    this.discount = discount;
  }

  get total() {
    return this.lines.reduce((sum, line) => sum.add(line.amount), ZERO);
  }

  /** The discount in rupees (to the paisa), never more than the total. */
  get discountAmount() {
    if (!this.discount) return ZERO;
    const value = Frac.of(this.discount.value);
    const amount = this.discount.kind === "percent" ? this.total.mul(value).div(100).round(2) : value;
    return amount.gt(this.total) ? this.total : amount;
  }

  get payable() {
    return this.total.sub(this.discountAmount).round(0);
  }

  get roundOff() {
    return this.payable.sub(this.total.sub(this.discountAmount)).round(2);
  }

  discountJSON() {
    return this.discount ? { kind: this.discount.kind, value: Frac.of(this.discount.value).toString() } : null;
  }

  static discountFrom(j) {
    return j ? { kind: j.kind === "percent" ? "percent" : "amount", value: F(j.value) } : null;
  }

  find(item) {
    return this.lines.find((line) => line.item === item) || null;
  }

  warnings() {
    return this.lines.flatMap((line) => line.warnings());
  }
}

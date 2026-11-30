// On-device notebook: the same data as mandimate/store.py (open bill, confirmed
// bills, price memory, session, utterance log), kept as JSON in the phone's
// local storage. Quantities and money are decimal strings, never floats.
// "Today" is the calendar day in India (IST, UTC+5:30), as at the stall.

import { Bill, Line, Rate, toBase } from "./billing.js";
import { F, ZERO } from "./frac.js";

const IST_MS = 5.5 * 3600 * 1000;
const MAX_LOG = 150;

export const istDate = (d) => new Date(d.getTime() + IST_MS).toISOString().slice(0, 10);
export const istTime = (d) => new Date(d.getTime() + IST_MS).toISOString().slice(11, 16);

export function addDays(isoDay, n) {
  const d = new Date(`${isoDay}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------- names in two scripts
// "రమేష్" and "Ramesh" are the same customer: both reduce to the consonant
// skeleton "rms". Used only when the exact name is not found, and only when
// exactly one customer matches.
const TE_CONS = { "క": "k", "ఖ": "kh", "గ": "g", "ఘ": "gh", "ఙ": "n", "చ": "ch", "ఛ": "ch", "జ": "j", "ఝ": "jh", "ఞ": "n",
  "ట": "t", "ఠ": "th", "డ": "d", "ఢ": "dh", "ణ": "n", "త": "t", "థ": "th", "ద": "d", "ధ": "dh", "న": "n", "ప": "p",
  "ఫ": "ph", "బ": "b", "భ": "bh", "మ": "m", "య": "y", "ర": "r", "ఱ": "r", "ల": "l", "ళ": "l", "వ": "v", "శ": "sh",
  "ష": "sh", "స": "s", "హ": "h" };
const TE_VOW = { "అ": "a", "ఆ": "aa", "ఇ": "i", "ఈ": "ii", "ఉ": "u", "ఊ": "uu", "ఋ": "ru", "ఎ": "e", "ఏ": "e", "ఐ": "ai",
  "ఒ": "o", "ఓ": "o", "ఔ": "au", "ా": "aa", "ి": "i", "ీ": "ii", "ు": "u", "ూ": "uu", "ృ": "ru", "ె": "e", "ే": "e",
  "ై": "ai", "ొ": "o", "ో": "o", "ౌ": "au", "ం": "m", "ః": "h", "్": "" };
export function nameSkeleton(name) {
  let latin = "";
  for (const ch of String(name || "").normalize("NFC").toLowerCase()) {
    if (TE_CONS[ch]) latin += TE_CONS[ch];
    else if (ch in TE_VOW) latin += TE_VOW[ch];
    else latin += ch;
  }
  return latin.replace(/[^a-z]/g, "").replace(/w/g, "v").replace(/z/g, "j").replace(/[aeiouh]/g, "")
    .replace(/m(?=[kgcjtd])/g, "n").replace(/(.)\1+/g, "$1"); // ం before క/గ/చ/జ/ట/డ sounds as n
}

/** In-memory stand-in for localStorage (tests, or when storage is blocked). */
export class MemoryStorage {
  constructor() { this.map = new Map(); }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null; }
  setItem(k, v) { this.map.set(k, String(v)); }
  removeItem(k) { this.map.delete(k); }
}

export class StoreError extends Error {
  constructor(message, code = "store") { super(message); this.code = code; }
}

const empty = () => ({ version: 1, nextBillId: 1, draft: null, bills: [], prices: {}, session: {}, log: [] });

export class Store {
  constructor(storage = new MemoryStorage(), clock = () => new Date()) {
    this.storage = storage;
    this.clock = clock;
  }

  now() { return this.clock(); }
  today() { return istDate(this.now()); }

  _key(vendor) { return `mandimate:v1:${vendor}`; }

  _read(vendor) {
    const key = this._key(vendor);
    let raw;
    try { raw = this.storage.getItem(key); } catch { return empty(); }
    if (!raw) return empty();
    // parsing months of bills on every call is slow on a cheap phone: keep the last one parsed
    if (this._cache?.key === key && this._cache.raw === raw) return this._cache.data;
    let data;
    try { data = JSON.parse(raw); } catch {
      // never turn damaged data into an empty notebook and save over it: keep a copy, stop writing
      if (!this.damaged) {
        this.damaged = true;
        try { this.storage.setItem(`${key}:damaged-${Date.now()}`, raw); } catch { /* storage full */ }
      }
      return empty();
    }
    // a backup or an older version may lack some parts: start those empty
    data = data && typeof data === "object" ? { ...empty(), ...data } : empty();
    this._cache = { key, raw, data };
    return data;
  }

  _write(vendor, data) {
    if (this.damaged) throw new StoreError("The saved data is damaged. Nothing was changed. Restore a backup in Settings → Data.");
    const key = this._key(vendor);
    const raw = JSON.stringify(data);
    try {
      this.storage.setItem(key, raw);
    } catch (e) {
      this._cache = null;
      if (e && (e.name === "QuotaExceededError" || /quota/i.test(String(e.message)))) {
        throw new StoreError("The app's storage on this phone is full. Save a backup (Settings → Data), then clear old data.", "full");
      }
      throw e;
    }
    this._cache = { key, raw, data };
  }

  // ------------------------------------------------------------- draft bill

  loadDraft(vendor) {
    const d = this._read(vendor).draft;
    return d ? new Bill(d.lines.map(Line.fromJSON), Bill.discountFrom(d.discount)) : new Bill();
  }

  saveDraft(vendor, bill) {
    const data = this._read(vendor);
    if (!bill.lines.length) {
      data.draft = null;
    } else {
      data.draft = {
        createdAt: data.draft?.createdAt || this.now().toISOString(),
        lines: bill.lines.map((l) => l.toJSON()),
        discount: bill.discountJSON(),
      };
    }
    this._write(vendor, data);
  }

  /**
   * Saves the open bill. `payments` is [{mode, amount}] in rupees (strings) and must
   * add up to the payable amount (the assistant makes sure); a single mode string
   * still works and means "all of it". Credit needs a customer: it goes on their
   * account in the ledger.
   */
  confirmDraft(vendor, payments, customerId = null) {
    const data = this._read(vendor);
    if (!data.draft) return null;
    const bill = new Bill(data.draft.lines.map(Line.fromJSON), Bill.discountFrom(data.draft.discount));
    const now = this.now();
    if (typeof payments === "string") payments = [{ mode: payments, amount: bill.payable.toString() }];
    payments = payments.filter((p) => F(p.amount).gt(0));
    if (!payments.length) payments = [{ mode: "cash", amount: bill.payable.toString() }];
    const modes = [...new Set(payments.map((p) => p.mode))];
    const id = data.nextBillId++;
    const saved = {
      id,
      status: "CONFIRMED",
      createdAt: data.draft.createdAt,
      confirmedAt: now.toISOString(),
      day: istDate(now),
      paymentMode: modes.length === 1 ? modes[0] : "split",
      payments,
      customerId,
      lines: data.draft.lines,
      discount: data.draft.discount || null,
      total: bill.total.toString(),
      payable: bill.payable.toString(),
      roundOff: bill.roundOff.toString(),
    };
    data.bills.push(saved);
    const credit = payments.filter((p) => p.mode === "credit").reduce((a, p) => a.add(F(p.amount)), ZERO);
    if (customerId && credit.gt(0)) {
      (data.ledger ||= []).push({ at: now.toISOString(), customerId, kind: "credit", amount: credit.toString(), billId: id });
    }
    data.draft = null;
    // remember what was actually charged; cost and stock from the stock book
    saved.costs = bill.lines.map((line) => {
      // a lump-sum line's amount is not a price to remember
      if (line.item !== "goods") data.prices[line.item] = { rate: line.rate.toJSON(), updatedAt: now.toISOString() };
      const [dimension, base] = toBase(line.qty, line.unit);
      const st = (data.stock ||= {})[line.item];
      if (!st || st.dimension !== dimension) return null;
      st.qty = F(st.qty).sub(base).toString();
      return st.cost != null ? F(st.cost).mul(base).round(2).toString() : null;
    });
    this._write(vendor, data);
    return this._saved(saved);
  }

  cancelDraft(vendor) {
    const data = this._read(vendor);
    const had = Boolean(data.draft);
    data.draft = null;
    this._write(vendor, data);
    return had;
  }

  // ------------------------------------------------------------- history

  _saved(b) {
    const bill = new Bill(b.lines.map(Line.fromJSON), Bill.discountFrom(b.discount));
    return { id: b.id, status: b.status, confirmedAt: new Date(b.confirmedAt), day: b.day,
             paymentMode: b.paymentMode, customerId: b.customerId || null,
             payments: b.payments || [{ mode: b.paymentMode || "cash", amount: bill.payable.toString() }],
             bill };
  }

  recentBills(vendor, limit = 50) {
    return this._read(vendor).bills.filter((b) => b.status === "CONFIRMED")
      .slice(-limit).reverse().map((b) => this._saved(b));
  }

  /**
   * Cancels a saved bill (wrong customer, wrong amount): it leaves sales and reports, its
   * credit is taken off the customer's account and its stock goes back. Kept, marked VOIDED.
   */
  voidBill(vendor, id) {
    const data = this._read(vendor);
    const b = data.bills.find((x) => x.id === id && x.status === "CONFIRMED");
    if (!b) return null;
    const now = this.now();
    b.status = "VOIDED";
    b.voidedAt = now.toISOString();
    for (const e of (data.ledger || []).filter((x) => x.billId === id && x.kind === "credit")) {
      data.ledger.push({ at: now.toISOString(), customerId: e.customerId, kind: "void", amount: e.amount, billId: id });
    }
    for (const l of b.lines.map(Line.fromJSON)) {
      const [dimension, base] = toBase(l.qty, l.unit);
      const st = (data.stock || {})[l.item];
      if (st && st.dimension === dimension) st.qty = F(st.qty).add(base).toString();
    }
    this._write(vendor, data);
    return this._saved(b);
  }

  getBill(vendor, id) {
    const b = this._read(vendor).bills.find((x) => x.id === id);
    return b ? this._saved(b) : null;
  }

  billsOn(vendor, day) {
    return this._read(vendor).bills
      .filter((b) => b.status === "CONFIRMED" && b.day === day)
      .sort((a, b) => a.confirmedAt.localeCompare(b.confirmedAt))
      .map((b) => this._saved(b));
  }

  // ------------------------------------------------------------- prices

  getPrice(vendor, item) {
    const p = this._read(vendor).prices[item];
    return p ? { rate: Rate.fromJSON(p.rate), updatedAt: new Date(p.updatedAt) } : null;
  }

  setPrice(vendor, item, rate) {
    const data = this._read(vendor);
    data.prices[item] = { rate: rate.toJSON(), updatedAt: this.now().toISOString() };
    this._write(vendor, data);
  }

  prices(vendor) {
    const out = {};
    const data = this._read(vendor);
    for (const item of Object.keys(data.prices).sort()) out[item] = this.getPrice(vendor, item);
    return out;
  }

  // ------------------------------------------------------------- stock + cost

  /** {item: {qty, dimension, cost (₹ per base unit: kg / L / piece / bunch / packet), low}} */
  stock(vendor) { return this._read(vendor).stock || {}; }

  /**
   * Goods coming in. qty/unit as bought; total = what was paid for all of it.
   * Average cost is kept per base unit (moving average). A supplier on credit
   * gets the amount on their account.
   */
  purchase(vendor, { item, qty, unit, total, supplierId = null, credit = false, mode = "cash" }) {
    const data = this._read(vendor);
    const [dimension, base] = toBase(F(qty), unit);
    const st = ((data.stock ||= {})[item] ||= { qty: "0", dimension, cost: null, low: null });
    if (st.dimension !== dimension) Object.assign(st, { qty: "0", dimension, cost: null });
    const have = F(st.qty).gt(0) ? F(st.qty) : ZERO;
    if (total != null && base.gt(0)) {
      const unitCost = F(total).div(base);
      st.cost = (st.cost == null || have.eq(0) ? unitCost : have.mul(F(st.cost)).add(F(total)).div(have.add(base))).round(4).toString();
    }
    st.qty = F(st.qty).add(base).toString();
    const now = this.now();
    const entry = { id: (data.nextPurchaseId = (data.nextPurchaseId || 0) + 1), at: now.toISOString(), day: istDate(now),
      item, qty: F(qty).toString(), unit, total: total != null ? F(total).toString() : null,
      supplierId, paid: credit ? "credit" : mode };
    (data.purchases ||= []).push(entry);
    if (supplierId && credit && total != null) {
      (data.ledger ||= []).push({ at: now.toISOString(), customerId: supplierId, kind: "purchase", amount: F(total).toString(), purchaseId: entry.id });
    }
    this._write(vendor, data);
    return entry;
  }

  /** Set stock by counting, and/or the cost price per base unit, and/or the low-stock level. */
  setStock(vendor, item, { qty, unit, cost, low } = {}) {
    const data = this._read(vendor);
    const dimension = unit ? toBase(F(1), unit)[0] : data.stock?.[item]?.dimension;
    if (!dimension) throw new Error("unit needed");
    const st = ((data.stock ||= {})[item] ||= { qty: "0", dimension, cost: null, low: null });
    if (qty != null) st.qty = toBase(F(qty), unit)[1].toString();
    if (cost != null) st.cost = cost === "" ? null : F(cost).div(toBase(F(1), unit)[1]).toString(); // ₹ per base unit
    if (low != null) st.low = low === "" ? null : toBase(F(low), unit)[1].toString();
    this._write(vendor, data);
    return st;
  }

  purchases(vendor) { return this._read(vendor).purchases || []; }

  // ------------------------------------------------------------- expenses + day close

  addExpense(vendor, { amount, category = "other", note = "", mode = "cash" }) {
    const data = this._read(vendor);
    const now = this.now();
    const e = { id: (data.nextExpenseId = (data.nextExpenseId || 0) + 1), at: now.toISOString(), day: istDate(now),
      amount: F(amount).toString(), category, note, mode };
    (data.expenses ||= []).push(e);
    this._write(vendor, data);
    return e;
  }

  expenses(vendor) { return this._read(vendor).expenses || []; }

  deleteExpense(vendor, id) {
    const data = this._read(vendor);
    data.expenses = (data.expenses || []).filter((e) => e.id !== id);
    this._write(vendor, data);
  }

  /** Money paid to a supplier against what we owe them. */
  payOut(vendor, supplierId, amount, mode = "cash") {
    const data = this._read(vendor);
    const now = this.now();
    (data.ledger ||= []).push({ at: now.toISOString(), customerId: supplierId, kind: "paid_out", amount: F(amount).toString(), mode });
    this._write(vendor, data);
  }

  dayClose(vendor, day) { return (this._read(vendor).dayClose || {})[day] || null; }

  saveDayClose(vendor, day, fields) {
    const data = this._read(vendor);
    data.dayClose ||= {};
    data.dayClose[day] = { ...(data.dayClose[day] || {}), ...fields, at: this.now().toISOString() };
    this._write(vendor, data);
    return data.dayClose[day];
  }

  /** Every saved bill (raw), for reports. */
  allBills(vendor) { return this._read(vendor).bills.filter((b) => b.status === "CONFIRMED"); }

  // ------------------------------------------------------------- customers + credit

  customers(vendor) { return Object.values(this._read(vendor).customers || {}); }

  getCustomer(vendor, id) { return (this._read(vendor).customers || {})[id] || null; }

  /** The customer with this name (any case, any spacing), created if new. */
  customerByName(vendor, name, create = true, kind = "customer") {
    const clean = String(name || "").normalize("NFC").replace(/\s+/g, " ").trim();
    if (!clean) return null;
    const key = clean.toLowerCase();
    const data = this._read(vendor);
    data.customers ||= {};
    const found = Object.values(data.customers).find((c) =>
      c.name.toLowerCase() === key || (c.aliases || []).some((a) => a.toLowerCase() === key));
    if (!found) {
      const skel = nameSkeleton(clean);
      const alike = skel.length >= 2 ? Object.values(data.customers).filter((c) => (c.kind || "customer") === kind
        && [c.name, ...(c.aliases || [])].some((n) => nameSkeleton(n) === skel)) : [];
      if (alike.length === 1) {
        const c = alike[0];
        if (!(c.aliases || []).includes(clean)) { (c.aliases ||= []).push(clean); this._write(vendor, data); }
        return c;
      }
    }
    if (found || !create) return found || null;
    const id = `c${(data.nextCustomerId ||= 1)}`;
    data.nextCustomerId += 1;
    data.customers[id] = { id, name: clean, phone: "", aliases: [], kind, createdAt: this.now().toISOString() };
    this._write(vendor, data);
    return data.customers[id];
  }

  updateCustomer(vendor, id, fields) {
    const data = this._read(vendor);
    const c = (data.customers || {})[id];
    if (!c) return null;
    Object.assign(c, fields);
    this._write(vendor, data);
    return c;
  }

  /** Money a customer paid back towards their credit. */
  recordPayment(vendor, customerId, amount, mode = "cash") {
    const data = this._read(vendor);
    const entry = { at: this.now().toISOString(), customerId, kind: "payment", amount: F(amount).toString(), mode };
    (data.ledger ||= []).push(entry);
    this._write(vendor, data);
    return entry;
  }

  ledger(vendor, customerId = null) {
    return (this._read(vendor).ledger || []).filter((e) => !customerId || e.customerId === customerId);
  }

  /** What the customer still owes: credit given minus payments received. */
  balance(vendor, customerId) {
    return this.ledger(vendor, customerId).reduce(
      (sum, e) => (e.kind === "credit" || e.kind === "purchase" ? sum.add(F(e.amount)) : sum.sub(F(e.amount))), ZERO);
  }

  /** Everyone who owes something, largest first. */
  dues(vendor) {
    return this.customers(vendor).filter((c) => (c.kind || "customer") === "customer")
      .map((c) => ({ customer: c, balance: this.balance(vendor, c.id) }))
      .filter((d) => !d.balance.eq(0))
      .sort((a, b) => b.balance.cmp(a.balance));
  }

  // ------------------------------------------------------------- settings

  settings(vendor) { return this._read(vendor).settings || {}; }

  saveSettings(vendor, fields) {
    const data = this._read(vendor);
    data.settings = { ...(data.settings || {}), ...fields };
    this._write(vendor, data);
    return data.settings;
  }

  /** Replaces everything with a backup made by exportAll(). */
  importAll(vendor, data) {
    const ok = data && typeof data === "object" && Array.isArray(data.bills)
      && data.bills.every((b) => b && typeof b === "object" && b.id != null && Array.isArray(b.lines || []) && (b.status !== "CONFIRMED" || Array.isArray(b.lines)));
    if (!ok) throw new Error("not a MandiMate backup");
    // the data before the restore is kept once, in case the wrong file was chosen
    try { const before = this.storage.getItem(this._key(vendor)); if (before) this.storage.setItem(`${this._key(vendor)}:pre-restore`, before); } catch { /* full */ }
    this.damaged = false;
    this._write(vendor, { ...empty(), ...data });
  }

  eraseAll(vendor) { this._cache = null; this.damaged = false; this.storage.removeItem(this._key(vendor)); }

  // ------------------------------------------------------------- vendor's vegetables

  /** New vegetables and extra names the vendor added (see parser.setCustomItems). */
  customItems(vendor) { return this._read(vendor).items || []; }

  setCustomItems(vendor, list) {
    const data = this._read(vendor);
    data.items = list;
    this._write(vendor, data);
  }

  // ------------------------------------------------------------- session + log

  getSession(vendor) { return this._read(vendor).session || {}; }

  setSession(vendor, state) {
    const data = this._read(vendor);
    data.session = state;
    this._write(vendor, data);
  }

  log(vendor, text, intent, source, reply) {
    const data = this._read(vendor);
    data.log.push({ at: this.now().toISOString(), text, intent, source, reply });
    if (data.log.length > MAX_LOG) data.log = data.log.slice(-MAX_LOG);
    this._write(vendor, data);
  }

  /** Everything, for backup/export from the app. */
  exportAll(vendor) { return this._read(vendor); }
}

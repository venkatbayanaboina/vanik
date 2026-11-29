// On-device notebook: the same data as mandimate/store.py (open bill, confirmed
// bills, price memory, session, utterance log), kept as JSON in the phone's
// local storage. Quantities and money are decimal strings, never floats.
// "Today" is the calendar day in India (IST, UTC+5:30), as at the stall.

import { Bill, Line, Rate } from "./billing.js";
import { F, ZERO } from "./frac.js";

const IST_MS = 5.5 * 3600 * 1000;
const MAX_LOG = 500;

export const istDate = (d) => new Date(d.getTime() + IST_MS).toISOString().slice(0, 10);
export const istTime = (d) => new Date(d.getTime() + IST_MS).toISOString().slice(11, 16);

export function addDays(isoDay, n) {
  const d = new Date(`${isoDay}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** In-memory stand-in for localStorage (tests, or when storage is blocked). */
export class MemoryStorage {
  constructor() { this.map = new Map(); }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null; }
  setItem(k, v) { this.map.set(k, String(v)); }
  removeItem(k) { this.map.delete(k); }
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
    try {
      const raw = this.storage.getItem(this._key(vendor));
      return raw ? JSON.parse(raw) : empty();
    } catch {
      return empty();
    }
  }

  _write(vendor, data) {
    this.storage.setItem(this._key(vendor), JSON.stringify(data));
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
    // remember what was actually charged
    for (const line of bill.lines) {
      data.prices[line.item] = { rate: line.rate.toJSON(), updatedAt: now.toISOString() };
    }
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

  // ------------------------------------------------------------- customers + credit

  customers(vendor) { return Object.values(this._read(vendor).customers || {}); }

  getCustomer(vendor, id) { return (this._read(vendor).customers || {})[id] || null; }

  /** The customer with this name (any case, any spacing), created if new. */
  customerByName(vendor, name, create = true) {
    const clean = String(name || "").normalize("NFC").replace(/\s+/g, " ").trim();
    if (!clean) return null;
    const key = clean.toLowerCase();
    const data = this._read(vendor);
    data.customers ||= {};
    const found = Object.values(data.customers).find((c) =>
      c.name.toLowerCase() === key || (c.aliases || []).some((a) => a.toLowerCase() === key));
    if (found || !create) return found || null;
    const id = `c${(data.nextCustomerId ||= 1)}`;
    data.nextCustomerId += 1;
    data.customers[id] = { id, name: clean, phone: "", aliases: [], createdAt: this.now().toISOString() };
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
      (sum, e) => (e.kind === "credit" ? sum.add(F(e.amount)) : sum.sub(F(e.amount))), ZERO);
  }

  /** Everyone who owes something, largest first. */
  dues(vendor) {
    return this.customers(vendor)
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
    if (!data || typeof data !== "object" || !Array.isArray(data.bills)) throw new Error("not a MandiMate backup");
    this._write(vendor, { ...empty(), ...data });
  }

  eraseAll(vendor) { this.storage.removeItem(this._key(vendor)); }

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

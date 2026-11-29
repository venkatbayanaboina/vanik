// On-device notebook: the same data as mandimate/store.py (open bill, confirmed
// bills, price memory, session, utterance log), kept as JSON in the phone's
// local storage. Quantities and money are decimal strings, never floats.
// "Today" is the calendar day in India (IST, UTC+5:30), as at the stall.

import { Bill, Line, Rate } from "./billing.js";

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
    return d ? new Bill(d.lines.map(Line.fromJSON)) : new Bill();
  }

  saveDraft(vendor, bill) {
    const data = this._read(vendor);
    if (!bill.lines.length) {
      data.draft = null;
    } else {
      data.draft = {
        createdAt: data.draft?.createdAt || this.now().toISOString(),
        lines: bill.lines.map((l) => l.toJSON()),
      };
    }
    this._write(vendor, data);
  }

  confirmDraft(vendor, paymentMode) {
    const data = this._read(vendor);
    if (!data.draft) return null;
    const bill = new Bill(data.draft.lines.map(Line.fromJSON));
    const now = this.now();
    const saved = {
      id: data.nextBillId++,
      status: "CONFIRMED",
      createdAt: data.draft.createdAt,
      confirmedAt: now.toISOString(),
      day: istDate(now),
      paymentMode,
      lines: data.draft.lines,
      total: bill.total.toString(),
      payable: bill.payable.toString(),
      roundOff: bill.roundOff.toString(),
    };
    data.bills.push(saved);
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
    return { id: b.id, status: b.status, confirmedAt: new Date(b.confirmedAt), day: b.day,
             paymentMode: b.paymentMode, bill: new Bill(b.lines.map(Line.fromJSON)) };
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

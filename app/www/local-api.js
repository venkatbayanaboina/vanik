// The Python server's HTTP API, answered on the phone. The screens call the same
// endpoints as the web version; everything runs offline in this file.

import { F } from "./core/frac.js";
import { Assistant, asDict, salesSummary, serializeBill } from "./core/assistant.js";
import { BillingError, Rate, Unit, convertible } from "./core/billing.js";
import { ITEMS_BY_KEY } from "./core/parser.js";
import { MemoryStorage, Store, addDays } from "./core/store.js";

function storage() {
  try {
    const probe = "__mm_probe__";
    window.localStorage.setItem(probe, "1");
    window.localStorage.removeItem(probe);
    return window.localStorage;
  } catch {
    return new MemoryStorage(); // private mode / blocked storage: works, but not kept
  }
}

export const store = new Store(storage());
const assistant = new Assistant(store);
const VENDOR = "demo";

class HttpError extends Error {
  constructor(status, detail) { super(detail); this.status = status; }
}

function editLine(position, body) {
  const draft = store.loadDraft(VENDOR);
  const line = draft.lines[position];
  if (!line) throw new HttpError(404, "no such line");
  try {
    if (body.qty != null) line.qty = F(String(body.qty).trim());
    if (body.rate != null) {
      line.rate = new Rate(F(String(body.rate).trim()), line.rate.perUnit, line.rate.perQty);
      line.rateSource = "edited";
    }
    void line.amount; // validates
  } catch (e) {
    if (e instanceof BillingError || e instanceof RangeError) throw new HttpError(422, `invalid value: ${e.message}`);
    throw e;
  }
  store.saveDraft(VENDOR, draft);
  return { bill: serializeBill(draft) };
}

const routes = [
  ["POST", /^\/api\/command$/, (_, b) => asDict(assistant.handle(String(b.text || ""), VENDOR))],
  ["GET", /^\/api\/bill$/, () => {
    const d = store.loadDraft(VENDOR);
    return { bill: d.lines.length ? serializeBill(d) : null, awaiting_rate: store.getSession(VENDOR).awaiting_rate || [] };
  }],
  ["PATCH", /^\/api\/bill\/lines\/(\d+)$/, (m, b) => editLine(Number(m[1]), b)],
  ["DELETE", /^\/api\/bill\/lines\/(\d+)$/, (m) => {
    const d = store.loadDraft(VENDOR);
    if (!d.lines[Number(m[1])]) throw new HttpError(404, "no such line");
    d.lines.splice(Number(m[1]), 1);
    store.saveDraft(VENDOR, d);
    return { bill: d.lines.length ? serializeBill(d) : null };
  }],
  ["POST", /^\/api\/bill\/confirm$/, (_, b) => {
    const r = asDict(assistant.handle(`confirm ${b.payment_mode || "cash"}`, VENDOR));
    if (!r.ok) throw new HttpError(409, r.reply.en);
    return r;
  }],
  ["POST", /^\/api\/bill\/cancel$/, () => asDict(assistant.handle("cancel", VENDOR))],
  ["GET", /^\/api\/sales$/, () => salesSummary(store, VENDOR, store.today())],
  ["GET", /^\/api\/sales\/yesterday$/, () => salesSummary(store, VENDOR, addDays(store.today(), -1))],
  ["GET", /^\/api\/prices$/, () => Object.fromEntries(Object.entries(store.prices(VENDOR)).map(([k, p]) =>
    [k, { rate_label: p.rate.label(), rate: p.rate.amount.toString(), unit: p.rate.perUnit,
          updated_at: p.updatedAt.toISOString(), english: ITEMS_BY_KEY[k]?.english, telugu: ITEMS_BY_KEY[k]?.telugu }]))],
  ["PUT", /^\/api\/prices\/([a-z_]+)$/, (m, b) => {
    const item = ITEMS_BY_KEY[m[1]];
    if (!item) throw new HttpError(404, "unknown item");
    const unit = convertible(item.defaultUnit, Unit.KG) ? Unit.KG : item.defaultUnit;
    const rate = new Rate(F(String(b.rate)), unit);
    store.setPrice(VENDOR, m[1], rate);
    return { item: m[1], rate_label: rate.label() };
  }],
];

/** Same contract as fetch-based api(): resolves with the JSON body or throws Error(detail). */
export async function localApi(path, options = {}) {
  const method = (options.method || "GET").toUpperCase();
  const body = options.body ? JSON.parse(options.body) : {};
  for (const [m, re, handler] of routes) {
    const match = m === method && re.exec(path);
    if (match) return handler(match, body);
  }
  throw new HttpError(404, `not found: ${method} ${path}`);
}

/** Amount for an edited line, computed by the billing engine but not saved. */
export function previewLine(position, qty, rate) {
  const line = store.loadDraft(VENDOR).lines[position];
  if (!line) return null;
  try {
    line.qty = F(String(qty).trim());
    line.rate = new Rate(F(String(rate).trim()), line.rate.perUnit, line.rate.perQty);
    return line.amount.toString();
  } catch {
    return null;
  }
}

/** A full backup of the notebook (bills, prices) as JSON text. */
export const exportNotebook = () => JSON.stringify(store.exportAll(VENDOR), null, 1);

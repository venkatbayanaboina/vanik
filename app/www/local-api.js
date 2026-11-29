// The Python server's HTTP API, answered on the phone. The screens call the same
// endpoints as the web version; everything runs offline in this file.

import { F } from "./core/frac.js";
import { Assistant, asDict, salesSummary, serializeBill } from "./core/assistant.js";
import { BillingError, Rate, Unit, convertible } from "./core/billing.js";
import { ITEMS, ITEMS_BY_KEY, nameProblem, normalise, setCustomItems } from "./core/parser.js";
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
setCustomItems(store.customItems(VENDOR));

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
  ["GET", /^\/api\/items$/, () => ITEMS.map(itemJson)],
  ["POST", /^\/api\/items$/, (_, b) => saveItem(b)],
  ["PUT", /^\/api\/items\/([a-z0-9_]+)$/, (m, b) => saveItem({ ...b, key: m[1] })],
  ["DELETE", /^\/api\/items\/([a-z0-9_]+)$/, (m) => {
    const item = ITEMS_BY_KEY[m[1]];
    if (!item) throw new HttpError(404, "unknown item");
    const list = store.customItems(VENDOR).filter((c) => c.key !== m[1]);
    store.setCustomItems(VENDOR, list);
    setCustomItems(list); // a built-in keeps its own names, loses the vendor's extras
    return { item: m[1], removed: true };
  }],
];

const itemJson = (i) => ({ key: i.key, telugu: i.telugu, english: i.english, unit: i.defaultUnit,
  custom: Boolean(i.custom), names: i.extra || [] });

const PROBLEM = {
  empty: ["పేరు చెప్పండి", "Give a name"],
  number: ["పేరులో అంకెలు వద్దు", "No numbers in a name"],
  word: ["ఆ పదం బిల్లుకు వాడుతాను, వేరే పేరు ఇవ్వండి", "That word is used for billing; pick another"],
};

/** Add a vegetable, or set the extra names of one (new or built-in). */
function saveItem(b) {
  const telugu = String(b.telugu || "").trim();
  const english = String(b.english || "").trim();
  const names = [...new Set(String(b.names ?? "").split(/[,،\n]/).map((n) => n.trim()).filter(Boolean))];
  const existing = b.key ? ITEMS_BY_KEY[b.key] : null;
  if (b.key && !existing) throw new HttpError(404, "unknown item");
  const isNew = !existing;
  const key = existing ? existing.key : `my_${(normalise(english).replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || "veg")}_${Date.now().toString(36)}`;
  const mine = !existing || existing.custom;
  if (mine && !telugu && !english) throw problem("empty");
  for (const n of [...(mine ? [telugu, english].filter(Boolean) : []), ...names]) {
    const why = nameProblem(n, isNew ? null : key);
    if (why.startsWith("taken:")) {
      const other = ITEMS_BY_KEY[why.slice(6)];
      throw new HttpError(422, `${n}: ${other?.telugu} / ${other?.english}`);
    }
    if (why) throw problem(why, n);
  }
  const list = store.customItems(VENDOR).filter((c) => c.key !== key);
  list.push(mine
    ? { key, telugu: telugu || english, english: english || telugu, custom: true,
        defaultUnit: b.unit || existing?.defaultUnit || Unit.KG, aliases: names }
    : { key, aliases: names });
  setCustomItems(list);
  store.setCustomItems(VENDOR, list);
  if (b.rate != null && String(b.rate).trim()) {
    const item = ITEMS_BY_KEY[key];
    const unit = convertible(item.defaultUnit, Unit.KG) ? Unit.KG : item.defaultUnit;
    try { store.setPrice(VENDOR, key, new Rate(F(String(b.rate).trim()), unit)); }
    catch { throw new HttpError(422, "invalid rate"); }
  }
  return { item: itemJson(ITEMS_BY_KEY[key]) };
}

function problem(code, name = "") {
  const [te, en] = PROBLEM[code] || PROBLEM.word;
  const e = new HttpError(422, `${name ? `${name}: ` : ""}${en}`);
  e.te = `${name ? `${name}: ` : ""}${te}`;
  return e;
}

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

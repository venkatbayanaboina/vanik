// The Python server's HTTP API, answered on the phone. The screens call the same
// endpoints as the web version; everything runs offline in this file.

import { F } from "./core/frac.js";
import { Assistant, EXPENSE_LABEL, asDict, expenseCategory, salesSummary, serializeBill } from "./core/assistant.js";
import { BillingError, Line, Rate, Unit, convertible, fmtMoney, toBase } from "./core/billing.js";
import { accountTimeline, analyse, stockReport } from "./core/analytics.js";
import { ITEMS, ITEMS_BY_KEY, lex, nameProblem, normalise, parse, setCustomItems, tokenize } from "./core/parser.js";
import { MemoryStorage, Store, addDays, istDate, istTime } from "./core/store.js";
import { buildMessages, callModel, toCommands } from "./core/llm.js";
import { sarvamKey } from "./voice.js";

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
  ["POST", /^\/api\/command$/, async (_, b) => {
    const text = String(b.text || "");
    const out = settleLearning(await understand(text));
    out.awaiting_rate = (out.awaiting_rate || []).map(named);
    logTurn(text, b.voice !== false, out);
    return out;
  }],
  ["GET", /^\/api\/voicelog$/, () => ({ turns: voiceLog.read().slice().reverse(), learnt: learntNames() })],
  ["DELETE", /^\/api\/names\/([a-z0-9_]+)$/, (m, b) => {
    const list = store.customItems(VENDOR).map((c) => (c.key === m[1] ? { ...c, aliases: (c.aliases || []).filter((a) => a !== b.word) } : c));
    store.setCustomItems(VENDOR, list);
    setCustomItems(list);
    return { learnt: learntNames() };
  }],
  ["DELETE", /^\/api\/voicelog$/, () => { voiceLog.write([]); return { ok: true }; }],
  ["GET", /^\/api\/bill$/, () => {
    const d = store.loadDraft(VENDOR);
    return { bill: d.lines.length ? serializeBill(d) : null, awaiting_rate: (store.getSession(VENDOR).awaiting_rate || []).map(named) };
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
    // buttons: {payment_mode} for one mode, or {payments:[{mode,amount}], rest, customer}
    const payments = (b.payments || []).filter((p) => p && p.amount && String(p.amount).trim())
      .map((p) => ({ mode: p.mode, amount: String(p.amount).trim() }));
    const cmd = { intent: "confirm", lang: b.lang || "te", payments, rest: b.rest || (payments.length ? null : b.payment_mode || "cash"),
      payment: b.payment_mode || null, customer: b.customer ? String(b.customer).trim() : null };
    store.setSession(VENDOR, { ...store.getSession(VENDOR), pending_save: null });
    const r = asDict(assistant.run(cmd, `[button] ${JSON.stringify(b)}`, VENDOR, "button"));
    if (!r.ok) throw new HttpError(409, r.lang === "te" ? r.reply.te : r.reply.en);
    return settleLearning(r);
  }],
  ["POST", /^\/api\/bill\/cancel$/, () => settleLearning(asDict(assistant.handle("cancel", VENDOR)))],
  ["GET", /^\/api\/sales$/, () => salesSummary(store, VENDOR, store.today())],
  // the home screen's strip: sold today, bills, cash in hand from sales, credit to collect
  // a sample shop for a demo: 3 days of stock, prices, bills, credit and an expense, made by
  // saying ordinary sentences to the engine (only on an empty notebook, never over real data)
  ["POST", /^\/api\/demo$/, () => {
    if (store.allBills(VENDOR).length) throw new HttpError(409, "There are already bills on this phone.");
    const realClock = store.clock;
    const days = [
      ["50 kilo biyyam vachindi kilo 42 Ravi nunchi", "30 kilo tomato vachindi kilo 25", "25 kilo onion vachindi kilo 22",
        "20 kilo potato vachindi kilo 20", "10 kilo toor dal vachindi kilo 120",
        "tomato 2 kilo 40, onion 1 kilo 32", "cash", "biyyam 5 kilo 55, toor dal 1 kilo 150", "Ramesh peru meeda",
        "potato 3 kilo 30", "upi", "current bill 600 kattanu"],
      ["tomato 1 kilo 40, potato 2 kilo 30", "cash", "biyyam 10 kilo 55", "Suresh peru meeda appu",
        "onion 2 kilo 32, tomato 1 kilo 40", "upi", "Ramesh 200 kattadu"],
      ["tomato 3 kilo 40, onion 2 kilo 32", "cash", "toor dal 2 kilo 150, biyyam 5 kilo 55", "upi",
        "potato 2 kilo 30, tomato 1 kilo 40", "Lakshmi peru meeda appu", "tea 50 kharchu"],
    ];
    try {
      days.forEach((said, i) => {
        const at = new Date(realClock().getTime() - (days.length - 1 - i) * 86400000);
        at.setUTCHours(4, 30, 0, 0); // 10:00 IST
        let step = 0;
        store.clock = () => new Date(at.getTime() + (step++) * 7 * 60000);
        for (const s of said) assistant.handle(s, VENDOR);
      });
    } finally { store.clock = realClock; }
    store.setSession(VENDOR, {});
    return { ok: true, bills: store.allBills(VENDOR).length };
  }],
  ["GET", /^\/api\/today$/, () => {
    const s = salesSummary(store, VENDOR, store.today());
    const due = store.dues(VENDOR).filter((d) => d.balance.gt(0)).reduce((a, d) => a.add(d.balance), F(0));
    return { total: s.total, bills: s.bills, cash: s.by_payment.cash || "0", upi: s.by_payment.upi || "0", due: fmtMoney(due) };
  }],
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

// ---------------------------------------------------------------- customers + history

const customerJson = (c) => {
  const t = accountTimeline(store, VENDOR, c.id);
  const bills = store.allBills(VENDOR).filter((b) => b.customerId === c.id);
  return { id: c.id, name: c.name, phone: c.phone || "", kind: c.kind || "customer", due: c.due || "",
    balance: store.balance(VENDOR, c.id).round(2).toString(),
    credit_entries: store.ledger(VENDOR, c.id).length, // 0: never took credit (named on cash/UPI bills only)
    since: t.unpaid[0]?.day || null, // oldest bill not yet paid
    bills: bills.length, spent: bills.reduce((a, b) => a.add(F(b.payable)), F(0)).toString(),
    last: bills.length ? bills[bills.length - 1].day : null };
};

routes.push(
  ["GET", /^\/api\/customers(?:\?kind=(\w+))?$/, (m) => store.customers(VENDOR)
    .filter((c) => (c.kind || "customer") === (m[1] || "customer")).map(customerJson)
    .sort((a, b) => Number(b.balance) - Number(a.balance) || a.name.localeCompare(b.name))],
  ["GET", /^\/api\/customers\/(c\d+)$/, (m) => {
    const c = store.getCustomer(VENDOR, m[1]);
    if (!c) throw new HttpError(404, "no such customer");
    const bills = store.recentBills(VENDOR, 1000).filter((b) => b.customerId === c.id);
    const entries = store.ledger(VENDOR, c.id).map((e) => ({ ...e, time: istTime(new Date(e.at)), day: istDate(new Date(e.at)) }));
    return { ...customerJson(c), entries: entries.reverse(), timeline: accountTimeline(store, VENDOR, c.id),
      billList: bills.map((b) => ({ id: b.id, day: b.day, time: istTime(b.confirmedAt), payable: b.bill.payable.toString(), payments: b.payments,
        items: b.bill.lines.map((l) => ITEMS_BY_KEY[l.item] || { english: l.item, telugu: l.item }) })) };
  }],
  ["POST", /^\/api\/customers$/, (_, b) => {
    const c = store.customerByName(VENDOR, b.name, true, b.kind === "supplier" ? "supplier" : "customer");
    if (!c) throw new HttpError(422, "name needed");
    if (b.phone != null) store.updateCustomer(VENDOR, c.id, { phone: String(b.phone).trim() });
    return customerJson(store.getCustomer(VENDOR, c.id));
  }],
  ["PUT", /^\/api\/customers\/(c\d+)$/, (m, b) => {
    const fields = {};
    if (b.name && String(b.name).trim()) fields.name = String(b.name).trim();
    if (b.phone != null) fields.phone = String(b.phone).trim();
    if (b.due != null) fields.due = String(b.due).trim();
    const c = store.updateCustomer(VENDOR, m[1], fields);
    if (!c) throw new HttpError(404, "no such customer");
    return customerJson(c);
  }],
  ["POST", /^\/api\/customers\/(c\d+)\/payments$/, (m, b) => {
    if (!store.getCustomer(VENDOR, m[1])) throw new HttpError(404, "no such customer");
    let amount;
    try { amount = F(String(b.amount).trim()); } catch { throw new HttpError(422, "invalid amount"); }
    if (!amount.gt(0)) throw new HttpError(422, "invalid amount");
    store.recordPayment(VENDOR, m[1], amount.toString(), b.mode === "upi" ? "upi" : "cash");
    return customerJson(store.getCustomer(VENDOR, m[1]));
  }],
  ["GET", /^\/api\/bills\/(\d+)$/, (m) => {
    const b = store.getBill(VENDOR, Number(m[1]));
    if (!b) throw new HttpError(404, "no such bill");
    return { id: b.id, day: b.day, time: istTime(b.confirmedAt), payments: b.payments, status: b.status,
      customer: b.customerId ? store.getCustomer(VENDOR, b.customerId)?.name || null : null, bill: serializeBill(b.bill) };
  }],
  ["POST", /^\/api\/bills\/(\d+)\/void$/, (m) => {
    const b = store.voidBill(VENDOR, Number(m[1]));
    if (!b) throw new HttpError(404, "no such saved bill");
    return { ok: true, id: b.id };
  }],
  ["POST", /^\/api\/customers\/(c\d+)\/payout$/, (m, b) => {
    if (!store.getCustomer(VENDOR, m[1])) throw new HttpError(404, "no such supplier");
    const amount = money(b.amount);
    store.payOut(VENDOR, m[1], amount.toString(), b.mode === "upi" ? "upi" : "cash");
    return customerJson(store.getCustomer(VENDOR, m[1]));
  }],
  ["GET", /^\/api\/analysis\?period=(\w+)$/, (m) => analyse(store, VENDOR, m[1])],
  ["GET", /^\/api\/bills\?from=([\d-]+)&to=([\d-]+)$/, (m) => store.allBills(VENDOR)
    .filter((b) => b.day >= m[1] && b.day <= m[2]).reverse().slice(0, 1000)
    .map((b) => ({ id: b.id, day: b.day, time: istTime(new Date(b.confirmedAt)), payable: b.payable, payment_mode: b.paymentMode,
      payments: b.payments || [{ mode: b.paymentMode || "cash", amount: b.payable }],
      customer: b.customerId ? store.getCustomer(VENDOR, b.customerId)?.name || null : null,
      items: b.lines.map((l) => ITEMS_BY_KEY[l.item] || { english: l.item, telugu: l.item }) }))],
  ["GET", /^\/api\/stock-report$/, () => stockReport(store, VENDOR)],
  ["GET", /^\/api\/stock$/, () => Object.fromEntries(Object.entries(store.stock(VENDOR)).map(([k, st]) => [k, stockJson(st)]))],
  ["PUT", /^\/api\/stock\/([a-z0-9_]+)$/, (m, b) => {
    if (!ITEMS_BY_KEY[m[1]]) throw new HttpError(404, "unknown item");
    const unit = baseUnit(ITEMS_BY_KEY[m[1]].defaultUnit);
    const clean = (v) => (v == null ? null : String(v).trim() === "" ? "" : money(v, true).toString());
    try { return stockJson(store.setStock(VENDOR, m[1], { unit, qty: clean(b.qty), cost: clean(b.cost), low: clean(b.low) })); }
    catch (e) { throw new HttpError(422, e.message); }
  }],
  ["POST", /^\/api\/purchases$/, (_, b) => {
    const item = ITEMS_BY_KEY[b.item];
    if (!item) throw new HttpError(404, "unknown item");
    const supplier = b.supplier ? store.customerByName(VENDOR, b.supplier, true, "supplier") : null;
    store.purchase(VENDOR, { item: b.item, qty: money(b.qty).toString(), unit: baseUnit(item.defaultUnit),
      total: b.total ? money(b.total, true).toString() : null, supplierId: supplier?.id || null, credit: Boolean(b.credit && supplier) });
    return stockJson(store.stock(VENDOR)[b.item]);
  }],
  ["GET", /^\/api\/expenses\?from=([\d-]+)&to=([\d-]+)$/, (m) => store.expenses(VENDOR)
    .filter((e) => e.day >= m[1] && e.day <= m[2]).reverse()],
  ["POST", /^\/api\/expenses$/, (_, b) => store.addExpense(VENDOR, { amount: money(b.amount).toString(),
    category: EXPENSE_LABEL[b.category] ? b.category : expenseCategory(b.note), note: String(b.note || "").trim().slice(0, 60),
    mode: b.mode === "upi" ? "upi" : "cash" })],
  ["DELETE", /^\/api\/expenses\/(\d+)$/, (m) => { store.deleteExpense(VENDOR, Number(m[1])); return { ok: true }; }],
  ["GET", /^\/api\/dayclose\/([\d-]+)$/, (m) => dayClose(m[1])],
  ["PUT", /^\/api\/dayclose\/([\d-]+)$/, (m, b) => {
    const fields = {};
    if (b.opening != null) fields.opening = money(b.opening, true).toString();
    if (b.counted != null) fields.counted = money(b.counted, true).toString();
    store.saveDayClose(VENDOR, m[1], fields);
    return dayClose(m[1]);
  }],
  ["GET", /^\/api\/export\.csv\?from=([\d-]+)&to=([\d-]+)$/, (m) => exportCsv(m[1], m[2])],
  ["POST", /^\/api\/scan$/, (_, b) => {
    const key = (store.settings(VENDOR).barcodes || {})[String(b.code || "").trim()];
    const item = key && ITEMS_BY_KEY[key];
    if (!item) throw new HttpError(404, "unknown barcode");
    const cmd = { intent: "order", lang: b.lang || "te", correction: false, addMore: true, reduce: false, unresolved: [], payment: null,
      lines: [{ item: key, qty: F(1), unit: item.defaultUnit, price: null, priceUnit: null, pricePerQty: F(1), priceIsTotal: false, bares: [], change: "add" }] };
    return asDict(assistant.run(cmd, `[scan] ${b.code}`, VENDOR, "scan"));
  }],
  ["GET", /^\/api\/settings$/, () => store.settings(VENDOR)],
  ["PUT", /^\/api\/settings$/, (_, b) => store.saveSettings(VENDOR, b)],
  ["POST", /^\/api\/restore$/, (_, b) => {
    try { store.importAll(VENDOR, typeof b.backup === "string" ? JSON.parse(b.backup) : b.backup); }
    catch (e) { throw new HttpError(422, `not a MandiMate backup (${e.message})`); }
    setCustomItems(store.customItems(VENDOR));
    return { ok: true };
  }],
  ["POST", /^\/api\/erase$/, () => { store.eraseAll(VENDOR); setCustomItems([]); return { ok: true }; }],
);

// ---------------------------------------------------------------- stock, money, CSV

const BASE_UNIT = { weight: "kg", volume: "l", count: "piece", bunch: "bunch", packet: "packet" };
const baseUnit = (unit) => BASE_UNIT[toBase(F(1), unit)[0]];
function money(v, allowZero = false) {
  let f;
  try { f = F(String(v).replace(/[₹,\s]/g, "")); } catch { throw new HttpError(422, "invalid number"); }
  if (f.lt(0) || (!allowZero && f.eq(0))) throw new HttpError(422, "invalid number");
  return f;
}
const stockJson = (st) => ({ qty: F(st.qty).round(3).toString(), unit: BASE_UNIT[st.dimension],
  cost: st.cost != null ? F(st.cost).round(2).toString() : null, low: st.low != null ? F(st.low).round(3).toString() : null,
  is_low: st.low != null && F(st.qty).lte(F(st.low)) });

/** Cash that should be in the drawer: opening + cash sales + cash collected - cash paid out. */
function dayClose(day) {
  const saved = store.dayClose(VENDOR, day) || {};
  const istDay = (iso) => istDate(new Date(iso));
  const cashSales = store.allBills(VENDOR).filter((b) => b.day === day)
    .flatMap((b) => b.payments || []).filter((p) => p.mode === "cash").reduce((a, p) => a.add(F(p.amount)), F(0));
  const ledger = store.ledger(VENDOR).filter((e) => istDay(e.at) === day && (e.mode || "cash") === "cash");
  const collected = ledger.filter((e) => e.kind === "payment").reduce((a, e) => a.add(F(e.amount)), F(0));
  const paidOut = ledger.filter((e) => e.kind === "paid_out").reduce((a, e) => a.add(F(e.amount)), F(0));
  const expenses = store.expenses(VENDOR).filter((e) => e.day === day && e.mode === "cash").reduce((a, e) => a.add(F(e.amount)), F(0));
  const purchases = store.purchases(VENDOR).filter((p) => p.day === day && p.paid === "cash" && p.total)
    .reduce((a, p) => a.add(F(p.total)), F(0));
  const opening = F(saved.opening || "0");
  const expected = opening.add(cashSales).add(collected).sub(expenses).sub(paidOut).sub(purchases);
  const out = (f) => f.round(2).toString();
  return { day, opening: out(opening), cash_sales: out(cashSales), collected: out(collected), expenses: out(expenses),
    paid_out: out(paidOut), purchases: out(purchases), expected: out(expected),
    counted: saved.counted ?? null, difference: saved.counted != null ? out(F(saved.counted).sub(expected)) : null };
}

/** Bills, one row per line, for a spreadsheet. */
function exportCsv(from, to) {
  const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const rows = [["bill", "date", "time", "customer", "payment", "item", "qty", "unit", "rate", "amount", "cost", "bill_total"].join(",")];
  for (const b of store.allBills(VENDOR).filter((x) => x.day >= from && x.day <= to)) {
    const customer = b.customerId ? store.getCustomer(VENDOR, b.customerId)?.name || "" : "";
    const pay = (b.payments || []).map((p) => `${p.mode} ${p.amount}`).join(" + ");
    b.lines.forEach((l, i) => {
      const line = Line.fromJSON(l);
      rows.push([b.id, b.day, istTime(new Date(b.confirmedAt)), q(customer), q(pay), q(ITEMS_BY_KEY[l.item]?.english || l.item),
        line.qty.toString(), line.unit, line.rate.amount.toString(), line.amount.toString(), b.costs?.[i] ?? "", b.payable].join(","));
    });
  }
  rows.push("", ["expense_date", "category", "note", "mode", "amount"].join(","));
  for (const e of store.expenses(VENDOR).filter((x) => x.day >= from && x.day <= to)) {
    rows.push([e.day, e.category, q(e.note), e.mode, e.amount].join(","));
  }
  return { csv: rows.join("\n"), name: `mandimate-${from}-to-${to}.csv` };
}

/** The unknown words before a quantity or price, as a new item (or null). */
function learnItem(text) {
  const cmd = parse(text);
  const loose = cmd.lines.length === 0 && (cmd.unresolved || []).some((u) => /quantity or price/.test(u));
  if (!loose) return null;
  const lexes = lex(tokenize(text));
  const firstNum = lexes.findIndex((l) => l.kind === "NUM");
  const words = lexes.slice(0, firstNum < 0 ? lexes.length : firstNum).filter((l) => l.kind === "WORD").map((l) => l.raw).slice(-3);
  const name = words.join(" ").trim();
  if (!name || nameProblem(name)) return null;
  const unitLex = lexes.find((l) => l.kind === "UNIT");
  const unit = unitLex ? ({ g: Unit.KG, ml: Unit.L }[unitLex.value] || unitLex.value) : Unit.PIECE;
  const telugu = /[\u0C00-\u0C7F]/.test(name);
  try { return saveItem({ telugu: telugu ? name : "", english: telugu ? "" : name.replace(/\b\w/g, (c) => c.toUpperCase()), unit, names: "" }); }
  catch { return null; }
}

// ---------------------------------------------------------------- understanding

const llm = { key: null, fetchImpl: null, history: [], off: false };
/** Tests: a fixed key and a fake fetch. */
export function configureUnderstanding(opts) { Object.assign(llm, opts); }

function pendingQuestion() {
  const session = store.getSession(VENDOR);
  if (session.pending_save?.need === "customer") return "Whose name should the credit be written in? (answer_name)";
  if (session.pending_save?.need === "rest") return "How is the remaining amount paid: cash, UPI or credit?";
  const waiting = session.awaiting_rate || [];
  if (waiting.length) return `What is the rate for ${ITEMS_BY_KEY[waiting[0].item]?.english || waiting[0].item}?`;
  return null;
}

/** Products the model heard that are not in the catalog: add them (or reuse a match). */
function resolveNewItems(understood) {
  const keys = {};
  for (const n of understood.newItems) {
    const why = nameProblem(n.name);
    if (why.startsWith("taken:")) { keys[n.key] = why.slice(6); continue; }
    if (why) return false;
    const telugu = /[\u0C00-\u0C7F]/.test(n.name);
    const unit = { g: Unit.KG, ml: Unit.L }[n.unit] || n.unit;
    const made = saveItem({ telugu: telugu ? n.name : "", english: telugu ? "" : n.name, unit, names: "" });
    keys[n.key] = made.item.key;
  }
  for (const cmd of understood.commands) for (const line of cmd.lines) if (keys[line.item]) line.item = keys[line.item];
  return true;
}

function combine(results) {
  // "save it, next customer": the saved bill is what the screen must show (receipt, learning)
  const saved = results.find((r) => r.intent === "confirm" && r.ok && r.saved_bill_id);
  const last = saved ? { ...results[results.length - 1], intent: "confirm", saved_bill_id: saved.saved_bill_id,
    payments: saved.payments, customer: saved.customer, bill: saved.bill } : results[results.length - 1];
  const join = (f) => results.map(f).filter(Boolean).join(" ");
  return { ...last, en: join((r) => r.en), te: join((r) => r.te), ok: results.every((r) => r.ok),
    short_en: results.length > 1 ? join((r) => r.short_en || r.en) : last.short_en,
    short_te: results.length > 1 ? join((r) => r.short_te || r.te) : last.short_te,
    notes: results.flatMap((r) => r.notes || []) };
}

/**
 * One utterance -> reply. With a Sarvam key and the internet, the language model
 * reads it (any phrasing, mixed languages); its numbers are checked against what
 * was said. Without either, or if its reading fails a check, the rules read it.
 */
/** auto: the model first, the rules if it can't; ai: the model only (to test it); rules: offline rules only. */
export function engineMode() {
  const st = store.settings(VENDOR);
  return ["auto", "ai", "rules"].includes(st.engine) ? st.engine : st.smart === false ? "rules" : "auto";
}

const AI_ONLY_FAIL = {
  no_key: ["AI మాత్రమే మోడ్: Sarvam కీ లేదు. సెట్టింగ్స్ → Sarvam AI లో పెట్టండి.", "AI-only mode: no Sarvam key. Add it in Settings → Sarvam AI."],
  offline: ["AI మాత్రమే మోడ్: ఇంటర్నెట్ లేదు.", "AI-only mode: no internet."],
  key_rejected: ["AI మాత్రమే మోడ్: Sarvam కీ పనిచేయలేదు లేదా క్రెడిట్స్ అయిపోయాయి.", "AI-only mode: the Sarvam key was rejected or credits are used up."],
  network: ["AI మాత్రమే మోడ్: Sarvam చేరలేదు. మళ్ళీ చెప్పండి.", "AI-only mode: couldn't reach Sarvam. Say it again."],
  unchecked: ["AI చెప్పిన సంఖ్యలు మీరు చెప్పిన వాటితో సరిపోలలేదు. మళ్ళీ చెప్పండి.", "The AI's numbers didn't match what you said. Please say it again."],
};

async function understand(text) {
  const mode = engineMode();
  const key = llm.key ?? sarvamKey();
  const online = typeof navigator === "undefined" || navigator.onLine !== false;
  // why the model was not used (shown on screen, so a missing key or a failing call is visible)
  let why = mode === "rules" ? "smart_off" : !key ? "no_key" : !online ? "offline" : llm.off ? `key_rejected` : null;
  if (text.trim() && !why) {
    try {
      const draft = store.loadDraft(VENDOR);
      const context = { bill: draft.lines.length ? serializeBill(draft) : null, pending: pendingQuestion(),
        customers: store.customers(VENDOR).map((c) => c.name), history: llm.history };
      const json = await callModel(buildMessages(text, context), key, llm.fetchImpl ? { fetchImpl: llm.fetchImpl } : {});
      const understood = toCommands(json, text);
      if (understood && resolveNewItems(understood)) {
        llm.history = [...llm.history, [text, JSON.stringify(json)]].slice(-2);
        const results = understood.commands.map((cmd) => assistant.run(cmd, text, VENDOR, "llm"));
        // the words the shopkeeper used for an item may become its names (so the rules know them
        // offline), but only once the bill is saved with that item still on it: see settleLearning
        if (store.settings(VENDOR).learnNames !== false) {
          for (const cmd of understood.commands) {
            for (const l of cmd.lines || []) {
              if (!l.said || !assistant.canLearn(l.item, l.said)) continue;
              learning.pending = [...learning.pending.filter((p) => normalise(p.word) !== normalise(l.said)), { key: l.item, word: l.said }];
            }
          }
        }
        return { ...asDict(combine(results)), engine: "ai", learnt: [] };
      }
      why = "unchecked"; // the model's numbers did not match what was said: rules instead
    } catch (e) {
      if (e.code === "fatal") llm.off = true; // bad key / no credits: rules until the key changes
      why = e.code === "fatal" ? "key_rejected" : e.code === "network" ? "network" : `error: ${e.message}`;
    }
  }
  if (mode === "ai" && text.trim()) {
    const [te, en] = AI_ONLY_FAIL[why] || [`AI మాత్రమే మోడ్: లోపం (${why})`, `AI-only mode: error (${why})`];
    return { intent: "unclear", ok: false, lang: "te", source: "llm", reply: { en, te }, speak: { en, te }, bill: null,
      notes: [], query: null, awaiting_rate: [], saved_bill_id: null, engine: "ai", engine_why: why };
  }
  let out = assistant.handle(text, VENDOR);
  // offline, any product: "గోధుమ రవ్వ 2 కిలో 50" with an unknown name: add it to the items, then bill it
  if (out.intent === "unknown") {
    const created = learnItem(text);
    if (created) out = assistant.handle(text, VENDOR);
  }
  return { ...asDict(out), engine: "rules", engine_why: why };
}
export const resetUnderstanding = () => { llm.off = false; llm.history = []; learning.pending = []; };

/** An item waiting for its price, with the names the screen shows. */
const named = (a) => ({ ...a, english: ITEMS_BY_KEY[a.item]?.english || a.item, telugu: ITEMS_BY_KEY[a.item]?.telugu || a.item });

// ---------------------------------------------------------------- learning names safely
// A word the model matched to an item is only a guess. It is kept aside and becomes a
// name only when the bill is saved with that item still on it: if the shopkeeper
// removed or corrected the line, undid it or cancelled the bill, the guess is dropped.
const learning = { pending: [] };

function settleLearning(out) {
  if (out.intent === "confirm" && out.ok && out.saved_bill_id) {
    const onBill = new Set((out.bill?.lines || []).map((l) => l.item));
    const learnt = learning.pending.filter((p) => onBill.has(p.key) && assistant.learnName(VENDOR, p.key, p.word));
    learning.pending = [];
    return { ...out, learnt: learnt.map((p) => p.word), learnt_items: learnt.map((p) => ({ word: p.word, key: p.key, english: ITEMS_BY_KEY[p.key]?.english })) };
  }
  if (out.intent === "cancel" && out.ok) learning.pending = [];
  return out;
}

/** Names the vendor added or the app learnt, per item (to review and remove wrong ones). */
function learntNames() {
  return store.customItems(VENDOR).filter((c) => (c.aliases || []).length && ITEMS_BY_KEY[c.key])
    .map((c) => ({ key: c.key, english: ITEMS_BY_KEY[c.key].english, telugu: ITEMS_BY_KEY[c.key].telugu, names: c.aliases }));
}

// ---------------------------------------------------------------- voice log
// The last 60 things heard, who understood them and what the app did: to see why
// a sentence went wrong (misheard by speech-to-text, or misread afterwards).
const voiceLog = {
  mem: [],
  read() {
    try { const raw = globalThis.localStorage?.getItem("mandimate:voicelog"); return raw ? JSON.parse(raw) : this.mem; }
    catch { return this.mem; }
  },
  write(list) {
    this.mem = list;
    try { globalThis.localStorage?.setItem("mandimate:voicelog", JSON.stringify(list)); } catch { /* memory only */ }
  },
};

function logTurn(heard, voice, out) {
  if (!heard.trim()) return;
  const entry = { at: new Date().toISOString(), heard: heard.slice(0, 300), voice, engine: out.engine || null, why: out.engine_why || null,
    intent: out.intent, ok: out.ok, en: String(out.reply?.en || "").slice(0, 300), te: String(out.reply?.te || "").slice(0, 300) };
  voiceLog.write([...voiceLog.read(), entry].slice(-60));
}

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

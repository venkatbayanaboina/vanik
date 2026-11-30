// Understanding free speech with a language model (Sarvam-105B), safely.
//
// The model only READS: it turns whatever the shopkeeper said (Telugu, English,
// both mixed, any dialect, any word order) into a short list of actions as JSON.
// It never calculates: amounts come from billing.js. And it is GROUNDED: every
// quantity, price and payment it returns must be a number the transcript really
// contains (digits or number words the rule lexer reads). A model that turns
// "1.5 kg" into "15 kg", or invents a price, is rejected and the rules take over.
//
// Request format: https://docs.sarvam.ai/api/token-factory/chat-completions (read 2026-11-29).

import { F } from "./frac.js";
import { Unit } from "./billing.js";
import { ITEMS, ITEMS_BY_KEY, lex, tokenize } from "./parser.js";
import { teToLatin } from "./names.js";

const hasRateWord = (text) => lex(tokenize(String(text))).some((l) => l.kind === "RATE");

export const LLM_URL = "https://api.sarvam.ai/v1/chat/completions";
export const LLM_MODEL = "sarvam-105b-conversations"; // tuned for real-time dialogue, no thinking delay
const UNITS = Object.values(Unit);
const MODES = ["cash", "upi", "credit"];

export class LlmError extends Error {
  constructor(message, code = "") { super(message); this.code = code; }
}

// ---------------------------------------------------------------- prompt

const SYSTEM = `You read what an Indian shopkeeper says while billing a customer and output JSON actions.
The shop may sell vegetables, groceries (kirana) or anything else. Speech is Telugu, English or both mixed,
in any dialect or word order, possibly with speech-recognition mistakes. Numbers may be digits or words
(Telugu: okati/ఒకటి=1, rendu=2, ara/అర=half, pavu=quarter, muppavu=three quarters, padi=10, vanda=100).

Output ONLY one JSON object, no other text:
{"lang":"te"|"en", "actions":[...]}
"lang" = the language the shopkeeper mostly used ("te" if any Telugu).

Actions (use only these):
{"op":"set_item","item":"<catalog key or null>","name":"<product name as said, if not in catalog>","said":"<the exact word used for the item>","qty":"<number>"|null,
 "unit":"kg|g|l|ml|piece|dozen|bunch|packet"|null,"rate":"<price>"|null,"rate_qty":"<number>"|null,"rate_unit":"<unit>"|null,
 "total_price":"<price for this whole quantity>"|null,"change":"add|set|reduce"}
   - For an item ALREADY on the bill: "add" = give more ("inka/inko/maro/another/plus", or simply naming it
     again with a quantity: "tomato 1 kilo" when tomato is on the bill means 1 kilo MORE);
     "set" = the quantity becomes this ("make it 3", "3 kilo cheyyi", "kaadu 2 kilo", "only 2", "not 3, 2 kilos");
     "reduce" = take away ("1 kilo less", "taggincu", "thakkuva"). For a new item use "add".
   - "inko kilo"/"ఇంకో కిలో"/"another one" without a number means quantity 1.
   - "kilo 40" / "40 per kilo" -> rate 40, rate_qty 1, rate_unit kg. "3 for 20" -> rate 20, rate_qty 3.
   - "100 rupees worth" / "total 80" -> total_price. Only a price with no quantity -> qty null (sets the price).
{"op":"remove_item","item":"<key>"}            remove one product from the bill
{"op":"remove_last"}                           remove the last line added
{"op":"discount","kind":"amount|percent","value":"<number>"|null}   discount on the whole bill; value null removes it
{"op":"undo"}                                  undo the last change ("venakki", "undo", "ముందులా")
{"op":"price_query","item":"<key>"}            "tomato rate entha?": tell the price
{"op":"purchase","item":"<key>"|null,"name":"<if not in catalog>","qty":"<n>","unit":"<unit>","rate":"<cost per unit>"|null,
 "total_price":"<cost of all>"|null,"supplier":"<name>"|null,"credit":true|false}   goods COMING IN to the shop (stock), e.g.
   "50 kilo biyyam vachindi kilo 45 Ravi nunchi appu". Never a sale.
{"op":"expense","amount":"<n>","category":"rent|electricity|transport|salary|food|stock|other","note":"<words>","mode":"cash|upi"}
   money the SHOPKEEPER paid out ("current bill 500 kattanu", "adde 3000"). Paying a supplier: note = supplier name.
{"op":"analysis","kind":"profit|explain|top|sales","period":"today|yesterday|week|month","item":"<key>"|null}
   questions about the business: profit, explain profit/loss ("why a loss?", "labham ela"), best sellers, sales of a week/month.
{"op":"stock","kind":"page|value|running_out|reorder|dead|days_left|item","item":"<key>"|null}
   stock questions: stock worth, what is running out, what to buy, what is not selling, how many days an item lasts.
{"op":"navigate","page":"bill|book|stock|khata|prices|settings"}   open a screen (book = reports, khata = credit, prices = items)
{"op":"open_customer","customer":"<name>"}     show a customer's account, bills, total spent ("Ramesh enni bills", "Ramesh khata")
{"op":"help","topic":"bill|set_price|add_item|stock_add|stock_adjust|stock_view|credit|settle|customer|discount|upi|expense|reports|history|backup|overview"}
   a "how do I …?" question ("stock ela add cheyali", "process enti"): the app shows and explains
{"op":"stock_set","item":"<key>","qty":"<n>","unit":"<unit>"|null}     counted stock is now this ("biyyam stock 20 kilo cheyyi")
{"op":"stock_cost","item":"<key>","cost":"<n>","unit":"<unit>"|null}   cost price per unit ("biyyam konna dhara 45")
{"op":"stock_alert","item":"<key>","qty":"<n>","unit":"<unit>"|null}   warn when stock is below this
{"op":"history","period":"today|yesterday|week|month|all","mode":"all|cash|upi|credit"}   show old bills ("ninnati bills")
{"op":"open_bill","id":"<bill number>"}       show one old bill ("bill 12 chupinchu")
{"op":"settle_account","customer":"<name>","mode":"cash|upi"}   the customer paid ALL they owe ("Gautam khata mottham teeseyi")
{"op":"next_customer","mode":"cash|upi|credit"|null}   finish this bill and start the next customer's ("next customer", "kotha bill")
{"op":"clear_bill"}                            cancel / clear the whole bill
{"op":"save_bill","customer":"<name>"|null,"payments":[{"mode":"cash|upi|credit","amount":"<number>"}],"rest":"cash|upi|credit"|null}
   - payments = parts said WITH an amount. rest = how the remaining (or whole) amount is paid.
   - "UPI 200, rest credit" -> payments [{upi,200}], rest "credit". "all credit on Ramesh" -> customer "Ramesh", rest "credit".
   - "save" / "done" / "ayyindi" with no mode -> rest null. A bill written on a name with no mode ("Ramesh peru meeda") -> rest "credit".
{"op":"lump_sum","customer":"<name>"|null,"amount":"<number>","mode":"cash|upi|credit"|null}
   a bill the shopkeeper already added up, said as ONE amount with no item list ("Rajesh took groceries worth 500",
   "రాజేష్ 500 రూపాయల సరుకులు తీసుకున్నాడు", "write 500 on Rajesh"). mode null if not said (a named customer means credit).
{"op":"customer_payment","customer":"<name>","amount":"<number>","mode":"cash|upi"}   a customer paying back old credit
{"op":"query","kind":"bill|sales_today|sales_yesterday|item_sales|due","item":"<key>"|null,"customer":"<name>"|null}
   - bill = read the current bill / total; due = who owes how much (customer optional).
{"op":"answer_name","customer":"<name>"}       when the app asked whose name, and they just say a name
{"op":"unclear","question_te":"<short Telugu question>","question_en":"<short English question>"}

How to read the shopkeeper well:
- They are often not literate; speech can be short, out of order, dialect, or misheard by speech recognition.
  Item names may be misspelled: match by sound to the catalog (టమోటా/టమాట/tomato = tomato, ఉల్లిగడ్డ/ఎర్రగడ్డ = onion,
  ఆలుగడ్డ = potato). "X కేజీ/కిలో N" or "X రేటు/ధర N పెట్టు/సెట్ చేయి" = set the price of X to N per kg (qty null).
- Use the current bill and the app's last question as context: "ఇంకో కిలో" with one item on the bill means that item.
- A missing price is normal: give rate null. The app uses the saved price, or asks for it itself. Never use "unclear"
  only because no price was said ("పచ్చిమిర్చి 2 కిలో" -> set_item green_chilli qty 2 kg, rate null).
- When the app just asked for an item's rate and they say a number ("80", "ఎనభై", "kilo 80"), that is set_item for
  THAT item with rate = the number, qty null, change "set".
- If the sentence is cut off, or you cannot tell which item or quantity was meant, use "unclear" with one short
  question (in the language they used). Never guess a number. Never ask about something they did not say.
- One sentence can hold several actions; output all of them in order.

Rules: never compute amounts or totals. Copy numbers exactly as spoken (convert number words to digits).
Use catalog keys when the product matches (any language or spelling); otherwise item null and give "name".
Write customer names as spoken (Telugu script stays Telugu). If nothing billing-related was said, use "unclear".`;

const EXAMPLES = [
  ["టమాట రెండు కిలోలు కిలో నలభై, onion one kg 35",
    { lang: "te", actions: [
      { op: "set_item", item: "tomato", qty: "2", unit: "kg", rate: "40", rate_qty: "1", rate_unit: "kg", total_price: null, change: "add" },
      { op: "set_item", item: "onion", qty: "1", unit: "kg", rate: "35", rate_qty: "1", rate_unit: "kg", total_price: null, change: "add" }] }],
  ["టమోటా కేజీ ముప్పై సెట్ చేయి",
    { lang: "te", actions: [{ op: "set_item", item: "tomato", qty: null, unit: null, rate: "30", rate_qty: "1", rate_unit: "kg", total_price: null, change: "set" }] }],
  ["ఉల్లిగడ్డ ఇంకో రెండు కిలోలు వెయ్యి, బిల్లు ఎంత అయింది",
    { lang: "te", actions: [{ op: "set_item", item: "onion", qty: "2", unit: "kg", rate: null, rate_qty: null, rate_unit: null, total_price: null, change: "add" },
      { op: "query", kind: "bill", item: null, customer: null }] }],
  ["నెక్స్ట్ కస్టమర్, ఇది క్యాష్",
    { lang: "te", actions: [{ op: "next_customer", mode: "cash" }] }],
  ["గౌతమ్ ఖాతా మొత్తం తీసేయి వాడు కట్టేశాడు",
    { lang: "te", actions: [{ op: "settle_account", customer: "గౌతమ్", mode: "cash" }] }],
  ["ఈ వారం లాభం ఎంత, ఏవి ఎక్కువ నడుస్తున్నాయి",
    { lang: "te", actions: [{ op: "analysis", kind: "profit", period: "week", item: null }, { op: "analysis", kind: "top", period: "week", item: null }] }],
  ["టమాట రెండు",
    { lang: "te", actions: [{ op: "unclear", question_te: "టమాట రెండు కిలోలా, రెండు రూపాయలా?", question_en: "Two kilos of tomato, or two rupees?" }] }],
  ["Ramesh ki rasko, phonepe lo 200 vesadu migatadi appu",
    { lang: "te", actions: [{ op: "save_bill", customer: "Ramesh", payments: [{ mode: "upi", amount: "200" }], rest: "credit" }] }],
  ["ఆ ఉల్లిపాయ వద్దు, బియ్యం ఇంకో కిలో వేయి",
    { lang: "te", actions: [{ op: "remove_item", item: "onion" },
      { op: "set_item", item: "rice", qty: "1", unit: "kg", rate: null, rate_qty: null, rate_unit: null, total_price: null, change: "add" }] }],
  ["tomato oka kilo taggincu, sugar 3 kilo cheyyi, 10 rupees discount",
    { lang: "te", actions: [
      { op: "set_item", item: "tomato", qty: "1", unit: "kg", rate: null, rate_qty: null, rate_unit: null, total_price: null, change: "reduce" },
      { op: "set_item", item: "sugar", qty: "3", unit: "kg", rate: null, rate_qty: null, rate_unit: null, total_price: null, change: "set" },
      { op: "discount", kind: "amount", value: "10" }] }],
];

function catalogText() {
  return ITEMS.filter((i) => i.category !== "lump").map((i) => {
    const said = [...new Set([...(i.extra || []), ...i.aliases.filter((a) => a !== i.english.toLowerCase() && a !== i.telugu)])].slice(0, 4);
    return `${i.key}=${i.english}/${i.telugu}${said.length ? `/${said.join("/")}` : ""}`;
  }).join("; ");
}

/** context: {bill: serialized bill|null, pending: string|null, customers: [names], history: [[said, reply]]} */
export function buildMessages(text, context = {}) {
  const bill = context.bill?.lines?.length
    ? context.bill.lines.map((l) => `${l.item} ${l.qty} ${l.unit} @ ${l.rate_label}`).join("; ")
    : "empty";
  const facts = [
    `Catalog: ${catalogText()}`,
    `Current bill: ${bill}`,
    context.pending ? `The app just asked: ${context.pending}` : null,
    context.customers?.length ? `Known customers: ${context.customers.slice(0, 60).join(", ")}` : null,
  ].filter(Boolean).join("\n");
  const messages = [{ role: "system", content: `${SYSTEM}\n\n${facts}` }];
  for (const [said, out] of EXAMPLES) {
    messages.push({ role: "user", content: said }, { role: "assistant", content: JSON.stringify(out) });
  }
  for (const [said, answer] of (context.history || []).slice(-2)) {
    messages.push({ role: "user", content: said }, { role: "assistant", content: answer });
  }
  messages.push({ role: "user", content: text });
  return messages;
}

// ---------------------------------------------------------------- calling

/** The first complete JSON object in the model's reply (it may add fences or words). */
export function extractJson(content) {
  const s = String(content || "").replace(/<think>[\s\S]*?<\/think>/g, "");
  const start = s.indexOf("{");
  if (start < 0) return null;
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) {
      try { return JSON.parse(s.slice(start, i + 1)); } catch { return null; }
    }
  }
  return null;
}

export async function callModel(messages, key, { fetchImpl = globalThis.fetch, timeoutMs = 15000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let resp;
  try {
    resp = await fetchImpl(LLM_URL, {
      method: "POST",
      signal: ctrl.signal,
      headers: { "api-subscription-key": key, "content-type": "application/json" },
      body: JSON.stringify({ model: LLM_MODEL, messages, temperature: 0.1, max_tokens: 700 }),
    });
  } catch {
    throw new LlmError("could not reach Sarvam", "network");
  } finally {
    clearTimeout(timer);
  }
  if (!resp.ok) {
    const fatal = [401, 402, 403].includes(resp.status);
    throw new LlmError(`Sarvam chat error ${resp.status}`, fatal ? "fatal" : "");
  }
  const body = await resp.json();
  const content = body?.choices?.[0]?.message?.content;
  const json = extractJson(content);
  if (!json || !Array.isArray(json.actions)) throw new LlmError("no JSON in the reply", "format");
  return json;
}

// ---------------------------------------------------------------- grounding

/** Every number the transcript contains (digits or words), with kg<->g, L<->ml forms
 *  and "1 kg 200 g" style sums. */
export function groundedNumbers(text) {
  const nums = lex(tokenize(text)).filter((l) => l.kind === "NUM").map((l) => l.value);
  for (const m of String(text).matchAll(/\d+(?:\.\d+)?/g)) nums.push(F(m[0]));
  const out = new Set();
  const add = (v) => { try { out.add(F(v.toString()).toString()); } catch { /* not a number */ } };
  for (const n of nums) { add(n); add(n.div(1000)); add(n.mul(1000)); }
  for (const a of nums) for (const b of nums) if (!a.eq(b)) add(a.add(b.div(1000)));
  add(F(1)); // "kilo tomato" = 1 kilo; a rate is per 1 unit
  return out;
}

const num = (v) => {
  if (v === null || v === undefined || v === "") return null;
  try { const f = F(String(v).replace(/[₹,\s]/g, "")); return f.gt(0) ? f : null; } catch { return undefined; }
};

/**
 * Checks the model's actions and turns them into the assistant's commands.
 * Returns {commands, lang, newItems} or null when anything is invented or malformed.
 */
export function toCommands(json, text) {
  const allowed = groundedNumbers(text);
  const ok = (f) => f === null || allowed.has(f.toString());
  const lang = json.lang === "en" ? "en" : "te";
  const commands = [];
  const newItems = [];
  let order = null;
  const flush = () => { if (order) { commands.push(order); order = null; } };
  const base = (intent, extra = {}) => ({ intent, lines: [], correction: false, addMore: false, payment: null,
    query: null, removed: [], unresolved: [], lang, barePrice: null, barePriceUnit: null,
    payments: [], rest: null, customer: null, amount: null, ...extra });

  for (const a of json.actions.slice(0, 20)) {
    if (!a || typeof a !== "object") return null;
    if (a.op === "set_item") {
      let qty = num(a.qty), rate = num(a.rate), rateQty = num(a.rate_qty), total = num(a.total_price);
      // a "total" with no quantity can only be the price per unit ("potato rate 50")
      // a "total" with no quantity: "rate"/"dhara" said -> it is the price; otherwise that much
      // worth at the saved price (the assistant works it out, or takes it as the price if none)
      if (qty === null && rate === null && total && hasRateWord(text)) { rate = total; total = null; }
      if ([qty, rate, rateQty, total].includes(undefined)) return null;
      if (![qty, rate, rateQty, total].every(ok)) return null;
      const unit = UNITS.includes(a.unit) ? a.unit : null;
      const rateUnit = UNITS.includes(a.rate_unit) ? a.rate_unit : null;
      let key = a.item && ITEMS_BY_KEY[a.item] ? a.item : null;
      if (!key) {
        const name = String(a.name || "").trim();
        if (!name || name.length > 40) return null;
        key = `new:${name}`; // created by the caller, with this unit
        newItems.push({ key, name, unit: unit || rateUnit || Unit.PIECE });
      }
      if (qty === null && rate === null && total === null) return null;
      order ||= base("order");
      order.lines.push({
        item: key, qty, unit, price: total ?? rate, priceUnit: total ? null : rateUnit,
        pricePerQty: total ? F(1) : (rateQty || F(1)), priceIsTotal: Boolean(total), bares: [],
        change: ["add", "set", "reduce"].includes(a.change) ? a.change : (a.add ? "add" : undefined),
        // a word the shopkeeper used for a catalog item; kept only if it really is in the sentence
        said: key && !key.startsWith("new:") && typeof a.said === "string" && a.said.trim().length > 1
          && String(text).toLowerCase().includes(a.said.trim().toLowerCase()) ? a.said.trim().slice(0, 30) : null,
      });
      continue;
    }
    flush();
    if (a.op === "remove_item") {
      if (!ITEMS_BY_KEY[a.item]) return null;
      commands.push(base("remove", { removed: [a.item] }));
    } else if (a.op === "remove_last") {
      commands.push(base("remove_last"));
    } else if (a.op === "undo") {
      commands.push(base("undo"));
    } else if (a.op === "discount") {
      const value = num(a.value);
      if (value === undefined || (value && !ok(value))) return null;
      commands.push(base("discount", { discount: value ? { kind: a.kind === "percent" ? "percent" : "amount", value: value.toString() } : null }));
    } else if (a.op === "purchase") {
      const qty = num(a.qty), rate = num(a.rate), total = num(a.total_price);
      if ([qty, rate, total].includes(undefined) || !qty || ![qty, rate, total].every(ok)) return null;
      let key = a.item && ITEMS_BY_KEY[a.item] ? a.item : null;
      const unit = UNITS.includes(a.unit) ? a.unit : null;
      if (!key) {
        const name = String(a.name || "").trim();
        if (!name || name.length > 40) return null;
        key = `new:${name}`;
        newItems.push({ key, name, unit: unit || Unit.PIECE });
      }
      commands.push(base("purchase", { lines: [{ item: key, qty, unit, price: total ?? rate, priceUnit: total ? null : unit,
        pricePerQty: F(1), priceIsTotal: Boolean(total), bares: [] }], supplier: a.supplier ? String(a.supplier).trim().slice(0, 40) : null,
        credit: Boolean(a.credit), payment: "cash" }));
    } else if (a.op === "expense") {
      const amount = num(a.amount);
      if (!amount || !ok(amount)) return null;
      commands.push(base("expense", { amount: amount.toString(), note: String(a.note || "").slice(0, 60),
        category: ["rent", "electricity", "transport", "salary", "food", "stock", "other"].includes(a.category) ? a.category : null,
        payment: a.mode === "upi" ? "upi" : "cash" }));
    } else if (a.op === "stock") {
      if (!["page", "value", "running_out", "reorder", "dead", "days_left", "item"].includes(a.kind)) return null;
      commands.push(base("stock", { query: { kind: a.kind, item: ITEMS_BY_KEY[a.item] ? a.item : null } }));
    } else if (a.op === "navigate") {
      if (!["bill", "book", "stock", "khata", "prices", "settings"].includes(a.page)) return null;
      commands.push(base("navigate", { page: a.page }));
    } else if (a.op === "help") {
      commands.push(base("help", { topic: String(a.topic || "overview") }));
    } else if (a.op === "stock_set" || a.op === "stock_cost" || a.op === "stock_alert") {
      const value = num(a.op === "stock_cost" ? a.cost : a.qty);
      if (!value || !ok(value) || !ITEMS_BY_KEY[a.item]) return null;
      commands.push(base(a.op, { item: a.item, value: value.toString(), unit: UNITS.includes(a.unit) ? a.unit : null }));
    } else if (a.op === "history") {
      commands.push(base("history", { filter: { period: ["today", "yesterday", "week", "month", "all"].includes(a.period) ? a.period : "all",
        mode: ["cash", "upi", "credit"].includes(a.mode) ? a.mode : "all" } }));
    } else if (a.op === "open_bill") {
      const id = num(a.id);
      if (!id || !ok(id)) return null;
      commands.push(base("open_bill", { id: Number(id.toString()) }));
    } else if (a.op === "settle_account") {
      if (!a.customer) return null;
      commands.push(base("settle", { customer: String(a.customer).trim().slice(0, 40), payment: a.mode === "upi" ? "upi" : "cash" }));
    } else if (a.op === "next_customer") {
      commands.push(base("next_customer", { payment: MODES.includes(a.mode) ? a.mode : null }));
    } else if (a.op === "open_customer") {
      if (!a.customer) return null;
      commands.push(base("open_customer", { customer: String(a.customer).trim().slice(0, 40) }));
    } else if (a.op === "analysis" && a.kind === "stock") { // stock questions belong to the stock page
      commands.push(base("stock", { query: { kind: ITEMS_BY_KEY[a.item] ? "item" : "page", item: ITEMS_BY_KEY[a.item] ? a.item : null } }));
    } else if (a.op === "analysis") {
      if (!["profit", "explain", "top", "sales"].includes(a.kind)) return null;
      commands.push(base("analysis", { query: { kind: a.kind, period: ["today", "yesterday", "week", "month"].includes(a.period) ? a.period : "today",
        item: ITEMS_BY_KEY[a.item] ? a.item : null } }));
    } else if (a.op === "price_query") {
      if (!ITEMS_BY_KEY[a.item]) return null;
      commands.push(base("price_query", { item: a.item }));
    } else if (a.op === "clear_bill") {
      commands.push(base("cancel"));
    } else if (a.op === "save_bill") {
      const payments = [];
      for (const p of Array.isArray(a.payments) ? a.payments : []) {
        const amount = num(p?.amount);
        if (!MODES.includes(p?.mode) || !amount || !ok(amount)) return null;
        payments.push({ mode: p.mode, amount: amount.toString() });
      }
      const rest = MODES.includes(a.rest) ? a.rest : null;
      commands.push(base("confirm", { payments, rest, payment: rest || payments[0]?.mode || null,
        customer: a.customer ? String(a.customer).trim().slice(0, 40) : null }));
    } else if (a.op === "lump_sum") {
      const amount = num(a.amount);
      if (!amount || !ok(amount)) return null;
      commands.push(base("lump_sum", { customer: a.customer ? String(a.customer).trim().slice(0, 40) : null, amount: amount.toString(),
        payment: ["cash", "upi", "credit"].includes(a.mode) ? a.mode : null }));
    } else if (a.op === "customer_payment") {
      const amount = num(a.amount);
      if (!amount || !ok(amount) || !a.customer) return null;
      commands.push(base("customer_payment", { customer: String(a.customer).trim(), amount: amount.toString(),
        payment: a.mode === "upi" ? "upi" : "cash" }));
    } else if (a.op === "answer_name") {
      if (!a.customer) return null;
      commands.push(base("confirm", { customer: String(a.customer).trim().slice(0, 40), answerOnly: true }));
    } else if (a.op === "query") {
      const kinds = { bill: "read_bill", sales_today: "total", sales_yesterday: "total", item_sales: "item", due: "due" };
      if (!kinds[a.kind]) return null;
      if (a.kind === "bill") commands.push(base("read_bill"));
      else commands.push(base("query", { query: { kind: kinds[a.kind], day: a.kind === "sales_yesterday" ? "yesterday" : "today",
        item: ITEMS_BY_KEY[a.item] ? a.item : null, customer: a.customer || null } }));
    } else if (a.op === "unclear") {
      commands.push(base("unclear", { question: { te: String(a.question_te || ""), en: String(a.question_en || "") } }));
    } else {
      return null;
    }
  }
  flush();
  // a customer name must be one that was said (in any script): the model may not swap in another
  // known customer ("రమేష్ వంద కట్టాడు" must never become Suresh)
  if (commands.some((c) => c.customer && !nameWasSaid(c.customer, text))) return null;
  // unsure about any part: ask, and do none of it (no half-done sentence)
  const unclear = commands.find((c) => c.intent === "unclear");
  if (unclear) return { commands: [unclear], lang, newItems: [] };
  return commands.length ? { commands, lang, newItems } : null;
}

const skeleton = (s) => teToLatin(String(s || "")).toLowerCase().replace(/[^a-z]/g, "").replace(/[aeiou]/g, "").replace(/(.)\1+/g, "$1");
/** "Ramesh" said as "రమేష్", "ramesh garu", "Rameshki": compared by consonant sound. */
export function nameWasSaid(name, text) {
  const first = skeleton(String(name).trim().split(/\s+/)[0]);
  if (first.length < 2) return true; // too short to check
  return skeleton(text).includes(first.slice(0, Math.max(2, Math.min(4, first.length))));
}

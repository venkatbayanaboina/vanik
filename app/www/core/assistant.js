// The dialogue: a port of mandimate/assistant.py. One utterance in, one reply
// and the updated bill out. Arithmetic only in billing.js; every reply says which
// price was used; a correction changes exactly what was named; nothing is saved
// until the vendor confirms.

import { F, Frac } from "./frac.js";
import { Bill, BillingError, Line, Rate, Unit, convertible, describeQty, fmtMoney, fmtQty, toBase } from "./billing.js";
import { ITEMS_BY_KEY, LUMP_ITEM, nameProblem, normalise, parse, setCustomItems } from "./parser.js";
import { addDays, istTime } from "./store.js";
import { accountTimeline, analyse, periodRange, stockReport } from "./analytics.js";
import { HELP } from "./help.js";
import { teToLatin } from "./names.js";

const PAYMENT_TE = { cash: "నగదు", upi: "యూపీఐ", credit: "అప్పు" };
const PAYMENT_EN = { cash: "cash", upi: "UPI", credit: "credit" };
const UNIT_TE = { kg: "కిలో", g: "గ్రాములు", piece: "", dozen: "డజను", bunch: "కట్టలు", l: "లీటర్", ml: "ఎంఎల్", packet: "ప్యాకెట్లు" };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export const teName = (item) => ITEMS_BY_KEY[item]?.telugu ?? item;
export const enName = (item) => ITEMS_BY_KEY[item]?.english ?? item;

const TE_FRACTIONS = [["0.5", "అర"], ["0.25", "పావు"], ["0.75", "ముప్పావు"]];

export function teQty(qty, unit) {
  let word = unit === Unit.PACKET && qty.eq(1) ? "ప్యాకెట్" : UNIT_TE[unit];
  if (unit === Unit.KG) {
    const frac = TE_FRACTIONS.find(([v]) => qty.eq(v));
    if (frac) return `${frac[1]} కిలో`;
    if (qty.gt(1)) word = "కిలోలు";
  }
  return `${fmtQty(qty)} ${word}`.trim();
}

export function teRate(rate) {
  if (rate.perUnit === Unit.KG || rate.perUnit === Unit.G) {
    const [, base] = toBase(rate.perQty, rate.perUnit);
    return `కిలో ${fmtMoney(rate.amount.div(base))} రూపాయలు`;
  }
  if (rate.perUnit === Unit.L || rate.perUnit === Unit.ML) {
    const [, base] = toBase(rate.perQty, rate.perUnit);
    return `లీటర్ ${fmtMoney(rate.amount.div(base))} రూపాయలు`;
  }
  const unitWord = { piece: "ఒక్కటి", dozen: "డజను", bunch: "కట్ట", packet: "ప్యాకెట్" }[rate.perUnit];
  if (!rate.perQty.eq(1)) return `${fmtQty(rate.perQty)} ${UNIT_TE[rate.perUnit]} ${fmtMoney(rate.amount)} రూపాయలు`;
  return `${unitWord} ${fmtMoney(rate.amount)} రూపాయలు`;
}

const teBills = (n) => (n === 1 ? `${n} బిల్లు` : `${n} బిల్లులు`);
const plural = (n, word) => (n === 1 ? `${n} ${word}` : `${n} ${word}s`);
const capitalize = (s) => s[0].toUpperCase() + s.slice(1);
const defaultBasis = (unit) => (unit === Unit.KG || unit === Unit.G ? Unit.KG : unit === Unit.ML ? Unit.L : unit);

export function serializeBill(bill) {
  return {
    lines: bill.lines.map((line) => ({
      item: line.item,
      english: enName(line.item),
      telugu: teName(line.item),
      qty: fmtQty(line.qty),
      unit: line.unit,
      qty_label: describeQty(line.qty, line.unit),
      rate: fmtMoney(line.rate.amount),
      rate_label: line.rate.label(),
      rate_unit: line.rate.perUnit,
      rate_per_qty: fmtQty(line.rate.perQty),
      rate_source: line.rateSource,
      amount: fmtMoney(line.amount),
    })),
    total: fmtMoney(bill.total),
    payable: fmtMoney(bill.payable),
    round_off: fmtMoney(bill.roundOff),
    discount: bill.discount ? fmtMoney(bill.discountAmount) : null,
    discount_label: bill.discount ? (bill.discount.kind === "percent" ? `${fmtQty(Frac.of(bill.discount.value))}%` : null) : null,
    warnings: bill.warnings(),
  };
}

function reply(intent, en, te, lang, extra = {}) {
  return { intent, en, te, lang, ok: true, source: "rules", bill: null, notes: [], query: null,
           awaiting_rate: [], saved_bill_id: null, short_en: null, short_te: null, ...extra };
}

/** The same JSON shape as the Python API's /api/command response. */
export function asDict(r) {
  return {
    intent: r.intent, ok: r.ok, lang: r.lang, source: r.source,
    reply: { en: r.en, te: r.te },
    speak: { en: r.short_en || r.en, te: r.short_te || r.te },
    bill: r.bill, notes: r.notes, query: r.query, awaiting_rate: r.awaiting_rate,
    saved_bill_id: r.saved_bill_id, payments: r.payments || null, customer: r.customer || null,
  };
}

/**
 * Profit and loss in plain sentences (Telugu and English): how the profit was
 * made, what pulled it up or down against the period before, what sold below
 * cost, and what is missing from the count.
 */
export function explainProfit(a) {
  const p = a.pnl;
  const P = { today: ["Today", "ఈరోజు"], yesterday: ["Yesterday", "నిన్న"], week: ["These 7 days", "ఈ 7 రోజుల్లో"], month: ["This month", "ఈ నెల"] }[a.period] || ["", ""];
  const r = (v) => fmtMoney(F(v).round(0));
  const en = [], te = [];
  if (!a.bills) return { en: [`${P[0]}: no sales yet.`], te: [`${P[1]} అమ్మకాలు లేవు.`] };
  en.push(`${P[0]} you sold ₹${r(p.sales)}${F(p.discount).gt(0) ? ` (after ₹${r(p.discount)} discount)` : ""}. The goods cost you ₹${r(p.cost_of_goods)}, so the profit on goods is ₹${r(p.gross_profit)}${p.margin != null ? ` (${p.margin}% margin)` : ""}.`);
  te.push(`${P[1]} ${r(p.sales)} రూపాయల అమ్మకాలు${F(p.discount).gt(0) ? ` (${r(p.discount)} తగ్గింపు తర్వాత)` : ""}. ఆ సరుకు కొన్న ధర ${r(p.cost_of_goods)}, కాబట్టి సరుకు మీద లాభం ${r(p.gross_profit)} రూపాయలు${p.margin != null ? ` (${p.margin}% మార్జిన్)` : ""}.`);
  const cats = Object.entries(p.expenses_by_category).slice(0, 3);
  const netNeg = F(p.net).lt(0);
  if (F(p.expenses).gt(0)) {
    en.push(`Expenses were ₹${r(p.expenses)}${cats.length ? ` (${cats.map(([k, v]) => `${EXPENSE_LABEL[k]?.[0] || k} ₹${r(v)}`).join(", ")})` : ""}, leaving a net ${netNeg ? "loss" : "profit"} of ₹${r(F(p.net).lt(0) ? F(0).sub(F(p.net)) : p.net)}.`);
    te.push(`ఖర్చులు ${r(p.expenses)}${cats.length ? ` (${cats.map(([k, v]) => `${EXPENSE_LABEL[k]?.[1] || k} ${r(v)}`).join(", ")})` : ""}, కాబట్టి నికర ${netNeg ? "నష్టం" : "లాభం"} ${r(F(p.net).lt(0) ? F(0).sub(F(p.net)) : p.net)} రూపాయలు.`);
    if (netNeg) {
      en.push(`The loss is because expenses (₹${r(p.expenses)}) were more than the profit on goods (₹${r(p.gross_profit)}).`);
      te.push(`నష్టానికి కారణం: ఖర్చులు (${r(p.expenses)}) సరుకు మీద లాభం (${r(p.gross_profit)}) కంటే ఎక్కువ.`);
    }
  } else {
    en.push("No expenses were recorded, so this is also the net profit.");
    te.push("ఖర్చులు రాయలేదు, కాబట్టి ఇదే నికర లాభం.");
  }
  const ch = F(p.profit_change);
  if (a.previous.bills && !ch.eq(0)) {
    const up = ch.gt(0);
    const why = (up ? p.up : p.down).slice(0, 2);
    en.push(`Profit is ${up ? "up" : "down"} ₹${r(up ? ch : F(0).sub(ch))} from before${why.length ? `, mainly ${why.map((d) => `${d.english} ${F(d.change).gt(0) ? "+" : "−"}₹${r(F(d.change).gt(0) ? d.change : F(0).sub(F(d.change)))}`).join(", ")}` : ""}.`);
    te.push(`ముందుతో పోలిస్తే లాభం ${r(up ? ch : F(0).sub(ch))} రూపాయలు ${up ? "పెరిగింది" : "తగ్గింది"}${why.length ? `, ముఖ్యంగా ${why.map((d) => `${d.telugu} ${F(d.change).gt(0) ? "+" : "−"}${r(F(d.change).gt(0) ? d.change : F(0).sub(F(d.change)))}`).join(", ")}` : ""}.`);
  }
  for (const l of p.loss_items.slice(0, 3)) {
    en.push(`${l.english} lost ₹${r(l.loss)}: sold at about ₹${r(l.sell)}/${l.unit} but cost ₹${r(l.cost)}/${l.unit}. Raise its price.`);
    te.push(`${l.telugu} మీద ${r(l.loss)} రూపాయల నష్టం: ${l.unit} ${r(l.sell)}కి అమ్మారు, కానీ కొన్నది ${r(l.cost)}. ధర పెంచండి.`);
  }
  if (p.low_margin.length) {
    en.push(`Very small margin (under 10%): ${p.low_margin.map((i) => `${i.english} ${i.margin}%`).join(", ")}.`);
    te.push(`చాలా తక్కువ మార్జిన్ (10% లోపు): ${p.low_margin.map((i) => `${i.telugu} ${i.margin}%`).join(", ")}.`);
  }
  if (F(p.uncosted_sales).gt(0)) {
    const names = p.uncosted_items.slice(0, 4);
    en.push(`₹${r(p.uncosted_sales)} of sales (${names.map((i) => i.english).join(", ")}) have no cost price, so they are not counted in profit.`);
    te.push(`${r(p.uncosted_sales)} రూపాయల అమ్మకాలకు (${names.map((i) => i.telugu).join(", ")}) కొన్న ధర లేదు, అవి లాభంలో లెక్కలోకి రాలేదు.`);
  }
  return { en, te };
}

const rupee = (s) => (String(s).startsWith("-") ? `−₹${String(s).slice(1)}` : `₹${s}`);

export const EXPENSE_LABEL = {
  rent: ["Rent", "అద్దె"], electricity: ["Electricity", "కరెంట్"], transport: ["Transport", "రవాణా"],
  salary: ["Salary", "జీతం"], food: ["Tea/food", "టీ/భోజనం"], stock: ["Stock", "సరుకు"], other: ["Other", "ఇతర"],
};
const CATEGORY_WORDS = [
  ["electricity", /current|karent|electric|power|కరెంట్|కరెంటు/i], ["rent", /\brent\b|adde|addhe|అద్దె/i],
  ["transport", /transport|auto|lorry|tempo|bus|petrol|diesel|ఆటో|లారీ|పెట్రోల్/i],
  ["salary", /salary|jeetham|jitham|coolie|kuli|జీతం|కూలీ/i], ["food", /tea|chai|food|bhojanam|టీ|భోజనం/i],
];
export const expenseCategory = (note) => (CATEGORY_WORDS.find(([, re]) => re.test(note || "")) || ["other"])[0];

const NAME_NOISE = /\b(peru|meeda|mida|name|save|cheyyi|cheyi|rayi|raayi|garu|anna|amma|on|in|for|the|bill|please|account|khata)\b|పేరు|మీద|సేవ్|చేయి|చెయ్యి|రాయి|రాయండి|గారు|అన్న|ఖాతా|[.,!?]/giu;

/** "రమేష్ పేరు మీద" / "Ramesh garu" -> "రమేష్" / "Ramesh"; "" if it does not look like a name. */
export function cleanName(text) {
  const t = String(text || "").normalize("NFC").replace(NAME_NOISE, " ").replace(/\s+/g, " ").trim();
  if (!t || /\d/.test(t) || t.split(" ").length > 3) return "";
  return t.replace(/(^|\s)([a-z])/g, (_, s, c) => s + c.toUpperCase());
}

export class Assistant {
  constructor(store) {
    this.store = store;
  }

  handle(text, vendor = "demo") {
    return this.run(parse(text), text, vendor);
  }

  /** Runs an already-understood command (from the rules or the language model). */
  run(cmd, text, vendor = "demo", source = "rules") {
    const before = this._snapshot(vendor);
    let r = this._pending(cmd, text, vendor) || this._dispatch(cmd, vendor);
    // not understood, but it names a customer ("గౌతమ్", "Ramesh enni bills"): show their account
    if (r.intent === "unknown") {
      const words = String(text || "").normalize("NFC").replace(/[.,!?]/g, " ").split(/\s+/).filter((w) => w.length > 1);
      for (let i = 0; i < words.length; i++) {
        const who = (i + 1 < words.length && this.store.customerByName(vendor, `${words[i]} ${words[i + 1]}`, false))
          || this.store.customerByName(vendor, words[i], false);
        if (who) { r = this._customerSummary(vendor, who, cmd.lang); break; }
      }
    }
    if (cmd.intent !== "undo" && r.intent !== "confirm") {
      const after = this._snapshot(vendor);
      if (after !== before) {
        const session = this.store.getSession(vendor);
        this.store.setSession(vendor, { ...session, undo: [...(session.undo || []), before].slice(-15) });
      }
    }
    r.source = r.source === "rules" ? source : r.source;
    if (r.bill === null) {
      const draft = this.store.loadDraft(vendor);
      r.bill = draft.lines.length ? serializeBill(draft) : null;
    }
    r.awaiting_rate = this.store.getSession(vendor).awaiting_rate || [];
    this.store.log(vendor, text, r.intent, r.source, r.en);
    return r;
  }

  _snapshot(vendor) {
    const d = this.store.loadDraft(vendor);
    return JSON.stringify({ lines: d.lines.map((l) => l.toJSON()), discount: d.discountJSON() });
  }

  _undo(vendor, lang) {
    const session = this.store.getSession(vendor);
    const stack = session.undo || [];
    if (!stack.length) return reply("undo", "Nothing to undo.", "వెనక్కి తీసుకోవడానికి ఏమీ లేదు.", lang, { ok: false });
    const snap = JSON.parse(stack[stack.length - 1]);
    const bill = new Bill(snap.lines.map(Line.fromJSON), Bill.discountFrom(snap.discount));
    this.store.saveDraft(vendor, bill);
    this.store.setSession(vendor, { ...session, undo: stack.slice(0, -1), awaiting_rate: [], pending_save: null });
    return reply("undo", bill.lines.length ? `Undone. Total ₹${fmtMoney(bill.payable)}.` : "Undone. The bill is empty.",
      bill.lines.length ? `వెనక్కి తీసుకున్నాను. మొత్తం ${fmtMoney(bill.payable)} రూపాయలు.` : "వెనక్కి తీసుకున్నాను. బిల్లు ఖాళీ.", lang);
  }

  _discount(vendor, discount, lang) {
    const draft = this.store.loadDraft(vendor);
    if (!draft.lines.length) return reply("discount", "There is no open bill.", "బిల్లు లేదు.", lang, { ok: false });
    if (discount && discount.kind === "percent" && F(discount.value).gt(100)) {
      return reply("discount", "A discount cannot be more than 100%.", "100% కంటే ఎక్కువ తగ్గింపు కుదరదు.", lang, { ok: false });
    }
    draft.discount = discount ? { kind: discount.kind, value: F(discount.value) } : null;
    this.store.saveDraft(vendor, draft);
    if (!discount) {
      return reply("discount", `Discount removed. Total ₹${fmtMoney(draft.payable)}.`,
        `తగ్గింపు తీసేశాను. మొత్తం ${fmtMoney(draft.payable)} రూపాయలు.`, lang);
    }
    const label = discount.kind === "percent" ? `${fmtQty(F(discount.value))}%` : `₹${fmtMoney(F(discount.value))}`;
    const pct = discount.kind === "percent";
    return reply("discount", `Discount ${label}${pct ? ` (₹${fmtMoney(draft.discountAmount)})` : ""}. Total ₹${fmtMoney(draft.payable)}.`,
      `${label} తగ్గింపు${pct ? ` (${fmtMoney(draft.discountAmount)} రూపాయలు)` : ""}. మొత్తం ${fmtMoney(draft.payable)} రూపాయలు.`, lang);
  }

  // ------------------------------------------------------------------ stock + money out

  _purchase(vendor, cmd, lang) {
    const en = [], te = [], notes = [];
    const supplier = cmd.supplier ? this.store.customerByName(vendor, cmd.supplier, true, "supplier") : null;
    for (const pl of cmd.lines) {
      const item = ITEMS_BY_KEY[pl.item];
      if (!item || pl.qty === null) { notes.push(`${item?.english || pl.item}: how much came in?`); continue; }
      const unit = pl.unit || item.defaultUnit;
      let total = null;
      const rate = this._rateFor({ ...pl, unit });
      if (rate) {
        try { total = new Line(pl.item, pl.qty, unit, rate).amount; } catch (e) {
          if (!(e instanceof BillingError)) throw e;
          notes.push(`${item.english}: ${e.message}`); continue;
        }
      }
      this.store.purchase(vendor, { item: pl.item, qty: pl.qty, unit, total: total ? total.toString() : null,
        supplierId: supplier?.id || null, credit: cmd.credit, mode: cmd.payment || "cash" });
      const st = this.store.stock(vendor)[pl.item];
      const [dim] = toBase(F(1), unit);
      const now = `${fmtQty(F(st.qty).round(3))} ${{ weight: "kg", volume: "L", count: "", bunch: "", packet: "" }[dim]}`.trim();
      en.push(`Stock in: ${item.english} ${describeQty(pl.qty, unit)}${total ? ` for ₹${fmtMoney(total)}` : ""}. Now ${now}.`);
      te.push(`${item.telugu} ${teQty(pl.qty, unit)} వచ్చింది${total ? `, ${fmtMoney(total)} రూపాయలు` : ""}. ఇప్పుడు నిల్వ ${now}.`);
      if (!total) notes.push(`${item.english}: say the cost too, to see profit.`);
    }
    if (supplier && cmd.credit) {
      const owe = this.store.balance(vendor, supplier.id);
      en.push(`You owe ${supplier.name} ₹${fmtMoney(owe)}.`);
      te.push(`${supplier.name} కి ${fmtMoney(owe)} రూపాయలు బాకీ.`);
    }
    if (!en.length) return reply("purchase", notes.join(" ") || "Which item came in?", "ఏ సరుకు వచ్చింది, ఎంత?", lang, { ok: false });
    return reply("purchase", en.join(" "), te.join(" "), lang, { notes });
  }

  _expense(vendor, cmd, lang) {
    const amount = F(cmd.amount);
    const note = String(cmd.note || "").trim();
    // paying a supplier we owe: "Ravi ki 1000 ichanu"
    const supplier = note ? this.store.customers(vendor).find((c) => c.kind === "supplier"
      && note.toLowerCase().split(" ").includes(c.name.toLowerCase())) : null;
    if (supplier) {
      this.store.payOut(vendor, supplier.id, amount.toString(), cmd.payment || "cash");
      const owe = this.store.balance(vendor, supplier.id);
      return reply("expense", `Paid ${supplier.name} ₹${fmtMoney(amount)}. Still owe ₹${fmtMoney(owe)}.`,
        `${supplier.name} కి ${fmtMoney(amount)} ఇచ్చారు. ఇంకా బాకీ ${fmtMoney(owe)} రూపాయలు.`, lang);
    }
    const category = cmd.category || expenseCategory(note);
    this.store.addExpense(vendor, { amount: amount.toString(), category, note, mode: cmd.payment || "cash" });
    const [ce, ct] = EXPENSE_LABEL[category] || EXPENSE_LABEL.other;
    return reply("expense", `Expense noted: ${ce}${note && ce.toLowerCase() !== note.toLowerCase() ? ` (${note})` : ""} ₹${fmtMoney(amount)}.`,
      `ఖర్చు రాశాను: ${ct} ${fmtMoney(amount)} రూపాయలు.`, lang);
  }

  _analysis(vendor, q, lang) {
    const a = analyse(this.store, vendor, q.period || "today");
    const P = { today: ["Today", "ఈరోజు"], yesterday: ["Yesterday", "నిన్న"], week: ["This week", "ఈ వారం"], month: ["This month", "ఈ నెల"] }[a.period] || ["", ""];
    const change = (v, en) => (v == null ? "" : en ? ` (${v >= 0 ? "+" : ""}${v}% vs before)` : ` (ముందుతో ${v >= 0 ? "+" : ""}${v}%)`);
    if (q.kind === "stock") {
      const stock = this.store.stock(vendor);
      if (q.item) {
        const st = stock[q.item];
        if (!st) return reply("analysis", `No stock recorded for ${enName(q.item)}.`, `${teName(q.item)} నిల్వ రాయలేదు.`, lang, { ok: false });
        const u = { weight: "kg", volume: "L", count: "pcs", bunch: "bunches", packet: "packets" }[st.dimension];
        return reply("analysis", `${enName(q.item)} stock: ${fmtQty(F(st.qty).round(3))} ${u}.`, `${teName(q.item)} నిల్వ: ${fmtQty(F(st.qty).round(3))} ${u}.`, lang, { query: { kind: "stock" } });
      }
      if (!a.low_stock.length) return reply("analysis", "No item is low on stock.", "ఏ సరుకూ తక్కువ లేదు.", lang, { query: { kind: "stock" } });
      return reply("analysis", `Low stock: ${a.low_stock.map((i) => `${i.english} ${i.qty_label}`).join(", ")}.`,
        `తక్కువ నిల్వ: ${a.low_stock.map((i) => `${i.telugu} ${i.qty_label}`).join(", ")}.`, lang, { query: { kind: "stock" } });
    }
    if (!a.bills) return reply("analysis", `${P[0]}: no sales yet.`, `${P[1]} అమ్మకాలు లేవు.`, lang, { query: { kind: q.kind, period: a.period } });
    if (q.kind === "top") {
      const top = a.top_items.slice(0, 3);
      return reply("analysis", `${P[0]} best sellers: ${top.map((i) => `${i.english} ₹${i.revenue} (${i.qty_label})`).join(", ")}.`,
        `${P[1]} ఎక్కువ అమ్మినవి: ${top.map((i) => `${i.telugu} ${i.revenue} రూపాయలు`).join(", ")}.`, lang, { query: { kind: "top", period: a.period } });
    }
    if (q.kind === "explain") {
      const x = explainProfit(a);
      return reply("analysis", x.en.join(" "), x.te.join(" "), lang, { query: { kind: "explain", period: a.period },
        short_en: x.en.slice(0, 2).join(" "), short_te: x.te.slice(0, 2).join(" ") });
    }
    if (q.kind === "profit") {
      const partial = a.cost_coverage < 100;
      return reply("analysis",
        `${P[0]}: sales ₹${a.revenue}, profit ₹${a.profit}${change(a.change.profit, true)}, expenses ₹${a.expenses}, net ${rupee(a.net_profit)}.`
          + (partial ? ` Profit counts items with a cost price (${a.cost_coverage}% of sales).` : ""),
        `${P[1]}: అమ్మకాలు ${a.revenue}, లాభం ${a.profit}${change(a.change.profit, false)}, ఖర్చులు ${a.expenses}, నికర ${a.net_profit.startsWith("-") ? "నష్టం" : "లాభం"} ${a.net_profit.replace("-", "")} రూపాయలు.`
          + (partial ? ` కొన్ని సరుకులకు కొన్న ధర లేదు.` : ""),
        lang, { query: { kind: "profit", period: a.period } });
    }
    return reply("analysis", `${P[0]}: ${plural(a.bills, "bill")}, sales ₹${a.revenue}${change(a.change.revenue, true)}, average bill ₹${a.avg_bill}.`,
      `${P[1]}: ${teBills(a.bills)}, అమ్మకాలు ${a.revenue} రూపాయలు${change(a.change.revenue, false)}.`, lang, { query: { kind: "sales", period: a.period } });
  }

  /** Answers about stock; the screen opens the Stock page alongside. */
  _stock(vendor, q, lang) {
    const r = stockReport(this.store, vendor);
    const extra = { query: { kind: "stock", view: q.kind, item: q.item || null } };
    const list = (rows, f) => rows.slice(0, 4).map(f).join(", ");
    const U = (row) => (lang === "te" ? { kg: "కిలో", L: "లీటర్", pcs: "", bunches: "కట్టలు", packets: "ప్యాకెట్లు" }[row.unit] ?? row.unit : row.unit);
    if (!r.items) return reply("stock", "No stock recorded yet. Say: \"50 kilo rice came, 45 a kilo\".", "ఇంకా నిల్వ రాయలేదు. చెప్పండి: \"50 కిలో బియ్యం వచ్చింది, కిలో 45\".", lang, { ...extra, ok: false });
    if (q.kind === "value") {
      return reply("stock", `Stock worth ₹${fmtMoney(F(r.value).round(0))} at cost, ${plural(r.items, "item")}${F(r.dead_value).gt(0) ? `; ₹${fmtMoney(F(r.dead_value).round(0))} of it is not selling` : ""}.`,
        `కొన్న ధరకు నిల్వ విలువ ${fmtMoney(F(r.value).round(0))} రూపాయలు, ${r.items} సరుకులు${F(r.dead_value).gt(0) ? `; అందులో ${fmtMoney(F(r.dead_value).round(0))} అమ్ముడుపోవట్లేదు` : ""}.`, lang, extra);
    }
    if (q.kind === "running_out") {
      if (!r.running_out.length) return reply("stock", "Nothing is running out.", "ఏదీ అయిపోవట్లేదు.", lang, extra);
      return reply("stock", `Running out: ${list(r.running_out, (x) => `${x.english} ${x.qty} ${x.unit}${x.days_left != null ? ` (${x.days_left} days)` : ""}`)}.`,
        `అయిపోతున్నవి: ${list(r.running_out, (x) => `${x.telugu} ${x.qty} ${U(x)}${x.days_left != null ? ` (${x.days_left} రోజులు)` : ""}`)}.`, lang, extra);
    }
    if (q.kind === "reorder") {
      if (!r.reorder.length) return reply("stock", "Nothing needs reordering for the next 7 days.", "వచ్చే 7 రోజులకు ఏమీ కొనాల్సిన అవసరం లేదు.", lang, extra);
      return reply("stock", `For the next 7 days, buy: ${list(r.reorder, (x) => `${x.english} ${x.reorder} ${x.unit}`)}.`,
        `వచ్చే 7 రోజులకు కొనాల్సినవి: ${list(r.reorder, (x) => `${x.telugu} ${x.reorder} ${U(x)}`)}.`, lang, extra);
    }
    if (q.kind === "dead") {
      if (!r.dead.length) return reply("stock", "Everything in stock sold in the last 30 days.", "నిల్వలో ఉన్నవన్నీ 30 రోజుల్లో అమ్ముడుపోయాయి.", lang, extra);
      return reply("stock", `Not sold in 30 days: ${list(r.dead, (x) => `${x.english} ${x.qty} ${x.unit}`)}.`,
        `30 రోజుల్లో అమ్ముడుపోనివి: ${list(r.dead, (x) => `${x.telugu} ${x.qty} ${U(x)}`)}.`, lang, extra);
    }
    if (q.kind === "days_left" || q.kind === "item") {
      const x = r.all.find((row) => row.item === q.item);
      if (!x) return reply("stock", `No stock recorded for ${enName(q.item)}.`, `${teName(q.item)} నిల్వ రాయలేదు.`, lang, { ...extra, ok: false });
      const days = x.days_left != null ? ` That is about ${x.days_left} days at ${x.per_day} ${x.unit} a day.` : x.status === "dead" ? " It has not sold in 30 days." : "";
      const daysTe = x.days_left != null ? ` రోజుకు ${x.per_day} ${U(x)} చొప్పున సుమారు ${x.days_left} రోజులు వస్తుంది.` : x.status === "dead" ? " 30 రోజులుగా అమ్ముడుపోలేదు." : "";
      return reply("stock", `${x.english}: ${x.qty} ${x.unit} in stock.${days}`, `${x.telugu}: ${x.qty} ${U(x)} నిల్వ ఉంది.${daysTe}`, lang, extra);
    }
    return reply("stock", `Stock worth ₹${fmtMoney(F(r.value).round(0))}. ${r.out + r.low ? `${r.out + r.low} running low.` : "Nothing running low."}`,
      `నిల్వ విలువ ${fmtMoney(F(r.value).round(0))} రూపాయలు. ${r.out + r.low ? `${r.out + r.low} సరుకులు తక్కువ.` : "ఏదీ తక్కువ లేదు."}`, lang, extra);
  }

  _priceQuery(vendor, item, lang) {
    const onBill = this.store.loadDraft(vendor).find(item);
    const p = onBill ? { rate: onBill.rate } : this.store.getPrice(vendor, item);
    if (!p) return reply("price_query", `No price saved for ${enName(item)} yet.`, `${teName(item)} ధర ఇంకా లేదు.`, lang, { ok: false });
    return reply("price_query", `${enName(item)}: ${p.rate.label()}.`, `${teName(item)} ${teRate(p.rate)}.`, lang);
  }

  _removeLast(vendor, lang) {
    const draft = this.store.loadDraft(vendor);
    const last = draft.lines[draft.lines.length - 1];
    if (!last) return reply("remove", "The bill is empty.", "బిల్లు ఖాళీ.", lang, { ok: false });
    return this._remove(vendor, [last.item], lang);
  }

  _dispatch(cmd, vendor) {
    const lang = cmd.lang;
    if (cmd.intent === "undo") return this._undo(vendor, lang);
    if (cmd.intent === "open_customer") {
      const who = this.store.customerByName(vendor, cmd.customer, false);
      if (!who && cmd.fallback === "read_bill") return this._readBill(vendor, lang);
      if (!who && cmd.fallback === "history") return this._history(vendor, { period: "all", mode: "all" }, lang);
      if (!who) return reply("open_customer", `I have no customer called ${cmd.customer}.`, `${cmd.customer} అనే కస్టమర్ లేరు.`, lang, { ok: false });
      return this._customerSummary(vendor, who, lang);
    }
    if (cmd.intent === "settle") return this._settle(vendor, cmd.customer, cmd.payment, lang);
    if (cmd.intent === "add_alias") {
      const item = ITEMS_BY_KEY[cmd.item];
      if (!item) return reply("add_alias", "Which item?", "ఏ సరుకు?", lang, { ok: false });
      const why = nameProblem(cmd.name, cmd.item);
      if (why.startsWith("taken:")) {
        return reply("add_alias", `"${cmd.name}" already means ${enName(why.slice(6))}.`, `"${cmd.name}" అంటే ఇప్పటికే ${teName(why.slice(6))}.`, lang, { ok: false });
      }
      if (why) return reply("add_alias", `"${cmd.name}" can't be a name: it is a billing word.`, `"${cmd.name}" బిల్లు పదం, పేరుగా పెట్టలేను.`, lang, { ok: false });
      this.learnName(vendor, cmd.item, cmd.name);
      return reply("add_alias", `Got it: "${cmd.name}" means ${item.english}.`, `సరే: "${cmd.name}" అంటే ${item.telugu}. ఇకపై అర్థం చేసుకుంటాను.`, lang);
    }
    if (cmd.intent === "help") {
      const topic = HELP[cmd.topic] ? cmd.topic : "overview";
      const h = HELP[topic];
      return reply("help", h.en.join(" "), h.te.join(" "), lang, { query: { kind: "help", topic, page: h.page, target: h.target } });
    }
    if (cmd.intent === "stock_set" || cmd.intent === "stock_cost" || cmd.intent === "stock_alert") return this._stockEdit(vendor, cmd, lang);
    if (cmd.intent === "history") return this._history(vendor, cmd.filter || {}, lang);
    if (cmd.intent === "open_bill") {
      const b = this.store.getBill(vendor, cmd.id);
      if (!b) return reply("open_bill", `There is no bill #${cmd.id}.`, `బిల్లు ${cmd.id} లేదు.`, lang, { ok: false });
      const who = b.customerId ? this.store.getCustomer(vendor, b.customerId)?.name : null;
      return reply("open_bill", `Bill #${b.id}, ${b.day}: ₹${fmtMoney(b.bill.payable)}${who ? `, ${who}` : ""}.`,
        `బిల్లు ${b.id}, ${b.day}: ${fmtMoney(b.bill.payable)} రూపాయలు${who ? `, ${who}` : ""}.`, lang, { query: { kind: "bill", id: b.id } });
    }
    if (cmd.intent === "next_customer") {
      const draft = this.store.loadDraft(vendor);
      if (!draft.lines.length) {
        this.store.setSession(vendor, {});
        return reply("next_customer", "New bill. Go ahead.", "కొత్త బిల్లు సిద్ధం. చెప్పండి.", lang);
      }
      if (cmd.payment) return this._save(vendor, { rest: cmd.payment, explicit: true }, lang);
      const session = this.store.getSession(vendor);
      this.store.setSession(vendor, { ...session, pending_save: { payments: [], rest: null, customer: null, need: "rest" } });
      return reply("ask", `This bill is ₹${fmtMoney(draft.payable)}. Paid by cash, UPI or credit?`,
        `ఈ బిల్లు ${fmtMoney(draft.payable)} రూపాయలు. నగదా, యూపీఐనా, అప్పా?`, lang);
    }
    if (cmd.intent === "purchase") return this._purchase(vendor, cmd, lang);
    if (cmd.intent === "stock") return this._stock(vendor, cmd.query, lang);
    if (cmd.intent === "navigate") {
      const names = { bill: ["Bill", "బిల్లు"], book: ["Reports", "రిపోర్ట్"], prices: ["Items", "సరుకులు"], stock: ["Stock", "స్టాక్"], khata: ["Credit", "అప్పులు"], settings: ["Settings", "సెట్టింగ్స్"] }[cmd.page] || ["", ""];
      return reply("navigate", `Opening ${names[0]}.`, `${names[1]} తెరుస్తున్నాను.`, lang, { query: { kind: "navigate", page: cmd.page, period: cmd.period || null } });
    }
    if (cmd.intent === "expense") return this._expense(vendor, cmd, lang);
    if (cmd.intent === "analysis") return this._analysis(vendor, cmd.query, lang);
    if (cmd.intent === "discount") return this._discount(vendor, cmd.discount, lang);
    if (cmd.intent === "price_query") return this._priceQuery(vendor, cmd.item, lang);
    if (cmd.intent === "remove_last") return this._removeLast(vendor, lang);
    if (cmd.intent === "cancel") {
      this.store.setSession(vendor, {});
      const had = this.store.cancelDraft(vendor);
      return reply("cancel", had ? "Bill cleared." : "There was no open bill.",
        had ? "బిల్లు రద్దు చేశాను." : "తెరిచిన బిల్లు లేదు.", lang);
    }
    if (cmd.intent === "unclear") {
      return reply("unclear", cmd.question?.en || "Sorry, please say that again.",
        cmd.question?.te || "క్షమించండి, మళ్ళీ చెప్పండి.", lang, { ok: false });
    }
    if (cmd.intent === "confirm" && cmd.answerOnly) {
      return reply("unclear", "Noted the name, but no bill is waiting for it. Say 'save on <name>'.",
        "పేరు విన్నాను, కానీ సేవ్ చేయాల్సిన బిల్లు అడగలేదు. 'పేరు మీద సేవ్ చేయి' అని చెప్పండి.", lang, { ok: false });
    }
    if (cmd.intent === "lump_sum") return this._lumpSum(vendor, cmd, lang);
    // "Rajesh 500 credit" with no bill open: that amount on Rajesh, as a bill of its own
    if (cmd.intent === "confirm" && cmd.lump?.customer && !this.store.loadDraft(vendor).lines.length
        && !(this.store.getSession(vendor).awaiting_rate || []).length) {
      const mode = cmd.payments?.[0]?.mode || cmd.payment || "credit";
      return this._lumpSum(vendor, { ...cmd, customer: cmd.lump.customer, amount: cmd.lump.amount, payment: mode }, lang);
    }
    if (cmd.intent === "confirm") {
      // "Rajesh 500 credit" on an open bill: the spoken name is the customer, no need to ask
      const credit = cmd.payment === "credit" || cmd.rest === "credit" || (cmd.payments || []).some((p) => p.mode === "credit");
      return this._save(vendor, { payments: cmd.payments || [], rest: cmd.rest ?? (cmd.payments?.length ? null : cmd.payment),
        customer: cmd.customer || (credit ? cmd.lump?.customer : null) || null, explicit: Boolean(cmd.payment || cmd.payments?.length) }, lang);
    }
    if (cmd.intent === "customer_payment") return this._received(vendor, cmd.customer, cmd.amount, cmd.payment, lang);
    if (cmd.intent === "query" && cmd.query?.kind === "due") return this._dues(vendor, cmd.query.customer, lang);
    if (cmd.intent === "query" && cmd.query) return this._query(vendor, cmd.query, lang);
    if (cmd.intent === "remove") return this._remove(vendor, cmd.removed, lang);
    if (cmd.intent === "read_bill") return this._readBill(vendor, lang);
    if (cmd.intent === "price_only" && cmd.barePrice !== null) {
      const waiting = (this.store.getSession(vendor).awaiting_rate || []).length;
      const last = this._lastItem(vendor);
      // "rate 35" with nothing waiting: the line just said
      if (!waiting && last) {
        return this._order(vendor, { ...cmd, intent: "price_only", rateWord: true,
          lines: [{ item: last, qty: null, unit: null, price: cmd.barePrice, priceUnit: cmd.barePriceUnit, pricePerQty: F(1), priceIsTotal: false, bares: [] }] }, lang);
      }
      return this._answerRate(vendor, cmd.barePrice, cmd.barePriceUnit, lang);
    }
    if (cmd.intent === "followup") {
      const last = this._lastItem(vendor);
      if (!last) return reply("unknown", "Which item?", "ఏ సరుకు?", lang, { ok: false });
      const line = { ...cmd.line, item: last, bares: [] };
      return this._order(vendor, { ...cmd, intent: line.qty === null ? "price_only" : "order", lines: [line], unresolved: [],
        rateWord: cmd.rateWord || line.qty === null }, lang);
    }
    if ((cmd.intent === "order" || cmd.intent === "price_only") && cmd.lines.length) {
      return this._order(vendor, cmd, lang);
    }
    const msg = cmd.unresolved.join(" ") || "Sorry, I could not understand that.";
    return reply("unknown", /Try:|Example:/.test(msg) ? msg : `${msg} Example: 'tomato 2 kilo, kilo 40'.`,
      "క్షమించండి, అర్థం కాలేదు. ఉదాహరణ: 'టమాట రెండు కిలో, కిలో 40'.", lang, { ok: false });
  }

  // ------------------------------------------------------------------ orders

  /** The item a follow-up ("kaadu 2 kilo", "inka ara kilo") is about: the last one said, if still on the bill. */
  _lastItem(vendor) {
    const draft = this.store.loadDraft(vendor);
    const last = this.store.getSession(vendor).last_item;
    if (last && draft.find(last)) return last;
    return draft.lines.length ? draft.lines[draft.lines.length - 1].item : null;
  }

  _rateFor(line) {
    if (line.price === null) return null;
    const item = ITEMS_BY_KEY[line.item || ""];
    const qtyUnit = line.unit || (item ? item.defaultUnit : Unit.KG);
    if (line.priceIsTotal) {
      if (line.qty === null) return null;
      return new Rate(line.price, qtyUnit, line.qty);
    }
    return new Rate(line.price, line.priceUnit || defaultBasis(qtyUnit), line.pricePerQty);
  }

  _order(vendor, cmd, lang) {
    const draft = this.store.loadDraft(vendor);
    const session = this.store.getSession(vendor);
    let awaiting = session.awaiting_rate || [];
    const en = [];
    const te = [];
    const notes = [...cmd.unresolved];
    let unclear = false;
    const dropAwaiting = (key) => { awaiting = awaiting.filter((a) => a.item !== key); };

    let lastItem = session.last_item || null;
    for (const pl of cmd.lines) {
      const item = ITEMS_BY_KEY[pl.item];
      lastItem = pl.item;
      const existing = draft.find(pl.item);
      // a total with no quantity (from the AI): that much worth at the saved price, else it is the price
      if (pl.qty === null && pl.priceIsTotal && pl.price !== null) {
        const saved = this.store.getPrice(vendor, pl.item)?.rate;
        if (saved) Object.assign(pl, { qty: pl.price.div(saved.amount).mul(saved.perQty), unit: saved.perUnit, price: null, priceIsTotal: false });
        else pl.priceIsTotal = false;
      }
      // "tomato 100 rupees ki", "50 rupees kothimeera": that much worth at the saved price,
      // not a new price (a rate word, or a price close to the saved one, still means a price)
      if (pl.qty === null && pl.price !== null && !pl.priceIsTotal && !cmd.rateWord && cmd.rupeeWord) {
        const saved = this.store.getPrice(vendor, pl.item)?.rate;
        const ratio = saved ? Number(pl.price.div(saved.amount).toString()) : null;
        if (saved && (cmd.worthWord || ratio > 2 || ratio < 0.5)) {
          const qty = pl.price.div(saved.amount).mul(saved.perQty);
          Object.assign(pl, { qty, unit: saved.perUnit, price: null, priceIsTotal: false });
        }
      }
      let rate = this._rateFor(pl);

      if (pl.qty === null) {
        if (rate === null) {
          en.push(`How much ${item.english}, and at what rate?`);
          te.push(`${item.telugu} ఎంత, ధర ఎంత?`);
          unclear = true;
          continue;
        }
        // a price said for a line on the bill is for this customer; "rate"/"dhara" makes it the shop's price
        if (!existing || cmd.rateWord) this.store.setPrice(vendor, pl.item, rate);
        const pending = awaiting.find((a) => a.item === pl.item);
        if (!existing && pending) {
          const waiting = new Line(pl.item, F(pending.qty), pending.unit, rate, "spoken");
          let amount;
          try { amount = waiting.amount; } catch (e) {
            if (!(e instanceof BillingError)) throw e;
            notes.push(`${item.english}: ${e.message}`);
            continue;
          }
          draft.lines.push(waiting);
          dropAwaiting(pl.item);
          en.push(`${item.english} ${describeQty(waiting.qty, waiting.unit)} at ${rate.label()} = ₹${fmtMoney(amount)}.`);
          te.push(`${item.telugu} ${teQty(waiting.qty, waiting.unit)}, ${teRate(rate)}, ${fmtMoney(amount)} రూపాయలు.`);
          continue;
        }
        if (existing) {
          if (!convertible(existing.unit, rate.perUnit)) {
            notes.push(`${item.english}: rate is per ${rate.perUnit} but the bill has ${existing.unit}; not changed`);
            continue;
          }
          existing.rate = rate;
          existing.rateSource = "spoken";
          en.push(`${item.english} rate is now ${rate.label()}: ₹${fmtMoney(existing.amount)}.`);
          te.push(`${item.telugu} ధర ${teRate(rate)}, ${fmtMoney(existing.amount)} రూపాయలు.`);
        } else {
          en.push(`Noted: ${item.english} ${rate.label()} today.`);
          te.push(`${item.telugu} ఈరోజు ధర ${teRate(rate)}, గుర్తుంచుకున్నాను.`);
        }
        dropAwaiting(pl.item);
        continue;
      }

      const qty = pl.qty;
      const unit = pl.unit || item.defaultUnit;
      if (existing) {
        let verbEn;
        let verbTe;
        // Naming an item that is on the bill ADDS to it ("tomato 1 kilo" again = one
        // more kilo); "change/cheyyi/only" sets it; "less/taggincu" reduces it. The
        // language model can say which per line (pl.change).
        let mode = pl.change || (cmd.correction ? "set" : cmd.reduce ? "reduce" : "add");
        if (mode !== "set" && !convertible(unit, existing.unit)) mode = "set";
        // "milk 2 packets" after milk was billed per litre: the litre price can't price packets.
        // Use a saved packet price, or take the line off and ask for one; never keep a line that can't be priced.
        if (rate === null && !convertible(unit, existing.rate.perUnit)) {
          const saved = this.store.getPrice(vendor, pl.item);
          if (saved && convertible(unit, saved.rate.perUnit)) rate = saved.rate;
          else {
            draft.lines = draft.lines.filter((l) => l !== existing);
            dropAwaiting(pl.item);
            awaiting.push({ item: pl.item, qty: qty.toString(), unit });
            continue;
          }
        }
        const before = { qty: existing.qty, unit: existing.unit, rate: existing.rate, rateSource: existing.rateSource };
        if (mode === "reduce") {
          const [, cutBase] = toBase(qty, unit);
          const [, one] = toBase(F(1), existing.unit);
          const left = existing.qty.sub(cutBase.div(one));
          if (left.lte(0)) {
            draft.lines = draft.lines.filter((l) => l !== existing);
            en.push(`Removed ${item.english}.`);
            te.push(`${item.telugu} తీసేశాను.`);
            continue;
          }
          existing.qty = left;
          verbEn = "Reduced"; verbTe = "తగ్గించాను";
        } else if (mode === "add") {
          const [, addBase] = toBase(qty, unit);
          const [, one] = toBase(F(1), existing.unit);
          existing.qty = existing.qty.add(addBase.div(one));
          verbEn = "Added"; verbTe = "కలిపాను";
        } else {
          existing.qty = qty;
          existing.unit = unit;
          verbEn = "Changed"; verbTe = "మార్చాను";
        }
        if (rate !== null) { existing.rate = rate; existing.rateSource = "spoken"; }
        let amount;
        try { amount = existing.amount; } catch (e) {
          if (!(e instanceof BillingError)) throw e;
          Object.assign(existing, before); // put the line back as it was
          notes.push(`${item.english}: not changed (${e.message}).`);
          continue;
        }
        en.push(`${verbEn} ${item.english}: ${describeQty(existing.qty, existing.unit)} at ${existing.rate.label()} = ₹${fmtMoney(amount)}.`);
        te.push(`${item.telugu} ${teQty(existing.qty, existing.unit)} ${verbTe}, ${fmtMoney(amount)} రూపాయలు.`);
        continue;
      }

      if (cmd.correction) notes.push(`${item.english} was not on the bill, so I added it.`);
      let source = "spoken";
      if (rate === null) {
        const saved = this.store.getPrice(vendor, pl.item);
        if (saved && convertible(unit, saved.rate.perUnit)) {
          rate = saved.rate;
          source = "memory";
          const savedDay = istDayOf(saved.updatedAt);
          const when = savedDay === this.store.today() ? "today"
            : `on ${savedDay.slice(8, 10)} ${MONTHS[Number(savedDay.slice(5, 7)) - 1]}`;
          notes.push(`Using the ${item.english} price you set ${when}: ${rate.label()}.`);
        }
      }
      if (rate === null) {
        dropAwaiting(pl.item);
        awaiting.push({ item: pl.item, qty: qty.toString(), unit });
        continue;
      }
      const line = new Line(pl.item, qty, unit, rate, source);
      let amount;
      try { amount = line.amount; } catch (e) {
        if (!(e instanceof BillingError)) throw e;
        notes.push(`${item.english}: ${e.message}`);
        continue;
      }
      draft.lines.push(line);
      dropAwaiting(pl.item);
      const memo = source === "memory" ? " (remembered price)" : "";
      en.push(`${item.english} ${describeQty(qty, unit)} at ${rate.label()}${memo} = ₹${fmtMoney(amount)}.`);
      const memoTe = source === "memory" ? " (గుర్తున్న ధర)" : "";
      te.push(`${item.telugu} ${teQty(qty, unit)}, ${teRate(rate)}${memoTe}, ${fmtMoney(amount)} రూపాయలు.`);
    }

    this.store.saveDraft(vendor, draft);
    this.store.setSession(vendor, { ...session, awaiting_rate: awaiting, last_item: lastItem });
    const r = this._withTotal(draft, en, te, notes, awaiting, lang, cmd.intent);
    r.ok = r.ok && !unclear;
    return r;
  }

  _answerRate(vendor, price, priceUnit, lang) {
    const session = this.store.getSession(vendor);
    const awaiting = session.awaiting_rate || [];
    if (!awaiting.length) {
      return reply("unknown", `₹${fmtMoney(price)} for which vegetable?`,
        `${fmtMoney(price)} రూపాయలు ఏ కూరగాయకు?`, lang, { ok: false });
    }
    const [first, ...rest] = awaiting;
    const unit = first.unit;
    const rate = new Rate(price, priceUnit || defaultBasis(unit));
    const line = new Line(first.item, F(first.qty), unit, rate, "spoken");
    const draft = this.store.loadDraft(vendor);
    let amount;
    try { amount = line.amount; } catch (e) {
      if (!(e instanceof BillingError)) throw e;
      return reply("order", `${enName(line.item)}: ${e.message}`, `${teName(line.item)}: లోపం`, lang, { ok: false });
    }
    draft.lines.push(line);
    this.store.saveDraft(vendor, draft);
    this.store.setPrice(vendor, line.item, rate);
    this.store.setSession(vendor, { ...session, awaiting_rate: rest });
    const en = [`${enName(line.item)} ${describeQty(line.qty, unit)} at ${rate.label()} = ₹${fmtMoney(amount)}.`];
    const te = [`${teName(line.item)} ${teQty(line.qty, unit)}, ${fmtMoney(amount)} రూపాయలు.`];
    return this._withTotal(draft, en, te, [], rest, lang, "order");
  }

  _withTotal(draft, en, te, notes, awaiting, lang, intent) {
    if (awaiting.length) {
      const ask = awaiting[0];
      en.push(`What is the rate for ${enName(ask.item)}?`);
      te.push(`${teName(ask.item)} ధర ఎంత?`);
    }
    if (draft.lines.length) {
      en.push(`Total ₹${fmtMoney(draft.payable)}.`);
      te.push(`మొత్తం ${fmtMoney(draft.payable)} రూపాయలు.`);
    }
    const ok = en.length > 0 || !notes.length;
    // read aloud briefly: the vendor sees every line on screen
    const detail = en.length - (draft.lines.length ? 1 : 0) - (awaiting.length ? 1 : 0);
    let shortEn = null;
    let shortTe = null;
    if (detail > 1) {
      const tail = (draft.lines.length ? 1 : 0) + (awaiting.length ? 1 : 0);
      shortEn = en.slice(-tail).join(" ");
      shortTe = te.slice(-tail).join(" ");
    }
    // a missing price is a question: say the total first and the question last, so it is
    // the last thing heard before the mic opens for the answer
    if (awaiting.length) {
      const ask = awaiting[0];
      const qtyEn = describeQty(F(ask.qty), ask.unit);
      const total = draft.lines.length ? [`Total ₹${fmtMoney(draft.payable)}.`, `మొత్తం ${fmtMoney(draft.payable)} రూపాయలు.`] : ["", ""];
      shortEn = `${total[0]} ${enName(ask.item)}, ${qtyEn}: what is the rate?`.trim();
      shortTe = `${total[1]} ${teName(ask.item)} ${teQty(F(ask.qty), ask.unit)}, ధర ఎంత?`.trim();
    }
    return reply(intent, en.join(" ") || "Nothing changed.", te.join(" ") || "ఏమీ మారలేదు.", lang, {
      ok, short_en: shortEn, short_te: shortTe,
      bill: draft.lines.length ? serializeBill(draft) : null,
      notes: [...notes, ...draft.warnings()],
    });
  }

  _readBill(vendor, lang) {
    const draft = this.store.loadDraft(vendor);
    if (!draft.lines.length) return reply("read_bill", "The bill is empty.", "బిల్లు ఖాళీ.", lang);
    const en = draft.lines.map((l) => `${enName(l.item)} ${describeQty(l.qty, l.unit)} ₹${fmtMoney(l.amount)}.`);
    const te = draft.lines.map((l) => `${teName(l.item)} ${teQty(l.qty, l.unit)} ${fmtMoney(l.amount)} రూపాయలు.`);
    en.push(`Total ₹${fmtMoney(draft.payable)}.`);
    te.push(`మొత్తం ${fmtMoney(draft.payable)} రూపాయలు.`);
    return reply("read_bill", en.join(" "), te.join(" "), lang);
  }

  _remove(vendor, items, lang) {
    const draft = this.store.loadDraft(vendor);
    const removed = items.filter((i) => draft.find(i));
    draft.lines = draft.lines.filter((l) => !items.includes(l.item));
    this.store.saveDraft(vendor, draft);
    if (!removed.length) return reply("remove", "That item is not on the bill.", "అది బిల్లులో లేదు.", lang, { ok: false });
    const namesEn = removed.map(enName).join(", ");
    const namesTe = removed.map(teName).join(", ");
    const totalEn = draft.lines.length ? ` Total ₹${fmtMoney(draft.payable)}.` : " The bill is empty.";
    const totalTe = draft.lines.length ? ` మొత్తం ${fmtMoney(draft.payable)} రూపాయలు.` : " బిల్లు ఖాళీ.";
    return reply("remove", `Removed ${namesEn}.${totalEn}`, `${namesTe} తీసేశాను.${totalTe}`, lang);
  }

  // ------------------------------------------------------------------ confirm

  // ------------------------------------------------------------------ saving

  /** An answer to the question the last save asked ("whose name?", "how is the rest paid?"). */
  _pending(cmd, text, vendor) {
    const session = this.store.getSession(vendor);
    const p = session.pending_save;
    if (!p) return null;
    if (cmd.intent === "cancel") return null; // handled as usual: clears the bill and the question
    const lang = cmd.lang;
    if (cmd.intent === "confirm") {
      // a full answer: merge it with what we already knew
      return this._save(vendor, { payments: cmd.payments?.length ? cmd.payments : p.payments,
        rest: cmd.rest ?? (cmd.payments?.length ? null : cmd.payment) ?? p.rest,
        customer: cmd.customer || p.customer, explicit: true }, lang);
    }
    if (p.need === "customer" && !["order", "remove", "query", "read_bill", "customer_payment"].includes(cmd.intent)) {
      const name = cleanName(text);
      if (name) return this._save(vendor, { ...p, customer: name, explicit: true }, lang);
    }
    if (p.need === "rest" && cmd.payment) return this._save(vendor, { ...p, rest: cmd.payment, explicit: true }, lang);
    // something else: forget the question, do what was asked
    this.store.setSession(vendor, { ...session, pending_save: null });
    return null;
  }

  /**
   * Saves the open bill. payments: [{mode, amount}] said with an amount; rest: the
   * mode for whatever is left (or the whole bill); customer: a name. Credit needs a
   * name; a part payment needs to know how the rest is paid; it asks for either.
   */
  /**
   * A bill the shopkeeper already added up, said as one amount ("Rajesh took groceries
   * worth 500"): saved as a bill with one "Goods (lump sum)" line, so it shows in the
   * bills, the customer's account and the sales like any other. Named customer and no
   * payment word: on credit. No name: cash (or the name is asked for credit).
   */
  _lumpSum(vendor, cmd, lang) {
    const draft = this.store.loadDraft(vendor);
    if (draft.lines.length) {
      return reply("lump_sum", `A bill is open (₹${fmtMoney(draft.payable)}). Save or clear it first, then say the amount again.`,
        `ఒక బిల్లు తెరిచి ఉంది (${fmtMoney(draft.payable)} రూపాయలు). ముందు దాన్ని సేవ్ చేయండి లేదా తీసేయండి, తర్వాత మళ్ళీ చెప్పండి.`, lang, { ok: false });
    }
    let amount;
    try { amount = F(String(cmd.amount)); } catch { amount = null; }
    if (!amount || !amount.gt(0)) return reply("lump_sum", "How much was the bill?", "బిల్లు ఎంత?", lang, { ok: false });
    const mode = cmd.payment || (cmd.customer ? "credit" : "cash");
    draft.lines.push(new Line(LUMP_ITEM, F(1), Unit.PIECE, new Rate(amount, Unit.PIECE), "spoken"));
    this.store.saveDraft(vendor, draft);
    this.store.setSession(vendor, { ...this.store.getSession(vendor), awaiting_rate: [], pending_save: null });
    return this._save(vendor, { payments: [], rest: mode, customer: cmd.customer || null, explicit: true }, lang);
  }

  _save(vendor, { payments = [], rest = null, customer = null, explicit = false }, lang) {
    let session = this.store.getSession(vendor);
    const awaiting = session.awaiting_rate || [];
    const draftNow = this.store.loadDraft(vendor);
    if (awaiting.length && !draftNow.lines.length) {
      return reply("confirm", `I still need the rate for ${awaiting.map((a) => enName(a.item)).join(", ")}.`,
        `${teName(awaiting[0].item)} ధర ఇంకా చెప్పలేదు.`, lang, { ok: false });
    }
    const skipped = awaiting.map((a) => a.item);
    if (skipped.length) { session = { ...session, awaiting_rate: [] }; this.store.setSession(vendor, session); }
    const draft = draftNow;
    if (!draft.lines.length) return reply("confirm", "There is no open bill to save.", "సేవ్ చేయడానికి బిల్లు లేదు.", lang, { ok: false });
    const payable = draft.payable;
    payments = payments.map((p) => {
      const amt = F(String(p.amount));
      return amt.gt(0) && amt.lt(1) ? { ...p, amount: fmtMoney(payable.mul(amt)) } : p;
    });
    const paid = payments.reduce((a, p) => a.add(F(String(p.amount))), F(0));
    if (paid.gt(payable)) {
      return reply("confirm", `₹${fmtMoney(paid)} is more than the bill (₹${fmtMoney(payable)}). Please say it again.`,
        `${fmtMoney(paid)} రూపాయలు బిల్లు (${fmtMoney(payable)}) కంటే ఎక్కువ. మళ్ళీ చెప్పండి.`, lang, { ok: false });
    }
    const left = payable.sub(paid);
    const parts = payments.map((p) => ({ mode: p.mode, amount: F(String(p.amount)) }));
    let restMode = rest;
    if (left.gt(0) && !restMode) {
      if (customer && parts.length) restMode = "credit"; // "Ramesh paid 200 by UPI": the rest is on his account
      else if (!parts.length) restMode = customer ? "credit" : "cash"; // "Ramesh peru meeda": on his account
      else {
        this.store.setSession(vendor, { ...session, pending_save: { payments, rest, customer, need: "rest" } });
        return reply("ask", `₹${fmtMoney(paid)} received. How is the remaining ₹${fmtMoney(left)} paid: cash, UPI or credit?`,
          `${fmtMoney(paid)} వచ్చింది. మిగతా ${fmtMoney(left)} రూపాయలు నగదా, యూపీఐనా, అప్పా?`, lang, { ok: true });
      }
    }
    if (left.gt(0)) parts.push({ mode: restMode, amount: left });
    const merged = [];
    for (const p of parts) {
      const same = merged.find((m) => m.mode === p.mode);
      if (same) same.amount = same.amount.add(p.amount); else merged.push({ ...p });
    }
    const credit = merged.find((m) => m.mode === "credit");
    if (credit && !customer) {
      this.store.setSession(vendor, { ...session, pending_save: { payments, rest, customer, need: "customer" } });
      return reply("ask", `₹${fmtMoney(credit.amount)} on credit. Whose name should I write it in?`,
        `${fmtMoney(credit.amount)} రూపాయలు అప్పు. ఎవరి పేరు మీద రాయాలి?`, lang, { ok: true });
    }
    const who = customer ? this.store.customerByName(vendor, customer) : null;
    const saved = this.store.confirmDraft(vendor, merged.map((m) => ({ mode: m.mode, amount: fmtMoney(m.amount) })), who?.id || null);
    this.store.setSession(vendor, {});
    const howEn = merged.length === 1 ? PAYMENT_EN[merged[0].mode]
      : merged.map((m) => `${PAYMENT_EN[m.mode]} ₹${fmtMoney(m.amount)}`).join(", ");
    const howTe = merged.length === 1 ? PAYMENT_TE[merged[0].mode]
      : merged.map((m) => `${PAYMENT_TE[m.mode]} ${fmtMoney(m.amount)}`).join(", ");
    let en = `Saved bill #${saved.id}: ₹${fmtMoney(payable)}, ${howEn}${who ? `, ${teToLatin(who.name)}` : ""}.`;
    let te = `బిల్లు ${saved.id} సేవ్ అయ్యింది: ${fmtMoney(payable)} రూపాయలు, ${howTe}${who ? `, ${who.name}` : ""}.`;
    if (credit && who) {
      const owes = this.store.balance(vendor, who.id);
      en += ` ${teToLatin(who.name)} now owes ₹${fmtMoney(owes)}.`;
      te += ` ${who.name} మొత్తం బాకీ ${fmtMoney(owes)} రూపాయలు.`;
    }
    const notes = explicit || customer ? [] : ["Saved as a cash sale. Say 'UPI' or 'credit' to record another payment mode."];
    if (skipped.length) {
      en += ` Saved without ${skipped.map(enName).join(", ")} (no price).`;
      te += ` ${skipped.map(teName).join(", ")} ధర లేదు, లేకుండా సేవ్ చేశాను.`;
    }
    return reply("confirm", en, te, lang, { bill: serializeBill(saved.bill), notes, saved_bill_id: saved.id,
      payments: merged.map((m) => ({ mode: m.mode, amount: fmtMoney(m.amount) })), customer: who?.name || null });
  }

  /** "Ramesh: 12 bills, ₹3,400 in all, owes ₹600 since 3 Nov; last came 28 Nov." */
  _customerSummary(vendor, who, lang) {
    const bills = this.store.allBills(vendor).filter((b) => b.customerId === who.id);
    const spent = bills.reduce((a, b) => a.add(F(b.payable)), F(0));
    const owes = this.store.balance(vendor, who.id);
    const t = accountTimeline(this.store, vendor, who.id);
    const since = t.unpaid[0]?.day;
    const last = bills.length ? bills[bills.length - 1].day : null;
    const d = (iso) => `${Number(iso.slice(8))} ${MONTHS[Number(iso.slice(5, 7)) - 1]}`;
    const en = `${teToLatin(who.name)}: ${plural(bills.length, "bill")}, ₹${fmtMoney(spent)} in all.`
      + (owes.gt(0) ? ` Owes ₹${fmtMoney(owes)}${since ? ` since ${d(since)}` : ""}.` : " Owes nothing.")
      + (last ? ` Last bill ${d(last)}.` : "");
    const te = `${who.name}: ${teBills(bills.length)}, మొత్తం ${fmtMoney(spent)} రూపాయలు.`
      + (owes.gt(0) ? ` బాకీ ${fmtMoney(owes)}${since ? ` (${d(since)} నుంచి)` : ""}.` : " బాకీ లేదు.")
      + (last ? ` చివరి బిల్లు ${d(last)}.` : "");
    return reply("open_customer", en, te, lang, { query: { kind: "customer", id: who.id } });
  }

  /**
   * Remembers another name for an item ("thakkali" for tomato). Saved with the
   * vendor's own names, so the offline rules know it next time. False if the
   * word is already a name, or can't be one.
   */
  learnName(vendor, key, name) {
    if (!this.canLearn(key, name)) return false;
    const word = String(name).trim();
    const list = this.store.customItems(vendor).slice();
    const entry = list.find((c) => c.key === key);
    if (entry) entry.aliases = [...(entry.aliases || []), word];
    else list.push({ key, aliases: [word] });
    this.store.setCustomItems(vendor, list);
    setCustomItems(list);
    return true;
  }

  /** Could this word become a name for the item? (not a billing word, not another item's name, not already known) */
  canLearn(key, name) {
    const word = String(name || "").trim();
    if (!ITEMS_BY_KEY[key] || !word) return false;
    if (nameProblem(word, key)) return false;
    return !ITEMS_BY_KEY[key].aliases.some((a) => normalise(a) === normalise(word));
  }

  /** Stock counted, cost price, or low-stock level, said for one item. */
  _stockEdit(vendor, cmd, lang) {
    const item = ITEMS_BY_KEY[cmd.item];
    if (!item) return reply(cmd.intent, "Which item?", "ఏ సరుకు?", lang, { ok: false });
    const base = { g: Unit.KG, ml: Unit.L, dozen: Unit.PIECE }[item.defaultUnit] || item.defaultUnit;
    const unit = cmd.unit || base;
    const before = this.store.stock(vendor)[cmd.item];
    try {
      if (cmd.intent === "stock_set") this.store.setStock(vendor, cmd.item, { qty: cmd.value, unit });
      if (cmd.intent === "stock_cost") this.store.setStock(vendor, cmd.item, { cost: cmd.value, unit: cmd.unit && cmd.unit !== Unit.G && cmd.unit !== Unit.ML ? cmd.unit : base });
      if (cmd.intent === "stock_alert") this.store.setStock(vendor, cmd.item, { low: cmd.value, unit });
    } catch (e) {
      return reply(cmd.intent, `${item.english}: ${e.message}`, `${item.telugu}: లోపం`, lang, { ok: false });
    }
    const st = this.store.stock(vendor)[cmd.item];
    const label = { weight: "kg", volume: "L", count: "", bunch: "", packet: "" }[st.dimension];
    const now = `${fmtQty(F(st.qty).round(3))} ${label}`.trim();
    const extra = { query: { kind: "stock", view: "item", item: cmd.item } };
    if (cmd.intent === "stock_set") {
      const was = before ? ` (was ${fmtQty(F(before.qty).round(3))})` : "";
      return reply("stock_edit", `${item.english} stock set to ${now}${was}.`, `${item.telugu} నిల్వ ${now} చేశాను.`, lang, extra);
    }
    if (cmd.intent === "stock_cost") {
      return reply("stock_edit", `${item.english} cost price ₹${fmtMoney(F(cmd.value))} per ${unit === Unit.L ? "L" : unit}. Profit will use it.`,
        `${item.telugu} కొన్న ధర ${unit === Unit.KG ? "కిలో" : ""} ${fmtMoney(F(cmd.value))} రూపాయలు. లాభం దీనితో లెక్కిస్తాను.`, lang, extra);
    }
    return reply("stock_edit", `I'll warn you when ${item.english} is below ${fmtQty(F(cmd.value))} ${unit}.`,
      `${item.telugu} ${fmtQty(F(cmd.value))} ${unit === Unit.KG ? "కిలోల" : ""} కంటే తక్కువైతే చెబుతాను.`, lang, extra);
  }

  /** Old bills for a period and payment mode: a count and total; the screen lists them. */
  _history(vendor, filter, lang) {
    const period = filter.period || "all";
    const range = period === "all" ? { from: "0000-00-00", to: "9999-99-99" } : periodRange(period, this.store.today());
    const bills = this.store.allBills(vendor).filter((b) => b.day >= range.from && b.day <= range.to
      && (!filter.mode || filter.mode === "all" || (b.payments || []).some((p) => p.mode === filter.mode)));
    const total = bills.reduce((a, b) => a.add(F(b.payable)), F(0));
    const P = { today: ["Today", "ఈరోజు"], yesterday: ["Yesterday", "నిన్న"], week: ["Last 7 days", "7 రోజుల్లో"], month: ["This month", "ఈ నెల"], all: ["All", "మొత్తం"] }[period];
    const M = filter.mode && filter.mode !== "all" ? ` ${PAYMENT_EN[filter.mode]}` : "";
    const Mt = filter.mode && filter.mode !== "all" ? ` ${PAYMENT_TE[filter.mode]}` : "";
    return reply("query", `${P[0]}:${M} ${plural(bills.length, "bill")}, ₹${fmtMoney(total)}.`,
      `${P[1]}${Mt} ${teBills(bills.length)}, ${fmtMoney(total)} రూపాయలు.`, lang,
      { query: { kind: "history", period, mode: filter.mode || "all", bills: bills.length, total: fmtMoney(total) } });
  }

  /** The customer paid everything they owe. */
  _settle(vendor, name, mode, lang) {
    const who = name ? this.store.customerByName(vendor, name, false) : null;
    if (!who) return reply("settle", `I have no customer called ${name}.`, `${name} అనే కస్టమర్ లేరు.`, lang, { ok: false });
    const owes = this.store.balance(vendor, who.id);
    if (!owes.gt(0)) return reply("settle", `${teToLatin(who.name)} owes nothing.`, `${who.name} బాకీ ఏమీ లేదు.`, lang, { query: { kind: "customer", id: who.id } });
    this.store.recordPayment(vendor, who.id, owes.toString(), mode || "cash");
    return reply("settle", `${teToLatin(who.name)} paid all ₹${fmtMoney(owes)}. Account cleared.`,
      `${who.name} మొత్తం ${fmtMoney(owes)} రూపాయలు కట్టారు. ఖాతా క్లియర్ అయ్యింది.`, lang, { query: { kind: "customer", id: who.id } });
  }

  _received(vendor, name, amount, mode, lang) {
    const who = name ? this.store.customerByName(vendor, name, false) : null;
    if (!who) {
      return reply("customer_payment", name ? `I have no customer called ${name}.` : "Whose payment is this?",
        name ? `${name} అనే కస్టమర్ లేరు.` : "ఎవరు కట్టారు?", lang, { ok: false });
    }
    this.store.recordPayment(vendor, who.id, String(amount), mode || "cash");
    const owes = this.store.balance(vendor, who.id);
    const left = owes.gt(0) ? `still owes ₹${fmtMoney(owes)}` : owes.eq(0) ? "owes nothing now" : `has paid ₹${fmtMoney(F(0).sub(owes))} extra`;
    const leftTe = owes.gt(0) ? `ఇంకా ${fmtMoney(owes)} రూపాయలు బాకీ` : owes.eq(0) ? "బాకీ ఏమీ లేదు" : "ఎక్కువ కట్టారు";
    return reply("customer_payment", `Got ₹${fmtMoney(F(String(amount)))} from ${teToLatin(who.name)}; ${left}.`,
      `${who.name} నుంచి ${fmtMoney(F(String(amount)))} రూపాయలు వచ్చాయి; ${leftTe}.`, lang);
  }

  _dues(vendor, name, lang) {
    if (name) {
      const who = this.store.customerByName(vendor, name, false);
      if (who) {
        const owes = this.store.balance(vendor, who.id);
        const en = owes.lt(0) ? `${teToLatin(who.name)} has ₹${fmtMoney(F(0).sub(owes))} paid in advance.` : `${teToLatin(who.name)} owes ₹${fmtMoney(owes)}.`;
        const te = owes.lt(0) ? `${who.name} ${fmtMoney(F(0).sub(owes))} రూపాయలు ముందే ఇచ్చారు.` : `${who.name} బాకీ ${fmtMoney(owes)} రూపాయలు.`;
        return reply("query", en, te, lang,
          { query: { kind: "due", customer: who.name, id: who.id, balance: fmtMoney(owes) } });
      }
    }
    const dues = this.store.dues(vendor).filter((d) => d.balance.gt(0));
    if (!dues.length) return reply("query", "Nobody owes you anything.", "ఎవరూ బాకీ లేరు.", lang, { query: { kind: "due" } });
    const total = dues.reduce((a, d) => a.add(d.balance), F(0));
    const top = dues.slice(0, 5);
    return reply("query",
      `${plural(dues.length, "customer")} ${dues.length === 1 ? "owes" : "owe"} ₹${fmtMoney(total)}: ${top.map((d) => `${teToLatin(d.customer.name)} ₹${fmtMoney(d.balance)}`).join(", ")}.`,
      `${dues.length} మంది బాకీ, మొత్తం ${fmtMoney(total)} రూపాయలు: ${top.map((d) => `${d.customer.name} ${fmtMoney(d.balance)}`).join(", ")}.`,
      lang, { query: { kind: "due" } });
  }

  // ------------------------------------------------------------------ notebook

  _query(vendor, q, lang) {
    const day = q.day === "yesterday" ? addDays(this.store.today(), -1) : this.store.today();
    const summary = salesSummary(this.store, vendor, day);
    const dayEn = q.day === "yesterday" ? "yesterday" : "today";
    const dayTe = q.day === "yesterday" ? "నిన్న" : "ఈరోజు";
    if (q.kind === "expenses") {
      const list = this.store.expenses(vendor).filter((e) => !e.deletedAt && (e.day || String(e.at || "").slice(0, 10)) === day);
      const sum = list.reduce((a, e) => a.add(F(e.amount)), F(0));
      return reply("query", list.length ? `Expenses ${dayEn}: ₹${fmtMoney(sum)} (${list.map((e) => `${e.note || e.category} ₹${fmtMoney(F(e.amount))}`).join(", ")}).` : `No expenses ${dayEn}.`,
        list.length ? `${dayTe} ఖర్చులు ${fmtMoney(sum)} రూపాయలు.` : `${dayTe} ఖర్చులు లేవు.`, lang, { query: { kind: "expenses", day } });
    }
    if (q.kind === "customers") {
      const named = new Set(summary.list.map((b) => b.customer).filter(Boolean));
      return reply("query", `${capitalize(dayEn)}: ${plural(summary.bills, "bill")}${named.size ? `, ${plural(named.size, "named customer")}` : ""}.`,
        `${dayTe} ${teBills(summary.bills)}.`, lang, { query: summary });
    }
    if (q.mode) {
      const got = summary.by_payment[q.mode] || "0";
      const modeEn = PAYMENT_EN[q.mode] || q.mode;
      return reply("query", `${capitalize(dayEn)} by ${modeEn}: ₹${got}.`, `${dayTe} ${PAYMENT_TE[q.mode] || q.mode} ${got} రూపాయలు.`, lang, { query: summary });
    }
    if (summary.bills === 0) return reply("query", `No sales saved ${dayEn} yet.`, `${dayTe} అమ్మకాలు లేవు.`, lang, { query: summary });
    if (q.kind === "item" && q.item) {
      const row = summary.items[q.item];
      if (!row) return reply("query", `No ${enName(q.item)} sold ${dayEn}.`, `${dayTe} ${teName(q.item)} అమ్మలేదు.`, lang, { query: summary });
      return reply("query", `${capitalize(dayEn)} you sold ${row.qty_label} of ${enName(q.item)} for ₹${row.amount}.`,
        `${dayTe} ${teName(q.item)} ${row.qty_label} అమ్మారు, ${row.amount} రూపాయలు.`, lang, { query: summary });
    }
    if (q.kind === "bills") {
      const lines = summary.list.map((b) => `#${b.id} ₹${b.payable} (${b.payment_mode})`);
      return reply("query", `${plural(summary.bills, "bill")} ${dayEn}: ${lines.join("; ")}.`,
        `${dayTe} ${teBills(summary.bills)}, మొత్తం ${summary.total} రూపాయలు.`, lang, { query: summary });
    }
    const modes = Object.entries(summary.by_payment).map(([k, v]) => `${k} ₹${v}`).join(", ");
    return reply("query", `${capitalize(dayEn)}: ${plural(summary.bills, "bill")}, total ₹${summary.total} (${modes}).`,
      `${dayTe} ${teBills(summary.bills)}, మొత్తం ${summary.total} రూపాయలు.`, lang, { query: summary });
  }
}

const istDayOf = (d) => new Date(d.getTime() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);

export function salesSummary(store, vendor, day) {
  const bills = store.billsOn(vendor, day);
  let total = F(0);
  const byPayment = {};
  const items = {};
  for (const b of bills) {
    total = total.add(b.bill.payable);
    for (const p of b.payments) byPayment[p.mode] = (byPayment[p.mode] || F(0)).add(F(p.amount));
    for (const line of b.bill.lines) {
      const [dimension, base] = toBase(line.qty, line.unit);
      const row = (items[line.item] ||= {});
      row[dimension] = (row[dimension] || F(0)).add(base);
      row.amount = (row.amount || F(0)).add(line.amount);
    }
  }
  const qtyLabel = (row) => [
    row.weight && `${fmtQty(row.weight)} kg`,
    row.count && `${fmtQty(row.count)} pieces`,
    row.bunch && `${fmtQty(row.bunch)} bunches`,
    row.volume && `${fmtQty(row.volume)} L`,
    row.packet && `${fmtQty(row.packet)} packets`,
  ].filter(Boolean).join(" + ");
  return {
    day,
    bills: bills.length,
    total: fmtMoney(total),
    by_payment: Object.fromEntries(Object.keys(byPayment).sort().map((k) => [k, fmtMoney(byPayment[k])])),
    items: Object.fromEntries(Object.entries(items)
      .sort((a, b) => b[1].amount.cmp(a[1].amount))
      .map(([k, v]) => [k, { english: enName(k), telugu: teName(k), qty_label: qtyLabel(v), amount: fmtMoney(v.amount) }])),
    list: bills.map((b) => ({ id: b.id, time: istTime(b.confirmedAt), payable: fmtMoney(b.bill.payable),
                              payment_mode: b.paymentMode, payments: b.payments,
            customer: b.customerId ? store.getCustomer(vendor, b.customerId)?.name || null : null,
            bill: serializeBill(b.bill) })),
  };
}

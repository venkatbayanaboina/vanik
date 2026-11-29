// The dialogue: a port of mandimate/assistant.py. One utterance in, one reply
// and the updated bill out. Arithmetic only in billing.js; every reply says which
// price was used; a correction changes exactly what was named; nothing is saved
// until the vendor confirms.

import { F } from "./frac.js";
import { BillingError, Line, Rate, Unit, convertible, describeQty, fmtMoney, fmtQty, toBase } from "./billing.js";
import { ITEMS_BY_KEY, parse } from "./parser.js";
import { addDays, istTime } from "./store.js";

const PAYMENT_TE = { cash: "నగదు", upi: "యూపీఐ", credit: "అప్పు" };
const UNIT_TE = { kg: "కిలో", g: "గ్రాములు", piece: "", dozen: "డజను", bunch: "కట్టలు" };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export const teName = (item) => ITEMS_BY_KEY[item]?.telugu ?? item;
export const enName = (item) => ITEMS_BY_KEY[item]?.english ?? item;

const TE_FRACTIONS = [["0.5", "అర"], ["0.25", "పావు"], ["0.75", "ముప్పావు"]];

export function teQty(qty, unit) {
  let word = UNIT_TE[unit];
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
  const unitWord = { piece: "ఒక్కటి", dozen: "డజను", bunch: "కట్ట" }[rate.perUnit];
  if (!rate.perQty.eq(1)) return `${fmtQty(rate.perQty)} ${UNIT_TE[rate.perUnit]} ${fmtMoney(rate.amount)} రూపాయలు`;
  return `${unitWord} ${fmtMoney(rate.amount)} రూపాయలు`;
}

const teBills = (n) => (n === 1 ? `${n} బిల్లు` : `${n} బిల్లులు`);
const plural = (n, word) => (n === 1 ? `${n} ${word}` : `${n} ${word}s`);
const capitalize = (s) => s[0].toUpperCase() + s.slice(1);
const defaultBasis = (unit) => (unit === Unit.KG || unit === Unit.G ? Unit.KG : unit);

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
    saved_bill_id: r.saved_bill_id,
  };
}

export class Assistant {
  constructor(store) {
    this.store = store;
  }

  handle(text, vendor = "demo") {
    const cmd = parse(text);
    const r = this._dispatch(cmd, vendor);
    if (r.bill === null) {
      const draft = this.store.loadDraft(vendor);
      r.bill = draft.lines.length ? serializeBill(draft) : null;
    }
    r.awaiting_rate = this.store.getSession(vendor).awaiting_rate || [];
    this.store.log(vendor, text, r.intent, r.source, r.en);
    return r;
  }

  _dispatch(cmd, vendor) {
    const lang = cmd.lang;
    if (cmd.intent === "cancel") {
      this.store.setSession(vendor, {});
      const had = this.store.cancelDraft(vendor);
      return reply("cancel", had ? "Bill cleared." : "There was no open bill.",
        had ? "బిల్లు రద్దు చేశాను." : "తెరిచిన బిల్లు లేదు.", lang);
    }
    if (cmd.intent === "confirm") return this._confirm(vendor, cmd.payment, lang);
    if (cmd.intent === "query" && cmd.query) return this._query(vendor, cmd.query, lang);
    if (cmd.intent === "remove") return this._remove(vendor, cmd.removed, lang);
    if (cmd.intent === "read_bill") return this._readBill(vendor, lang);
    if (cmd.intent === "price_only" && cmd.barePrice !== null) {
      return this._answerRate(vendor, cmd.barePrice, cmd.barePriceUnit, lang);
    }
    if ((cmd.intent === "order" || cmd.intent === "price_only") && cmd.lines.length) {
      return this._order(vendor, cmd, lang);
    }
    const msg = cmd.unresolved.join(" ") || "Sorry, I could not understand that.";
    return reply("unknown", `${msg} Example: 'tomato 2 kilo, kilo 40'.`,
      "క్షమించండి, అర్థం కాలేదు. ఉదాహరణ: 'టమాట రెండు కిలో, కిలో 40'.", lang, { ok: false });
  }

  // ------------------------------------------------------------------ orders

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

    for (const pl of cmd.lines) {
      const item = ITEMS_BY_KEY[pl.item];
      let rate = this._rateFor(pl);
      const existing = draft.find(pl.item);

      if (pl.qty === null) {
        if (rate === null) {
          en.push(`How much ${item.english}, and at what rate?`);
          te.push(`${item.telugu} ఎంత, ధర ఎంత?`);
          unclear = true;
          continue;
        }
        this.store.setPrice(vendor, pl.item, rate);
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
        if (cmd.addMore && convertible(unit, existing.unit)) {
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
          notes.push(`${item.english}: ${e.message}`);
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
    this.store.setSession(vendor, { ...session, awaiting_rate: awaiting });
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

  _confirm(vendor, payment, lang) {
    const session = this.store.getSession(vendor);
    const awaiting = session.awaiting_rate || [];
    if (awaiting.length) {
      return reply("confirm", `I still need the rate for ${awaiting.map((a) => enName(a.item)).join(", ")}.`,
        `${teName(awaiting[0].item)} ధర ఇంకా చెప్పలేదు.`, lang, { ok: false });
    }
    const mode = payment || "cash";
    const saved = this.store.confirmDraft(vendor, mode);
    if (!saved) return reply("confirm", "There is no open bill to save.", "సేవ్ చేయడానికి బిల్లు లేదు.", lang, { ok: false });
    this.store.setSession(vendor, {});
    const note = payment ? [] : ["Saved as a cash sale. Say 'UPI' or 'credit' to record another payment mode."];
    return reply("confirm", `Saved bill #${saved.id}: ₹${fmtMoney(saved.bill.payable)}, ${mode}.`,
      `బిల్లు ${saved.id} సేవ్ అయ్యింది: ${fmtMoney(saved.bill.payable)} రూపాయలు, ${PAYMENT_TE[mode]}.`, lang,
      { bill: serializeBill(saved.bill), notes: note, saved_bill_id: saved.id });
  }

  // ------------------------------------------------------------------ notebook

  _query(vendor, q, lang) {
    const day = q.day === "yesterday" ? addDays(this.store.today(), -1) : this.store.today();
    const summary = salesSummary(this.store, vendor, day);
    const dayEn = q.day === "today" ? "today" : "yesterday";
    const dayTe = q.day === "today" ? "ఈరోజు" : "నిన్న";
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
    const mode = b.paymentMode || "cash";
    byPayment[mode] = (byPayment[mode] || F(0)).add(b.bill.payable);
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
                              payment_mode: b.paymentMode, bill: serializeBill(b.bill) })),
  };
}

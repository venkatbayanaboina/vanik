// Shop analysis from the on-phone notebook: sales, profit, expenses, best sellers,
// busy hours, customers and stock, for any period, compared with the period before.
// Money is exact (fractions) until it is formatted.

import { F, ZERO } from "./frac.js";
import { Bill, Line, fmtMoney, fmtQty, toBase } from "./billing.js";
import { ITEMS_BY_KEY } from "./parser.js";
import { addDays } from "./store.js";

const IST_MS = 5.5 * 3600 * 1000;
const hourOf = (iso) => new Date(new Date(iso).getTime() + IST_MS).getUTCHours();
const BASE_LABEL = { weight: "kg", volume: "L", count: "pcs", bunch: "bunches", packet: "packets" };

/** today | yesterday | week (last 7 days) | month (this calendar month) | {from, to} */
export function periodRange(period, today) {
  if (typeof period === "object") return { from: period.from, to: period.to };
  if (period === "yesterday") { const d = addDays(today, -1); return { from: d, to: d }; }
  if (period === "week") return { from: addDays(today, -6), to: today };
  if (period === "month") return { from: `${today.slice(0, 8)}01`, to: today };
  return { from: today, to: today };
}

/** The period of the same length just before (month: the same days of last month). */
export function previousRange({ from, to }, period) {
  if (period === "month") {
    const d = new Date(`${from}T00:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() - 1);
    const pf = d.toISOString().slice(0, 10);
    const span = Math.round((Date.parse(to) - Date.parse(from)) / 864e5);
    return { from: pf, to: addDays(pf, span) };
  }
  const span = Math.round((Date.parse(to) - Date.parse(from)) / 864e5) + 1;
  return { from: addDays(from, -span), to: addDays(to, -span) };
}

export const daysIn = ({ from, to }) => {
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
};

function summarise(store, vendor, range) {
  const inRange = (day) => day >= range.from && day <= range.to;
  const bills = store.allBills(vendor).filter((b) => inRange(b.day));
  let revenue = ZERO, profit = ZERO, costedRevenue = ZERO, lineRevenue = ZERO, discount = ZERO, gross = ZERO, cogs = ZERO;
  const byPayment = { cash: ZERO, upi: ZERO, credit: ZERO };
  const daily = Object.fromEntries(daysIn(range).map((d) => [d, { revenue: ZERO, profit: ZERO, bills: 0 }]));
  const hourly = Array.from({ length: 24 }, () => ZERO);
  const items = {};
  const customers = {};
  for (const b of bills) {
    const bill = new Bill(b.lines.map(Line.fromJSON), Bill.discountFrom(b.discount));
    const payable = bill.payable;
    revenue = revenue.add(payable);
    discount = discount.add(bill.discountAmount);
    gross = gross.add(bill.total);
    for (const p of b.payments || [{ mode: b.paymentMode || "cash", amount: payable.toString() }]) {
      byPayment[p.mode] = (byPayment[p.mode] || ZERO).add(F(p.amount));
    }
    const day = daily[b.day];
    day.revenue = day.revenue.add(payable); day.bills += 1;
    hourly[hourOf(b.confirmedAt)] = hourly[hourOf(b.confirmedAt)].add(payable);
    const total = bill.total;
    const share = total.gt(0) ? total.sub(bill.discountAmount).div(total) : F(1); // discount spread over lines
    bill.lines.forEach((line, i) => {
      const net = line.amount.mul(share);
      lineRevenue = lineRevenue.add(net);
      const [dimension, base] = toBase(line.qty, line.unit);
      const row = (items[line.item] ||= { revenue: ZERO, profit: ZERO, cost: ZERO, costedRevenue: ZERO, costed: false, qty: {}, costedQty: ZERO, bills: 0 });
      row.revenue = row.revenue.add(net);
      row.qty[dimension] = (row.qty[dimension] || ZERO).add(base);
      row.bills += 1;
      const cost = b.costs?.[i];
      if (cost != null) {
        const p = net.sub(F(cost));
        profit = profit.add(p); costedRevenue = costedRevenue.add(net); cogs = cogs.add(F(cost));
        row.profit = row.profit.add(p); row.costed = true; row.cost = row.cost.add(F(cost));
        row.costedRevenue = row.costedRevenue.add(net); row.costedQty = row.costedQty.add(base);
        day.profit = day.profit.add(p);
      }
    });
    if (b.customerId) {
      const c = (customers[b.customerId] ||= { revenue: ZERO, bills: 0 });
      c.revenue = c.revenue.add(payable); c.bills += 1;
    }
  }
  const expenses = store.expenses(vendor).filter((e) => inRange(e.day));
  const expenseTotal = expenses.reduce((a, e) => a.add(F(e.amount)), ZERO);
  const byCategory = {};
  for (const e of expenses) byCategory[e.category] = (byCategory[e.category] || ZERO).add(F(e.amount));
  const istDay = (iso) => new Date(Date.parse(iso) + IST_MS).toISOString().slice(0, 10);
  const ledger = store.ledger(vendor).filter((e) => inRange(istDay(e.at)));
  const sum = (kind) => ledger.filter((e) => e.kind === kind).reduce((a, e) => a.add(F(e.amount)), ZERO);
  return { range, bills, revenue, profit, costedRevenue, lineRevenue, discount, gross, cogs, byPayment, daily, hourly, items,
    customers, expenses, expenseTotal, byCategory, creditGiven: sum("credit"), creditCollected: sum("payment") };
}

const money = (f) => fmtMoney(f);
const pct = (now, before) => (before.eq(0) ? null : Math.round(Number(now.sub(before).mul(100).div(before).round(1).toString()) * 10) / 10);

function qtyLabel(q) {
  return Object.entries(q).map(([dim, v]) => `${fmtQty(v.round(3))} ${BASE_LABEL[dim] || dim}`).join(" + ");
}

/** Everything the Reports screen and the voice answers need, as plain strings/numbers. */
export function analyse(store, vendor, period = "today") {
  const today = store.today();
  const range = periodRange(period, today);
  const cur = summarise(store, vendor, range);
  const prev = summarise(store, vendor, previousRange(range, period));
  const net = cur.profit.sub(cur.expenseTotal);
  const prevNet = prev.profit.sub(prev.expenseTotal);
  const name = (k) => ({ english: ITEMS_BY_KEY[k]?.english || k, telugu: ITEMS_BY_KEY[k]?.telugu || k });
  const items = Object.entries(cur.items).map(([k, v]) => ({
    item: k, ...name(k), revenue: money(v.revenue), profit: v.costed ? money(v.profit) : null,
    margin: v.costed && v.revenue.gt(0) ? Math.round(Number(v.profit.mul(100).div(v.revenue).round(0).toString())) : null,
    qty_label: qtyLabel(v.qty), bills: v.bills,
  }));
  // a lump-sum bill ("goods worth 500") is not a product: it never ranks as a best seller
  const products = items.filter((i) => i.item !== "goods");
  const byRevenue = [...products].sort((a, b) => Number(b.revenue) - Number(a.revenue));
  const stock = store.stock(vendor);
  const soldKeys = new Set(Object.keys(cur.items));
  const lowStock = Object.entries(stock)
    .filter(([, st]) => st.low != null && F(st.qty).lte(F(st.low)))
    .map(([k, st]) => ({ item: k, ...name(k), qty_label: `${fmtQty(F(st.qty).round(3))} ${BASE_LABEL[st.dimension]}` }));
  const notSelling = Object.entries(stock)
    .filter(([k, st]) => F(st.qty).gt(0) && !soldKeys.has(k))
    .map(([k, st]) => ({ item: k, ...name(k), qty_label: `${fmtQty(F(st.qty).round(3))} ${BASE_LABEL[st.dimension]}` }));
  const people = Object.entries(cur.customers).map(([id, c]) => ({ id, name: store.getCustomer(vendor, id)?.name || id,
    revenue: money(c.revenue), bills: c.bills })).sort((a, b) => Number(b.revenue) - Number(a.revenue));
  const busiest = cur.hourly.reduce((best, v, h) => (v.gt(cur.hourly[best]) ? h : best), 0);
  const bestDay = Object.entries(cur.daily).reduce((best, [d, v]) => (!best || v.revenue.gt(cur.daily[best].revenue) ? d : best), null);
  // profit & loss: what made the profit, what changed it, what lost money
  const prevItems = prev.items;
  const keys = new Set([...Object.keys(cur.items), ...Object.keys(prevItems)]);
  const drivers = [...keys].map((k) => {
    const now = cur.items[k]?.costed ? cur.items[k].profit : ZERO;
    const was = prevItems[k]?.costed ? prevItems[k].profit : ZERO;
    return { item: k, ...name(k), change: now.sub(was) };
  }).filter((d) => !d.change.eq(0)).sort((a, b) => Number(b.change.sub(a.change).toString()));
  const unit = (v) => BASE_LABEL[Object.keys(v.qty)[0]] || "";
  const pnl = {
    gross_sales: money(cur.gross), discount: money(cur.discount), sales: money(cur.revenue),
    round_off: money(cur.revenue.sub(cur.gross.sub(cur.discount))),
    cost_of_goods: money(cur.cogs), uncosted_sales: money(cur.lineRevenue.sub(cur.costedRevenue)),
    gross_profit: money(cur.profit),
    margin: cur.costedRevenue.gt(0) ? Math.round(Number(cur.profit.mul(100).div(cur.costedRevenue).round(0).toString())) : null,
    expenses: money(cur.expenseTotal),
    expenses_by_category: Object.fromEntries(Object.entries(cur.byCategory).sort((a, b) => b[1].cmp(a[1])).map(([k, v]) => [k, money(v)])),
    net: money(net),
    profit_change: money(cur.profit.sub(prev.profit)),
    up: drivers.filter((d) => d.change.gt(0)).slice(0, 3).map((d) => ({ ...d, change: money(d.change) })),
    down: drivers.filter((d) => d.change.lt(0)).reverse().slice(0, 3).map((d) => ({ ...d, change: money(d.change) })),
    // sold below cost: average selling price under average cost
    loss_items: Object.entries(cur.items).filter(([, v]) => v.costed && v.profit.lt(0)).map(([k, v]) => ({
      item: k, ...name(k), loss: money(F(0).sub(v.profit)), unit: unit(v),
      sell: v.costedQty.gt(0) ? money(v.costedRevenue.div(v.costedQty)) : null,
      cost: v.costedQty.gt(0) ? money(v.cost.div(v.costedQty)) : null })),
    low_margin: items.filter((i) => i.margin != null && i.margin >= 0 && i.margin < 10).map((i) => ({ item: i.item, english: i.english, telugu: i.telugu, margin: i.margin })),
    uncosted_items: Object.entries(cur.items).filter(([, v]) => !v.costed).map(([k]) => ({ item: k, ...name(k) })),
  };
  return {
    period, from: range.from, to: range.to, pnl,
    bills: cur.bills.length,
    revenue: money(cur.revenue),
    avg_bill: cur.bills.length ? money(cur.revenue.div(cur.bills.length).round(0)) : "0",
    profit: money(cur.profit),
    // share of sales whose cost price is known: profit only counts those
    cost_coverage: cur.lineRevenue.gt(0) ? Math.round(Number(cur.costedRevenue.mul(100).div(cur.lineRevenue).round(0).toString())) : 100,
    expenses: money(cur.expenseTotal),
    net_profit: money(net),
    discount: money(cur.discount),
    by_payment: Object.fromEntries(Object.entries(cur.byPayment).map(([k, v]) => [k, money(v)])),
    credit_given: money(cur.creditGiven), credit_collected: money(cur.creditCollected),
    change: { revenue: pct(cur.revenue, prev.revenue), profit: pct(cur.profit, prev.profit), net: pct(net, prevNet), bills: pct(F(cur.bills.length), F(prev.bills.length)) },
    previous: { revenue: money(prev.revenue), profit: money(prev.profit), net_profit: money(prevNet), bills: prev.bills.length },
    daily: Object.entries(cur.daily).map(([day, v]) => ({ day, revenue: money(v.revenue), profit: money(v.profit), bills: v.bills })),
    hourly: cur.hourly.map((v) => money(v)),
    busiest_hour: cur.revenue.gt(0) ? busiest : null,
    best_day: cur.revenue.gt(0) ? bestDay : null,
    top_items: byRevenue.slice(0, 10),
    top_by_profit: products.filter((i) => i.profit != null).sort((a, b) => Number(b.profit) - Number(a.profit)).slice(0, 5),
    top_by_bills: [...products].sort((a, b) => b.bills - a.bills).slice(0, 5),
    least_items: byRevenue.slice(-3).reverse(),
    customers: people.slice(0, 5),
    expenses_by_category: Object.fromEntries(Object.entries(cur.byCategory).map(([k, v]) => [k, money(v)])),
    low_stock: lowStock,
    not_selling: notSelling.slice(0, 8),
  };
}

// ---------------------------------------------------------------- credit timeline

/**
 * A customer's (or supplier's) account day by day: every credit and payment with
 * the balance after it, and which bills are still unpaid. Payments clear the
 * oldest credit first (first in, first out).
 */
export function accountTimeline(store, vendor, customerId) {
  const entries = store.ledger(vendor, customerId).slice().sort((a, b) => a.at.localeCompare(b.at));
  let balance = ZERO;
  const open = []; // credits not yet cleared, oldest first
  const rows = entries.map((e) => {
    const amount = F(e.amount);
    const plus = e.kind === "credit" || e.kind === "purchase";
    balance = plus ? balance.add(amount) : balance.sub(amount);
    const row = { kind: e.kind, amount: money(amount), mode: e.mode || null, billId: e.billId || null,
      day: new Date(Date.parse(e.at) + IST_MS).toISOString().slice(0, 10), time: new Date(Date.parse(e.at) + IST_MS).toISOString().slice(11, 16),
      balance: money(balance), left: null, items: null };
    if (e.billId) {
      const b = store.getBill(vendor, e.billId);
      if (b) row.items = b.bill.lines.map((l) => ({ english: ITEMS_BY_KEY[l.item]?.english || l.item, telugu: ITEMS_BY_KEY[l.item]?.telugu || l.item }));
    }
    if (plus) open.push({ row, left: amount });
    else {
      let pay = amount;
      while (pay.gt(0) && open.length) {
        const first = open[0];
        const take = pay.lt(first.left) ? pay : first.left;
        first.left = first.left.sub(take); pay = pay.sub(take);
        if (first.left.eq(0)) open.shift();
      }
    }
    return row;
  });
  for (const o of open) o.row.left = money(o.left);
  for (const r of rows) if ((r.kind === "credit" || r.kind === "purchase") && r.left === null) r.left = "0";
  const days = [];
  for (const r of rows) {
    let d = days[days.length - 1];
    if (!d || d.day !== r.day) { d = { day: r.day, entries: [], added: ZERO, paid: ZERO }; days.push(d); }
    d.entries.push(r);
    if (r.kind === "credit" || r.kind === "purchase") d.added = d.added.add(F(r.amount)); else d.paid = d.paid.add(F(r.amount));
    d.balance = r.balance;
  }
  return {
    balance: money(balance),
    days: days.reverse().map((d) => ({ ...d, added: money(d.added), paid: money(d.paid), entries: d.entries.reverse() })),
    unpaid: open.map((o) => ({ billId: o.row.billId, day: o.row.day, amount: o.row.amount, left: money(o.left), kind: o.row.kind })),
  };
}

// ---------------------------------------------------------------- stock analytics

/**
 * Everything about the stock: value at cost, how fast each item sells (last 30
 * days), how many days it will last, what is running out, what to reorder for
 * the next 7 days, what is not selling, and recent purchases.
 */
export function stockReport(store, vendor) {
  const today = store.today();
  const from30 = addDays(today, -29), from7 = addDays(today, -6);
  const stock = store.stock(vendor);
  const sold30 = {}, sold7 = {}, firstSeen = {};
  for (const b of store.allBills(vendor)) {
    for (const l of b.lines.map(Line.fromJSON)) {
      firstSeen[l.item] = firstSeen[l.item] && firstSeen[l.item] < b.day ? firstSeen[l.item] : b.day;
      if (b.day < from30) continue;
      const [dim, base] = toBase(l.qty, l.unit);
      if (stock[l.item] && stock[l.item].dimension !== dim) continue;
      sold30[l.item] = (sold30[l.item] || ZERO).add(base);
      if (b.day >= from7) sold7[l.item] = (sold7[l.item] || ZERO).add(base);
    }
  }
  for (const p of store.purchases(vendor)) firstSeen[p.item] = firstSeen[p.item] && firstSeen[p.item] < p.day ? firstSeen[p.item] : p.day;
  const name = (k) => ({ english: ITEMS_BY_KEY[k]?.english || k, telugu: ITEMS_BY_KEY[k]?.telugu || k });
  const q = (f) => fmtQty(f.round(2));
  const rows = Object.entries(stock).map(([k, st]) => {
    const qty = F(st.qty);
    const unit = BASE_LABEL[st.dimension];
    const span = Math.max(1, Math.min(30, Math.round((Date.parse(today) - Date.parse(firstSeen[k] || today)) / 864e5) + 1));
    const s30 = sold30[k] || ZERO, s7 = sold7[k] || ZERO;
    const perDay = s30.div(span);
    const daysLeft = qty.gt(0) && perDay.gt(0) ? Math.floor(Number(qty.div(perDay).round(1).toString())) : null;
    const value = st.cost != null && qty.gt(0) ? qty.mul(F(st.cost)).round(2) : ZERO;
    const low = st.low != null && qty.lte(F(st.low));
    const status = qty.lte(0) ? "out" : low || (daysLeft != null && daysLeft < 3) ? "low"
      : s30.eq(0) ? "dead" : daysLeft != null && daysLeft > 60 ? "over" : "ok";
    const need = perDay.mul(7).sub(qty.gt(0) ? qty : ZERO);
    return { item: k, ...name(k), unit, qty: q(qty), value: money(value), cost: st.cost != null ? money(F(st.cost)) : null,
      sold7: q(s7), sold30: q(s30), per_day: q(perDay), days_left: daysLeft, status,
      reorder: perDay.gt(0) && need.gt(0) ? q(st.dimension === "count" || st.dimension === "packet" || st.dimension === "bunch" ? F(Math.ceil(Number(need.toString()))) : need.round(1)) : null };
  });
  const total = rows.reduce((a, r) => a.add(F(r.value)), ZERO);
  const deadValue = rows.filter((r) => r.status === "dead").reduce((a, r) => a.add(F(r.value)), ZERO);
  const monthStart = `${today.slice(0, 8)}01`;
  const bought = store.purchases(vendor).filter((p) => p.day >= monthStart && p.total).reduce((a, p) => a.add(F(p.total)), ZERO);
  const order = { out: 0, low: 1, ok: 2, over: 3, dead: 4 };
  return {
    value: money(total), items: rows.length,
    out: rows.filter((r) => r.status === "out").length, low: rows.filter((r) => r.status === "low").length,
    dead_value: money(deadValue), bought_this_month: money(bought),
    running_out: rows.filter((r) => r.status === "out" || r.status === "low").sort((a, b) => (a.days_left ?? -1) - (b.days_left ?? -1)),
    reorder: rows.filter((r) => r.reorder).sort((a, b) => (a.days_left ?? 0) - (b.days_left ?? 0)),
    fast: rows.filter((r) => Number(r.sold7) > 0).sort((a, b) => Number(b.sold7) - Number(a.sold7)).slice(0, 5),
    dead: rows.filter((r) => r.status === "dead"),
    over: rows.filter((r) => r.status === "over"),
    all: rows.sort((a, b) => order[a.status] - order[b.status] || Number(b.value) - Number(a.value)),
    by_value: rows.filter((r) => Number(r.value) > 0).sort((a, b) => Number(b.value) - Number(a.value)).slice(0, 8),
    purchases: store.purchases(vendor).slice(-10).reverse().map((p) => ({ ...p, ...name(p.item),
      supplier: p.supplierId ? store.getCustomer(vendor, p.supplierId)?.name || null : null })),
  };
}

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
  let revenue = ZERO, profit = ZERO, costedRevenue = ZERO, lineRevenue = ZERO, discount = ZERO;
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
      const row = (items[line.item] ||= { revenue: ZERO, profit: ZERO, costed: false, qty: {}, bills: 0 });
      row.revenue = row.revenue.add(net);
      row.qty[dimension] = (row.qty[dimension] || ZERO).add(base);
      row.bills += 1;
      const cost = b.costs?.[i];
      if (cost != null) {
        const p = net.sub(F(cost));
        profit = profit.add(p); costedRevenue = costedRevenue.add(net);
        row.profit = row.profit.add(p); row.costed = true;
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
  return { range, bills, revenue, profit, costedRevenue, lineRevenue, discount, byPayment, daily, hourly, items,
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
  const byRevenue = [...items].sort((a, b) => Number(b.revenue) - Number(a.revenue));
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
  return {
    period, from: range.from, to: range.to,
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
    top_by_profit: items.filter((i) => i.profit != null).sort((a, b) => Number(b.profit) - Number(a.profit)).slice(0, 5),
    top_by_bills: [...items].sort((a, b) => b.bills - a.bills).slice(0, 5),
    least_items: byRevenue.slice(-3).reverse(),
    customers: people.slice(0, 5),
    expenses_by_category: Object.fromEntries(Object.entries(cur.byCategory).map(([k, v]) => [k, money(v)])),
    low_stock: lowStock,
    not_selling: notSelling.slice(0, 8),
  };
}

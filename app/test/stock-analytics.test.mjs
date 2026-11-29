// Stock in, cost and profit, expenses, suppliers, and the analysis behind Reports.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Assistant } from "../www/core/assistant.js";
import { Store } from "../www/core/store.js";
import { analyse, periodRange, previousRange } from "../www/core/analytics.js";

let clock = new Date("2026-11-29T10:30:00+05:30");
const setup = () => {
  clock = new Date("2026-11-29T10:30:00+05:30");
  const store = new Store(undefined, () => clock);
  return { store, bot: new Assistant(store) };
};

test("purchases set stock and average cost; sales use them for profit", () => {
  const { store, bot } = setup();
  bot.handle("50 kilo biyyam vachindi kilo 40");
  bot.handle("50 kilo biyyam vachindi kilo 50"); // average cost now ₹45/kg
  assert.equal(store.stock("demo").rice.qty, "100");
  bot.handle("rice 10 kilo 60");
  bot.handle("cash");
  assert.equal(store.stock("demo").rice.qty, "90");
  const a = analyse(store, "demo", "today");
  assert.equal(a.revenue, "600");
  assert.equal(a.profit, "150"); // 10 kg x (60 - 45)
  assert.equal(a.cost_coverage, 100);
  assert.equal(a.top_items[0].item, "rice");
  assert.equal(a.top_items[0].margin, 25);
});

test("profit counts only items with a cost price, and says how much", () => {
  const { store, bot } = setup();
  bot.handle("rice 10 kilo vachindi kilo 40");
  bot.handle("rice 1 kilo 60, tomato 1 kilo 40");
  bot.handle("upi");
  const a = analyse(store, "demo", "today");
  assert.equal(a.profit, "20");
  assert.equal(a.cost_coverage, 60);
});

test("discount reduces sales and profit; expenses make net profit", () => {
  const { store, bot } = setup();
  bot.handle("oil 10 litre vachindi litre 120");
  bot.handle("oil 2 litre 150"); bot.handle("discount 20"); bot.handle("cash");
  bot.handle("current bill 500 kattanu");
  const a = analyse(store, "demo", "today");
  assert.equal(a.revenue, "280");
  assert.equal(a.profit, "40"); // 300 - 20 discount - 240 cost
  assert.equal(a.expenses, "500");
  assert.equal(a.net_profit, "-460");
  assert.deepEqual(a.expenses_by_category, { electricity: "500" });
});

test("supplier on credit, then paid; low stock alert", () => {
  const { store, bot } = setup();
  bot.handle("టమాట 20 కిలోలు వచ్చింది కిలో 25 Ravi నుంచి అప్పు");
  const ravi = store.customers("demo").find((c) => c.name === "Ravi");
  assert.equal(ravi.kind, "supplier");
  assert.equal(store.balance("demo", ravi.id).toString(), "500");
  bot.handle("Ravi ki 300 ichanu");
  assert.equal(store.balance("demo", ravi.id).toString(), "200");
  assert.equal(store.dues("demo").length, 0); // suppliers are not customers who owe us
  store.setStock("demo", "tomato", { unit: "kg", low: "5" });
  bot.handle("tomato 16 kilo 40"); bot.handle("cash");
  assert.match(bot.handle("emi aipotunnayi").en, /Running out: Tomato 4 kg/);
});

test("periods, previous period and change", () => {
  const { store, bot } = setup();
  clock = new Date("2026-11-20T10:00:00+05:30");
  bot.handle("rice 1 kilo 50"); bot.handle("cash");
  clock = new Date("2026-11-29T18:15:00+05:30");
  bot.handle("rice 2 kilo 50"); bot.handle("cash");
  const week = analyse(store, "demo", "week");
  assert.equal(week.revenue, "100");
  assert.equal(week.previous.revenue, "50");
  assert.equal(week.change.revenue, 100);
  assert.equal(week.daily.length, 7);
  assert.equal(week.busiest_hour, 18);
  assert.equal(analyse(store, "demo", "month").revenue, "150");
  assert.deepEqual(periodRange("month", "2026-11-29"), { from: "2026-11-01", to: "2026-11-29" });
  assert.deepEqual(previousRange({ from: "2026-11-01", to: "2026-11-29" }, "month"), { from: "2026-10-01", to: "2026-10-29" });
});

test("voice questions about the business", () => {
  const { bot } = setup();
  bot.handle("rice 5 kilo vachindi kilo 45");
  bot.handle("rice 2 kilo 60"); bot.handle("cash");
  assert.match(bot.handle("ఈరోజు లాభం ఎంత").te, /లాభం 30/);
  assert.match(bot.handle("ekkuva ammudupoyindi edi").en, /best sellers: Rice/);
  assert.match(bot.handle("biyyam stock entha").en, /Rice: 3 kg in stock/);
  assert.match(bot.handle("ee nela entha ammanu").en, /This month: 1 bill, sales ₹120/);
});

test("stock page numbers: value, days left, reorder, not selling", async () => {
  const { stockReport } = await import("../www/core/analytics.js");
  const { store, bot } = setup();
  clock = new Date("2026-11-20T10:00:00+05:30");
  bot.handle("50 kilo biyyam vachindi kilo 45"); bot.handle("10 litre oil vachindi litre 120");
  for (let d = 0; d < 10; d++) {
    clock = new Date(Date.parse("2026-11-20T11:00:00+05:30") + d * 864e5);
    bot.handle("rice 3 kilo 60"); bot.handle("cash");
  }
  const r = stockReport(store, "demo");
  const rice = r.all.find((x) => x.item === "rice");
  assert.equal(rice.qty, "20");
  assert.equal(rice.days_left, 6);
  assert.equal(rice.reorder, "1");
  assert.equal(r.value, "2100"); // 20 x 45 + 10 x 120
  assert.deepEqual(r.dead.map((x) => x.item), ["oil"]);
  assert.match(bot.handle("stock viluva entha").en, /Stock worth ₹2100/);
  assert.match(bot.handle("emi konali").en, /buy: Rice 1 kg/);
  assert.equal(bot.handle("reports chupinchu").intent, "navigate");
});

test("customer account: running balance per day, oldest bill paid first", async () => {
  const { accountTimeline } = await import("../www/core/analytics.js");
  const { store, bot } = setup();
  clock = new Date("2026-11-25T10:00:00+05:30"); bot.handle("tomato 1 kilo 30"); bot.handle("Ramesh peru meeda appu");
  clock = new Date("2026-11-27T10:00:00+05:30"); bot.handle("rice 1 kilo 40"); bot.handle("రమేష్ పేరు మీద అప్పు");
  clock = new Date("2026-11-28T10:00:00+05:30"); bot.handle("Ramesh 50 kattadu");
  const id = store.customers("demo")[0].id;
  assert.equal(store.customers("demo").length, 1); // రమేష్ is the same Ramesh
  const t = accountTimeline(store, "demo", id);
  assert.deepEqual(t.days.map((d) => [d.day, d.balance]), [["2026-11-28", "20"], ["2026-11-27", "70"], ["2026-11-25", "30"]]);
  assert.deepEqual(t.unpaid.map((u) => [u.billId, u.left]), [[2, "20"]]);
  assert.equal(bot.handle("Ramesh khata chupinchu").intent, "open_customer");
});

test("profit and loss explained, with the reason for a loss", () => {
  const { bot } = setup();
  bot.handle("20 kilo tomato vachindi kilo 22");
  bot.handle("tomato 5 kilo 20"); bot.handle("cash");
  bot.handle("adde 300 kharchu");
  const r = bot.handle("ఈరోజు నష్టం ఎందుకు");
  assert.match(r.en, /net loss of ₹310/);
  assert.match(r.en, /Tomato lost ₹10: sold at about ₹20\/kg but cost ₹22\/kg/);
  assert.match(r.te, /నష్టానికి కారణం/);
});

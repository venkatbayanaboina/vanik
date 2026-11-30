// Saving bills by voice: customer names, split payments, credit and the ledger.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Assistant } from "../www/core/assistant.js";
import { Store } from "../www/core/store.js";

const setup = () => {
  const store = new Store(undefined, () => new Date("2026-11-29T10:30:00+05:30"));
  const bot = new Assistant(store);
  bot.handle("tomato 2 kilo 40, onion 1 kilo 35"); // ₹115
  return { store, bot };
};
const lastBill = (store) => store.recentBills("demo", 1)[0];

test("UPI part, rest on credit in a name", () => {
  const { store, bot } = setup();
  const r = bot.handle("Ramesh peru meeda save, upi 50 migatadi appu");
  assert.equal(r.intent, "confirm", r.en);
  const b = lastBill(store);
  assert.deepEqual(b.payments, [{ mode: "upi", amount: "50" }, { mode: "credit", amount: "65" }]);
  assert.equal(store.getCustomer("demo", b.customerId).name, "Ramesh");
  assert.equal(store.balance("demo", b.customerId).toString(), "65");
  assert.match(r.en, /Ramesh now owes ₹65/);
});

test("all on credit asks whose name, then saves on the answer", () => {
  const { store, bot } = setup();
  const ask = bot.handle("అప్పు");
  assert.equal(ask.intent, "ask");
  assert.match(ask.te, /ఎవరి పేరు/);
  assert.equal(store.recentBills("demo").length, 0);
  const r = bot.handle("రమేష్");
  assert.equal(r.intent, "confirm", r.en);
  const b = lastBill(store);
  assert.deepEqual(b.payments, [{ mode: "credit", amount: "115" }]);
  assert.equal(store.getCustomer("demo", b.customerId).name, "రమేష్");
});

test("part payment without a name asks how the rest is paid", () => {
  const { store, bot } = setup();
  const ask = bot.handle("cash 100");
  assert.equal(ask.intent, "ask");
  assert.match(ask.en, /remaining ₹15/);
  const r = bot.handle("upi");
  assert.equal(r.intent, "confirm", r.en);
  assert.deepEqual(lastBill(store).payments, [{ mode: "cash", amount: "100" }, { mode: "upi", amount: "15" }]);
});

test("a name with a part payment puts the rest on credit", () => {
  const { store, bot } = setup();
  const r = bot.handle("Suresh name, upi 100");
  assert.equal(r.intent, "confirm", r.en);
  assert.deepEqual(lastBill(store).payments, [{ mode: "upi", amount: "100" }, { mode: "credit", amount: "15" }]);
});

test("paying more than the bill is refused", () => {
  const { bot, store } = setup();
  const r = bot.handle("upi 500");
  assert.equal(r.ok, false);
  assert.equal(store.recentBills("demo").length, 0);
});

test("customer pays later, dues go down; dues query", () => {
  const { store, bot } = setup();
  bot.handle("Ramesh peru meeda appu");
  const paid = bot.handle("Ramesh 100 kattadu");
  assert.equal(paid.intent, "customer_payment", paid.en);
  assert.match(paid.en, /still owes ₹15/);
  const q = bot.handle("Ramesh baaki entha");
  assert.match(q.en, /Ramesh owes ₹15/);
  const all = bot.handle("dues");
  assert.match(all.en, /1 customer owes ₹15/);
});

test("a plain UPI save still works, and sales split by mode", () => {
  const { store, bot } = setup();
  bot.handle("upi");
  bot.handle("rice 1 kilo 60");
  bot.handle("cash 20, upi 40");
  const by = bot.handle("ఈరోజు ఎంత అమ్మాను").query.by_payment;
  assert.deepEqual(by, { cash: "20", upi: "155" });
});

test("something else instead of a name drops the question", () => {
  const { store, bot } = setup();
  bot.handle("credit");
  const r = bot.handle("tomato 3 kilo");
  assert.equal(r.intent, "order");
  assert.equal(store.getSession("demo").pending_save, null);
});

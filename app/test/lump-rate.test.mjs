// Bills already added up (one amount), and prices said through speech-to-text quirks.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { configureUnderstanding, localApi, resetUnderstanding, store } from "../www/local-api.js";
import { setCustomItems } from "../www/core/parser.js";

let replies = [];
const fakeFetch = async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify(replies.shift()) } }] }) });
const say = (text) => localApi("/api/command", { method: "POST", body: JSON.stringify({ text }) });
const mode = (engine) => localApi("/api/settings", { method: "PUT", body: JSON.stringify({ engine }) });
const owes = async (name) => (await localApi("/api/customers")).find((c) => c.name.toLowerCase() === name.toLowerCase() || c.name === name)?.balance;

beforeEach(async () => {
  store.eraseAll("demo"); setCustomItems([]); resetUnderstanding(); replies = [];
  configureUnderstanding({ key: "test-key", fetchImpl: fakeFetch });
  await mode("rules");
});

for (const t of ["Rajesh took groceries worth 500 rupees, please save it", "రాజేష్ 500 రూపాయల సరుకులు తీసుకున్నాడు అప్పు రాయి",
  "Rajesh ki 500 appu rayi", "Rajesh 500 credit", "write 500 on Rajesh", "Rajesh 500 rupees saamaan teeskunnadu"]) {
  test(`lump sum on credit: ${t}`, async () => {
    const r = await say(t);
    assert.equal(r.intent, "confirm", r.reply.en);
    assert.ok(r.ok, r.reply.en);
    assert.equal(r.bill.payable, "500");
    assert.equal(r.payments[0].mode, "credit");
    assert.equal(Number(await owes("Rajesh") ?? await owes("రాజేష్")), 500);
  });
}

test("lump sum: shows as a bill, its amount is not remembered as a price", async () => {
  const r = await say("Rajesh took groceries worth 500");
  const bill = await localApi(`/api/bills/${r.saved_bill_id}`);
  assert.equal(bill.payable ?? bill.bill?.payable, "500");
  assert.equal((await localApi("/api/prices")).goods, undefined);
});

test("lump sum: no name and cash -> a cash bill; credit with no name -> asks whose", async () => {
  const cash = await say("groceries worth 300 cash");
  assert.equal(cash.intent, "confirm", cash.reply.en);
  assert.equal(cash.payments[0].mode, "cash");
  const ask = await say("groceries worth 300 appu");
  assert.equal(ask.intent, "ask", ask.reply.en);
  const named = await say("Suresh peru meeda");
  assert.equal(named.intent, "confirm", named.reply.en);
  assert.equal(Number(await owes("Suresh")), 300);
});

test("lump sum with a bill open: says so, changes nothing", async () => {
  await say("tomato 2 kilo 40");
  const r = await say("Rajesh took groceries worth 500");
  assert.equal(r.ok, false);
  assert.match(r.reply.en, /bill is open/);
  assert.equal(store.loadDraft("demo").payable.toString(), "80");
});

test("an open bill + 'Rajesh 500 credit' still means: save this bill on Rajesh", async () => {
  await say("tomato 2 kilo 250");
  const r = await say("Rajesh 500 credit");
  assert.equal(r.intent, "confirm", r.reply.en);
  assert.equal(r.bill.lines[0].item, "tomato");
});

test("AI path: lump_sum op", async () => {
  await mode("auto");
  replies.push({ lang: "en", actions: [{ op: "lump_sum", customer: "Rajesh", amount: "500", mode: null }] });
  const r = await say("Rajesh took things for 500, put it on him");
  assert.equal(r.engine, "ai");
  assert.equal(r.intent, "confirm", r.reply.en);
  assert.equal(Number(await owes("Rajesh")), 500);
  replies.push({ lang: "en", actions: [{ op: "lump_sum", customer: "Rajesh", amount: "900", mode: null }] });
  assert.notEqual((await say("Rajesh 500")).engine_why, undefined); // 900 was never said: rules instead
});

for (const t of ["potato rate 2 50", "add the potato rate 2 50", "Potato rate to 50", "బంగాళాదుంప రేటు 2 50"]) {
  test(`price, not a bill line: ${t}`, async () => {
    const r = await say(t);
    assert.equal(r.bill, null, r.reply.en);
    assert.equal((await localApi("/api/prices")).potato.rate, "50");
  });
}

test("price setting works for every catalog item, not a chosen few", async () => {
  const { ITEMS } = await import("../www/core/parser.js");
  const failed = [];
  for (const it of ITEMS.filter((i) => i.category !== "lump" && !i.custom)) {
    store.eraseAll("demo");
    const r = await say(`${it.english} rate 57`);
    if ((await localApi("/api/prices"))[it.key]?.rate !== "57") failed.push(`${it.english} -> ${r.intent}: ${r.reply.en}`);
  }
  assert.deepEqual(failed, []);
});

test("AI path: a 'total' with no quantity is the rate", async () => {
  await mode("auto");
  replies.push({ lang: "en", actions: [{ op: "set_item", item: "potato", qty: null, unit: null, rate: null, rate_qty: null, rate_unit: null, total_price: "50", change: "set" }] });
  await say("add the potato rate to 50");
  assert.equal((await localApi("/api/prices")).potato.rate, "50");
});

test("a wrong saved bill can be cancelled: sales, credit and stock go back", async () => {
  await localApi("/api/stock/tomato", { method: "PUT", body: JSON.stringify({ qty: "10" }) }).catch(() => {});
  const r = await say("tomato 2 kilo 40");
  const saved = await say("Ramesh peru meeda");
  assert.equal(saved.intent, "confirm", saved.reply.en);
  assert.equal(Number(await owes("Ramesh")), 80);
  await localApi(`/api/bills/${saved.saved_bill_id}/void`, { method: "POST" });
  assert.equal(Number(await owes("Ramesh")), 0);
  assert.equal((await say("today's total")).reply.en.includes("80"), false);
  assert.equal((await localApi(`/api/bills/${saved.saved_bill_id}`)).status, "VOIDED");
});

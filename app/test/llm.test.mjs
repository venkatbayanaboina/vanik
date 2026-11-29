// The language-model path, with a fake Sarvam: what the model says is checked
// (grounded numbers, known operations) before it touches the bill.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { buildMessages, extractJson, groundedNumbers, toCommands } from "../www/core/llm.js";
import { configureUnderstanding, localApi, resetUnderstanding, store } from "../www/local-api.js";
import { setCustomItems } from "../www/core/parser.js";

let replies = [];
let sent = [];
const fakeFetch = async (url, init) => {
  sent.push(JSON.parse(init.body));
  const next = replies.shift();
  if (next instanceof Error) throw next;
  if (typeof next === "number") return { ok: false, status: next, json: async () => ({}) };
  return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: next } }] }) };
};
const say = (text) => localApi("/api/command", { method: "POST", body: JSON.stringify({ text }) });
const model = (obj) => "```json\n" + JSON.stringify(obj) + "\n```";
const item = (o) => ({ op: "set_item", item: null, name: null, qty: null, unit: null, rate: null, rate_qty: null,
  rate_unit: null, total_price: null, add: false, ...o });

beforeEach(() => {
  store.eraseAll("demo");
  setCustomItems([]);
  resetUnderstanding();
  replies = []; sent = [];
  configureUnderstanding({ key: "test-key", fetchImpl: fakeFetch });
});

test("free phrasing, mixed language: the model's reading is billed exactly", async () => {
  replies.push(model({ lang: "te", actions: [
    item({ item: "tomato", qty: "2", unit: "kg", rate: "40", rate_qty: "1", rate_unit: "kg" }),
    item({ item: "rice", qty: "5", unit: "kg", rate: "62", rate_qty: "1", rate_unit: "kg" })] }));
  const r = await say("ఒక రెండు కిలోలు టమాటాలు ఇవ్వు, కిలో నలభై అంట, ఇంకా rice five kg 62 rupees");
  assert.equal(r.source, "llm");
  assert.equal(r.bill.payable, "390");
  assert.equal(sent[0].model, "sarvam-105b-conversations");
});

test("an invented number is rejected and the rules read it instead", async () => {
  replies.push(model({ lang: "en", actions: [item({ item: "tomato", qty: "15", unit: "kg", rate: "40", rate_unit: "kg" })] }));
  const r = await say("tomato 1.5 kilo 40");
  assert.equal(r.source, "rules");
  assert.equal(r.bill.lines[0].qty, "1.5");
});

test("a product not in the catalog is added and remembered", async () => {
  replies.push(model({ lang: "te", actions: [item({ name: "Good Day", qty: "3", unit: "packet", rate: "10", rate_qty: "1", rate_unit: "packet" })] }));
  const r = await say("good day biscuits moodu packets padi rupayalu");
  assert.equal(r.source, "llm");
  assert.equal(r.bill.lines[0].english, "Good Day");
  assert.equal(r.bill.payable, "30");
  const items = await localApi("/api/items");
  assert.ok(items.some((i) => i.english === "Good Day" && i.custom));
});

test("save with split payment and a name, by voice", async () => {
  replies.push(model({ lang: "en", actions: [item({ item: "oil", qty: "1", unit: "l", rate: "150", rate_qty: "1", rate_unit: "l" })] }));
  await say("oil one litre 150");
  replies.push(model({ lang: "te", actions: [{ op: "save_bill", customer: "రమేష్", payments: [{ mode: "upi", amount: "100" }], rest: "credit" }] }));
  const r = await say("రమేష్ పేరు మీద రాయి, phonepe 100 వేశాడు మిగతాది అప్పు");
  assert.equal(r.intent, "confirm", r.reply.en);
  assert.deepEqual(r.payments, [{ mode: "upi", amount: "100" }, { mode: "credit", amount: "50" }]);
  const people = await localApi("/api/customers");
  assert.deepEqual(people.map((c) => [c.name, c.balance]), [["రమేష్", "50"]]);
});

test("the app asks whose name; the model's answer_name completes the save", async () => {
  replies.push(model({ lang: "en", actions: [item({ item: "sugar", qty: "2", unit: "kg", rate: "45", rate_qty: "1", rate_unit: "kg" })] }));
  await say("sugar 2 kg 45");
  replies.push(model({ lang: "te", actions: [{ op: "save_bill", customer: null, payments: [], rest: "credit" }] }));
  const ask = await say("మొత్తం అప్పు");
  assert.equal(ask.intent, "ask");
  replies.push(model({ lang: "te", actions: [{ op: "answer_name", customer: "Suresh" }] }));
  const r = await say("suresh");
  assert.equal(r.intent, "confirm", r.reply.en);
  assert.match(sent[2].messages[0].content, /The app just asked: Whose name/);
  assert.deepEqual(r.payments, [{ mode: "credit", amount: "90" }]);
});

test("no network or a bad key falls back to the rules", async () => {
  replies.push(new TypeError("offline"));
  assert.equal((await say("onion 1 kilo 30")).source, "rules");
  replies.push(401);
  assert.equal((await say("onion 2 kilo")).source, "rules");
  // a bad key turns the model off until reset: no further calls
  const before = sent.length;
  await say("onion 3 kilo");
  assert.equal(sent.length, before);
});

test("grounding knows Telugu number words, halves and kg/g forms", () => {
  const g = groundedNumbers("టమాట అర కిలో, ఉల్లిపాయ 1 kg 200 grams, పాలు రెండు");
  for (const v of ["0.5", "1.2", "200", "0.2", "2", "1"]) assert.ok(g.has(v), v);
  assert.ok(!g.has("15"));
});

test("malformed or unknown operations are rejected", () => {
  assert.equal(toCommands({ actions: [{ op: "delete_everything" }] }, "x"), null);
  assert.equal(toCommands({ actions: [{ op: "save_bill", payments: [{ mode: "bitcoin", amount: "5" }] }] }, "5"), null);
  assert.equal(extractJson("sure! {\"lang\":\"te\",\"actions\":[]} hope it helps")?.lang, "te");
  assert.equal(extractJson("<think>{bad}</think> no json"), null);
});

test("the prompt carries the catalog, the bill and known customers", () => {
  const m = buildMessages("hi", { bill: { lines: [{ item: "tomato", qty: "2", unit: "kg", rate_label: "₹40/kg" }] }, customers: ["Ramesh"] });
  assert.match(m[0].content, /tomato=Tomato\/టమాట/);
  assert.match(m[0].content, /Current bill: tomato 2 kg @ ₹40\/kg/);
  assert.match(m[0].content, /Known customers: Ramesh/);
  assert.equal(m.at(-1).content, "hi");
});

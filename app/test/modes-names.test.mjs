// Understanding mode (auto / AI only / rules only), and how the app learns names.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { configureUnderstanding, localApi, resetUnderstanding, store } from "../www/local-api.js";
import { parse, setCustomItems } from "../www/core/parser.js";

let replies = [], calls = 0;
const fakeFetch = async () => {
  calls += 1;
  const next = replies.shift();
  if (next instanceof Error) throw next;
  return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify(next) } }] }) };
};
const say = (text) => localApi("/api/command", { method: "POST", body: JSON.stringify({ text }) });
const mode = (engine) => localApi("/api/settings", { method: "PUT", body: JSON.stringify({ engine }) });
const item = (o) => ({ op: "set_item", item: null, qty: null, unit: null, rate: null, rate_qty: null, rate_unit: null, total_price: null, change: "add", ...o });

beforeEach(() => {
  store.eraseAll("demo"); setCustomItems([]); resetUnderstanding();
  replies = []; calls = 0;
  configureUnderstanding({ key: "test-key", fetchImpl: fakeFetch });
});

test("rules only: the model is never called", async () => {
  await mode("rules");
  const r = await say("tomato 2 kilo 40");
  assert.equal(calls, 0);
  assert.equal(r.engine, "rules");
  assert.equal(r.engine_why, "smart_off");
  assert.equal(r.bill.payable, "80");
});

test("AI only: no fallback to the rules when the model fails", async () => {
  await mode("ai");
  replies.push(new TypeError("offline"));
  const r = await say("tomato 2 kilo 40");
  assert.equal(r.ok, false);
  assert.equal(r.engine, "ai");
  assert.equal(r.engine_why, "network");
  assert.equal(store.loadDraft("demo").lines.length, 0); // nothing billed behind the user's back
  configureUnderstanding({ key: "" });
  assert.match((await say("tomato 2 kilo 40")).reply.en, /no Sarvam key/);
});

test("auto: the model first, the rules when it fails", async () => {
  await mode("auto");
  replies.push(new TypeError("offline"));
  const r = await say("tomato 2 kilo 40");
  assert.equal(r.engine, "rules");
  assert.equal(r.bill.payable, "80");
});

test("a word the model matched to an item becomes a name the rules know offline", async () => {
  await mode("auto");
  replies.push({ lang: "te", actions: [item({ item: "tomato", said: "thakkali", qty: "2", unit: "kg", rate: "40", rate_qty: "1", rate_unit: "kg" })] });
  const r = await say("thakkali 2 kilo 40");
  assert.equal(r.engine, "ai");
  assert.deepEqual(r.learnt, []); // only a guess until the bill is saved
  assert.equal(parse("thakkali 1 kilo").lines[0]?.item, undefined);
  await mode("rules");
  const saved = await say("cash");
  assert.equal(saved.intent, "confirm", saved.reply.en);
  assert.deepEqual(saved.learnt, ["thakkali"]);
  assert.equal(parse("thakkali 1 kilo").lines[0]?.item, "tomato"); // now offline too
  await mode("auto");
  // a "said" word not in the sentence is ignored
  replies.push({ lang: "en", actions: [item({ item: "onion", said: "made-up", qty: "1", unit: "kg", rate: "30", rate_qty: "1", rate_unit: "kg" })] });
  assert.deepEqual((await say("onion 1 kilo 30")).learnt, []);
});

test("teaching a name by voice: 'X ante Y'", async () => {
  await mode("rules");
  const r = await say("thakkali ante tomato");
  assert.equal(r.intent, "add_alias", r.reply.en);
  assert.equal((await say("thakkali 2 kilo 40")).bill.lines[0].item, "tomato");
  assert.equal((await say("kilo ante tomato")).ok, false); // billing words can't become names
  const two = await say("ఉల్లిపాయ అంటే టమాట"); // two known items, no new word: not a rename
  assert.notEqual(two.intent, "add_alias");
  assert.equal(parse("ఉల్లిపాయ 1 కిలో").lines[0].item, "onion");
});

test("a wrong guess is not learnt: the line was corrected before saving", async () => {
  await mode("auto");
  replies.push({ lang: "te", actions: [item({ item: "tomato", said: "vankai", qty: "1", unit: "kg", rate: "40", rate_qty: "1", rate_unit: "kg" })] });
  await say("vankai 1 kilo 40");
  await mode("rules");
  await say("tomato teeseyi");
  await say("brinjal 1 kilo 40");
  const saved = await say("cash");
  assert.equal(saved.intent, "confirm", saved.reply.en);
  assert.deepEqual(saved.learnt, []);
  assert.equal(parse("vankai 1 kilo").lines[0]?.item === "tomato", false);
});

test("a cancelled bill learns nothing; the voice log keeps what was heard", async () => {
  await mode("auto");
  replies.push({ lang: "te", actions: [item({ item: "tomato", said: "thakkali", qty: "1", unit: "kg", rate: "40", rate_qty: "1", rate_unit: "kg" })] });
  await say("thakkali 1 kilo 40");
  await localApi("/api/bill/cancel", { method: "POST", body: "{}" });
  await mode("rules");
  await say("onion 1 kilo 30");
  assert.deepEqual((await say("cash")).learnt, []);
  const log = await localApi("/api/voicelog");
  assert.equal(log.turns[0].heard, "cash");
  assert.ok(log.turns.some((t) => t.heard === "thakkali 1 kilo 40" && t.engine === "ai"));
});

test("a missing price is asked last, so the mic can open for the answer", async () => {
  await mode("rules");
  await say("tomato 1 kilo 40"); await say("cash");
  const r = await say("tomato 1 kilo, green chilli 2 kilo");
  assert.equal(r.awaiting_rate[0].item, "green_chilli");
  assert.match(r.speak.en, /Green chilli, 2 kg: what is the rate\?$/);
  assert.match(r.speak.te, /ధర ఎంత\?$/);
  const a = await say("80");
  assert.equal(a.bill.payable, "200");
  assert.equal((await localApi("/api/prices")).green_chilli.rate, "80");
});

test("AI path: an item without a price waits, the answer fills it and saves the price", async () => {
  await mode("auto");
  replies.push({ lang: "te", actions: [item({ item: "green_chilli", qty: "2", unit: "kg" })] });
  const r = await say("పచ్చిమిర్చి 2 కిలో");
  assert.equal(r.engine, "ai");
  assert.equal(r.awaiting_rate[0].item, "green_chilli");
  assert.equal(r.awaiting_rate[0].english, "Green chilli");
  assert.match(r.speak.te, /ధర ఎంత\?$/);
  replies.push({ lang: "te", actions: [item({ item: "green_chilli", rate: "80", rate_qty: "1", rate_unit: "kg", change: "set" })] });
  const a = await say("ఎనభై");
  assert.equal(a.bill.payable, "160", a.reply.en);
  assert.deepEqual(a.awaiting_rate, []);
  assert.equal((await localApi("/api/prices")).green_chilli.rate, "80");
});

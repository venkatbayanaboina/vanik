// The whole counter by voice: dialect names, next customer, clearing an account,
// a customer's history, new products offline, reports by voice.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { Assistant } from "../www/core/assistant.js";
import { Store } from "../www/core/store.js";
import { localApi, store as appStore, configureUnderstanding, resetUnderstanding } from "../www/local-api.js";
import { setCustomItems } from "../www/core/parser.js";

const fresh = () => { const store = new Store(); return { store, bot: new Assistant(store) }; };

test("dialect and misheard names: ఉల్లిగడ్డ, టమోటా, గోంగూర, దొండకాయ", () => {
  const { bot, store } = fresh();
  bot.handle("ఉల్లిగడ్డ 1 కిలో 40");
  bot.handle("టమోటా కేజీ 30 సెట్ చేయి");
  bot.handle("టమోటా 2 కేజీలు");
  bot.handle("గోంగూర 2 కట్టలు 10");
  bot.handle("దొండకాయ అర కిలో 60");
  assert.deepEqual(store.loadDraft("demo").lines.map((l) => [l.item, l.qty.toString(), l.amount.toString()]),
    [["onion", "1", "40"], ["tomato", "2", "60"], ["gongura", "2", "20"], ["ivy_gourd", "0.5", "30"]]);
});

test("next customer asks how the bill was paid, saves it, starts a new bill; 'kotha bill' no longer cancels", () => {
  const { bot, store } = fresh();
  bot.handle("tomato 2 kilo 40");
  const ask = bot.handle("నెక్స్ట్ కస్టమర్");
  assert.equal(ask.intent, "ask");
  assert.match(ask.te, /80 రూపాయలు. నగదా, యూపీఐనా, అప్పా/);
  assert.equal(bot.handle("upi").intent, "confirm");
  assert.equal(store.loadDraft("demo").lines.length, 0);
  bot.handle("onion 1 kilo 30");
  bot.handle("కొత్త బిల్లు");
  assert.equal(store.recentBills("demo").length, 1); // asked, did not throw the bill away
  assert.equal(store.loadDraft("demo").lines.length, 1);
});

test("clearing a customer's account after they pay everything", () => {
  const { bot, store } = fresh();
  bot.handle("tomato 2 kilo 40"); bot.handle("గౌతమ్ పేరు మీద అప్పు");
  bot.handle("onion 1 kilo 30"); bot.handle("Gautam peru meeda appu");
  const id = store.customers("demo")[0].id;
  assert.equal(store.balance("demo", id).toString(), "110");
  const r = bot.handle("గౌతమ్ ఖాతా మొత్తం తీసేయి");
  assert.equal(r.intent, "settle");
  assert.equal(store.balance("demo", id).toString(), "0");
  assert.match(bot.handle("Gautam baaki entha").en, /owes ₹0/);
});

test("a customer's history by name: bills, total spent, owing since", () => {
  const { bot } = fresh();
  bot.handle("tomato 2 kilo 40"); bot.handle("Ramesh peru meeda appu");
  bot.handle("rice 1 kilo 60"); bot.handle("Ramesh peru meeda upi");
  for (const q of ["Ramesh enni bills", "రమేష్", "Ramesh khata chupinchu"]) {
    const r = bot.handle(q);
    assert.equal(r.intent, "open_customer", q);
    assert.match(r.en, /Ramesh: 2 bills, ₹140 in all. Owes ₹80 since/, q);
  }
});

test("reports and stock by voice, typed or tapped", () => {
  const { bot } = fresh();
  assert.equal(bot.handle("ఈ నెల రిపోర్ట్ చూపించు").query.period, "month");
  assert.equal(bot.handle("what to buy").intent, "stock");
  assert.equal(bot.handle("profit this week").query.period, "week");
  assert.equal(bot.handle("ఏవి ఎక్కువ అమ్ముడుపోయాయి").query.kind, "top");
});

test("a product nobody listed is added and billed, even offline", async () => {
  appStore.eraseAll("demo"); setCustomItems([]); resetUnderstanding(); configureUnderstanding({ key: "" });
  const say = (text) => localApi("/api/command", { method: "POST", body: JSON.stringify({ text }) });
  const r = await say("సేమియా 2 ప్యాకెట్లు 20");
  assert.equal(r.bill.payable, "40");
  assert.equal((await say("సేమియా ఇంకో ప్యాకెట్")).bill.payable, "60");
  assert.ok((await localApi("/api/items")).some((i) => i.telugu === "సేమియా" && i.custom));
});

test("names said in any spelling, and numbers split by a comma or by kilo...kilo", () => {
  for (const [said, item, qty, amount] of [
    ["బ్రింజల్ కేజీ 50 రూపాయలు 5 కేజీలు", "brinjal", "5", "250"],
    ["టొమేటో 2 కిలో 30", "tomato", "2", "60"],
    ["brinjol 2 kilo 40", "brinjal", "2", "80"],
    ["వంకాయలు కిలో యాభై, ఐదు కిలోలు", "brinjal", "5", "250"],
    ["వంకాయలు కిలో యాభై ఐదు కిలోలు", "brinjal", "5", "250"],
  ]) {
    const { bot, store } = fresh();
    bot.handle(said);
    const l = store.loadDraft("demo").lines[0];
    assert.deepEqual(l && [l.item, l.qty.toString(), l.amount.toString()], [item, qty, amount], said);
  }
  const { bot } = fresh();
  assert.equal(bot.handle("thakkali 1 kilo 40").intent, "unknown"); // not mistaken for poha (అటుకులు)
});

test("Telugu names read in English letters", async () => {
  const { teToLatin } = await import("../www/core/names.js");
  assert.deepEqual(["సృజన", "రమేష్", "లక్ష్మి", "వెంకట్", "గౌతమ్"].map(teToLatin), ["Srujana", "Ramesh", "Lakshmi", "Venkat", "Gautam"]);
  const { bot } = fresh();
  bot.handle("tomato 1 kilo 40");
  assert.match(bot.handle("సృజన పేరు మీద అప్పు").en, /Srujana now owes ₹40/);
});

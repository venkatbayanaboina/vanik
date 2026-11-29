// Vegetables and names the vendor adds on the phone.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { Assistant } from "../www/core/assistant.js";
import { Store } from "../www/core/store.js";
import { ITEMS_BY_KEY, nameProblem, parse, setCustomItems } from "../www/core/parser.js";

afterEach(() => setCustomItems([]));

const bill = (store) => store.loadDraft("demo").lines.map((l) => [l.item, l.qty.toString(), l.unit, l.amount.toString()]);

test("a new vegetable is understood in Telugu and English, by weight", () => {
  setCustomItems([{ key: "my_jackfruit", telugu: "పనసకాయ", english: "jackfruit", custom: true,
    defaultUnit: "kg", aliases: ["panasa"] }]);
  const store = new Store();
  const bot = new Assistant(store);
  bot.handle("పనసకాయ రెండు కిలోలు కిలో 50");
  assert.deepEqual(bill(store), [["my_jackfruit", "2", "kg", "100"]]);
  bot.handle("panasa ara kilo"); // own extra name; naming it again changes the line, price remembered
  assert.deepEqual(bill(store), [["my_jackfruit", "0.5", "kg", "25"]]);
  assert.equal(ITEMS_BY_KEY.my_jackfruit.telugu, "పనసకాయ");
});

test("a counted vegetable bills per piece", () => {
  setCustomItems([{ key: "my_pumpkin", telugu: "గుమ్మడికాయ", english: "pumpkin", custom: true,
    defaultUnit: "piece", aliases: [] }]);
  const store = new Store();
  new Assistant(store).handle("pumpkin 2 at 30");
  assert.deepEqual(bill(store), [["my_pumpkin", "2", "piece", "60"]]);
});

test("an extra name for a built-in vegetable, with Telugu suffixes", () => {
  setCustomItems([{ key: "tomato", aliases: ["thakkali", "సీమటమాట"] }]);
  assert.equal(parse("thakkali 1 kilo 40").lines[0].item, "tomato");
  assert.equal(parse("సీమటమాటలు ఒక కిలో 40").lines[0].item, "tomato");
  assert.equal(parse("tomato 1 kilo 40").lines[0].item, "tomato"); // built-in name still works
});

test("names that would break billing are refused", () => {
  assert.equal(nameProblem("kilo"), "word");
  assert.equal(nameProblem("rendu"), "word");
  assert.equal(nameProblem("veg 2"), "number");
  assert.equal(nameProblem("cancel"), "word");
  assert.equal(nameProblem("టమాట"), "taken:tomato");
  assert.equal(nameProblem("టమాట", "tomato"), "");
  assert.equal(nameProblem("jackfruit"), "");
});

test("removing the vendor's list restores the built-ins", () => {
  setCustomItems([{ key: "tomato", aliases: ["thakkali"] }]);
  setCustomItems([]);
  assert.equal(parse("thakkali 1 kilo 40").lines.length, 0);
});

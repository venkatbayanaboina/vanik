// Changing the open bill by voice: add more, set, reduce, discount, undo, price, last item.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Assistant } from "../www/core/assistant.js";
import { Store } from "../www/core/store.js";
import { toCommands } from "../www/core/llm.js";

const fresh = (...said) => {
  const store = new Store();
  const bot = new Assistant(store);
  let r;
  for (const t of said) r = bot.handle(t);
  const d = store.loadDraft("demo");
  return { r, store, bot, lines: d.lines.map((l) => [l.item, l.qty.toString(), l.unit]), payable: d.payable.toString() };
};

test("naming an item again adds to it, in Telugu and English", () => {
  for (const again of ["tomato 1 kilo", "inka oka kilo tomato", "another 1 kg tomato", "ఇంకో కిలో టమాట", "టమాట మరో కిలో", "1 kg more tomato"]) {
    const { lines, payable } = fresh("tomato 2 kilo 40", again);
    assert.deepEqual(lines, [["tomato", "3", "kg"]], again);
    assert.equal(payable, "120", again);
  }
  assert.deepEqual(fresh("టమాట 2 కిలోలు 40", "టమాట ఇంకా అర కిలో కలుపు").lines, [["tomato", "2.5", "kg"]]);
  assert.deepEqual(fresh("milk 2 packets 30", "milk 1 packet").lines, [["milk", "3", "packet"]]);
});

test("correction words set the quantity; reduce words take away", () => {
  assert.deepEqual(fresh("tomato 2 kilo 40", "tomato 3 kilo cheyyi").lines, [["tomato", "3", "kg"]]);
  assert.deepEqual(fresh("tomato 2 kilo 40", "టమాట 1 కిలో మాత్రమే").lines, [["tomato", "1", "kg"]]);
  assert.deepEqual(fresh("tomato 2 kilo 40", "tomato 1 kilo less").lines, [["tomato", "1", "kg"]]);
  assert.deepEqual(fresh("tomato 2 kilo 40", "టమాట అర కిలో తగ్గించు").lines, [["tomato", "1.5", "kg"]]);
  assert.deepEqual(fresh("tomato 2 kilo 40, onion 1 kilo 30", "tomato 2 kilo taggincu").lines, [["onion", "1", "kg"]]);
});

test("discount by amount and percent, and removing it", () => {
  assert.equal(fresh("tomato 2 kilo 40, onion 1 kilo 35", "10 rupees discount").payable, "105");
  assert.equal(fresh("tomato 2 kilo 40, onion 1 kilo 35", "5 percent discount").payable, "109"); // 115 - 5.75
  assert.equal(fresh("tomato 2 kilo 40", "discount 10", "discount teeseyi").payable, "80");
  const saved = fresh("tomato 2 kilo 40", "discount 20", "upi");
  assert.equal(saved.store.recentBills("demo", 1)[0].bill.payable.toString(), "60");
});

test("undo steps back one change at a time", () => {
  const { bot, store } = fresh("tomato 2 kilo 40", "onion 1 kilo 30", "discount 10");
  bot.handle("undo");
  assert.equal(store.loadDraft("demo").payable.toString(), "110");
  bot.handle("వెనక్కి");
  assert.equal(store.loadDraft("demo").payable.toString(), "80");
  assert.equal(bot.handle("undo").en, "Undone. The bill is empty.");
  assert.equal(bot.handle("undo").ok, false);
});

test("price question and removing the last item", () => {
  assert.match(fresh("tomato 2 kilo 40", "tomato rate entha").r.en, /Tomato: ₹40\/kg/);
  assert.match(fresh("tomato 2 kilo 40", "టమాట ధర ఎంత").r.te, /కిలో 40 రూపాయలు/);
  assert.deepEqual(fresh("tomato 2 kilo 40, onion 1 kilo 30", "last item teeseyi").lines, [["tomato", "2", "kg"]]);
});

test("the model's change/discount/undo actions map onto the same operations", () => {
  const out = toCommands({ lang: "te", actions: [
    { op: "set_item", item: "tomato", qty: "1", unit: "kg", change: "reduce" },
    { op: "discount", kind: "percent", value: "5" },
    { op: "undo" }] }, "tomato oka kilo taggincu, 5 percent discount, undo");
  assert.deepEqual(out.commands.map((c) => c.intent), ["order", "discount", "undo"]);
  assert.equal(out.commands[0].lines[0].change, "reduce");
  assert.equal(toCommands({ actions: [{ op: "discount", kind: "amount", value: "50" }] }, "discount 5"), null); // 50 never said
});

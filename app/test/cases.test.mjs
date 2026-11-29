// Runs the SAME cases as the Python suite (exported from tests/data/*.yaml) through
// the on-device JavaScript port, with the same checks as mandimate/evaluation.py.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Assistant } from "../www/core/assistant.js";
import { Store } from "../www/core/store.js";

const FIXED_NOW = new Date("2026-11-29T10:30:00+05:30");
const load = (f) => JSON.parse(readFileSync(new URL(f, import.meta.url), "utf8"));

export function runCase(c) {
  const store = new Store(undefined, () => FIXED_NOW);
  const bot = new Assistant(store);
  for (const t of c.setup || []) bot.handle(String(t));
  const r = bot.handle(String(c.say));
  const exp = c.expect;
  const draft = store.loadDraft("demo");
  const problems = [];
  const check = (cond, msg) => { if (!cond) problems.push(msg); };
  if ("intent" in exp) check(r.intent === exp.intent, `intent ${r.intent} != ${exp.intent} (${r.en})`);
  if ("reply_contains" in exp) check(`${r.en} ${r.te}`.includes(exp.reply_contains), `reply lacks ${exp.reply_contains}: ${r.en} / ${r.te}`);
  if ("ok" in exp) check(r.ok === exp.ok, `ok ${r.ok} != ${exp.ok} (${r.en})`);
  if ("lang" in exp) check(r.lang === exp.lang, `lang ${r.lang} != ${exp.lang}`);
  if ("lines" in exp) {
    const got = draft.lines.map((l) => [l.item, l.qty.toString(), l.unit, l.amount.toString()]);
    const want = exp.lines.map((row) => row.map(String));
    check(JSON.stringify(got) === JSON.stringify(want), `lines ${JSON.stringify(got)} != ${JSON.stringify(want)} (${r.en})`);
  }
  if ("total" in exp) check(draft.total.toString() === String(exp.total), `total ${draft.total} != ${exp.total}`);
  if ("payable" in exp) check(draft.payable.toString() === String(exp.payable), `payable ${draft.payable} != ${exp.payable}`);
  for (const [item, src] of Object.entries(exp.rate_source || {})) {
    check(draft.find(item)?.rateSource === src, `${item} rate source != ${src}`);
  }
  if ("awaiting" in exp) {
    const got = r.awaiting_rate.map((a) => a.item);
    check(JSON.stringify(got) === JSON.stringify(exp.awaiting), `awaiting ${got} != ${exp.awaiting}`);
  }
  if (exp.warnings) check(draft.warnings().length > 0, "expected a sanity warning");
  if ("payment" in exp) {
    const saved = r.saved_bill_id ? store.getBill("demo", r.saved_bill_id) : null;
    check(saved?.paymentMode === exp.payment, `payment ${saved?.paymentMode} != ${exp.payment}`);
  }
  if ("query" in exp) {
    const q = r.query || {};
    const w = exp.query;
    if ("bills" in w) check(q.bills === w.bills, `bills ${q.bills} != ${w.bills}`);
    if ("total" in w) check(q.total === w.total, `total ${q.total} != ${w.total}`);
    if ("item" in w) {
      const [item, label, amount] = w.item;
      const row = (q.items || {})[item];
      check(row && row.qty_label === label && row.amount === amount, `item row ${JSON.stringify(row)} != ${w.item}`);
    }
  }
  return problems;
}

const cases = load("./cases.json");
test("same case set as Python (>= 50 cases)", () => assert.ok(cases.length >= 50));
for (const c of cases) {
  test(`${c.category}/${c.id}`, () => {
    const problems = runCase(c);
    assert.deepEqual(problems, [], problems.join("; "));
  });
}

// held-out phrasings: reported, not enforced (same rule as Python)
test("held-out phrasings (report only)", () => {
  const holdout = load("./holdout.json");
  const failed = holdout.filter((c) => runCase(c).length).map((c) => c.id);
  console.log(`held-out: ${holdout.length - failed.length}/${holdout.length} passed; misses: ${failed.join(", ") || "none"}`);
});

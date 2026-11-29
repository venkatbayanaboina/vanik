import { test } from "node:test";
import assert from "node:assert/strict";
import { F } from "../www/core/frac.js";

test("no float drift", () => {
  let t = F(0);
  for (let i = 0; i < 30; i++) t = t.add(F("0.1").mul(30));
  assert.equal(t.toString(), "90");
});
test("half up to paise and rupees", () => {
  assert.equal(F("41.25").round(0).toString(), "41");
  assert.equal(F("37.5").round(0).toString(), "38");
  assert.equal(F("102.5").round(0).toString(), "103");
  assert.equal(F(50).div(12).round(2).toString(), "4.17");
});
test("parsing and formatting", () => {
  assert.equal(F("1.250").toString(), "1.25");
  assert.equal(F("0.25").mul(4).toString(), "1");
  assert.equal(F(1).div(3).toString(), "0.333333");
});

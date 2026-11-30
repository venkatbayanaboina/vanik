// Every screen file must at least parse: the logic tests import core/, but the
// screens (app.js) only load in the phone's WebView, so a typo there would ship.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const www = fileURLToPath(new URL("../www/", import.meta.url));
const files = readdirSync(www).filter((f) => f.endsWith(".js")).map((f) => `${www}${f}`)
  .concat(readdirSync(`${www}core`).filter((f) => f.endsWith(".js")).map((f) => `${www}core/${f}`));

for (const file of files) {
  test(`parses: ${file.slice(www.length)}`, () => {
    assert.doesNotThrow(() => execFileSync(process.execPath, ["--check", file], { stdio: "pipe" }));
  });
}

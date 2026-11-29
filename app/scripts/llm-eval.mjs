// Runs free-phrasing cases against the REAL Sarvam model (costs a few credits):
//   SARVAM_API_KEY=... node scripts/llm-eval.mjs
// Each case starts from an empty notebook; `say` utterances run in order and the
// final bill / saved bill is compared. Prints a pass rate and every miss.
import { configureUnderstanding, localApi, resetUnderstanding, store } from "../www/local-api.js";
import { setCustomItems } from "../www/core/parser.js";

const key = process.env.SARVAM_API_KEY;
if (!key) { console.error("Set SARVAM_API_KEY"); process.exit(2); }
configureUnderstanding({ key });

const CASES = [
  { say: ["రెండు కిలోల టమాటాలు ఇవ్వండి, కిలో నలభై"], payable: "80" },
  { say: ["ఒక కేజీ ఉల్లిపాయలు ముప్పై ఐదు, అర కేజీ బంగాళదుంప ముప్పై"], payable: "50" },
  { say: ["tomato 2 kg 40 rupees, no no make it 3 kg"], payable: "120" },
  { say: ["bhaiya 5 kilo rice 60 wala aur ek litre oil 150"], payable: "450" },
  { say: ["బియ్యం ఐదు కిలోలు అరవై రూపాయలు, నూనె ఒక లీటరు నూట యాభై"], payable: "450" },
  { say: ["పాలు రెండు ప్యాకెట్లు ముప్పై చొప్పున, బ్రెడ్ ఒకటి నలభై"], payable: "100" },
  { say: ["egg one dozen 72 rupees"], payable: "72" },
  { say: ["కందిపప్పు అర కిలో 140 kilo, chakkera oka kilo 45"], payable: "115" },
  { say: ["tomato 2 kilo 40, onion 1 kilo 35", "remove onion"], payable: "80" },
  { say: ["tomato 2 kilo 40", "inka oka kilo tomato"], payable: "120" },
  { say: ["100 rupees worth of tomatoes"], payable: "100" },
  { say: ["Good day biscuits 3 packets 10 each"], payable: "30" },
  { say: ["tomato 2 kilo 40", "Ramesh peru meeda, UPI 50 migatadi appu"], saved: { customer: "Ramesh", credit: "30" } },
  { say: ["rice 2 kilo 60", "మొత్తం అప్పు సురేష్ పేరు మీద రాయండి"], saved: { customer: "సురేష్", credit: "120" } },
  { say: ["onion 2 kilo 30", "అప్పు", "లక్ష్మి"], saved: { customer: "లక్ష్మి", credit: "60" } },
];

let pass = 0;
for (const [i, c] of CASES.entries()) {
  store.eraseAll("demo"); setCustomItems([]); resetUnderstanding();
  let r;
  for (const text of c.say) r = await localApi("/api/command", { method: "POST", body: JSON.stringify({ text }) });
  let ok;
  if (c.payable) ok = r.bill?.payable === c.payable;
  else {
    const b = store.recentBills("demo", 1)[0];
    const credit = b?.payments.find((p) => p.mode === "credit")?.amount;
    ok = b && store.getCustomer("demo", b.customerId)?.name.toLowerCase() === c.saved.customer.toLowerCase() && credit === c.saved.credit;
  }
  if (ok) pass++;
  else console.log(`MISS ${i + 1}: ${c.say.join(" | ")}\n   -> ${r.source}: ${r.reply.en}`);
}
console.log(`${pass}/${CASES.length} passed`);

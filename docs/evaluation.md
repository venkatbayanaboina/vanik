# Evaluation

## What is measured today (transcripts)

`uv run python -m mandimate.evaluation` runs every case in
`tests/data/commands.yaml` against a fresh notebook and writes `eval/report.md`.
Each case is a sentence a vendor might say, with the bill worked out by hand.

**Result on 29 Nov 2026: 84/84 cases pass; 71 bills had every line amount and
total verified to the paisa.**

| Category | Cases | What's covered |
|---|---|---|
| simple_weight | 5 | "tomato 1 kg 40", "2 kilos onions at 35 rupees" |
| grams | 6 | 500 g, 250 g, "two fifty grams", "1 kg 200 gram" |
| decimal | 11 | 1.5, 1.25, ½, ¼, ¾, "1 1/2", rounding to the rupee, "80 rupees total" |
| multi_item | 3 | Three-item orders, including the plan's examples |
| telugu_roman | 11 | rendu, nalabhai, muppai aidu, ara, pavu, mukkal, okatinnara, mottham |
| telugu_script | 8 | టమాట రెండు కిలోలు కిలోకి 40 …, digits as recognition returns them |
| code_mixed | 5 | "టమాట 2 kg, kilo 40"; English words as Telugu-mode recognition writes them ("ఆనియన్ 2 కేజీస్") |
| counted | 6 | Bunches, pieces, dozens |
| correction | 9 | Change quantity or rate, remove, add more, kg to grams |
| price_memory | 7 | Remembered rates, asking for a missing rate |
| query | 4 | Today's total, per-vegetable quantity, list bills |
| confirm | 4 | Cash/UPI/credit, cancel, nothing to confirm |
| failure | 5 | No vegetable, nonsense, item only, implausible quantity warning |

**Why the score is 100% and why that isn't the headline.** The same person wrote the
parser and these cases, so they share assumptions. Two checks guard against that:

1. **Held-out phrasings** (`tests/data/holdout.yaml`), written after the parser and
   never used to tune it. **First run: 21/25 (84%).** Two of the four failures were
   *silent wrong bills*, the worst kind:
   - "1 kg 200 gram tomato 40" was billed as 200 g (₹8 instead of ₹48)
   - "tomato 2kg 80 rupees total" was billed at ₹80/kg (₹160 instead of ₹80)

   Both were fixed and moved into the main set. A third failure exposed a dialogue bug
   ("tomato 2" → "what rate?" → "tomato 40" lost the 2 kg), which is also fixed. The one
   remaining miss, "half kg tomato and half kg onion both 40", fails *safely*: it bills
   the onion and asks for the tomato rate.
2. **The interviews.** Real vendor phrasings go into the held-out file first
   ([vendor-interviews.md](vendor-interviews.md)).

## Proposed targets (not yet measured end to end)

| Metric | Target | Status |
|---|---|---|
| Calculation accuracy on understood input | 100% | Met on transcripts (by design: Decimal engine) |
| Bill total correctness on the deterministic set | 100% | Met: 71/71 |
| End-to-end task success on clear speech | ≥ 90% | **Not measured**: needs recordings |
| Correction success | ≥ 95% | 9/9 on transcripts; speech not measured |
| Time saved vs manual billing | Measurable improvement | **Not measured**: time it at the stall |

## Speech: how to measure it

`python -m mandimate.voice_eval loopback` (with `SARVAM_API_KEY`) speaks the Telugu
cases with Sarvam's voice and runs them back through recognition, clean and with two
levels of mixed-in noise, then checks the bills. It has **not been run yet** (no key
while building). It's synthetic, so an upper bound; real recordings come next:

## Next: speech in real conditions

Transcripts skip the hardest part: whether speech recognition hears Telugu numbers
correctly at a noisy stall. To measure it:

1. **Record** 50+ utterances from 3 to 5 speakers (vendors, with consent), at the stall
   and somewhere quiet. Include the commands above, plus the vendors' own phrasings.
2. **Label** each recording with the exact words and the expected bill, in the same
   YAML format as `tests/data/holdout.yaml` (add `audio: path/to/file.webm`).
3. **Transcribe** each file with every engine you're comparing: Chrome's `te-IN`
   recognition (play the file into the mic) and the server endpoint
   (`POST /api/transcribe`, configured with `MANDIMATE_STT_*`).
4. **Score per engine**: word error rate on numbers and vegetable names, and
   end-to-end bill correctness (did the final bill match the label?).
5. **Report failures by cause**: speech (wrong words heard), understanding (right words,
   wrong lines), or rules (a phrasing to add to `vocab.py`).

Also measure **time to bill**: the same 10 orders done by a vendor the usual way and
with MandiMate, end to end, including corrections.

## Known limitations

- A shared price across items ("both 40") is not understood; the app asks instead.
- "N kilo PRICE" assumes PRICE is per kilo. Say "total"/"mottham" for a line price.
- A bare number after a weighed vegetable is read as a quantity when ≤ 10 and as a price
  otherwise ("tomato 2" = 2 kg, "tomato 40" = ₹40/kg). Unusual orders (12 kg) need a unit.
- Telugu vocabulary is a first pass and needs native review.

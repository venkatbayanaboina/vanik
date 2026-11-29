# Demo script (about 3 minutes)

The story: a vendor serving a customer at a busy stall. Understanding, exact
calculation, a correction, saving, and getting the day's sales back.

> **Note on the numbers.** An earlier version of this plan said the first bill was
> ₹145 and the corrected one ₹125. With 2 kg tomatoes @ ₹40, 1 kg onions @ ₹35 and
> ½ kg potatoes @ ₹30, the bill is **₹130** (80 + 35 + 15). Changing tomatoes to
> 1½ kg gives **₹110** (60 + 35 + 15). Both are now automated tests
> (`tests/test_billing.py::test_plan_demo_numbers`, `multi-demo-en` and
> `correct-qty-en` in `tests/data/commands.yaml`). It's a good line for the pitch:
> even the plan got the mental arithmetic wrong.

## Before you start

**Using the Android app (recommended):** install the APK (see `app/README.md`), set the
Sarvam key in Settings and tap **Test voice**. Then turn on **airplane mode** once
during the demo: billing keeps working, and judges remember that. The steps below are
the same in the app and the web version.

1. Start the server with `SARVAM_API_KEY` set and check the app shows
   "వినికిడి: sarvam · వాయిస్: sarvam" under the mic. Run
   `uv run python -m mandimate.voice_eval loopback` the day before.
2. A phone opened through an HTTPS tunnel so the microphone is allowed (Chrome on
   Android is the best fallback if Sarvam is unreachable). Practise in the actual room:
   noise matters. Hold the phone 15 to 20 cm from your mouth.
3. Start with an empty database (`MANDIMATE_DB=demo.db`, delete the file first).
4. Telugu selected in the app. Phone volume up so the spoken reply is heard.
5. Backup: if speech fails, tap the example chips. They send the same text.

## Script

| # | Vendor says (Telugu) | English meaning | App shows |
|---|---|---|---|
| 1 | "టమాట రెండు కిలోలు కిలో 40, ఉల్లిపాయ ఒక కిలో 35, బంగాళదుంప అర కిలో 30" | 2 kg tomatoes @ ₹40/kg, 1 kg onions @ ₹35, ½ kg potatoes @ ₹30 | 3 lines: ₹80, ₹35, ₹15. **₹130**. Total spoken back in Telugu |
| 2 | "టమాట ఒకటిన్నర కిలో చెయ్యి" | Make tomatoes 1½ kg | Tomato line ₹60. **₹110**. Says what changed |
| 3 | Tap **యూపీఐ ✓** (or say "phonepe") | Paid by UPI | "బిల్లు 1 సేవ్ అయ్యింది: 110 రూపాయలు, యూపీఐ" |
| 4 | "టమాట రెండు కిలోలు" (no price) | 2 kg tomatoes | Uses the remembered ₹40/kg and **says so** (₹80) |
| 5 | Tap **నగదు ✓** | Cash | Bill 2 saved |
| 6 | "ఈరోజు ఎంత అమ్మాను" | How much did I sell today? | Notebook: 2 bills, **₹190** (UPI ₹110, cash ₹80); tomatoes 3.5 kg |

Optional, if time allows:
- "అల్లం పావు కిలో" (quarter kilo ginger, no price) → app asks "అల్లం ధర ఎంత?" →
  "కిలో రెండు వందలు" (₹200 a kilo) → ₹50.
- Switch to English and say the original English sentence to show code-switching.

## What to say while it runs

- "The AI only listens. The maths is ordinary code with exact decimals, so ₹110 is
  always ₹110."
- "If the AI hears a number the vendor didn't say, we throw its answer away."
- "It tells the vendor which price it used and asks when it doesn't know one."
- "Speech is Sarvam's Indian-language model, biased toward vegetable names. If the
  internet drops, it switches to the phone's own recognition, and typing always works."
- "It reads out only the total: at a busy stall the vendor looks at the screen."
- Show `eval/report.md`: 84 commands, every bill checked to the paisa. Then the honest
  part: held-out phrasings it still misses, and that speech recognition in a noisy
  market is the next thing to measure.

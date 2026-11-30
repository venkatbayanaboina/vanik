# MandiMate app review (30 Nov 2026) and v1.6.0 status

Four independent reviews of the mobile app (functional mismatches, a 237-sentence voice stress test,
an Android engineering review, a hackathon-judge product review) plus a server/subscription design.
This file lists what they found and what v1.6.0 did about it. The server plan is in
[server-plan.md](server-plan.md).

Judge's overall score before the fixes: **about 7/10** (innovation 8, impact 8, technical depth 8,
UX/polish 5.5, demo-ability 5, completeness 7.5): "top-3 if the demo path is hardened".

## Voice understanding (offline rules)

The reviewer's shop-day suite: **190/237 (80%) → 229/237 (97%)**. Fixed by general rules, not per sentence:

| Root cause | Fix |
|---|---|
| Questions triggered actions that change data ("cash entha" saved the bill, "how to give discount" removed it) | A question only reads: help is checked first; "how much cash/UPI today", expenses, customers, "how much X is left" are new read-only queries; a question can never save |
| Help phrases ("ela", "how do I", "rayali") not recognised | Help words added; checked before discount/payment |
| Stock-in said in English ("50 kilo rice came…") billed as a sale | came / arrived / delivered are purchase words |
| Follow-ups without an item ("kaadu 2 kilo", "inka ara kilo", "ara kilo taggincu", "rate 35") failed | The last item said is remembered; item-less follow-ups apply to it (set / add / reduce / price) |
| "tomato 2 kaadu 3", "potato 3 kilo kaadu 2 kilo" kept the wrong number | What comes after "kaadu/no/not" replaces the numbers of the last item |
| "tomato vaddu onion matrame" removed both | A remove word applies only to its own clause |
| Payments: "50 upi 60 cash" swapped, "Suresh ki 200 cash migatadi appu" lost the cash, "half cash half upi" saved ₹0.5 | Number-before/after-mode decided once per sentence; "rest" belongs to the mode after it; amounts below 1 are a share of the bill |
| A named bill with no mode ("Ramesh peru meeda", "save on Ramesh", "credit on Ramesh", "Kumar's account") saved as cash or asked again | A named bill is credit; "on/for <name>"; possessive 's removed |
| "tomato 100 rupees ki", "50 rupees kothimeera" overwrote the saved price | With a saved price and no rate word, an amount in rupees is that much worth |
| A price said for a line on the bill changed the shop's price for everyone | Only with a rate word ("rate", "dhara") |
| "one point five", "ఒక 200 రూపాయల బిల్లు", "kilo 2 40" ("to" → 2), "30 a kilo", "10 each, 1 litre milk" | Number clean-up before parsing |
| "aalu", "కీర దోస", "today's total", "రూపాయల", "inkokati" | Names / words added |
| One unit mismatch ("milk 2 packets" after a litre price) locked every later command with a developer error | The line is asked for a packet price instead; a line that can't be priced is never kept |
| A waiting "Rate?" item blocked every later save | Saving with other lines saves without it and says so |
| Every on-screen item name not always understood ("Lady's finger") | Display names are always names (v1.5) |

Still open (ambiguous or rare): "lemon 3 for 10" (price vs sale), "eggs okkati 6 rupees", "paid 60 for tea",
"Kumar inka 50 ivvali, 30 icchadu", Hindi "do" = 2, "tomato to kilo".

## AI path (Sarvam LLM)

- A customer name from the AI must have been said (compared by sound across scripts); otherwise the rules decide.
- If the AI is unsure about any part, nothing in the sentence runs (no half-done sentences).
- "100 rupees worth" from the AI is worked out from the saved price, as on the rules path.
- "save, then next customer" in one sentence shows the saved bill and settles learnt names.
- Prompt: a bill written on a name with no mode is credit.

## Android / production

| Finding | v1.6.0 |
|---|---|
| Sarvam STT/TTS had no timeout: the mic hung on "thinking" on a bad network | 12 s / 7 s timeouts; a tap while thinking cancels; TTS falls back to the phone voice |
| A late TTS reply played into the mic | Played only if still wanted |
| Recording/speaking continued in the background | Leaving the app cancels capture, speech and calls |
| Hold-to-talk ignored the 28 s limit | Fixed |
| Backup / CSV / bill image used browser downloads, which a WebView ignores; fallback put the whole backup in a wa.me URL | Written as a file and shared with Android's share sheet (@capacitor/filesystem + @capacitor/share) |
| Every call re-parsed the whole notebook (11 reads per command) | Parsed data cached in memory |
| Storage full broke every command with a raw error | Clear "storage is full, save a backup" message; log capped at 150 |
| A damaged notebook silently became empty and was saved over | A copy is kept and writes stop until a backup is restored |
| Restore accepted anything with a bills array, with no way back | Stricter check; the data before the restore is kept once |
| PIN: no attempt limit | Wait 30 s after 5 wrong tries, doubling |
| Large system font (up to 200%) broke the layout | WebView text zoom capped at 130% |
| Landscape left little room | Portrait only |
| RECORD_AUDIO came only from a plugin's manifest | Declared in the app |
| "Erase all data" kept the voice log, PIN and key | Removes every MandiMate key |

**Still open, needs your action or a device:**
- **Release signing (critical):** users on the debug APK must uninstall (losing data) to move to a Play/release build,
  and debug builds allow reading the data over USB. Create the release keystore and ship `assembleRelease` builds now.
- **Storage limit:** localStorage holds roughly 8,800 bills (about 3.5 months at 80 bills a day). Move to SQLite or
  files before real shops use it for months.
- Device-only checks: Bluetooth headsets, the share sheet on Android 8–15, Android auto-backup rules.

## Screens and functional mismatches

Fixed: "₹NaN" on Bills/Stock, "null" text in Settings, the Split pill clipped, the ₹ logo squashed, Telugu letter
tiles in English mode, Telugu headings letter-spaced, the "Rate?" card hidden under the pay bar, the trash button
leaving Rate? cards, Cash button errors in Telugu in the English app, price-setting replies not shown, shop address
missing from the bill image/text, Settings not switching language, Stock not refreshing after an edit, "Opening ."
for the bill page, overpaid customers shown as owing "₹-35", "1 customer owe", the doubled example sentence,
lump sums ranked as a best seller, README out of date.

New: **cancel a saved bill** (credit and stock go back), **Send bill #N** right after saving, a **today strip** on
the empty bill screen (sold today, bills, to collect), and **Load a sample shop (demo)** in Settings → Data.

Not done yet: "yesterday" period on Reports, a phone number field at credit time, deleted custom items leaving raw
keys in old bills, the Speech setting for the phone recogniser, rounding paise in best sellers, shorter toasts.

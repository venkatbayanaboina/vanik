# MandiMate for Android

Voice billing for small shops: vegetable stalls, kirana and general stores. Say the
order in Telugu, English or both mixed, and the bill is made. Save it in a customer's
name, split it (UPI part, the rest on credit), and track who owes what.

**Billing math always runs on the phone**, exact to the paisa, and works with no signal.
With a Sarvam AI key and internet, Sarvam listens, understands any way of speaking, and
speaks the reply. Without a key, the phone's own speech and the built-in rules are used.

## Install

1. Download the APK on an Android phone (Android 7 or newer) and open it.
2. Allow "install unknown apps" for your browser or Files app when asked.
3. On first start: shop name, shop type (vegetables / kirana / both), and optionally the
   Sarvam key (from dashboard.sarvam.ai). Allow the microphone on first use.

This is a **debug build** (signed with a development key): fine for a demo, not for the
Play Store.

## What you can say

| Say (any language mix, any order) | What happens |
|---|---|
| "బియ్యం 5 కిలోలు 60, oil one litre 150" | adds both lines |
| "tomato 1 kilo" again / "ఇంకో కిలో టమాట" / "inka ara kilo" | **adds** to the line already on the bill |
| "rice 3 kilo cheyyi" / "make it 3" / "టమాట 1 కిలో మాత్రమే" | sets the quantity |
| "tomato 1 kilo less" / "అర కిలో తగ్గించు" | reduces it (removes it at zero) |
| "టమాట ధర 45" / "tomato rate 45" | changes the rate |
| "10 rupees discount" / "5 percent discount" / "discount teeseyi" | discount on the bill |
| "undo" / "వెనక్కి" | steps back one change |
| "tomato rate entha?" / "last item teeseyi" | tells the price / removes the last line |
| "ఉల్లిపాయ వద్దు" / "remove everything" | removes a line / clears the bill |
| "total ఎంత?" / "bill malli cheppu" | reads the bill back |
| "Good Day biscuits 3 packets 10 each" | unknown products are added to your items |
| "రమేష్ పేరు మీద, UPI 200, మిగతాది అప్పు" | saves: UPI ₹200, rest on Ramesh's credit |
| "అప్పు" | asks "whose name?", then listens for the name |
| "Ramesh 100 kattadu" / "రమేష్ బాకీ ఎంత" | records a payment / tells the balance |

Under what you said, a chip shows who understood it: **✦ Sarvam AI** (any phrasing) or
**Offline rules** (fixed patterns), with the reason AI was not used (no key, no internet,
key rejected…). Tap the mic to talk; it stops when you stop. In a crowd, **press and hold** the mic: it
listens only while your finger is down.

## Screens

Bottom bar: **Calculator** (the open bill; when empty, today's sales, bills and credit to collect) · **Bills** (every saved bill: search, period and payment filters; open one to share or cancel it) · mic ·
**Credit** (customers and suppliers) · **Items** (items, prices, stock analysis). Reports & analytics, shop, payments,
GST, Sarvam AI, login & PIN, data & backup, privacy and help are in **Settings**. On first start the app creates an
on-phone account (name, phone, shop, 4-digit PIN); later starts ask for the PIN.

Ask how to do anything by voice ("స్టాక్ ఎలా ఆడ్ చేయాలి", "help"): the app opens the screen, highlights the spot and
reads the steps.

## Running the shop

| Where | What |
|---|---|
| **Reports** tab | Today / 7 days / this month: sales, **profit**, **net profit after expenses**, bills, average bill, each compared with the period before; sales by day (or by hour today), best day and busiest hour; cash/UPI/credit split; **best sellers** and **most profitable** items with margin; top customers; low stock and items not selling; expenses; every bill. Tap a column for its numbers, or "Show as table". |
| Reports → **+ Expense** | rent, electricity, transport, salary, tea/food… (or say "current bill 500 kattanu") |
| Reports → **Day close** | opening cash + cash sales + credit collected − cash expenses − stock bought − paid to suppliers = what should be in the drawer; enter the counted cash to see short/extra |
| Reports → **Export CSV** | every bill line (with cost) and expense for the period, for Excel or an accountant |
| **Items** → an item | selling price, **stock**, **cost price**, low-stock alert, "+ Stock came in" (with supplier, on credit), GST rate, barcode |
| **Credit** tab | Customers (what they owe you, due dates, reminders, statements) and **Suppliers** (what you owe them, payments) |
| **UPI** button | with your UPI ID in Settings: a QR with the exact bill amount; tap "Received · Save" once your UPI app shows the money. The app cannot see the payment itself. |
| After saving → **Send bill #N**, or Bills → a bill → **Share bill image** | a clean bill picture (with GST lines if on, and a UPI QR for any amount due) for WhatsApp |
| Settings | UPI ID, GST (prices include GST; rate per item), app lock PIN, hands-free mode |

| Reports → **Explain profit & loss** | a P&L statement (sales, discounts, cost of goods, profit on goods, each expense, net) and the reasons in plain Telugu/English: why a loss, what pushed profit up or down against the period before, items sold below cost, sales missing a cost price. Voice: "ఈ వారం లాభం ఎలా వచ్చింది", "నష్టం ఎందుకు" |
| Items → **Stock analysis** | stock value at cost; running out (with days left); what to buy for the next 7 days (shareable list for the supplier); selling fastest; where the money is; not sold in 30 days; all stock; recent stock in. Voice: "స్టాక్ చూపించు", "స్టాక్ విలువ ఎంత", "ఏమి అయిపోతున్నాయి", "ఏమి కొనాలి", "బియ్యం ఇంకా ఎన్ని రోజులు", "ఏవి అమ్ముడుపోవట్లేదు" |
| Credit → a customer | day by day: each bill (tap to open it) and payment, the balance after it and at the end of each day; bills still due (payments clear the oldest bill first). Voice: "రమేష్ ఖాతా చూపించు", "Ramesh baaki entha" |

The whole counter by voice: "టమోటా కేజీ 30 సెట్ చేయి" (price), "టమోటా 2 కేజీలు" (add), "ఇంకో కేజీ" (more),
"బిల్లు ఎంత అయింది" (total), "నెక్స్ట్ కస్టమర్" (asks cash/UPI/credit, saves, starts the next bill),
"గౌతమ్ ఖాతా మొత్తం తీసేయి" (he paid everything), "గౌతమ్" or "Gautam enni bills" (his account: bills, total spent,
owing since when, every bill by month). A product nobody listed ("సేమియా 2 ప్యాకెట్లు 20") is added and billed,
even offline. Reports has tap-to-ask chips with the same questions.

Pages by voice: "రిపోర్ట్ చూపించు", "సరుకులు page", "settings open", "అప్పులు చూపించు".
Names match across scripts: "రమేష్" and "Ramesh" are the same customer.

By voice too: "50 kilo biyyam vachindi kilo 45 Ravi nunchi appu" (stock in, on credit),
"Ravi ki 1000 ichanu" (paid the supplier), "ee varam labham entha" (profit this week),
"ekkuva ammudupoyindi edi" (best sellers), "biyyam stock entha", "ee nela entha ammanu".

**Profit** uses each item's average cost (from stock bought, or the cost price you set).
Items without a cost price are left out of profit, and the screen says what share of sales
was costed.

## Play Store build

1. Make your own signing key once and keep it safe (losing it means you can't update the app):

```bash
keytool -genkeypair -v -keystore mandimate-release.jks -alias mandimate -keyalg RSA -keysize 2048 -validity 10000
```

2. Create `android/keystore.properties` (it is git-ignored):

```
storeFile=/full/path/to/mandimate-release.jks
storePassword=your-store-password
keyAlias=mandimate
keyPassword=your-key-password
```

3. Build the bundle for the Play Console:

```bash
npx cap sync android && cd android && ./gradlew bundleRelease
```

The Play Store also needs a public privacy-policy page; the in-app statement (Settings →
Privacy) is a starting point.

## Understanding mode and names

Settings → Sarvam AI → **Understanding**: **Auto** (Sarvam AI first, the offline rules if it can't), **AI only** (no
fallback: for testing Sarvam; a failure is shown, nothing is billed), **Rules only** (offline, no Sarvam calls).

One vegetable has many names (టమాట / టమోటా / tomato / tamatar / thakkali; ఉల్లిపాయ / ఉల్లిగడ్డ / ఎర్రగడ్డ). They are
recognised in layers:
1. **Built-in names**: every item has Telugu, English, romanised, Hindi and dialect names (`mandimate/vocab.py`).
2. **Sound matching**: an unknown word is matched by its consonant sound ("బ్రింజల్", "brinjol" → brinjal),
   only when exactly one item sounds like it.
3. **Your names**: Items → item → Other names, or by voice: "thakkali ante tomato" / "తక్కాళి అంటే టమాట".
4. **Learnt from Sarvam AI**: when the AI matches a word you used to an item (and the word is really in what you
   said), that is only a guess. It becomes the item's name, so the offline rules know it next time, **only when the
   bill is saved with that item still on it**. A removed or corrected line, an undo or a cancelled bill drops the guess.
   Wrong names can be removed in Settings → Sarvam AI → Voice log, or Items → item → Other names. Learning can be
   switched off there too.
5. **Speech recognition hints**: Sarvam's speech-to-text gets your names and the item names as key terms.

## Bills already added up (lump sum)

"Rajesh took groceries worth 500" / "రాజేష్ 500 రూపాయల సరుకులు తీసుకున్నాడు" / "Rajesh 500 credit" (with no bill open)
saves a bill with one "Goods (lump sum)" line. A named customer means credit unless cash/UPI is said. It shows in
Bills, the customer's account and sales, but has no item breakdown, so it adds nothing to stock or per-item profit.

## Missing prices, follow-up questions and the voice log

- An item said without a saved price ("2 kilo green chilli") waits on the bill, marked **Rate per kg?** (or per packet…), with a box to type
  it. The app says the total and then the question ("Green chilli, 2 kg: what is the rate?"). After a spoken command,
  the mic opens again for the answer. "80" fills the line and saves the price for next time.
- After any question or "didn't understand" reply, the mic reopens automatically (at most 3 times in a row).
- Settings → Sarvam AI → **Voice log**: what the phone heard, which engine understood it and what the app did, for
  the last 60 sentences. If the first line is already wrong, speech-to-text misheard. If it is right but the action
  is wrong, the understanding step misread it.

## How it works

```
mic ─► WAV 16 kHz ─► Sarvam saaras:v4, mode codemix ─┐  (online + key)
   └─► Android speech recogniser ────────────────────┤  (no key)
typed text ──────────────────────────────────────────┤
                                                      ▼
                     ┌─ Sarvam-105B (conversations): free speech ─► JSON actions
         transcript ─┤        every number checked against the transcript ("grounded")
                     └─ rule parser (offline, or if the model's answer fails a check)
                                                      ▼
            core/assistant.js ─► core/billing.js (exact fractions) ─► core/store.js (on the phone)
                                                      ▼
            reply ─► screen + voice (Sarvam bulbul, or the phone's voice), in the language spoken
```

The language model **never calculates**. It only reads what was said into actions (add,
change, remove, save with payments, customer payment, question). If it returns a quantity,
price or payment that was not actually said, its whole answer is dropped and the rules read
the sentence instead.

| File | Role |
|---|---|
| `www/core/billing.js` | Exact BigInt fractions: kg, g, litre, ml, piece, dozen, bunch, packet |
| `www/core/parser.js` | Rule parser (offline), vendor's own items and names |
| `www/core/llm.js` | Prompt, Sarvam chat call, JSON extraction, grounding checks |
| `www/core/assistant.js` | Dialogue: corrections, price memory, saving, split payments, credit |
| `www/core/store.js` | Bills, customers, credit ledger, prices, settings: on the phone |
| `www/core/vocab.js` | **Generated** from `mandimate/vocab.py` by `scripts/export_app_data.py` |
| `www/local-api.js` | The app's API, answered on the phone; picks model or rules |
| `www/voice.js` | WAV recording, Sarvam STT/TTS, Android speech plugins |
| `www/app.js`, `index.html`, `style.css` | Screens: bill, sales, credit, items, settings, privacy |

Tests: `npm test` runs the shared rule cases (also run by the Python suite), the
save/credit flow, vendor items, and the model path against a fake Sarvam.
`SARVAM_API_KEY=... node scripts/llm-eval.mjs` runs free-phrasing cases against the real
model (uses a few credits).

## Privacy

Everything is stored only on the phone. With a Sarvam key, the recorded audio, its text,
the current bill, item names and customer names go to Sarvam AI to be understood; phone
numbers and past bills do not. Sarvam's retention is set by the Sarvam account's data
policy. The full statement is in the app: Settings → Privacy.

## Build it yourself

Needs Node 22, JDK 21 and the Android SDK (platform 36, build-tools 36).

```bash
npm ci
```

```bash
npm test
```

```bash
npm run apk
```

The APK is written to `android/app/build/outputs/apk/debug/app-debug.apk`. CI also builds
it on every push (download it from the run's artifacts). After changing
`mandimate/vocab.py` or the test cases, run `uv run python scripts/export_app_data.py`
from the repository root. To change the icon: `uv run --with pillow python scripts/make_app_icons.py`.

## Privacy and data

- Bills, prices and the notebook stay **on the phone** (app storage). Uninstalling the app
  deletes them, so use **Settings → Data & backup → Save backup file** now and then (it opens the share sheet: keep it in Google Drive or WhatsApp).
- The Sarvam key is stored only on the phone. Audio clips and reply text go to Sarvam
  only when the key is set and the phone is online.
- A 4-digit PIN locks the app (after 5 wrong tries it makes you wait). The PIN only locks the screen: the data on the phone is not encrypted.

## Status

- **Tested:** 185 automated tests (including the 95 shared cases and a check that every catalog item's price can be set by voice) and a 237-sentence shop-day voice suite (229 pass); the screens were run in Chromium the screens were run in Chromium
  (the engine behind Android's WebView) at phone size, including a full order, correction,
  confirm and notebook flow **with the network switched off**, and data surviving a
  restart; the APK builds, and its manifest includes the microphone permission.
- **Not yet tested:** the APK on a real phone. In particular, the Android speech
  recogniser and voice plugins, and Sarvam from inside the app, have only been checked
  against their documented APIs. Install it on a phone and run through
  [the demo script](../docs/demo-script.md) before the hackathon.

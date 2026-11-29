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
  deletes them, so use **Settings → Copy backup** now and then.
- The Sarvam key is stored only on the phone. Audio clips and reply text go to Sarvam
  only when the key is set and the phone is online.
- Anyone holding the phone can use the app (no PIN yet).

## Status

- **Tested:** the on-device engine passes all 85 cases; the screens were run in Chromium
  (the engine behind Android's WebView) at phone size, including a full order, correction,
  confirm and notebook flow **with the network switched off**, and data surviving a
  restart; the APK builds, and its manifest includes the microphone permission.
- **Not yet tested:** the APK on a real phone. In particular, the Android speech
  recogniser and voice plugins, and Sarvam from inside the app, have only been checked
  against their documented APIs. Install it on a phone and run through
  [the demo script](../docs/demo-script.md) before the hackathon.

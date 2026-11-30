# Vanik · speak the bill

**Vanik** (वणिक्, "trader") is a voice-first billing and credit book (khata) for India's small shops:
vegetable vendors, kirana and general stores. The shopkeeper **says** the order in Telugu, English or a
mix of both, the way they already talk at the counter, and Vanik makes the bill, asks for any price it
doesn't know, saves it as cash, UPI or credit on a customer's name, and answers questions like
"ఈరోజు ఎంత అమ్మాను?" (how much did I sell today?).

Theme: **Livelihoods and small business**.

> "టమాట రెండు కిలో 40, ఉల్లిపాయ ఒక కిలో 30, పచ్చిమిర్చి అర కిలో"
> → Tomato 2 kg ₹80 · Onion 1 kg ₹30 · *"Green chilli, half a kilo: what is the rate?"* → "అరవై" → ₹30 · Total ₹140
> → "రమేష్ పేరు మీద" → saved on credit; Ramesh now owes ₹140.

## Run it (one command, no keys)

```bash
docker compose up --build
```

Open **http://localhost:8080** (Chrome or Edge on a laptop, or a phone on the same network). On the
first screen tap **"Try it with a sample shop (demo)"**: 3 days of bills, stock, credit and reports are
created, so every screen has data. Then tap the mic (allow the microphone), or the keyboard button to
type what you would say.

- **No key needed.** Without a key Vanik understands speech with its built-in offline rules and uses the
  browser's own speech recognition (Chrome/Edge) and voice.
- **Optional Sarvam AI key** for Indian-language speech-to-text, any-phrasing understanding and a
  natural Telugu voice: copy `.env.example` to `.env` and set `SARVAM_API_KEY`, or paste a key in
  Settings → Sarvam AI. (A key given to the container is served to the browser: use it only on your
  own machine.)

**Live link:** https://venkatbayanaboina.github.io/vanik/ (same app, published from this repo by
`.github/workflows/pages.yml`).

**Android app:** the same code is packaged with Capacitor (`app/android`); build steps in
[app/README.md](app/README.md).

## The core flow (voice end to end)

1. **Say the order**: several items, any order, any mix of languages: "biyyam 5 kilo 55, oil one litre 150".
2. **Vanik asks what it doesn't know**: "Green chilli, half a kilo: what is the rate?" and the mic
   reopens for the answer, which is also saved as the price for next time.
3. **Correct by voice**: "kaadu 3 kilo", "inka ara kilo", "tomato vaddu", "discount 10".
4. **Save by voice**: "cash", "UPI", "Ramesh peru meeda" (credit), "UPI 200, migatadi appu" (split).
5. **Ask**: "Ramesh baaki entha?", "ఈరోజు ఎంత అమ్మాను?", "ee varam labham entha?", "stock ela add cheyali?"

Also by voice: stock arriving ("50 kilo biyyam vachindi, kilo 42, Ravi nunchi"), expenses ("current bill
600 kattanu"), a bill already added up ("Rajesh took groceries worth 500"), customer payments
("Ramesh 200 kattadu"), new item names ("thakkali ante tomato"), and help that points at the screen.

## Why it can be trusted with money

- **The AI never calculates.** Speech becomes structured lines (item, quantity, unit, rate); every rupee is
  computed on the phone with exact fractions, rounded once, with the round-off shown.
- **Grounding:** every number the AI returns must appear in what was said, and a customer name must have
  been said; otherwise the offline rules decide. If the AI is unsure about any part, nothing runs.
- **Offline first:** the rule engine (Telugu number words, dialect names, sound matching, corrections,
  follow-ups) works with no internet and no key; billing never waits for the network.
- **Data stays on the phone**; backup is a file the shopkeeper keeps (Drive, WhatsApp).

## What it depends on

| Dependency | Used for | If it is missing |
|---|---|---|
| Sarvam AI (saaras STT, sarvam-105b LLM, bulbul TTS) | Indian-language speech, understanding, voice | Offline rules + the phone's/browser's speech |
| Browser Web Speech API / Android speech | Speech without a key | Type the same sentence |
| Capacitor (Android) | Native app, mic, file sharing | The web app (this Docker image) |

Costs, availability risks and the launch plan are in the pitch deck. The plan for a server that holds our
key (so shopkeepers never enter one), subscriptions and sync is in [docs/server-plan.md](docs/server-plan.md).

## Code

```
app/www/              the app (same code in Docker, on GitHub Pages and in the Android APK)
  index.html, app.js  screens: bill, bills, credit, items, stock, reports, settings, help
  voice.js            mic capture (16 kHz WAV), Sarvam STT/TTS with timeouts, device speech fallback
  local-api.js        on-phone API: understanding (AI or rules), learning names, voice log
  core/parser.js      offline rule parser: Telugu/English/mixed, numbers, corrections, follow-ups
  core/assistant.js   the conversation: orders, questions, credit, stock, help
  core/llm.js         Sarvam LLM prompt + strict JSON validation and grounding
  core/billing.js     exact money (BigInt fractions), units, discounts
  core/store.js       on-phone storage, credit ledger, stock, voiding bills
  core/analytics.js   sales, profit, best sellers, stock analysis
app/test/             186 automated tests (node --test)
app/android/          Capacitor Android project
mandimate/vocab.py    the vocabulary source (items, dialect names, Telugu number words)
docs/                 review, server plan, engine reference
Dockerfile, docker-compose.yml, .env.example
```

Run the tests: `cd app && npm ci && node --test test/*.test.mjs`.

## How it was built

Built by **Bayanaboina Venkatasubbaiah** with AI assistance (Claude Code, Anthropic's coding assistant).
I designed the product and its voice flows, decided the features from real shop scenarios, tested the
app and its sentences, and reviewed and directed every change; much of the code was written with the
AI assistant, which is credited as co-author on the commits.

## Status (honest)

- Prototype for Round 2. Tested: 186 automated tests, a 237-sentence "shop day" voice suite (229 pass),
  browser runs at phone size, Docker start without keys.
- Not yet tested on many real phones or with many real shopkeepers; Sarvam was used through its documented
  APIs. Data lives in the browser/phone storage (about a few months of bills for a busy shop); a server with
  sync is planned (docs/server-plan.md).

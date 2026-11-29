# MandiMate

**Voice-first billing and daily sales notebook for Indian vegetable vendors**, starting
with **Telugu** (romanised or Telugu script) mixed with English.

A vendor says the order the way they already say it at the stall:

> "టమాట రెండు కిలోలు కిలో 40, ఉల్లిపాయ ఒక కిలో 35, బంగాళదుంప అర కిలో 30"
> or "tomato rendu kilo, kilo nalabhai…" or "Two kilos tomatoes, 40 rupees per kilo…"

They get an exact bill (₹130), can correct it by voice ("tomato okatinnara kilo cheyyi"
gives ₹110), confirm it as cash, UPI or credit, and later ask "ఈరోజు ఎంత అమ్మాను?" (how
much did I sell today?).

## What makes it trustworthy

- **The AI never does arithmetic.** Speech becomes structured lines (item, quantity,
  unit, rate). Every rupee is computed by `mandimate/billing.py` with `Decimal`, exact to
  the paisa, then rounded once to the rupee with the round-off shown.
- **Deterministic understanding first.** A rule parser handles Telugu number words
  (`rendu`, `nalabhai`, `muppai aidu`), fractions (`ara`, `pavu`, `mukkal`, `okatinnara`),
  units (kilo, grams, kattalu, dozen), Telugu script and English. The same words always
  give the same bill.
- **The LLM is optional and checked.** For phrasing the rules miss, an LLM can fill the
  same structure, but every number it returns must appear in what the vendor said.
  Otherwise its answer is rejected. Billing never depends on the model being up.
- **It says which price it used.** Remembered prices are labelled ("using the tomato
  price you set today: ₹35/kg"). A missing rate is asked for, never guessed.
- **Nothing is saved until the vendor confirms.**

## Run it

Needs Python 3.11+ and [uv](https://docs.astral.sh/uv/).

```bash
uv sync
```

```bash
uv run uvicorn mandimate.api:create_app --factory --reload
```

Open http://localhost:8000. In **Chrome**, the mic button uses the browser's own speech
recognition in Telugu (`te-IN`), with no keys needed. Other browsers can use the text box,
the example chips, or server-side speech-to-text (below).

For a phone demo: Chrome only allows the microphone on `https://` or `localhost`, so run
uvicorn and open it through a tunnel, for example
`cloudflared tunnel --url http://localhost:8000`.

Optional settings (environment variables):

| Variable | Purpose |
|---|---|
| `MANDIMATE_DB` | SQLite file (default `mandimate.db`) |
| `MANDIMATE_LLM_BASE_URL`, `MANDIMATE_LLM_API_KEY`, `MANDIMATE_LLM_MODEL` | LLM fallback via any OpenAI-compatible endpoint with tool calling |
| `MANDIMATE_STT_BASE_URL`, `MANDIMATE_STT_API_KEY`, `MANDIMATE_STT_MODEL`, `MANDIMATE_STT_LANGUAGE` | Server speech-to-text via an OpenAI-compatible `/audio/transcriptions` endpoint (language default `te`) |

## Test and evaluate

```bash
uv run pytest
```

```bash
uv run python -m mandimate.evaluation
```

The evaluation runs 81 hand-checked billing commands (English, romanised Telugu, Telugu
script, code-mixed; grams, fractions, bunches, dozens; corrections, price memory,
queries, failure cases) plus a held-out set never used to tune the parser, and writes
`eval/report.md`. [docs/evaluation.md](docs/evaluation.md) has the current results and
what they do and don't prove.

## How it works

```
speech ──► browser (te-IN) or server STT ──► transcript
transcript ──► parser.py (rules) ──► Command{intent, lines[item, qty, unit, rate]}
                 └─ not understood? ──► llm.py (tool call; numbers must be in the transcript)
Command ──► assistant.py (draft bill, corrections, price memory, questions)
        ──► billing.py (Decimal amounts, totals, round-off, sanity warnings)
        ──► store.py (SQLite: draft, confirmed bills, prices, utterance log)
reply ──► on screen + spoken back (browser speech synthesis, te-IN or en-IN)
```

| File | Role |
|---|---|
| `mandimate/billing.py` | Units, rates, exact line amounts, totals, round-off, warnings |
| `mandimate/vocab.py` | Vegetables, numbers, units and intent words: Telugu, English, common Hindi |
| `mandimate/parser.py` | Transcript to `Command` (rules) |
| `mandimate/llm.py` | Optional LLM extractor with the grounding check |
| `mandimate/assistant.py` | The dialogue and the sales notebook |
| `mandimate/store.py` | SQLite; "today" is the calendar day in India |
| `mandimate/api.py` | FastAPI endpoints and the web app |
| `mandimate/static/` | Mobile web app, no build step |

## What a vendor can say

| Intent | English | Telugu |
|---|---|---|
| Order | "2 kilos tomatoes at 40 rupees" | "టమాట రెండు కిలోలు కిలోకి 40", "tomato rendu kilo, kilo nalabhai" |
| Change quantity | "change tomatoes to one and a half kilos" | "tomato okatinnara kilo cheyyi" |
| Change rate | "tomatoes are 35 rupees per kilo today" | "టమాట ధర కిలో 35" |
| Add more | "add one more kilo onion" | "inko ara kilo tomato" |
| Remove | "remove onions" | "onion vaddu" |
| Line total | "tomato 2 kg 80 rupees total" | "tomato rendu kilo mottham 70" |
| Confirm | "confirm", "UPI", "credit" | "సరే", "phonepe", "appu" |
| Ask | "how much did I sell today?", "show yesterday's bills" | "ఈరోజు ఎంత అమ్మాను", "ninna entha ammanu" |

Each line also has edit and delete buttons for when speaking isn't practical.

## Status and limits (read before demoing)

- **The Telugu vocabulary is a first pass.** Spellings in `vocab.py` and the reply
  sentences need checking with native speakers and real vendors
  ([docs/vendor-interviews.md](docs/vendor-interviews.md)).
- **Speech recognition is not measured yet.** All results so far are on transcripts.
  How browser or Whisper-style recognition copes with Telugu market speech and noise is
  unknown until recorded and tested ([docs/evaluation.md](docs/evaluation.md)).
- **"Tomato half kilo 40" means ₹40 per kilo** (₹20), not ₹40 for the half kilo. Say
  "total"/"mottham" for a line price. Whether vendors agree is a question for the
  interviews.
- **Single stall, no login.** The vendor comes from the `X-Vendor-Id` header. Don't put
  this on the open internet as is.
- Payable rounds half up to the rupee (₹102.50 becomes ₹103); some vendors may prefer
  rounding down.
- Left out on purpose: inventory, purchase cost and profit, GST invoices.

The hackathon demo is in [docs/demo-script.md](docs/demo-script.md).

# Voice: what we use and why

**Decision for the hackathon:** cloud speech APIs built for Indian languages
(**Sarvam AI**: Saaras v4 speech-to-text, Bulbul v4-flash text-to-speech), called
from our server, with **push-to-talk**. The browser's own speech recognition and voice
are automatic fallbacks, and the deterministic parser and billing engine stay in charge
of every rupee.

## The options we weighed

| Option | Telugu quality | Setup | Demo risk | Cost |
|---|---|---|---|---|
| **Cloud API for Indian languages (Sarvam)**, chosen | Built for Indic languages and code-mixing; can be biased to our words (`keyterms`); normalises spoken numbers to digits | API key, a few lines of code | Needs internet | ₹0.49/min STT, ~₹2 per 1,000 chars TTS; ₹100 free credit on signup* |
| Browser Web Speech API (Chrome `te-IN`), the fallback | Reasonable, but no control or vocabulary biasing | None | Chrome only; still sends audio to a cloud service; can't be evaluated on recordings | Free |
| Local open-source model on the laptop (Whisper-family, AI4Bharat Indic models) | Varies a lot by model; general Whisper models are weaker on Telugu | Heavy: model downloads, GPU/CPU tuning; days of work | Latency on a laptop CPU; "works on my machine" | Free to run |
| Full-duplex voice-agent platform (LLM in the loop, always listening) | Depends on the STT inside | Medium | Noisy market triggers barge-in; the LLM talks freely and may do maths | Per-minute, usually higher |

\* From Sarvam's pricing page on 29 Nov 2026 (https://docs.sarvam.ai/api/getting-started/pricing);
check it again before relying on it. Rate limit on pay-as-you-go: 60 recognition
requests a minute.

## Why not local for the hackathon?

Local is the right long-term direction (offline stalls, privacy, no per-minute cost),
but for a 2-to-3-minute demo it moves the risk into the place judges notice most: a
slow or wrong transcription. Telugu accuracy of local models is unproven for this
domain, and setting them up eats the time better spent with vendors. The code keeps the
speech layer behind one interface (`transcribe()` and `speak()` in `mandimate/speech.py`),
so a local engine can be swapped in later without touching billing.

## Why not a "voice agent" that converses freely?

Billing must be exact, quick and predictable. A free-running agent:
- may answer with numbers it calculated itself (the plan's own demo maths was wrong);
- keeps listening in a noisy market and gets interrupted;
- costs more per minute and adds latency.

Push-to-talk plus deterministic billing gives the vendor control: tap, speak, see the
bill, hear only the total.

## How it works in the app

1. The vendor taps the mic. The phone records (echo cancellation and noise suppression
   on) and **stops by itself ~1.2 s after they stop speaking** (25 s cap).
2. The clip goes to `POST /api/transcribe` → Sarvam `saaras:v4`, `mode=transcribe`,
   `language_code=te-IN`, `keyterms` = our Telugu vegetable names and units (max 50).
3. The transcript goes through the same parser and billing as typed text.
4. The reply is read aloud **briefly** (just the total, or the one change and the total)
   by `kavitha_te_conversation` (or `simran_en_customer` in English); the screen shows
   every line. Identical phrases are cached to save credit.
5. If Sarvam fails (no internet, credits used up), the vendor sees why, the app switches
   to the browser's recognition and voice, and typing always works.

## Settings

| Variable | Default |
|---|---|
| `SARVAM_API_KEY` | none: without it the browser's recognition and voice are used |
| `MANDIMATE_STT_MODEL` / `_MODE` / `_LANGUAGE` | `saaras:v4` / `transcribe` / `te-IN` (`unknown` = auto-detect) |
| `MANDIMATE_TTS_MODEL` | `bulbul:v4-flash` |
| `MANDIMATE_TTS_SPEAKER_TE` / `_EN` | `kavitha_te_conversation` / `simran_en_customer` |

Get a key at https://indus.sarvam.ai/key-management (shown once: copy it).

## Prove it before the demo

```bash
SARVAM_API_KEY=your-key uv run python -m mandimate.voice_eval loopback
```

This speaks 12 Telugu orders with Sarvam's voice, plays them back through recognition
clean and with two levels of background noise (needs ffmpeg), and checks every bill.
It costs about ₹3 of credit. It writes `eval/voice_report.md`.

Synthetic speech is cleaner than a vendor at a stall, so then record real vendors
(with consent) and run:

```bash
SARVAM_API_KEY=your-key uv run python -m mandimate.voice_eval recordings recordings/manifest.yaml
```

where each manifest entry is a test case (as in `tests/data/holdout.yaml`) plus
`audio: file.m4a`.

## Status

The Sarvam integration follows the API reference read on 29 Nov 2026, and is tested
against a fake server that enforces those documented fields and in a browser with a
simulated microphone. It has **not yet been run against the live Sarvam service**: no
key was available while building. Run the loopback command above first. If a field
name has changed, it fails loudly with Sarvam's error message.

# MandiMate for Android

The MandiMate app as an installable APK. **Billing runs entirely on the phone**, so it
works in a market with no signal. Voice uses Sarvam's Telugu speech service when the phone
is online and a key is set, and the phone's own speech recogniser and voice otherwise.

## Install (for the demo)

1. Download `mandimate-debug.apk` to the Android phone (Android 7 or newer).
2. Open it and allow "install unknown apps" for your browser or file manager when asked.
3. Open **MandiMate** and allow the microphone when you first tap the mic.
4. Optional: **Settings → Sarvam voice**: paste your key from
   https://indus.sarvam.ai/key-management, then tap **Test voice**.

For the offline fallback to understand Telugu, install the phone's Telugu speech pack
(on most phones: Settings → System → Languages → Speech / On-device recognition → Telugu,
or in the Google app's voice settings; menus differ by phone). Without the pack, the
phone's recogniser may need internet, and typing always works.

This is a **debug build** (signed with a development key). It's fine for a hackathon
demo. Publishing on the Play Store needs a release build signed with your own key.

## How it works

```
mic ──► Sarvam saaras:v4 (online + key)  ─┐
    └─► Android speech recogniser          ├─► transcript ──► core/parser.js ──► core/assistant.js
         (offline with the Telugu pack)  ─┘                         │                    │
typed text / example buttons ──────────────────────────────────────┘           core/billing.js (exact fractions)
                                                                               core/store.js (on-phone storage)
reply ──► screen (every line) + voice (the total): Sarvam Telugu voice, or the phone's voice
```

| File | Role |
|---|---|
| `www/core/billing.js` | Port of `mandimate/billing.py`: exact BigInt fractions, never floats |
| `www/core/parser.js` | Port of `mandimate/parser.py` |
| `www/core/assistant.js` | Port of `mandimate/assistant.py`: corrections, price memory, notebook |
| `www/core/store.js` | Bills, prices and the open bill saved on the phone; days in IST |
| `www/core/vocab.js` | **Generated** from `mandimate/vocab.py` by `scripts/export_app_data.py` |
| `www/local-api.js` | The Python server's API answered on the phone, so the screens are the same |
| `www/voice.js` | Sarvam (direct from the phone) and the Android speech/voice plugins |
| `www/app.js`, `index.html`, `style.css` | The screens (from the web app), plus a Settings tab |

**One behaviour, two languages, one test set.** The Python version is the reference.
The vocabulary and all test cases are exported from it (`scripts/export_app_data.py`),
and the JavaScript port must pass the same 85 cases (`npm test`). CI fails if the
exported files are stale or any case fails on either side.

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

# Server, AI proxy and subscription plan (to build last)

Status: plan only. Nothing here is built. Every price, policy and legal point marked *verify* must be checked
against current sources or a professional before launch.

## 1. Never ship our Sarvam key in the APK

An APK is a zip; with Capacitor the web code is plain JS in `assets/public/`. A key inside it, even obfuscated or in
native code, is recovered in minutes (unzip + grep, or an HTTPS proxy / Frida on a rooted phone, since the app must
send it in a header). With it anyone can bill our Sarvam account without limit, and we can't revoke one abuser
without breaking every installed copy.

**Pattern:** the app holds only a short-lived *user* token. A small server holds the Sarvam key, checks the user and
their plan, debits their quota atomically, and forwards the call. The offline rules stay on the phone, so billing
never depends on the server.

*Verify with Sarvam:* scoped/per-user keys or spend caps, prices and billing units, rate limits, data retention and
training use, processing region, streaming STT terms, current endpoint paths.

## 2. Architecture (1–3 people)

```
App ── Firebase Auth (phone OTP) ──> ID token
    ── Play Billing ──> purchaseToken
    ── HTTPS + Bearer ──> Cloud Run: FastAPI (extend mandimate/api.py)
                           /v1/stt /v1/tts /v1/understand /v1/entitlement /v1/sync /v1/billing/verify
                           Sarvam key in Secret Manager; Postgres; Play RTDN via Pub/Sub
```

- **Auth:** Firebase phone OTP (SDK handles OTP, auto-read, token refresh; *verify* SMS pricing and the Capacitor 8
  plugin). MSG91 etc. later if SMS cost matters (needs DLT registration). OTP only when turning on AI or sync;
  offline billing works signed out. The PIN stays as the local screen lock; OTP fixes "forgot PIN".
- **Backend:** `mandimate/api.py` already has Sarvam clients (it has no login and must not be exposed as is).
  Cloud Run (asia-south1) + Postgres (Cloud SQL smallest tier, or Supabase/Neon as a plain DB).
- **Proxy endpoints:** `/v1/stt` (WAV ≤ ~1 MB, duration read from the header, model chosen by the server),
  `/v1/tts` (text capped ~300 chars, cached by hash), `/v1/understand` (server builds the prompt from
  `{text, context}` so it can't be used as a free chatbot; grounding stays on the phone),
  `/v1/entitlement` (plan, status, quota left).
- **Limits:** per-user token buckets; a global daily spend cap that returns 503 (the app already falls back to rules);
  quota debit as one conditional `UPDATE … RETURNING`; 402 `quota_exhausted` → rules plus a once-a-day upsell.
- **Logging:** never store audio; log user UUID, endpoint, seconds/characters, latency, status. No transcripts unless
  the user opts in.

## 3. Sync (offline-first)

- **IDs:** bills, customers, purchases, expenses and ledger entries get device-generated UUIDv7/ULID + `deviceId`
  + `updatedAt`. Keep a separate human bill number (`no`) for "bill 12" by voice; per device for now.
  One-time, idempotent migration v1 → v2 in `store.js`.
- **Rules:** bills, ledger and purchases are append-only (a correction is a void, as v1.6 already does); expenses
  use tombstones; prices, settings, items and customers are last-write-wins per field (server time breaks ties);
  stock is synced as events (sales from bills, purchases, counts), never as a counter; draft, session and logs stay
  on the device.
- **Mechanism:** an outbox of changes per mutation; `POST /v1/sync {cursor, changes}` returns accepted IDs and
  others' changes since the cursor; sync on start, on resume/online, after each saved bill (debounced), and
  "Sync now". Restore on a new phone = OTP then pull everything.
- **Storage:** move from localStorage (≈5 MB) to SQLite before real long-term use.
- **DPDP Act 2023** (*verify with a lawyer*): MandiMate is a fiduciary for the vendor's data and likely a processor
  for their customers' data; itemised Telugu/English notice; opt-in sync; erasure must delete server data;
  retention periods; breach duties; host in India. Rewrite the in-app privacy text (today it says there is no
  server) before anything ships.

## 4. Subscription

- Play-distributed digital features normally require **Google Play Billing**; India's alternative/user-choice
  billing and UPI Autopay details change often (*verify*). Start with Play Billing only; RevenueCat's Capacitor SDK
  is the pragmatic choice (*verify Capacitor 8 support*).
- **Plans (shapes, not prices):** Free forever: unlimited billing, credit, stock and reports with offline rules and
  the phone's voice, plus a small monthly AI allowance. Plus (monthly; maybe weekly): Sarvam voice and AI
  understanding up to a fair-use cap, cloud backup/sync, restore on a new phone. Optional cheap "backup only".
- Server verifies purchases (`subscriptionsv2.get`, acknowledge, RTDN events → refetch); the client never decides
  it is paid. Grace period → entitled; account hold → free tier.
- **Never hold the khata hostage:** expiry only turns AI off; local data is never locked, and backup keeps working.

## 5. Order of work

0. Demo stub (1–2 days): proxy endpoints with a per-build token + per-device quota + spend cap; `voice.js`
   `aiFetch` (developer key, if set, still calls Sarvam directly); `llm.js` transport option; remove the key field
   from sign-up and hide "use my own key" as a developer option; snapshot cloud backup; quota meter; privacy text.
1. Real accounts and proxy (1–2 weeks): Firebase OTP, users/usage tables, limits, TTS cache, "forgot PIN".
2. Sync (2–3 weeks): v2 IDs + migration, outbox, `/v1/sync`, consent screen, account deletion.
3. Payments and scale: Play Billing, entitlement, SQLite on the phone.

// Voice on the phone. Speech-to-text, in order:
//   1. Sarvam saaras:v4 (te-IN, keyterms), when a key is set and the phone is online
//   2. Android's own speech recogniser (Capacitor plugin), works offline if the
//      Telugu offline pack is installed on the phone
//   3. the WebView's Web Speech API (desktop Chrome, for testing)
// Text-to-speech: Sarvam's Telugu voice, then Android's TTS, then speechSynthesis.
// Request fields follow https://docs.sarvam.ai/api-reference (read 2026-11-29).

import V from "./core/vocab.js";

const SARVAM = "https://api.sarvam.ai";
const KEY_STORAGE = "mm-sarvam-key";

const plugin = (name) => window.Capacitor?.Plugins?.[name] || null;
export const isNative = () => Boolean(window.Capacitor?.isNativePlatform?.());

export function sarvamKey() {
  try { return localStorage.getItem(KEY_STORAGE) || ""; } catch { return ""; }
}
export function setSarvamKey(key) {
  try { key ? localStorage.setItem(KEY_STORAGE, key.trim()) : localStorage.removeItem(KEY_STORAGE); } catch { /* ignore */ }
}
export const sarvamReady = () => Boolean(sarvamKey()) && navigator.onLine !== false;

export class VoiceError extends Error {}

// Up to 50 terms (Sarvam limit): units, then every Telugu vegetable name, then English
function keyterms() {
  const terms = ["కిలో", "కిలోలు", "గ్రాములు", "రూపాయలు", "కట్ట", "kilo", "grams",
    ...V.items.map((i) => i.telugu), ...V.items.map((i) => i.english)];
  return [...new Set(terms)].slice(0, 50).map((t) => t.slice(0, 64));
}

function friendly(status, code) {
  if (status === 402 || code === "insufficient_quota_error") return "Sarvam credits are used up. Type, or top up the account.";
  if (status === 401 || status === 403) return "The Sarvam key is not valid. Check it in Settings.";
  if (status === 429) return "Too many requests to Sarvam. Wait a moment.";
  return "The speech service had a problem.";
}

async function sarvamFetch(path, init) {
  let resp;
  try {
    resp = await fetch(`${SARVAM}${path}`, {
      ...init,
      headers: { "api-subscription-key": sarvamKey(), ...(init.headers || {}) },
    });
  } catch {
    throw new VoiceError("Could not reach the speech service. Check the internet, or type.");
  }
  if (!resp.ok) {
    let code = "";
    try { code = (await resp.json()).error?.code || ""; } catch { /* not JSON */ }
    throw new VoiceError(friendly(resp.status, code));
  }
  return resp.json();
}

export async function sarvamTranscribe(blob, language = "te-IN") {
  const form = new FormData();
  form.append("file", blob, "speech.webm");
  form.append("model", "saaras:v4");
  form.append("mode", "transcribe"); // spoken numbers come back as digits
  form.append("language_code", language);
  form.append("keyterms", JSON.stringify(keyterms()));
  const started = performance.now();
  const body = await sarvamFetch("/speech-to-text", { method: "POST", body: form });
  return { text: String(body.transcript || "").trim(), ms: Math.round(performance.now() - started) };
}

const ttsCache = new Map();
export async function sarvamSpeak(text, lang) {
  const key = `${lang}|${text}`;
  if (!ttsCache.has(key)) {
    const body = await sarvamFetch("/text-to-speech", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text: text.slice(0, 2500),
        language_code: lang === "te" ? "te-IN" : "en-IN",
        model: "bulbul:v4-flash",
        speaker: lang === "te" ? "kavitha_te_conversation" : "simran_en_customer",
        output_audio_codec: "mp3",
        speech_sample_rate: 24000,
        pace: 1.05,
        enable_preprocessing: true,
      }),
    });
    const audio = body.audios?.[0];
    if (!audio) throw new VoiceError("The voice reply failed.");
    ttsCache.set(key, `data:audio/mpeg;base64,${audio}`);
    if (ttsCache.size > 100) ttsCache.delete(ttsCache.keys().next().value);
  }
  const player = new Audio(ttsCache.get(key));
  await player.play();
  return player;
}

// ---------------------------------------------------------------- device speech

export function nativeRecognizer() {
  return isNative() ? plugin("SpeechRecognition") : null;
}

/** Android's recogniser: resolves with the best match ("" if nothing heard). */
export async function nativeListen(lang) {
  const sr = nativeRecognizer();
  const { available } = await sr.available();
  if (!available) throw new VoiceError("This phone has no speech recogniser. Please type.");
  const perm = await sr.checkPermissions();
  if (perm.speechRecognition !== "granted") {
    const asked = await sr.requestPermissions();
    if (asked.speechRecognition !== "granted") throw new VoiceError("Microphone permission was refused.");
  }
  const result = await sr.start({ language: lang === "te" ? "te-IN" : "en-IN", maxResults: 1,
                                  partialResults: false, popup: false });
  return (result.matches && result.matches[0]) || "";
}

export async function nativeStop() {
  try { await nativeRecognizer()?.stop(); } catch { /* not listening */ }
}

export async function deviceSpeak(text, lang) {
  const tts = isNative() ? plugin("TextToSpeech") : null;
  if (tts) {
    await tts.stop().catch(() => {});
    await tts.speak({ text, lang: lang === "te" ? "te-IN" : "en-IN", rate: 1.0 });
    return;
  }
  if (!("speechSynthesis" in window)) return;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = lang === "te" ? "te-IN" : "en-IN";
  const voice = speechSynthesis.getVoices().find((v) => v.lang === u.lang);
  if (voice) u.voice = voice;
  speechSynthesis.cancel();
  speechSynthesis.speak(u);
}

export function stopSpeaking() {
  if ("speechSynthesis" in window) speechSynthesis.cancel();
  plugin("TextToSpeech")?.stop?.().catch?.(() => {});
}

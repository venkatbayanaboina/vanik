// Voice on the phone. Speech-to-text, in order:
//   1. Sarvam saaras:v4 (te-IN, keyterms), when a key is set and the phone is online
//   2. Android's own speech recogniser (Capacitor plugin), works offline if the
//      Telugu offline pack is installed on the phone
//   3. the WebView's Web Speech API (desktop Chrome, for testing)
// Text-to-speech: Sarvam's Telugu voice, then Android's TTS, then speechSynthesis.
// Request fields follow https://docs.sarvam.ai/api-reference (read 2026-11-29).

import { ITEMS } from "./core/parser.js";

const SARVAM = "https://api.sarvam.ai";
const KEY_STORAGE = "mm-sarvam-key";

const plugin = (name) => window.Capacitor?.Plugins?.[name] || null;
export const isNative = () => Boolean(window.Capacitor?.isNativePlatform?.());

export function sarvamKey() {
  // a key typed in Settings wins; else one given to this server at start (docker .env)
  let own = "";
  try { own = localStorage.getItem(KEY_STORAGE) || ""; } catch { /* storage blocked */ }
  return own || globalThis.window?.VANIK_CONFIG?.sarvamKey || "";
}
export function setSarvamKey(key) {
  try { key ? localStorage.setItem(KEY_STORAGE, key.trim()) : localStorage.removeItem(KEY_STORAGE); } catch { /* ignore */ }
}
export const sarvamReady = () => Boolean(sarvamKey()) && navigator.onLine !== false;

/** code: "fatal" (key or credits: stop using Sarvam), "nomatch", "busy", "network",
 *  "perm", "none" (no recogniser), "voice" (no voice for the language), "" (other). */
export class VoiceError extends Error {
  constructor(message, code = "") { super(message); this.code = code; }
}

// Up to 50 terms (Sarvam limit): the vendor's own vegetables and names first, then
// units, then every Telugu vegetable name, then English
function keyterms() {
  const mine = ITEMS.filter((i) => i.custom || i.extra?.length)
    .flatMap((i) => [...(i.custom ? [i.telugu, i.english] : []), ...(i.extra || [])]);
  const terms = [...mine, "కిలో", "కిలోలు", "గ్రాములు", "రూపాయలు", "కట్ట", "kilo", "grams",
    ...ITEMS.map((i) => i.telugu), ...ITEMS.map((i) => i.english)].filter(Boolean);
  return [...new Set(terms)].slice(0, 50).map((t) => t.slice(0, 64));
}

function friendly(status, code) {
  if (status === 402 || code === "insufficient_quota_error") return "Sarvam credits are used up. Type, or top up the account.";
  if (status === 401 || status === 403) return "The Sarvam key is not valid. Check it in Settings.";
  if (status === 429) return "Too many requests to Sarvam. Wait a moment.";
  return "The speech service had a problem.";
}

// every Sarvam call in flight, so a mic tap, Back or leaving the app can cancel them
const inFlight = new Set();
export function cancelVoiceCalls() { for (const c of inFlight) c.abort(); inFlight.clear(); }

async function sarvamFetch(path, init, timeoutMs = 12000) {
  let resp;
  const ctl = new AbortController();
  inFlight.add(ctl);
  // a dead 3G link or Wi-Fi without internet never answers: give up instead of "thinking" forever
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    resp = await fetch(`${SARVAM}${path}`, {
      ...init,
      signal: ctl.signal,
      headers: { "api-subscription-key": sarvamKey(), ...(init.headers || {}) },
    });
  } catch {
    throw new VoiceError(ctl.signal.aborted ? "The speech service took too long. Check the internet, or type." : "Could not reach the speech service. Check the internet, or type.", "network");
  } finally {
    clearTimeout(timer);
    inFlight.delete(ctl);
  }
  if (!resp.ok) {
    let code = "";
    try { code = (await resp.json()).error?.code || ""; } catch { /* not JSON */ }
    const fatal = [401, 402, 403].includes(resp.status) || code === "insufficient_quota_error";
    throw new VoiceError(friendly(resp.status, code), fatal ? "fatal" : "");
  }
  return resp.json();
}

/**
 * Speech to text with saaras:v4. mode "codemix" keeps English words in English and
 * Telugu in Telugu script ("టమాట 2 kg"), numbers as digits; "unknown" lets Sarvam
 * detect the language. Max 30 s per request (REST API), WAV preferred.
 */
export async function sarvamTranscribe(blob, language = "te-IN") {
  const form = new FormData();
  form.append("file", blob, "speech.wav");
  form.append("model", "saaras:v4");
  form.append("mode", "codemix");
  form.append("language_code", language);
  form.append("keyterms", JSON.stringify(keyterms()));
  const started = performance.now();
  const body = await sarvamFetch("/speech-to-text", { method: "POST", body: form });
  return { text: String(body.transcript || "").trim(), language: body.language_code || null,
           ms: Math.round(performance.now() - started) };
}

// ---------------------------------------------------------------- recording
// The microphone is read sample by sample (Web Audio) and packed as 16 kHz 16-bit
// WAV, the format Sarvam prefers: no dependence on which codecs a phone's
// MediaRecorder happens to support.

export const MAX_SECONDS = 28; // Sarvam REST limit is 30 s

export async function startCapture(onFrame) {
  if (!navigator.mediaDevices?.getUserMedia) throw new VoiceError("This phone's browser cannot record.", "none");
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
  } catch (e) {
    const denied = /denied|permission|notallowed/i.test(`${e?.name} ${e?.message}`);
    throw new VoiceError(denied ? "Microphone permission was refused." : "The microphone is busy or missing.", denied ? "perm" : "busy");
  }
  const Ctx = window.AudioContext || window.webkitAudioContext;
  const ctx = new Ctx();
  if (ctx.state === "suspended") { try { await ctx.resume(); } catch { /* resumes on next gesture */ } }
  const source = ctx.createMediaStreamSource(stream);
  const proc = ctx.createScriptProcessor(4096, 1, 1);
  const chunks = [];
  let length = 0;
  const maxLength = MAX_SECONDS * ctx.sampleRate;
  proc.onaudioprocess = (e) => {
    if (length >= maxLength) return;
    const data = e.inputBuffer.getChannelData(0);
    chunks.push(new Float32Array(data));
    length += data.length;
    let peak = 0;
    for (let i = 0; i < data.length; i += 4) { const v = Math.abs(data[i]); if (v > peak) peak = v; }
    onFrame?.(peak, length / ctx.sampleRate);
  };
  source.connect(proc);
  proc.connect(ctx.destination); // required for processing to run; the output stays silent
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    proc.onaudioprocess = null;
    try { proc.disconnect(); source.disconnect(); } catch { /* already */ }
    stream.getTracks().forEach((t) => t.stop());
    ctx.close().catch(() => {});
  };
  return {
    stop() { close(); return encodeWav(chunks, length, ctx.sampleRate); },
    cancel: close,
    seconds: () => length / ctx.sampleRate,
  };
}

/** Float32 chunks at `rate` -> 16 kHz mono 16-bit PCM WAV Blob. */
export function encodeWav(chunks, length, rate, target = 16000) {
  const ratio = rate / target;
  const outLength = Math.floor(length / ratio);
  const pcm = new Int16Array(outLength);
  // flatten lazily: walk chunks while averaging each output window
  let chunk = 0, offset = 0;
  const sampleAt = (i) => {
    while (chunk < chunks.length && i - offset >= chunks[chunk].length) { offset += chunks[chunk].length; chunk++; }
    return chunk < chunks.length ? chunks[chunk][i - offset] : 0;
  };
  for (let o = 0; o < outLength; o++) {
    const from = Math.floor(o * ratio), to = Math.max(from + 1, Math.floor((o + 1) * ratio));
    let sum = 0;
    for (let i = from; i < to; i++) sum += sampleAt(i);
    const v = Math.max(-1, Math.min(1, sum / (to - from)));
    pcm[o] = v < 0 ? v * 0x8000 : v * 0x7fff;
  }
  const buf = new ArrayBuffer(44 + pcm.byteLength);
  const dv = new DataView(buf);
  const str = (off, t) => { for (let i = 0; i < t.length; i++) dv.setUint8(off + i, t.charCodeAt(i)); };
  str(0, "RIFF"); dv.setUint32(4, 36 + pcm.byteLength, true); str(8, "WAVE");
  str(12, "fmt "); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, target, true); dv.setUint32(28, target * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  str(36, "data"); dv.setUint32(40, pcm.byteLength, true);
  new Int16Array(buf, 44).set(pcm);
  return new Blob([buf], { type: "audio/wav" });
}

const ttsCache = new Map();
export async function sarvamSpeak(text, lang, stillWanted = () => true) {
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
    }, 7000);
    const audio = body.audios?.[0];
    if (!audio) throw new VoiceError("The voice reply failed.");
    ttsCache.set(key, `data:audio/mpeg;base64,${audio}`);
    if (ttsCache.size > 20) ttsCache.delete(ttsCache.keys().next().value);
  }
  // the reply came back late and the shopkeeper is already talking: don't play it into the mic
  if (!stillWanted()) return null;
  const player = new Audio(ttsCache.get(key));
  await player.play();
  return player;
}

// ---------------------------------------------------------------- device speech

export function nativeRecognizer() {
  return isNative() ? plugin("SpeechRecognition") : null;
}

/** Android's recogniser: resolves with the best match ("" if nothing heard). */
// Android's recogniser reports errors as English text (plugin's getErrorText)
const NATIVE_ERRORS = [
  [/no match|no speech|didn't understand/i, "nomatch"],
  [/busy|client side/i, "busy"],
  [/network|server/i, "network"],
  [/permission/i, "perm"],
  [/audio/i, "busy"],
];

export async function nativeListen(lang) {
  const sr = nativeRecognizer();
  const { available } = await sr.available();
  if (!available) throw new VoiceError("This phone has no speech recogniser. Please type.", "none");
  const perm = await sr.checkPermissions();
  if (perm.speechRecognition !== "granted") {
    const asked = await sr.requestPermissions();
    if (asked.speechRecognition !== "granted") throw new VoiceError("Microphone permission was refused.", "perm");
  }
  try {
    const result = await sr.start({ language: lang === "te" ? "te-IN" : "en-IN", maxResults: 1,
                                    partialResults: false, popup: false });
    return (result.matches && result.matches[0]) || "";
  } catch (e) {
    const msg = String(e?.message || e);
    const code = (NATIVE_ERRORS.find(([re]) => re.test(msg)) || [null, ""])[1];
    throw new VoiceError(msg, code);
  }
}

export async function nativeStop() {
  try { await nativeRecognizer()?.stop(); } catch { /* not listening */ }
}

const voiceChecked = {};
/** Speaks with the phone's own voice. Throws VoiceError("voice") when the phone has
 *  no voice for the language (Telugu often needs a download). */
export async function deviceSpeak(text, lang) {
  const tts = isNative() ? plugin("TextToSpeech") : null;
  if (tts) {
    const code = lang === "te" ? "te-IN" : "en-IN";
    if (!(code in voiceChecked)) {
      try { voiceChecked[code] = (await tts.isLanguageSupported({ lang: code })).supported; }
      catch { voiceChecked[code] = true; } // engine still starting: try anyway
    }
    if (!voiceChecked[code]) throw new VoiceError("No voice installed for this language.", "voice");
    await tts.stop().catch(() => {});
    try {
      await tts.speak({ text, lang: code, rate: 1.0 });
    } catch (e) {
      // the engine binds a moment after the app starts: one retry
      if (!/not yet initialized|not available/i.test(String(e?.message || e))) throw e;
      await new Promise((r) => setTimeout(r, 700));
      await tts.speak({ text, lang: code, rate: 1.0 });
    }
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

export async function stopSpeaking() {
  if ("speechSynthesis" in window) speechSynthesis.cancel();
  try { await plugin("TextToSpeech")?.stop?.(); } catch { /* nothing playing */ }
}

/** Opens Android's screen for downloading text-to-speech voices. */
export async function installVoices() {
  try { await plugin("TextToSpeech")?.openInstall?.(); } catch { /* not offered */ }
}

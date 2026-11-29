// MandiMate Android app: the web app's screens, with billing on the phone
// (local-api.js) and voice from Sarvam or the phone itself (voice.js).
import { localApi, exportNotebook } from "./local-api.js";
import {
  VoiceError, deviceSpeak, isNative, nativeListen, nativeRecognizer, nativeStop,
  sarvamKey, sarvamReady, sarvamSpeak, sarvamTranscribe, setSarvamKey, stopSpeaking,
} from "./voice.js";

const $ = (sel) => document.querySelector(sel);
const state = {
  lang: localStorage.getItem("mm-lang") || "te",
  day: "today",
  listening: false,
  sttFailed: false,
  ttsFailed: false,
  voiceOn: localStorage.getItem("mm-voice") !== "0",
};
// ---------------------------------------------------------------- api (on the phone)
const api = localApi;

// ---------------------------------------------------------------- language
function applyLang() {
  document.documentElement.lang = state.lang;
  document.querySelectorAll("[data-te]").forEach((el) => {
    el.textContent = el.dataset[state.lang];
  });
  document.querySelectorAll(".lang button").forEach((b) =>
    b.setAttribute("aria-pressed", String(b.dataset.lang === state.lang)));
}
document.querySelectorAll(".lang button").forEach((b) =>
  b.addEventListener("click", () => {
    state.lang = b.dataset.lang;
    localStorage.setItem("mm-lang", state.lang);
    applyLang();
    refreshBill();
  }));

// ---------------------------------------------------------------- speaking back
// Sarvam's Telugu voice when online with a key; the phone's own voice otherwise.
let player = null;
async function speak(text, lang) {
  if (!text || !state.voiceOn) return;
  if (sarvamReady() && !state.ttsFailed) {
    try {
      player = await sarvamSpeak(text, lang);
      return;
    } catch (e) {
      state.ttsFailed = true; // keep selling: use the phone's voice from now on
      status(`${lang === "te" ? "ఫోన్ వాయిస్ వాడుతున్నాను" : "Using the phone's voice"}: ${e.message}`);
    }
  }
  try { await deviceSpeak(text, lang); } catch { /* no voice: the screen shows everything */ }
}

function status(text) {
  const el = $("#engine");
  if (el) el.textContent = text;
}

// ---------------------------------------------------------------- rendering
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  Object.assign(node, props);
  for (const c of children) node.append(c instanceof Node ? c : document.createTextNode(c));
  return node;
}

function renderBill(bill) {
  const tbody = $("#lines tbody");
  tbody.replaceChildren();
  const has = bill && bill.lines && bill.lines.length;
  $("#empty").hidden = Boolean(has);
  $("#lines").hidden = !has;
  $("#totals").hidden = !has;
  $("#bill .warn")?.remove();
  if (!has) return;
  bill.lines.forEach((line, i) => {
    const name = el("td", {}, state.lang === "te" ? line.telugu : line.english,
      el("span", { className: "en" }, state.lang === "te" ? line.english : line.telugu));
    const rate = el("td", {}, line.rate_label);
    if (line.rate_source === "memory") {
      rate.append(el("br"), el("span", { className: "badge" },
        state.lang === "te" ? "గుర్తున్న ధర" : "remembered"));
    }
    const edit = el("button", { className: "rowbtn", type: "button", title: "Edit" }, "✎");
    edit.setAttribute("aria-label", `Edit ${line.english}`);
    edit.addEventListener("click", () => editLine(i, line));
    const del = el("button", { className: "rowbtn", type: "button", title: "Remove" }, "×");
    del.setAttribute("aria-label", `Remove ${line.english}`);
    del.addEventListener("click", async () => {
      const r = await api(`/api/bill/lines/${i}`, { method: "DELETE" });
      renderBill(r.bill);
    });
    tbody.append(el("tr", {}, name, el("td", {}, line.qty_label), rate,
      el("td", { className: "num" }, `₹${line.amount}`), el("td", { className: "actions" }, edit, del)));
  });
  $("#payable").textContent = `₹${bill.payable}`;
  const ro = Number(bill.round_off);
  $("#roundoff").textContent = ro ? `${ro > 0 ? "+" : ""}${bill.round_off} (₹${bill.total})` : "0";
  for (const w of bill.warnings || []) $("#totals").before(el("p", { className: "warn" }, `⚠ ${w}`));
}

async function editLine(i, line) {
  const qty = prompt(`${line.english}: quantity (${line.unit})`, line.qty);
  if (qty === null) return;
  const rate = prompt(`${line.english}: rate (₹ per ${line.unit === "g" ? "kg" : line.unit})`, line.rate);
  if (rate === null) return;
  try {
    const r = await api(`/api/bill/lines/${i}`, { method: "PATCH", body: JSON.stringify({ qty, rate }) });
    renderBill(r.bill);
  } catch (e) {
    showReply(e.message, false);
  }
}

function showReply(text, ok = true) {
  const box = $("#reply");
  box.hidden = !text;
  box.textContent = text;
  box.classList.toggle("bad", !ok);
}

function showNotes(notes) {
  const ul = $("#notes");
  ul.replaceChildren(...(notes || []).map((n) => el("li", {}, n)));
  ul.hidden = !notes || !notes.length;
}

async function send(text) {
  text = text.trim();
  if (!text) return;
  $("#heard").textContent = `“${text}”`;
  try {
    const r = await api("/api/command", { method: "POST", body: JSON.stringify({ text }) });
    handleResult(r);
  } catch (e) {
    showReply(e.message, false);
  }
}

function handleResult(r) {
  const text = state.lang === "te" ? r.reply.te : r.reply.en;
  showReply(text, r.ok);
  showNotes(r.notes);
  renderBill(r.intent === "confirm" && r.ok ? null : r.bill);
  speak(r.speak ? r.speak[state.lang] : text, state.lang);
  if (r.intent === "query") {
    selectTab("notebook");
    state.day = r.query && r.query.day !== todayIso() ? "yesterday" : "today";
    loadNotebook();
  }
}

const todayIso = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);

async function refreshBill() {
  try {
    const r = await api("/api/bill");
    renderBill(r.bill);
  } catch (e) { /* first load before the server is up */ }
}

// ---------------------------------------------------------------- confirm / clear
document.querySelectorAll("[data-pay]").forEach((b) =>
  b.addEventListener("click", async () => {
    try {
      const r = await api("/api/bill/confirm", {
        method: "POST", body: JSON.stringify({ payment_mode: b.dataset.pay }),
      });
      handleResult(r);
    } catch (e) {
      showReply(e.message, false);
    }
  }));
$("#clear").addEventListener("click", async () => handleResult(await api("/api/bill/cancel", { method: "POST" })));

// ---------------------------------------------------------------- typed input + chips
$("#typed").addEventListener("submit", (e) => {
  e.preventDefault();
  send($("#text").value);
  $("#text").value = "";
});
document.querySelectorAll(".chip").forEach((c) => c.addEventListener("click", () => send(c.textContent)));

// ---------------------------------------------------------------- voice
// Sarvam records a clip and stops on silence; without a key, offline, or after a
// failure, the phone's own recogniser listens instead. Typing always works.
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
let recognizer = null;
let recorder = null;
let stopTimer = null;

const useSarvamStt = () => sarvamReady() && !state.sttFailed && "MediaRecorder" in window;

async function startListening() {
  if (useSarvamStt()) return startRecording();
  if (nativeRecognizer()) return startNative();
  if (Recognition) return startBrowserRecognition();
  showReply(state.lang === "te" ? "ఈ ఫోన్‌లో మైక్ పని చేయదు. టైప్ చేయండి." :
    "Speech is not available on this phone. Please type.", false);
}

async function startNative() {
  setListening(true);
  status(state.lang === "te" ? "ఫోన్ వినికిడి" : "Phone speech recognition");
  try {
    const heard = await nativeListen(state.lang);
    setListening(false);
    if (heard.trim()) send(heard);
    else showReply(state.lang === "te" ? "ఏమీ వినిపించలేదు. మళ్ళీ చెప్పండి." : "I heard nothing. Please say it again.", false);
  } catch (e) {
    setListening(false);
    showReply(e instanceof VoiceError ? e.message : `Mic: ${e.message || e}`, false);
  }
}

function startBrowserRecognition() {
  recognizer = new Recognition();
  recognizer.lang = state.lang === "te" ? "te-IN" : "en-IN";
  recognizer.interimResults = true;
  recognizer.maxAlternatives = 1;
  let finalText = "";
  recognizer.onresult = (ev) => {
    let interim = "";
    for (let i = ev.resultIndex; i < ev.results.length; i++) {
      const t = ev.results[i][0].transcript;
      if (ev.results[i].isFinal) finalText += t + " "; else interim += t;
    }
    $("#heard").textContent = finalText + interim;
  };
  recognizer.onerror = (ev) => showReply(`Mic: ${ev.error}`, false);
  recognizer.onend = () => { setListening(false); if (finalText.trim()) send(finalText); };
  recognizer.start();
  status(state.lang === "te" ? "బ్రౌజర్ వినికిడి" : "Browser speech recognition");
  setListening(true);
}

async function startRecording() {
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
  } catch (e) {
    showReply(state.lang === "te" ? "మైక్ అనుమతి లేదు. టైప్ చేయండి." : "Microphone blocked. Please type.", false);
    return;
  }
  const chunks = [];
  recorder = new MediaRecorder(stream);
  recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  recorder.onstop = async () => {
    stream.getTracks().forEach((t) => t.stop());
    clearTimeout(stopTimer);
    setListening(false);
    const blob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
    if (blob.size < 1000) return; // a tap with no speech
    await transcribeClip(blob);
  };
  recorder.start();
  setListening(true);
  stopTimer = setTimeout(stopListening, 25000); // Sarvam's REST API takes clips under 30 s
  stopOnSilence(stream);
}

// Stop ~1.2 s after the vendor stops talking, once they have said something.
function stopOnSilence(stream) {
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const analyser = ctx.createAnalyser();
  ctx.createMediaStreamSource(stream).connect(analyser);
  const buf = new Uint8Array(analyser.fftSize);
  let spoke = false;
  let quietSince = performance.now();
  const tick = () => {
    if (!state.listening) { ctx.close(); return; }
    analyser.getByteTimeDomainData(buf);
    let peak = 0;
    for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
    const now = performance.now();
    if (peak > 18) { spoke = true; quietSince = now; }
    if (spoke && now - quietSince > 1200) { stopListening(); ctx.close(); return; }
    requestAnimationFrame(tick);
  };
  tick();
}

async function transcribeClip(blob) {
  $("#heard").textContent = state.lang === "te" ? "వింటున్నాను…" : "Listening…";
  try {
    const heard = await sarvamTranscribe(blob, state.lang === "te" ? "te-IN" : "en-IN");
    status(`sarvam · ${heard.ms} ms`);
    if (heard.text) send(heard.text);
    else showReply(state.lang === "te" ? "ఏమీ వినిపించలేదు. మళ్ళీ చెప్పండి." : "I heard nothing. Please say it again.", false);
  } catch (e) {
    // keep the stall working: use the phone's own recogniser for the rest of the session
    state.sttFailed = true;
    showReply(`${e.message} ${state.lang === "te" ? "ఫోన్ వినికిడికి మారాను; మళ్ళీ నొక్కండి." :
      "Switched to the phone's speech recognition; tap the mic again."}`, false);
    refreshEngines();
  }
}

function stopListening() {
  if (recognizer) { recognizer.stop(); recognizer = null; }
  if (nativeRecognizer()) nativeStop();
  if (recorder && recorder.state !== "inactive") recorder.stop();
  setListening(false);
}

function setListening(on) {
  state.listening = on;
  $("#mic").classList.toggle("listening", on);
  $("#mic").setAttribute("aria-pressed", String(on));
  $("#mic-label").textContent = on ? (state.lang === "te" ? "ఆపు" : "Stop") : $("#mic-label").dataset[state.lang];
}

$("#mic").addEventListener("click", () => (state.listening ? stopListening() : startListening()));

$("#voice-toggle").addEventListener("click", () => {
  state.voiceOn = !state.voiceOn;
  localStorage.setItem("mm-voice", state.voiceOn ? "1" : "0");
  $("#voice-toggle").setAttribute("aria-pressed", String(state.voiceOn));
  if (!state.voiceOn) { player?.pause(); stopSpeaking(); }
});

function refreshEngines() {
  const te = state.lang === "te";
  const online = navigator.onLine !== false;
  const stt = useSarvamStt() ? "Sarvam" : nativeRecognizer() ? (te ? "ఫోన్" : "phone") : Recognition ? (te ? "బ్రౌజర్" : "browser") : "—";
  const tts = sarvamReady() && !state.ttsFailed ? "Sarvam" : (te ? "ఫోన్" : "phone");
  status(`${online ? "●" : "○"} ${te ? (online ? "ఆన్‌లైన్" : "ఆఫ్‌లైన్") : (online ? "online" : "offline")} · ${te ? "వినికిడి" : "Speech"}: ${stt} · ${te ? "వాయిస్" : "Voice"}: ${tts}`);
}
window.addEventListener("online", refreshEngines);
window.addEventListener("offline", refreshEngines);

// ---------------------------------------------------------------- tabs
function selectTab(name) {
  document.querySelectorAll('[role="tab"]').forEach((t) => {
    const on = t.id === `tab-${name}`;
    t.setAttribute("aria-selected", String(on));
    t.tabIndex = on ? 0 : -1;
    $(`#${t.getAttribute("aria-controls")}`).hidden = !on;
  });
  if (name === "notebook") loadNotebook();
  if (name === "prices") loadPrices();
  if (name === "settings") loadSettings();
}
document.querySelectorAll('[role="tab"]').forEach((t, i, all) => {
  t.addEventListener("click", () => selectTab(t.id.slice(4)));
  t.addEventListener("keydown", (e) => {
    const dir = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!dir) return;
    const next = all[(i + dir + all.length) % all.length];
    next.focus();
    selectTab(next.id.slice(4));
  });
});

// ---------------------------------------------------------------- notebook
document.querySelectorAll("[data-day]").forEach((b) =>
  b.addEventListener("click", () => { state.day = b.dataset.day; loadNotebook(); }));

const PAY = { te: { cash: "నగదు", upi: "యూపీఐ", credit: "అప్పు" }, en: { cash: "Cash", upi: "UPI", credit: "Credit" } };
const payLabel = (mode) => PAY[state.lang][mode] || mode;

async function loadNotebook() {
  document.querySelectorAll("[data-day]").forEach((b) =>
    b.setAttribute("aria-pressed", String(b.dataset.day === state.day)));
  const s = await api(state.day === "today" ? "/api/sales" : "/api/sales/yesterday");
  const te = state.lang === "te";
  const box = $("#summary");
  box.replaceChildren();
  const head = el("div", { className: "card" },
    el("h3", {}, te ? `${s.bills} ${s.bills === 1 ? "బిల్లు" : "బిల్లులు"}` : `${s.bills} bill${s.bills === 1 ? "" : "s"}`),
    el("p", { className: "big" }, `₹${s.total}`),
    el("p", {}, Object.entries(s.by_payment).map(([k, v]) => `${payLabel(k)}: ₹${v}`).join(" · ") || "—"));
  box.append(head);
  const items = Object.values(s.items);
  if (items.length) {
    const list = el("div", { className: "card" }, el("h3", {}, te ? "కూరగాయల వారీగా" : "By vegetable"));
    for (const it of items) {
      list.append(el("div", { className: "payable" },
        el("span", {}, `${te ? it.telugu : it.english} · ${it.qty_label}`), el("strong", {}, `₹${it.amount}`)));
    }
    box.append(list);
  }
  for (const b of s.list) {
    const card = el("div", { className: "card" },
      el("h3", {}, `#${b.id} · ${b.time} · ${payLabel(b.payment_mode)}`),
      el("p", {}, b.bill.lines.map((l) => `${te ? l.telugu : l.english} ${l.qty_label} ₹${l.amount}`).join(", ")),
      el("strong", {}, `₹${b.payable}`));
    box.append(card);
  }
}

async function loadPrices() {
  const p = await api("/api/prices");
  const ul = $("#prices");
  ul.replaceChildren(...Object.entries(p).map(([item, v]) =>
    el("li", {}, el("span", {}, state.lang === "te" ? v.telugu : v.english), el("strong", {}, v.rate_label))));
  if (!ul.children.length) ul.append(el("li", {}, state.lang === "te" ? "ఇంకా ధరలు లేవు" : "No prices yet"));
}

// ---------------------------------------------------------------- settings
function loadSettings() {
  const key = sarvamKey();
  $("#sarvam-key").value = "";
  $("#sarvam-key").placeholder = key ? `•••• ${key.slice(-4)}` : "sk_…";
  $("#key-state").textContent = key
    ? (state.lang === "te" ? "కీ సేవ్ అయ్యింది (ఈ ఫోన్‌లో మాత్రమే)." : "Key saved (on this phone only).")
    : (state.lang === "te" ? "కీ లేదు: ఫోన్ వినికిడి, వాయిస్ వాడతాను." : "No key: the phone's own speech and voice are used.");
}

$("#key-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const value = $("#sarvam-key").value.trim();
  if (value) setSarvamKey(value);
  state.sttFailed = false;
  state.ttsFailed = false;
  loadSettings();
  refreshEngines();
});
$("#key-clear").addEventListener("click", () => { setSarvamKey(""); loadSettings(); refreshEngines(); });
$("#key-test").addEventListener("click", async () => {
  state.ttsFailed = false;
  try {
    await sarvamSpeak(state.lang === "te" ? "నమస్తే, మండీమేట్ సిద్ధంగా ఉంది." : "MandiMate is ready.", state.lang);
    $("#key-state").textContent = state.lang === "te" ? "Sarvam పని చేస్తోంది ✓" : "Sarvam works ✓";
  } catch (e) {
    $("#key-state").textContent = e.message;
  }
});
$("#backup").addEventListener("click", async () => {
  const data = exportNotebook();
  const box = $("#backup-text");
  box.hidden = false;
  box.value = data;
  box.select();
  try {
    await navigator.clipboard.writeText(data);
    $("#backup-state").textContent = state.lang === "te" ? "కాపీ అయ్యింది." : "Copied to the clipboard.";
  } catch {
    $("#backup-state").textContent = state.lang === "te" ? "పైన ఉన్న టెక్స్ట్‌ను కాపీ చేసుకోండి." : "Copy the text above.";
  }
});

applyLang();
$("#voice-toggle").setAttribute("aria-pressed", String(state.voiceOn));
refreshEngines();
refreshBill();
if (isNative()) document.body.classList.add("native");

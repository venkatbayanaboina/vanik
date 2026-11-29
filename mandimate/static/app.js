// MandiMate web app: voice in, bill out. No framework, no build step.
"use strict";

const $ = (sel) => document.querySelector(sel);
const state = { lang: localStorage.getItem("mm-lang") || "te", day: "today", listening: false };
const VENDOR = "demo";

// ---------------------------------------------------------------- api
async function api(path, options = {}) {
  const resp = await fetch(path, {
    ...options,
    headers: { "content-type": "application/json", "x-vendor-id": VENDOR, ...(options.headers || {}) },
  });
  const body = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(body.detail || resp.statusText);
  return body;
}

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
function speak(text, lang) {
  if (!("speechSynthesis" in window) || !text) return;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = lang === "te" ? "te-IN" : "en-IN";
  const voice = speechSynthesis.getVoices().find((v) => v.lang === u.lang);
  if (voice) u.voice = voice;
  speechSynthesis.cancel();
  speechSynthesis.speak(u);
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
  speak(text, state.lang);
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
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
let recognizer = null;
let recorder = null;

async function startListening() {
  if (Recognition) {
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
    setListening(true);
    return;
  }
  // no browser recognition: record and let the server transcribe (if configured)
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const chunks = [];
    recorder = new MediaRecorder(stream);
    recorder.ondataavailable = (e) => chunks.push(e.data);
    recorder.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      const form = new FormData();
      form.append("audio", new Blob(chunks, { type: recorder.mimeType }), "speech.webm");
      const resp = await fetch("/api/transcribe", { method: "POST", body: form, headers: { "x-vendor-id": VENDOR } });
      const body = await resp.json();
      if (!resp.ok) { showReply(body.detail, false); return; }
      $("#heard").textContent = `“${body.transcript}”`;
      if (body.result) handleResult(body.result);
    };
    recorder.start();
    setListening(true);
  } catch (e) {
    showReply(state.lang === "te" ? "మైక్ అందుబాటులో లేదు. టైప్ చేయండి." : "Microphone unavailable. Please type.", false);
  }
}

function stopListening() {
  if (recognizer) recognizer.stop();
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
    el("li", {}, el("span", {}, item.replace("_", " ")), el("strong", {}, v.rate_label))));
  if (!ul.children.length) ul.append(el("li", {}, state.lang === "te" ? "ఇంకా ధరలు లేవు" : "No prices yet"));
}

applyLang();
refreshBill();

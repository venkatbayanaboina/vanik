// MandiMate screens. Billing runs on the phone (local-api.js); voice comes from
// Sarvam or the phone itself (voice.js). Visual language: few words, big numbers,
// a picture for every vegetable, motion that confirms what happened.
import { exportNotebook, localApi, previewLine } from "./local-api.js";
import {
  VoiceError, deviceSpeak, isNative, nativeListen, nativeRecognizer, nativeStop,
  sarvamKey, sarvamReady, sarvamSpeak, sarvamTranscribe, setSarvamKey, stopSpeaking,
} from "./voice.js";
import V from "./core/vocab.js";

const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const api = localApi;
const saved = (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const keep = (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } };

const state = {
  lang: saved("mm-lang", "te"),
  view: "bill",
  day: "today",
  listening: false,
  sttFailed: false,
  ttsFailed: false,
  voiceOn: saved("mm-voice", "1") !== "0",
  prevKeys: new Set(),
  prevAmounts: {},
  totals: { bill: 0, book: 0 },
};
const T = (te, en) => (state.lang === "te" ? te : en);
const vibrate = (ms) => { try { navigator.vibrate?.(ms); } catch { /* unsupported */ } };

// ---------------------------------------------------------------- vegetable art
// Emoji only where they render on Android 11+ (Unicode <= 13); others get a tinted
// tile with their Telugu initial.
const ART = {
  tomato: ["🍅", 4], onion: ["🧅", 330], potato: ["🥔", 35], brinjal: ["🍆", 280],
  green_chilli: ["🌶️", 130], carrot: ["🥕", 25], cabbage: ["🥬", 120], cauliflower: ["🥦", 110],
  cucumber: ["🥒", 115], raw_banana: ["🍌", 55], garlic: ["🧄", 45], lemon: ["🍋", 55],
  coriander: ["🌿", 125], curry_leaves: ["🌿", 140], mint: ["🌱", 150], spinach: ["🥬", 135],
  coconut: ["🥥", 30], sweet_corn: ["🌽", 50],
  okra: [null, 100], beans: [null, 120], beetroot: [null, 330], capsicum: [null, 105],
  bottle_gourd: [null, 95], ridge_gourd: [null, 90], bitter_gourd: [null, 85], drumstick: [null, 75],
  ginger: [null, 38],
};
const ITEMS = Object.fromEntries(V.items.map((i) => [i.key, i]));
function tile(item, extra = "") {
  const [emoji, hue] = ART[item] || [null, 210];
  const el = document.createElement("div");
  el.className = `tile ${emoji ? "" : "letter"} ${extra}`.trim();
  // one soft tint for every tile; letter tiles carry the colour in the letter itself
  el.style.setProperty("--tile", `linear-gradient(145deg, hsla(${hue},70%,55%,.22), hsla(${hue},70%,45%,.08))`);
  if (!emoji) el.style.color = `hsl(${hue},55%,${matchMedia("(prefers-color-scheme: light)").matches ? 36 : 68}%)`;
  el.textContent = emoji || [...(ITEMS[item]?.telugu || item)][0];
  el.setAttribute("aria-hidden", "true");
  return el;
}
const nameOf = (line) => (state.lang === "te" ? line.telugu : line.english);

// ---------------------------------------------------------------- tiny DOM helper
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== "style") el[k] = v;
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : String(kid));
  return el;
}
const icon = (id, cls = "") => {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  if (cls) svg.setAttribute("class", cls);
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `#${id}`);
  svg.append(use);
  return svg;
};

// ---------------------------------------------------------------- numbers
const fmt = (v) => Number(v).toLocaleString("en-IN", { maximumFractionDigits: 2 });
function countTo(el, key, target) {
  const from = state.totals[key];
  const to = Number(target);
  state.totals[key] = to;
  if (from === to || matchMedia("(prefers-reduced-motion: reduce)").matches) { el.textContent = fmt(target); return; }
  const start = performance.now();
  const dur = 650;
  const step = (now) => {
    const t = Math.min(1, (now - start) / dur);
    const e = 1 - Math.pow(1 - t, 4);
    el.textContent = t < 1 ? fmt(Math.round(from + (to - from) * e)) : fmt(target);
    if (t < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
  const wrap = el.closest(".amount-xl");
  wrap?.classList.remove("bump");
  void wrap?.offsetWidth;
  wrap?.classList.add("bump");
}

// ---------------------------------------------------------------- language
function applyLang() {
  document.documentElement.lang = state.lang;
  $$("[data-te]").forEach((el) => { el.textContent = el.dataset[state.lang]; });
  $$(".seg [data-lang]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.lang === state.lang)));
  refreshNet();
}
$$(".seg [data-lang]").forEach((b) => b.addEventListener("click", () => {
  state.lang = b.dataset.lang;
  keep("mm-lang", state.lang);
  applyLang();
  refreshBill();
  if (state.view === "book") loadNotebook();
  if (state.view === "prices") loadPrices();
}));

// ---------------------------------------------------------------- toast
let toastTimer = null;
function toast(text, ok = true, ms = 2600) {
  if (!text) return;
  const el = $("#toast");
  $("#toast-text").textContent = text;
  el.classList.toggle("bad", !ok);
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), ok ? ms : ms + 1800);
}

// ---------------------------------------------------------------- bill
function renderBill(bill) {
  const lines = bill?.lines || [];
  const list = $("#lines");
  const keys = new Set(lines.map((l) => l.item));
  $("#empty").hidden = lines.length > 0;
  $("#view-bill").classList.toggle("is-empty", lines.length === 0);
  $("#pay").hidden = lines.length === 0 || state.view !== "bill";
  list.replaceChildren(...lines.map((line, i) => lineCard(line, i)));
  countTo($("#total"), "bill", bill ? bill.payable : 0);
  const ro = Number(bill?.round_off || 0);
  $("#hero-sub").textContent = !lines.length ? "" : [
    T(`${lines.length} వస్తువులు`, `${lines.length} item${lines.length === 1 ? "" : "s"}`),
    ro ? `₹${bill.total} → ₹${bill.payable}` : "",
  ].filter(Boolean).join("  ·  ");
  $("#warnings").replaceChildren(...(bill?.warnings || []).map((w) =>
    h("p", { class: "warn" }, icon("i-info", "memo"), w)));
  state.prevKeys = keys;
  state.prevAmounts = Object.fromEntries(lines.map((l) => [l.item, l.amount]));
}

function lineCard(line, i) {
  const isNew = !state.prevKeys.has(line.item);
  const changed = !isNew && state.prevAmounts[line.item] !== line.amount;
  const meta = h("div", { class: "line-meta" },
    line.rate_source === "memory" ? icon("i-memory", "memo") : null,
    `${line.qty_label}  ·  ${line.rate_label}`);
  const body = h("div", { class: "line-body" },
    tile(line.item),
    h("div", { class: "line-main" }, h("div", { class: "line-name" }, nameOf(line)), meta),
    h("div", { class: "line-amount" }, `₹${fmt(line.amount)}`));
  const li = h("li", { class: `line ${isNew ? "enter" : ""} ${changed ? "flash" : ""}`.trim() },
    h("div", { class: "del-bg", "aria-hidden": "true" }, icon("i-trash")), body);
  li.style.animationDelay = isNew ? `${Math.min(i, 5) * 60}ms` : "0ms";
  swipeable(li, body, () => removeLine(i, li), () => openEditor(i, line));
  body.setAttribute("role", "button");
  body.setAttribute("tabindex", "0");
  body.setAttribute("aria-label", `${line.english} ${line.qty_label} ₹${line.amount}`);
  body.addEventListener("keydown", (e) => { if (e.key === "Enter") openEditor(i, line); });
  return li;
}

// swipe left to delete, tap to edit
function swipeable(li, body, onDelete, onTap) {
  let x0 = 0, y0 = 0, dx = 0, active = false, horizontal = null;
  body.addEventListener("pointerdown", (e) => {
    active = true; horizontal = null; dx = 0; x0 = e.clientX; y0 = e.clientY;
    body.style.transition = "none";
  });
  body.addEventListener("pointermove", (e) => {
    if (!active) return;
    const mx = e.clientX - x0, my = e.clientY - y0;
    if (horizontal === null && Math.hypot(mx, my) > 8) horizontal = Math.abs(mx) > Math.abs(my);
    if (horizontal) {
      li.classList.add("swiping");
      dx = Math.min(0, mx);
      body.style.transform = `translateX(${dx}px)`;
      body.setPointerCapture?.(e.pointerId);
    }
  });
  const end = () => {
    if (!active) return;
    active = false;
    body.style.transition = "";
    if (horizontal && dx < -96) { body.style.transform = "translateX(-100%)"; vibrate(12); onDelete(); return; }
    body.style.transform = "";
    setTimeout(() => li.classList.remove("swiping"), 350);
    if (horizontal === null) onTap();
  };
  body.addEventListener("pointerup", end);
  body.addEventListener("pointercancel", () => { active = false; body.style.transform = ""; });
}

async function removeLine(i, li) {
  li.classList.add("leave");
  await new Promise((r) => setTimeout(r, 300));
  const r = await api(`/api/bill/lines/${i}`, { method: "DELETE" });
  renderBill(r.bill);
}

async function refreshBill() {
  const r = await api("/api/bill");
  renderBill(r.bill);
}

// ---------------------------------------------------------------- talking to the engine
async function send(text) {
  text = String(text || "").trim();
  if (!text) return;
  showHeard(text);
  try {
    handleResult(await api("/api/command", { method: "POST", body: JSON.stringify({ text }) }));
  } catch (e) {
    toast(e.message, false);
  }
}

function showHeard(text, live = false) {
  const el = $("#heard");
  el.classList.toggle("live", live);
  el.replaceChildren(live ? text : h("q", {}, text));
}

function handleResult(r) {
  const text = state.lang === "te" ? r.reply.te : r.reply.en;
  const speakText = r.speak ? r.speak[state.lang] : text;
  if (r.intent === "confirm" && r.ok) {
    celebrate(r.bill?.payable, r.saved_bill_id);
    renderBill(null);
  } else {
    renderBill(r.bill);
    // the screen already shows the bill: only surface questions, notes and problems
    const ask = (r.awaiting_rate || []).length || !r.ok || r.intent === "query" || r.intent === "cancel";
    if (ask) toast(text, r.ok);
    else if (r.notes?.length) toast(r.notes[0], true);
  }
  speak(speakText, state.lang);
  if (r.intent === "query" && r.ok) {
    state.day = r.query && r.query.day < todayIso() ? "yesterday" : "today";
    go("book");
  }
}
const todayIso = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);

// ---------------------------------------------------------------- pay + celebrate
$$("[data-pay]").forEach((b) => b.addEventListener("click", async () => {
  try {
    handleResult(await api("/api/bill/confirm", { method: "POST", body: JSON.stringify({ payment_mode: b.dataset.pay }) }));
  } catch (e) {
    toast(e.message, false);
  }
}));
$("#clear").addEventListener("click", async () => {
  vibrate(10);
  const r = await api("/api/bill/cancel", { method: "POST" });
  renderBill(null);
  toast(state.lang === "te" ? r.reply.te : r.reply.en);
});

const PAY = { cash: ["నగదు", "Cash"], upi: ["UPI", "UPI"], credit: ["అప్పు", "Credit"] };
function celebrate(amount, id) {
  const lastPay = $("#success");
  $("#success-amt").textContent = `₹${fmt(amount || 0)}`;
  $("#success-how").textContent = T(`బిల్లు ${id} సేవ్ అయ్యింది`, `Bill ${id} saved`);
  lastPay.hidden = false;
  // re-trigger the drawing animation
  $$("#success circle, #success path").forEach((p) => { p.style.animation = "none"; void p.getBoundingClientRect(); p.style.animation = ""; });
  vibrate([12, 40, 18]);
  setTimeout(() => { lastPay.hidden = true; }, 1500);
}
$("#success").addEventListener("click", () => { $("#success").hidden = true; });

// ---------------------------------------------------------------- sheets
let sheetClose = null;
function openSheet(title, ...content) {
  const wrap = $("#sheet");
  $("#sheet-body").replaceChildren(h("h3", { id: "sheet-title", class: content[0]?.classList?.contains("editor-head") ? "sr" : "" }, title), ...content);
  wrap.hidden = false;
  requestAnimationFrame(() => wrap.classList.add("open"));
  const close = () => {
    wrap.classList.remove("open");
    setTimeout(() => { wrap.hidden = true; }, 380);
    document.removeEventListener("keydown", onKey);
    sheetClose = null;
  };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  document.addEventListener("keydown", onKey);
  sheetClose = close;
  setTimeout(() => $("#sheet-body input")?.focus(), 420);
  return close;
}
$("#sheet").addEventListener("click", (e) => { if (e.target.dataset.close !== undefined) sheetClose?.(); });

const STEP = { kg: 0.25, g: 50, piece: 1, dozen: 0.5, bunch: 1 };
const UNIT = { kg: ["కిలో", "kg"], g: ["గ్రా", "g"], piece: ["", ""], dozen: ["డజను", "dozen"], bunch: ["కట్ట", "bunch"] };

function openEditor(i, line) {
  let qty = Number(line.qty);
  const step = STEP[line.unit] || 1;
  const valEl = h("span", {});
  const unitEl = h("small", {}, T(UNIT[line.unit][0], UNIT[line.unit][1]));
  const rateInput = h("input", { type: "text", inputMode: "decimal", value: line.rate, "aria-label": "Rate" });
  const amountEl = h("strong", {}, `₹${fmt(line.amount)}`);
  const per = line.rate_unit === "kg" || line.rate_unit === "g" ? "kg" : line.rate_unit;
  const perLabel = line.rate_per_qty && line.rate_per_qty !== "1" ? `/ ${line.rate_per_qty} ${per}` : `/ ${per}`;
  const update = () => {
    valEl.textContent = fmt(qty);
    const amount = previewLine(i, qty, rateInput.value || "0");
    amountEl.textContent = amount === null ? "—" : `₹${fmt(amount)}`;
  };
  const bump = (d) => { qty = Math.max(step, Math.round((qty + d) * 1000) / 1000); vibrate(5); update(); };
  rateInput.addEventListener("input", update);
  const close = openSheet(nameOf(line),
    h("div", { class: "editor-head" }, tile(line.item), h("div", {}, h("div", { class: "line-name" }, nameOf(line)),
      h("div", { class: "line-meta" }, state.lang === "te" ? line.english : line.telugu))),
    h("div", { class: "stepper" },
      h("button", { type: "button", "aria-label": "Less", onclick: () => bump(-step) }, "−"),
      h("div", { class: "val" }, valEl, unitEl),
      h("button", { type: "button", "aria-label": "More", onclick: () => bump(step) }, "+")),
    h("div", { class: "field" }, h("label", {}, T("ధర", "Rate")), h("span", {}, "₹"), rateInput, h("span", { class: "unit" }, perLabel)),
    h("div", { class: "preview" }, h("span", {}, T("మొత్తం", "Amount")), amountEl),
    h("button", { type: "button", class: "btn primary", onclick: async () => {
      try {
        const r = await api(`/api/bill/lines/${i}`, { method: "PATCH", body: JSON.stringify({ qty: String(qty), rate: rateInput.value }) });
        close();
        renderBill(r.bill);
      } catch (e) { toast(e.message, false); }
    } }, T("సరే", "Done")),
    h("button", { type: "button", class: "btn danger", onclick: async () => {
      close();
      const li = $$("#lines .line")[i];
      if (li) await removeLine(i, li);
    } }, icon("i-trash"), T("తీసేయి", "Remove")));
  update();
}

// typing
$("#open-keys").addEventListener("click", () => {
  const input = h("input", { type: "text", placeholder: T("టమాట 2 కిలో, కిలో 40", "tomato 2 kg at 40"), enterKeyHint: "send", "aria-label": "Order" });
  const submit = () => { const t = input.value; close(); send(t); };
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") submit(); });
  const examples = [
    "టమాట రెండు కిలోలు కిలో 40, ఉల్లిపాయ ఒక కిలో 35, బంగాళదుంప అర కిలో 30",
    "టమాట ఒకటిన్నర కిలో చెయ్యి",
    "ఈరోజు ఎంత అమ్మాను",
  ];
  const close = openSheet(T("టైప్ చేయండి", "Type the order"),
    h("div", { class: "type-row" }, input,
      h("button", { type: "button", class: "btn primary", "aria-label": "Send", onclick: submit }, icon("i-send"))),
    h("div", { class: "try" }, examples.map((ex) =>
      h("button", { type: "button", onclick: () => { close(); send(ex); } }, ex))));
});

// settings
$("#open-settings").addEventListener("click", () => {
  const key = sarvamKey();
  const keyInput = h("input", { type: "password", placeholder: key ? `•••• ${key.slice(-4)}` : "Sarvam API key", spellcheck: false, "aria-label": "Sarvam API key" });
  const status = h("p", { class: "status-line", "aria-live": "polite" });
  const voiceSwitch = h("button", { type: "button", class: "switch", role: "switch", "aria-checked": String(state.voiceOn), "aria-label": "Speak replies",
    onclick: () => {
      state.voiceOn = !state.voiceOn;
      keep("mm-voice", state.voiceOn ? "1" : "0");
      voiceSwitch.setAttribute("aria-checked", String(state.voiceOn));
      if (!state.voiceOn) stopSpeaking();
    } });
  const backup = h("textarea", { class: "backup", rows: 5, readOnly: true, hidden: true, "aria-label": "Backup" });
  openSheet(T("సెట్టింగ్స్", "Settings"),
    h("p", { class: "sub" }, T("బిల్లింగ్ ఇంటర్నెట్ లేకుండా పనిచేస్తుంది.", "Billing works without internet.")),
    h("div", { class: "set-group" },
      h("div", { class: "set-row" }, h("span", {}, T("జవాబు వినిపించు", "Speak replies")), voiceSwitch)),
    h("div", { class: "set-group" },
      h("div", { class: "set-row" }, h("span", {}, "Sarvam"), h("span", { class: "pill" }, key ? "✓" : T("ఐచ్ఛికం", "optional"))),
      h("div", { class: "type-row", style: "padding-bottom:12px" }, keyInput,
        h("button", { type: "button", class: "btn primary", "aria-label": "Save key", onclick: () => {
          if (keyInput.value.trim()) setSarvamKey(keyInput.value);
          state.sttFailed = false; state.ttsFailed = false;
          keyInput.value = ""; keyInput.placeholder = `•••• ${sarvamKey().slice(-4)}`;
          status.textContent = T("సేవ్ అయ్యింది", "Saved");
          refreshNet();
        } }, "✓"))),
    status,
    h("button", { type: "button", class: "btn quiet", onclick: async () => {
      state.ttsFailed = false;
      try { await sarvamSpeak(T("నమస్తే. మండీమేట్ సిద్ధంగా ఉంది.", "MandiMate is ready."), state.lang); status.textContent = "Sarvam ✓"; }
      catch (e) { status.textContent = e.message; }
    } }, T("వాయిస్ పరీక్ష", "Test voice")),
    h("button", { type: "button", class: "btn quiet", onclick: async () => {
      backup.hidden = false; backup.value = exportNotebook(); backup.select();
      try { await navigator.clipboard.writeText(backup.value); status.textContent = T("బ్యాకప్ కాపీ అయ్యింది", "Backup copied"); }
      catch { status.textContent = T("పైన టెక్స్ట్ కాపీ చేసుకోండి", "Copy the text above"); }
    } }, T("బ్యాకప్ కాపీ", "Copy backup")),
    backup,
    key ? h("button", { type: "button", class: "btn danger", onclick: () => { setSarvamKey(""); status.textContent = T("కీ తీసేశాను", "Key removed"); refreshNet(); } }, T("కీ తీసేయి", "Remove key")) : null);
});

// ---------------------------------------------------------------- views
function go(view) {
  state.view = view;
  $$(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${view}`));
  $$(".tab[data-view]").forEach((t) => t.toggleAttribute("aria-current", t.dataset.view === view));
  $$(".tab[data-view]").forEach((t) => { if (t.dataset.view === view) t.setAttribute("aria-current", "page"); });
  $("#pay").hidden = view !== "bill" || $("#lines").children.length === 0;
  if (view === "book") loadNotebook();
  if (view === "prices") loadPrices();
  window.scrollTo({ top: 0, behavior: "smooth" });
}
$$(".tab[data-view]").forEach((t) => t.addEventListener("click", () => go(t.dataset.view)));

// ---------------------------------------------------------------- notebook
$$("[data-day]").forEach((b) => b.addEventListener("click", () => { state.day = b.dataset.day; loadNotebook(); }));

async function loadNotebook() {
  $$("[data-day]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.day === state.day)));
  const s = await api(state.day === "today" ? "/api/sales" : "/api/sales/yesterday");
  $("#book-count").textContent = T(`${s.bills} బిల్లులు`, `${s.bills} bill${s.bills === 1 ? "" : "s"}`);
  countTo($("#book-total"), "book", s.total);
  const total = Number(s.total) || 1;
  $("#split").replaceChildren(...Object.entries(s.by_payment).map(([k, v]) => {
    const seg = h("i", { class: k });
    seg.style.flexGrow = String(Number(v) / total);
    return seg;
  }));
  $("#legend").replaceChildren(...Object.entries(s.by_payment).map(([k, v]) =>
    h("span", {}, h("span", { class: `k ${k}` }), `${T(...PAY[k])} `, h("b", {}, `₹${fmt(v)}`))));
  const items = Object.entries(s.items);
  const max = Math.max(1, ...items.map(([, v]) => Number(v.amount)));
  const body = [];
  if (items.length) {
    body.push(h("div", { class: "section-h" }, T("కూరగాయలు", "Vegetables")));
    body.push(h("div", { class: "card" }, items.map(([k, v]) => {
      const bar = h("i", {});
      bar.style.width = `${(Number(v.amount) / max) * 100}%`;
      return h("div", { class: "row" }, tile(k),
        h("div", { class: "row-main" }, h("div", { class: "row-title" }, state.lang === "te" ? v.telugu : v.english),
          h("div", { class: "row-sub" }, v.qty_label), h("div", { class: "bar-mini" }, bar)),
        h("div", { class: "row-amt" }, `₹${fmt(v.amount)}`));
    })));
  }
  if (s.list.length) {
    body.push(h("div", { class: "section-h" }, T("బిల్లులు", "Bills")));
    body.push(h("div", { class: "card" }, [...s.list].reverse().map((b) =>
      h("div", { class: "row" },
        h("div", { class: "row-main" },
          h("div", { class: "row-title" }, `#${b.id}  ·  ${b.time}`),
          h("div", { class: "row-sub" }, b.bill.lines.map((l) => (state.lang === "te" ? l.telugu : l.english)).join(", "))),
        h("span", { class: `pill ${b.payment_mode}` }, T(...PAY[b.payment_mode])),
        h("div", { class: "row-amt" }, `₹${fmt(b.payable)}`)))));
  }
  if (!s.list.length) body.push(h("div", { class: "empty" }, h("p", {}, T("ఇంకా అమ్మకాలు లేవు", "No sales yet"))));
  $("#book-body").replaceChildren(...body);
}

// ---------------------------------------------------------------- prices
async function loadPrices() {
  const prices = await api("/api/prices");
  const order = [...V.items].sort((a, b) => Number(Boolean(prices[b.key])) - Number(Boolean(prices[a.key])));
  $("#price-grid").replaceChildren(...order.map((it) => {
    const p = prices[it.key];
    return h("button", { type: "button", class: "price", onclick: () => openPrice(it, p) },
      tile(it.key), h("span", { class: "nm" }, state.lang === "te" ? it.telugu : it.english),
      h("span", { class: `pr ${p ? "" : "none"}` }, p ? p.rate_label : "—"));
  }));
}

function openPrice(item, current) {
  const per = item.defaultUnit === "kg" ? "kg" : item.defaultUnit;
  const input = h("input", { type: "text", inputMode: "decimal", value: current ? current.rate : "", "aria-label": "Price" });
  const save = async () => {
    if (!input.value.trim()) return;
    try {
      await api(`/api/prices/${item.key}`, { method: "PUT", body: JSON.stringify({ rate: input.value.trim() }) });
      close(); vibrate(8); loadPrices();
    } catch (e) { toast(e.message, false); }
  };
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") save(); });
  const close = openSheet(state.lang === "te" ? item.telugu : item.english,
    h("div", { class: "editor-head" }, tile(item.key), h("div", { class: "line-meta" }, state.lang === "te" ? item.english : item.telugu)),
    h("div", { class: "field" }, h("span", {}, "₹"), input, h("span", { class: "unit" }, `/ ${per}`)),
    h("button", { type: "button", class: "btn primary", onclick: save }, T("సేవ్", "Save")));
}

// ---------------------------------------------------------------- speaking back
let player = null;
async function speak(text, lang) {
  if (!text || !state.voiceOn) return;
  if (sarvamReady() && !state.ttsFailed) {
    try { player = await sarvamSpeak(text, lang); return; }
    catch { state.ttsFailed = true; refreshNet(); }
  }
  try { await deviceSpeak(text, lang); } catch { /* the screen shows everything */ }
}

// ---------------------------------------------------------------- listening
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
let recognizer = null, recorder = null, stopTimer = null;
const useSarvamStt = () => sarvamReady() && !state.sttFailed && "MediaRecorder" in window;

function setListening(on) {
  state.listening = on;
  $("#mic").classList.toggle("listening", on);
  $("#mic").setAttribute("aria-pressed", String(on));
  if (on) { vibrate(8); player?.pause(); stopSpeaking(); showHeard(T("వింటున్నాను…", "Listening…"), true); }
}
const busy = (on) => $("#mic").classList.toggle("busy", on);

async function startListening() {
  if (useSarvamStt()) return startRecording();
  if (nativeRecognizer()) return startNative();
  if (Recognition) return startBrowser();
  toast(T("మైక్ అందుబాటులో లేదు. టైప్ చేయండి.", "No microphone here. Please type."), false);
}

async function startNative() {
  setListening(true);
  try {
    const heard = await nativeListen(state.lang);
    setListening(false);
    if (heard.trim()) send(heard); else { showHeard(""); toast(T("ఏమీ వినిపించలేదు", "I heard nothing"), false); }
  } catch (e) {
    setListening(false); showHeard("");
    toast(e instanceof VoiceError ? e.message : String(e.message || e), false);
  }
}

function startBrowser() {
  recognizer = new Recognition();
  recognizer.lang = state.lang === "te" ? "te-IN" : "en-IN";
  recognizer.interimResults = true;
  let finalText = "";
  recognizer.onresult = (ev) => {
    let interim = "";
    for (let i = ev.resultIndex; i < ev.results.length; i++) {
      const t = ev.results[i][0].transcript;
      if (ev.results[i].isFinal) finalText += `${t} `; else interim += t;
    }
    showHeard(finalText + interim, true);
  };
  recognizer.onerror = (ev) => toast(`Mic: ${ev.error}`, false);
  recognizer.onend = () => { setListening(false); if (finalText.trim()) send(finalText); else showHeard(""); };
  recognizer.start();
  setListening(true);
}

async function startRecording() {
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch {
    toast(T("మైక్ అనుమతి లేదు", "Microphone blocked"), false);
    return;
  }
  const chunks = [];
  recorder = new MediaRecorder(stream);
  recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  recorder.onstop = async () => {
    stream.getTracks().forEach((t) => t.stop());
    clearTimeout(stopTimer);
    setListening(false);
    $("#mic").style.setProperty("--level", 0);
    const blob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
    if (blob.size < 1000) { showHeard(""); return; }
    busy(true);
    try {
      const heard = await sarvamTranscribe(blob, state.lang === "te" ? "te-IN" : "en-IN");
      if (heard.text) send(heard.text); else { showHeard(""); toast(T("ఏమీ వినిపించలేదు", "I heard nothing"), false); }
    } catch (e) {
      state.sttFailed = true;
      refreshNet();
      showHeard("");
      toast(`${e.message} ${T("ఫోన్ వినికిడికి మారాను.", "Switched to the phone's recogniser.")}`, false);
    } finally {
      busy(false);
    }
  };
  recorder.start();
  setListening(true);
  stopTimer = setTimeout(stopListening, 25000);
  listenLevel(stream);
}

// the orb follows the voice; recording stops ~1.2 s after speech ends
function listenLevel(stream) {
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const analyser = ctx.createAnalyser();
  ctx.createMediaStreamSource(stream).connect(analyser);
  const buf = new Uint8Array(analyser.fftSize);
  let spoke = false, quietSince = performance.now();
  const tick = () => {
    if (!state.listening) { ctx.close(); return; }
    analyser.getByteTimeDomainData(buf);
    let peak = 0;
    for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
    $("#mic").style.setProperty("--level", Math.min(1, peak / 64).toFixed(2));
    const now = performance.now();
    if (peak > 18) { spoke = true; quietSince = now; }
    if (spoke && now - quietSince > 1200) { stopListening(); ctx.close(); return; }
    requestAnimationFrame(tick);
  };
  tick();
}

function stopListening() {
  if (recognizer) { recognizer.stop(); recognizer = null; }
  if (nativeRecognizer()) nativeStop();
  if (recorder && recorder.state !== "inactive") recorder.stop();
  setListening(false);
}
$("#mic").addEventListener("click", () => (state.listening ? stopListening() : startListening()));
$(".empty-orb").addEventListener("click", () => { if (!state.listening) startListening(); });

// ---------------------------------------------------------------- connectivity
function refreshNet() {
  const online = navigator.onLine !== false;
  $("#net").classList.toggle("off", !online);
  $("#net-label").textContent = online ? "" : T("ఆఫ్‌లైన్", "Offline");
  $("#net").title = online ? "online" : "offline";
}
window.addEventListener("online", refreshNet);
window.addEventListener("offline", refreshNet);

// ---------------------------------------------------------------- start
applyLang();
refreshBill();
if (isNative()) document.body.classList.add("native");

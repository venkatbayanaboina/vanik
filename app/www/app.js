// Vanik screens. Billing runs on the phone (local-api.js); voice comes from
// Sarvam or the phone itself (voice.js). Visual language: few words, big numbers,
// a picture for every vegetable, motion that confirms what happened.
import { exportNotebook, localApi, previewLine, resetUnderstanding } from "./local-api.js";
import { explainProfit } from "./core/assistant.js";
import { HELP } from "./core/help.js";
import { displayName, teToLatin } from "./core/names.js";
import {
  VoiceError, deviceSpeak, isNative, nativeListen, nativeRecognizer, nativeStop,
  MAX_SECONDS, cancelVoiceCalls, installVoices, sarvamKey, startCapture, sarvamReady, sarvamSpeak, sarvamTranscribe, setSarvamKey, stopSpeaking,
} from "./voice.js";
import { ITEMS as ALL_ITEMS, ITEMS_BY_KEY as ITEMS } from "./core/parser.js";
import qrcode from "./vendor/qrcode.js";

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
  phase: "idle", // idle | listening | thinking
  gen: 0,
  speakTurn: 0,
  speaking: false,
  sttFailed: false,
  ttsFailed: false,
  voiceOn: saved("mm-voice", "1") !== "0",
  prevKeys: new Set(),
  prevAmounts: {},
  totals: { bill: 0, book: 0, dues: 0, hist: 0, stock: 0 },
  settings: {},
  period: "today",
  kind: "customer",
  holding: false,
  lastVoice: false, // the last command came from the mic: questions re-open it
};
const T = (te, en) => (state.lang === "te" ? te : en);
const nm = (name) => displayName(name, state.lang); // customer names in the screen's language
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
function tile(item, extra = "") {
  const [emoji, hue] = ART[item] || [null, 210];
  const el = document.createElement("div");
  el.className = `tile ${emoji ? "" : "letter"} ${extra}`.trim();
  // one soft tint for every tile; letter tiles carry the colour in the letter itself
  el.style.setProperty("--tile", `linear-gradient(145deg, hsla(${hue},70%,55%,.22), hsla(${hue},70%,45%,.08))`);
  if (!emoji) el.style.color = `hsl(${hue},55%,${matchMedia("(prefers-color-scheme: light)").matches ? 36 : 68}%)`;
  el.textContent = emoji || [...((state.lang === "te" ? ITEMS[item]?.telugu : ITEMS[item]?.english) || item)][0].toUpperCase();
  el.setAttribute("aria-hidden", "true");
  return el;
}
const nameOf = (line) => (state.lang === "te" ? line.telugu : line.english);

// ---------------------------------------------------------------- tiny DOM helper
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null) continue; // optional props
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
  const from = state.totals[key] ?? 0;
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
  $$("[data-ph-te]").forEach((el) => { el.placeholder = el.dataset[state.lang === "te" ? "phTe" : "phEn"]; });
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
  if (state.view === "khata") loadKhata();
  if (state.view === "stock") loadStock();
  if (state.view === "history") loadHistory();
  if (state.view === "settings") openSettings();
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
  const waiting = state.awaiting || [];
  const list = $("#lines");
  const keys = new Set(lines.map((l) => l.item));
  $("#empty").hidden = lines.length > 0 || waiting.length > 0;
  $("#view-bill").classList.toggle("is-empty", lines.length === 0 && !waiting.length);
  $("#pay").hidden = lines.length === 0 || state.view !== "bill";
  list.replaceChildren(...lines.map((line, i) => lineCard(line, i)), ...waiting.map((a, i) => waitingCard(a, i === 0)));
  if (waiting.length && state.view === "bill") setTimeout(() => $(".line.waiting.asking")?.scrollIntoView({ block: "center", behavior: "smooth" }), 120);
  countTo($("#total"), "bill", bill ? bill.payable : 0);
  const ro = Number(bill?.round_off || 0);
  $("#hero-sub").textContent = !lines.length ? "" : [
    T(`${lines.length} వస్తువులు`, `${lines.length} item${lines.length === 1 ? "" : "s"}`),
    bill.discount ? T(`తగ్గింపు${bill.discount_label ? ` ${bill.discount_label}` : ""} −₹${bill.discount}`, `discount${bill.discount_label ? ` ${bill.discount_label}` : ""} −₹${bill.discount}`) : "",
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
  state.awaiting = r.awaiting_rate || [];
  renderBill(r.bill);
  loadToday();
}

/** Today at a glance on the empty bill screen: tap a number to open its screen. */
async function loadToday() {
  const el = $("#today-strip");
  if (!el) return;
  try {
    const t = await api("/api/today");
    const stat = (label, value, go_) => h("button", { type: "button", class: "ts", onclick: go_ }, h("b", {}, value), h("span", {}, label));
    el.replaceChildren(
      stat(T("ఈరోజు అమ్మకం", "Sold today"), `₹${fmt(t.total)}`, () => { state.period = "today"; go("book"); }),
      stat(T("బిల్లులు", t.bills === 1 ? "Bill" : "Bills"), String(t.bills), () => go("history")),
      stat(T("రావాల్సిన అప్పు", "To collect"), `₹${fmt(t.due)}`, () => go("khata")));
    el.hidden = false;
  } catch { el.hidden = true; }
}

/** An item said without a price: it waits on the bill until the price is said or typed. */
function waitingCard(a, first) {
  const input = h("input", { type: "text", inputMode: "decimal", placeholder: "₹", "aria-label": T("ధర", "Rate"), enterkeyhint: "done" });
  const submit = () => { const v = input.value.replace(/[^\d.]/g, ""); if (v) send(v, false); };
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") submit(); });
  return h("li", { class: `line waiting ${first ? "asking" : ""}` },
    h("div", { class: "line-body" },
      tile(a.item),
      h("div", { class: "line-main" }, h("div", { class: "line-name" }, nameOf(a)),
        h("div", { class: "line-meta" }, `${a.qty} ${a.unit} · `, h("b", { class: "need-rate" }, T("ధర ఎంత?", `Rate per ${a.unit}?`)))),
      first ? h("div", { class: "rate-in" }, input, h("button", { type: "button", class: "btn primary", "aria-label": T("సరే", "OK"), onclick: submit }, "✓")) : null));
}

// ---------------------------------------------------------------- talking to the engine
async function send(text, voice = true) {
  text = String(text || "").trim();
  if (!text) return;
  state.lastVoice = voice;
  state.quiet = 0;
  showHeard(text);
  try {
    const r = await api("/api/command", { method: "POST", body: JSON.stringify({ text, voice }) });
    handleResult(r);
    showEngine(r);
  } catch (e) {
    toast(e.message, false);
  }
}

// Which engine understood the sentence: Sarvam AI (any phrasing) or the offline
// rules (fixed patterns). If AI should have run but didn't, say why, once.
const ENGINE_WHY = {
  no_key: ["Sarvam కీ లేదు", "no Sarvam key"],
  smart_off: ["నియమాలు మాత్రమే మోడ్", "rules-only mode"],
  offline: ["ఇంటర్నెట్ లేదు", "offline"],
  network: ["Sarvam చేరలేదు", "Sarvam not reachable"],
  key_rejected: ["Sarvam కీ పనిచేయలేదు/క్రెడిట్స్ లేవు", "Sarvam key rejected or no credits"],
  unchecked: ["AI జవాబు మీ మాటతో సరిపోలలేదు", "AI's answer didn't match what was said"],
};
const warnedWhy = new Set();
function showEngine(r) {
  if (!r.engine) return;
  const why = r.engine_why || "";
  const [te, en] = ENGINE_WHY[why] || [why.replace(/^error: /, ""), why.replace(/^error: /, "")];
  // a label, not a link: it only says who understood the sentence
  const chip = h("span", { class: `engine ${r.engine}`, title: r.engine === "ai" ? "Sarvam AI" : `${T(te, en)}` },
    r.engine === "ai" ? "✦ Sarvam AI" : `${T("ఆఫ్‌లైన్ నియమాలు", "Offline rules")}${why ? ` · ${T(te, en)}` : ""}`);
  $("#heard").append(" ", chip);
  if (r.engine === "rules" && why && !["smart_off", "no_key"].includes(why) && !warnedWhy.has(why)) {
    warnedWhy.add(why);
    toast(T(`Sarvam AI వాడలేదు: ${te}. ఆఫ్‌లైన్ నియమాలతో అర్థం చేసుకున్నాను.`, `Sarvam AI not used: ${en}. Understood with offline rules.`), false, 5000);
  }
}

function showHeard(text, live = false) {
  const el = $("#heard");
  el.classList.toggle("live", live);
  el.replaceChildren(live ? text : h("q", {}, text));
}

// after any voice/typed command, the open screen shows the new numbers
function refreshCurrent() {
  ({ prices: loadPrices, stock: () => loadStock(), khata: loadKhata, history: loadHistory, book: loadNotebook })[state.view]?.();
}

function handleResult(r) {
  const viewBefore = state.view;
  setTimeout(() => { if (state.view === viewBefore && state.view !== "bill") refreshCurrent(); }, 60);
  const text = state.lang === "te" ? r.reply.te : r.reply.en;
  // reply in the language the shopkeeper spoke (Settings can pin it to the app's)
  const voiceLang = state.settings.reply === "app" ? state.lang : (r.lang === "en" ? "en" : "te");
  const speakText = r.speak ? r.speak[voiceLang] : text;
  state.awaiting = r.awaiting_rate || [];
  if (r.learnt?.length) {
    const said = (r.learnt_items || []).map((l) => `"${l.word}" = ${l.english}`).join(", ") || r.learnt.join(", ");
    setTimeout(() => toast(T(`కొత్త పేరు గుర్తుపెట్టుకున్నాను: ${said}`, `Remembered a new name: ${said}`), true, 4000), 1800);
  }
  if (r.intent === "confirm" && r.ok) {
    celebrate(r.bill?.payable, r.saved_bill_id, r.payments, r.customer && nm(r.customer));
    renderBill(null);
    loadToday();
    // send the bill right away (WhatsApp etc.): it stays here until the next bill starts
    if (r.saved_bill_id) {
      const id = r.saved_bill_id;
      $("#warnings").replaceChildren(h("button", { type: "button", class: "send-last", onclick: async () => shareBillImage(await api(`/api/bills/${id}`)) },
        icon("i-share", "memo"), T(`బిల్లు #${id} పంపు`, `Send bill #${id}`)));
    }
    if (state.view === "khata") loadKhata();
  } else {
    renderBill(r.bill);
    // the screen already shows the bill: only surface questions, notes and problems
    const ask = (r.awaiting_rate || []).length || !r.ok
      || ["query", "cancel", "read_bill", "price_only", "ask", "unclear", "customer_payment", "undo", "discount", "price_query", "open_customer", "stock", "add_alias",
        "stock_edit", "help", "settle", "next_customer",
        "purchase", "expense", "analysis"].includes(r.intent);
    // away from the bill screen the bill isn't visible: always say what happened
    if (ask || state.view !== "bill") toast(text, r.ok, r.intent === "ask" || state.awaiting.length ? 6000 : 3800);
    else if (r.notes?.length) toast(r.notes[0], true);
    else { clearTimeout(toastTimer); $("#toast").classList.remove("show"); } // an old question must not linger
  }
  const spoken = speak(speakText, voiceLang);
  // A conversation, not a button per sentence: when the app asked something ("green chilli,
  // 2 kg: what is the rate?", "whose name?") or didn't follow, the mic opens again as soon as
  // the question has been read out. At most three times in a row, so it never loops.
  const question = r.intent === "ask" || state.awaiting.length > 0 || (!r.ok && ["unclear", "unknown"].includes(r.intent));
  state.followUps = question ? (state.followUps || 0) + 1 : 0;
  const listenAgain = () => setTimeout(() => {
    if (state.phase === "idle" && !document.hidden && !$("#sheet").classList.contains("open") && !$(".spot")) startListening();
  }, 300);
  if (state.lastVoice && question && state.followUps <= 3) Promise.resolve(spoken).then(listenAgain);
  else if (state.settings.handsFree && state.lastVoice && !question && (state.quiet || 0) < 2) Promise.resolve(spoken).then(listenAgain);
  if (r.intent === "customer_payment" && r.ok) go("khata");
  // something was added to the bill while another screen was open: show the bill
  else if (["order", "followup"].includes(r.intent) && r.bill && state.view !== "bill" && state.view !== "prices") go("bill");
  if (r.query?.kind === "history") {
    state.hist = { period: r.query.period || "all", mode: r.query.mode || "all" };
    $("#hist-search").value = "";
    go("history");
  } else if (r.intent === "open_bill" && r.ok) openBill(r.query.id);
  else if (r.intent === "help") showHelp(r.query);
  else if (r.intent === "stock" || r.intent === "stock_edit") go("stock", r.query?.view);
  else if (r.intent === "navigate" && r.ok) {
    if (r.query.period) state.period = r.query.period;
    if (r.query.page === "settings") openSettings(); else go(r.query.page);
  }
  else if (r.ok && r.query?.id && (r.intent === "open_customer" || r.query.kind === "due")) { go("khata"); openCustomer(r.query.id); }
  else if (r.intent === "query" && r.ok && r.query?.kind === "due") go("khata");
  else if (r.intent === "query" && r.ok) { state.period = "today"; go("book"); }
  else if (r.intent === "analysis" && r.ok && r.query?.kind === "explain") {
    state.period = { week: "week", month: "month" }[r.query?.period] || "today";
    go("book");
    api(`/api/analysis?period=${state.period}`).then(openPnl);
  } else if (r.intent === "analysis" && r.ok && r.query?.kind !== "stock") {
    state.period = { week: "week", month: "month" }[r.query?.period] || "today";
    go("book");
  } else if (["purchase", "expense"].includes(r.intent) && state.view === "book") loadNotebook();
}
const todayIso = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);

// ---------------------------------------------------------------- pay + celebrate
$$("[data-pay]").forEach((b) => b.addEventListener("click", async () => {
  try {
    handleResult(await api("/api/bill/confirm", { method: "POST", body: JSON.stringify({ payment_mode: b.dataset.pay, lang: state.lang }) }));
  } catch (e) {
    toast(e.message, false);
  }
}));
$("#clear").addEventListener("click", async () => {
  vibrate(10);
  const r = await api("/api/bill/cancel", { method: "POST" });
  state.awaiting = [];
  renderBill(null);
  toast(state.lang === "te" ? r.reply.te : r.reply.en);
});

const PAY = { cash: ["నగదు", "Cash"], upi: ["UPI", "UPI"], credit: ["అప్పు", "Credit"], split: ["స్ప్లిట్", "Split"] };
function celebrate(amount, id, payments = null, customer = null) {
  const lastPay = $("#success");
  $("#success-amt").textContent = `₹${fmt(amount || 0)}`;
  const how = (payments || []).map((p) => `${MODE_LABEL(p.mode)} ₹${fmt(p.amount)}`).join(" · ");
  $("#success-how").textContent = [T(`బిల్లు ${id} సేవ్ అయ్యింది`, `Bill ${id} saved`), customer,
    payments?.length > 1 ? how : payments?.[0] ? MODE_LABEL(payments[0].mode) : ""].filter(Boolean).join("  ·  ");
  lastPay.hidden = false;
  // re-trigger the drawing animation
  $$("#success circle, #success path").forEach((p) => { p.style.animation = "none"; void p.getBoundingClientRect(); p.style.animation = ""; });
  vibrate([12, 40, 18]);
  setTimeout(() => { lastPay.hidden = true; }, 1500);
}
$("#success").addEventListener("click", () => { $("#success").hidden = true; });

// ---------------------------------------------------------------- sheets
let sheetClose = null, sheetHideTimer = null, sheetKey = null;
function openSheet(title, ...parts) {
  const content = parts.filter((p) => p != null && p !== false); // optional rows are passed as null
  const wrap = $("#sheet");
  $("#sheet-body").replaceChildren(h("h3", { id: "sheet-title", class: content[0]?.classList?.contains("editor-head") ? "sr" : "" }, title), ...content);
  // a sheet opened right after another closes must not be hidden by that close
  clearTimeout(sheetHideTimer);
  if (sheetKey) document.removeEventListener("keydown", sheetKey);
  wrap.hidden = false;
  requestAnimationFrame(() => wrap.classList.add("open"));
  const close = () => {
    if (sheetClose !== close) return; // an older sheet's close: this one has been replaced
    wrap.classList.remove("open");
    sheetHideTimer = setTimeout(() => { wrap.hidden = true; }, 380);
    document.removeEventListener("keydown", onKey);
    sheetKey = null;
    sheetClose = null;
  };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  document.addEventListener("keydown", onKey);
  sheetKey = onKey;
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
  const submit = () => { const t = input.value; close(); send(t, false); };
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") submit(); });
  const examples = [
    "టమాట రెండు కిలోలు కిలో 40, ఉల్లిపాయ ఒక కిలో 35, బంగాళదుంప అర కిలో 30",
    "టమాట ఒకటిన్నర కిలో చెయ్యి",
    "ఈరోజు ఎంత అమ్మాను",
  ];
  const close = openSheet(T("టైప్ చేయండి", "Type the order"),
    h("div", { class: "type-row" }, input,
      h("button", { type: "button", class: "btn primary", "aria-label": "Send", onclick: submit }, icon("i-send"))),
    h("button", { type: "button", class: "btn quiet", onclick: () => { close(); setTimeout(scanToBill, 420); } }, T("బార్‌కోడ్ స్కాన్", "Scan barcode")),
    h("div", { class: "try" }, examples.map((ex) =>
      h("button", { type: "button", onclick: () => { close(); send(ex, false); } }, ex))));
});

// ---------------------------------------------------------------- saving with a name / split
const APP_VERSION = "1.7.0";
const MODE_LABEL = (m) => T(...(PAY[m] || [m, m]));

async function confirmWith(body) {
  try {
    handleResult(await api("/api/bill/confirm", { method: "POST", body: JSON.stringify({ ...body, lang: state.lang }) }));
    return true;
  } catch (e) { toast(e.message, false); return false; }
}

/** Credit / customer name / part payment: one sheet. */
async function openSaveSheet() {
  const bill = (await api("/api/bill")).bill;
  if (!bill) return;
  const people = await api("/api/customers");
  const name = h("input", { type: "text", autocomplete: "off", spellcheck: false, "aria-label": "Customer",
    placeholder: T("కస్టమర్ పేరు", "Customer name") });
  const paid = h("input", { type: "text", inputMode: "decimal", placeholder: "0", "aria-label": "Paid now" });
  let mode = "cash";
  const modeSeg = h("div", { class: "seg", role: "group", "aria-label": "Paid by" }, ["cash", "upi"].map((m) =>
    h("button", { type: "button", "aria-pressed": String(m === mode), onclick: (e) => {
      mode = m; $$("button", modeSeg).forEach((b) => b.setAttribute("aria-pressed", String(b === e.currentTarget)));
    } }, MODE_LABEL(m))));
  const chips = h("div", { class: "chips" });
  const showChips = () => {
    const q = name.value.trim().toLowerCase();
    chips.replaceChildren(...people.filter((p) => !q || `${p.name} ${teToLatin(p.name)}`.toLowerCase().includes(q)).slice(0, 8).map((p) =>
      h("button", { type: "button", onclick: () => { name.value = p.name; showChips(); } },
        nm(p.name), Number(p.balance) > 0 ? h("span", { class: "due" }, `  ₹${fmt(p.balance)}`) : null)));
  };
  name.addEventListener("input", showChips);
  showChips();
  const restLine = h("div", { class: "split-row" });
  const update = () => {
    const now = Number(paid.value) || 0;
    const left = Math.max(0, Number(bill.payable) - now);
    restLine.replaceChildren(h("span", {}, T("అప్పు", "On credit")), h("b", {}, `₹${fmt(left)}`));
  };
  paid.addEventListener("input", update);
  update();
  const save = async () => {
    const customer = name.value.trim();
    const now = paid.value.trim();
    if (!customer) { toast(T("అప్పుకు పేరు కావాలి", "Credit needs a name"), false); name.focus(); return; }
    const ok = await confirmWith({ customer, payments: now ? [{ mode, amount: now }] : [], rest: "credit" });
    if (ok) close();
  };
  const close = openSheet(T("అప్పు / పేరు మీద", "Credit / on a name"),
    h("p", { class: "sub" }, `${T("బిల్లు", "Bill")} ₹${fmt(bill.payable)}`),
    h("div", { class: "type-row" }, name), chips,
    h("div", { class: "set-h" }, T("ఇప్పుడు ఇచ్చింది (ఉంటే)", "Paid now (if any)")),
    h("div", { class: "field" }, h("span", {}, "₹"), paid, modeSeg),
    restLine,
    h("button", { type: "button", class: "btn primary", onclick: save }, T("పేరు మీద సేవ్", "Save on this name")),
    h("p", { class: "hint" }, T("వాయిస్‌తో కూడా: \"రమేష్ పేరు మీద, UPI 200, మిగతాది అప్పు\"",
      "By voice too: \"On Ramesh, UPI 200, rest on credit\"")));
}
$("#pay-more").addEventListener("click", openSaveSheet);

// ---------------------------------------------------------------- credit (khata)
const shortDate = (iso) => `${Number(iso.slice(8))}/${Number(iso.slice(5, 7))}${iso.slice(0, 4) !== todayIso().slice(0, 4) ? `/${iso.slice(2, 4)}` : ""}`;
async function loadKhata() {
  const kind = state.kind || "customer";
  const sup = kind === "supplier";
  $$("[data-kind]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.kind === kind)));
  $("#dues-label").textContent = sup ? T("మీరు ఇవ్వాల్సింది", "You owe suppliers") : T("రావాల్సిన బాకీ", "Credit to collect");
  const people = await api(`/api/customers?kind=${kind}`);
  const q = ($("#cust-search").value || "").trim().toLowerCase();
  const owing = people.filter((p) => Number(p.balance) > 0);
  countTo($("#dues-total"), "dues", owing.reduce((a, p) => a + Number(p.balance), 0).toFixed(2));
  const overdue = owing.filter((p) => p.due && p.due < todayIso()).length;
  $("#dues-sub").textContent = !owing.length ? "" : sup ? T(`${owing.length} సప్లయర్లకు`, `${owing.length} supplier${owing.length === 1 ? "" : "s"}`)
    : T(`${owing.length} మంది బాకీ${overdue ? ` · ${overdue} గడువు దాటింది` : ""}`, `${owing.length} customer${owing.length === 1 ? "" : "s"} owe${overdue ? ` · ${overdue} overdue` : ""}`);
  const match = (p) => `${p.name} ${teToLatin(p.name)}`.toLowerCase().includes(q);
  // Credit is for people who owe: someone named on a cash/UPI bill never appears here,
  // and paid-up accounts wait in a closed "settled" group (search finds everyone).
  const owingNow = people.filter((p) => Number(p.balance) !== 0 && (!q || match(p)));
  const settled = people.filter((p) => Number(p.balance) === 0 && (q ? match(p) : p.credit_entries > 0));
  const personRow = (p) => h("button", { type: "button", class: "row", onclick: () => openCustomer(p.id) },
    h("div", { class: "avatar", "aria-hidden": "true" }, [...nm(p.name)][0].toUpperCase()),
    h("div", { class: "row-main" }, h("div", { class: "row-title" }, nm(p.name)),
      h("div", { class: `row-sub ${p.due && p.due < todayIso() && Number(p.balance) > 0 ? "due" : ""}` }, [
        `${p.bills} ${T("బిల్లులు", p.bills === 1 ? "bill" : "bills")}`,
        Number(p.balance) > 0 && p.since ? T(`${shortDate(p.since)} నుంచి బాకీ`, `owing since ${shortDate(p.since)}`) : "",
        p.due && Number(p.balance) > 0 ? `${T("గడువు", "due")} ${shortDate(p.due)}` : "",
      ].filter(Boolean).join(" · "))),
    h("div", { class: `row-amt ${Number(p.balance) > 0 ? "due" : "settled"}` }, Number(p.balance) !== 0 ? `₹${fmt(p.balance)}` : "✓"));
  const body = [];
  if (owingNow.length) body.push(h("div", { class: "card" }, owingNow.map(personRow)));
  if (settled.length) {
    body.push(h("details", { class: "all-bills", open: Boolean(q) || !owingNow.length },
      h("summary", {}, `${T("బాకీ లేనివారు", "Settled")} · ${settled.length}`), h("div", { class: "card" }, settled.map(personRow))));
  }
  if (!owingNow.length && !settled.length) {
    body.push(h("div", { class: "empty" }, h("p", {}, q ? T("ఎవరూ దొరకలేదు", "No one found")
      : sup ? T("అప్పు మీద వచ్చిన సరుకు ఇక్కడ కనిపిస్తుంది.", "Stock bought on credit shows here.")
        : T("అప్పు బిల్లులు ఇక్కడ కనిపిస్తాయి. చెప్పండి: \"రమేష్ పేరు మీద అప్పు\"", "Credit bills show here. Say: \"credit on Ramesh\""))));
  }
  $("#khata-body").replaceChildren(...body);
}
$("#cust-search").addEventListener("input", () => loadKhata());
$$("[data-kind]").forEach((b) => b.addEventListener("click", () => { state.kind = b.dataset.kind; loadKhata(); }));

async function openCustomer(id) {
  const c = await api(`/api/customers/${id}`);
  const amount = h("input", { type: "text", inputMode: "decimal", placeholder: "0", "aria-label": "Amount received" });
  let mode = "cash";
  const modeSeg = h("div", { class: "seg", role: "group" }, ["cash", "upi"].map((m) =>
    h("button", { type: "button", "aria-pressed": String(m === mode), onclick: (e) => {
      mode = m; $$("button", modeSeg).forEach((b) => b.setAttribute("aria-pressed", String(b === e.currentTarget)));
    } }, MODE_LABEL(m))));
  const phone = h("input", { type: "tel", value: c.phone, placeholder: T("ఫోన్ నంబర్", "Phone number"), "aria-label": "Phone" });
  phone.addEventListener("change", () => api(`/api/customers/${id}`, { method: "PUT", body: JSON.stringify({ phone: phone.value }) }));
  const sup = c.kind === "supplier";
  const receive = async () => {
    if (!(Number(amount.value) > 0)) { amount.focus(); return; }
    try {
      const r = await api(`/api/customers/${id}/${sup ? "payout" : "payments"}`, { method: "POST", body: JSON.stringify({ amount: amount.value, mode }) });
      close(); vibrate([10, 30, 10]); loadKhata();
      toast(sup ? T(`ఇచ్చారు. ఇంకా బాకీ ₹${fmt(r.balance)}`, `Paid. You still owe ₹${fmt(r.balance)}`)
        : T(`జమ అయ్యింది. ఇంకా బాకీ ₹${fmt(r.balance)}`, `Received. Still owes ₹${fmt(r.balance)}`), true);
    } catch (e) { toast(e.message, false); }
  };
  const due = h("input", { type: "date", value: c.due || "", "aria-label": "Due date" });
  due.addEventListener("change", () => api(`/api/customers/${id}`, { method: "PUT", body: JSON.stringify({ due: due.value }) }).then(loadKhata));
  const remind = () => shareText(T(
    `నమస్తే ${c.name} గారు, ${state.settings.shopName || "మా షాప్"}లో మీ బాకీ ₹${fmt(c.balance)}. దయచేసి కట్టండి.`,
    `Hello ${teToLatin(c.name)}, your pending amount at ${state.settings.shopName || "our shop"} is ₹${fmt(c.balance)}. Kindly pay.`), c.phone);
  // Day by day: what was added or paid, the balance at the end of each day, and
  // every credit bill opens on tap. "Still due" comes from paying oldest first.
  const dayLabel = (d) => {
    const wd = WEEKDAY[state.lang][new Date(`${d}T00:00:00Z`).getUTCDay()];
    return d === todayIso() ? T("ఈరోజు", "Today") : `${wd} ${Number(d.slice(8))}/${Number(d.slice(5, 7))}`;
  };
  const MONTH_TE = ["జనవరి", "ఫిబ్రవరి", "మార్చి", "ఏప్రిల్", "మే", "జూన్", "జూలై", "ఆగస్టు", "సెప్టెంబర్", "అక్టోబర్", "నవంబర్", "డిసెంబర్"];
  const MONTH_EN = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const monthName = (iso) => `${(state.lang === "te" ? MONTH_TE : MONTH_EN)[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;
  const withMonths = (blocks, dayOf) => {
    const out = [];
    let month = null;
    for (const b of blocks) {
      const m = dayOf(b).slice(0, 7);
      if (m !== month) { month = m; out.push(h("div", { class: "month-head" }, monthName(dayOf(b)))); }
      out.push(b.el);
    }
    return out;
  };
  const historyBlocks = c.timeline.days.map((d) => ({ day: d.day, el: h("div", { class: "day-block" },
    h("div", { class: "day-head" }, h("span", {}, dayLabel(d.day)),
      h("span", {}, T("ఆ రోజు బాకీ ", "Balance "), h("b", { class: Number(d.balance) > 0 ? "due" : "settled" }, `₹${fmt(d.balance)}`))),
    h("div", { class: "card" }, d.entries.map((e) => {
      const plus = e.kind === "credit" || e.kind === "purchase";
      const what = e.items ? e.items.map((i) => (state.lang === "te" ? i.telugu : i.english)).join(", ") : "";
      const title = e.kind === "credit" ? `${T("బిల్లు", "Bill")} #${e.billId}${what ? ` · ${what}` : ""}`
        : e.kind === "purchase" ? T("సరుకు అప్పు మీద", "Stock on credit")
          : e.kind === "paid_out" ? `${T("ఇచ్చారు", "Paid")} · ${MODE_LABEL(e.mode || "cash")}` : `${T("జమ", "Paid")} · ${MODE_LABEL(e.mode || "cash")}`;
      const sub = [e.time, plus && e.left != null ? (Number(e.left) > 0 ? T(`ఇంకా ₹${fmt(e.left)} రావాలి`, `₹${fmt(e.left)} still due`) : T("పూర్తిగా కట్టారు", "fully paid")) : "",
        `${T("తర్వాత బాకీ", "after")} ₹${fmt(e.balance)}`].filter(Boolean).join(" · ");
      const open = e.billId ? () => openBill(e.billId) : null;
      return h(open ? "button" : "div", { type: open ? "button" : undefined, class: "row", onclick: open || undefined },
        h("div", { class: "row-main" }, h("div", { class: "row-title" }, title), h("div", { class: "row-sub" }, sub)),
        h("div", { class: `row-amt ${plus ? "due" : "settled"}` }, `${plus ? "+" : "−"}₹${fmt(e.amount)}`),
        open ? h("span", { class: "chev", "aria-hidden": "true" }, "›") : null);
    }))) }));
  const history = withMonths(historyBlocks, (b) => b.day);
  const summary = h("div", { class: "tiles" },
    statTile(T("బిల్లులు", "Bills"), String(c.bills), null),
    statTile(T("మొత్తం కొన్నది", "Spent in all"), `₹${fmt(Number(c.spent).toFixed(0))}`, null),
    statTile(sup ? T("మీరు ఇవ్వాల్సింది", "You owe") : T("బాకీ", "Owes"), `₹${fmt(c.balance)}`, null, c.since ? T(`${shortDate(c.since)} నుంచి`, `since ${shortDate(c.since)}`) : ""),
    statTile(T("చివరి బిల్లు", "Last bill"), c.last ? shortDate(c.last) : "—", null));
  // newest first (the API lists them that way)
  const billBlocks = c.billList.map((b) => ({ day: b.day, el: h("button", { type: "button", class: "row", onclick: () => openBill(b.id) },
    h("div", { class: "row-main" }, h("div", { class: "row-title" }, `#${b.id} · ${dayLabel(b.day)} ${b.time}`),
      h("div", { class: "row-sub" }, b.items.map((i) => (state.lang === "te" ? i.telugu : i.english)).join(", "))),
    h("span", { class: `pill ${b.payments.length > 1 ? "mixed" : b.payments[0]?.mode || "cash"}` }, MODE_LABEL(b.payments.length > 1 ? "split" : b.payments[0]?.mode || "cash")),
    h("div", { class: "row-amt" }, `₹${fmt(b.payable)}`), h("span", { class: "chev", "aria-hidden": "true" }, "›")) }));
  const allBills = h("details", { class: "all-bills" }, h("summary", {}, `${T("అన్ని బిల్లులు", "All bills")} · ${c.billList.length}`),
    h("div", { class: "card" }, withMonths(billBlocks, (b) => b.day)));
  const unpaidAll = c.timeline.unpaid.filter((u) => u.billId);
  const unpaid = unpaidAll.slice(-8).reverse(); // newest first; the rest are in the day list below
  const statement = () => shareText([`${state.settings.shopName || "Vanik"} · ${nm(c.name)}`, "",
    ...[...c.entries].reverse().map((e) => `${e.day}  ${{ credit: T("అప్పు", "Credit"), purchase: T("సరుకు", "Stock"), paid_out: T("ఇచ్చింది", "Paid"), payment: T("జమ", "Paid") }[e.kind]}  ${["credit", "purchase"].includes(e.kind) ? "+" : "−"}₹${fmt(e.amount)}`),
    "", `${T("బాకీ", "Balance")}: ₹${fmt(c.balance)}`].join("\n"), c.phone);
  const settle = async () => {
    try {
      await api(`/api/customers/${id}/${sup ? "payout" : "payments"}`, { method: "POST", body: JSON.stringify({ amount: c.balance, mode }) });
      close(); vibrate([10, 30, 10]); loadKhata();
      toast(T(`${c.name} ఖాతా క్లియర్ అయ్యింది`, `${nm(c.name)}'s account cleared`), true);
    } catch (e) { toast(e.message, false); }
  };
  const close = openSheet(nm(c.name),
    summary,
    Number(c.balance) > 0 ? h("button", { type: "button", class: "btn quiet", onclick: settle },
      sup ? T(`మొత్తం ₹${fmt(c.balance)} ఇచ్చాను`, `Paid all ₹${fmt(c.balance)}`) : T(`మొత్తం ₹${fmt(c.balance)} కట్టారు · క్లియర్`, `Paid all ₹${fmt(c.balance)} · clear`)) : null,
    h("div", { class: "set-h" }, sup ? T("డబ్బు ఇచ్చారు", "Money paid") : T("డబ్బు వచ్చింది", "Money received")),
    h("div", { class: "field" }, h("span", {}, "₹"), amount, modeSeg),
    h("button", { type: "button", class: "btn primary", onclick: receive }, sup ? T("ఇచ్చినట్టు రాయి", "Record payment") : T("జమ చేయి", "Record payment")),
    !sup && Number(c.balance) > 0 ? h("button", { type: "button", class: "btn quiet", onclick: remind }, icon("i-share"), T("గుర్తు చేయి", "Send reminder")) : null,
    c.entries.length ? h("button", { type: "button", class: "btn quiet", onclick: statement }, icon("i-share"), T("ఖాతా స్టేట్‌మెంట్ పంపు", "Share statement")) : null,
    !sup ? h("div", { class: "set-h" }, T("కట్టాల్సిన తేదీ", "Due date")) : null,
    !sup ? h("div", { class: "type-row" }, due) : null,
    h("div", { class: "set-h" }, T("ఫోన్", "Phone")),
    h("div", { class: "type-row" }, phone),
    unpaid.length ? h("div", { class: "set-h" }, `${T("ఇంకా కట్టాల్సిన బిల్లులు", "Bills still due")} · ${unpaidAll.length}`) : null,
    unpaid.length ? h("div", { class: "chips" }, unpaid.map((u) => h("button", { type: "button", onclick: () => openBill(u.billId) },
      `#${u.billId} · ${dayLabel(u.day)} · `, h("b", { class: "due" }, `₹${fmt(u.left)}`)))) : null,
    c.billList.length ? allBills : null,
    history.length ? h("div", { class: "set-h" }, T("రోజు వారీ ఖాతా", "Day by day")) : null,
    ...history);
}

// ---------------------------------------------------------------- bills: detail + share
function billText(b) {
  const head = [state.settings.shopName, state.settings.address, `${T("బిల్లు", "Bill")} #${b.id} · ${b.day} ${b.time || ""}`.trim()].filter(Boolean);
  const lines = b.bill.lines.map((l) => `${state.lang === "te" ? l.telugu : l.english}  ${l.qty_label} × ${l.rate_label} = ₹${l.amount}`);
  const pays = (b.payments || []).map((p) => `${MODE_LABEL(p.mode)} ₹${fmt(p.amount)}`).join(", ");
  return [...head, "", ...lines, "", `${T("మొత్తం", "Total")}: ₹${b.bill.payable}`, pays,
    b.customer ? `${T("కస్టమర్", "Customer")}: ${nm(b.customer)}` : ""].filter((x) => x !== undefined).join("\n").trim();
}

async function shareText(text, phone = "") {
  try {
    if (navigator.share) { await navigator.share({ text }); return; }
  } catch (e) { if (e?.name === "AbortError") return; }
  const digits = String(phone || "").replace(/\D/g, "");
  const wa = `https://wa.me/${digits.length === 10 ? `91${digits}` : digits}?text=${encodeURIComponent(text)}`;
  try { await navigator.clipboard.writeText(text); toast(T("కాపీ అయ్యింది", "Copied"), true); } catch { /* clipboard blocked */ }
  window.open(wa, "_blank");
}

async function openBill(id) {
  const b = await api(`/api/bills/${id}`);
  openSheet(`${T("బిల్లు", "Bill")} #${b.id}`,
    h("p", { class: "sub" }, `${b.day}  ${b.time}${b.customer ? `  ·  ${nm(b.customer)}` : ""}`),
    h("div", { class: "card" }, b.bill.lines.map((l) => h("div", { class: "row" }, tile(l.item),
      h("div", { class: "row-main" }, h("div", { class: "row-title" }, nameOf(l)), h("div", { class: "row-sub" }, `${l.qty_label} · ${l.rate_label}`)),
      h("div", { class: "row-amt" }, `₹${fmt(l.amount)}`)))),
    ...b.payments.map((p) => h("div", { class: "split-row" }, h("span", {}, MODE_LABEL(p.mode)), h("b", {}, `₹${fmt(p.amount)}`))),
    h("div", { class: "preview" }, h("span", {}, T("మొత్తం", "Total")), h("strong", {}, `₹${fmt(b.bill.payable)}`)),
    h("button", { type: "button", class: "btn primary", onclick: () => shareBillImage(b) }, icon("i-share"), T("బిల్లు చిత్రం పంపు", "Share bill image")),
    h("button", { type: "button", class: "btn quiet", onclick: () => shareText(billText(b)) }, T("టెక్స్ట్‌గా పంపు", "Share as text")),
    b.status === "VOIDED" ? h("p", { class: "warn" }, T("ఈ బిల్లు రద్దు చేయబడింది", "This bill was cancelled"))
      : h("button", { type: "button", class: "btn danger quiet", onclick: () => voidBill(b) }, T("ఈ బిల్లు రద్దు చేయి", "Cancel this bill")));
}

/** A wrong saved bill: confirm, then cancel it (credit and stock are put back). */
function voidBill(b) {
  const close = openSheet(T(`బిల్లు #${b.id} రద్దు చేయాలా?`, `Cancel bill #${b.id}?`),
    h("p", { class: "sub" }, T(`₹${fmt(b.bill.payable)} అమ్మకాల నుంచి తీసేస్తాను${b.customer ? `, ${b.customer} అప్పు తగ్గుతుంది` : ""}, స్టాక్ తిరిగి కలుస్తుంది.`,
      `₹${fmt(b.bill.payable)} leaves today's sales${b.customer ? `, ${nm(b.customer)}'s credit goes down` : ""}, and its stock goes back.`)),
    h("button", { type: "button", class: "btn danger", onclick: async () => {
      try { await api(`/api/bills/${b.id}/void`, { method: "POST" }); close(); vibrate(12); toast(T("బిల్లు రద్దు అయ్యింది", "Bill cancelled"), true); refreshCurrent(); }
      catch (e) { toast(e.message, false); }
    } }, T("అవును, రద్దు చేయి", "Yes, cancel it")));
}

// ---------------------------------------------------------------- settings
const seg = (options, current, onPick, label) => {
  const el = h("div", { class: "seg", role: "group", "aria-label": label }, options.map(([v, te, en]) =>
    h("button", { type: "button", "aria-pressed": String(v === current), onclick: (e) => {
      $$("button", el).forEach((b) => b.setAttribute("aria-pressed", String(b === e.currentTarget)));
      onPick(v);
    } }, T(te, en))));
  return el;
};
const toggle = (on, onFlip, label) => {
  const el = h("button", { type: "button", class: "switch", role: "switch", "aria-checked": String(on), "aria-label": label,
    onclick: () => { on = !on; el.setAttribute("aria-checked", String(on)); onFlip(on); } });
  return el;
};
async function saveSettings(fields) {
  state.settings = await api("/api/settings", { method: "PUT", body: JSON.stringify(fields) });
  applyShop();
}
function applyShop() {
  $("#shop-name").textContent = state.settings.shopName || "";
}

// ---------------------------------------------------------------- settings (full page)
// A grouped list like a phone's own Settings: profile card on top, then Business,
// Shop, Voice & AI, Security & data, Help. Each row opens its own page with a
// back link. Reports and the stock analysis live here now.
// solid tiles with a white line icon, as in a phone's own Settings
const SET_ICON = { reports: ["s-chart", "#0a84ff"], stock: ["s-box", "#ff9f0a"], expense: ["s-receipt", "#ff453a"],
  people: ["s-users", "#30b158"], shop: ["s-store", "#a35bd6"], pay: ["s-card", "#007aff"], gst: ["s-percent", "#5856d6"],
  voice: ["s-wave", "#ff375f"], lock: ["s-lock", "#8e8e93"], data: ["s-cloud", "#32ade6"], privacy: ["s-shield", "#34c759"],
  help: ["s-help", "#ff9500"], about: ["s-info", "#8e8e93"], profile: ["s-users", "#0a84ff"] };

function setIcon(name) {
  const [glyph, color] = SET_ICON[name] || ["s-info", "#8e8e93"];
  const el = h("span", { class: "set-ic", "aria-hidden": "true" }, icon(`i-${glyph}`));
  el.style.background = color;
  return el;
}
function setItem(icon, title, value, onclick, danger = false) {
  return h("button", { type: "button", class: `set-item ${danger ? "danger" : ""}`, onclick },
    setIcon(icon), h("span", { class: "set-title" }, title), value ? h("span", { class: "set-value" }, value) : null,
    h("span", { class: "chev", "aria-hidden": "true" }, "›"));
}
const setList = (title, ...items) => h("div", { class: "set-section" }, title ? h("div", { class: "set-h" }, title) : null,
  h("div", { class: "set-list" }, items.filter(Boolean)));
const row = (te, en, control, smallTe = "", smallEn = "") =>
  h("div", { class: "set-row" }, h("span", {}, T(te, en), smallEn ? h("small", {}, T(smallTe, smallEn)) : null), control);

function settingsPage(title, ...content) {
  go("settings");
  $("#settings-body").replaceChildren(
    h("button", { type: "button", class: "back-link", onclick: () => openSettings() }, h("span", { "aria-hidden": "true" }, "‹"), " ", T("సెట్టింగ్స్", "Settings")),
    h("h2", { class: "page-title" }, title), ...content.filter((c) => c != null && c !== false));
  window.scrollTo({ top: 0 });
}

function openSettings() {
  const st = state.settings;
  const p = st.profile || {};
  const key = sarvamKey();
  go("settings");
  const initials = nm(p.name || st.shopName || "M").trim().split(/\s+/).map((w) => [...w][0]).slice(0, 2).join("").toUpperCase();
  $("#settings-body").replaceChildren(
    h("h2", { class: "page-title" }, T("సెట్టింగ్స్", "Settings")),
    h("button", { type: "button", class: "profile-card", onclick: openProfile },
      h("span", { class: "avatar big", "aria-hidden": "true" }, initials),
      h("span", { class: "profile-text" }, h("b", {}, p.name ? nm(p.name) : T("ప్రొఫైల్ సెట్ చేయండి", "Set up your profile")),
        h("small", {}, [st.shopName, p.phone ? `+91 ${p.phone}` : ""].filter(Boolean).join(" · ") || T("పేరు, ఫోన్, షాప్", "Name, phone, shop"))),
      h("span", { class: "chev", "aria-hidden": "true" }, "›")),
    setList(T("వ్యాపారం", "Business"),
      setItem("reports", T("రిపోర్ట్ & విశ్లేషణ", "Reports & analytics"), T("లాభం, అమ్మకాలు", "Profit, sales"), () => go("book")),
      setItem("stock", T("స్టాక్ విశ్లేషణ", "Stock analysis"), "", () => go("stock")),
      setItem("expense", T("ఖర్చులు & రోజు ముగింపు", "Expenses & day close"), "", () => { state.period = "today"; go("book"); setTimeout(() => $(".actions")?.scrollIntoView({ behavior: "smooth", block: "center" }), 500); }),
      setItem("people", T("కస్టమర్లు & సప్లయర్లు", "Customers & suppliers"), "", () => go("khata"))),
    setList(T("షాప్", "Shop"),
      setItem("shop", T("షాప్ వివరాలు", "Shop details"), st.shopName || "", openShopPage),
      setItem("pay", T("చెల్లింపులు (UPI)", "Payments (UPI)"), st.upiId || T("లేదు", "Not set"), openPaymentsPage),
      setItem("gst", "GST", st.gstOn ? T("ఆన్", "On") : T("ఆఫ్", "Off"), openGstPage)),
    setList(T("వాయిస్ & AI", "Voice & AI"),
      setItem("voice", "Sarvam AI", key ? T("కనెక్ట్ అయ్యింది", "Connected") : T("కీ లేదు", "No key"), openVoicePage)),
    setList(T("భద్రత & డేటా", "Security & data"),
      setItem("lock", T("లాగిన్ & PIN", "Login & PIN"), pinRecord() ? T("ఆన్", "On") : T("ఆఫ్", "Off"), openPinSheet),
      setItem("data", T("డేటా & బ్యాకప్", "Data & backup"), "", openDataPage),
      setItem("privacy", T("ప్రైవసీ", "Privacy"), "", openPrivacy)),
    setList(T("సహాయం", "Help"),
      setItem("help", T("ఎలా వాడాలి", "How to use"), T("వాయిస్‌తో అడగండి", "Ask by voice"), openHelpPage),
      setItem("about", T("యాప్ గురించి", "About"), `v${APP_VERSION}`, () => settingsPage(T("యాప్ గురించి", "About"),
        h("div", { class: "about" }, h("div", { class: "welcome-mark", "aria-hidden": "true" }, "₹"), h("b", {}, `Vanik ${APP_VERSION}`),
          h("p", { class: "sub" }, T("వాయిస్‌తో బిల్లు, అప్పు, నిల్వ, లాభం. డేటా ఈ ఫోన్‌లోనే.", "Voice billing, credit, stock and profit. Your data stays on this phone.")))))),
    ...(pinRecord() ? [h("button", { type: "button", class: "btn quiet logout", onclick: logout }, T("లాగ్ అవుట్", "Log out"))] : []));
}
$("#open-settings").addEventListener("click", openSettings);

function openProfile() {
  const p = state.settings.profile || {};
  const name = h("input", { type: "text", value: p.name || "", autocomplete: "name", "aria-label": "Name" });
  const phone = h("input", { type: "tel", inputMode: "numeric", maxLength: 10, value: p.phone || "", autocomplete: "tel", "aria-label": "Phone" });
  const field = (label, input) => h("label", { class: "field text" }, h("span", {}, label), input);
  settingsPage(T("ప్రొఫైల్", "Profile"),
    h("div", { class: "set-group" }, field(T("పేరు", "Name"), name), field(T("ఫోన్", "Phone"), phone)),
    h("button", { type: "button", class: "btn primary", onclick: async () => {
      const ph = phone.value.replace(/\D/g, "");
      if (ph && ph.length !== 10) { toast(T("10 అంకెల ఫోన్ నంబర్", "A 10-digit phone number"), false); return; }
      await saveSettings({ profile: { ...p, name: name.value.trim(), phone: ph } });
      toast(T("సేవ్ అయ్యింది", "Saved"), true); openSettings();
    } }, T("సేవ్", "Save")),
    h("button", { type: "button", class: "btn quiet", onclick: openPinSheet }, T("PIN మార్చు", "Change PIN")),
    pinRecord() ? h("button", { type: "button", class: "btn quiet", onclick: logout }, T("లాగ్ అవుట్", "Log out")) : null,
    h("p", { class: "hint" }, T("ఈ అకౌంట్ ఈ ఫోన్‌లోనే ఉంటుంది; సర్వర్ లేదు. PIN మర్చిపోతే బ్యాకప్ నుంచి తిరిగి తెచ్చుకోవాలి.",
      "This account lives on this phone only; there is no server. If you forget the PIN you will need your backup.")));
}

function openShopPage() {
  const st = state.settings;
  const shopName = h("input", { type: "text", value: st.shopName || "", "aria-label": "Shop name" });
  const address = h("input", { type: "text", value: st.address || "", "aria-label": "Address" });
  settingsPage(T("షాప్ వివరాలు", "Shop details"),
    h("div", { class: "set-group" },
      h("label", { class: "field text" }, h("span", {}, T("షాప్ పేరు", "Shop name")), shopName),
      h("label", { class: "field text" }, h("span", {}, T("చిరునామా", "Address")), address),
      row("షాప్ రకం", "Shop type", seg([["veg", "కూరగాయలు", "Veg"], ["kirana", "కిరాణా", "Kirana"], ["both", "రెండూ", "Both"]],
        st.shopType || "both", (v) => saveSettings({ shopType: v }), "Shop type"))),
    h("p", { class: "hint" }, T("పేరు, చిరునామా బిల్లు చిత్రంలో కనిపిస్తాయి.", "Name and address appear on the bill image.")),
    h("button", { type: "button", class: "btn primary", onclick: async () => {
      await saveSettings({ shopName: shopName.value.trim(), address: address.value.trim() }); toast(T("సేవ్ అయ్యింది", "Saved"), true); openSettings();
    } }, T("సేవ్", "Save")));
}

function openPaymentsPage() {
  const st = state.settings;
  const upiId = h("input", { type: "text", value: st.upiId || "", placeholder: "name@okbank", autocomplete: "off", spellcheck: false, "aria-label": "UPI ID" });
  const upiName = h("input", { type: "text", value: st.upiName || "", placeholder: T("UPI లో కనిపించే పేరు", "Name shown in UPI"), "aria-label": "UPI name" });
  settingsPage(T("చెల్లింపులు", "Payments"),
    h("div", { class: "set-group" },
      h("label", { class: "field text" }, h("span", {}, "UPI ID"), upiId),
      h("label", { class: "field text" }, h("span", {}, T("పేరు", "Name")), upiName)),
    h("p", { class: "hint" }, T("UPI బటన్ నొక్కితే బిల్లు మొత్తంతో QR వస్తుంది. డబ్బు వచ్చిందో మీ UPI యాప్‌లో చూడండి.",
      "The UPI button shows a QR with the bill amount. Check your UPI app that the money arrived.")),
    h("button", { type: "button", class: "btn primary", onclick: async () => {
      const v = upiId.value.trim();
      if (v && !/^[\w.\-]{2,}@[a-zA-Z]{2,}$/.test(v)) { toast(T("UPI ID సరిగా లేదు", "That UPI ID doesn't look right"), false); return; }
      await saveSettings({ upiId: v, upiName: upiName.value.trim() }); toast(T("సేవ్ అయ్యింది", "Saved"), true); openSettings();
    } }, T("సేవ్", "Save")));
}

function openGstPage() {
  const st = state.settings;
  const gstin = h("input", { type: "text", value: st.gstin || "", placeholder: "GSTIN", autocomplete: "off", spellcheck: false, "aria-label": "GSTIN" });
  settingsPage("GST",
    h("div", { class: "set-group" },
      row("బిల్లులో GST చూపు", "Show GST on bills", toggle(Boolean(st.gstOn), (on) => saveSettings({ gstOn: on }), "GST"),
        "ధరల్లో GST కలిసి ఉంటుంది", "Prices include GST"),
      h("label", { class: "field text" }, h("span", {}, "GSTIN"), gstin)),
    h("p", { class: "hint" }, T("ప్రతి సరుకు రేటు: సరుకులు → సరుకు → GST రేటు. GST బిల్లులు ఇవ్వాలో లేదో మీ అకౌంటెంట్‌ని అడగండి.",
      "Each item's rate: Items → the item → GST rate. Ask your accountant whether you must issue GST invoices.")),
    h("button", { type: "button", class: "btn primary", onclick: async () => {
      await saveSettings({ gstin: gstin.value.trim().toUpperCase() }); toast(T("సేవ్ అయ్యింది", "Saved"), true); openSettings();
    } }, T("సేవ్", "Save")));
}

function openVoicePage() {
  const st = state.settings;
  const key = sarvamKey();
  const status = h("p", { class: "status-line", "aria-live": "polite" });
  const keyInput = h("input", { type: "password", placeholder: key ? `•••• ${key.slice(-4)}` : T("Sarvam API కీ", "Sarvam API key"),
    spellcheck: false, autocomplete: "off", "aria-label": "Sarvam API key" });
  settingsPage("Sarvam AI",
    h("div", { class: "set-group" },
      row("స్థితి", "Status", h("span", { class: `pill ${key ? "cash" : ""}` }, key ? T("కనెక్ట్", "Connected") : T("కీ లేదు", "No key"))),
      h("div", { class: "type-row", style: "padding-bottom:12px" }, keyInput,
        h("button", { type: "button", class: "btn primary", "aria-label": "Save key", onclick: () => {
          if (!keyInput.value.trim()) return;
          setSarvamKey(keyInput.value);
          state.sttFailed = false; state.sttFatal = false; state.sttErrors = 0; state.ttsFailed = false;
          resetUnderstanding(); refreshNet();
          keyInput.value = ""; keyInput.placeholder = `•••• ${sarvamKey().slice(-4)}`;
          status.textContent = T("కీ సేవ్ అయ్యింది", "Key saved");
        } }, "✓"))),
    h("div", { class: "set-h" }, T("వినడం & అర్థం", "Listening & understanding")),
    h("div", { class: "set-group" },
      h("div", { class: "set-row stack" },
        h("span", {}, T("అర్థం చేసుకునే విధానం", "Understanding"), h("small", {}, T(
          "ఆటో: ముందు AI, కుదరకపోతే నియమాలు. AI మాత్రమే: Sarvam ని పరీక్షించడానికి. నియమాలు మాత్రమే: ఇంటర్నెట్ లేకుండా.",
          "Auto: AI first, rules if it can't. AI only: to test Sarvam. Rules only: works offline."))),
        seg([["auto", "ఆటో", "Auto"], ["ai", "AI మాత్రమే", "AI only"], ["rules", "నియమాలు", "Rules only"]],
          ["auto", "ai", "rules"].includes(st.engine) ? st.engine : st.smart === false ? "rules" : "auto",
          (v) => { saveSettings({ engine: v, smart: v !== "rules" }); resetUnderstanding(); refreshNet(); }, "Understanding mode")),
      row("మాట్లాడే భాష", "Speech", seg([["te", "తెలుగు+EN", "Telugu+EN"], ["en", "English", "English"], ["auto", "ఆటో", "Auto"]],
        st.speech || "te", (v) => saveSettings({ speech: v }), "Speech language")),
      row("చేతులు లేకుండా", "Hands-free", toggle(Boolean(st.handsFree), (on) => saveSettings({ handsFree: on }), "Hands-free"),
        "జవాబు తర్వాత మళ్ళీ వింటుంది", "Listens again after each reply"),
      row("కొత్త పేర్లు నేర్చుకో", "Learn new names", toggle(st.learnNames !== false, (on) => saveSettings({ learnNames: on }), "Learn new names"),
        "AI గుర్తించిన పదం, బిల్లు సేవ్ అయ్యాకే గుర్తుంటుంది", "A word the AI matched is kept only after the bill is saved")),
    h("div", { class: "set-list", style: "margin-top:14px" },
      setItem("history", T("వాయిస్ లాగ్", "Voice log"), T("ఏమి వినిపించింది", "What was heard"), openVoiceLog)),
    h("div", { class: "set-h" }, T("జవాబు", "Replies")),
    h("div", { class: "set-group" },
      row("జవాబు వినిపించు", "Speak replies", toggle(state.voiceOn, (on) => { state.voiceOn = on; keep("mm-voice", on ? "1" : "0"); if (!on) stopSpeaking(); }, "Speak replies")),
      row("జవాబు భాష", "Reply in", seg([["spoken", "మాట్లాడిన భాష", "As spoken"], ["app", "యాప్ భాష", "App language"]],
        st.reply || "spoken", (v) => saveSettings({ reply: v }), "Reply language"))),
    h("button", { type: "button", class: "btn quiet", onclick: async () => {
      state.ttsFailed = false;
      try { await sarvamSpeak(T("నమస్తే. వణిక్ సిద్ధంగా ఉంది.", "Vanik is ready."), state.lang); status.textContent = "Sarvam ✓"; }
      catch (e) { status.textContent = e.message; }
    } }, T("వాయిస్ పరీక్ష", "Test voice")),
    isNative() ? h("button", { type: "button", class: "btn quiet", onclick: installVoices }, T("ఫోన్ వాయిస్ డౌన్‌లోడ్", "Download phone voice")) : null,
    key ? h("button", { type: "button", class: "btn danger", onclick: () => { setSarvamKey(""); resetUnderstanding(); refreshNet(); openVoicePage(); } }, T("Sarvam కీ తీసేయి", "Remove Sarvam key")) : null,
    status,
    h("p", { class: "hint" }, T("కీ dashboard.sarvam.ai లో తీసుకోండి.", "Get a key at dashboard.sarvam.ai.")));
}

function openDataPage() {
  const status = h("p", { class: "status-line", "aria-live": "polite" });
  const file = h("input", { type: "file", accept: "application/json,.json", hidden: true });
  file.addEventListener("change", async () => {
    const f = file.files?.[0];
    if (!f) return;
    try {
      await api("/api/restore", { method: "POST", body: JSON.stringify({ backup: await f.text() }) });
      toast(T("బ్యాకప్ తిరిగి వచ్చింది", "Backup restored"), true);
      setTimeout(() => location.reload(), 600);
    } catch (e) { status.textContent = e.message; }
  });
  settingsPage(T("డేటా & బ్యాకప్", "Data & backup"),
    h("p", { class: "sub" }, T("అన్నీ ఈ ఫోన్‌లోనే. వారానికి ఒకసారి బ్యాకప్ ఫైల్ సేవ్ చేసి WhatsApp/Drive లో పెట్టుకోండి.",
      "Everything is on this phone. Save a backup file every week and keep it on WhatsApp or Drive.")),
    h("button", { type: "button", class: "btn primary", onclick: downloadBackup }, T("బ్యాకప్ ఫైల్ సేవ్", "Save backup file")),
    h("button", { type: "button", class: "btn quiet", onclick: async () => {
      try { const r = await api("/api/demo", { method: "POST" }); toast(T(`నమూనా షాప్ సిద్ధం: ${r.bills} బిల్లులు`, `Sample shop ready: ${r.bills} bills`), true); go("book"); }
      catch (e) { toast(T("ఇప్పటికే బిల్లులు ఉన్నాయి. నమూనా ఖాళీ ఫోన్‌లో మాత్రమే.", "There are already bills. The sample only loads on an empty phone."), false); }
    } }, T("నమూనా షాప్ లోడ్ చేయి (డెమో)", "Load a sample shop (demo)")),
    h("button", { type: "button", class: "btn quiet", onclick: () => file.click() }, T("బ్యాకప్ నుంచి తిరిగి తెచ్చు", "Restore from backup")), file,
    h("button", { type: "button", class: "btn quiet", onclick: async () => {
      const t = todayIso();
      exportCsv("0000-01-01", t);
    } }, T("అన్ని బిల్లులు Excel/CSV", "All bills to Excel/CSV")),
    h("button", { type: "button", class: "btn danger", onclick: eraseEverything }, T("మొత్తం డేటా తీసేయి", "Erase all data")),
    status);
}

// What the app heard, who understood it and what it did; and the names it learnt.
async function openVoiceLog() {
  const { turns, learnt } = await api("/api/voicelog");
  const when = (iso) => new Date(iso).toLocaleString(state.lang === "te" ? "te-IN" : "en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  const removeName = async (entry, word) => {
    await api(`/api/names/${entry.key}`, { method: "DELETE", body: JSON.stringify({ word }) });
    toast(T(`"${word}" తీసేశాను`, `Removed "${word}"`), true);
    openVoiceLog();
  };
  settingsPage(T("వాయిస్ లాగ్", "Voice log"),
    h("p", { class: "sub" }, T("మీరు చెప్పింది ఫోన్ ఎలా విన్నదో (మొదటి లైన్), ఎవరు అర్థం చేసుకున్నారో, యాప్ ఏమి చేసిందో. తప్పుగా విన్నదా, తప్పుగా అర్థం చేసుకుందా అని ఇక్కడ తెలుస్తుంది.",
      "How the phone heard you (first line), who understood it, and what the app did. Shows whether a sentence was misheard or misread.")),
    h("div", { class: "set-h" }, T("నేర్చుకున్న పేర్లు", "Learnt names")),
    learnt.length ? h("div", { class: "set-group names-list" }, learnt.map((e) => h("div", { class: "set-row stack" },
      h("span", {}, T(e.telugu, e.english)),
      h("div", { class: "chips" }, e.names.map((w) => h("button", { type: "button", class: "chip", "aria-label": T(`${w} తీసేయి`, `Remove ${w}`),
        onclick: () => removeName(e, w) }, w, " ×"))))))
      : h("p", { class: "sub" }, T("ఇంకా లేవు", "None yet")),
    h("div", { class: "set-h" }, T("ఇటీవల విన్నవి", "Recently heard")),
    turns.length ? h("ol", { class: "vlog" }, turns.map((t) => h("li", { class: t.ok ? "" : "bad" },
      h("div", { class: "vlog-top" }, h("span", {}, when(t.at)), h("span", { class: `engine ${t.engine || "rules"}` },
        t.engine === "ai" ? "✦ AI" : T("నియమాలు", "Rules")), t.voice ? h("span", { class: "vlog-src" }, "🎤") : h("span", { class: "vlog-src" }, "⌨")),
      h("q", {}, t.heard),
      h("p", {}, state.lang === "te" ? t.te : t.en))))
      : h("p", { class: "sub" }, T("ఇంకా ఏమీ లేదు", "Nothing yet")),
    turns.length ? h("button", { type: "button", class: "btn quiet", onclick: async () => { await api("/api/voicelog", { method: "DELETE" }); openVoiceLog(); } },
      T("లాగ్ తుడిచేయి", "Clear the log")) : null);
}

function openHelpPage() {
  const topics = [["bill", "బిల్లు ఎలా చేయాలి", "Making a bill"], ["set_price", "ధర ఎలా పెట్టాలి", "Setting a price"],
    ["stock_add", "స్టాక్ ఎలా ఆడ్ చేయాలి", "Adding stock"], ["stock_adjust", "స్టాక్ ఎలా సరి చేయాలి", "Correcting stock"],
    ["credit", "అప్పు ఎలా రాయాలి", "Writing credit"], ["settle", "బాకీ జమ ఎలా చేయాలి", "Recording a payment"],
    ["upi", "UPI QR ఎలా", "UPI QR"], ["discount", "తగ్గింపు ఎలా", "Discount"], ["expense", "ఖర్చు ఎలా రాయాలి", "Expenses"],
    ["reports", "లాభం ఎలా చూడాలి", "Seeing profit"], ["history", "పాత బిల్లులు", "Old bills"], ["backup", "బ్యాకప్ ఎలా", "Backup"]];
  settingsPage(T("ఎలా వాడాలి", "How to use"),
    h("p", { class: "sub" }, T("ఏదైనా మైక్‌లో అడగండి: \"స్టాక్ ఎలా ఆడ్ చేయాలి\". యాప్ ఆ చోటు చూపించి చెబుతుంది.",
      "Ask anything at the mic: \"how do I add stock\". The app shows the spot and tells you.")),
    h("div", { class: "set-list" }, topics.map(([k, te, en]) => setItem("help", T(te, en), "", () => showHelp({ topic: k, ...HELP[k] })))));
}

// ---------------------------------------------------------------- pointing help
// Opens the screen, dims everything except the spot, and shows the steps beside it.
function showHelp(q) {
  const topic = HELP[q?.topic] ? q.topic : "overview";
  const help = HELP[topic];
  const steps = state.lang === "te" ? help.te : help.en;
  if (help.page === "settings") openDataPage(); else go(help.page);
  setTimeout(() => {
    $(".spot")?.remove();
    const target = help.target ? $(help.target) : null;
    const visible = target && target.offsetParent !== null;
    if (visible) target.scrollIntoView({ block: "center", behavior: "smooth" });
    setTimeout(() => {
      const r = visible ? target.getBoundingClientRect() : null;
      const ring = h("div", { class: "spot-ring" });
      const bubble = h("div", { class: "spot-bubble", role: "dialog", "aria-label": T("సహాయం", "Help") },
        h("ol", {}, steps.map((s) => h("li", {}, s))),
        h("button", { type: "button", class: "btn primary", onclick: () => spot.remove() }, T("సరే", "Got it")));
      const spot = h("div", { class: "spot", onclick: (e) => { if (e.target === spot) spot.remove(); } }, ring, bubble);
      if (r) {
        Object.assign(ring.style, { left: `${r.left - 8}px`, top: `${r.top - 8}px`, width: `${r.width + 16}px`, height: `${r.height + 16}px` });
        const below = r.top < window.innerHeight / 2;
        bubble.style[below ? "top" : "bottom"] = below ? `${r.bottom + 18}px` : `${window.innerHeight - r.top + 18}px`;
      } else {
        ring.hidden = true;
        spot.classList.add("center");
      }
      document.body.append(spot);
    }, visible ? 450 : 0);
  }, 420);
}

// ---------------------------------------------------------------- login
// A local account: name, phone, shop and a 4-digit PIN, kept on this phone.

function logout() {
  if (!pinRecord()) { openPinSheet(); return; }
  stopListening?.();
  lockScreen();
}


/**
 * A file the shopkeeper keeps or sends (backup, Excel/CSV, bill image). In the app it is
 * written to the phone and handed to Android's share sheet (Drive, WhatsApp, Files...);
 * a WebView can't download. In a browser it is downloaded.
 */
async function saveFile(name, data, mime, text = "") {
  const P = window.Capacitor?.Plugins;
  if (isNative() && P?.Filesystem && P?.Share) {
    try {
      const isText = typeof data === "string";
      const written = await P.Filesystem.writeFile({ path: name, directory: "CACHE", recursive: true,
        data: isText ? data : await blobBase64(data), ...(isText ? { encoding: "utf8" } : {}) });
      await P.Share.share({ title: name, text: text || undefined, files: [written.uri], dialogTitle: T("ఎక్కడ సేవ్/పంపాలి?", "Save or send to") });
      return true;
    } catch (e) {
      if (/cancel/i.test(String(e?.message || e))) return false;
      toast(T("ఫైల్ పంపలేకపోయాను: ", "Couldn't share the file: ") + (e?.message || e), false);
      return false;
    }
  }
  const url = URL.createObjectURL(typeof data === "string" ? new Blob([data], { type: mime }) : data);
  const a = h("a", { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
  return true;
}
const blobBase64 = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(",")[1]);
  r.onerror = reject;
  r.readAsDataURL(blob);
});

async function downloadBackup() {
  const ok = await saveFile(`vanik-backup-${todayIso()}.json`, exportNotebook(), "application/json");
  if (ok) toast(T("బ్యాకప్ సిద్ధం. Google Drive లేదా WhatsApp లో సేవ్ చేయండి.", "Backup ready. Keep it in Google Drive or WhatsApp."), true, 4000);
}

function eraseEverything() {
  const typed = h("input", { type: "text", autocomplete: "off", "aria-label": "Confirm", placeholder: "DELETE" });
  const close = openSheet(T("మొత్తం డేటా తీసేయాలా?", "Erase all data?"),
    h("p", { class: "sub" }, T("బిల్లులు, అప్పులు, ధరలు, సరుకులు, వాయిస్ లాగ్, PIN, Sarvam కీ అన్నీ ఈ ఫోన్ నుంచి పోతాయి. ముందు బ్యాకప్ సేవ్ చేయండి. నిర్ధారించడానికి DELETE అని టైప్ చేయండి.",
      "Bills, credit, prices, items, the voice log, the PIN and the Sarvam key are removed from this phone. Save a backup first. Type DELETE to confirm.")),
    h("div", { class: "type-row" }, typed),
    h("button", { type: "button", class: "btn danger", onclick: async () => {
      if (typed.value.trim().toUpperCase() !== "DELETE") { typed.focus(); return; }
      await api("/api/erase", { method: "POST" });
      // everything else this app keeps on the phone goes too: voice log, PIN, key, choices
      try { Object.keys(localStorage).filter((k) => k.startsWith("mandimate:") || k.startsWith("mm-")).forEach((k) => localStorage.removeItem(k)); } catch { /* blocked */ }
      close(); location.reload();
    } }, T("తీసేయి", "Erase")));
}

function openPrivacy() {
  const te = [
    ["ఫోన్‌లోనే ఉంటుంది", ["బిల్లులు, కస్టమర్ పేర్లు, ఫోన్ నంబర్లు, అప్పులు, ధరలు, సరుకులు: అన్నీ ఈ ఫోన్‌లో మాత్రమే సేవ్ అవుతాయి. మాకు సర్వర్ లేదు, అకౌంట్ లేదు, ట్రాకింగ్ లేదు, యాడ్స్ లేవు."]],
    ["Sarvam AI కి ఏం వెళ్తుంది", ["మీరు Sarvam కీ పెడితేనే: మైక్ నొక్కినప్పుడు రికార్డ్ అయిన మీ మాట (ఆడియో), దాని టెక్స్ట్, యాప్ చెప్పే జవాబు టెక్స్ట్ Sarvam AI కి వెళ్తాయి.",
      "అర్థం చేసుకోవడానికి ప్రస్తుత బిల్లు, సరుకుల లిస్ట్, కస్టమర్ పేర్లు కూడా పంపుతాము. ఫోన్ నంబర్లు, పాత బిల్లులు పంపము.",
      "Sarvam ఆ డేటాను ఎంత కాలం ఉంచుతుందో వారి అకౌంట్ సెట్టింగ్స్ (Data policy) మరియు వారి ప్రైవసీ పాలసీ నిర్ణయిస్తాయి. sarvam.ai లో చూడండి."]],
    ["Sarvam కీ లేకపోతే", ["ఫోన్‌లోని Google/Android స్పీచ్ వాడతాము. అది మీ ఆడియోను Google కి పంపవచ్చు; అది ఫోన్ సెట్టింగ్స్, Google పాలసీ ప్రకారం."]],
    ["మీ నియంత్రణ", ["సెట్టింగ్స్‌లో: బ్యాకప్ ఫైల్ సేవ్, తిరిగి తెచ్చు, మొత్తం డేటా తీసేయి, Sarvam కీ తీసేయి.",
      "యాప్ అన్‌ఇన్‌స్టాల్ చేస్తే ఫోన్‌లోని డేటా పోతుంది."]],
    ["కస్టమర్ల గురించి", ["కస్టమర్ పేరు, నంబర్ సేవ్ చేసే ముందు వారికి చెప్పండి. బాకీ గుర్తు మెసేజ్ మీరు నొక్కినప్పుడు మాత్రమే, మీ WhatsApp/SMS ద్వారా వెళ్తుంది."]],
  ];
  const en = [
    ["Stays on this phone", ["Bills, customer names, phone numbers, credit, prices and items are saved only on this phone. There is no Vanik server, no account, no tracking and no ads."]],
    ["What goes to Sarvam AI", ["Only if you add a Sarvam key: the audio recorded while the mic is on, its text, and the text of the app's spoken replies go to Sarvam AI.",
      "To understand you, the current bill, the item list and customer names are sent too. Phone numbers and past bills are not.",
      "How long Sarvam keeps this is set by the Sarvam account's data policy and Sarvam's privacy policy; see sarvam.ai."]],
    ["Without a Sarvam key", ["The phone's own Google/Android speech is used. It may send your audio to Google, under your phone settings and Google's policy."]],
    ["Your control", ["In Settings: save a backup file, restore it, erase all data, remove the Sarvam key.",
      "Uninstalling the app deletes the data on this phone."]],
    ["About your customers", ["Tell customers before saving their name or number. Reminders are sent only when you tap, through your own WhatsApp/SMS."]],
  ];
  openSheet(T("ప్రైవసీ", "Privacy"), h("div", { class: "legal" }, (state.lang === "te" ? te : en).map(([title, paras]) =>
    h("div", {}, h("h4", {}, title), ...paras.map((p) => h("p", {}, p))))));
}


// ---------------------------------------------------------------- UPI QR
// A standard UPI payment link (upi://pay?pa=…&pn=…&am=…&cu=INR) drawn as a QR. Any
// UPI app can scan it with the amount filled in. The app cannot see whether the
// money arrived: the shopkeeper checks their UPI app, then taps "Received".
function upiLink(amount, note = "") {
  const st = state.settings;
  const q = new URLSearchParams({ pa: st.upiId, pn: st.upiName || st.shopName || "Shop", am: Number(amount).toFixed(2), cu: "INR" });
  if (note) q.set("tn", note.slice(0, 40));
  return `upi://pay?${q.toString()}`;
}

function qrCanvas(text, size = 220) {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const quiet = 4;
  const scale = Math.floor(size / (n + quiet * 2));
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = (n + quiet * 2) * scale;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#000";
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
  return canvas;
}

async function openUpi() {
  const bill = (await api("/api/bill")).bill;
  if (!bill) return;
  if (!state.settings.upiId) {
    // no UPI ID yet: save as a UPI sale, as before, and point to the setting once
    await confirmWith({ payment_mode: "upi" });
    if (!state.upiHint) { state.upiHint = true; toast(T("సెట్టింగ్స్‌లో UPI ID పెడితే QR చూపిస్తాను", "Add your UPI ID in Settings to show a QR"), true, 4000); }
    return;
  }
  const canvas = qrCanvas(upiLink(bill.payable, `${state.settings.shopName || ""} bill`), 260);
  canvas.className = "qr";
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", `UPI QR ₹${bill.payable}`);
  const close = openSheet(T("UPI తో చెల్లించండి", "Pay by UPI"),
    h("div", { class: "qr-wrap" }, canvas,
      h("div", { class: "qr-amt" }, `₹${fmt(bill.payable)}`),
      h("div", { class: "row-sub" }, `${state.settings.upiName || state.settings.shopName || ""} · ${state.settings.upiId}`)),
    h("p", { class: "hint", style: "text-align:center" }, T("మీ UPI యాప్‌లో డబ్బు వచ్చిందో చూసి, తర్వాత నొక్కండి.", "Check your UPI app for the money, then tap below.")),
    h("button", { type: "button", class: "btn primary", onclick: async () => { if (await confirmWith({ payment_mode: "upi" })) close(); } }, T("డబ్బు వచ్చింది · సేవ్", "Received · Save")));
}
$("[data-pay=upi]").replaceWith($("[data-pay=upi]").cloneNode(true)); // drop the direct-save handler
$("[data-pay=upi]").addEventListener("click", openUpi);

// ---------------------------------------------------------------- bill as an image
function gstLines(b) {
  const st = state.settings;
  if (!st.gstOn) return [];
  const rates = st.gst || {};
  const byRate = {};
  const share = Number(b.bill.payable) / Math.max(1, Number(b.bill.total));
  for (const l of b.bill.lines) {
    const r = Number(rates[l.item] || 0);
    if (!r) continue;
    const gross = Number(l.amount) * share; // prices include GST
    const tax = (gross * r) / (100 + r);
    byRate[r] = (byRate[r] || 0) + tax;
  }
  return Object.entries(byRate).map(([r, tax]) => [`GST ${r}% (CGST ${r / 2}% + SGST ${r / 2}%) ${T("లోపల", "incl.")}`, `₹${tax.toFixed(2)}`]);
}

async function billImage(b) {
  const W = 576, pad = 32, lh = 34;
  const st = state.settings;
  const rows = b.bill.lines.map((l) => [`${nameOf(l)}  ${l.qty_label} × ${l.rate_label}`, `₹${fmt(l.amount)}`]);
  const extra = [
    ...(b.bill.discount ? [[T("తగ్గింపు", "Discount"), `−₹${fmt(b.bill.discount)}`]] : []),
    ...(Number(b.bill.round_off) ? [[T("రౌండ్ ఆఫ్", "Round off"), `₹${b.bill.round_off}`]] : []),
  ];
  const pays = (b.payments || []).map((p) => [MODE_LABEL(p.mode), `₹${fmt(p.amount)}`]);
  const gst = gstLines(b);
  const owes = (b.payments || []).find((p) => p.mode === "credit");
  const showQr = st.upiId && owes;
  const H = pad * 2 + 120 + (rows.length + extra.length + pays.length + gst.length) * lh + 140 + (showQr ? 300 : 0);
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const x = c.getContext("2d");
  x.fillStyle = "#fff"; x.fillRect(0, 0, W, H);
  x.fillStyle = "#1d1d1f";
  const font = (size, weight = 400) => { x.font = `${weight} ${size}px "Noto Sans Telugu", "Noto Sans", system-ui, sans-serif`; };
  let y = pad + 30;
  font(30, 700); x.fillText(st.shopName || "Vanik", pad, y);
  if (st.address) { font(20, 400); y += 28; x.fillText(String(st.address).slice(0, 60), pad, y); }
  font(18); x.fillStyle = "#6e6e73";
  y += 30; x.fillText(`${T("బిల్లు", "Bill")} #${b.id} · ${b.day} ${b.time || ""}${b.customer ? ` · ${nm(b.customer)}` : ""}`, pad, y);
  if (st.gstOn && st.gstin) { y += 26; x.fillText(`GSTIN ${st.gstin}`, pad, y); }
  y += 20; x.fillStyle = "#e5e5ea"; x.fillRect(pad, y, W - pad * 2, 2);
  const row = (l, r, bold = false, color = "#1d1d1f") => {
    y += lh; font(20, bold ? 700 : 400); x.fillStyle = color;
    x.fillText(l, pad, y, W - pad * 2 - 140);
    x.textAlign = "right"; x.fillText(r, W - pad, y); x.textAlign = "left";
  };
  rows.forEach(([l, r]) => row(l, r));
  extra.forEach(([l, r]) => row(l, r, false, "#6e6e73"));
  y += 14; x.fillStyle = "#e5e5ea"; x.fillRect(pad, y, W - pad * 2, 2);
  y += 12; font(30, 700); row(T("మొత్తం", "Total"), `₹${fmt(b.bill.payable)}`, true);
  pays.forEach(([l, r]) => row(l, r, false, "#6e6e73"));
  gst.forEach(([l, r]) => row(l, r, false, "#6e6e73"));
  if (showQr) {
    const q = qrCanvas(upiLink(owes.amount, `Bill ${b.id}`), 240);
    y += 24; x.drawImage(q, (W - q.width) / 2, y); y += q.height + 6;
    font(16); x.fillStyle = "#6e6e73"; x.textAlign = "center";
    x.fillText(T(`బాకీ ₹${fmt(owes.amount)} · UPI తో కట్టండి`, `Pay the ₹${fmt(owes.amount)} due by UPI`), W / 2, y); x.textAlign = "left";
  }
  y += 40; font(15); x.fillStyle = "#8e8e93"; x.fillText(T("ధన్యవాదాలు · Vanik", "Thank you · Vanik"), pad, y);
  const out = document.createElement("canvas"); // trim to what was drawn
  out.width = W; out.height = Math.min(H, y + pad);
  out.getContext("2d").drawImage(c, 0, 0);
  return new Promise((res) => out.toBlob(res, "image/png"));
}

async function shareBillImage(b) {
  const blob = await billImage(b);
  if (isNative()) { await saveFile(`bill-${b.id}.png`, blob, "image/png", billText(b)); return; }
  const file = new File([blob], `bill-${b.id}.png`, { type: "image/png" });
  try {
    if (navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file], text: billText(b) }); return; }
  } catch (e) { if (e?.name === "AbortError") return; }
  if (await saveFile(file.name, blob, "image/png")) toast(T("బిల్లు చిత్రం డౌన్‌లోడ్ అయ్యింది", "Bill image downloaded"), true);
}

// ---------------------------------------------------------------- app lock (PIN)
// The PIN is never stored: only a salted SHA-256 of it, on this phone.
const PIN_KEY = "mm-pin";
async function pinHash(pin, salt) {
  const data = new TextEncoder().encode(`${salt}:${pin}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
const pinRecord = () => { try { return JSON.parse(localStorage.getItem(PIN_KEY) || "null"); } catch { return null; } };
async function setPin(pin) {
  if (!pin) { try { localStorage.removeItem(PIN_KEY); } catch { /* blocked */ } return; }
  const salt = [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, "0")).join("");
  keep(PIN_KEY, JSON.stringify({ salt, hash: await pinHash(pin, salt) }));
}

let hiddenAt = 0;
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    hiddenAt = Date.now();
    cancelVoiceCalls();
    if (state.phase !== "idle") { state.gen++; try { stopListening(); } catch { /* not listening */ } setPhase("idle"); }
    hush();
  }
  else if (Date.now() - hiddenAt > 60000) lockScreen(); // back after a minute away
});

function openPinSheet() {
  const has = Boolean(pinRecord());
  const pin = h("input", { type: "password", inputMode: "numeric", maxLength: 4, pattern: "[0-9]*", autocomplete: "off", placeholder: "••••", "aria-label": "PIN" });
  const again = h("input", { type: "password", inputMode: "numeric", maxLength: 4, pattern: "[0-9]*", autocomplete: "off", placeholder: T("మళ్ళీ", "again"), "aria-label": "Repeat PIN" });
  const close = openSheet(T("యాప్ లాక్", "App lock"),
    h("p", { class: "sub" }, T("యాప్ తెరిచినప్పుడు, ఒక నిమిషం తర్వాత తిరిగి వచ్చినప్పుడు 4 అంకెల PIN అడుగుతుంది. PIN మర్చిపోతే యాప్ డేటా తీసేయాల్సి వస్తుంది: బ్యాకప్ ఉంచుకోండి.",
      "Asks for a 4-digit PIN when the app opens or comes back after a minute. A forgotten PIN means clearing the app's data, so keep a backup.")),
    h("div", { class: "type-row" }, pin), h("div", { class: "type-row", style: "margin-top:10px" }, again),
    h("button", { type: "button", class: "btn primary", onclick: async () => {
      if (!/^\d{4}$/.test(pin.value) || pin.value !== again.value) { toast(T("4 అంకెలు, రెండుసార్లు ఒకటే", "4 digits, the same twice"), false); return; }
      await setPin(pin.value); close(); toast(T("PIN పెట్టాను", "PIN set"), true);
    } }, T("PIN పెట్టు", "Set PIN")),
    has ? h("button", { type: "button", class: "btn danger", onclick: async () => { await setPin(""); close(); toast(T("లాక్ తీసేశాను", "Lock removed"), true); } }, T("లాక్ తీసేయి", "Remove lock")) : null);
}

// ---------------------------------------------------------------- barcode
// The camera reads barcodes with the browser's BarcodeDetector where the phone
// offers it. Each code is linked to an item once; then scanning adds one of it.
async function scanBarcode() {
  if (!("BarcodeDetector" in window)) {
    toast(T("ఈ ఫోన్‌లో బార్‌కోడ్ స్కానింగ్ అందుబాటులో లేదు", "Barcode scanning isn't available on this phone"), false, 4000);
    return null;
  }
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } }); }
  catch { toast(T("కెమెరా అనుమతి లేదు", "Camera blocked"), false); return null; }
  const detector = new BarcodeDetector();
  const video = h("video", { playsInline: true, muted: true, autoplay: true, class: "scan-video" });
  video.srcObject = stream;
  return new Promise((resolve) => {
    let done = false;
    const finish = (code) => {
      if (done) return;
      done = true;
      stream.getTracks().forEach((t) => t.stop());
      close();
      resolve(code);
    };
    const close = openSheet(T("బార్‌కోడ్ స్కాన్", "Scan barcode"), h("div", { class: "scan-wrap" }, video, h("i", { class: "scan-line" })),
      h("button", { type: "button", class: "btn quiet", onclick: () => finish(null) }, T("రద్దు", "Cancel")));
    const tick = async () => {
      if (done) return;
      try {
        const found = await detector.detect(video);
        if (found.length) { vibrate(20); finish(found[0].rawValue); return; }
      } catch { /* frame not ready */ }
      setTimeout(tick, 250);
    };
    video.addEventListener("loadeddata", tick, { once: true });
  });
}

async function scanToBill() {
  const code = await scanBarcode();
  if (!code) return;
  try { handleResult(await api("/api/scan", { method: "POST", body: JSON.stringify({ code, lang: state.lang }) })); }
  catch {
    toast(T("ఈ బార్‌కోడ్ తెలియదు. సరుకులు → సరుకు → బార్‌కోడ్ లింక్ చేయండి.", "Unknown barcode. Link it in Items → item → Barcode."), false, 5000);
  }
}

// ---------------------------------------------------------------- stock analysis page
// What the stock is worth, what runs out when, what to buy, what sits unsold.
// Every part answers a voice question too, and a question scrolls to its part.
const STATUS = {
  out: ["అయిపోయింది", "Out", "⛔"], low: ["తక్కువ", "Low", "⚠"], ok: ["సరిపోతుంది", "OK", "✓"],
  over: ["ఎక్కువ నిల్వ", "Overstock", "▲"], dead: ["అమ్ముడుపోవట్లేదు", "Not selling", "■"],
};
const unitTe = (u) => ({ kg: "కిలో", L: "లీటర్", pcs: "", bunches: "కట్టలు", packets: "ప్యాకెట్లు" }[u] ?? u);
const qtyText = (r, q = r.qty) => `${fmt(q)} ${state.lang === "te" ? unitTe(r.unit) : r.unit}`.trim();
// below zero: more was sold than was ever entered as stock
const haveText = (r) => (Number(r.qty) < 0
  ? T(`నిల్వ రాయకుండా ${qtyText(r, String(-Number(r.qty)))} అమ్మారు`, `${qtyText(r, String(-Number(r.qty)))} sold beyond recorded stock`)
  : qtyText(r));
const status = (r) => h("span", { class: `status ${r.status}` }, `${STATUS[r.status][2]} ${T(STATUS[r.status][0], STATUS[r.status][1])}`);
const daysText = (r) => (r.days_left == null ? "" : T(`${r.days_left} రోజులు వస్తుంది`, `lasts ${r.days_left} days`));

function stockRow(r, sub, right) {
  return h("button", { type: "button", class: "row", onclick: () => openVeg(ITEMS[r.item]) }, tile(r.item),
    h("div", { class: "row-main" }, h("div", { class: "row-title" }, state.lang === "te" ? r.telugu : r.english),
      h("div", { class: "row-sub" }, sub)),
    right);
}

async function loadStock(focus = null) {
  const r = await api("/api/stock-report");
  countTo($("#stock-total"), "stock", r.value);
  $("#stock-sub").textContent = r.items ? T(`${r.items} సరుకులు నిల్వలో`, `${r.items} items in stock`) : "";
  $("#stock-tiles").replaceChildren(
    statTile(T("తక్కువ / అయిపోయినవి", "Low / out"), String(r.low + r.out), null),
    statTile(T("అమ్ముడుపోనివి (విలువ)", "Not selling (value)"), `₹${fmt(Number(r.dead_value).toFixed(0))}`, null),
    statTile(T("ఈ నెల కొన్నది", "Bought this month"), `₹${fmt(Number(r.bought_this_month).toFixed(0))}`, null),
    statTile(T("ఎక్కువ నిల్వ", "Overstocked"), String(r.over.length), null, T("60+ రోజులు", "60+ days")));
  const body = [];
  const section = (id, title, ...content) => body.push(h("div", { id: `sec-${id}`, class: "stock-sec" }, h("div", { class: "section-h" }, title), ...content));
  if (!r.items) {
    body.push(h("div", { class: "empty" }, h("p", {}, T("ఇంకా నిల్వ రాయలేదు. చెప్పండి: \"50 కిలో బియ్యం వచ్చింది, కిలో 45\"",
      "No stock yet. Say: \"50 kilo rice came, 45 a kilo\""))));
  } else {
    if (r.running_out.length) section("running_out", T("అయిపోతున్నవి", "Running out"),
      h("div", { class: "card" }, r.running_out.map((x) => stockRow(x, [haveText(x), daysText(x)].filter(Boolean).join(" · "), status(x)))));
    if (r.reorder.length) section("reorder", T("వచ్చే 7 రోజులకు కొనాల్సినవి", "Buy for the next 7 days"),
      h("div", { class: "card" }, r.reorder.map((x) => stockRow(x, `${Number(x.qty) < 0 ? haveText(x) : `${T("ఉంది", "have")} ${qtyText(x)}`} · ${T("రోజుకు", "sells")} ${qtyText(x, x.per_day)}${T("", "/day")}`,
        h("div", { class: "row-amt" }, `+${qtyText(x, x.reorder)}`)))),
      h("button", { type: "button", class: "btn quiet", onclick: () => shareText([`${state.settings.shopName || ""} · ${T("కొనాల్సిన సరుకు", "Order list")}`, "",
        ...r.reorder.map((x) => `${state.lang === "te" ? x.telugu : x.english}  ${qtyText(x, x.reorder)}`)].join("\n")) }, icon("i-share"), T("లిస్ట్ పంపు (సప్లయర్‌కు)", "Send list to supplier")));
    if (r.fast.length) {
      const max = Math.max(1, ...r.fast.map((x) => Number(x.sold7)));
      section("fast", T("వేగంగా అమ్ముడుపోతున్నవి (7 రోజులు)", "Selling fastest (7 days)"),
        h("div", { class: "card" }, r.fast.map((x) => {
          const bar = h("i", {}); bar.style.width = `${(Number(x.sold7) / max) * 100}%`;
          return h("button", { type: "button", class: "row", onclick: () => openVeg(ITEMS[x.item]) }, tile(x.item),
            h("div", { class: "row-main" }, h("div", { class: "row-title" }, state.lang === "te" ? x.telugu : x.english),
              h("div", { class: "row-sub" }, [qtyText(x, x.sold7) + T(" అమ్మారు", " sold"), daysText(x)].filter(Boolean).join(" · ")), h("div", { class: "bar-mini" }, bar)),
            h("div", { class: "row-amt" }, qtyText(x)));
        })));
    }
    if (r.by_value.length) {
      const max = Math.max(1, ...r.by_value.map((x) => Number(x.value)));
      section("value", T("ఏ సరుకులో ఎంత డబ్బు ఉంది", "Where the money is"),
        h("div", { class: "card" }, r.by_value.map((x) => {
          const bar = h("i", {}); bar.style.width = `${(Number(x.value) / max) * 100}%`;
          return h("button", { type: "button", class: "row", onclick: () => openVeg(ITEMS[x.item]) }, tile(x.item),
            h("div", { class: "row-main" }, h("div", { class: "row-title" }, state.lang === "te" ? x.telugu : x.english),
              h("div", { class: "row-sub" }, `${qtyText(x)} × ₹${fmt(x.cost)}`), h("div", { class: "bar-mini" }, bar)),
            h("div", { class: "row-amt" }, `₹${fmt(Number(x.value).toFixed(0))}`));
        })));
    }
    if (r.dead.length) section("dead", T("30 రోజుల్లో అమ్ముడుపోనివి", "Not sold in 30 days"),
      h("div", { class: "card" }, r.dead.map((x) => stockRow(x, qtyText(x), h("div", { class: "row-amt" }, `₹${fmt(Number(x.value).toFixed(0))}`)))),
      h("p", { class: "hint" }, T("ఈ సరుకులో డబ్బు ఇరుక్కుపోయింది: తగ్గింపు ధరకు అమ్మండి లేదా తక్కువ తెప్పించండి.", "Money is stuck here: sell at a discount or order less.")));
    section("all", T("మొత్తం నిల్వ", "All stock"), h("div", { class: "card stock-table" },
      h("table", {}, h("thead", {}, h("tr", {}, [T("సరుకు", "Item"), T("నిల్వ", "Stock"), T("రోజులు", "Days"), T("విలువ", "Value")].map((t) => h("th", {}, t)))),
        h("tbody", {}, r.all.map((x) => h("tr", { onclick: () => openVeg(ITEMS[x.item]) },
          h("td", {}, h("span", { class: `dot ${x.status}`, title: T(STATUS[x.status][0], STATUS[x.status][1]) }), state.lang === "te" ? x.telugu : x.english),
          h("td", {}, Number(x.qty) < 0 ? "0*" : qtyText(x)), h("td", {}, x.days_left ?? "—"), h("td", {}, `₹${fmt(Number(x.value).toFixed(0))}`)))))));
    if (r.purchases.length) section("purchases", T("ఇటీవల వచ్చిన సరుకు", "Recent stock in"),
      h("div", { class: "card" }, r.purchases.map((p) => h("div", { class: "row" }, tile(p.item),
        h("div", { class: "row-main" }, h("div", { class: "row-title" }, state.lang === "te" ? p.telugu : p.english),
          h("div", { class: "row-sub" }, `${p.day.slice(5)} · ${fmt(p.qty)} ${p.unit}${p.supplier ? ` · ${p.supplier}` : ""}${p.paid === "credit" ? T(" · అప్పు", " · on credit") : ""}`)),
        h("div", { class: "row-amt" }, p.total ? `₹${fmt(p.total)}` : "—")))));
  }
  body.push(h("p", { class: "hint voice-hint" }, T("వాయిస్‌తో: \"స్టాక్ విలువ ఎంత\" · \"ఏమి అయిపోతున్నాయి\" · \"ఏమి కొనాలి\" · \"బియ్యం ఇంకా ఎన్ని రోజులు\" · \"ఏవి అమ్ముడుపోవట్లేదు\"",
    "By voice: \"stock value\" · \"what is running out\" · \"what should I buy\" · \"how many days will rice last\" · \"what is not selling\"")));
  $("#stock-body").replaceChildren(...body);
  if (focus) {
    const id = { running_out: "running_out", reorder: "reorder", dead: "dead", value: "value", days_left: "all", item: "all" }[focus];
    const el = id && $(`#sec-${id}`);
    if (el) setTimeout(() => { el.scrollIntoView({ behavior: "smooth", block: "start" }); el.classList.add("flash"); setTimeout(() => el.classList.remove("flash"), 1600); }, 350);
  }
}
$$("[data-goto]").forEach((b) => b.addEventListener("click", () => go(b.dataset.goto)));
$$("[data-back=settings]").forEach((b) => b.addEventListener("click", () => openSettings()));

// ---------------------------------------------------------------- old bills
// Every saved bill: pick a period and a payment type, search by customer, item
// or bill number; bills are grouped by day with that day's total. Voice:
// "నిన్నటి బిల్లులు", "UPI బిల్లులు", "బిల్లు 12 చూపించు".
state.hist = { period: "all", mode: "all" }; // newest first, every bill
const HIST_RANGE = () => {
  const t = todayIso();
  const add = (d, n) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  return { today: [t, t], yesterday: [add(t, -1), add(t, -1)], week: [add(t, -6), t], month: [`${t.slice(0, 8)}01`, t], all: ["0000-01-01", "9999-12-31"] }[state.hist.period];
};

const HIST_PERIODS = [["today", "ఈరోజు", "Today"], ["yesterday", "నిన్న", "Yesterday"], ["week", "7 రోజులు", "Last 7 days"],
  ["month", "ఈ నెల", "This month"], ["all", "అన్నీ", "All time"]];
const HIST_MODES = [["all", "అన్ని చెల్లింపులు", "All payments"], ["cash", "నగదు", "Cash"], ["upi", "UPI", "UPI"], ["credit", "అప్పు", "Credit"]];

/** Small chips under the search for what is filtered, each with x to clear it. */
function renderHistFilters() {
  const chips = [];
  const p = HIST_PERIODS.find(([k]) => k === state.hist.period);
  const m = HIST_MODES.find(([k]) => k === state.hist.mode);
  if (state.hist.period !== "all") chips.push(h("button", { type: "button", class: "chip", onclick: () => { state.hist.period = "all"; loadHistory(); } }, T(p[1], p[2]), h("span", { "aria-hidden": "true" }, " ×")));
  if (state.hist.mode !== "all") chips.push(h("button", { type: "button", class: "chip", onclick: () => { state.hist.mode = "all"; loadHistory(); } }, T(m[1], m[2]), h("span", { "aria-hidden": "true" }, " ×")));
  $("#hist-active").replaceChildren(...chips);
  $("#hist-badge").hidden = !chips.length;
  $("#hist-badge").textContent = String(chips.length);
}

function openHistFilters() {
  let period = state.hist.period, mode = state.hist.mode;
  const pick = (list, current, onPick) => {
    const el = h("div", { class: "option-grid", role: "radiogroup" }, list.map(([k, te, en]) =>
      h("button", { type: "button", role: "radio", "aria-checked": String(k === current), onclick: (e) => {
        $$("button", el).forEach((b) => b.setAttribute("aria-checked", String(b === e.currentTarget))); onPick(k);
      } }, T(te, en))));
    return el;
  };
  const close = openSheet(T("ఫిల్టర్లు", "Filters"),
    h("div", { class: "set-h" }, T("సమయం", "Period")), pick(HIST_PERIODS, period, (k) => { period = k; }),
    h("div", { class: "set-h" }, T("చెల్లింపు", "Payment")), pick(HIST_MODES, mode, (k) => { mode = k; }),
    h("div", { class: "sheet-actions" },
      h("button", { type: "button", class: "btn quiet", onclick: () => { state.hist = { period: "all", mode: "all" }; close(); loadHistory(); } }, T("అన్నీ తీసేయి", "Reset")),
      h("button", { type: "button", class: "btn primary", onclick: () => { state.hist = { period, mode }; close(); loadHistory(); } }, T("చూపించు", "Show bills"))));
}
$("#hist-filter").addEventListener("click", openHistFilters);

async function loadHistory() {
  renderHistFilters();
  const [from, to] = HIST_RANGE();
  const q = ($("#hist-search").value || "").trim().toLowerCase().replace(/^#/, "");
  const all = await api(`/api/bills?from=${from}&to=${to}`);
  const bills = all.filter((b) => (state.hist.mode === "all" || b.payments.some((p) => p.mode === state.hist.mode))
    && (!q || String(b.id) === q || `${b.customer || ""} ${teToLatin(b.customer || "")}`.toLowerCase().includes(q)
      || b.items.some((i) => `${i.english} ${i.telugu}`.toLowerCase().includes(q))));
  const total = bills.reduce((a, b) => a + Number(b.payable), 0);
  countTo($("#hist-total"), "hist", total.toFixed(2));
  $("#hist-sub").textContent = T(`${bills.length} బిల్లులు`, `${bills.length} bill${bills.length === 1 ? "" : "s"}`);
  const days = [];
  for (const b of bills) {
    let d = days[days.length - 1];
    if (!d || d.day !== b.day) { d = { day: b.day, bills: [], total: 0 }; days.push(d); }
    d.bills.push(b); d.total += Number(b.payable);
  }
  const label = (d) => {
    const wd = WEEKDAY[state.lang][new Date(`${d}T00:00:00Z`).getUTCDay()];
    return d === todayIso() ? T("ఈరోజు", "Today") : `${wd} ${shortDate(d)}`;
  };
  $("#hist-body").replaceChildren(...(days.length ? days.map((d) => h("div", { class: "day-block" },
    h("div", { class: "day-head" }, h("span", {}, label(d.day)),
      h("span", {}, `${d.bills.length} · `, h("b", {}, `₹${fmt(d.total.toFixed(0))}`))),
    h("div", { class: "card" }, d.bills.map((b) => {
      const mode = b.payments.length > 1 ? "split" : b.payments[0]?.mode || "cash";
      return h("button", { type: "button", class: "row", onclick: () => openBill(b.id) },
        h("div", { class: "row-main" },
          h("div", { class: "row-title" }, `#${b.id} · ${b.time}${b.customer ? ` · ${nm(b.customer)}` : ""}`),
          h("div", { class: "row-sub" }, b.items.map((i) => (state.lang === "te" ? i.telugu : i.english)).join(", "))),
        h("span", { class: `pill ${mode === "split" ? "mixed" : mode}` }, MODE_LABEL(mode)),
        h("div", { class: "row-amt" }, `₹${fmt(b.payable)}`),
        h("span", { class: "chev", "aria-hidden": "true" }, "›"));
    })))) : [h("div", { class: "empty" }, h("p", {}, q ? T("ఏమీ దొరకలేదు", "Nothing found") : T("ఈ సమయంలో బిల్లులు లేవు", "No bills in this period")),
      h("p", { class: "hint" }, T("వాయిస్‌తో: \"నిన్నటి బిల్లులు\", \"UPI బిల్లులు\", \"బిల్లు 12 చూపించు\"", "By voice: \"yesterday's bills\", \"UPI bills\", \"show bill 12\"")))]));
}
$("#hist-search").addEventListener("input", () => loadHistory());

// ---------------------------------------------------------------- login screens
// Create account: two calm steps (about you, then a PIN on a keypad).
// Log in: who you are, four dots, a keypad. Both live on this phone only.
const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "", "0", "⌫"];
const backspace = () => icon("i-del", "kp-ic");

/** A 4-digit PIN entered on our own keypad; onDone(pin) when four are typed. */
function pinPad(onDone) {
  let typed = "";
  const dots = h("div", { class: "pin-dots", role: "status", "aria-label": "PIN" });
  const draw = () => dots.replaceChildren(...[0, 1, 2, 3].map((i) => h("i", { class: i < typed.length ? "on" : "" })));
  const press = (k) => {
    if (k === "⌫") typed = typed.slice(0, -1); else if (typed.length < 4) typed += k;
    vibrate(4);
    draw();
    if (typed.length === 4) { const pin = typed; setTimeout(() => onDone(pin), 120); }
  };
  const pad = h("div", { class: "keypad" }, KEYS.map((k) => (!k ? h("span") : h("button", { type: "button", "aria-label": k === "⌫" ? T("తొలగించు", "Delete") : k,
    onclick: () => press(k) }, k === "⌫" ? backspace() : k))));
  draw();
  return { dots, pad, reset: () => { typed = ""; draw(); },
    shake: () => { vibrate([30, 40, 30]); dots.classList.add("shake"); setTimeout(() => { dots.classList.remove("shake"); typed = ""; draw(); }, 420); } };
}

function createAccount() {
  const st = state.settings;
  const data = { name: "", phone: "", shop: st.shopName || "", type: st.shopType || "both", key: "" };
  const screen = h("div", { class: "auth", role: "dialog", "aria-modal": "true", "aria-label": T("అకౌంట్", "Account") });
  const file = h("input", { type: "file", accept: "application/json,.json", hidden: true });
  file.addEventListener("change", async () => {
    const f = file.files?.[0];
    if (!f) return;
    try { await api("/api/restore", { method: "POST", body: JSON.stringify({ backup: await f.text() }) }); location.reload(); }
    catch (e) { toast(e.message, false); }
  });
  const field = (label, input, prefix = null) => h("label", { class: "a-field" }, h("span", { class: "a-label" }, label),
    h("span", { class: "a-box" }, prefix ? h("span", { class: "a-prefix" }, prefix) : null, input));

  const stepOne = () => {
    const name = h("input", { type: "text", value: data.name, autocomplete: "name", placeholder: T("ఉదా. వెంకట్", "e.g. Venkat") });
    const phone = h("input", { type: "tel", inputMode: "numeric", maxLength: 10, value: data.phone, autocomplete: "tel-national", placeholder: "98765 43210" });
    const shop = h("input", { type: "text", value: data.shop, placeholder: T("ఉదా. లక్ష్మి కిరాణా", "e.g. Lakshmi Kirana") });
    const key = h("input", { type: "password", value: data.key, autocomplete: "off", placeholder: "sk_…" });
    const types = h("div", { class: "a-options", role: "radiogroup" }, [["veg", "కూరగాయలు", "Vegetables"], ["kirana", "కిరాణా", "Kirana"], ["both", "రెండూ", "Both"]]
      .map(([k, te, en]) => h("button", { type: "button", role: "radio", "aria-checked": String(k === data.type), onclick: (e) => {
        data.type = k; $$("button", types).forEach((b) => b.setAttribute("aria-checked", String(b === e.currentTarget)));
      } }, T(te, en))));
    const next = () => {
      data.name = name.value.trim(); data.phone = phone.value.replace(/\D/g, ""); data.shop = shop.value.trim(); data.key = key.value.trim();
      if (!data.name) { name.focus(); toast(T("మీ పేరు చెప్పండి", "Please enter your name"), false); return; }
      if (data.phone.length !== 10) { phone.focus(); toast(T("10 అంకెల మొబైల్ నంబర్", "Enter a 10-digit mobile number"), false); return; }
      stepTwo();
    };
    screen.replaceChildren(h("div", { class: "auth-card" },
      h("div", { class: "a-brand" }, h("span", { class: "a-mark", "aria-hidden": "true" }, "₹"), h("span", {}, "Vanik")),
      h("div", { class: "a-steps", "aria-hidden": "true" }, h("i", { class: "on" }), h("i")),
      h("h1", {}, T("మీ అకౌంట్", "Create your account")),
      h("p", { class: "a-sub" }, T("మాట్లాడితే బిల్లు. మొదట మీ వివరాలు.", "Speak, and the bill is made. First, a few details.")),
      field(T("మీ పేరు", "Your name"), name),
      field(T("మొబైల్ నంబర్", "Mobile number"), phone, "+91"),
      field(T("షాప్ పేరు", "Shop name"), shop),
      h("div", { class: "a-field" }, h("span", { class: "a-label" }, T("మీరు ఏమి అమ్ముతారు", "What you sell")), types),
      h("details", { class: "a-more" }, h("summary", {}, T("Sarvam AI కీ (ఐచ్ఛికం)", "Sarvam AI key (optional)")),
        field(T("API కీ", "API key"), key), h("p", { class: "a-note" }, T("ఎలా మాట్లాడినా అర్థం కావడానికి. తర్వాత సెట్టింగ్స్‌లో కూడా పెట్టొచ్చు.", "Lets the app understand any way of speaking. You can add it later in Settings."))),
      h("button", { type: "button", class: "a-primary", onclick: next }, T("కొనసాగించు", "Continue")),
      // judges and first-time visitors: straight into a working shop, no form, no key
      h("button", { type: "button", class: "a-demo", onclick: async () => {
        await saveSettings({ profile: { name: "Venkat", phone: "9876543210", createdAt: new Date().toISOString() },
          shopName: T("లక్ష్మి కిరాణా", "Lakshmi Kirana"), shopType: "both", onboarded: true, demo: true });
        try { await api("/api/demo", { method: "POST" }); } catch { /* already has bills */ }
        screen.classList.add("leaving");
        setTimeout(() => { screen.remove(); location.reload(); }, 250);
      } }, T("నమూనా షాప్‌తో ప్రయత్నించండి (డెమో)", "Try it with a sample shop (demo)")),
      h("div", { class: "a-foot" },
        h("button", { type: "button", class: "a-link", onclick: () => file.click() }, T("బ్యాకప్ నుంచి తెచ్చు", "Restore a backup")),
        h("span", { "aria-hidden": "true" }, "·"),
        h("button", { type: "button", class: "a-link", onclick: openPrivacy }, T("ప్రైవసీ", "Privacy"))), file));
    setTimeout(() => name.focus(), 50);
  };

  const stepTwo = () => {
    let first = null;
    const title = h("h1", {}, T("PIN పెట్టండి", "Set a PIN"));
    const sub = h("p", { class: "a-sub" }, T("యాప్ తెరిచిన ప్రతిసారి ఈ 4 అంకెలు అడుగుతాను.", "You'll enter these 4 digits each time you open the app."));
    const pad = pinPad(async (pin) => {
      if (first === null) {
        first = pin; pad.reset();
        title.textContent = T("మళ్ళీ అదే PIN", "Confirm your PIN");
        sub.textContent = T("ఖచ్చితంగా ఉండటానికి మళ్ళీ నమోదు చేయండి.", "Enter it once more to be sure.");
        return;
      }
      if (pin !== first) {
        pad.shake(); first = null;
        title.textContent = T("PIN సరిపోలలేదు", "PINs didn't match");
        sub.textContent = T("మళ్ళీ కొత్తగా పెట్టండి.", "Please set it again.");
        return;
      }
      await setPin(pin);
      if (data.key) setSarvamKey(data.key);
      await saveSettings({ profile: { name: data.name, phone: data.phone, createdAt: new Date().toISOString() },
        shopName: data.shop, shopType: data.type, onboarded: true });
      screen.classList.add("leaving");
      setTimeout(() => screen.remove(), 300);
      refreshNet();
      toast(T(`స్వాగతం, ${data.name}`, `Welcome, ${nm(data.name)}`), true);
    });
    screen.replaceChildren(h("div", { class: "auth-card pin-step" },
      h("button", { type: "button", class: "a-back", onclick: stepOne, "aria-label": T("వెనక్కి", "Back") }, icon("i-back", "kp-ic")),
      h("div", { class: "a-steps", "aria-hidden": "true" }, h("i", { class: "on" }), h("i", { class: "on" })),
      title, sub, pad.dots, pad.pad,
      h("p", { class: "a-note center" }, T("PIN ఈ ఫోన్‌లోనే ఉంటుంది.", "Your PIN stays on this phone."))));
  };

  stepOne();
  document.body.append(screen);
}

function lockScreen() {
  const rec = pinRecord();
  if (!rec || $(".lock")) return;
  const who = state.settings.profile?.name;
  const initials = (nm(who || state.settings.shopName || "M")).trim().split(/\s+/).map((w) => [...w][0]).slice(0, 2).join("").toUpperCase();
  const forgot = h("p", { class: "a-note center lock-forgot", hidden: true }, T(
    "PIN ఈ ఫోన్‌లోనే ఉంటుంది, తిరిగి తెలుసుకోలేము. ఫోన్ సెట్టింగ్స్ → యాప్స్ → Vanik → స్టోరేజ్ → డేటా క్లియర్ చేసి, కొత్త అకౌంట్‌లో బ్యాకప్ నుంచి తెచ్చుకోండి.",
    "Your PIN is kept only on this phone and can't be recovered. Clear the app's data (phone Settings → Apps → Vanik → Storage), then restore your backup in a new account."));
  const sub = h("p", { class: "a-sub" }, T("PIN నమోదు చేయండి", "Enter your PIN"));
  // after 5 wrong tries, wait 30 s, then 1, 2, 4... minutes: 10,000 PINs can't be tried by hand
  const fails = () => { try { return JSON.parse(localStorage.getItem("mm-pin-fails")) || { n: 0, until: 0 }; } catch { return { n: 0, until: 0 }; } };
  const pad = pinPad(async (pin) => {
    const f = fails();
    if (Date.now() < f.until) {
      pad.shake();
      sub.textContent = T(`${Math.ceil((f.until - Date.now()) / 1000)} సెకన్లు ఆగి ప్రయత్నించండి.`, `Too many tries. Wait ${Math.ceil((f.until - Date.now()) / 1000)} s.`);
      return;
    }
    if ((await pinHash(pin, rec.salt)) === rec.hash) {
      keep("mm-pin-fails", JSON.stringify({ n: 0, until: 0 }));
      lock.classList.add("leaving"); vibrate(8);
      setTimeout(() => lock.remove(), 300);
    } else {
      const n = f.n + 1;
      const wait = n >= 5 ? 30000 * 2 ** Math.min(n - 5, 6) : 0;
      keep("mm-pin-fails", JSON.stringify({ n, until: Date.now() + wait }));
      pad.shake();
      sub.textContent = wait ? T(`చాలా సార్లు తప్పు. ${wait / 1000} సెకన్లు ఆగండి.`, `Too many wrong tries. Wait ${wait / 1000} s.`)
        : T("తప్పు PIN. మళ్ళీ ప్రయత్నించండి.", "Wrong PIN. Try again.");
    }
  });
  const lock = h("div", { class: "lock", role: "dialog", "aria-modal": "true", "aria-label": T("లాగిన్", "Log in") },
    h("div", { class: "auth-card pin-step" },
      h("span", { class: "lock-avatar", "aria-hidden": "true" }, initials),
      h("h1", {}, who ? T(`నమస్తే, ${who}`, `Welcome back, ${nm(who)}`) : T("స్వాగతం", "Welcome back")),
      state.settings.shopName ? h("p", { class: "lock-shop" }, state.settings.shopName) : null,
      sub, pad.dots, pad.pad,
      h("button", { type: "button", class: "a-link", onclick: () => { forgot.hidden = false; } }, T("PIN మర్చిపోయారా?", "Forgot PIN?")), forgot));
  document.body.append(lock);
}

// ---------------------------------------------------------------- views
function go(view, focus = null, back = false) {
  $(".spot")?.remove();
  if (!back && state.view !== view) state.trail = [...(state.trail || []), state.view].slice(-20);
  state.view = view;
  const tabView = view === "stock" ? "prices" : view; // the stock page lives under Items
  $$(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${view}`));
  $$(".tab[data-view]").forEach((t) => t.toggleAttribute("aria-current", t.dataset.view === tabView));
  $$(".tab[data-view]").forEach((t) => { if (t.dataset.view === tabView) t.setAttribute("aria-current", "page"); });
  $$("[data-goto]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.goto === view)));
  $("#pay").hidden = view !== "bill" || $("#lines").children.length === 0;
  if (view === "book") loadNotebook();
  if (view === "prices") loadPrices();
  if (view === "khata") loadKhata();
  if (view === "stock") loadStock(focus);
  if (view === "history") loadHistory();
  window.scrollTo({ top: 0, behavior: "smooth" });
}
$$(".tab[data-view]").forEach((t) => t.addEventListener("click", () => go(t.dataset.view)));

// ---------------------------------------------------------------- reports
// One period at a time (today / 7 days / this month), compared with the period
// before. Charts are plain HTML: one gold series, tap a column for its numbers,
// and every chart has its numbers as a table too.
const CAT = { rent: ["అద్దె", "Rent"], electricity: ["కరెంట్", "Electricity"], transport: ["రవాణా", "Transport"],
  salary: ["జీతం", "Salary"], food: ["టీ/భోజనం", "Tea/food"], stock: ["సరుకు", "Stock"], other: ["ఇతర", "Other"] };
const WEEKDAY = { te: ["ఆది", "సోమ", "మంగళ", "బుధ", "గురు", "శుక్ర", "శని"], en: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] };
const compact = (n) => (Math.abs(n) >= 100000 ? `${(n / 100000).toFixed(1).replace(/\.0$/, "")}L`
  : Math.abs(n) >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, "")}K` : fmt(n));
const signed = (v) => (String(v).startsWith("-") ? `−₹${fmt(String(v).slice(1))}` : `₹${fmt(v)}`);

function delta(change, goodWhenUp = true) {
  if (change == null) return null;
  const up = change >= 0;
  const good = up === goodWhenUp;
  return h("span", { class: `delta ${change === 0 ? "" : good ? "good" : "bad"}` },
    `${up ? "▲" : "▼"} ${Math.abs(change)}%`);
}

function statTile(label, value, change, sub = "") {
  return h("div", { class: "stat" }, h("div", { class: "stat-label" }, label),
    h("div", { class: "stat-value" }, value), h("div", { class: "stat-sub" }, delta(change), sub ? ` ${sub}` : ""));
}

/** Columns from one baseline. points: [{label, value, tip}] */
function columns(title, points, tableHead) {
  const max = Math.max(1, ...points.map((p) => p.value));
  const step = Math.pow(10, Math.floor(Math.log10(max)));
  const top = Math.ceil(max / step) * step;
  const tip = h("div", { class: "chart-tip", hidden: true });
  const plot = h("div", { class: "cols", style: `--n:${points.length}` }, points.map((p, i) => {
    const col = h("button", { type: "button", class: "col", "aria-label": `${p.label}: ${p.tip}`,
      onclick: (e) => {
        $$(".col", plot).forEach((c) => c.classList.toggle("on", c === e.currentTarget));
        tip.hidden = false;
        tip.replaceChildren(h("b", {}, p.label), h("span", {}, p.tip));
        const left = ((i + 0.5) / points.length) * 100;
        tip.style.left = `clamp(60px, ${left}%, calc(100% - 60px))`;
      } }, h("i", { style: `height:${p.value > 0 ? Math.max(2, (p.value / top) * 100) : 0}%` }));
    return col;
  }));
  const labels = h("div", { class: "col-labels", style: `--n:${points.length}` },
    points.map((p, i) => h("span", {}, points.length > 12 && i % Math.ceil(points.length / 8) !== 0 ? "" : p.short || p.label)));
  const table = h("details", { class: "as-table" }, h("summary", {}, T("పట్టికగా చూడు", "Show as table")),
    h("table", {}, h("thead", {}, h("tr", {}, tableHead.map((t) => h("th", {}, t)))),
      h("tbody", {}, points.map((p) => h("tr", {}, p.row.map((c) => h("td", {}, c)))))));
  return h("div", { class: "chart" }, h("div", { class: "chart-h" }, title),
    h("div", { class: "chart-area" },
      h("div", { class: "y-axis" }, h("span", {}, `₹${compact(top)}`), h("span", {}, `₹${compact(top / 2)}`), h("span", {}, "0")),
      h("div", { class: "plot-wrap" }, h("div", { class: "gridlines" }, h("i"), h("i"), h("i")), plot, tip)),
    labels, table);
}

function paymentSplit(by) {
  const total = Object.values(by).reduce((a, v) => a + Number(v), 0);
  if (!total) return null;
  const parts = ["cash", "upi", "credit"].filter((k) => Number(by[k]) > 0);
  return h("div", { class: "chart" }, h("div", { class: "chart-h" }, T("ఎలా వచ్చింది", "How customers paid")),
    h("div", { class: "split" }, parts.map((k) => {
      const seg = h("i", { class: k, title: `${MODE_LABEL(k)} ₹${fmt(by[k])}` });
      seg.style.flexGrow = String(Number(by[k]) / total);
      return seg;
    })),
    h("div", { class: "legend" }, parts.map((k) => h("span", {}, h("span", { class: `k ${k}` }),
      `${MODE_LABEL(k)} `, h("b", {}, `₹${fmt(by[k])}`), ` · ${Math.round((Number(by[k]) / total) * 100)}%`))));
}

function itemRows(list, max, valueOf, sub) {
  return h("div", { class: "card" }, list.map((it) => {
    const bar = h("i", {});
    bar.style.width = `${(Math.max(0, Number(valueOf(it))) / max) * 100}%`;
    return h("div", { class: "row" }, tile(it.item),
      h("div", { class: "row-main" }, h("div", { class: "row-title" }, state.lang === "te" ? it.telugu : it.english),
        h("div", { class: "row-sub" }, sub(it)), h("div", { class: "bar-mini" }, bar)),
      h("div", { class: "row-amt" }, `₹${fmt(valueOf(it))}`));
  }));
}

async function loadNotebook() {
  const period = state.period || "today";
  $$("[data-period]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.period === period)));
  const a = await api(`/api/analysis?period=${period}`);
  countTo($("#book-total"), "book", a.revenue);
  const before = { today: T("నిన్నటితో", "vs yesterday"), week: T("ముందు 7 రోజులతో", "vs previous 7 days"), month: T("గత నెలతో", "vs last month") }[period];
  $("#rep-delta").replaceChildren(...(a.change.revenue != null ? [delta(a.change.revenue), ` ${before}`] : [T(`${a.bills} బిల్లులు`, `${a.bills} bills`)]));
  const partial = a.cost_coverage < 100 && a.bills;
  $("#rep-tiles").replaceChildren(
    statTile(T("లాభం", "Profit"), signed(a.profit), a.change.profit, partial ? T(`(${a.cost_coverage}% సరుకులకు)`, `(${a.cost_coverage}% costed)`) : ""),
    statTile(T("నికర లాభం", "Net profit"), signed(a.net_profit), a.change.net, T("ఖర్చుల తర్వాత", "after expenses")),
    statTile(T("బిల్లులు", "Bills"), String(a.bills), a.change.bills),
    statTile(T("సగటు బిల్లు", "Average bill"), `₹${fmt(a.avg_bill)}`, null),
    statTile(T("ఖర్చులు", "Expenses"), `₹${fmt(a.expenses)}`, null),
    statTile(T("అప్పు ఇచ్చింది / వచ్చింది", "Credit given / got"), `₹${compact(Number(a.credit_given))} / ₹${compact(Number(a.credit_collected))}`, null));

  const body = [];
  // ask by tapping (same answers as by voice or typing)
  const asks = [["ఈరోజు లాభం ఎంత", "today's profit"], ["ఈ వారం లాభం ఎంత", "profit this week"], ["ఈ నెల లాభం ఎంత", "profit this month"],
    ["ఏవి ఎక్కువ అమ్ముడుపోయాయి", "best sellers"], ["నష్టం ఎందుకు", "why a loss"], ["ఎవరెవరు ఎంత బాకీ", "who owes what"], ["ఏమి కొనాలి", "what to buy"]];
  body.push(h("div", { class: "ask-chips", role: "group", "aria-label": T("అడగండి", "Ask") }, asks.map(([te, en]) =>
    h("button", { type: "button", onclick: () => send(state.lang === "te" ? te : en, false) }, state.lang === "te" ? te : en))));
  body.push(h("button", { type: "button", class: "btn explain", onclick: () => openPnl(a) }, T("లాభం / నష్టం వివరంగా", "Explain profit & loss")));
  const actions = h("div", { class: "actions" },
    h("button", { type: "button", class: "btn quiet", onclick: openExpense }, T("+ ఖర్చు", "+ Expense")),
    h("button", { type: "button", class: "btn quiet", onclick: () => openDayClose(todayIso()) }, T("రోజు ముగింపు", "Day close")),
    h("button", { type: "button", class: "btn quiet", onclick: () => exportCsv(a.from, a.to) }, T("Excel/CSV", "Export CSV")));
  body.push(actions);
  if (partial) body.push(h("p", { class: "hint" }, T("లాభం కోసం సరుకులు ట్యాబ్‌లో కొన్న ధర పెట్టండి, లేదా చెప్పండి: \"50 కిలో బియ్యం వచ్చింది, కిలో 45\".",
    "For full profit, set each item's cost price in Items, or say: \"50 kilo rice came, 45 a kilo\".")));

  if (a.bills) {
    if (period === "today") {
      const hours = a.hourly.map((v, hr) => ({ hr, v: Number(v) }));
      const used = hours.filter((x) => x.v > 0).map((x) => x.hr);
      const from = Math.max(0, Math.min(...used) - 1), to = Math.min(23, Math.max(...used) + 1);
      const pts = hours.slice(from, to + 1).map(({ hr, v }) => ({ label: `${hr}:00`, short: String(hr), value: v,
        tip: `₹${fmt(v)}`, row: [`${hr}:00`, `₹${fmt(v)}`] }));
      body.push(columns(T("గంటల వారీగా అమ్మకాలు", "Sales by hour"), pts, [T("గంట", "Hour"), T("అమ్మకాలు", "Sales")]));
    } else {
      const pts = a.daily.map((d) => {
        const wd = WEEKDAY[state.lang][new Date(`${d.day}T00:00:00Z`).getUTCDay()];
        return { label: `${wd} ${Number(d.day.slice(8))}`, short: period === "week" ? wd : String(Number(d.day.slice(8))), value: Number(d.revenue),
          tip: `₹${fmt(d.revenue)} · ${T("లాభం", "profit")} ${signed(d.profit)} · ${d.bills} ${T("బిల్లులు", "bills")}`,
          row: [`${wd} ${d.day.slice(5)}`, `₹${fmt(d.revenue)}`, signed(d.profit), String(d.bills)] };
      });
      body.push(columns(T("రోజు వారీగా అమ్మకాలు", "Sales by day"), pts,
        [T("రోజు", "Day"), T("అమ్మకాలు", "Sales"), T("లాభం", "Profit"), T("బిల్లులు", "Bills")]));
      if (a.best_day) {
        const wd = WEEKDAY[state.lang][new Date(`${a.best_day}T00:00:00Z`).getUTCDay()];
        body.push(h("p", { class: "hint" }, T(`ఎక్కువ అమ్మిన రోజు: ${wd} ${a.best_day.slice(8)}`, `Best day: ${wd} ${a.best_day.slice(8)}`)));
      }
    }
    if (a.busiest_hour != null) body.push(h("p", { class: "hint" }, T(`రద్దీ సమయం: ${a.busiest_hour}:00–${a.busiest_hour + 1}:00`, `Busiest hour: ${a.busiest_hour}:00–${a.busiest_hour + 1}:00`)));
    const split = paymentSplit(a.by_payment);
    if (split) body.push(split);

    body.push(h("div", { class: "section-h" }, T("ఎక్కువ అమ్మినవి", "Best sellers")));
    const maxRev = Math.max(1, ...a.top_items.map((i) => Number(i.revenue)));
    body.push(itemRows(a.top_items, maxRev, (i) => i.revenue,
      (i) => `${i.qty_label}${i.profit != null ? ` · ${T("లాభం", "profit")} ${signed(i.profit)} (${i.margin}%)` : ""}`));
    if (a.top_by_profit.length) {
      body.push(h("div", { class: "section-h" }, T("ఎక్కువ లాభం ఇచ్చినవి", "Most profitable")));
      const maxP = Math.max(1, ...a.top_by_profit.map((i) => Number(i.profit)));
      body.push(itemRows(a.top_by_profit, maxP, (i) => i.profit, (i) => `${T("మార్జిన్", "margin")} ${i.margin}% · ₹${fmt(i.revenue)} ${T("అమ్మకం", "sales")}`));
    }
    if (a.customers.length) {
      body.push(h("div", { class: "section-h" }, T("ఎక్కువ కొన్న కస్టమర్లు", "Top customers")));
      body.push(h("div", { class: "card" }, a.customers.map((c) => h("button", { type: "button", class: "row", onclick: () => openCustomer(c.id) },
        h("div", { class: "avatar", "aria-hidden": "true" }, [...nm(c.name)][0].toUpperCase()),
        h("div", { class: "row-main" }, h("div", { class: "row-title" }, nm(c.name)), h("div", { class: "row-sub" }, `${c.bills} ${T("బిల్లులు", c.bills === 1 ? "bill" : "bills")}`)),
        h("div", { class: "row-amt" }, `₹${fmt(c.revenue)}`)))));
    }
  } else {
    body.push(h("div", { class: "empty" }, h("p", {}, T("ఈ సమయంలో అమ్మకాలు లేవు", "No sales in this period"))));
  }

  if (a.low_stock.length || a.not_selling.length) {
    body.push(h("div", { class: "section-h" }, T("నిల్వ", "Stock")));
    body.push(h("div", { class: "card" },
      ...a.low_stock.map((i) => h("button", { type: "button", class: "row", onclick: () => openVeg(ITEMS[i.item]) }, tile(i.item),
        h("div", { class: "row-main" }, h("div", { class: "row-title" }, state.lang === "te" ? i.telugu : i.english),
          h("div", { class: "row-sub warn-text" }, `⚠ ${T("తక్కువ నిల్వ", "Low stock")}`)), h("div", { class: "row-amt" }, i.qty_label))),
      ...a.not_selling.map((i) => h("button", { type: "button", class: "row", onclick: () => openVeg(ITEMS[i.item]) }, tile(i.item),
        h("div", { class: "row-main" }, h("div", { class: "row-title" }, state.lang === "te" ? i.telugu : i.english),
          h("div", { class: "row-sub" }, T("ఈ సమయంలో అమ్మలేదు", "Not sold in this period"))), h("div", { class: "row-amt" }, i.qty_label)))));
  }

  const expenses = await api(`/api/expenses?from=${a.from}&to=${a.to}`);
  if (expenses.length) {
    body.push(h("div", { class: "section-h" }, `${T("ఖర్చులు", "Expenses")} · ₹${fmt(a.expenses)}`));
    body.push(h("div", { class: "card" }, expenses.map((e) => h("div", { class: "row" },
      h("div", { class: "row-main" }, h("div", { class: "row-title" }, T(...(CAT[e.category] || CAT.other))),
        h("div", { class: "row-sub" }, `${e.day.slice(5)} · ${MODE_LABEL(e.mode)}${e.note ? ` · ${e.note}` : ""}`)),
      h("div", { class: "row-amt" }, `₹${fmt(e.amount)}`),
      h("button", { type: "button", class: "icon-btn small", "aria-label": T("తీసేయి", "Delete"), onclick: async () => {
        await api(`/api/expenses/${e.id}`, { method: "DELETE" }); loadNotebook();
      } }, icon("i-trash"))))));
  }

  const bills = await api(`/api/bills?from=${a.from}&to=${a.to}`);
  if (bills.length) {
    body.push(h("div", { class: "section-h" }, `${T("బిల్లులు", "Bills")} · ${bills.length}`));
    body.push(h("div", { class: "card" }, bills.slice(0, 60).map((b) =>
      h("button", { type: "button", class: "row", onclick: () => openBill(b.id) },
        h("div", { class: "row-main" },
          h("div", { class: "row-title" }, `#${b.id}  ·  ${period === "today" ? "" : `${b.day.slice(5)} `}${b.time}${b.customer ? `  ·  ${nm(b.customer)}` : ""}`),
          h("div", { class: "row-sub" }, b.items.map((l) => (state.lang === "te" ? l.telugu : l.english)).join(", "))),
        h("span", { class: `pill ${b.payment_mode === "split" ? "mixed" : b.payment_mode}` }, MODE_LABEL(b.payment_mode)),
        h("div", { class: "row-amt" }, `₹${fmt(b.payable)}`)))));
  }
  $("#rep-body").replaceChildren(...body);
}
$$("[data-period]").forEach((b) => b.addEventListener("click", () => { state.period = b.dataset.period; loadNotebook(); }));

/** Profit & loss as a statement, then in plain sentences. */
function openPnl(a) {
  const p = a.pnl;
  const x = explainProfit(a);
  const line = (label, value, cls = "", sign = "") => h("div", { class: `pnl-row ${cls}` }, h("span", {}, label), h("b", {}, `${sign}${signed(value)}`));
  const neg = String(p.net).startsWith("-");
  openSheet(T("లాభం / నష్టం", "Profit & loss"),
    h("p", { class: "sub" }, `${a.from} → ${a.to}`),
    h("div", { class: "pnl" },
      line(T("అమ్మకాలు (తగ్గింపుకు ముందు)", "Sales before discount"), p.gross_sales),
      Number(p.discount) ? line(T("తగ్గింపులు", "Discounts"), p.discount, "minus", "− ") : null,
      Number(p.round_off) ? line(T("రౌండ్ ఆఫ్", "Round off"), p.round_off, "minus") : null,
      line(T("అమ్మకాలు", "Sales"), p.sales, "total"),
      line(T("సరుకు కొన్న ధర", "Cost of goods sold"), p.cost_of_goods, "minus", "− "),
      Number(p.uncosted_sales) ? line(T("కొన్న ధర లేని అమ్మకాలు (లెక్కలో లేవు)", "Sales without cost price (left out)"), p.uncosted_sales, "minus", "− ") : null,
      line(`${T("సరుకు మీద లాభం", "Profit on goods")}${p.margin != null ? ` · ${p.margin}%` : ""}`, p.gross_profit, "total"),
      ...Object.entries(p.expenses_by_category).map(([k, v]) => line(T(...(CAT[k] || CAT.other)), v, "minus", "− ")),
      h("div", { class: `pnl-row net ${neg ? "due" : "settled"}` }, h("span", {}, neg ? T("నికర నష్టం", "Net loss") : T("నికర లాభం", "Net profit")),
        h("b", {}, `₹${fmt(String(p.net).replace("-", ""))}`))),
    h("div", { class: "set-h" }, T("ఎందుకు?", "Why?")),
    h("div", { class: "legal" }, (state.lang === "te" ? x.te : x.en).map((t) => h("p", {}, t))),
    h("button", { type: "button", class: "btn quiet", onclick: () => speak((state.lang === "te" ? x.te : x.en).join(" "), state.lang) }, T("వినిపించు", "Read it out")),
    h("p", { class: "hint" }, T("వాయిస్‌తో: \"ఈ వారం లాభం ఎలా వచ్చింది\", \"నష్టం ఎందుకు\"", "By voice: \"how did I make profit this week\", \"why a loss\"")));
}

function openExpense() {
  const amount = h("input", { type: "text", inputMode: "decimal", placeholder: "0", "aria-label": "Amount" });
  const note = h("input", { type: "text", placeholder: T("ఏమిటి (ఐచ్ఛికం)", "What for (optional)"), "aria-label": "Note" });
  let category = "other", mode = "cash";
  const cats = seg(Object.entries(CAT).map(([k, [te, en]]) => [k, te, en]), category, (v) => { category = v; }, "Category");
  cats.classList.add("wide");
  const modeSeg = seg([["cash", "నగదు", "Cash"], ["upi", "UPI", "UPI"]], mode, (v) => { mode = v; }, "Paid by");
  const close = openSheet(T("ఖర్చు రాయి", "Add expense"),
    h("div", { class: "field" }, h("span", {}, "₹"), amount, modeSeg), cats, h("div", { class: "type-row", style: "margin-top:12px" }, note),
    h("button", { type: "button", class: "btn primary", onclick: async () => {
      if (!(Number(amount.value) > 0)) { amount.focus(); return; }
      try {
        await api("/api/expenses", { method: "POST", body: JSON.stringify({ amount: amount.value, category, note: note.value, mode }) });
        close(); vibrate(8); loadNotebook();
      } catch (e) { toast(e.message, false); }
    } }, T("సేవ్", "Save")),
    h("p", { class: "hint" }, T("వాయిస్‌తో: \"కరెంట్ బిల్ 500 కట్టాను\"", "By voice: \"current bill 500 kattanu\"")));
}

async function openDayClose(day) {
  const d = await api(`/api/dayclose/${day}`);
  const opening = h("input", { type: "text", inputMode: "decimal", value: d.opening === "0" ? "" : d.opening, placeholder: "0", "aria-label": "Opening cash" });
  const counted = h("input", { type: "text", inputMode: "decimal", value: d.counted ?? "", placeholder: "0", "aria-label": "Cash counted" });
  const lines = h("div", {});
  const result = h("div", { class: "preview" });
  const render = (x) => {
    const row = (label, v, sign = "") => h("div", { class: "split-row" }, h("span", {}, label), h("b", {}, `${sign}₹${fmt(v)}`));
    lines.replaceChildren(row(T("నగదు అమ్మకాలు", "Cash sales"), x.cash_sales, "+ "), row(T("బాకీ వసూలు (నగదు)", "Credit collected (cash)"), x.collected, "+ "),
      row(T("ఖర్చులు (నగదు)", "Expenses (cash)"), x.expenses, "− "), row(T("సరుకు కొనుగోలు (నగదు)", "Stock bought (cash)"), x.purchases, "− "),
      row(T("సప్లయర్లకు ఇచ్చింది", "Paid to suppliers"), x.paid_out, "− "));
    const diff = x.difference != null ? Number(x.difference) : null;
    result.replaceChildren(h("span", {}, T("గల్లాలో ఉండాల్సింది", "Should be in the drawer")), h("strong", {}, `₹${fmt(x.expected)}`));
    status.textContent = diff == null ? "" : diff === 0 ? T("సరిగ్గా సరిపోయింది ✓", "Matches exactly ✓")
      : diff < 0 ? T(`₹${fmt(-diff)} తక్కువ`, `₹${fmt(-diff)} short`) : T(`₹${fmt(diff)} ఎక్కువ`, `₹${fmt(diff)} extra`);
    status.className = `status-line ${diff == null ? "" : diff === 0 ? "settled" : "due"}`;
  };
  const status = h("p", { class: "status-line" });
  const save = async () => {
    const x = await api(`/api/dayclose/${day}`, { method: "PUT", body: JSON.stringify({ opening: opening.value || "0", counted: counted.value === "" ? null : counted.value }) });
    render(x);
  };
  opening.addEventListener("change", save);
  counted.addEventListener("change", save);
  openSheet(T("రోజు ముగింపు", "Day close"),
    h("p", { class: "sub" }, day),
    h("div", { class: "set-h" }, T("ఉదయం గల్లాలో నగదు", "Cash at opening")), h("div", { class: "field" }, h("span", {}, "₹"), opening),
    lines, result,
    h("div", { class: "set-h" }, T("ఇప్పుడు లెక్కపెట్టిన నగదు", "Cash counted now")), h("div", { class: "field" }, h("span", {}, "₹"), counted),
    status,
    h("button", { type: "button", class: "btn primary", onclick: save }, T("లెక్క చూడు", "Check")));
  render(d);
}

async function exportCsv(from, to) {
  const { csv, name } = await api(`/api/export.csv?from=${from}&to=${to}`);
  await saveFile(name, "\ufeff" + csv, "text/csv"); // BOM: Excel reads Telugu correctly
}

// ---------------------------------------------------------------- prices + vegetables
async function loadPrices() {
  const prices = await api("/api/prices");
  const stock = await api("/api/stock");
  const type = state.settings.shopType || "both";
  const q = ($("#item-search").value || "").trim().toLowerCase();
  const fits = (it) => it.custom || type === "both" || (type === "veg" ? it.category !== "grocery" : it.category === "grocery");
  const matches = (it) => !q || [it.english, it.telugu, ...(it.extra || [])].some((n) => String(n).toLowerCase().includes(q));
  const order = ALL_ITEMS.filter((it) => it.category !== "lump" && (q ? matches(it) : fits(it)))
    .sort((a, b) => Number(Boolean(prices[b.key])) - Number(Boolean(prices[a.key]))
      || Number(Boolean(b.custom)) - Number(Boolean(a.custom)));
  $("#price-grid").replaceChildren(
    h("button", { type: "button", class: "price add", "aria-label": T("కొత్త సరుకు", "Add item"), onclick: () => openVeg(null) },
      h("span", { class: "plus", "aria-hidden": "true" }, "+"), h("span", { class: "nm" }, T("కొత్తది", "Add"))),
    ...order.map((it) => {
      const p = prices[it.key];
      return h("button", { type: "button", class: "price", onclick: () => openVeg(it, p) },
        it.custom || it.extra?.length ? h("span", { class: "mine", "aria-hidden": "true" }) : null,
        tile(it.key), h("span", { class: "nm" }, state.lang === "te" ? it.telugu : it.english),
        h("span", { class: `pr ${p ? "" : "none"}` }, p ? p.rate_label : "—"),
        stock[it.key] ? h("span", { class: `stk ${stock[it.key].is_low ? "low" : ""}` }, `${stock[it.key].is_low ? "⚠ " : ""}${fmt(stock[it.key].qty)} ${stock[it.key].unit === "l" ? "L" : stock[it.key].unit}`) : null);
    }));
}

const UNITS = [["kg", "కిలో", "kg"], ["l", "లీటర్", "litre"], ["piece", "ఒక్కటి", "piece"], ["packet", "ప్యాకెట్", "packet"], ["bunch", "కట్ట", "bunch"], ["dozen", "డజను", "dozen"]];

/** One sheet per vegetable: its price and the extra names the vendor uses for it;
 *  for the vendor's own vegetables, also the names and unit. item=null adds one. */
async function openVeg(item, current = null) {
  if (item && current == null) current = (await api("/api/prices"))[item.key] || null;
  const mine = !item || item.custom;
  const textField = (label, value, placeholder) => {
    const input = h("input", { type: "text", value: value || "", placeholder, spellcheck: false, autocomplete: "off", "aria-label": label });
    return [input, h("label", { class: "field text" }, h("span", {}, label), input)];
  };
  const [teIn, teRow] = textField(T("తెలుగు", "Telugu"), item?.telugu, "పనసకాయ");
  const [enIn, enRow] = textField("English", item?.english, "jackfruit");
  const [namesIn, namesRow] = textField(T("ఇతర పేర్లు", "Other names"), (item?.extra || []).join(", "), "panasa, ...");
  const baseUnit = (u) => (u === "g" ? "kg" : u);
  let unit = baseUnit(item?.defaultUnit || "kg");
  const perLabel = h("span", { class: "unit" }, `/ ${unit}`);
  const unitSeg = h("div", { class: "seg wide", role: "group", "aria-label": "Unit" }, UNITS.map(([u, te, en]) =>
    h("button", { type: "button", "aria-pressed": String(u === unit), onclick: (e) => {
      unit = u;
      $$("button", unitSeg).forEach((b) => b.setAttribute("aria-pressed", String(b === e.currentTarget)));
      perLabel.textContent = `/ ${u}`;
    } }, T(te, en))));
  const rate = h("input", { type: "text", inputMode: "decimal", value: current ? current.rate : "", placeholder: "0", "aria-label": "Price" });
  const st = item ? (await api("/api/stock"))[item.key] : null;
  const stockQty = h("input", { type: "text", inputMode: "decimal", value: st?.qty ?? "", placeholder: "0", "aria-label": "Stock now" });
  const cost = h("input", { type: "text", inputMode: "decimal", value: st?.cost ?? "", placeholder: "0", "aria-label": "Cost price" });
  const low = h("input", { type: "text", inputMode: "decimal", value: st?.low ?? "", placeholder: "0", "aria-label": "Low stock alert" });
  const inQty = h("input", { type: "text", inputMode: "decimal", placeholder: "0", "aria-label": "Quantity in" });
  const inTotal = h("input", { type: "text", inputMode: "decimal", placeholder: "0", "aria-label": "Total cost" });
  const inSupplier = h("input", { type: "text", placeholder: T("సప్లయర్ (ఐచ్ఛికం)", "Supplier (optional)"), "aria-label": "Supplier" });
  let inCredit = false;
  const gstRates = state.settings.gst || {};
  let gstRate = String(gstRates[item?.key] ?? "0");
  const gstSeg = seg([["0", "0%", "0%"], ["5", "5%", "5%"], ["12", "12%", "12%"], ["18", "18%", "18%"], ["28", "28%", "28%"]], gstRate, (v) => { gstRate = v; }, "GST rate");
  const codes = state.settings.barcodes || {};
  const barcode = h("input", { type: "text", inputMode: "numeric", value: Object.keys(codes).find((c) => codes[c] === item?.key) || "",
    placeholder: T("బార్‌కోడ్ నంబర్", "Barcode number"), "aria-label": "Barcode" });
  const bu = { kg: "kg", g: "kg", l: "L", ml: "L", piece: T("ఒక్కటి", "pc"), dozen: T("ఒక్కటి", "pc"), bunch: T("కట్ట", "bunch"), packet: T("ప్యాకెట్", "pkt") }[item?.defaultUnit || unit];

  const saveStock = async (key) => {
    const fields = {};
    if (stockQty.value.trim() !== (st?.qty ?? "")) fields.qty = stockQty.value.trim();
    if (cost.value.trim() !== (st?.cost ?? "")) fields.cost = cost.value.trim();
    if (low.value.trim() !== (st?.low ?? "")) fields.low = low.value.trim();
    if (Object.keys(fields).length) await api(`/api/stock/${key}`, { method: "PUT", body: JSON.stringify(fields) });
    if (Number(inQty.value) > 0) {
      await api("/api/purchases", { method: "POST", body: JSON.stringify({ item: key, qty: inQty.value, total: inTotal.value || null,
        supplier: inSupplier.value.trim() || null, credit: inCredit }) });
    }
  };
  const save = async () => {
    try {
      const body = { names: namesIn.value, rate: rate.value.trim() || null };
      if (mine) Object.assign(body, { telugu: teIn.value, english: enIn.value, unit });
      const r = await api(item ? `/api/items/${item.key}` : "/api/items", { method: item ? "PUT" : "POST", body: JSON.stringify(body) });
      await saveStock(r.item.key);
      const codesNow = Object.fromEntries(Object.entries(state.settings.barcodes || {}).filter(([, k]) => k !== r.item.key));
      if (barcode.value.trim()) codesNow[barcode.value.trim()] = r.item.key;
      await saveSettings({ barcodes: codesNow, gst: { ...(state.settings.gst || {}), [r.item.key]: Number(gstRate) } });
      close(); vibrate(8); refreshCurrent();
      if (!item) toast(T(`${r.item.telugu} చేర్చాను. చెప్పండి: "${r.item.telugu} ఒక కిలో"`, `Added ${r.item.english}. Try: "${r.item.english} 1 kilo"`), true);
    } catch (e) { toast(state.lang === "te" && e.te ? e.te : e.message, false); }
  };
  rate.addEventListener("keydown", (e) => { if (e.key === "Enter") save(); });
  const forget = async () => {
    await api(`/api/items/${item.key}`, { method: "DELETE" });
    close(); vibrate(10); refreshCurrent();
  };
  const title = item ? (state.lang === "te" ? item.telugu : item.english) : T("కొత్త సరుకు", "New item");
  const close = openSheet(title,
    item ? h("div", { class: "editor-head" }, tile(item.key), h("div", { class: "line-meta" }, state.lang === "te" ? item.english : item.telugu)) : null,
    mine ? teRow : null, mine ? enRow : null,
    namesRow,
    h("p", { class: "hint" }, T("మీరు పిలిచే పేర్లు, కామాతో. వీటిలో ఏది చెప్పినా ఇదే సరుకు.",
      "Names you call it, separated by commas. Saying any of them means this item.")),
    mine ? unitSeg : null,
    h("div", { class: "set-h" }, T("అమ్మే ధర", "Selling price")),
    h("div", { class: "field" }, h("span", {}, "₹"), rate, perLabel),
    h("div", { class: "set-h" }, `${T("నిల్వ", "Stock")}${st?.is_low ? `  ⚠ ${T("తక్కువ", "low")}` : ""}`),
    h("div", { class: "set-group" },
      h("label", { class: "field text" }, h("span", {}, T("ఇప్పుడు", "In stock")), stockQty, h("span", { class: "unit" }, bu)),
      h("label", { class: "field text" }, h("span", {}, T("కొన్న ధర", "Cost price")), cost, h("span", { class: "unit" }, `₹/${bu}`)),
      h("label", { class: "field text" }, h("span", {}, T("హెచ్చరిక", "Alert below")), low, h("span", { class: "unit" }, bu))),
    state.settings.gstOn ? h("div", { class: "set-h" }, T("GST రేటు", "GST rate")) : null,
    state.settings.gstOn ? gstSeg : null,
    h("div", { class: "set-h" }, T("బార్‌కోడ్", "Barcode")),
    h("div", { class: "type-row" }, barcode, item ? h("button", { type: "button", class: "btn quiet", style: "width:auto;padding:0 16px;margin:0",
      onclick: async () => {
        const code = await scanBarcode(); // the scanner takes over the sheet: link at once, then come back
        if (code) {
          const linked = Object.fromEntries(Object.entries(state.settings.barcodes || {}).filter(([, k]) => k !== item.key));
          await saveSettings({ barcodes: { ...linked, [code]: item.key } });
          toast(T("బార్‌కోడ్ లింక్ అయ్యింది", "Barcode linked"), true);
        }
        openVeg(item, current);
      } }, T("స్కాన్", "Scan")) : null),
    h("details", { class: "stock-in" }, h("summary", {}, T("+ సరుకు వచ్చింది", "+ Stock came in")),
      h("label", { class: "field text" }, h("span", {}, T("ఎంత", "Qty")), inQty, h("span", { class: "unit" }, bu)),
      h("label", { class: "field text" }, h("span", {}, T("మొత్తం ధర", "Total cost")), inTotal, h("span", { class: "unit" }, "₹")),
      h("div", { class: "type-row", style: "margin-top:10px" }, inSupplier),
      h("div", { class: "set-row" }, h("span", {}, T("అప్పు మీద", "On credit")), toggle(false, (on) => { inCredit = on; }, "On credit"))),
    h("button", { type: "button", class: "btn primary", onclick: save }, T("సేవ్", "Save")),
    item && (item.custom || item.extra?.length)
      ? h("button", { type: "button", class: "btn danger", onclick: forget },
          item.custom ? T("ఈ సరుకు తీసేయి", "Delete item") : T("నా పేర్లు తీసేయి", "Remove my names"))
      : null);
}

// ---------------------------------------------------------------- speaking back
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let player = null;
const ended = (audio) => new Promise((r) => { audio.onended = r; audio.onpause = r; audio.onerror = r; });

async function speak(text, lang) {
  if (!text || !state.voiceOn) return;
  const turn = ++state.speakTurn;
  state.speaking = true;
  try {
    if (sarvamReady() && !state.ttsFailed) {
      try {
        player = await sarvamSpeak(text, lang, () => turn === state.speakTurn && state.phase === "idle" && !document.hidden);
        if (player) await ended(player);
        return;
      }
      catch (e) { if (e.code === "fatal") { state.ttsFailed = true; toast(e.message, false); } }
    }
    if (turn !== state.speakTurn || state.phase !== "idle") return; // the vendor started talking
    try { await deviceSpeak(text, lang); }
    catch (e) {
      if (e.code === "voice" && !state.voiceHint) {
        state.voiceHint = true;
        toast(T("ఫోన్‌లో తెలుగు వాయిస్ లేదు: సెట్టింగ్స్ → వాయిస్ డౌన్‌లోడ్", "No Telugu voice on this phone: Settings → Download voice"), false);
      }
    }
  } finally {
    if (turn === state.speakTurn) state.speaking = false;
  }
}

/** Silence the app before the mic opens, so it does not hear its own reply. */
async function hush() {
  const wasSpeaking = state.speaking || Boolean(player && !player.paused);
  state.speakTurn++;
  state.speaking = false;
  player?.pause();
  await stopSpeaking();
  if (wasSpeaking) await sleep(250);
}

// ---------------------------------------------------------------- listening
// One mic at a time: idle -> listening -> thinking -> idle. Every start gets a
// generation number; anything that finishes for an older generation is ignored.
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
let recognizer = null;
const useSarvamStt = () => sarvamReady() && !state.sttFailed && Boolean(navigator.mediaDevices?.getUserMedia);
// codemix Telugu+English by default; "auto" lets Sarvam detect any Indian language
const speechLanguage = () => ({ te: "te-IN", en: "en-IN", auto: "unknown" })[state.settings.speech || "te"] || "te-IN";

function setPhase(phase) {
  state.phase = phase;
  state.listening = phase === "listening";
  const mic = $("#mic");
  mic.classList.toggle("listening", phase === "listening");
  mic.classList.toggle("busy", phase === "thinking");
  mic.setAttribute("aria-pressed", String(phase === "listening"));
  if (phase !== "listening") mic.style.setProperty("--level", 0);
}

function nothingHeard(why = "") {
  state.quiet = (state.quiet || 0) + 1;
  showHeard("");
  toast(why || T("వినిపించలేదు. ట్యాప్ చేసి వెంటనే చెప్పండి.", "Didn't catch that. Tap and speak right away."), false);
}

async function startListening(hold = false) {
  if (state.phase !== "idle") return;
  const gen = ++state.gen;
  setPhase("listening");
  vibrate(8);
  showHeard(hold ? T("వింటున్నాను… వదిలితే ఆగుతుంది", "Listening… release to stop") : T("వింటున్నాను…", "Listening…"), true);
  await hush();
  if (gen !== state.gen) return;
  if (useSarvamStt()) return startRecording(gen, hold);
  if (nativeRecognizer()) return startNative(gen);
  if (Recognition) return startBrowser(gen);
  setPhase("idle");
  toast(T("మైక్ అందుబాటులో లేదు. టైప్ చేయండి.", "No microphone here. Please type."), false);
}

const NATIVE_HELP = {
  nomatch: () => T("వినిపించలేదు. ట్యాప్ చేసి వెంటనే చెప్పండి.", "Didn't catch that. Tap and speak right away."),
  network: () => T("ఫోన్ వినికిడికి ఇంటర్నెట్ లేదా ఆఫ్‌లైన్ తెలుగు ప్యాక్ కావాలి. టైప్ చేయండి.", "The phone's speech needs internet or its offline Telugu pack. Or type."),
  busy: () => T("మైక్ బిజీగా ఉంది. మళ్ళీ ట్యాప్ చేయండి.", "The mic was busy. Tap again."),
};

async function startNative(gen, attempt = 0) {
  state.nativeGen = gen;
  try {
    const heard = await nativeListen(state.lang);
    if (gen !== state.gen) return;
    setPhase("idle");
    if (heard.trim()) send(heard); else nothingHeard();
  } catch (e) {
    if (gen !== state.gen) return;
    if (e.code === "busy" && attempt === 0) { // recogniser still closing: once more
      await nativeStop();
      await sleep(450);
      if (gen === state.gen && state.phase === "listening") return startNative(gen, 1);
      return;
    }
    setPhase("idle");
    nothingHeard(NATIVE_HELP[e.code]?.() || (e instanceof VoiceError ? e.message : String(e.message || e)));
  }
}

function startBrowser(gen) {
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
    if (gen === state.gen) showHeard(finalText + interim, true);
  };
  recognizer.onerror = (ev) => { if (gen === state.gen && ev.error !== "no-speech" && ev.error !== "aborted") toast(`Mic: ${ev.error}`, false); };
  recognizer.onend = () => {
    recognizer = null;
    if (gen !== state.gen) return;
    setPhase("idle");
    if (finalText.trim()) send(finalText); else nothingHeard();
  };
  recognizer.start();
}

// Sarvam path: record WAV ourselves, detect when the speaker stops, transcribe.
// The shopkeeper stands close to the phone, so their voice is much louder than the
// shop: the first 300 ms measure the background, and only sound well above it
// counts as speech. Tap mode stops ~2 s after they finish (or after 7 s of
// nothing); hold mode records until the finger lifts.
let capture = null;
async function startRecording(gen, hold) {
  let floor = 0, frames = 0, threshold = 0.12, spoke = false, quietSince = 0;
  const onFrame = (peak, seconds) => {
    if (gen !== state.gen || state.phase !== "listening") return;
    $("#mic").style.setProperty("--level", Math.min(1, peak * 2.2).toFixed(2));
    if (seconds < 0.3) {
      floor += peak; frames += 1;
      threshold = Math.min(0.45, Math.max(0.09, (floor / frames) * 2.2 + 0.04));
      return;
    }
    if (peak > threshold) { spoke = true; quietSince = seconds; }
    if (seconds >= MAX_SECONDS) { stopListening(); return; } // the speech service takes 30 s at most
    if (state.holding) return;
    if (spoke && seconds - quietSince > 2.0) stopListening(); // 2 s: shopkeepers pause mid-sentence
    else if (!spoke && seconds > 7) stopListening();
    else if (seconds >= MAX_SECONDS) stopListening();
  };
  try {
    capture = await startCapture(onFrame);
  } catch (e) {
    if (gen !== state.gen) return;
    setPhase("idle"); showHeard("");
    toast(e.code === "perm"
      ? T("మైక్ అనుమతి లేదు. ఫోన్ సెట్టింగ్స్ → యాప్స్ → Vanik → అనుమతులు.", "Microphone blocked. Phone Settings → Apps → Vanik → Permissions.")
      : T("మైక్ తెరవలేకపోయాను. మళ్ళీ ట్యాప్ చేయండి.", "Couldn't open the mic. Tap again."), false);
    return;
  }
  if (gen !== state.gen) { capture.cancel(); capture = null; return; }
  capture.hold = hold;
  capture.gen = gen;
  capture.spoke = () => spoke;
}

async function finishRecording() {
  const cap = capture;
  capture = null;
  if (!cap) return;
  const gen = cap.gen;
  const seconds = cap.seconds();
  const spoke = cap.spoke();
  const blob = cap.stop();
  if (gen !== state.gen) return;
  if (!spoke || seconds < 0.5) { setPhase("idle"); nothingHeard(); return; }
  setPhase("thinking");
  showHeard(T("అర్థం చేసుకుంటున్నాను…", "Understanding…"), true);
  try {
    const heard = await sarvamTranscribe(blob, speechLanguage());
    state.sttErrors = 0;
    if (gen !== state.gen) return;
    if (!heard.text) { setPhase("idle"); nothingHeard(); return; }
    await send(heard.text);
  } catch (e) {
    if (gen !== state.gen) return;
    showHeard("");
    // a bad key or no credits: stop using Sarvam. A network blip: only after two in a row.
    state.sttErrors = (state.sttErrors || 0) + 1;
    if (e.code === "fatal" || state.sttErrors >= 2) {
      state.sttFailed = true;
      state.sttFatal = e.code === "fatal";
      toast(`${e.message} ${T("ఫోన్ వినికిడికి మారాను.", "Switched to the phone's recogniser.")}`, false);
    } else {
      toast(`${e.message} ${T("మళ్ళీ చెప్పండి.", "Please say it again.")}`, false);
    }
  } finally {
    if (gen === state.gen) setPhase("idle");
  }
}

function stopListening() {
  if (state.phase !== "listening") return;
  if (capture) { finishRecording(); return; }
  if (recognizer) { recognizer.stop(); return; } // onend takes over
  if (nativeRecognizer() && state.nativeGen === state.gen) {
    // Android hands back what it heard after stop(); wait for it, but not forever
    const gen = state.gen;
    setPhase("thinking");
    nativeStop();
    setTimeout(() => { if (gen === state.gen && state.phase === "thinking") { state.gen++; setPhase("idle"); showHeard(""); } }, 4000);
    return;
  }
  state.gen++; // still starting up: cancel
  setPhase("idle");
  showHeard("");
}

// Tap: listen until the speaker stops. Press and hold (0.6 s): listen only while
// held, best in a crowd. A hold released within a second counts as a tap, so a
// slow tap never ends in "didn't catch that".
function micTap() {
  if (state.phase === "thinking") { // stuck on a slow network: a tap cancels
    cancelVoiceCalls(); state.gen++; setPhase("idle"); showHeard(""); vibrate(8);
    toast(T("ఆపేశాను. మళ్ళీ చెప్పండి లేదా టైప్ చేయండి.", "Cancelled. Say it again, or type."), false, 2500);
    return;
  }
  if (state.phase === "listening") stopListening(); else startListening();
}
{
  const mic = $("#mic");
  let pressTimer = null, holdStarted = 0;
  mic.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    try { mic.setPointerCapture(e.pointerId); } catch { /* not supported */ }
    clearTimeout(pressTimer);
    pressTimer = setTimeout(() => {
      pressTimer = null;
      if (state.phase === "idle") { state.holding = true; holdStarted = performance.now(); startListening(true); }
    }, 600);
  });
  const release = () => {
    if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; micTap(); return; }
    if (!state.holding) return;
    state.holding = false;
    if (performance.now() - holdStarted < 1000) {
      showHeard(T("వింటున్నాను…", "Listening…"), true); // short hold: carry on as a tap
      return;
    }
    stopListening();
  };
  mic.addEventListener("pointerup", release);
  mic.addEventListener("pointercancel", release);
  mic.addEventListener("click", (e) => { if (e.detail === 0) micTap(); }); // keyboard / screen reader
  mic.addEventListener("contextmenu", (e) => e.preventDefault());
}
$("#mode-hint").addEventListener("click", () => openSettings());
$(".empty-orb").addEventListener("click", () => { if (state.phase === "idle") startListening(); });

// ---------------------------------------------------------------- connectivity
function refreshNet() {
  const online = navigator.onLine !== false;
  const hint = $("#mode-hint");
  const mode = ["auto", "ai", "rules"].includes(state.settings.engine) ? state.settings.engine : state.settings.smart === false ? "rules" : "auto";
  const ai = Boolean(sarvamKey()) && online && mode !== "rules";
  hint.hidden = ai;
  hint.textContent = mode === "rules" ? T("నియమాలు మాత్రమే మోడ్ (సెట్టింగ్స్ → Sarvam AI)", "Rules-only mode (Settings → Sarvam AI)") : !sarvamKey() ? T("ఆఫ్‌లైన్ నియమాలు · ఏ విధంగా మాట్లాడినా అర్థం కావాలంటే Sarvam కీ పెట్టండి", "Offline rules · add a Sarvam key to speak freely")
    : T("ఆఫ్‌లైన్ నియమాలు · ఇంటర్నెట్ లేదు", "Offline rules · no internet");
  $("#net").classList.toggle("off", !online);
  $("#net-label").textContent = online ? "" : T("ఆఫ్‌లైన్", "Offline");
  $("#net").title = online ? "online" : "offline";
}
window.addEventListener("online", () => {
  if (!state.sttFatal) { state.sttFailed = false; state.sttErrors = 0; } // back online: try Sarvam again
  refreshNet();
});
window.addEventListener("offline", refreshNet);

// ---------------------------------------------------------------- back button / gesture
// Android's back closes what is on top (help, a sheet, the mic, a settings page),
// then goes to the previous screen; on the calculator it puts the app away.
function handleBack() {
  if ($(".auth") || $(".lock")) return false;
  if ($(".spot")) { $(".spot").remove(); return true; }
  if (sheetClose) { sheetClose(); return true; }
  if (state.phase === "listening") { stopListening(); return true; }
  if (state.view === "settings" && $("#settings-body > .back-link")) { openSettings(); return true; }
  if (state.view !== "bill") {
    let prev = (state.trail || []).pop();
    while (prev && prev === state.view) prev = state.trail.pop();
    go(prev || "bill", null, true);
    return true;
  }
  return false;
}
{
  const AppPlugin = window.Capacitor?.Plugins?.App;
  AppPlugin?.addListener?.("backButton", () => { if (!handleBack()) AppPlugin.minimizeApp(); });
  window.mmBack = handleBack; // browser tests press "back" through this
}

// ---------------------------------------------------------------- start
$("#item-search").addEventListener("input", () => loadPrices());
applyLang();
refreshBill();
api("/api/settings").then((st) => {
  state.settings = st || {};
  refreshNet();
  applyShop();
  if (!state.settings.profile?.name) createAccount();
  else lockScreen(); // shows only when a PIN is set
});
if (isNative()) document.body.classList.add("native");

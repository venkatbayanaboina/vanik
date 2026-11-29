// MandiMate screens. Billing runs on the phone (local-api.js); voice comes from
// Sarvam or the phone itself (voice.js). Visual language: few words, big numbers,
// a picture for every vegetable, motion that confirms what happened.
import { exportNotebook, localApi, previewLine, resetUnderstanding } from "./local-api.js";
import {
  VoiceError, deviceSpeak, isNative, nativeListen, nativeRecognizer, nativeStop,
  MAX_SECONDS, installVoices, sarvamKey, startCapture, sarvamReady, sarvamSpeak, sarvamTranscribe, setSarvamKey, stopSpeaking,
} from "./voice.js";
import { ITEMS as ALL_ITEMS, ITEMS_BY_KEY as ITEMS } from "./core/parser.js";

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
  totals: { bill: 0, book: 0, dues: 0 },
  settings: {},
  holding: false,
  lastVoice: false, // the last command came from the mic: questions re-open it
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
  renderBill(r.bill);
}

// ---------------------------------------------------------------- talking to the engine
async function send(text, voice = true) {
  text = String(text || "").trim();
  if (!text) return;
  state.lastVoice = voice;
  showHeard(text);
  try {
    const r = await api("/api/command", { method: "POST", body: JSON.stringify({ text }) });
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
  smart_off: ["స్మార్ట్ అర్థం ఆఫ్", "smart understanding off"],
  offline: ["ఇంటర్నెట్ లేదు", "offline"],
  network: ["Sarvam చేరలేదు", "Sarvam not reachable"],
  key_rejected: ["Sarvam కీ పనిచేయలేదు/క్రెడిట్స్ లేవు", "Sarvam key rejected or no credits"],
  unchecked: ["AI సంఖ్యలు సరిపోలలేదు", "AI numbers didn't match what was said"],
};
const warnedWhy = new Set();
function showEngine(r) {
  if (!r.engine) return;
  const why = r.engine_why || "";
  const [te, en] = ENGINE_WHY[why] || [why.replace(/^error: /, ""), why.replace(/^error: /, "")];
  const chip = h("button", { type: "button", class: `engine ${r.engine}`, onclick: openSettings,
    title: r.engine === "ai" ? "Sarvam AI" : `${T(te, en)}` },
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

function handleResult(r) {
  const text = state.lang === "te" ? r.reply.te : r.reply.en;
  // reply in the language the shopkeeper spoke (Settings can pin it to the app's)
  const voiceLang = state.settings.reply === "app" ? state.lang : (r.lang === "en" ? "en" : "te");
  const speakText = r.speak ? r.speak[voiceLang] : text;
  if (r.intent === "confirm" && r.ok) {
    celebrate(r.bill?.payable, r.saved_bill_id, r.payments, r.customer);
    renderBill(null);
    if (state.view === "khata") loadKhata();
  } else {
    renderBill(r.bill);
    // the screen already shows the bill: only surface questions, notes and problems
    const ask = (r.awaiting_rate || []).length || !r.ok
      || ["query", "cancel", "read_bill", "ask", "unclear", "customer_payment", "undo", "discount", "price_query"].includes(r.intent);
    if (ask) toast(text, r.ok, r.intent === "ask" ? 6000 : 3200);
    else if (r.notes?.length) toast(r.notes[0], true);
  }
  const spoken = speak(speakText, voiceLang);
  // a question ("whose name?") re-opens the mic once the question has been read out
  if (r.intent === "ask" && state.lastVoice) {
    Promise.resolve(spoken).then(() => { if (state.phase === "idle") startListening(); });
  }
  if (r.intent === "customer_payment" && r.ok) go("khata");
  if (r.intent === "query" && r.ok && r.query?.kind === "due") go("khata");
  else if (r.intent === "query" && r.ok) {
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
let sheetClose = null;
function openSheet(title, ...parts) {
  const content = parts.filter((p) => p != null && p !== false); // optional rows are passed as null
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
    h("div", { class: "try" }, examples.map((ex) =>
      h("button", { type: "button", onclick: () => { close(); send(ex, false); } }, ex))));
});

// ---------------------------------------------------------------- saving with a name / split
const APP_VERSION = "0.7.0";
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
    chips.replaceChildren(...people.filter((p) => !q || p.name.toLowerCase().includes(q)).slice(0, 8).map((p) =>
      h("button", { type: "button", onclick: () => { name.value = p.name; showChips(); } },
        p.name, Number(p.balance) > 0 ? h("span", { class: "due" }, `  ₹${fmt(p.balance)}`) : null)));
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
async function loadKhata() {
  const people = await api("/api/customers");
  const q = ($("#cust-search").value || "").trim().toLowerCase();
  const owing = people.filter((p) => Number(p.balance) > 0);
  countTo($("#dues-total"), "dues", owing.reduce((a, p) => a + Number(p.balance), 0).toFixed(2));
  $("#dues-sub").textContent = owing.length ? T(`${owing.length} మంది బాకీ`, `${owing.length} customer${owing.length === 1 ? "" : "s"} owe`) : "";
  const shown = people.filter((p) => !q || p.name.toLowerCase().includes(q));
  const body = [];
  if (shown.length) {
    body.push(h("div", { class: "card" }, shown.map((p) => h("button", { type: "button", class: "row", onclick: () => openCustomer(p.id) },
      h("div", { class: "avatar", "aria-hidden": "true" }, [...p.name][0].toUpperCase()),
      h("div", { class: "row-main" }, h("div", { class: "row-title" }, p.name), p.phone ? h("div", { class: "row-sub" }, p.phone) : null),
      h("div", { class: `row-amt ${Number(p.balance) > 0 ? "due" : "settled"}` }, Number(p.balance) > 0 ? `₹${fmt(p.balance)}` : "✓")))));
  } else {
    body.push(h("div", { class: "empty" }, h("p", {}, q ? T("ఎవరూ దొరకలేదు", "No one found")
      : T("అప్పు బిల్లులు ఇక్కడ కనిపిస్తాయి. చెప్పండి: \"రమేష్ పేరు మీద అప్పు\"", "Credit bills show here. Say: \"credit on Ramesh\""))));
  }
  $("#khata-body").replaceChildren(...body);
}
$("#cust-search").addEventListener("input", () => loadKhata());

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
  const receive = async () => {
    if (!(Number(amount.value) > 0)) { amount.focus(); return; }
    try {
      const r = await api(`/api/customers/${id}/payments`, { method: "POST", body: JSON.stringify({ amount: amount.value, mode }) });
      close(); vibrate([10, 30, 10]); loadKhata();
      toast(T(`జమ అయ్యింది. ఇంకా బాకీ ₹${fmt(r.balance)}`, `Received. Still owes ₹${fmt(r.balance)}`), true);
    } catch (e) { toast(e.message, false); }
  };
  const remind = () => shareText(T(
    `నమస్తే ${c.name} గారు, ${state.settings.shopName || "మా షాప్"}లో మీ బాకీ ₹${fmt(c.balance)}. దయచేసి కట్టండి.`,
    `Hello ${c.name}, your pending amount at ${state.settings.shopName || "our shop"} is ₹${fmt(c.balance)}. Kindly pay.`), c.phone);
  const history = c.entries.map((e) => h("div", { class: "row" },
    h("div", { class: "row-main" }, h("div", { class: "row-title" }, e.kind === "credit"
      ? `${T("అప్పు", "Credit")}${e.billId ? `  ·  ${T("బిల్లు", "bill")} #${e.billId}` : ""}` : `${T("జమ", "Paid")}  ·  ${MODE_LABEL(e.mode || "cash")}`),
      h("div", { class: "row-sub" }, `${e.day}  ${e.time}`)),
    h("div", { class: `row-amt ${e.kind === "credit" ? "due" : "settled"}` }, `${e.kind === "credit" ? "+" : "−"}₹${fmt(e.amount)}`)));
  const close = openSheet(c.name,
    h("div", { class: "preview" }, h("span", {}, T("బాకీ", "Owes")), h("strong", { class: Number(c.balance) > 0 ? "due" : "settled" }, `₹${fmt(c.balance)}`)),
    h("div", { class: "set-h" }, T("డబ్బు వచ్చింది", "Money received")),
    h("div", { class: "field" }, h("span", {}, "₹"), amount, modeSeg),
    h("button", { type: "button", class: "btn primary", onclick: receive }, T("జమ చేయి", "Record payment")),
    Number(c.balance) > 0 ? h("button", { type: "button", class: "btn quiet", onclick: remind }, icon("i-share"), T("గుర్తు చేయి", "Send reminder")) : null,
    h("div", { class: "set-h" }, T("ఫోన్", "Phone")),
    h("div", { class: "type-row" }, phone),
    history.length ? h("div", { class: "set-h" }, T("చరిత్ర", "History")) : null,
    history.length ? h("div", { class: "card" }, history) : null);
}

// ---------------------------------------------------------------- bills: detail + share
function billText(b) {
  const head = [state.settings.shopName, `${T("బిల్లు", "Bill")} #${b.id} · ${b.day} ${b.time || ""}`.trim()].filter(Boolean);
  const lines = b.bill.lines.map((l) => `${state.lang === "te" ? l.telugu : l.english}  ${l.qty_label} × ${l.rate_label} = ₹${l.amount}`);
  const pays = (b.payments || []).map((p) => `${MODE_LABEL(p.mode)} ₹${fmt(p.amount)}`).join(", ");
  return [...head, "", ...lines, "", `${T("మొత్తం", "Total")}: ₹${b.bill.payable}`, pays,
    b.customer ? `${T("కస్టమర్", "Customer")}: ${b.customer}` : ""].filter((x) => x !== undefined).join("\n").trim();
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
    h("p", { class: "sub" }, `${b.day}  ${b.time}${b.customer ? `  ·  ${b.customer}` : ""}`),
    h("div", { class: "card" }, b.bill.lines.map((l) => h("div", { class: "row" }, tile(l.item),
      h("div", { class: "row-main" }, h("div", { class: "row-title" }, nameOf(l)), h("div", { class: "row-sub" }, `${l.qty_label} · ${l.rate_label}`)),
      h("div", { class: "row-amt" }, `₹${fmt(l.amount)}`)))),
    ...b.payments.map((p) => h("div", { class: "split-row" }, h("span", {}, MODE_LABEL(p.mode)), h("b", {}, `₹${fmt(p.amount)}`))),
    h("div", { class: "preview" }, h("span", {}, T("మొత్తం", "Total")), h("strong", {}, `₹${fmt(b.bill.payable)}`)),
    h("button", { type: "button", class: "btn primary", onclick: () => shareText(billText(b)) }, icon("i-share"), T("బిల్లు పంపు", "Share bill")));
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

function openSettings() {
  const key = sarvamKey();
  const st = state.settings;
  const keyInput = h("input", { type: "password", placeholder: key ? `•••• ${key.slice(-4)}` : T("Sarvam API కీ", "Sarvam API key"),
    spellcheck: false, autocomplete: "off", "aria-label": "Sarvam API key" });
  const status = h("p", { class: "status-line", "aria-live": "polite" });
  const shopName = h("input", { type: "text", value: st.shopName || "", placeholder: T("షాప్ పేరు", "Shop name"), "aria-label": "Shop name" });
  shopName.addEventListener("change", () => saveSettings({ shopName: shopName.value.trim() }));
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
  const row = (te, en, control, smallTe = "", smallEn = "") =>
    h("div", { class: "set-row" }, h("span", {}, T(te, en), smallEn ? h("small", {}, T(smallTe, smallEn)) : null), control);

  openSheet(T("సెట్టింగ్స్", "Settings"),
    h("div", { class: "set-h" }, T("షాప్", "Shop")),
    h("div", { class: "set-group" },
      h("div", { class: "type-row", style: "padding:10px 0" }, shopName),
      row("షాప్ రకం", "Shop type", seg([["veg", "కూరగాయలు", "Veg"], ["kirana", "కిరాణా", "Kirana"], ["both", "రెండూ", "Both"]],
        st.shopType || "both", (v) => saveSettings({ shopType: v }), "Shop type"))),

    h("div", { class: "set-h" }, T("వాయిస్", "Voice")),
    h("div", { class: "set-group" },
      row("Sarvam AI", "Sarvam AI", h("span", { class: "pill" }, key ? "✓" : T("లేదు", "not set")),
        "మాట అర్థం చేసుకోవడానికి, వినడానికి, మాట్లాడటానికి", "Understands, listens and speaks"),
      h("div", { class: "type-row", style: "padding-bottom:12px" }, keyInput,
        h("button", { type: "button", class: "btn primary", "aria-label": "Save key", onclick: () => {
          if (!keyInput.value.trim()) return;
          setSarvamKey(keyInput.value);
          state.sttFailed = false; state.sttFatal = false; state.sttErrors = 0; state.ttsFailed = false;
          resetUnderstanding();
          keyInput.value = ""; keyInput.placeholder = `•••• ${sarvamKey().slice(-4)}`;
          status.textContent = T("కీ సేవ్ అయ్యింది", "Key saved");
          refreshNet();
        } }, "✓")),
      row("స్మార్ట్ అర్థం", "Smart understanding", toggle(st.smart !== false, (on) => { saveSettings({ smart: on }); resetUnderstanding(); }, "Smart understanding"),
        "ఎలా మాట్లాడినా అర్థం చేసుకుంటుంది (ఇంటర్నెట్)", "Any way of speaking (needs internet)"),
      row("మాట్లాడే భాష", "Speech", seg([["te", "తెలుగు+EN", "Telugu+EN"], ["en", "English", "English"], ["auto", "ఆటో", "Auto"]],
        st.speech || "te", (v) => saveSettings({ speech: v }), "Speech language")),
      row("జవాబు భాష", "Reply in", seg([["spoken", "మాట్లాడిన భాష", "As spoken"], ["app", "యాప్ భాష", "App language"]],
        st.reply || "spoken", (v) => saveSettings({ reply: v }), "Reply language")),
      row("జవాబు వినిపించు", "Speak replies", toggle(state.voiceOn, (on) => {
        state.voiceOn = on; keep("mm-voice", on ? "1" : "0"); if (!on) stopSpeaking();
      }, "Speak replies"))),
    h("button", { type: "button", class: "btn quiet", onclick: async () => {
      state.ttsFailed = false;
      try { await sarvamSpeak(T("నమస్తే. మండీమేట్ సిద్ధంగా ఉంది.", "MandiMate is ready."), state.lang); status.textContent = "Sarvam ✓"; }
      catch (e) { status.textContent = e.message; }
    } }, T("వాయిస్ పరీక్ష", "Test voice")),
    isNative() ? h("button", { type: "button", class: "btn quiet", onclick: installVoices }, T("ఫోన్ వాయిస్ డౌన్‌లోడ్", "Download phone voice")) : null,
    status,

    h("div", { class: "set-h" }, T("డేటా", "Data")),
    h("button", { type: "button", class: "btn quiet", onclick: downloadBackup }, T("బ్యాకప్ ఫైల్ సేవ్", "Save backup file")),
    h("button", { type: "button", class: "btn quiet", onclick: () => file.click() }, T("బ్యాకప్ నుంచి తిరిగి తెచ్చు", "Restore from backup")), file,
    h("button", { type: "button", class: "btn danger", onclick: eraseEverything }, T("మొత్తం డేటా తీసేయి", "Erase all data")),

    h("div", { class: "set-h" }, T("గురించి", "About")),
    h("button", { type: "button", class: "btn quiet", onclick: openPrivacy }, icon("i-shield"), T("ప్రైవసీ", "Privacy")),
    key ? h("button", { type: "button", class: "btn danger", onclick: () => { setSarvamKey(""); resetUnderstanding(); status.textContent = T("కీ తీసేశాను", "Key removed"); refreshNet(); } }, T("Sarvam కీ తీసేయి", "Remove Sarvam key")) : null,
    h("p", { class: "hint", style: "text-align:center" }, `MandiMate ${APP_VERSION}`));
}
$("#open-settings").addEventListener("click", openSettings);

function downloadBackup() {
  const text = exportNotebook();
  const name = `mandimate-backup-${todayIso()}.json`;
  try {
    const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
    const a = h("a", { href: url, download: name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  } catch { /* falls through to share */ }
  // Android WebViews may ignore downloads: offer the share sheet / clipboard too
  shareText(text).catch(() => {});
}

function eraseEverything() {
  const typed = h("input", { type: "text", autocomplete: "off", "aria-label": "Confirm", placeholder: "DELETE" });
  const close = openSheet(T("మొత్తం డేటా తీసేయాలా?", "Erase all data?"),
    h("p", { class: "sub" }, T("బిల్లులు, అప్పులు, ధరలు, సరుకులు అన్నీ ఈ ఫోన్ నుంచి పోతాయి. ముందు బ్యాకప్ సేవ్ చేయండి. నిర్ధారించడానికి DELETE అని టైప్ చేయండి.",
      "Bills, credit, prices and items are removed from this phone. Save a backup first. Type DELETE to confirm.")),
    h("div", { class: "type-row" }, typed),
    h("button", { type: "button", class: "btn danger", onclick: async () => {
      if (typed.value.trim().toUpperCase() !== "DELETE") { typed.focus(); return; }
      await api("/api/erase", { method: "POST" });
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
    ["Stays on this phone", ["Bills, customer names, phone numbers, credit, prices and items are saved only on this phone. There is no MandiMate server, no account, no tracking and no ads."]],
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

// ---------------------------------------------------------------- first run
function onboarding() {
  const shop = h("input", { type: "text", placeholder: T("షాప్ పేరు", "Shop name"), "aria-label": "Shop name" });
  const key = h("input", { type: "password", placeholder: T("Sarvam API కీ (ఐచ్ఛికం)", "Sarvam API key (optional)"), autocomplete: "off", "aria-label": "Sarvam key" });
  let type = "both";
  const close = openSheet(T("మండీమేట్‌కు స్వాగతం", "Welcome to MandiMate"),
    h("div", { class: "welcome-mark", "aria-hidden": "true" }, "₹"),
    h("p", { class: "sub" }, T("మాట్లాడితే బిల్లు. తెలుగు, ఇంగ్లీష్, కలిపి: ఎలాగైనా.", "Speak, and the bill is made. Telugu, English or both mixed.")),
    h("div", { class: "type-row" }, shop),
    h("div", { class: "set-h" }, T("షాప్ రకం", "Shop type")),
    seg([["veg", "కూరగాయలు", "Vegetables"], ["kirana", "కిరాణా", "Kirana"], ["both", "రెండూ", "Both"]], type, (v) => { type = v; }, "Shop type"),
    h("div", { class: "set-h" }, "Sarvam AI"),
    h("div", { class: "type-row" }, key),
    h("p", { class: "hint" }, T("కీ ఉంటే ఎలా మాట్లాడినా అర్థం చేసుకుంటుంది. dashboard.sarvam.ai లో తీసుకోండి. తర్వాత సెట్టింగ్స్‌లో కూడా పెట్టొచ్చు.",
      "With a key it understands any way of speaking. Get one at dashboard.sarvam.ai, or add it later in Settings.")),
    h("button", { type: "button", class: "btn primary", onclick: async () => {
      if (key.value.trim()) setSarvamKey(key.value);
      await saveSettings({ shopName: shop.value.trim(), shopType: type, onboarded: true });
      close(); refreshNet();
    } }, T("మొదలుపెట్టు", "Start")),
    h("button", { type: "button", class: "btn quiet", onclick: openPrivacy }, icon("i-shield"), T("ప్రైవసీ", "Privacy")));
}

// ---------------------------------------------------------------- views
function go(view) {
  state.view = view;
  $$(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${view}`));
  $$(".tab[data-view]").forEach((t) => t.toggleAttribute("aria-current", t.dataset.view === view));
  $$(".tab[data-view]").forEach((t) => { if (t.dataset.view === view) t.setAttribute("aria-current", "page"); });
  $("#pay").hidden = view !== "bill" || $("#lines").children.length === 0;
  if (view === "book") loadNotebook();
  if (view === "prices") loadPrices();
  if (view === "khata") loadKhata();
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
    body.push(h("div", { class: "section-h" }, T("సరుకులు", "Items")));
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
      h("button", { type: "button", class: "row", onclick: () => openBill(b.id) },
        h("div", { class: "row-main" },
          h("div", { class: "row-title" }, `#${b.id}  ·  ${b.time}${b.customer ? `  ·  ${b.customer}` : ""}`),
          h("div", { class: "row-sub" }, b.bill.lines.map((l) => (state.lang === "te" ? l.telugu : l.english)).join(", "))),
        h("span", { class: `pill ${b.payment_mode}` }, T(...PAY[b.payment_mode])),
        h("div", { class: "row-amt" }, `₹${fmt(b.payable)}`)))));
  }
  if (!s.list.length) body.push(h("div", { class: "empty" }, h("p", {}, T("ఇంకా అమ్మకాలు లేవు", "No sales yet"))));
  $("#book-body").replaceChildren(...body);
}

// ---------------------------------------------------------------- prices + vegetables
async function loadPrices() {
  const prices = await api("/api/prices");
  const type = state.settings.shopType || "both";
  const q = ($("#item-search").value || "").trim().toLowerCase();
  const fits = (it) => it.custom || type === "both" || (type === "veg" ? it.category !== "grocery" : it.category === "grocery");
  const matches = (it) => !q || [it.english, it.telugu, ...(it.extra || [])].some((n) => String(n).toLowerCase().includes(q));
  const order = ALL_ITEMS.filter((it) => (q ? matches(it) : fits(it)))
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
        h("span", { class: `pr ${p ? "" : "none"}` }, p ? p.rate_label : "—"));
    }));
}

const UNITS = [["kg", "కిలో", "kg"], ["l", "లీటర్", "litre"], ["piece", "ఒక్కటి", "piece"], ["packet", "ప్యాకెట్", "packet"], ["bunch", "కట్ట", "bunch"], ["dozen", "డజను", "dozen"]];

/** One sheet per vegetable: its price and the extra names the vendor uses for it;
 *  for the vendor's own vegetables, also the names and unit. item=null adds one. */
function openVeg(item, current = null) {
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

  const save = async () => {
    try {
      const body = { names: namesIn.value, rate: rate.value.trim() || null };
      if (mine) Object.assign(body, { telugu: teIn.value, english: enIn.value, unit });
      const r = await api(item ? `/api/items/${item.key}` : "/api/items", { method: item ? "PUT" : "POST", body: JSON.stringify(body) });
      close(); vibrate(8); loadPrices();
      if (!item) toast(T(`${r.item.telugu} చేర్చాను. చెప్పండి: "${r.item.telugu} ఒక కిలో"`, `Added ${r.item.english}. Try: "${r.item.english} 1 kilo"`), true);
    } catch (e) { toast(state.lang === "te" && e.te ? e.te : e.message, false); }
  };
  rate.addEventListener("keydown", (e) => { if (e.key === "Enter") save(); });
  const forget = async () => {
    await api(`/api/items/${item.key}`, { method: "DELETE" });
    close(); vibrate(10); loadPrices();
  };
  const title = item ? (state.lang === "te" ? item.telugu : item.english) : T("కొత్త సరుకు", "New item");
  const close = openSheet(title,
    item ? h("div", { class: "editor-head" }, tile(item.key), h("div", { class: "line-meta" }, state.lang === "te" ? item.english : item.telugu)) : null,
    mine ? teRow : null, mine ? enRow : null,
    namesRow,
    h("p", { class: "hint" }, T("మీరు పిలిచే పేర్లు, కామాతో. వీటిలో ఏది చెప్పినా ఇదే సరుకు.",
      "Names you call it, separated by commas. Saying any of them means this item.")),
    mine ? unitSeg : null,
    h("div", { class: "field" }, h("span", {}, "₹"), rate, perLabel),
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
      try { player = await sarvamSpeak(text, lang); await ended(player); return; }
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
// counts as speech. Tap mode stops ~1.5 s after they finish (or after 7 s of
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
    if (state.holding) return;
    if (spoke && seconds - quietSince > 1.5) stopListening();
    else if (!spoke && seconds > 7) stopListening();
    else if (seconds >= MAX_SECONDS) stopListening();
  };
  try {
    capture = await startCapture(onFrame);
  } catch (e) {
    if (gen !== state.gen) return;
    setPhase("idle"); showHeard("");
    toast(e.code === "perm"
      ? T("మైక్ అనుమతి లేదు. ఫోన్ సెట్టింగ్స్ → యాప్స్ → MandiMate → అనుమతులు.", "Microphone blocked. Phone Settings → Apps → MandiMate → Permissions.")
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
  if (state.phase === "thinking") { vibrate(4); return; }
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
  const ai = Boolean(sarvamKey()) && online && state.settings.smart !== false;
  hint.hidden = ai;
  hint.textContent = !sarvamKey() ? T("ఆఫ్‌లైన్ నియమాలు · ఏ విధంగా మాట్లాడినా అర్థం కావాలంటే Sarvam కీ పెట్టండి", "Offline rules · add a Sarvam key to speak freely")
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

// ---------------------------------------------------------------- start
$("#item-search").addEventListener("input", () => loadPrices());
applyLang();
refreshBill();
api("/api/settings").then((st) => {
  state.settings = st || {};
  refreshNet();
  applyShop();
  if (!state.settings.onboarded) onboarding();
});
if (isNative()) document.body.classList.add("native");

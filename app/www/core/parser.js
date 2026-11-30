// Rule-based understanding of vendor speech: a port of mandimate/parser.py.
// transcript -> tokens -> lexemes -> atoms -> order lines + intent.
// Vocabulary comes from vocab.json, exported from mandimate/vocab.py, and the
// same test cases (app/test/cases.json) run against both versions.

import { F } from "./frac.js";
import { Unit } from "./billing.js";
import V from "./vocab.js";
import { helpTopic } from "./help.js";

const S = Object.fromEntries(Object.entries(V.sets).map(([k, v]) => [k, new Set(v)]));
// Built-in vegetables plus the vendor's own (setCustomItems). Exported objects are
// changed in place so every importer sees the vendor's vegetables too.
export const ITEMS = [...V.items];
export const ITEMS_BY_KEY = Object.fromEntries(V.items.map((i) => [i.key, i]));
const UNITS_WORDS = V.unitsWords;
const TEENS_WORDS = V.teensWords;
const TENS_WORDS = V.tensWords;
const NNARA = Object.fromEntries(Object.entries(V.nnaraForms).map(([k, v]) => [k, F(v)]));
const UNIT_WORDS = V.unitWords;
const PAYMENT_WORDS = V.paymentWords;
const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

// ---------------------------------------------------------------- tokenising

const ITEM_ALIASES = {};
const PHRASES = new Set();
let MAX_NGRAM = 1;

// "బ్రింజల్", "brinjol" -> brinjal: unknown words matched by consonant sound to one item.
const SOUND = {};
const TE_C = { "క": "k", "ఖ": "k", "గ": "g", "ఘ": "g", "చ": "ch", "ఛ": "ch", "జ": "j", "ఝ": "j", "ట": "t", "ఠ": "t", "డ": "d",
  "ఢ": "d", "ణ": "n", "త": "t", "థ": "t", "ద": "d", "ధ": "d", "న": "n", "ప": "p", "ఫ": "f", "బ": "b", "భ": "b", "మ": "m",
  "య": "y", "ర": "r", "ఱ": "r", "ల": "l", "ళ": "l", "వ": "v", "శ": "s", "ష": "s", "స": "s", "హ": "h", "ం": "n",
  "అ": "a", "ఆ": "a", "ఇ": "i", "ఈ": "i", "ఉ": "u", "ఊ": "u", "ఎ": "e", "ఏ": "e", "ఐ": "a", "ఒ": "o", "ఓ": "o", "ఔ": "a" };
export function soundKey(word) {
  let latin = "";
  for (const ch of String(word).normalize("NFC").toLowerCase()) latin += TE_C[ch] ?? (/[a-z]/.test(ch) ? ch : "");
  latin = latin.replace(/ph/g, "f").replace(/sh/g, "s").replace(/w/g, "v").replace(/z/g, "j");
  // keep a leading vowel ("atukulu" is not "thakkali"), drop the others
  return (latin[0] || "") + latin.slice(1).replace(/[aeiouh]/g, "").replace(/(.)\1+/g, "$1");
}
function soundsLikeItem(word) {
  if ([...word].length < 4) return null;
  const key = soundKey(word);
  return key.length >= 3 ? SOUND[key] || null : null;
}

function rebuildAliases() {
  for (const k of Object.keys(ITEM_ALIASES)) delete ITEM_ALIASES[k];
  // built-ins first, the vendor's names after: a vendor's word wins
  for (const item of ITEMS) {
    // the names shown on screen are always understood too, whatever the alias list says
    for (const a of [...item.aliases, item.english, String(item.english || "").replace(/'/g, ""), item.telugu]) {
      const t = normalise(a);
      if (t) ITEM_ALIASES[t] = item.key;
    }
  }
  for (const k of Object.keys(SOUND)) delete SOUND[k];
  const clash = new Set();
  for (const [alias, key] of Object.entries(ITEM_ALIASES)) {
    if (alias.includes(" ")) continue;
    const sk = soundKey(alias);
    if (sk.length < 3) continue;
    if (SOUND[sk] && SOUND[sk] !== key) clash.add(sk); else SOUND[sk] = key;
  }
  for (const sk of clash) delete SOUND[sk]; // ambiguous sounds match nothing
  PHRASES.clear();
  for (const p of [
    ...Object.keys(ITEM_ALIASES).filter((a) => a.includes(" ")),
    ...["FILLER_WORDS", "TODAY_WORDS", "REMOVE_WORDS", "CANCEL_WORDS", "NEXT_WORDS"]
      .flatMap((s) => [...S[s]]).filter((w) => w.includes(" ")),
  ]) PHRASES.add(p);
  MAX_NGRAM = Math.max(1, ...[...PHRASES].map((p) => p.split(" ").length));
}

const TELUGU = /[ఀ-౿]/;
const ENGLISH_NUMBER_WORDS = new Set(["a", "an", "one", "two", "three", "four", "five", "six",
  "seven", "eight", "nine", "zero", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen",
  "sixteen", "seventeen", "eighteen", "nineteen", "twenty", "thirty", "forty", "fifty", "sixty",
  "seventy", "eighty", "ninety"]);
const ROMAN_TELUGU_HINTS = new Set(
  [...Object.keys(UNITS_WORDS), ...Object.keys(TENS_WORDS), ...Object.keys(TEENS_WORDS),
    ...Object.keys(NNARA), "ara", "pavu", "mukkal", "kilolu", "rupayalu", "cheyyi", "teeseyi",
    "vaddu", "ivala", "ninna", "ammanu", "entha", "dhara", "kattalu", "katta", "inka", "sari",
    "ayyindi", "chupinchu", "nagadu", "appu", "baaki"].filter((w) => !ENGLISH_NUMBER_WORDS.has(w)),
);

const ROMAN_SUFFIXES = ["laki", "laku", "loki", "lu", "ki", "ku", "ni", "nu", "lo"];
const TELUGU_SUFFIXES = ["లకి", "లకు", "లో", "లు", "కి", "కు", "ని", "ను"];
const PER_SUFFIXES = new Set(["ki", "ku", "laki", "laku", "కి", "కు", "లకి", "లకు"]);
const FRACTIONS = { "½": " 0.5 ", "¼": " 0.25 ", "¾": " 0.75 " };

const known = (t) => has(ITEM_ALIASES, t) || has(UNIT_WORDS, t) || has(UNITS_WORDS, t)
  || has(TEENS_WORDS, t) || has(TENS_WORDS, t) || S.HUNDRED_WORDS.has(t) || has(NNARA, t)
  || S.RUPEE_WORDS.has(t) || S.HALF_WORDS.has(t) || S.QUARTER_WORDS.has(t)
  || S.THREE_QUARTER_WORDS.has(t);

export function normalise(text) {
  text = text.normalize("NFC").toLowerCase().replace(/‌|‍/g, "");
  // Telugu digits (౦-౯) as some speech engines write them -> ASCII
  text = text.replace(/[౦-౯]/g, (c) => String(c.charCodeAt(0) - 0x0c66));
  for (const [frac, repl] of Object.entries(FRACTIONS)) text = text.split(frac).join(repl);
  text = text.replace(/\b(\d+)\s+(\d+)\s*\/\s*(\d+)\b/g,
    (_, a, b, c) => F(a).add(F(b).div(F(c))).toString());
  text = text.replace(/\b(\d+)\s*\/\s*(\d+)\b/g, (_, a, b) => F(a).div(F(b)).toString());
  text = text.replace(/₹/g, " ₹ ").replace(/@/g, " @ ");
  text = text.replace(/(\d),(\d{3})/g, "$1$2");
  text = text.replace(/(\d)([^\d\s.,/])/gu, "$1 $2");
  text = text.replace(/([^\d\s.,/₹])(\d)/gu, "$1 $2");
  text = text.replace(/\s*\/\s*/g, " per ");
  text = text.replace(/(?<!\d),|,(?!\d)/g, " \u201a ");
  text = text.replace(/(?<!\d)[.;:!?|]|[.;:!?](?!\d)/g, " ");
  text = text.replace(/-/g, " ");
  return text.replace(/\s+/g, " ").trim();
}

export function tokenize(text) {
  // "today's", "Kumar's": the possessive is not part of the word
  const raw = normalise(text).split(" ").filter(Boolean).map((w) => w.replace(/['’]s$/, ""));
  const out = [];
  let i = 0;
  outer: while (i < raw.length) {
    for (let n = Math.min(MAX_NGRAM, raw.length - i); n > 1; n--) {
      const phrase = raw.slice(i, i + n).join(" ");
      if (PHRASES.has(phrase)) { out.push(phrase); i += n; continue outer; }
    }
    out.push(...splitSuffix(raw[i]));
    i += 1;
  }
  return out;
}

const SET_WORDS = new Set(Object.values(S).flatMap((set) => [...set]));

function splitSuffix(token) {
  // whole words first: "kattanu" (I paid) must not become "katta" (bunch) + "nu"
  if (!token || known(token) || SET_WORDS.has(token)) return [token];
  const suffixes = TELUGU.test(token) ? TELUGU_SUFFIXES : ROMAN_SUFFIXES;
  for (const suffix of suffixes) {
    if (token.endsWith(suffix) && [...token].length > [...suffix].length + 1) {
      const base = token.slice(0, -suffix.length);
      if (known(base)) return PER_SUFFIXES.has(suffix) ? [base, "ki"] : [base];
    }
  }
  return [token];
}

// ---------------------------------------------------------------- numbers

const ENGLISH_UNITS = new Set(["one", "two", "three", "four", "five", "six", "seven", "eight", "nine"]);
const DIGITS = /^\d+(\.\d+)?$/;
const isAscii = (s) => /^[\x00-\x7f]*$/.test(s);

function smallNumber(tokens, i) {
  let value = 0;
  let j = i;
  let seen = false;
  const t = j < tokens.length ? tokens[j] : "";
  if (has(UNITS_WORDS, t) && t !== "a" && t !== "an") {
    const unit = UNITS_WORDS[t];
    const nxt = j + 1 < tokens.length ? tokens[j + 1] : "";
    if (S.HUNDRED_WORDS.has(nxt)) {
      value = unit * 100; j += 2; seen = true;
    } else if (has(TENS_WORDS, nxt) && isAscii(t) && ENGLISH_UNITS.has(t)) {
      value = unit * 100 + TENS_WORDS[nxt]; j += 2; // "two fifty" = 250
      if (j < tokens.length && ENGLISH_UNITS.has(tokens[j])) { value += UNITS_WORDS[tokens[j]]; j += 1; }
      return [value, j];
    } else {
      return [unit, j + 1];
    }
  } else if ((t === "a" || t === "an") && j + 1 < tokens.length && S.HUNDRED_WORDS.has(tokens[j + 1])) {
    value = 100; j += 2; seen = true;
  } else if (S.HUNDRED_WORDS.has(t)) {
    value = 100; j += 1; seen = true;
  }
  if (j < tokens.length && tokens[j] === "and" && seen) j += 1;
  if (j < tokens.length && has(TEENS_WORDS, tokens[j])) return [value + TEENS_WORDS[tokens[j]], j + 1];
  if (j < tokens.length && has(TENS_WORDS, tokens[j])) {
    value += TENS_WORDS[tokens[j]];
    j += 1;
    seen = true;
    if (j < tokens.length && has(UNITS_WORDS, tokens[j])
        && !["a", "an", "oka", "okka"].includes(tokens[j]) && UNITS_WORDS[tokens[j]] > 0) {
      value += UNITS_WORDS[tokens[j]];
      j += 1;
    }
  }
  if (!seen) {
    if (j < tokens.length && has(TENS_WORDS, tokens[j])) return [TENS_WORDS[tokens[j]], j + 1];
    return [null, i];
  }
  return [value, j];
}

export function parseNumber(tokens, i) {
  const t = tokens[i];
  if (has(NNARA, t)) return [NNARA[t], i + 1];
  if (S.HALF_WORDS.has(t)) {
    let j = i + 1;
    if (j < tokens.length && (tokens[j] === "a" || tokens[j] === "an")) j += 1;
    return [F("0.5"), j];
  }
  if (S.QUARTER_WORDS.has(t)) {
    let j = i + 1;
    if (j < tokens.length && ["a", "an", "of"].includes(tokens[j])) {
      j += 1;
      if (j < tokens.length && (tokens[j] === "a" || tokens[j] === "an")) j += 1;
    }
    return [F("0.25"), j];
  }
  if (S.THREE_QUARTER_WORDS.has(t)) return [F("0.75"), i + 1];
  if (t === "three" && i + 1 < tokens.length && ["quarter", "quarters"].includes(tokens[i + 1])) {
    return [F("0.75"), i + 2];
  }

  let whole;
  let j;
  if (DIGITS.test(t)) {
    whole = F(t); j = i + 1;
  } else if (t === "a" || t === "an") {
    const nxt = i + 1 < tokens.length ? tokens[i + 1] : "";
    if (has(UNIT_WORDS, nxt) || S.HUNDRED_WORDS.has(nxt)) {
      if (S.HUNDRED_WORDS.has(nxt)) {
        const [value, jj] = smallNumber(tokens, i);
        return [value === null ? null : F(value), jj];
      }
      return [F(1), i + 1];
    }
    if (S.HALF_WORDS.has(nxt)) return [F("0.5"), i + 2];
    return [null, i];
  } else {
    const [value, jj] = smallNumber(tokens, i);
    if (value === null) return [null, i];
    whole = F(value); j = jj;
  }

  let k = j;
  if (k < tokens.length && tokens[k] === "and") k += 1;
  if (k < tokens.length && (tokens[k] === "a" || tokens[k] === "an")) k += 1;
  if (k < tokens.length) {
    const tail = tokens[k];
    if (["nnara", "nara", "న్నర"].includes(tail) || (S.HALF_WORDS.has(tail) && k > j)) {
      return [whole.add(F("0.5")), k + 1];
    }
    if (S.HALF_WORDS.has(tail) && !DIGITS.test(t)) return [whole.add(F("0.5")), k + 1];
    if (S.QUARTER_WORDS.has(tail)) {
      if (k + 1 < tokens.length && ["takkuva", "తక్కువ", "less"].includes(tokens[k + 1])) {
        return [whole.sub(F("0.25")), k + 2];
      }
      if (k > j || !DIGITS.test(t)) return [whole.add(F("0.25")), k + 1];
    }
    if (t !== "0" && DIGITS.test(tail) && ["0.5", "0.25", "0.75"].includes(tail) && k === j) {
      return [whole.add(F(tail)), k + 1];
    }
  }
  return [whole, j];
}

// ---------------------------------------------------------------- lexemes

const SEP = "\u201a";
const isTens = (w) => has(TENS_WORDS, w);
const isUnits = (w) => has(UNITS_WORDS, w) && Number(UNITS_WORDS[w]) > 0 && Number(UNITS_WORDS[w]) < 10;

/** "kilo 55 kilolu" said as words is "kilo 50, 5 kilolu": a tens word and a units word
 *  between two unit words are a rate and a quantity, not one number. */
function splitRateQty(out) {
  for (let i = 1; i + 1 < out.length; i++) {
    const lx = out[i];
    if (lx.kind !== "NUM" || out[i - 1].kind !== "UNIT" || out[i + 1].kind !== "UNIT") continue;
    const parts = lx.raw.split(" ");
    if (parts.length !== 2 || !isTens(parts[0]) || !isUnits(parts[1])) continue;
    out.splice(i, 1, { kind: "NUM", value: F(TENS_WORDS[parts[0]]), raw: parts[0] },
      { kind: "NUM", value: F(UNITS_WORDS[parts[1]]), raw: parts[1] });
  }
  return out;
}

export function lex(tokens) {
  const out = [];
  let i = 0;
  while (i < tokens.length) {
    const t = tokens[i];
    if (t === SEP) { i += 1; continue; } // a comma: only stops numbers running together
    const [value, j] = parseNumber(tokens, i);
    if (value !== null && j > i) {
      out.push({ kind: "NUM", value, raw: tokens.slice(i, j).join(" ") });
      i = j;
      continue;
    }
    if (has(ITEM_ALIASES, t)) out.push({ kind: "ITEM", value: ITEM_ALIASES[t], raw: t });
    else if (has(UNIT_WORDS, t)) out.push({ kind: "UNIT", value: UNIT_WORDS[t], raw: t });
    else if (S.RUPEE_WORDS.has(t)) out.push({ kind: "RUPEE", raw: t });
    else if (S.PER_WORDS.has(t) && t !== "oka") out.push({ kind: "PER", raw: t });
    else if (S.RATE_WORDS.has(t)) out.push({ kind: "RATE", raw: t });
    else if (S.TOTAL_WORDS.has(t)) out.push({ kind: "TOTAL", raw: t });
    else if (soundsLikeItem(t)) out.push({ kind: "ITEM", value: soundsLikeItem(t), raw: t });
    else out.push({ kind: "WORD", raw: t });
    i += 1;
  }
  return splitRateQty(out);
}

// ---------------------------------------------------------------- atoms

const at = (lexes, i, kind) => i < lexes.length && lexes[i].kind === kind;
const atom = (kind, value, unit = null, perQty = F(1), total = false) =>
  ({ kind, value, unit, perQty, total });

export function atomsFrom(lexes) {
  const out = [];
  let i = 0;
  while (i < lexes.length) {
    const lx = lexes[i];
    if (lx.kind === "ITEM") {
      out.push(atom("ITEM", lx.value));
      i += 1;
    } else if (lx.kind === "NUM") {
      let n = lx.value;
      if (at(lexes, i + 1, "UNIT")) {
        const unit = lexes[i + 1].value;
        i += 2;
        // "1 kg 200 gram" = 1.2 kg
        if (unit === Unit.KG && at(lexes, i, "NUM") && at(lexes, i + 1, "UNIT") && lexes[i + 1].value === Unit.G) {
          n = n.add(lexes[i].value.div(1000));
          i += 2;
        }
        out.push(atom("QTY", n, unit));
      } else if (at(lexes, i + 1, "RUPEE")) {
        const [price, ni] = priceTail(n, lexes, i + 2);
        out.push(price); i = ni;
      } else if (at(lexes, i + 1, "PER") && (at(lexes, i + 2, "UNIT") || (at(lexes, i + 2, "NUM") && !EACH.has(lexes[i + 1].raw)))) {
        const [price, ni] = priceTail(n, lexes, i + 1);
        out.push(price); i = ni;
      } else if (at(lexes, i + 1, "TOTAL")) {
        out.push(atom("PRICE", n, null, F(1), true));
        i += 2;
      } else {
        out.push(atom("BARE", n));
        i += 1;
      }
    } else if ((lx.kind === "RUPEE" || lx.kind === "RATE") && at(lexes, i + 1, "NUM")) {
      const [price, ni] = priceTail(lexes[i + 1].value, lexes, i + 2);
      out.push(price); i = ni;
    } else if (lx.kind === "RATE" && at(lexes, i + 1, "UNIT") && at(lexes, i + 2, "NUM")) {
      out.push(atom("PRICE", lexes[i + 2].value, lexes[i + 1].value));
      i += 3;
      if (at(lexes, i, "RUPEE")) i += 1;
    } else if (lx.kind === "TOTAL" && at(lexes, i + 1, "NUM")) {
      out.push(atom("PRICE", lexes[i + 1].value, null, F(1), true));
      i += 2;
      if (at(lexes, i, "RUPEE")) i += 1;
    } else if (lx.kind === "PER" && at(lexes, i + 1, "UNIT") && at(lexes, i + 2, "NUM")) {
      out.push(atom("PRICE", lexes[i + 2].value, lexes[i + 1].value));
      i += 3;
      if (at(lexes, i, "RUPEE")) i += 1;
    } else if (lx.kind === "UNIT" && (at(lexes, i + 1, "NUM") || (at(lexes, i + 1, "PER") && at(lexes, i + 2, "NUM")))) {
      const k = at(lexes, i + 1, "PER") ? i + 2 : i + 1;
      if (at(lexes, k + 1, "UNIT")) { i += 1; continue; }
      out.push(atom("PRICE", lexes[k].value, lx.value));
      i = k + 1;
      if (at(lexes, i, "RUPEE")) i += 1;
    } else {
      i += 1;
    }
  }
  return out;
}

function priceTail(amount, lexes, i) {
  const a = atom("PRICE", amount);
  if (at(lexes, i, "RUPEE")) i += 1;
  if (at(lexes, i, "TOTAL")) { a.total = true; return [a, i + 1]; }
  if (at(lexes, i, "PER")) {
    if (at(lexes, i + 1, "UNIT")) { a.unit = lexes[i + 1].value; return [a, i + 2]; }
    if (at(lexes, i + 1, "NUM") && at(lexes, i + 2, "UNIT")) {
      a.perQty = lexes[i + 1].value; a.unit = lexes[i + 2].value;
      return [a, i + 3];
    }
  }
  if (at(lexes, i, "UNIT") && !at(lexes, i + 1, "NUM")) { a.unit = lexes[i].value; return [a, i + 1]; }
  if (at(lexes, i, "NUM") && lexes[i].value.eq(1) && ["a", "an", "oka", "okka"].includes(lexes[i].raw)
      && at(lexes, i + 1, "UNIT")) {
    a.unit = lexes[i + 1].value;
    return [a, i + 2];
  }
  return [a, i];
}

// ---------------------------------------------------------------- grouping

export const newLine = () => ({ item: null, qty: null, unit: null, price: null, priceUnit: null,
  pricePerQty: F(1), priceIsTotal: false, bares: [] });

export function group(atoms) {
  const groups = [];
  let cur = newLine();
  const push = () => {
    if (cur.item || cur.qty !== null || cur.price !== null || cur.bares.length) groups.push(cur);
    cur = newLine();
  };
  for (const a of atoms) {
    if (a.kind === "ITEM") {
      if (cur.item !== null) push();
      cur.item = a.value;
    } else if (a.kind === "QTY") {
      if (cur.qty !== null) push();
      cur.qty = a.value; cur.unit = a.unit;
    } else if (a.kind === "PRICE") {
      if (cur.price !== null) push();
      cur.price = a.value; cur.priceUnit = a.unit; cur.pricePerQty = a.perQty; cur.priceIsTotal = a.total;
    } else if (a.kind === "BARE") {
      if (cur.item && cur.qty !== null && cur.price !== null) push();
      cur.bares.push(a.value);
    }
  }
  push();
  return mergeOrphans(groups);
}

function mergeOrphans(groups) {
  const out = [];
  groups.forEach((g, idx) => {
    if (g.item !== null) { out.push(g); return; }
    const prev = out.length ? out[out.length - 1] : null;
    const nxt = idx + 1 < groups.length ? groups[idx + 1] : null;
    let target = null;
    for (const cand of [prev, nxt]) {
      if (!cand || cand.item === null) continue;
      if ((g.price !== null && cand.price !== null) || (g.qty !== null && cand.qty !== null)) continue;
      target = cand;
      break;
    }
    if (!target) { out.push(g); return; }
    if (g.qty !== null) { target.qty = g.qty; target.unit = g.unit; }
    if (g.price !== null) {
      target.price = g.price; target.priceUnit = g.priceUnit;
      target.pricePerQty = g.pricePerQty; target.priceIsTotal = g.priceIsTotal;
    }
    target.bares = target === nxt ? [...g.bares, ...target.bares] : [...target.bares, ...g.bares];
  });
  return out;
}

export function resolveBares(line) {
  const item = ITEMS_BY_KEY[line.item || ""];
  const counted = Boolean(item) && [Unit.PIECE, Unit.BUNCH, Unit.DOZEN].includes(item.defaultUnit);
  const defaultUnit = item ? item.defaultUnit : Unit.KG;
  for (const n of line.bares) {
    if (line.qty === null && line.price === null && (counted || n.lte(10))) {
      line.qty = n; line.unit = defaultUnit;
    } else if (line.price === null) {
      line.price = n;
    } else if (line.qty === null) {
      line.qty = n; line.unit = defaultUnit;
    }
  }
  line.bares = [];
}

// ---------------------------------------------------------------- intents

const hasAny = (tokens, set) => tokens.some((t) => set.has(t));

export function detectLang(tokens, text) {
  if (TELUGU.test(text)) return "te";
  return tokens.some((t) => ROMAN_TELUGU_HINTS.has(t)) ? "te" : "en";
}

// ---------------------------------------------------------------- names + payments

const ALL_KNOWN = new Set([...Object.values(S).flatMap((set) => [...set]), ...Object.keys(PAYMENT_WORDS),
  "on", "in", "to", "for", "his", "her", "my", "the", "a", "an", "and", "is", "it", "this", "that", "please",
  "bill", "save", "write", "put", "mida", "meeda", "మీద", "రాయి", "రాయండి", "సేవ్", "చేయి", "చెయ్యి",
  "cheyyi", "rayi", "raayi", "ki", "ku", "కి", "కు", "garu", "గారు", "anna", "అన్న", "amma", "అమ్మ",
  // everyday verbs and question words are never names
  "cheppu", "చెప్పు", "cheppandi", "చెప్పండి", "ivvu", "ఇవ్వు", "ivvandi", "ఇవ్వండి", "aindi", "ayindi", "అయింది", "అయ్యింది",
  "enti", "ఏంటి", "emi", "ఏమి", "edi", "ఏది", "evi", "ఏవి", "unnayi", "ఉన్నాయి", "undi", "ఉంది", "pettu", "పెట్టు", "veyyi",
  "వేయి", "rasko", "రాసుకో", "chudu", "చూడు", "kavali", "కావాలి", "chesadu", "చేశాడు", "naaku", "నాకు", "me", "show", "tell"]);

const isNameWord = (lx) => lx.kind === "WORD" && !ALL_KNOWN.has(lx.raw) && !/^\d/.test(lx.raw) && lx.raw.length > 1;
const titleCase = (w) => { w = w.replace(/['’]s$/, ""); return /[a-z]/.test(w[0]) ? w[0].toUpperCase() + w.slice(1) : w; };

/** A customer's name in the sentence: the word before "peru"/"పేరు", after
 *  "name"/"for", or else the first word that is not a known word. */
export function nameFrom(lexes) {
  const at = lexes.findIndex((l) => S.NAME_WORDS.has(l.raw));
  if (at > 0 && isNameWord(lexes[at - 1])) {
    const words = [lexes[at - 1].raw];
    if (at > 1 && isNameWord(lexes[at - 2])) words.unshift(lexes[at - 2].raw);
    return words.map(titleCase).join(" ");
  }
  const after = lexes.findIndex((l, i) => (l.raw === "name" || l.raw === "for" || l.raw === "on") && isNameWord(lexes[i + 1] || {}));
  if (after >= 0 && isNameWord(lexes[after + 1] || {})) return titleCase(lexes[after + 1].raw);
  const first = lexes.find(isNameWord);
  return first ? titleCase(first.raw) : null;
}

/** "upi 200, migatadi appu" -> payments [{upi, 200}], rest "credit". */
function paymentsFrom(lexes) {
  const payments = [];
  let rest = null;
  const firstMode = lexes.findIndex((l) => l.kind === "WORD" && PAYMENT_WORDS[l.raw]);
  const firstNum = lexes.findIndex((l) => l.kind === "NUM");
  const numberFirst = firstNum >= 0 && firstNum < firstMode; // "50 upi 60 cash" vs "upi 50 cash 60"
  lexes.forEach((lx, i) => {
    const mode = lx.kind === "WORD" ? PAYMENT_WORDS[lx.raw] : null;
    if (!mode) return;
    const next = lexes[i + 1]?.kind === "NUM" ? lexes[i + 1] : (lexes[i + 1]?.kind === "RUPEE" && lexes[i + 2]?.kind === "NUM" ? lexes[i + 2] : null);
    const prev = lexes[i - 1]?.kind === "NUM" ? lexes[i - 1] : (lexes[i - 1]?.kind === "RUPEE" && lexes[i - 2]?.kind === "NUM" ? lexes[i - 2] : null);
    const restNear = [lexes[i - 1], lexes[i - 2]].some((l) => l && S.REST_WORDS.has(l.raw));
    const [first, second] = numberFirst ? [prev, next] : [next, prev];
    const num = restNear ? null : (first && !first.used ? first : (second && !second.used ? second : null));
    if (num) { num.used = true; payments.push({ mode, amount: num.value.toString() }); } else rest = mode;
  });
  return { payments, rest };
}

const command = (intent, extra = {}) => ({
  intent, lines: [], correction: false, addMore: false, payment: null, query: null,
  removed: [], unresolved: [], lang: "en", barePrice: null, barePriceUnit: null,
  payments: [], rest: null, customer: null, amount: null, ...extra,
});

const ARTICLES = new Set(["a", "an", "oka", "okka", "ఒక", "ఒక్క"]);
// "10 each, 1 litre milk": "each" is per one of the line's own unit, it never takes the next quantity
const EACH = new Set(["each", "okkokati", "okkokkati", "ఒక్కొక్కటి", "ఒక్కోటి", "piece"]);
const POINT = new Set(["point", "పాయింట్", "dot"]);
const NEGATION = new Set(["kaadu", "kadu", "కాదు", "no", "not", "wrong", "thappu", "తప్పు", "instead", "actually"]);

/** Speech-to-text slips in numbers, fixed in place. */
function tidyNumbers(lexes) {
  for (let i = lexes.length - 2; i >= 0; i--) {
    const [a, b, c] = [lexes[i], lexes[i + 1], lexes[i + 2]];
    // "ఒక 200 రూపాయల బిల్లు", "a 500 bill": the article is not a 1
    if (a.kind === "NUM" && ARTICLES.has(a.raw) && b.kind === "NUM") { lexes.splice(i, 1); continue; }
    // "30 a kilo": "a" is "per", not a quantity of one
    if (a.kind === "NUM" && !ARTICLES.has(a.raw) && b.kind === "NUM" && ARTICLES.has(b.raw) && c && c.kind === "UNIT") {
      lexes[i + 1] = { kind: "PER", raw: b.raw };
      continue;
    }
    // "one point five" -> 1.5
    if (a.kind === "NUM" && c && c.kind === "NUM" && POINT.has(b.raw) && /^\d$/.test(c.value.toString())) {
      lexes.splice(i, 3, { kind: "NUM", value: a.value.add(c.value.div(F(10))), raw: `${a.raw}.${c.raw}` });
      continue;
    }
    // "kilo 2 40", "rate 2 50": "to" heard as "2" between a unit/rate word and a price
    if (c && (a.kind === "RATE" || a.kind === "UNIT") && b.kind === "NUM" && b.raw === "2" && c.kind === "NUM" && c.value.gte(F(10))) {
      lexes.splice(i + 1, 1);
    }
  }
}

/**
 * "potato 3 kilo kaadu 2 kilo", "tomato 2 kaadu 3": what comes after the "no" replaces
 * the numbers said for the last item before it. True if the sentence is a correction.
 */
function splitCorrection(lexes) {
  const any = lexes.some((l) => S.CORRECTION_WORDS.has(l.raw));
  let at = -1;
  lexes.forEach((l, i) => { if (NEGATION.has(l.raw)) at = i; });
  if (at < 0) return any;
  const after = lexes.slice(at + 1);
  if (after.some((l) => l.kind === "ITEM") || !after.some((l) => l.kind === "NUM")) {
    lexes.splice(at, 1);
    return true;
  }
  let lastItem = -1;
  lexes.slice(0, at).forEach((l, i) => { if (l.kind === "ITEM") lastItem = i; });
  // "no no, 2 kilo": no item before -> the follow-up applies to the line just said
  const keep = lastItem >= 0 ? lexes.slice(0, lastItem + 1) : lexes.slice(0, at).filter((l) => !NEGATION.has(l.raw) && l.kind !== "NUM" && l.kind !== "UNIT");
  lexes.splice(0, lexes.length, ...keep, ...after);
  return true;
}

/** The catalog line used for a bill said as one amount (not a product). */
export const LUMP_ITEM = "goods";

export function parse(text) {
  const tokens = tokenize(text);
  const lang = detectLang(tokens, text);
  if (!tokens.length) return command("unknown", { lang, unresolved: ["I did not hear anything."] });

  const payTok = tokens.find((t) => has(PAYMENT_WORDS, t));
  const payment = payTok ? PAYMENT_WORDS[payTok] : null;
  const lexes = lex(tokens);
  // speech-to-text writes "rate to 50" as "rate 2 50": a lone "2" right after a rate word and
  // before another number is the word "to", not a quantity (else it bills 50 kg at ₹2)
  tidyNumbers(lexes);
  const correction = splitCorrection(lexes);
  const items = lexes.filter((l) => l.kind === "ITEM").map((l) => l.value);
  const numbers = lexes.filter((l) => l.kind === "NUM");
  // a question only reads; it never saves, discounts, removes or prices anything
  const question = hasAny(tokens, S.HOW_MUCH_WORDS) || /\?/.test(text) || tokens.some((t) => ["ela", "elaa", "ఎలా"].includes(t));
  const day = hasAny(tokens, S.YESTERDAY_WORDS) ? "yesterday" : "today";
  const helpish = !numbers.length && !hasAny(tokens, S.PROFIT_WORDS) && (hasAny(tokens, S.HELP_WORDS)
    || (tokens.includes("how") && tokens.some((t) => ["do", "to", "can", "should"].includes(t)) && !tokens.some((t) => ["much", "many"].includes(t)))
    || (tokens.includes("what") && tokens.includes("say")));
  // "how do I add stock?", "appu ela rayali?": open the screen, point at the spot, say the steps
  if (helpish && !(hasAny(tokens, S.HOW_MUCH_WORDS) && !tokens.includes("how") && !tokens.some((t) => ["ela", "elaa", "ఎలా"].includes(t)))) {
    return command("help", { lang, topic: helpTopic(text) });
  }
  if (question && !numbers.length) {
    // "how much cash today", "UPI entha vachindi", "cash entha undali": money in by one mode
    if (payment && payment !== "credit" && !items.length && !hasAny(tokens, S.DUE_WORDS)) {
      return command("query", { lang, query: { kind: "total", day, item: null, mode: payment } });
    }
    if (hasAny(tokens, S.EXPENSE_WORDS) && !items.length) return command("query", { lang, query: { kind: "expenses", day } });
    if (tokens.some((t) => ["customers", "customer", "kastamarlu", "కస్టమర్లు", "కస్టమర్"].includes(t)) && !items.length) {
      return command("query", { lang, query: { kind: "customers", day } });
    }
    // "how much tomato is left", "టమాట ఎంత మిగిలింది"
    if (items.length === 1 && tokens.some((t) => ["left", "migilindi", "మిగిలింది", "milindi", "undi", "ఉంది"].includes(t))) {
      return command("stock", { lang, query: { kind: "item", item: items[0] } });
    }
  }

  // before "cancel": "discount cancel" must not clear the bill
  if (hasAny(tokens, S.UNDO_WORDS) && !items.length && !numbers.length) return command("undo", { lang });
  if (hasAny(tokens, S.DISCOUNT_WORDS) && !items.length) {
    const off = hasAny(tokens, S.REMOVE_WORDS) || hasAny(tokens, S.CANCEL_WORDS) || !numbers.length;
    return command("discount", { lang, discount: off ? null
      : { kind: hasAny(tokens, S.PERCENT_WORDS) ? "percent" : "amount", value: numbers[0].value.toString() } });
  }
  if (hasAny(tokens, S.REMOVE_WORDS) && hasAny(tokens, S.LAST_WORDS) && !items.length) return command("remove_last", { lang });
  if (items.length === 1 && !numbers.length && hasAny(tokens, S.PRICE_ASK_WORDS) && hasAny(tokens, S.HOW_MUCH_WORDS)) {
    return command("price_query", { lang, item: items[0] });
  }

  // a bill already added up, as one amount: "Rajesh took groceries worth 500", "రాజేష్ 500 రూపాయల సరుకులు తీసుకున్నాడు"
  const shopBought = hasAny(tokens, S.SUPPLIER_WORDS) || tokens.some((t) => ["konnanu", "konna", "కొన్నాను", "కొన్నా"].includes(t));
  if (numbers.length === 1 && items.every((k) => k === LUMP_ITEM) && (items.length || hasAny(tokens, S.LUMP_WORDS))
      && !shopBought && !hasAny(tokens, S.EXPENSE_WORDS) && !hasAny(tokens, S.STOCK_WORDS)) {
    return command("lump_sum", { lang, customer: nameFrom(lexes), amount: numbers[0].value.toString(), payment });
  }
  // stock edits: "biyyam stock 20 kilo cheyyi", "biyyam konna dhara 45", "biyyam 10 kilo kante takkuvaithe cheppu"
  if (items.length === 1 && numbers.length === 1) {
    const unitLx = lexes.find((l) => l.kind === "UNIT");
    const edit = { lang, item: items[0], value: numbers[0].value.toString(), unit: unitLx ? unitLx.value : null };
    if (hasAny(tokens, S.COST_WORDS) && (hasAny(tokens, S.RATE_WORDS) || hasAny(tokens, S.STOCK_WORDS) || tokens.includes("cost"))) {
      return command("stock_cost", edit);
    }
    if (hasAny(tokens, S.ALERT_WORDS)) return command("stock_alert", edit);
    if (hasAny(tokens, S.STOCK_WORDS) && !hasAny(tokens, S.PURCHASE_WORDS)) return command("stock_set", edit);
  }
  // old bills: "ninnati bills", "UPI bills chupinchu", "bill 12 chupinchu"
  const billsWord = tokens.some((t) => ["bills", "billulu", "బిల్లులు", "బిల్లుల"].includes(t));
  if (hasAny(tokens, S.BILL_WORDS) && numbers.length === 1 && !items.length && !payment
      && (hasAny(tokens, S.SHOW_WORDS) || hasAny(tokens, S.GO_WORDS) || tokens.includes("number") || tokens.includes("నంబర్"))) {
    return command("open_bill", { lang, id: Number(numbers[0].value.toString()) });
  }
  if (billsWord && !numbers.length && !items.length && !hasAny(tokens, S.HOW_MUCH_WORDS)) {
    const who = nameFrom(lexes);
    if (who) return command("open_customer", { lang, customer: who, fallback: "history" });
    const span = hasAny(tokens, S.YESTERDAY_WORDS) ? "yesterday" : hasAny(tokens, S.WEEK_WORDS) ? "week"
      : hasAny(tokens, S.MONTH_WORDS) ? "month" : hasAny(tokens, S.TODAY_WORDS) ? "today" : "all";
    return command("history", { lang, filter: { period: span, mode: payment || "all" } });
  }

  // a new name for an item: "thakkali ante tomato", "ఉల్లిగడ్డ అంటే ఉల్లిపాయ", "kathal means jackfruit"
  if (hasAny(tokens, S.ANTE_WORDS) && items.length === 1 && !numbers.length) {
    const fresh = lexes.filter((l) => l.kind === "WORD" && !S.ANTE_WORDS.has(l.raw) && !ALL_KNOWN.has(l.raw)).map((l) => l.raw);
    if (fresh.length >= 1 && fresh.length <= 2) return command("add_alias", { lang, item: items[0], name: fresh.join(" ") });
  }

  // "next customer" / "kotha bill": finish this bill (asks how it was paid), start a new one
  if (hasAny(tokens, S.NEXT_WORDS) && !items.length && !numbers.length) return command("next_customer", { lang, payment });
  // "Gautam khata mottham teeseyi", "గౌతమ్ మొత్తం కట్టాడు": the whole balance is paid
  if (!items.length && !numbers.length) {
    const who = nameFrom(lexes);
    const clearing = (hasAny(tokens, S.REMOVE_WORDS) || hasAny(tokens, S.SETTLE_WORDS))
      && (hasAny(tokens, S.NAME_WORDS) || hasAny(tokens, S.DUE_WORDS) || payment === "credit");
    const paidAll = hasAny(tokens, S.PAID_WORDS) && hasAny(tokens, S.SETTLE_WORDS);
    if (who && (clearing || paidAll)) {
      return command("settle", { lang, customer: who, payment: payment && payment !== "credit" ? payment : "cash" });
    }
    // "mottham teeseyi" with no name: clear the bill
    if (!who && hasAny(tokens, S.REMOVE_WORDS) && hasAny(tokens, S.SETTLE_WORDS)) return command("cancel", { lang });
  }

  if (hasAny(tokens, S.CANCEL_WORDS) && !items.length) return command("cancel", { lang });

  const asks = hasAny(tokens, S.SALES_WORDS) || (hasAny(tokens, S.SHOW_WORDS) && hasAny(tokens, S.BILL_WORDS));

  // stock questions: "stock viluva entha", "emi aipotunnayi", "emi konali", "tomato inka enni rojulu", "stock chupinchu"
  if (!numbers.length && !(hasAny(tokens, S.PURCHASE_WORDS) && items.length)) {
    const stockish = hasAny(tokens, S.STOCK_WORDS);
    if (hasAny(tokens, S.RUNNING_OUT_WORDS)) return command("stock", { lang, query: { kind: "running_out" } });
    if (hasAny(tokens, S.REORDER_WORDS)) return command("stock", { lang, query: { kind: "reorder" } });
    if (hasAny(tokens, S.DEAD_WORDS) && !items.length) return command("stock", { lang, query: { kind: "dead" } });
    if (stockish && hasAny(tokens, S.VALUE_WORDS)) return command("stock", { lang, query: { kind: "value" } });
    if (items.length === 1 && hasAny(tokens, S.DAYS_WORDS)) return command("stock", { lang, query: { kind: "days_left", item: items[0] } });
    if (stockish && items.length === 1) return command("stock", { lang, query: { kind: "item", item: items[0] } });
    if (stockish) return command("stock", { lang, query: { kind: "page" } });
    // moving around: "reports chupinchu", "sarukulu page", "settings open"
    const go = hasAny(tokens, S.GO_WORDS) || hasAny(tokens, S.SHOW_WORDS);
    if ((go || hasAny(tokens, S.WEEK_WORDS) || hasAny(tokens, S.MONTH_WORDS)) && hasAny(tokens, S.REPORT_WORDS)) {
      const span = hasAny(tokens, S.MONTH_WORDS) ? "month" : hasAny(tokens, S.WEEK_WORDS) ? "week" : "today";
      return command("navigate", { lang, page: "book", period: span });
    }
    if (go && hasAny(tokens, S.ITEMS_PAGE_WORDS)) return command("navigate", { lang, page: "prices" });
    if (go && hasAny(tokens, S.SETTINGS_WORDS)) return command("navigate", { lang, page: "settings" });
    if (go && hasAny(tokens, S.DUE_WORDS)) return command("navigate", { lang, page: "khata" });
  }

  // a customer's account: "Ramesh khata chupinchu", "రమేష్ బిల్లులు చూపించు" (before "save on a name")
  if (hasAny(tokens, S.SHOW_WORDS) && !numbers.length && !items.length) {
    const who = nameFrom(lexes);
    if (who) return command("open_customer", { lang, customer: who });
  }

  // analysis: "ee varam labham entha", "ekkuva ammudupoyindi edi", "biyyam stock entha"
  const period = hasAny(tokens, S.MONTH_WORDS) ? "month" : hasAny(tokens, S.WEEK_WORDS) ? "week"
    : hasAny(tokens, S.YESTERDAY_WORDS) ? "yesterday" : "today";
  if (!numbers.length && !(hasAny(tokens, S.PURCHASE_WORDS) && items.length)) {
    // "labham ela vachindi", "nashtam enduku", "explain profit": the reasons, not just the number
    if (hasAny(tokens, S.LOSS_WORDS) || (hasAny(tokens, S.PROFIT_WORDS) && hasAny(tokens, S.EXPLAIN_WORDS))) {
      return command("analysis", { lang, query: { kind: "explain", period } });
    }
    if (hasAny(tokens, S.PROFIT_WORDS)) return command("analysis", { lang, query: { kind: "profit", period } });
    if (hasAny(tokens, S.STOCK_WORDS)) return command("stock", { lang, query: { kind: items[0] ? "item" : "page", item: items[0] || null } });
    if (hasAny(tokens, S.TOP_WORDS) && !items.length) return command("analysis", { lang, query: { kind: "top", period } });
    if (asks && (period === "week" || period === "month")) return command("analysis", { lang, query: { kind: "sales", period } });
  }

  // goods coming in: "50 kilo biyyam vachindi, kilo 45, Ravi nunchi, appu"
  if (hasAny(tokens, S.PURCHASE_WORDS) && items.length && numbers.length) {
    const lines = group(atomsFrom(lexes));
    lines.forEach(resolveBares);
    const at = lexes.findIndex((l) => S.SUPPLIER_WORDS.has(l.raw));
    const supplier = at > 0 && isNameWord(lexes[at - 1]) ? titleCase(lexes[at - 1].raw) : null;
    return command("purchase", { lang, lines: lines.filter((l) => l.item), supplier, credit: payment === "credit",
      payment: payment && payment !== "credit" ? payment : "cash" });
  }

  // money going out: "current bill 500 kattanu", "అద్దె 2000 ఖర్చు", "Ravi ki 1000 ichanu"
  if (hasAny(tokens, S.EXPENSE_WORDS) && numbers.length === 1 && !lexes.some((l) => l.kind === "UNIT")
      && (!items.length || !hasAny(tokens, S.PURCHASE_WORDS))) {
    const words = lexes.filter((l) => (l.kind === "WORD" || l.kind === "ITEM") && !S.EXPENSE_WORDS.has(l.raw) && !has(PAYMENT_WORDS, l.raw)
      && !S.FILLER_WORDS.has(l.raw) && !["ki", "ku", "కి", "కు"].includes(l.raw)).map((l) => l.raw);
    return command("expense", { lang, amount: numbers[0].value.toString(), note: words.join(" "),
      payment: payment === "upi" ? "upi" : "cash" });
  }
  if (asks && !numbers.length) {
    const day = hasAny(tokens, S.YESTERDAY_WORDS) ? "yesterday" : "today";
    if (hasAny(tokens, S.SHOW_WORDS) && hasAny(tokens, S.BILL_WORDS)) {
      return command("query", { lang, query: { kind: "bills", day, item: null } });
    }
    if (items.length) return command("query", { lang, query: { kind: "item", day, item: items[0] } });
    return command("query", { lang, query: { kind: "total", day, item: null } });
  }

  // money a customer brings back: "Ramesh 100 kattadu" / "రమేష్ 200 ఇచ్చాడు"
  if (hasAny(tokens, S.PAID_WORDS) && numbers.length === 1 && !items.length) {
    return command("customer_payment", { lang, customer: nameFrom(lexes), amount: numbers[0].value.toString(),
      payment: payment && payment !== "credit" ? payment : "cash" });
  }
  // who owes what: "Ramesh baaki entha", "అప్పులు ఎవరికి", "dues"
  if (!items.length && !numbers.length && (hasAny(tokens, S.DUE_WORDS)
      || (payment === "credit" && hasAny(tokens, S.HOW_MUCH_WORDS)))) {
    return command("query", { lang, query: { kind: "due", customer: nameFrom(lexes) } });
  }

  // "today's total", "ninna total": the day's sales, not the open bill
  if (!items.length && !numbers.length && hasAny(tokens, S.TOTAL_WORDS) && (hasAny(tokens, S.TODAY_WORDS) || hasAny(tokens, S.YESTERDAY_WORDS))) {
    return command("query", { lang, query: { kind: "total", day, item: null } });
  }
  // "total entha?" / "bill malli cheppu": read the open bill back
  if (!items.length && !numbers.length && !payment && (
    (hasAny(tokens, S.HOW_MUCH_WORDS) && (hasAny(tokens, S.TOTAL_WORDS) || hasAny(tokens, S.BILL_WORDS)))
    || hasAny(tokens, S.REPEAT_WORDS))) {
    const who = nameFrom(lexes); // "Gautam enni bills": that customer's bills, not the open bill
    if (who) return command("open_customer", { lang, customer: who, fallback: "read_bill" });
    if (hasAny(tokens, S.TODAY_WORDS) || hasAny(tokens, S.YESTERDAY_WORDS)) { // "today's total": sales
      const day = hasAny(tokens, S.YESTERDAY_WORDS) ? "yesterday" : "today";
      return command("query", { lang, query: { kind: "total", day, item: null } });
    }
    return command("read_bill", { lang });
  }

  if (hasAny(tokens, S.REMOVE_WORDS) && items.length && !numbers.length) {
    // "tomato vaddu, onion matrame": tomato goes, onion stays (Telugu puts the verb after)
    const at = lexes.findIndex((l) => S.REMOVE_WORDS.has(l.raw));
    const before = lexes.slice(0, at).filter((l) => l.kind === "ITEM").map((l) => l.value);
    const after = lexes.slice(at + 1).filter((l) => l.kind === "ITEM").map((l) => l.value);
    return command("remove", { lang, removed: before.length ? before : after });
  }
  if ((hasAny(tokens, S.CONFIRM_WORDS) || hasAny(tokens, S.NAME_WORDS) || (payment && !items.length)) && !items.length && !question) {
    const { payments, rest } = paymentsFrom(lexes);
    const named = hasAny(tokens, S.NAME_WORDS) || lexes.some((l, i) => (l.raw === "for" || l.raw === "on") && isNameWord(lexes[i + 1] || {}))
      || rest === "credit" || payments.some((p) => p.mode === "credit") || (payment === "credit" && !payments.length);
    // "Rajesh 500 credit" with no bill open: a lump sum on Rajesh (the assistant decides, it knows the bill)
    const lump = numbers.length === 1 ? { customer: nameFrom(lexes), amount: numbers[0].value.toString() } : null;
    return command("confirm", { lang, payment, payments, rest, customer: named ? nameFrom(lexes) : null, lump });
  }

  const lines = group(atomsFrom(lexes));
  lines.forEach(resolveBares);
  const addMore = hasAny(tokens, S.ADD_MORE_WORDS);
  const reduce = hasAny(tokens, S.REDUCE_WORDS);
  if (hasAny(tokens, S.ONE_MORE_WORDS)) { // "ఇంకో కిలో టమాట": the 1 is inside "ఇంకో"
    for (const ln of lines) {
      if (ln.item && ln.qty === null && ln.price === null) { ln.qty = F(1); ln.unit = ln.unit || ITEMS_BY_KEY[ln.item].defaultUnit; }
    }
  }
  const itemLines = lines.filter((l) => l.item);
  const loose = lines.filter((l) => !l.item);
  const unresolved = loose
    .filter((l) => l.qty !== null || l.price !== null)
    .map(() => "I heard a quantity or price but not which vegetable.");

  // how a lone amount was said: "tomato rate 50" (a price) vs "tomato 100 rupees ki" (that much worth)
  const said = { rateWord: hasAny(tokens, S.RATE_WORDS), rupeeWord: lexes.some((l) => l.kind === "RUPEE"),
    worthWord: tokens.some((t) => ["ki", "ku", "కి", "కు", "worth", "ivvu", "ఇవ్వు", "ivvandi"].includes(t)) };
  if (itemLines.length) {
    const intent = itemLines.some((l) => l.qty !== null) ? "order" : "price_only";
    return command(intent, { lines: itemLines, correction, addMore, reduce, payment, lang, unresolved, ...said });
  }
  // no item named: it is about the line just said ("kaadu 2 kilo", "inka ara kilo", "ara kilo taggincu")
  const oneMore = hasAny(tokens, S.ONE_MORE_WORDS);
  const unknownWord = lexes.some(isNameWord); // maybe a product nobody listed yet: not a follow-up
  if (!unknownWord && loose.length === 1 && (loose[0].qty !== null || (loose[0].price !== null && (correction || said.rateWord)))) {
    return command("followup", { lang, line: loose[0], correction, addMore: addMore || oneMore, reduce, ...said });
  }
  if (!loose.length && oneMore && !numbers.length) {
    const unitLx = lexes.find((l) => l.kind === "UNIT");
    return command("followup", { lang, line: { ...newLine(), qty: F(1), unit: unitLx ? unitLx.value : null }, addMore: true, correction: false, reduce: false });
  }
  if (loose.length === 1 && loose[0].price !== null && loose[0].qty === null) {
    return command("price_only", { lang, barePrice: loose[0].price, barePriceUnit: loose[0].priceUnit });
  }
  return command("unknown", {
    lang,
    unresolved: unresolved.length ? unresolved : ["Sorry, I could not understand that. Try: 'tomato 2 kilo, kilo 40'."],
  });
}

// ---------------------------------------------------------------- vendor's vegetables

const COMMAND_SETS = ["REMOVE_WORDS", "CANCEL_WORDS", "CONFIRM_WORDS", "SALES_WORDS", "SHOW_WORDS",
  "BILL_WORDS", "CORRECTION_WORDS", "ADD_MORE_WORDS", "YESTERDAY_WORDS", "TODAY_WORDS",
  "PER_WORDS", "RATE_WORDS", "TOTAL_WORDS", "FILLER_WORDS"];

/** Why a name cannot be a vegetable name ("" if it can). Every word is checked:
 *  "kilo" or "rendu" as a vegetable would break quantities. */
export function nameProblem(name, ownKey = null) {
  const t = normalise(String(name || ""));
  if (!t) return "empty";
  if (/\d/.test(t)) return "number";
  for (const w of t.split(" ")) {
    if (known(w) && !has(ITEM_ALIASES, w)) return "word";
    if (has(PAYMENT_WORDS, w) || COMMAND_SETS.some((s) => S[s]?.has(w))) return "word";
  }
  if (COMMAND_SETS.some((s) => S[s]?.has(t))) return "word";
  const owner = ITEM_ALIASES[t];
  if (owner && owner !== ownKey) return `taken:${owner}`;
  return "";
}

/**
 * The vendor's vegetables. Each entry is either a new vegetable
 *   {key, telugu, english, defaultUnit, aliases, custom: true}
 * or extra names for a built-in one: {key: "tomato", aliases: ["thakkali"]}.
 */
export function setCustomItems(list = []) {
  ITEMS.length = 0;
  for (const k of Object.keys(ITEMS_BY_KEY)) delete ITEMS_BY_KEY[k];
  for (const base of V.items) {
    const item = { ...base, aliases: [...base.aliases] };
    ITEMS.push(item); ITEMS_BY_KEY[item.key] = item;
  }
  for (const c of list) {
    if (!c || !c.key) continue;
    const names = (c.aliases || []).map(String).filter(Boolean);
    if (ITEMS_BY_KEY[c.key] && !c.custom) {
      ITEMS_BY_KEY[c.key].aliases.push(...names);
      ITEMS_BY_KEY[c.key].extra = names;
      continue;
    }
    if (!c.custom || ITEMS_BY_KEY[c.key]) continue;
    const item = {
      key: c.key, telugu: c.telugu || c.english, english: c.english || c.telugu,
      defaultUnit: Object.values(Unit).includes(c.defaultUnit) ? c.defaultUnit : Unit.KG,
      aliases: [c.telugu, c.english, ...names].filter(Boolean), custom: true, extra: names,
    };
    ITEMS.push(item); ITEMS_BY_KEY[item.key] = item;
  }
  rebuildAliases();
}

rebuildAliases();

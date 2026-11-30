// Names in two scripts. A customer said in Telugu ("సృజన") is stored as said;
// in English the app shows it in English letters ("Srujana"). Readable, not
// scholarly: long vowels are written single, as Indian names usually are.

const CONS = { "క": "k", "ఖ": "kh", "గ": "g", "ఘ": "gh", "ఙ": "ng", "చ": "ch", "ఛ": "chh", "జ": "j", "ఝ": "jh", "ఞ": "ny",
  "ట": "t", "ఠ": "th", "డ": "d", "ఢ": "dh", "ణ": "n", "త": "t", "థ": "th", "ద": "d", "ధ": "dh", "న": "n", "ప": "p",
  "ఫ": "ph", "బ": "b", "భ": "bh", "మ": "m", "య": "y", "ర": "r", "ఱ": "r", "ల": "l", "ళ": "l", "వ": "v", "శ": "sh",
  "ష": "sh", "స": "s", "హ": "h" };
const VOWEL = { "అ": "a", "ఆ": "a", "ఇ": "i", "ఈ": "i", "ఉ": "u", "ఊ": "u", "ఋ": "ru", "ఎ": "e", "ఏ": "e", "ఐ": "ai",
  "ఒ": "o", "ఓ": "o", "ఔ": "au" };
const SIGN = { "ా": "a", "ి": "i", "ీ": "i", "ు": "u", "ూ": "u", "ృ": "ru", "ె": "e", "ే": "e", "ై": "ai", "ొ": "o",
  "ో": "o", "ౌ": "au" };
const TELUGU = /[ఀ-౿]/;

/** "సృజన" -> "Srujana", "లక్ష్మి" -> "Lakshmi", "వెంకట్" -> "Venkat". Other text is returned as it is. */
export function teToLatin(text) {
  const s = String(text || "").normalize("NFC");
  if (!TELUGU.test(s)) return s;
  const chars = [...s];
  let out = "";
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i], next = chars[i + 1];
    if (CONS[c]) {
      out += CONS[c];
      if (next === "్") { i += 1; continue; } // virama: no vowel
      if (SIGN[next]) { out += SIGN[next]; i += 1; continue; }
      out += "a";
    } else if (VOWEL[c]) {
      out += VOWEL[c];
    } else if (c === "ం") {
      out += /^[కగచజటడతదన]/.test(next || "") ? "n" : "m";
    } else if (c === "ః") {
      out += "h";
    } else if (!SIGN[c] && c !== "్") {
      out += c;
    }
  }
  return out.replace(/(^|[\s.-])([a-z])/g, (_, b, l) => b + l.toUpperCase());
}

/** The name to show: English letters in English, as stored otherwise. */
export const displayName = (name, lang) => (lang === "en" ? teToLatin(name) : String(name || ""));

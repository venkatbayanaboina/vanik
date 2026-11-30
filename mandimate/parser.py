"""Rule-based understanding of vendor speech (Telugu, English, code-mixed).

transcript -> tokens -> lexemes (NUM, UNIT, ITEM, RUPEE, ...) -> atoms
(QTY, PRICE, BARE number, ITEM) -> grouped order lines + an intent.

It is deterministic: the same words always give the same bill, which is what
makes the 100% calculation target testable. The optional LLM extractor
(mandimate/llm.py) produces the same `Command` for phrasing these rules miss.
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass, field
from decimal import Decimal

from mandimate import vocab
from mandimate.billing import Unit

# ---------------------------------------------------------------- data shapes


@dataclass
class ParsedLine:
    item: str | None = None
    qty: Decimal | None = None
    unit: Unit | None = None
    price: Decimal | None = None
    price_unit: Unit | None = None  # what the price is quoted per
    price_per_qty: Decimal = Decimal("1")
    price_is_total: bool = False
    bares: list[Decimal] = field(default_factory=list)

    @property
    def has_price(self) -> bool:
        return self.price is not None


@dataclass
class Query:
    kind: str  # total | item | bills
    day: str  # today | yesterday
    item: str | None = None


@dataclass
class Command:
    intent: str  # order | remove | confirm | cancel | query | read_bill | price_only | unknown
    lines: list[ParsedLine] = field(default_factory=list)
    correction: bool = False
    add_more: bool = False
    reduce: bool = False  # "tomato 1 kilo less": take away from the line on the bill
    payment: str | None = None
    query: Query | None = None
    removed: list[str] = field(default_factory=list)
    unresolved: list[str] = field(default_factory=list)  # human-readable problems
    lang: str = "en"  # te when Telugu words were used
    bare_price: Decimal | None = None  # "40" / "kilo 40" answering "what rate?"
    bare_price_unit: Unit | None = None


# ---------------------------------------------------------------- tokenising

_ITEM_ALIASES: dict[str, str] = {}
for _item in vocab.ITEMS:
    # the names shown on screen are always understood too, whatever the alias list says
    _shown = (_item.english, _item.english.replace("'", ""), _item.telugu)
    for _alias in _item.aliases + vocab.STT_ITEM_ALIASES.get(_item.key, ()) + _shown:
        _ITEM_ALIASES[_alias.lower()] = _item.key

_PHRASES: set[str] = {a for a in _ITEM_ALIASES if " " in a} | {
    w
    for s in (vocab.FILLER_WORDS, vocab.TODAY_WORDS, vocab.REMOVE_WORDS, vocab.CANCEL_WORDS)
    for w in s
    if " " in w
}
_MAX_NGRAM = max(len(p.split()) for p in _PHRASES)

_TELUGU = re.compile(r"[ఀ-౿]")
_ROMAN_TELUGU_HINTS = (
    set(vocab.UNITS_WORDS)
    | set(vocab.TENS_WORDS)
    | set(vocab.TEENS_WORDS)
    | set(vocab.NNARA_FORMS)
    | {
        "ara",
        "pavu",
        "mukkal",
        "kilolu",
        "rupayalu",
        "cheyyi",
        "teeseyi",
        "vaddu",
        "ivala",
        "ninna",
        "ammanu",
        "entha",
        "dhara",
        "kattalu",
        "katta",
        "inka",
        "sari",
        "ayyindi",
        "chupinchu",
        "nagadu",
        "appu",
        "baaki",
    }
) - {
    "a",
    "an",
    "one",
    "two",
    "three",
    "four",
    "five",
    "six",
    "seven",
    "eight",
    "nine",
    "zero",
    "ten",
    "eleven",
    "twelve",
    "thirteen",
    "fourteen",
    "fifteen",
    "sixteen",
    "seventeen",
    "eighteen",
    "nineteen",
    "twenty",
    "thirty",
    "forty",
    "fifty",
    "sixty",
    "seventy",
    "eighty",
    "ninety",
}

_ROMAN_SUFFIXES = ("laki", "laku", "loki", "lu", "ki", "ku", "ni", "nu", "lo")
_TELUGU_SUFFIXES = ("లకి", "లకు", "లో", "లు", "కి", "కు", "ని", "ను")
_PER_SUFFIXES = {"ki", "ku", "laki", "laku", "కి", "కు", "లకి", "లకు"}

_FRACTIONS = {"½": " 0.5 ", "¼": " 0.25 ", "¾": " 0.75 "}


def _known(token: str) -> bool:
    return (
        token in _ITEM_ALIASES
        or token in vocab.UNIT_WORDS
        or token in vocab.UNITS_WORDS
        or token in vocab.TEENS_WORDS
        or token in vocab.TENS_WORDS
        or token in vocab.HUNDRED_WORDS
        or token in vocab.NNARA_FORMS
        or token in vocab.RUPEE_WORDS
        or token in vocab.HALF_WORDS
        or token in vocab.QUARTER_WORDS
        or token in vocab.THREE_QUARTER_WORDS
    )


def normalise(text: str) -> str:
    text = unicodedata.normalize("NFC", text).lower()
    text = text.replace("‌", "").replace("‍", "")  # ZWNJ/ZWJ from Telugu IMEs
    # Telugu digits (౦-౯) as some speech engines write them -> ASCII
    text = re.sub("[\u0c66-\u0c6f]", lambda m: str(ord(m[0]) - 0x0C66), text)
    for frac, repl in _FRACTIONS.items():
        # "1½" -> "1 0.5" is joined back by the number parser ("N and a half")
        text = text.replace(frac, repl)
    # mixed fractions and simple fractions: "1 1/2" -> "1.5", "1/2" -> "0.5"
    text = re.sub(
        r"\b(\d+)\s+(\d+)\s*/\s*(\d+)\b",
        lambda m: str(Decimal(m[1]) + Decimal(m[2]) / Decimal(m[3])),
        text,
    )
    text = re.sub(r"\b(\d+)\s*/\s*(\d+)\b", lambda m: str(Decimal(m[1]) / Decimal(m[2])), text)
    text = text.replace("₹", " ₹ ").replace("@", " @ ")
    text = re.sub(r"(\d),(\d{3})", r"\1\2", text)  # 1,000
    # "2kg", "40rs", "1.5kilo", "500g" -> split number and word
    text = re.sub(r"(\d)([^\d\s.,/])", r"\1 \2", text)
    text = re.sub(r"([^\d\s.,/₹])(\d)", r"\1 \2", text)
    text = re.sub(r"\s*/\s*", " per ", text)  # "₹40/kg" (fractions already converted)
    text = re.sub(r"(?<!\d)[.,;:!?|]|[.,;:!?](?!\d)", " ", text)
    text = text.replace("-", " ")
    return re.sub(r"\s+", " ", text).strip()


def tokenize(text: str) -> list[str]:
    raw = normalise(text).split()
    out: list[str] = []
    i = 0
    while i < len(raw):
        for n in range(min(_MAX_NGRAM, len(raw) - i), 1, -1):
            phrase = " ".join(raw[i : i + n])
            if phrase in _PHRASES:
                out.append(phrase)
                i += n
                break
        else:
            out.extend(_split_suffix(raw[i]))
            i += 1
    return out


def _split_suffix(token: str) -> list[str]:
    """'kiloki' -> ['kilo', 'ki']; 'టమాటాలు' -> ['టమాటా']; unknown words unchanged."""
    if _known(token) or not token:
        return [token]
    suffixes = _TELUGU_SUFFIXES if _TELUGU.search(token) else _ROMAN_SUFFIXES
    for suffix in suffixes:
        if token.endswith(suffix) and len(token) > len(suffix) + 1:
            base = token[: -len(suffix)]
            if _known(base):
                return [base, "ki"] if suffix in _PER_SUFFIXES else [base]
    return [token]


# ---------------------------------------------------------------- numbers


def _small_number(tokens: list[str], i: int) -> tuple[int | None, int]:
    """Whole numbers spoken as words: 'thirty five', 'iravai aidu', 'rendu vandala yabhai',
    'two fifty' (= 250). Returns (value, next index)."""
    value = 0
    j = i
    seen = False
    t = tokens[j] if j < len(tokens) else ""
    # leading units digit, possibly a hundreds multiplier
    if t in vocab.UNITS_WORDS and t not in {"a", "an"}:
        unit = vocab.UNITS_WORDS[t]
        nxt = tokens[j + 1] if j + 1 < len(tokens) else ""
        if nxt in vocab.HUNDRED_WORDS:
            value, j, seen = unit * 100, j + 2, True
        elif nxt in vocab.TENS_WORDS and t.isascii() and t in _ENGLISH_UNITS:
            # Indian English "two fifty" = 250
            value, j, seen = unit * 100 + vocab.TENS_WORDS[nxt], j + 2, True
            if j < len(tokens) and tokens[j] in _ENGLISH_UNITS:
                value += vocab.UNITS_WORDS[tokens[j]]
                j += 1
            return value, j
        else:
            return unit, j + 1
    elif t in {"a", "an"} and j + 1 < len(tokens) and tokens[j + 1] in vocab.HUNDRED_WORDS:
        value, j, seen = 100, j + 2, True
    elif t in vocab.HUNDRED_WORDS:
        value, j, seen = 100, j + 1, True
    if j < len(tokens) and tokens[j] == "and" and seen:
        j += 1
    if j < len(tokens) and tokens[j] in vocab.TEENS_WORDS:
        return value + vocab.TEENS_WORDS[tokens[j]], j + 1
    if j < len(tokens) and tokens[j] in vocab.TENS_WORDS:
        value += vocab.TENS_WORDS[tokens[j]]
        j += 1
        seen = True
        if (
            j < len(tokens)
            and tokens[j] in vocab.UNITS_WORDS
            and tokens[j] not in {"a", "an", "oka", "okka"}
            and vocab.UNITS_WORDS[tokens[j]] > 0
        ):
            value += vocab.UNITS_WORDS[tokens[j]]
            j += 1
    if not seen:
        if j < len(tokens) and tokens[j] in vocab.TENS_WORDS:
            return vocab.TENS_WORDS[tokens[j]], j + 1
        return None, i
    return value, j


_ENGLISH_UNITS = {"one", "two", "three", "four", "five", "six", "seven", "eight", "nine"}
_DIGITS = re.compile(r"^\d+(\.\d+)?$")


def parse_number(tokens: list[str], i: int) -> tuple[Decimal | None, int]:
    """Number at tokens[i], with fractions: '1.5', 'one and a half', 'okatinnara',
    'ara', 'pavu', 'mukkal', 'rendu pavu takkuva' (2 - 1/4). (value, next index)."""
    t = tokens[i]
    if t in vocab.NNARA_FORMS:
        return vocab.NNARA_FORMS[t], i + 1
    if t in vocab.HALF_WORDS:
        j = i + 1
        if j < len(tokens) and tokens[j] in {"a", "an"}:
            j += 1  # "half a kilo"
        return Decimal("0.5"), j
    if t in vocab.QUARTER_WORDS:
        j = i + 1
        if j < len(tokens) and tokens[j] in {"a", "an", "of"}:
            j += 1  # "quarter of a kilo"
            if j < len(tokens) and tokens[j] in {"a", "an"}:
                j += 1
        return Decimal("0.25"), j
    if t in vocab.THREE_QUARTER_WORDS:
        return Decimal("0.75"), i + 1
    if t == "three" and i + 1 < len(tokens) and tokens[i + 1] in {"quarter", "quarters"}:
        return Decimal("0.75"), i + 2

    whole: Decimal | None
    if _DIGITS.match(t):
        whole, j = Decimal(t), i + 1
    elif t in {"a", "an"}:
        nxt = tokens[i + 1] if i + 1 < len(tokens) else ""
        if nxt in vocab.UNIT_WORDS or nxt in vocab.HUNDRED_WORDS:
            if nxt in vocab.HUNDRED_WORDS:
                value, j = _small_number(tokens, i)
                return (Decimal(value) if value is not None else None), j
            return Decimal("1"), i + 1
        if nxt in vocab.HALF_WORDS:  # "a half kilo"
            return Decimal("0.5"), i + 2
        return None, i
    else:
        value, j = _small_number(tokens, i)
        if value is None:
            return None, i
        whole = Decimal(value)

    # fractional tail: "and a half", "ara", "nnara", "and a quarter", "pavu takkuva"
    k = j
    if k < len(tokens) and tokens[k] == "and":
        k += 1
    if k < len(tokens) and tokens[k] in {"a", "an"}:
        k += 1
    if k < len(tokens):
        tail = tokens[k]
        if tail in {"nnara", "nara", "న్నర"} or (tail in vocab.HALF_WORDS and k > j):
            return whole + Decimal("0.5"), k + 1
        if tail in vocab.HALF_WORDS and _DIGITS.match(t) is None:
            # "rendu ara kilo" = 2.5 kg (digit + 'ara' is too ambiguous)
            return whole + Decimal("0.5"), k + 1
        if tail in vocab.QUARTER_WORDS:
            if k + 1 < len(tokens) and tokens[k + 1] in {"takkuva", "తక్కువ", "less"}:
                return whole - Decimal("0.25"), k + 2
            if k > j or _DIGITS.match(t) is None:
                return whole + Decimal("0.25"), k + 1
        if t != "0" and _DIGITS.match(tail) and tail in {"0.5", "0.25", "0.75"} and k == j:
            return whole + Decimal(tail), k + 1  # "1½" normalised to "1 0.5"
    return whole, j


# ---------------------------------------------------------------- lexemes

NUM, UNIT, ITEM, RUPEE, PER, RATE, TOTAL, WORD = (
    "NUM",
    "UNIT",
    "ITEM",
    "RUPEE",
    "PER",
    "RATE",
    "TOTAL",
    "WORD",
)


@dataclass
class Lex:
    kind: str
    value: object = None
    raw: str = ""


def lex(tokens: list[str]) -> list[Lex]:
    out: list[Lex] = []
    i = 0
    while i < len(tokens):
        t = tokens[i]
        value, j = parse_number(tokens, i)
        if value is not None and j > i:
            out.append(Lex(NUM, value, " ".join(tokens[i:j])))
            i = j
            continue
        if t in _ITEM_ALIASES:
            out.append(Lex(ITEM, _ITEM_ALIASES[t], t))
        elif t in vocab.UNIT_WORDS:
            out.append(Lex(UNIT, vocab.UNIT_WORDS[t], t))
        elif t in vocab.RUPEE_WORDS:
            out.append(Lex(RUPEE, None, t))
        elif t in vocab.PER_WORDS and t != "oka":
            out.append(Lex(PER, None, t))
        elif t in vocab.RATE_WORDS:
            out.append(Lex(RATE, None, t))
        elif t in vocab.TOTAL_WORDS:
            out.append(Lex(TOTAL, None, t))
        else:
            out.append(Lex(WORD, None, t))
        i += 1
    return out


# ---------------------------------------------------------------- atoms


@dataclass
class Atom:
    kind: str  # QTY | PRICE | BARE | ITEM
    value: Decimal | str | None = None
    unit: Unit | None = None
    per_qty: Decimal = Decimal("1")
    total: bool = False


def _at(lexes: list[Lex], i: int, kind: str) -> bool:
    return i < len(lexes) and lexes[i].kind == kind


def atoms_from(lexes: list[Lex]) -> list[Atom]:
    out: list[Atom] = []
    i = 0
    while i < len(lexes):
        lx = lexes[i]
        if lx.kind == ITEM:
            out.append(Atom("ITEM", lx.value))
            i += 1
        elif lx.kind == NUM:
            n = lx.value
            assert isinstance(n, Decimal)
            if _at(lexes, i + 1, UNIT):  # 2 kg
                unit = lexes[i + 1].value
                assert isinstance(unit, Unit)
                i += 2
                # "1 kg 200 gram" = 1.2 kg: a weight followed straight away by more grams
                if (
                    unit is Unit.KG
                    and _at(lexes, i, NUM)
                    and _at(lexes, i + 1, UNIT)
                    and lexes[i + 1].value is Unit.G
                ):
                    grams = lexes[i].value
                    assert isinstance(grams, Decimal)
                    n, i = n + grams / 1000, i + 2
                out.append(Atom("QTY", n, unit))
            elif _at(lexes, i + 1, RUPEE):  # 40 rupees [per kilo]
                price, i = _price_tail(n, lexes, i + 2)
                out.append(price)
            elif _at(lexes, i + 1, PER) and (_at(lexes, i + 2, UNIT) or _at(lexes, i + 2, NUM)):
                price, i = _price_tail(n, lexes, i + 1)  # 40 per kilo
                out.append(price)
            elif _at(lexes, i + 1, TOTAL):
                out.append(Atom("PRICE", n, total=True))
                i += 2
            else:
                out.append(Atom("BARE", n))
                i += 1
        elif lx.kind in (RUPEE, RATE) and _at(lexes, i + 1, NUM):  # ₹40, rate 40, at 40
            price, i = _price_tail(lexes[i + 1].value, lexes, i + 2)  # type: ignore[arg-type]
            out.append(price)
        elif lx.kind == RATE and _at(lexes, i + 1, UNIT) and _at(lexes, i + 2, NUM):
            # "rate kilo 40"
            out.append(Atom("PRICE", lexes[i + 2].value, lexes[i + 1].value))  # type: ignore[arg-type]
            i += 3
            if _at(lexes, i, RUPEE):
                i += 1
        elif lx.kind == TOTAL and _at(lexes, i + 1, NUM):
            out.append(Atom("PRICE", lexes[i + 1].value, total=True))  # type: ignore[arg-type]
            i += 2
            if _at(lexes, i, RUPEE):
                i += 1
        elif lx.kind == PER and _at(lexes, i + 1, UNIT) and _at(lexes, i + 2, NUM):
            # "per kilo 40"
            out.append(Atom("PRICE", lexes[i + 2].value, lexes[i + 1].value))  # type: ignore[arg-type]
            i += 3
            if _at(lexes, i, RUPEE):
                i += 1
        elif lx.kind == UNIT and (
            _at(lexes, i + 1, NUM) or (_at(lexes, i + 1, PER) and _at(lexes, i + 2, NUM))
        ):
            # "kilo 40", "kilo ki 40", "kiloki 40" — a rate quoted per unit
            k = i + 2 if _at(lexes, i + 1, PER) else i + 1
            n = lexes[k].value
            # but "kilo 2 kilo..." would be odd; a number followed by a unit is a quantity
            if _at(lexes, k + 1, UNIT):
                i += 1
                continue
            out.append(Atom("PRICE", n, lx.value))  # type: ignore[arg-type]
            i = k + 1
            if _at(lexes, i, RUPEE):
                i += 1
        else:
            i += 1
    return out


def _price_tail(amount: Decimal, lexes: list[Lex], i: int) -> tuple[Atom, int]:
    """After '40 rupees' / 'rate 40': optional 'per [N] kilo', 'kilo ki', 'a kilo'."""
    atom = Atom("PRICE", amount)
    if _at(lexes, i, RUPEE):
        i += 1
    if _at(lexes, i, TOTAL):  # "80 rupees total": the price of the whole quantity
        atom.total = True
        return atom, i + 1
    if _at(lexes, i, PER):
        if _at(lexes, i + 1, UNIT):
            atom.unit = lexes[i + 1].value  # type: ignore[assignment]
            return atom, i + 2
        if _at(lexes, i + 1, NUM) and _at(lexes, i + 2, UNIT):  # per 250 grams
            atom.per_qty = lexes[i + 1].value  # type: ignore[assignment]
            atom.unit = lexes[i + 2].value  # type: ignore[assignment]
            return atom, i + 3
    if _at(lexes, i, UNIT) and not _at(lexes, i + 1, NUM):  # "40 rupees kilo"
        atom.unit = lexes[i].value  # type: ignore[assignment]
        return atom, i + 1
    if (
        _at(lexes, i, NUM)
        and lexes[i].value == Decimal("1")
        and lexes[i].raw in {"a", "an", "oka", "okka"}
        and _at(lexes, i + 1, UNIT)
    ):  # "40 rupees a kilo"
        atom.unit = lexes[i + 1].value  # type: ignore[assignment]
        return atom, i + 2
    return atom, i


# ---------------------------------------------------------------- grouping


def group(atoms: list[Atom]) -> list[ParsedLine]:
    groups: list[ParsedLine] = []
    cur = ParsedLine()

    def push() -> None:
        nonlocal cur
        if cur.item or cur.qty is not None or cur.price is not None or cur.bares:
            groups.append(cur)
        cur = ParsedLine()

    for a in atoms:
        if a.kind == "ITEM":
            if cur.item is not None:
                push()
            cur.item = str(a.value)
        elif a.kind == "QTY":
            if cur.qty is not None:
                push()
            cur.qty, cur.unit = a.value, a.unit  # type: ignore[assignment]
        elif a.kind == "PRICE":
            if cur.price is not None:
                push()
            cur.price = a.value  # type: ignore[assignment]
            cur.price_unit = a.unit
            cur.price_per_qty = a.per_qty
            cur.price_is_total = a.total
        elif a.kind == "BARE":
            if cur.item and cur.qty is not None and cur.price is not None:
                push()
            cur.bares.append(a.value)  # type: ignore[arg-type]
    push()
    return _merge_orphans(groups)


def _merge_orphans(groups: list[ParsedLine]) -> list[ParsedLine]:
    """A group without a vegetable ('40 rupees per kilo' after a comma) belongs to a
    neighbour that is missing exactly what it carries."""
    out: list[ParsedLine] = []
    for idx, g in enumerate(groups):
        if g.item is not None:
            out.append(g)
            continue
        prev = out[-1] if out else None
        nxt = groups[idx + 1] if idx + 1 < len(groups) else None
        target = None
        for cand in (prev, nxt):
            if cand is None or cand.item is None:
                continue
            if (g.price is not None and cand.price is not None) or (
                g.qty is not None and cand.qty is not None
            ):
                continue
            target = cand
            break
        if target is None:
            out.append(g)
            continue
        if g.qty is not None:
            target.qty, target.unit = g.qty, g.unit
        if g.price is not None:
            target.price, target.price_unit = g.price, g.price_unit
            target.price_per_qty, target.price_is_total = g.price_per_qty, g.price_is_total
        target.bares = g.bares + target.bares if target is nxt else target.bares + g.bares
    return out


def resolve_bares(line: ParsedLine) -> None:
    """Unmarked numbers: 'tomato 2 40' = 2 kg at ₹40. A lone number after a weighed
    vegetable is a quantity when small (<= 10), otherwise a price; for counted items
    (lemons, bunches) a lone number is a count."""
    item = vocab.ITEMS_BY_KEY.get(line.item or "")
    counted = item is not None and item.default_unit in (Unit.PIECE, Unit.BUNCH, Unit.DOZEN)
    for n in line.bares:
        if line.qty is None and line.price is None and (counted or n <= 10):
            line.qty, line.unit = n, (item.default_unit if item else Unit.KG)
        elif line.price is None:
            line.price = n
        elif line.qty is None:
            line.qty, line.unit = n, (item.default_unit if item else Unit.KG)
    line.bares = []


# ---------------------------------------------------------------- intents


def _has(tokens: list[str], words: set[str]) -> bool:
    return any(t in words for t in tokens)


def detect_lang(tokens: list[str], text: str) -> str:
    if _TELUGU.search(text):
        return "te"
    return "te" if any(t in _ROMAN_TELUGU_HINTS for t in tokens) else "en"


def parse(text: str) -> Command:
    tokens = tokenize(text)
    lang = detect_lang(tokens, text)
    if not tokens:
        return Command("unknown", lang=lang, unresolved=["I did not hear anything."])

    payment = next((vocab.PAYMENT_WORDS[t] for t in tokens if t in vocab.PAYMENT_WORDS), None)
    lexes = lex(tokens)
    items = [str(lx.value) for lx in lexes if lx.kind == ITEM]
    numbers = [lx for lx in lexes if lx.kind == NUM]

    if _has(tokens, vocab.CANCEL_WORDS) and not items:
        return Command("cancel", lang=lang)

    # questions about past sales
    asks = _has(tokens, vocab.SALES_WORDS) or (
        _has(tokens, vocab.SHOW_WORDS) and _has(tokens, vocab.BILL_WORDS)
    )
    if asks and not numbers:
        day = "yesterday" if _has(tokens, vocab.YESTERDAY_WORDS) else "today"
        if _has(tokens, vocab.SHOW_WORDS) and _has(tokens, vocab.BILL_WORDS):
            return Command("query", lang=lang, query=Query("bills", day))
        if items:
            return Command("query", lang=lang, query=Query("item", day, items[0]))
        return Command("query", lang=lang, query=Query("total", day))

    # "total entha?" / "bill malli cheppu": read the open bill back
    if (
        not items
        and not numbers
        and not payment
        and (
            (
                _has(tokens, vocab.HOW_MUCH_WORDS)
                and _has(tokens, vocab.TOTAL_WORDS | vocab.BILL_WORDS)
            )
            or _has(tokens, vocab.REPEAT_WORDS)
        )
    ):
        if _has(tokens, vocab.TODAY_WORDS | vocab.YESTERDAY_WORDS):  # "today's total": sales
            day = "yesterday" if _has(tokens, vocab.YESTERDAY_WORDS) else "today"
            return Command("query", lang=lang, query=Query("total", day))
        return Command("read_bill", lang=lang)

    if _has(tokens, vocab.REMOVE_WORDS) and items and not numbers:
        return Command("remove", lang=lang, removed=items)

    if (_has(tokens, vocab.CONFIRM_WORDS) or (payment and not items)) and not items:
        return Command("confirm", lang=lang, payment=payment)

    lines = group(atoms_from(lexes))
    for line in lines:
        resolve_bares(line)
    correction = _has(tokens, vocab.CORRECTION_WORDS)
    add_more = _has(tokens, vocab.ADD_MORE_WORDS)
    reduce = _has(tokens, vocab.REDUCE_WORDS)
    if _has(tokens, vocab.ONE_MORE_WORDS):  # "ఇంకో కిలో టమాట": the 1 is inside "ఇంకో"
        for ln in lines:
            if ln.item and ln.qty is None and ln.price is None:
                ln.qty = Decimal("1")
                ln.unit = ln.unit or vocab.ITEMS_BY_KEY[ln.item].default_unit

    item_lines = [ln for ln in lines if ln.item]
    loose = [ln for ln in lines if not ln.item]
    unresolved = []
    for ln in loose:
        if ln.qty is not None or ln.price is not None:
            unresolved.append("I heard a quantity or price but not which vegetable.")

    if item_lines:
        intent = "order" if any(ln.qty is not None for ln in item_lines) else "price_only"
        return Command(
            intent,
            lines=item_lines,
            correction=correction,
            add_more=add_more,
            reduce=reduce,
            payment=payment,
            lang=lang,
            unresolved=unresolved,
        )

    # just a price: answers "what is the rate for tomato?"
    if len(loose) == 1 and loose[0].price is not None and loose[0].qty is None:
        return Command(
            "price_only", lang=lang, bare_price=loose[0].price, bare_price_unit=loose[0].price_unit
        )
    return Command(
        "unknown",
        lang=lang,
        unresolved=unresolved
        or ["Sorry, I could not understand that. Try: 'tomato 2 kilo, kilo 40'."],
    )

from decimal import Decimal as D

import pytest

from mandimate.parser import lex, parse, tokenize


def number(text: str) -> D:
    [lx] = [x for x in lex(tokenize(text)) if x.kind == "NUM"]
    return lx.value


@pytest.mark.parametrize(
    ("text", "value"),
    [
        ("thirty five", D("35")),
        ("muppai aidu", D("35")),
        ("ముప్పై ఐదు", D("35")),
        ("nalabhai", D("40")),
        ("rendu vandala yabhai", D("250")),
        ("two fifty", D("250")),
        ("one hundred and fifty", D("150")),
        ("vanda", D("100")),
        ("okatinnara", D("1.5")),
        ("ఒకటిన్నర", D("1.5")),
        ("ara", D("0.5")),
        ("pavu", D("0.25")),
        ("mukkal", D("0.75")),
        ("one and a half", D("1.5")),
        ("two and a quarter", D("2.25")),
        ("rendu pavu takkuva", D("1.75")),
        ("1.25", D("0.25") + 1),
        ("padihenu", D("15")),
    ],
)
def test_spoken_numbers(text, value):
    assert number(text) == value


def test_suffixes_are_split_from_known_words():
    assert tokenize("kiloki") == ["kilo", "ki"]
    assert tokenize("కిలోలకి") == ["కిలో", "ki"]
    assert tokenize("బీరకాయలను") == ["బీరకాయలను"]  # unknown stays whole


def test_language_detection():
    assert parse("tomato rendu kilo").lang == "te"
    assert parse("టమాట రెండు కిలో").lang == "te"
    assert parse("two kilos tomato").lang == "en"


def test_payment_and_confirm():
    cmd = parse("confirm, phonepe")
    assert (cmd.intent, cmd.payment) == ("confirm", "upi")
    assert parse("appu").payment == "credit"


def test_queries():
    assert parse("ninna entha ammanu").query.day == "yesterday"
    assert parse("show today's bills").query.kind == "bills"
    q = parse("ఈరోజు టమాట ఎంత అమ్మాను").query
    assert (q.kind, q.item) == ("item", "tomato")

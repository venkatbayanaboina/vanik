"""Optional LLM extractor for phrasing the rules do not cover.

It never calculates. It fills the same `Command` shape as the rule parser, via
tool calling on any OpenAI-compatible endpoint, and its output is GROUNDED:
every quantity and price it returns must be a number that the transcript
actually contains (as digits or number words the rules recognise). A model
that "fixes" 1.5 kg into 15 kg, or invents a price, is rejected.

Configuration (environment):
  MANDIMATE_LLM_BASE_URL   e.g. https://api.openai.com/v1
  MANDIMATE_LLM_API_KEY
  MANDIMATE_LLM_MODEL      a model that supports tool calling
"""

from __future__ import annotations

import json
import logging
import os
from decimal import Decimal, InvalidOperation
from typing import Any

import httpx

from mandimate import parser
from mandimate.billing import Unit
from mandimate.vocab import ITEMS

log = logging.getLogger("mandimate.llm")

_UNITS = [u.value for u in Unit]

TOOL = {
    "type": "function",
    "function": {
        "name": "record_command",
        "description": "Record what the vegetable vendor asked for. Never compute amounts.",
        "parameters": {
            "type": "object",
            "properties": {
                "intent": {
                    "type": "string",
                    "enum": [
                        "order",
                        "price_only",
                        "remove",
                        "confirm",
                        "cancel",
                        "query",
                        "unknown",
                    ],
                },
                "lines": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "item": {"type": "string", "enum": [i.key for i in ITEMS]},
                            "qty": {"type": ["number", "null"]},
                            "unit": {"type": ["string", "null"], "enum": [*_UNITS, None]},
                            "price": {"type": ["number", "null"]},
                            "price_unit": {"type": ["string", "null"], "enum": [*_UNITS, None]},
                            "price_is_total": {"type": "boolean"},
                        },
                        "required": ["item"],
                    },
                },
                "correction": {"type": "boolean"},
                "add_more": {"type": "boolean"},
                "payment": {"type": ["string", "null"], "enum": ["cash", "upi", "credit", None]},
                "query": {
                    "type": ["object", "null"],
                    "properties": {
                        "kind": {"type": "string", "enum": ["total", "item", "bills"]},
                        "day": {"type": "string", "enum": ["today", "yesterday"]},
                        "item": {"type": ["string", "null"]},
                    },
                },
            },
            "required": ["intent"],
        },
    },
}

SYSTEM = (
    "You are the listening part of a billing app at an Indian vegetable stall. The vendor "
    "speaks Telugu, English, or a mix (Telugu script or romanised). Extract the vendor's "
    "intent and order lines into the record_command tool. Rules: copy quantities and prices "
    "exactly as spoken (convert number words to digits: 'rendu'=2, 'ara'=0.5, 'pavu'=0.25, "
    "'okatinnara'=1.5, 'nalabhai'=40); a price after a quantity is per kilo unless the vendor "
    "says 'total'/'mottham'; never calculate amounts or totals; if unsure, use intent "
    "'unknown'. Vegetables: " + "; ".join(f"{i.key} ({i.english}, {i.telugu})" for i in ITEMS)
)


def grounded_numbers(text: str) -> set[Decimal]:
    """Every number the rule lexer can read in the transcript, plus kg<->g forms."""
    nums: set[Decimal] = set()
    for lx in parser.lex(parser.tokenize(text)):
        if lx.kind == parser.NUM and isinstance(lx.value, Decimal):
            nums.add(lx.value.normalize())
            nums.add((lx.value / 1000).normalize())  # 500 g == 0.5 kg
            nums.add((lx.value * 1000).normalize())
    return nums


def _dec(value: Any) -> Decimal | None:
    if value is None:
        return None
    try:
        return Decimal(str(value))
    except InvalidOperation:
        return None


def command_from_tool(args: dict[str, Any], text: str) -> parser.Command | None:
    """Validate the model's tool call. None if anything is ungrounded or malformed."""
    allowed = grounded_numbers(text)
    intent = args.get("intent")
    if intent not in {"order", "price_only", "remove", "confirm", "cancel", "query", "unknown"}:
        return None
    lang = parser.detect_lang(parser.tokenize(text), text)
    keys = {i.key for i in ITEMS}
    lines: list[parser.ParsedLine] = []
    for raw in args.get("lines") or []:
        item = raw.get("item")
        if item not in keys:
            return None
        qty, price = _dec(raw.get("qty")), _dec(raw.get("price"))
        for n in (qty, price):
            if n is not None and n.normalize() not in allowed:
                log.warning("llm: rejected ungrounded number %s in %r", n, text)
                return None
        try:
            unit = Unit(raw["unit"]) if raw.get("unit") else None
            price_unit = Unit(raw["price_unit"]) if raw.get("price_unit") else None
        except ValueError:
            return None
        lines.append(
            parser.ParsedLine(
                item=item,
                qty=qty,
                unit=unit,
                price=price,
                price_unit=price_unit,
                price_is_total=bool(raw.get("price_is_total")),
            )
        )
    query = None
    if intent == "query":
        q = args.get("query") or {}
        if q.get("kind") not in {"total", "item", "bills"}:
            return None
        query = parser.Query(
            q["kind"],
            q.get("day") if q.get("day") == "yesterday" else "today",
            q.get("item") if q.get("item") in keys else None,
        )
    if intent in ("order", "price_only") and not lines:
        return None
    return parser.Command(
        intent=intent,
        lines=lines,
        correction=bool(args.get("correction")),
        add_more=bool(args.get("add_more")),
        payment=args.get("payment") if args.get("payment") in {"cash", "upi", "credit"} else None,
        query=query,
        removed=[ln.item for ln in lines if ln.item] if intent == "remove" else [],
        lang=lang,
    )


class LLMExtractor:
    def __init__(
        self,
        base_url: str,
        api_key: str,
        model: str,
        *,
        client: httpx.Client | None = None,
        timeout: float = 15.0,
    ):
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.model = model
        self.client = client or httpx.Client(timeout=timeout)

    @classmethod
    def from_env(cls) -> LLMExtractor | None:
        url, key, model = (
            os.environ.get(f"MANDIMATE_LLM_{k}", "") for k in ("BASE_URL", "API_KEY", "MODEL")
        )
        return cls(url, key, model) if url and key and model else None

    def extract(self, text: str, open_items: list[str]) -> parser.Command | None:
        messages = [
            {"role": "system", "content": SYSTEM},
            {
                "role": "user",
                "content": json.dumps(
                    {"utterance": text, "items_on_open_bill": open_items}, ensure_ascii=False
                ),
            },
        ]
        try:
            resp = self.client.post(
                f"{self.base_url}/chat/completions",
                headers={"Authorization": f"Bearer {self.api_key}"},
                json={
                    "model": self.model,
                    "messages": messages,
                    "tools": [TOOL],
                    "tool_choice": {"type": "function", "function": {"name": "record_command"}},
                    "temperature": 0,
                },
            )
            resp.raise_for_status()
            calls = resp.json()["choices"][0]["message"].get("tool_calls") or []
            if not calls:
                return None
            args = json.loads(calls[0]["function"]["arguments"])
        except (httpx.HTTPError, KeyError, IndexError, ValueError) as exc:
            # the billing flow never depends on the model: fall back to "not understood"
            log.warning("llm extraction failed: %s", exc)
            return None
        return command_from_tool(args, text)

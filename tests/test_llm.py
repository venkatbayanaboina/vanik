import json

import httpx

from mandimate.assistant import Assistant
from mandimate.llm import LLMExtractor, command_from_tool
from mandimate.store import Store


def test_grounded_numbers_pass():
    cmd = command_from_tool(
        {"intent": "order", "lines": [{"item": "tomato", "qty": 1.5, "unit": "kg", "price": 40}]},
        "tomato one and a half kilo, kilo nalabhai",
    )
    assert cmd is not None
    assert str(cmd.lines[0].qty) == "1.5" and str(cmd.lines[0].price) == "40"


def test_invented_numbers_are_rejected():
    # the transcript says 1.5; a model that answers 15 must not reach the bill
    assert (
        command_from_tool(
            {
                "intent": "order",
                "lines": [{"item": "tomato", "qty": 15, "unit": "kg", "price": 40}],
            },
            "tomato one and a half kilo, kilo nalabhai",
        )
        is None
    )
    # a price nobody said
    assert (
        command_from_tool(
            {"intent": "order", "lines": [{"item": "tomato", "qty": 2, "unit": "kg", "price": 45}]},
            "tomato rendu kilo",
        )
        is None
    )


def test_unknown_items_are_rejected():
    assert (
        command_from_tool(
            {"intent": "order", "lines": [{"item": "mango", "qty": 2, "unit": "kg"}]}, "mango 2 kg"
        )
        is None
    )


def _fake(args: dict) -> httpx.Client:
    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        assert body["tool_choice"]["function"]["name"] == "record_command"
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {
                            "tool_calls": [
                                {
                                    "function": {
                                        "name": "record_command",
                                        "arguments": json.dumps(args),
                                    }
                                }
                            ]
                        }
                    }
                ]
            },
        )

    return httpx.Client(transport=httpx.MockTransport(handler))


def test_llm_is_used_only_when_rules_fail():
    args = {"intent": "order", "lines": [{"item": "tomato", "qty": 2, "unit": "kg", "price": 40}]}
    bot = Assistant(Store(), LLMExtractor("http://llm", "k", "m", client=_fake(args)))
    # rules understand this: the model is not consulted (and would agree anyway)
    assert bot.handle("tomato 2 kilo 40").source == "rules"
    # no vegetable the rules know ("the red ones"): the model fills it in, and its
    # numbers are checked against the transcript
    bot.handle("cancel")  # a fresh bill: naming tomato again would add to it
    reply = bot.handle("2 kg of the red ones at 40")
    assert reply.source == "llm"
    assert reply.bill["lines"][0]["amount"] == "80"


def test_provider_failure_degrades_to_not_understood():
    def boom(request):
        return httpx.Response(500)

    bot = Assistant(
        Store(),
        LLMExtractor(
            "http://llm", "k", "m", client=httpx.Client(transport=httpx.MockTransport(boom))
        ),
    )
    reply = bot.handle("something the rules cannot parse at all")
    assert reply.intent == "unknown" and not reply.ok

"""Runs the command test set (tests/data/commands.yaml) against a fresh assistant.

Shared by the pytest suite and `python -m mandimate.evaluation`, which prints a
per-category report. A case fails on the first expectation it misses; the
failure message says which.
"""

from __future__ import annotations

import sys
from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

import yaml

from mandimate.assistant import Assistant
from mandimate.store import IST, Store

CASES = Path(__file__).resolve().parents[1] / "tests" / "data" / "commands.yaml"
FIXED_NOW = datetime(2026, 11, 29, 10, 30, tzinfo=IST)


@dataclass
class Outcome:
    case_id: str
    category: str
    passed: bool
    problem: str = ""
    calc_checked: bool = False  # the case produced lines whose amounts were verified


def load_cases(path: Path = CASES) -> list[dict[str, Any]]:
    return yaml.safe_load(path.read_text(encoding="utf-8"))


def run_case(case: dict[str, Any]) -> Outcome:
    store = Store(":memory:", clock=lambda: FIXED_NOW)
    bot = Assistant(store)
    for text in case.get("setup") or []:
        bot.handle(str(text))
    reply = bot.handle(str(case["say"]))
    exp = case["expect"]
    out = Outcome(case["id"], case.get("category", "other"), True)

    def fail(msg: str) -> Outcome:
        out.passed, out.problem = False, msg
        return out

    if "intent" in exp and reply.intent != exp["intent"]:
        return fail(f"intent {reply.intent!r} != {exp['intent']!r} ({reply.en})")
    if "reply_contains" in exp and exp["reply_contains"] not in f"{reply.en} {reply.te}":
        return fail(f"reply lacks {exp['reply_contains']!r}: {reply.en} / {reply.te}")
    if "ok" in exp and reply.ok != exp["ok"]:
        return fail(f"ok {reply.ok} != {exp['ok']} ({reply.en})")
    if "lang" in exp and reply.lang != exp["lang"]:
        return fail(f"lang {reply.lang} != {exp['lang']}")

    _, draft = store.load_draft("demo")
    if "lines" in exp:
        got = [[ln.item, _num(ln.qty), ln.unit.value, _num(ln.amount)] for ln in draft.lines]
        want = [[str(v) for v in row] for row in exp["lines"]]
        if got != want:
            return fail(f"lines {got} != {want} ({reply.en})")
        out.calc_checked = bool(want)
    if "total" in exp and _num(draft.total) != str(exp["total"]):
        return fail(f"total {draft.total} != {exp['total']}")
    if "payable" in exp and _num(draft.payable) != str(exp["payable"]):
        return fail(f"payable {draft.payable} != {exp['payable']}")
    for item, source in (exp.get("rate_source") or {}).items():
        line = draft.find(item)
        if line is None or line.rate_source != source:
            return fail(f"{item} rate source {line and line.rate_source} != {source}")
    if "awaiting" in exp:
        got_wait = [a["item"] for a in reply.awaiting_rate]
        if got_wait != exp["awaiting"]:
            return fail(f"awaiting {got_wait} != {exp['awaiting']}")
    if exp.get("warnings") and not draft.warnings():
        return fail("expected a sanity warning")
    if "payment" in exp:
        saved = store.get_bill(reply.saved_bill_id) if reply.saved_bill_id else None
        if saved is None or saved.payment_mode != exp["payment"]:
            return fail(f"payment {saved and saved.payment_mode} != {exp['payment']}")
    if "query" in exp:
        q, want_q = reply.query or {}, exp["query"]
        if "bills" in want_q and q.get("bills") != want_q["bills"]:
            return fail(f"bills {q.get('bills')} != {want_q['bills']}")
        if "total" in want_q and q.get("total") != want_q["total"]:
            return fail(f"total {q.get('total')} != {want_q['total']}")
        if "item" in want_q:
            item, qty_label, amount = want_q["item"]
            row = (q.get("items") or {}).get(item)
            if row is None or row["qty_label"] != qty_label or row["amount"] != amount:
                return fail(f"item row {row} != {want_q['item']}")
    return out


def _num(value: Any) -> str:
    text = f"{value.normalize():f}" if hasattr(value, "normalize") else str(value)
    return text.rstrip("0").rstrip(".") if "." in text else text


def report(outcomes: list[Outcome]) -> str:
    by_cat: dict[str, list[Outcome]] = defaultdict(list)
    for o in outcomes:
        by_cat[o.category].append(o)
    rows = ["| Category | Passed | Cases |", "|---|---|---|"]
    for cat, items in sorted(by_cat.items()):
        rows.append(f"| {cat} | {sum(o.passed for o in items)} | {len(items)} |")
    passed = sum(o.passed for o in outcomes)
    calc = [o for o in outcomes if o.calc_checked]
    lines = [
        "# MandiMate evaluation (transcripts)",
        "",
        f"Cases: {len(outcomes)}. Passed: {passed} ({100 * passed / len(outcomes):.1f}%).",
        f"Bills with verified line amounts and totals: {sum(o.passed for o in calc)}/{len(calc)}.",
        "",
        *rows,
    ]
    failures = [o for o in outcomes if not o.passed]
    if failures:
        lines += ["", "## Failures", ""]
        lines += [f"- `{o.case_id}`: {o.problem}" for o in failures]
    lines += ["", "Speech recognition is not measured here: see docs/evaluation.md."]
    return "\n".join(lines) + "\n"


HOLDOUT = CASES.with_name("holdout.yaml")


def holdout_section() -> str:
    """Phrasings never used to tune the parser. Reported, not enforced."""
    if not HOLDOUT.exists():
        return ""
    res = [run_case(c) for c in load_cases(HOLDOUT)]
    passed = sum(r.passed for r in res)
    lines = [
        "",
        "## Held-out phrasings (not used for tuning)",
        "",
        f"Passed {passed}/{len(res)}. These do not fail the build; each failure below is "
        "a known limitation.",
        "",
    ]
    lines += [f"- `{r.case_id}`: {r.problem}" for r in res if not r.passed]
    return "\n".join(lines) + "\n"


def main() -> int:
    outcomes = [run_case(c) for c in load_cases()]
    text = report(outcomes) + holdout_section()
    print(text)
    out = Path(__file__).resolve().parents[1] / "eval" / "report.md"
    out.parent.mkdir(exist_ok=True)
    out.write_text(text, encoding="utf-8")
    return 0 if all(o.passed for o in outcomes) else 1


if __name__ == "__main__":
    sys.exit(main())

"""Every case in tests/data/commands.yaml (also run by `python -m mandimate.evaluation`)."""

import pytest

from mandimate.evaluation import load_cases, run_case

CASES = load_cases()


def test_set_is_large_enough():
    assert len(CASES) >= 50
    assert len({c["id"] for c in CASES}) == len(CASES)


@pytest.mark.parametrize("case", CASES, ids=[c["id"] for c in CASES])
def test_case(case):
    outcome = run_case(case)
    assert outcome.passed, outcome.problem

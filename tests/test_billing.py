from decimal import Decimal as D

import pytest

from mandimate.billing import Bill, BillingError, Line, Rate, Unit, line_amount


def test_weight_lines_use_exact_paise():
    assert line_amount(D("1.25"), Unit.KG, Rate(D("33"), Unit.KG)) == D("41.25")
    assert line_amount(D("250"), Unit.G, Rate(D("80"), Unit.KG)) == D("20.00")


def test_rate_quoted_for_a_fraction_of_a_kilo():
    # "₹20 per paav (250 g)" for 1 kg = ₹80
    assert line_amount(D("1"), Unit.KG, Rate(D("20"), Unit.KG, D("0.25"))) == D("80.00")


def test_dozen_and_piece_convert():
    assert line_amount(D("6"), Unit.PIECE, Rate(D("48"), Unit.DOZEN)) == D("24.00")
    assert line_amount(D("1"), Unit.DOZEN, Rate(D("5"), Unit.PIECE)) == D("60.00")


def test_incompatible_units_are_refused():
    with pytest.raises(BillingError):
        line_amount(D("2"), Unit.PIECE, Rate(D("40"), Unit.KG))
    with pytest.raises(BillingError):
        line_amount(D("0"), Unit.KG, Rate(D("40"), Unit.KG))


def test_payable_rounds_half_up_and_shows_round_off():
    bill = Bill([Line("okra", D("0.75"), Unit.KG, Rate(D("50"), Unit.KG))])
    assert bill.total == D("37.50")
    assert bill.payable == D("38")
    assert bill.round_off == D("0.50")


def test_no_float_drift_over_many_lines():
    # 0.1 + 0.2 style errors would show up here with floats
    bill = Bill([Line("tomato", D("0.1"), Unit.KG, Rate(D("30"), Unit.KG)) for _ in range(30)])
    assert bill.total == D("90.00")


def test_plan_demo_numbers():
    """The plan's demo script said ₹145 then ₹125; the correct bills are ₹130 and ₹110."""
    bill = Bill(
        [
            Line("tomato", D("2"), Unit.KG, Rate(D("40"), Unit.KG)),
            Line("onion", D("1"), Unit.KG, Rate(D("35"), Unit.KG)),
            Line("potato", D("0.5"), Unit.KG, Rate(D("30"), Unit.KG)),
        ]
    )
    assert bill.payable == D("130")
    bill.lines[0].qty = D("1.5")
    assert bill.payable == D("110")


def test_sanity_warnings():
    assert Line("tomato", D("200"), Unit.KG, Rate(D("40"), Unit.KG)).warnings()
    assert not Line("tomato", D("2"), Unit.KG, Rate(D("40"), Unit.KG)).warnings()

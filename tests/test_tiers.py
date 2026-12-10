from contagium.observations import Observations
from contagium.tiers import Refusal, classify

Q = "2026-Q2"


def build(rows):
    obs = Observations()
    for reporter, basis, position, sector, counterparty, value in rows:
        obs.add(Q, reporter, basis, position, sector, counterparty, value)
    return obs


def capital(reporter, equity, assets):
    return [
        (reporter, "F", "K", "A", "5J", equity),
        (reporter, "F", "F", "A", "5J", assets),
    ]


def test_classifies_each_refusal_class_and_the_core():
    rows = [
        *capital("GB", 525_004, 9_461_958),
        *capital("FR", 549_444, 10_530_552),
        *capital("IN", 14_126, 3_558_312),
        *capital("NL", 188_966, 2_800_000),
        ("GB", "U", "C", "B", "FR", 255_247),
        ("FR", "U", "C", "B", "GB", 103_588),
        ("IN", "U", "C", "B", "GB", 9_000),
        ("NL", "U", "C", "A", "GB", 120_000),
        ("JP", "U", "C", "B", "GB", 80_000),
        ("GB", "U", "C", "A", "CN", 70_000),
        ("5A", "U", "C", "B", "GB", 999_999),
    ]
    tiers = classify(build(rows), Q)

    assert tiers["GB"].propagates and tiers["FR"].propagates
    assert tiers["IN"].refusal is Refusal.ANOMALOUS_CAPITAL_SERIES
    assert tiers["NL"].refusal is Refusal.MISSING_INTERBANK_BREAKDOWN
    assert tiers["JP"].refusal is Refusal.UNREPORTED_CAPITAL
    assert tiers["CN"].refusal is Refusal.NON_REPORTER
    assert "5A" not in tiers


def test_leverage_gate_reports_the_ratio():
    tiers = classify(build([*capital("IN", 14_126, 3_558_312), ("IN", "U", "C", "B", "GB", 1)]), Q)
    assert round(tiers["IN"].leverage, 1) == 251.9


def test_capital_without_total_assets_is_refused():
    tiers = classify(
        build(
            [
                ("ZZ", "F", "K", "A", "5J", 1.0),
                ("ZZ", "U", "C", "B", "GB", 5),
                *capital("GB", 100, 1_500),
                ("GB", "U", "C", "B", "ZZ", 5),
            ]
        ),
        Q,
    )
    assert tiers["ZZ"].refusal is Refusal.UNREPORTED_CAPITAL


def test_zero_interbank_rows_do_not_make_a_system_core():
    rows = [
        *capital("GB", 100, 1_500),
        *capital("FR", 100, 1_500),
        ("GB", "U", "C", "B", "FR", 0),
        ("FR", "U", "C", "B", "GB", 5),
    ]
    tiers = classify(build(rows), Q)
    assert tiers["GB"].refusal is Refusal.MISSING_INTERBANK_BREAKDOWN


def test_aggregates_are_not_jurisdictions():
    tiers = classify(
        build(
            [
                *capital("GB", 100, 1_500),
                ("GB", "U", "C", "A", "XM", 10),
                ("GB", "U", "C", "A", "EU", 10),
            ]
        ),
        Q,
    )
    assert "XM" not in tiers and "EU" not in tiers

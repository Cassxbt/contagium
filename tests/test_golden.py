"""Numbers the README quotes, pinned against the shipped extract and store."""

import json
from pathlib import Path

import pytest
import relate

from contagium import bis
from contagium.engine import ChannelRefused, Engine
from contagium.observations import Observations
from contagium.tiers import Refusal, classify

DATA = Path(__file__).resolve().parents[1] / "data"
Q = "2026-Q2"
CORE = [
    "AU",
    "BE",
    "CA",
    "CH",
    "DE",
    "ES",
    "FI",
    "FR",
    "GB",
    "GR",
    "IE",
    "IT",
    "KR",
    "PT",
    "SE",
    "TW",
    "US",
]

pytestmark = pytest.mark.skipif(
    not (DATA / "contagium.rl").exists(), reason="build data/contagium.rl first"
)


@pytest.fixture(scope="module")
def obs():
    return Observations.load(DATA / "bis_cbs_extract.csv.gz")


@pytest.fixture(scope="module")
def engine():
    return Engine(DATA / "contagium.rl")


def test_extract_matches_its_recorded_hash():
    source = json.loads((DATA / "SOURCE.json").read_text())
    assert bis.sha256(DATA / "bis_cbs_extract.csv.gz") == source["extract_sha256"]


def test_bis_values_survive_the_extract(obs):
    assert obs.balance(Q, "K")["GB"] == 525_004
    assert obs.balance(Q, "F")["IN"] == pytest.approx(3_558_311.78)
    assert obs.slice(Q, ("U", "C", "B"))[("GB", "FR")] == 255_247


def test_core_and_refusals(obs):
    tiers = classify(obs, Q)
    assert sorted(c for c, t in tiers.items() if t.propagates) == CORE
    refused = {
        c: t.refusal
        for c, t in tiers.items()
        if t.refusal and t.refusal is not Refusal.NON_REPORTER
    }
    assert refused == {
        "IN": Refusal.ANOMALOUS_CAPITAL_SERIES,
        **dict.fromkeys(["BR", "DK", "MY", "NL", "SG", "TR"], Refusal.MISSING_INTERBANK_BREAKDOWN),
        **dict.fromkeys(["AT", "CL", "JP", "MX", "PA"], Refusal.UNREPORTED_CAPITAL),
    }


def test_italy_thirty_percent(engine):
    low, high = engine.band(Q, "IT", 0.3)
    assert low.direct_usd_m / 1e3 == pytest.approx(289.8, abs=0.05)
    assert low.total_usd_m / 1e3 == pytest.approx(487.6, abs=0.05)
    assert high.total_usd_m / 1e3 == pytest.approx(731.0, abs=0.05)
    assert high.of("GB") == pytest.approx((0.01873, 0.25530), abs=1e-5)
    assert "IT" not in high.codes


def test_italy_banks_failing_sensitivity(engine):
    low, high = engine.band(Q, "IT", 0.3, epicenter_fails=True)
    assert low.total_usd_m / 1e3 == pytest.approx(554.7, abs=0.05)
    assert high.total_usd_m / 1e3 == pytest.approx(942.0, abs=0.05)


def test_ring_fence_of_the_uk_french_link(engine):
    fenced = engine.run(Q, "IT", 0.3, sever=[("GB", "FR")])
    assert fenced.of("GB")[1] == pytest.approx(0.0701, abs=5e-5)


def test_an_unpublished_total_falls_back_to_the_interbank_figure(engine):
    # Finland's total claims on Norway are unpublished; its $11.3B on Norwegian banks is published
    assert engine.run(Q, "NO", 0.3).of("FI")[0] == pytest.approx(0.3 * 11_347 / 63_629, abs=1e-9)


def test_crisis_quarters_are_held_but_refused(engine):
    assert engine.standing("2008-Q3", "FR")["refusal"] == "UNREPORTED_CAPITAL"
    with pytest.raises(ChannelRefused) as refused:
        engine.run("2008-Q3", "US", 0.3)
    assert refused.value.refusal is Refusal.UNREPORTED_CAPITAL


def test_named_chain_and_stability(engine):
    top = engine.chains(Q, "IT", 0.3, "GB", limit=1)[0]
    assert top["chain"] == ["GB", "FR", "IT"]
    assert top["distress"] == pytest.approx(0.1191, abs=5e-5)
    assert engine.stability(Q) == pytest.approx(0.5804, abs=5e-5)


def test_store_has_no_self_edges():
    db = relate.connect(str(DATA / "contagium.rl"), read_only=True)
    try:
        loops = db.execute("MATCH (a)-[r]->(a) RETURN count(r) AS n").fetchall()[0]["n"]
    finally:
        db.close()
    assert loops == 0

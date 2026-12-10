"""Every gold answer in the pre-registered benchmark, recomputed from the store and the extract."""

import json
from pathlib import Path

import pytest

from contagium import DATA, STORE
from contagium.engine import ChannelRefused, Engine
from contagium.observations import Observations

pytestmark = [
    pytest.mark.slow,
    pytest.mark.skipif(not STORE.exists(), reason="build data/contagium.rl first"),
]
QUESTIONS = {
    q["id"]: q["gold"]
    for q in json.loads(
        (Path(__file__).resolve().parents[1] / "bench" / "questions.json").read_text()
    )
}
Q = "2026-Q2"


@pytest.fixture(scope="module")
def engine():
    return Engine(STORE)


@pytest.fixture(scope="module")
def claims():
    obs = Observations.load(DATA / "bis_cbs_extract.csv.gz")
    return lambda quarter: obs.slice(quarter, ("U", "C", "A"))


def test_chains(engine):
    gold = QUESTIONS["chain-1"]
    top = engine.chains(Q, "IT", 0.3, "GB", limit=1)[0]
    assert top["chain"] == gold["route"] and top["distress"] * 100 == pytest.approx(
        gold["points"], abs=0.005
    )

    run = engine.run(Q, "IT", 0.3)
    leader = max(zip(run.codes, run.h), key=lambda pair: pair[1])
    assert leader[0] == QUESTIONS["chain-2"]["system"]
    assert leader[1] == pytest.approx(QUESTIONS["chain-2"]["share"], abs=5e-5)

    routes = engine.chains(Q, "US", 0.3, "DE", limit=2)
    for gold, row in zip(QUESTIONS["chain-3"]["routes"], routes):
        assert row["chain"] == gold["route"]
        assert row["distress"] == pytest.approx(gold["share"], abs=5e-5)


def test_reverberation(engine):
    low, high = engine.band(Q, "IT", 0.3)
    gold = QUESTIONS["band-1"]
    assert low.total_usd_m / 1e3 == pytest.approx(gold["single_pass_usd_b"], abs=0.05)
    assert high.total_usd_m / 1e3 == pytest.approx(gold["reverberating_usd_b"], abs=0.05)

    loop = engine.cycles(Q, 1)[0]
    assert loop["cycle"] == QUESTIONS["loop-1"]["cycle"]
    assert loop["loop_gain"] == pytest.approx(QUESTIONS["loop-1"]["loop_gain"], abs=5e-6)

    radii = {}
    for year in range(2013, 2027):
        for quarter in range(1, 5):
            try:
                radii[f"{year}-Q{quarter}"] = engine.stability(f"{year}-Q{quarter}")
            except (ChannelRefused, ValueError):
                pass
    gold = QUESTIONS["stability-1"]
    peak = max(radii, key=radii.get)
    assert peak == gold["quarter"] and radii[peak] == pytest.approx(gold["radius"], abs=5e-5)
    assert radii[Q] == pytest.approx(gold["radius_2026_q2"], abs=5e-5)


def test_ring_fences(engine):
    gold = QUESTIONS["fence-1"]
    assert engine.run(Q, "IT", 0.3).of("GB")[1] == pytest.approx(gold["base"], abs=5e-5)
    assert engine.run(Q, "IT", 0.3, sever=[("GB", "FR")]).of("GB")[1] == pytest.approx(
        gold["fenced"], abs=5e-5
    )

    base = engine.run(Q, "IT", 0.3).total_usd_m
    codes, w = engine.exposure_matrix(Q)
    savings = {
        (a, b): base - engine.run(Q, "IT", 0.3, sever=[(a, b)]).total_usd_m
        for i, a in enumerate(codes)
        for j, b in enumerate(codes)
        if w[i, j] > 0 and "IT" not in (a, b)
    }
    link = max(savings, key=savings.get)
    gold = QUESTIONS["fence-2"]
    assert list(link) == gold["link"]
    assert savings[link] / 1e3 == pytest.approx(gold["saving_usd_b"], abs=0.05)


def test_history_and_offshore(engine, claims):
    gold = QUESTIONS["history-1"]
    assert claims("2011-Q4")[("FR", "GR")] / 1e3 == pytest.approx(gold["claims_usd_b"], abs=0.05)
    with pytest.raises(ChannelRefused) as refused:
        engine.run("2011-Q4", "GR", 0.5)
    assert refused.value.refusal.value == gold["refusal"]

    gold = QUESTIONS["history-2"]
    assert claims("2015-Q4")[("FR", "IT")] / 1e3 == pytest.approx(gold["from_usd_b"], abs=0.05)
    assert claims(Q)[("FR", "IT")] / 1e3 == pytest.approx(gold["to_usd_b"], abs=0.05)

    rows = engine._query(
        """MATCH (a:Jurisdiction)-[c:CLAIM {quarter: $q}]->(:Jurisdiction {code: 'KY'})
        WHERE c.net_risk_transfer_usd_m IS NOT NULL
        RETURN a.code AS code, c.net_risk_transfer_usd_m AS v ORDER BY v LIMIT 3""",
        {"q": Q},
    )
    for gold, row in zip(QUESTIONS["offshore-1"]["systems"], rows):
        assert row["code"] == gold["code"]
        assert row["v"] / 1e3 == pytest.approx(gold["usd_b"], abs=0.05)


@pytest.mark.parametrize(
    "qid,code", [("refuse-1", "JP"), ("refuse-2", "IN"), ("refuse-3", "NL"), ("refuse-4", "CN")]
)
def test_refusals(engine, qid, code):
    assert engine.standing(Q, code)["refusal"] == QUESTIONS[qid]["refusal"]

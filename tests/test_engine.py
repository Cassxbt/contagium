import numpy as np
import pytest
import relate

from contagium.engine import SINGLE_PASS, Engine
from contagium.observations import Observations
from contagium.oracle import debtrank, debtrank_reverberating
from contagium.store import build

Q = "2026-Q2"
NAMES = {"AA": "Alpha", "BB": "Beta", "CC": "Gamma", "XX": "Epicenter", "NL": "Holland"}


@pytest.fixture(scope="module")
def store(tmp_path_factory):
    obs = Observations()
    rows = [
        # equity 100 and assets 1,500 for each core system
        *[(c, "F", "K", "A", "5J", 100) for c in ("AA", "BB", "CC", "NL")],
        *[(c, "F", "F", "A", "5J", 1_500) for c in ("AA", "BB", "CC", "NL")],
        # AA lends 50 to BB, BB lends 50 to CC, CC lends 40 to AA: a 3-cycle
        ("AA", "U", "C", "B", "BB", 50),
        ("BB", "U", "C", "B", "CC", 50),
        ("CC", "U", "C", "B", "AA", 40),
        # only CC holds claims on the epicenter
        ("CC", "U", "C", "A", "XX", 200),
        # NL reports claims but no interbank breakdown
        ("NL", "U", "C", "A", "XX", 300),
    ]
    for rep, basis, pos, sector, cp, value in rows:
        obs.add(Q, rep, basis, pos, sector, cp, value)
    path = tmp_path_factory.mktemp("store") / "test.rl"
    counts = build(obs, NAMES, path)
    assert counts["exposure"] == 3
    return Engine(path)


def test_cypher_matches_the_oracle_for_both_variants(store):
    codes, w = store.exposure_matrix(Q)
    for variant, oracle in (("reverberating", debtrank_reverberating), (SINGLE_PASS, debtrank)):
        run = store.run(Q, "XX", 0.3, variant=variant)
        assert run.codes == codes
        expected, _ = oracle(w, run.h0)
        assert run.h == pytest.approx(expected, abs=1e-12)
    assert store.run(Q, "XX", 0.3).of("CC")[0] == pytest.approx(0.6)


def test_refused_systems_never_propagate(store):
    run = store.run(Q, "XX", 0.3)
    assert "NL" not in run.codes
    assert store.standing(Q, "NL")["refusal"] == "MISSING_INTERBANK_BREAKDOWN"


def test_chains_name_the_route_and_sum_its_weights(store):
    chains = {tuple(c["chain"]): c["distress"] for c in store.chains(Q, "XX", 0.3, "AA")}
    assert chains[("AA", "BB", "CC", "XX")] == pytest.approx(0.5 * 0.5 * 0.6)


def test_ring_fence_runs_in_a_transaction_that_leaves_the_store_unchanged(store):
    base = store.run(Q, "XX", 0.3)
    fenced = store.run(Q, "XX", 0.3, sever=[("BB", "CC")])
    assert fenced.of("BB")[1] == 0 and base.of("BB")[1] > 0
    db = relate.connect(str(store.path), read_only=True)
    edges = db.execute("MATCH ()-[e:EXPOSURE]->() RETURN count(e) AS n").fetchall()[0]["n"]
    scratch = db.execute(
        "MATCH (j:Jurisdiction) WHERE j.h IS NOT NULL RETURN count(j) AS n"
    ).fetchall()
    db.close()
    assert edges == 3 and scratch[0]["n"] == 0


def test_stability_is_the_spectral_radius_of_the_exposure_graph(store):
    assert store.stability(Q) == pytest.approx((0.5 * 0.5 * 0.4) ** (1 / 3))
    assert np.isfinite(store.stability(Q))

"""Cypher and numpy must agree on the real store, across epicenters, quarters and both variants."""

from pathlib import Path

import pytest

from contagium.engine import REVERBERATING, SINGLE_PASS, Engine
from contagium.oracle import debtrank, debtrank_reverberating

STORE = Path(__file__).resolve().parents[1] / "data" / "contagium.rl"
CASES = [
    (quarter, epicenter)
    for quarter in ("2014-Q4", "2019-Q4", "2026-Q2")
    for epicenter in ("IT", "US", "CN", "GB", "KY", "JP")
]

pytestmark = pytest.mark.skipif(not STORE.exists(), reason="build data/contagium.rl first")


@pytest.fixture(scope="module")
def engine():
    return Engine(STORE)


@pytest.mark.parametrize("quarter,epicenter", CASES)
def test_cypher_agrees_with_numpy(engine, quarter, epicenter):
    for fails in (False, True):
        if fails and engine.standing(quarter, epicenter)["tier"] != "core":
            continue
        for variant, oracle in ((REVERBERATING, debtrank_reverberating), (SINGLE_PASS, debtrank)):
            run = engine.run(quarter, epicenter, 0.3, variant=variant, epicenter_fails=fails)
            assert (epicenter in run.codes) == fails
            assert run.h0.min() >= 0.0
            expected, rounds = oracle(run.w, run.h0)
            assert run.h == pytest.approx(expected, abs=1e-9)
            if variant == SINGLE_PASS:
                assert run.rounds == rounds

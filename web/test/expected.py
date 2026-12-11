"""The answers the browser engine must reproduce, computed by the Python package on the shipped
store. Writes web/test/expected.json; `--gate` adds the broad sweep run before the front end ships.

    python web/test/expected.py [--gate]
"""

from __future__ import annotations

import hashlib
import json
import math
import random
import sys
from pathlib import Path

from contagium import STORE, results
from contagium.engine import CORE_EXPOSURES, ChannelRefused, Engine

OUT = Path(__file__).with_name("expected.json")
# A small set the /verify page recomputes in the reader's tab: one of each kind of answer and refusal.
VERIFY_OUT = Path(__file__).parents[1] / "public" / "verify.json"
LATEST = "2026-Q2"


def quick_cases() -> list[list]:
    cases: list[list] = [
        ["scenario", LATEST, "IT", 0.3, None, False],
        ["scenario", LATEST, "IT", 0.3, None, True],
        ["scenario", LATEST, "it", 0.3, [["gb", "fr"]], False],
        ["scenario", LATEST, "NO", 0.3, None, False],
        ["scenario", LATEST, "CN", 0.3, None, False],
        ["scenario", LATEST, "VA", 0.3, None, False],
        ["scenario", LATEST, "FJ", 0.3, None, False],
        ["scenario", "2008-Q3", "US", 0.3, None, False],
        ["scenario", None, "IT", 0.3, None, False],
    ]
    for quarter in ("2014-Q4", "2019-Q4", LATEST):
        for epicenter in ("IT", "US", "CN", "GB", "KY", "JP"):
            for fails in (False, True):
                cases.append(["scenario", quarter, epicenter, 0.3, None, fails])
    cases += [
        ["chains", LATEST, "IT", 0.3, "GB", None, False, 1],
        ["chains", LATEST, "IT", 0.3, "GB", None, False, 10],
        ["chains", LATEST, "NO", 0.3, "FI", None, False, 10],
        ["chains", LATEST, "IT", 0.3, "GB", [["GB", "FR"]], False, 10],
        ["chains", LATEST, "IT", 0.3, "GB", None, True, 10],
        ["chains", "2014-Q4", "US", 0.5, "DE", None, False, 50],
        ["loops", LATEST, 10],
        ["loops", "2014-Q4", 50],
        ["loops", "2008-Q3", 10],
        ["stability", None],
        ["stability", LATEST],
        ["stability", "2013-Q4"],
        ["stability", "2008-Q3"],
    ]
    # A whole-number haircut reaches the browser's engine as an integer, as do whole-number amounts
    # in its data; with the epicenter failing, every operand of the first-round division was whole.
    for quarter, epicenter in ((LATEST, "IT"), (LATEST, "US"), (LATEST, "FR"), ("2014-Q1", "GR"), ("2019-Q4", "DE")):
        for fails in (True, False):
            cases.append(["scenario", quarter, epicenter, 1.0, None, fails])
    cases.append(["chains", LATEST, "IT", 1.0, "GB", None, True, 10])
    cases += [["standing", LATEST, code] for code in ("GB", "JP", "CN", "IN", "NL", "ZZ")]
    cases += [
        ["network", LATEST, "IT", False],
        ["network", LATEST, "IT", True],
        ["network", LATEST, "it", False],
        ["network", None, "US", False],
        ["network", "2014-Q4", "US", True],
        ["network", "2008-Q3", "US", False],
        ["network", "2099-Q1", "IT", False],
        ["network", LATEST, "ZZ", False],
        ["network", LATEST, "JP", True],
        ["network", LATEST, "CN", True],
        ["network", LATEST, "IT", "yes"],
        ["network", LATEST, 5, False],
        ["network", [LATEST], "IT", False],
    ]
    cases += [
        ["standing", "2008-Q3", "DE"],
        ["scenario", "2099-Q1", "IT", 0.3, None, False],
        ["scenario", LATEST, "ZZ", 0.3, None, False],
        ["scenario", LATEST, "IT", 0.0, None, False],
        ["scenario", LATEST, "IT", 1.5, None, False],
        ["scenario", LATEST, "IT", 0.3, [["GB", "ZZ"]], False],
        ["scenario", LATEST, "IT", 0.3, [["GB"]], False],
        ["scenario", LATEST, "JP", 0.3, None, True],
        ["chains", LATEST, "IT", 0.3, "GB", None, False, 0],
        ["chains", LATEST, "IT", 0.3, "GB", None, False, 51],
        ["chains", LATEST, "IT", 0.3, "IT", None, False, 10],
        ["chains", LATEST, "IT", 0.3, "JP", None, False, 10],
        ["loops", LATEST, 0],
    ]
    # shocks whose first-round loss sits on a rounding boundary, found by the partner reviews
    for shock in (5.1760385139750366e-8, 1.0869680879347577e-6, 0.00010357253066464048, 0.10351978683218307):
        for nearby in (math.nextafter(shock, 0), shock, math.nextafter(shock, 1)):
            cases.append(["scenario", LATEST, "IT", nearby, None, False])
    cases += [
        ["scenario", LATEST, "IT", True, None, False],
        ["scenario", LATEST, "IT", "0.3", None, False],
        ["scenario", LATEST, "IT", 0.3, [123], False],
        ["scenario", LATEST, "IT", 0.3, [{"a": "GB", "b": "FR"}], False],
        ["scenario", LATEST, "IT", 0.3, [["GB", None]], False],
        ["scenario", LATEST, "IT", 0.3, [[1.0]], False],
        ["scenario", LATEST, "IT", 0.3, "GBFR", False],
        ["scenario", LATEST, 5, 0.3, None, False],
        ["scenario", LATEST, "IT", 0.3, None, "yes"],
        ["chains", LATEST, "IT", 0.3, 7, None, False, 10],
        ["standing", LATEST, None],
        ["scenario", "", "IT", 0.3, None, False],
        ["stability", ""],
    ]
    for quarter in ([], {}, True, False, 0, 2026, [LATEST], {"q": LATEST}):
        cases += [
            ["scenario", quarter, "IT", 0.3, None, False],
            ["chains", quarter, "IT", 0.3, "GB", None, False, 10],
            ["loops", quarter, 10],
            ["standing", quarter, "GB"],
            ["stability", quarter],
        ]
    return cases


def sweep_cases(engine: Engine, count: int = 400) -> list[list]:
    """Seeded random scenarios and chains: any core quarter and epicenter, shocks from 1e-9 to 1,
    up to three severed links, with and without the epicenter failing."""
    rng = random.Random(20261211)
    quarters = [r["id"] for r in engine._query("MATCH (q:Quarter) WHERE q.core_systems > 0 RETURN q.id AS id ORDER BY id", {})]
    cases = []
    for i in range(count):
        quarter = rng.choice(quarters)
        edges = engine._query(CORE_EXPOSURES, {"q": quarter})
        core = sorted({e["a"] for e in edges} | {e["b"] for e in edges})
        if not core:
            continue
        epicenter = rng.choice(core)
        shock = 10 ** rng.uniform(-9, 0)
        sever = [[e["a"], e["b"]] for e in rng.sample(edges, min(len(edges), rng.randint(0, 3)))]
        fails = rng.random() < 0.3
        if i % 4 == 3 and len(core) > 1:
            target = rng.choice([c for c in core if c != epicenter])
            cases.append(["chains", quarter, epicenter, shock, target, sever, fails, rng.randint(1, 50)])
        else:
            cases.append(["scenario", quarter, epicenter.lower() if i % 7 == 0 else epicenter, shock, sever, fails])
    return cases


def sums() -> list[list]:
    """Arrays and their math.fsum: mixed signs, magnitudes from 1e-12 to 1e12, and cancellation."""
    rng = random.Random(7)
    out = []
    for _ in range(500):
        values = [rng.choice((-1, 1)) * 10 ** rng.uniform(-12, 12) for _ in range(rng.randint(1, 60))]
        if rng.random() < 0.3:
            values += [-v for v in rng.sample(values, len(values) // 2)]
        rng.shuffle(values)
        out.append([values, math.fsum(values)])
    out += [[[0.1] * 10, math.fsum([0.1] * 10)], [[1e100, 1.0, -1e100], 1.0], [[], 0.0]]
    return out


def gate_cases(engine: Engine) -> list[list]:
    codes = [r["c"] for r in engine._query("MATCH (j:Jurisdiction) RETURN j.code AS c ORDER BY c", {})]
    core = sorted(
        r["c"]
        for r in engine._query(
            "MATCH (j:Jurisdiction)-[:STANDING {quarter: $q, tier: 'core'}]->() RETURN j.code AS c",
            {"q": LATEST},
        )
    )
    cases = [["scenario", LATEST, code, shock, None, False] for code in codes for shock in (0.1, 0.3, 1.0)]
    cases += [["scenario", LATEST, code, 0.3, None, True] for code in core]
    cases += [["scenario", LATEST, code, 1.0, None, True] for code in core]
    cases += sweep_cases(engine)
    for quarter in ("2013-Q4", "2016-Q4", "2020-Q1", "2023-Q2"):
        cases += [["scenario", quarter, code, 0.3, None, False] for code in core]
        cases.append(["loops", quarter, 50])
    for epicenter in ("IT", "US", "CN"):
        cases += [
            ["chains", LATEST, epicenter, 0.3, target, None, False, 50]
            for target in core
            if target != epicenter
        ]
    return cases


VERIFY = [
    ["scenario", LATEST, "IT", 0.3, None, False],
    ["scenario", LATEST, "IT", 0.3, None, True],
    ["scenario", LATEST, "IT", 1.0, None, True],
    ["scenario", LATEST, "it", 0.3, [["gb", "fr"]], False],
    ["scenario", "2014-Q4", "US", 0.3, None, True],
    ["scenario", "2019-Q4", "CN", 0.3, None, False],
    ["chains", LATEST, "IT", 0.3, "GB", None, False, 10],
    ["chains", "2014-Q4", "US", 0.5, "DE", None, False, 50],
    ["network", LATEST, "IT", False],
    ["loops", LATEST, 10],
    ["stability", None],
    ["standing", LATEST, "NL"],
    ["scenario", "2008-Q3", "US", 0.3, None, False],
    ["scenario", LATEST, "JP", 0.3, None, True],
    ["chains", LATEST, "IT", 0.3, "JP", None, False, 10],
    ["scenario", LATEST, "IT", 1.5, None, False],
    ["scenario", LATEST, "IT", 0.3, [["GB", "ZZ"]], False],
]


def answer(engine: Engine, case: list) -> dict:
    name, *args = case
    call = {
        "scenario": results.scenario,
        "chains": results.chains,
        "loops": results.loops,
        "stability": results.stability,
        "standing": results.standing,
        "network": results.network,
    }[name]
    try:
        return {"case": case, "result": call(engine, *args)}
    except ChannelRefused as error:
        return {"case": case, "error": {"type": "ChannelRefused", "refusal": error.refusal.value, "message": str(error)}}
    except ValueError as error:
        return {"case": case, "error": {"type": "InputError", "message": str(error)}}


def main() -> None:
    engine = Engine(STORE)
    quick = quick_cases()
    cases = quick + (gate_cases(engine) if "--gate" in sys.argv else [])
    answers = [answer(engine, case) for case in cases]
    store = {
        "nodes": {r["label"]: r["n"] for r in engine._query("MATCH (n) RETURN labels(n)[0] AS label, count(*) AS n", {})},
        "relationships": {r["type"]: r["n"] for r in engine._query("MATCH ()-[r]->() RETURN type(r) AS type, count(*) AS n", {})},
        "claims_latest": engine._query("MATCH ()-[c:CLAIM {quarter: $q}]->() RETURN count(c) AS n", {"q": LATEST})[0]["n"],
    }
    OUT.write_text(json.dumps({"quick": len(quick), "answers": answers, "sums": sums(), "store": store}, allow_nan=False))
    print(f"{OUT.name}: {len(answers)} cases, {sum('error' in a for a in answers)} refusals or errors")
    chosen = [next(a for a in answers if a["case"] == case) for case in VERIFY]
    body = json.dumps(chosen, sort_keys=True, allow_nan=False)
    VERIFY_OUT.write_text(json.dumps({
        "fixture": hashlib.sha256(body.encode()).hexdigest(),
        "extract_sha256": engine.provenance()["extract_sha256"],
        "made_by": "web/test/expected.py, from the Python package",
        "answers": chosen,
    }, allow_nan=False))
    print(f"{VERIFY_OUT.name}: {len(chosen)} cases")


if __name__ == "__main__":
    main()

"""The answers the browser engine must reproduce, computed by the Python package on the shipped
store. Writes web/test/expected.json; `--gate` adds the broad sweep run before the front end ships.

    python web/test/expected.py [--gate]
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

from contagium import STORE, results
from contagium.engine import ChannelRefused, Engine

OUT = Path(__file__).with_name("expected.json")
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
    cases += [["standing", LATEST, code] for code in ("GB", "JP", "CN", "IN", "NL", "ZZ")]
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
    return cases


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


def answer(engine: Engine, case: list) -> dict:
    name, *args = case
    call = {
        "scenario": results.scenario,
        "chains": results.chains,
        "loops": results.loops,
        "stability": results.stability,
        "standing": results.standing,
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
    OUT.write_text(json.dumps({"quick": len(quick), "answers": answers}, allow_nan=False))
    print(f"{OUT.name}: {len(answers)} cases, {sum('error' in a for a in answers)} refusals or errors")


if __name__ == "__main__":
    main()

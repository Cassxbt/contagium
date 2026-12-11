"""The answers every interface gives: the CLI prints them and the MCP server returns them, so both
carry the same figures, coverage, reading notes and data source."""

from __future__ import annotations

from contagium.engine import Engine

SCENARIO_READING = [
    "Conditional model output for the stated haircut: not a forecast, probability or observed loss.",
    "The single-pass to reverberating range is model sensitivity, not a confidence interval.",
    "Severing a link is a counterfactual edge removal, not an executable hedge.",
    (
        "coverage lists what the network leaves out. Omitted claims are usually positive, so the "
        "totals usually understate exposure, but not always: published claims can be negative, "
        "and the interbank figure that stands in for an unpublished total can exceed it."
    ),
]
CHAIN_READING = (
    "Route scores are first-order shares along one path; they are not additive and can sum to "
    "more than the target's final distress."
)
STABILITY_READING = (
    "Radius of the full core network; a scenario runs on its own reduced network. Below 1 does "
    "not mean no system can fail under a large haircut. 0 means no loop of exposure among core "
    "systems, including a quarter with no core-to-core links at all."
)
DISTRESS_NOTE = "distress is the share of a system's equity lost"


def scenario(
    engine: Engine,
    quarter: str | None,
    epicenter: str,
    shock: float,
    sever: list | None = None,
    epicenter_fails: bool = False,
) -> dict:
    quarter = _quarter(engine, quarter)
    low, high = engine.band(quarter, epicenter, shock, sever, epicenter_fails)
    return {
        "quarter": quarter,
        "epicenter": low.epicenter,
        "shock": shock,
        "severed": [list(pair) for pair in low.severed],
        "epicenter_fails": epicenter_fails,
        "first_round_loss_usd_m": round(low.direct_usd_m, 1),
        "total_loss_usd_m": {
            "single_pass": round(low.total_usd_m, 1),
            "reverberating": round(high.total_usd_m, 1),
        },
        "rounds": {"single_pass": low.rounds, "reverberating": high.rounds},
        "systems": [
            {
                "code": code,
                "first_round": round(float(low.h0[i]), 5),
                "single_pass": round(float(low.h[i]), 5),
                "reverberating": round(float(high.h[i]), 5),
            }
            for i, code in enumerate(low.codes)
        ],
        "coverage": low.coverage,
        "note": DISTRESS_NOTE,
        "reading": SCENARIO_READING,
        "provenance": engine.provenance(),
    }


def chains(
    engine: Engine,
    quarter: str | None,
    epicenter: str,
    shock: float,
    target: str,
    sever: list | None = None,
    epicenter_fails: bool = False,
    limit: int = 10,
) -> dict:
    quarter = _quarter(engine, quarter)
    explained = engine.explain(quarter, epicenter, shock, target, sever, epicenter_fails, limit)
    return {
        "quarter": quarter,
        **explained,
        "reading": CHAIN_READING,
        "provenance": engine.provenance(),
    }


def network(
    engine: Engine, quarter: str | None, epicenter: str, epicenter_fails: bool = False
) -> dict:
    """What a scenario on this epicenter runs on: the systems, the claims the haircut applies to,
    the interbank links and the links no one published."""
    quarter = _quarter(engine, quarter)
    return {
        "quarter": quarter,
        **engine.network(quarter, epicenter, epicenter_fails),
        "provenance": engine.provenance(),
    }


def loops(engine: Engine, quarter: str | None, limit: int = 10) -> dict:
    quarter = _quarter(engine, quarter)
    return {
        "quarter": quarter,
        "loops": engine.cycles(quarter, limit),
        "provenance": engine.provenance(),
    }


def stability(engine: Engine, quarter: str | None = None) -> dict:
    if quarter is None:
        radius = {q: round(rho, 4) for q, rho in engine.stability_series().items()}
        return {
            "spectral_radius": radius,
            "reading": STABILITY_READING,
            "provenance": engine.provenance(),
        }
    quarter = _quarter(engine, quarter)
    return {
        "quarter": quarter,
        "spectral_radius": round(engine.stability(quarter), 4),
        "reading": STABILITY_READING,
        "provenance": engine.provenance(),
    }


def standing(engine: Engine, quarter: str | None, code: str) -> dict:
    quarter = _quarter(engine, quarter)
    row = engine.standing(quarter, code)
    if row is None:
        raise ValueError(f"unknown jurisdiction {code}")
    return {"quarter": quarter, **row, "provenance": engine.provenance()}


def _quarter(engine: Engine, quarter: object) -> str:
    """The quarter asked for, or the latest when none is given."""
    if quarter is None or quarter == "":
        return engine.latest_quarter()
    if not isinstance(quarter, str):
        raise ValueError("a quarter is given like '2026-Q2'")  # noqa: TRY004
    return quarter

"""A read-only MCP server over the Contagium store: raw Cypher plus the contagion engine."""

from __future__ import annotations

import asyncio
import json
import sys
from functools import cache

import relate
from mcp.server.fastmcp import FastMCP

from contagium import STORE
from contagium.engine import ChannelRefused, Engine

STATEMENT_SECONDS = 10.0
GRACE_SECONDS = 5.0

SCHEMA = """\
Contagium store: BIS consolidated banking statistics for domestic banks (all instruments,
maturities and currencies), USD millions, quarterly from 2005-Q1. Read-only.

Nodes
  (:Jurisdiction {code, name, reporter})
      code is the BIS two-letter area code (ISO 3166 alpha-2, plus a few retired codes such as
      AN, CS); reporter = reported these statistics in at least one quarter.
  (:Quarter {id, ordinal, latest, has_breakdown, core_systems})   id like '2026-Q2'
  (:Dataset {source, retrieved_utc, sha256, extract_sha256, observations, attribution})
      The BIS download the store was built from; cite it with any figure.

Relationships (direction is creditor -> debtor)
  (a)-[:CLAIM {quarter, usd_m}]->(b)
      Claims of banks headquartered in a for which b is the country of ultimate risk
      (guarantor basis, after risk transfers). No edge means BIS published nothing for the pair,
      not zero. usd_m is NULL when BIS published no total for the pair (often for
      confidentiality; the file carries no reason); banks_usd_m then holds the published
      interbank figure, if any. Values can be negative.
      Only the latest quarter (has_breakdown = true) carries the full breakdown: banks_usd_m,
      official_usd_m, nonbank_financial_usd_m, nonbank_private_usd_m (includes nonbank
      financial), immediate_usd_m (by residence of the immediate counterparty),
      net_risk_transfer_usd_m (inward minus outward; negative means claims on b's residents
      are guaranteed by parties elsewhere), guarantees_usd_m, commitments_usd_m.
  (a)-[:EXPOSURE {quarter, usd_m, w}]->(b)
      Interbank claims (guarantor basis) between core systems, every quarter they exist. For
      interbank claims before the latest quarter, use this edge. w = max(0, usd_m) / a's
      capital, capped at 1.
  (a)-[:MISSING_INTERBANK {quarter}]->(b)
      A core pair whose interbank figure BIS did not publish.
  (j)-[:STANDING {quarter, equity_usd_m, assets_usd_m, leverage, tier, refusal,
                  foreign_interbank_usd_m}]->(:Quarter)
      Exists only for quarters in which j reported. leverage = assets / capital.
      foreign_interbank_usd_m = interbank claims on all countries minus claims on j itself.
      tier is 'core' (can carry contagion) or 'refused', with refusal one of
      UNREPORTED_CAPITAL, ANOMALOUS_CAPITAL_SERIES, MISSING_INTERBANK_BREAKDOWN.
      No edge for a quarter means NON_REPORTER in that quarter: use OPTIONAL MATCH, or the
      standing tool.

Pitfalls
  - Filter `WHERE c.usd_m IS NOT NULL` before ORDER BY c.usd_m DESC: NULLs sort first.
  - The breakdown properties are NULL outside the latest quarter (banks_usd_m is set there
    only where the total is unpublished).
  - Figures are USD levels from one download of the data: a change between quarters mixes
    exchange-rate moves, revisions and coverage changes with real changes in exposure.
  - Bank capital is published only from 2013-Q4. Earlier quarters have claims but no core
    systems, so contagion there is refused, not zero.
  - Creditors are banking systems by nationality; claims are allocated to b as the country of
    ultimate risk.

Model contract
  - A node is a BIS reporting banking system by nationality, with its consolidated capital. An
    EXPOSURE edge is that system's guarantor-basis claims on banks in the debtor country, used
    as a proxy for its exposure to the debtor's banking system; it is not an observed bilateral
    loan between two consolidated bank groups.
  - The 60x leverage gate is this model's data-quality rule, not a BIS finding.
  - Scenario losses are conditional model outputs under a stated haircut: not forecasts,
    probabilities or observed losses. The single-pass to reverberating range is model
    sensitivity, not a confidence interval. Removing a link is a counterfactual, not an
    executable hedge.

Contagion is computed by the tools run_scenario and explain_chains (DebtRank, single-pass and
reverberating). Quote the band they return rather than computing contagion by hand, and report
what its `coverage` says the result leaves out.
"""

SCENARIO_READING = [
    "Conditional model output for the stated haircut: not a forecast, probability or observed loss.",
    "The single-pass to reverberating range is model sensitivity, not a confidence interval.",
    "Severing a link is a counterfactual edge removal, not an executable hedge.",
    (
        "coverage lists what the network leaves out; when complete is false the totals "
        "understate exposure by an unknown amount."
    ),
]
CHAIN_READING = (
    "Route scores are first-order shares along one path; they are not additive and can sum to "
    "more than the target's final distress."
)

mcp = FastMCP("contagium", instructions=SCHEMA)


@cache
def engine() -> Engine:
    return Engine(STORE)


@cache
def provenance() -> dict:
    dataset = engine().dataset()
    keys = ("source", "retrieved_utc", "extract_sha256", "attribution")
    return {key: dataset.get(key) for key in keys}


async def _answer(call) -> dict:
    """Run an engine call off the event loop with one error contract for every tool."""
    try:
        return await asyncio.to_thread(call)
    except ChannelRefused as error:
        return {"refused": error.refusal.value, "reason": str(error)}
    except (ValueError, FileNotFoundError, relate.Error) as error:
        return {"error": str(error)}


@mcp.tool()
def get_schema() -> str:
    """Describe the graph: labels, relationships, properties, units and pitfalls."""
    return SCHEMA


@mcp.tool()
async def read_cypher(query: str, params: dict | None = None) -> dict:
    """Run one read-only Cypher statement against the store. Returns at most 200 rows; a
    statement is stopped after 10 seconds."""
    worker = await asyncio.create_subprocess_exec(
        sys.executable,
        "-m",
        "contagium.cypher_worker",
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    request = json.dumps({"query": query, "params": params, "seconds": STATEMENT_SECONDS})
    try:
        out, err = await asyncio.wait_for(
            worker.communicate(request.encode()), STATEMENT_SECONDS + GRACE_SECONDS
        )
    except TimeoutError:
        worker.kill()
        await worker.wait()
        return {
            "error": f"stopped after {STATEMENT_SECONDS:.0f} s; anchor the match on a code "
            "or quarter, or add LIMIT"
        }
    if worker.returncode != 0:
        lines = err.decode(errors="replace").strip().splitlines()
        return {"error": lines[-1] if lines else "the query failed"}
    return json.loads(out)


@mcp.tool()
async def run_scenario(
    quarter: str,
    epicenter: str,
    shock: float,
    sever: list[list[str]] | None = None,
    epicenter_fails: bool = False,
) -> dict:
    """Haircut every core banking system's claims on the epicenter by `shock` (0 to 1] and
    propagate the losses through interbank exposure.

    Returns the single-pass (lower) and reverberating (upper) DebtRank band: equity lost in the
    first round and in total by systems outside the epicenter, plus each system's distress.
    `sever` lists [creditor, debtor] exposure links to ring-fence. With `epicenter_fails`, the
    epicenter's own banking system is set to full distress. `coverage` lists what the network
    leaves out: unpublished interbank links, creditors whose total claims are unpublished (their
    loss is a floor; immediate-basis figure given where published, latest quarter only),
    creditors with no claims published (counted as zero), and reporting systems that hold claims
    but are excluded, with the reason and, where their own capital is usable, their direct
    first-round loss, which is not propagated. A refusal is returned, with its reason, when the data cannot support the
    scenario.
    """

    def compute() -> dict:
        low, high = engine().band(quarter, epicenter, shock, sever, epicenter_fails)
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
            "note": "distress is the share of a system's equity lost",
            "reading": SCENARIO_READING,
            "provenance": provenance(),
        }

    return await _answer(compute)


@mcp.tool()
async def explain_chains(
    quarter: str,
    epicenter: str,
    shock: float,
    target: str,
    sever: list[list[str]] | None = None,
    epicenter_fails: bool = False,
    limit: int = 10,
) -> dict:
    """Name the routes by which a shock to the epicenter reaches the target's banks, strongest
    first (at most 50). Each chain's distress is the first-order share of the target's equity
    lost along it."""
    return await _answer(
        lambda: {
            **engine().explain(quarter, epicenter, shock, target, sever, epicenter_fails, limit),
            "reading": CHAIN_READING,
            "provenance": provenance(),
        }
    )


@mcp.tool()
async def exposure_loops(quarter: str, limit: int = 10) -> dict:
    """Three-way loops of interbank exposure, ranked by loop gain (the product of the weights),
    at most 50."""
    return await _answer(lambda: {"loops": engine().cycles(quarter, limit)})


@mcp.tool()
async def stability(quarter: str | None = None) -> dict:
    """Spectral radius of a quarter's core interbank exposure graph, read from the store and
    computed with numpy; omit the quarter for every quarter that has core systems. A scenario is
    refused when the radius of the network it runs on (epicenter removed, links ring-fenced)
    reaches 1."""
    if quarter is None:
        return await _answer(
            lambda: {
                "spectral_radius": {
                    q: round(rho, 4) for q, rho in engine().stability_series().items()
                }
            }
        )
    return await _answer(
        lambda: {
            "quarter": quarter,
            "spectral_radius": round(engine().stability(quarter), 4),
            "reading": "Radius of the full core network; a scenario runs on its own reduced "
            "network. Below 1 does not mean no system can fail under a large haircut.",
        }
    )


@mcp.tool()
async def standing(quarter: str, code: str) -> dict:
    """Whether a jurisdiction's banking system can carry contagion in a quarter, and why not."""

    def lookup() -> dict:
        row = engine().standing(quarter, code)
        if row is None:
            raise ValueError(f"unknown jurisdiction {code}")
        return row

    return await _answer(lookup)


def main() -> None:
    mcp.run()

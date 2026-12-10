"""A read-only MCP server over the Contagium store: raw Cypher plus the contagion engine."""

from __future__ import annotations

import relate
from mcp.server.fastmcp import FastMCP

from contagium import STORE
from contagium.engine import ChannelRefused, Engine

STATEMENT_SECONDS = 10.0
MAX_ROWS = 200

SCHEMA = """\
Contagium store: BIS consolidated banking statistics (domestic banks, all instruments,
maturities and currencies), USD millions, quarters 2005-Q1 to 2026-Q2. Read-only.

Nodes
  (:Jurisdiction {code, name, reporter})   code is ISO 3166 alpha-2; reporter = reported in any quarter
  (:Quarter {id, ordinal, latest, has_breakdown, core_systems})   id like '2026-Q2'

Relationships (direction is creditor -> debtor)
  (a)-[:CLAIM {quarter, usd_m}]->(b)
      Claims of banks headquartered in a on residents of b, ultimate-risk (guarantor) basis.
      usd_m is NULL when BIS treats the figure as confidential; banks_usd_m may then be set.
      Only the latest quarter (has_breakdown = true) also carries: banks_usd_m, official_usd_m,
      nonbank_financial_usd_m, nonbank_private_usd_m (includes nonbank financial),
      immediate_usd_m (immediate-counterparty basis), net_risk_transfer_usd_m (inward minus
      outward transfers; negative means claims on b's residents are guaranteed elsewhere),
      guarantees_usd_m, commitments_usd_m.
  (j)-[:STANDING {quarter, equity_usd_m, assets_usd_m, leverage, tier, refusal,
                  foreign_interbank_usd_m}]->(:Quarter)
      Exists only for quarters in which j reported. tier is 'core' (can carry contagion) or
      'refused'. refusal is one of UNREPORTED_CAPITAL, ANOMALOUS_CAPITAL_SERIES,
      MISSING_INTERBANK_BREAKDOWN. No STANDING edge means j did not report in that quarter.
  (a)-[:EXPOSURE {quarter, usd_m, w}]->(b)
      Interbank claims between core systems; w = usd_m / a's equity, capped at 1.
  (a)-[:MISSING_INTERBANK {quarter}]->(b)
      A core pair whose interbank figure BIS did not publish.

Pitfalls
  - Filter `WHERE c.usd_m IS NOT NULL` before ORDER BY c.usd_m DESC: NULLs sort first.
  - Breakdown properties exist only on the latest quarter; elsewhere they are NULL.
  - Use OPTIONAL MATCH for STANDING: non-reporters have no edge for that quarter.
  - Bank capital is published only from 2013-Q4. Earlier quarters have claims but no core
    systems, so contagion there is refused, not zero.
  - Counterparties are located in b (including foreign-owned banks there); creditors and
    their capital are by nationality.

Contagion is computed by the tools run_scenario and explain_chains (DebtRank, single-pass and
reverberating). Quote the band they return rather than computing contagion by hand.
"""

mcp = FastMCP("contagium", instructions=SCHEMA)
engine = Engine(STORE)


def _refused(error: ChannelRefused) -> dict:
    return {"refused": error.refusal.value, "reason": str(error)}


@mcp.tool()
def get_schema() -> str:
    """Describe the graph: labels, relationships, properties, units and pitfalls."""
    return SCHEMA


@mcp.tool()
def read_cypher(query: str, params: dict | None = None) -> dict:
    """Run a read-only Cypher query against the store. Returns at most 200 rows."""
    db = relate.connect(str(STORE), read_only=True)
    db.statement_timeout = STATEMENT_SECONDS
    try:
        rows = db.execute(query, params or {}).fetchall()
    except relate.Error as error:
        return {"error": str(error)}
    finally:
        db.close()
    return {"rows": [_plain(row) for row in rows[:MAX_ROWS]], "truncated": len(rows) > MAX_ROWS}


def _plain(value):
    """Nodes and relationships as their labels or type plus properties, at any depth."""
    if isinstance(value, dict):
        return {key: _plain(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_plain(item) for item in value]
    if hasattr(value, "to_dict"):
        record = value.to_dict()
        kind = {"labels": record["labels"]} if "labels" in record else {"type": record["type"]}
        return {**kind, "properties": record["properties"]}
    return value


@mcp.tool()
def run_scenario(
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
    epicenter's own banking system is set to full distress. A refusal is returned, with its
    reason, when the data cannot support the scenario.
    """
    try:
        low, high = engine.band(quarter, epicenter, shock, sever, epicenter_fails)
    except ChannelRefused as error:
        return _refused(error)
    return {
        "quarter": quarter,
        "epicenter": epicenter,
        "shock": shock,
        "severed": [list(pair) for pair in low.severed],
        "epicenter_fails": epicenter_fails,
        "first_round_loss_usd_m": round(low.direct_usd_m, 1),
        "total_loss_usd_m": {
            "single_pass": round(low.total_usd_m, 1),
            "reverberating": round(high.total_usd_m, 1),
        },
        "systems": [
            {
                "code": code,
                "first_round": round(float(low.h0[i]), 5),
                "single_pass": round(float(low.h[i]), 5),
                "reverberating": round(float(high.h[i]), 5),
            }
            for i, code in enumerate(low.codes)
        ],
        "note": "distress is the share of a system's equity lost",
    }


@mcp.tool()
def explain_chains(
    quarter: str,
    epicenter: str,
    shock: float,
    target: str,
    sever: list[list[str]] | None = None,
    epicenter_fails: bool = False,
    limit: int = 10,
) -> dict:
    """Name the routes by which a shock to the epicenter reaches the target's banks, strongest
    first. Each chain's distress is the first-order share of the target's equity lost along it.
    """
    try:
        chains = engine.chains(
            quarter, epicenter, shock, target, sever, epicenter_fails, min(limit, 50)
        )
    except ChannelRefused as error:
        return _refused(error)
    return {"chains": chains}


@mcp.tool()
def exposure_loops(quarter: str, limit: int = 10) -> dict:
    """Three-way loops of interbank exposure, ranked by loop gain (product of the weights)."""
    try:
        return {"loops": engine.cycles(quarter, min(limit, 50))}
    except ChannelRefused as error:
        return _refused(error)


@mcp.tool()
def stability(quarter: str) -> dict:
    """Spectral radius of the core interbank exposure graph; at 1 or above, losses can grow
    without bound and scenarios are refused."""
    try:
        return {"quarter": quarter, "spectral_radius": round(engine.stability(quarter), 4)}
    except ChannelRefused as error:
        return _refused(error)


@mcp.tool()
def standing(quarter: str, code: str) -> dict:
    """Whether a jurisdiction's banking system can carry contagion in a quarter, and why not."""
    row = engine.standing(quarter, code)
    return row if row else {"error": f"unknown jurisdiction {code}"}


def main() -> None:
    mcp.run()

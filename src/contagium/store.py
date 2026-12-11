"""Build the Relate store: banking systems, their quarterly standing, and who is exposed to whom.

Direction is creditor to debtor throughout: (GB)-[:EXPOSURE]->(FR) means banks headquartered
in the UK hold claims whose ultimate risk lies with banks in France, so French distress travels
back to GB.
"""

from __future__ import annotations

import json
from collections.abc import Iterable, Iterator
from itertools import islice
from pathlib import Path

import relate

from contagium.observations import ALL_COUNTRIES, Observations, is_country
from contagium.tiers import classify

TOTAL_CLAIMS = ("U", "C", "A")
INTERBANK = ("U", "C", "B")
# Breakdowns kept for the latest quarter only, as properties of that quarter's CLAIM edge.
LATEST_BREAKDOWN = {
    "banks_usd_m": ("U", "C", "B"),
    "official_usd_m": ("U", "C", "O"),
    "nonbank_financial_usd_m": ("U", "C", "F"),
    "nonbank_private_usd_m": ("U", "C", "R"),
    "immediate_usd_m": ("F", "C", "A"),
    "net_risk_transfer_usd_m": ("Q", "C", "A"),
    "guarantees_usd_m": ("U", "W", "A"),
    "commitments_usd_m": ("U", "X", "A"),
}
BATCH = 5_000
INDEXES = (
    "CREATE INDEX jurisdiction_code IF NOT EXISTS FOR (j:Jurisdiction) ON (j.code)",
    "CREATE INDEX quarter_id IF NOT EXISTS FOR (q:Quarter) ON (q.id)",
)
DATASET = "CREATE (d:Dataset) SET d = $source"
STATEMENTS = {
    "jurisdictions": """
UNWIND $rows AS r
CREATE (:Jurisdiction {code: r.code, name: r.name, reporter: r.reporter})
""",
    "quarters": """
UNWIND $rows AS r
CREATE (:Quarter {id: r.id, ordinal: r.ordinal, latest: r.latest,
                  has_breakdown: r.has_breakdown, core_systems: r.core_systems})
""",
    "standing": """
UNWIND $rows AS r
MATCH (j:Jurisdiction {code: r.code}), (q:Quarter {id: r.quarter})
CREATE (j)-[:STANDING {quarter: r.quarter, equity_usd_m: r.equity, assets_usd_m: r.assets,
                       leverage: r.leverage, tier: r.tier, refusal: r.refusal,
                       foreign_interbank_usd_m: r.foreign_interbank}]->(q)
""",
    "exposure": """
UNWIND $rows AS r
MATCH (a:Jurisdiction {code: r.a}), (b:Jurisdiction {code: r.b})
CREATE (a)-[:EXPOSURE {quarter: r.quarter, usd_m: r.usd_m, w: r.w}]->(b)
""",
    "missing": """
UNWIND $rows AS r
MATCH (a:Jurisdiction {code: r.a}), (b:Jurisdiction {code: r.b})
CREATE (a)-[:MISSING_INTERBANK {quarter: r.quarter}]->(b)
""",
    "claims": """
UNWIND $rows AS r
MATCH (a:Jurisdiction {code: r.a}), (b:Jurisdiction {code: r.b})
CREATE (a)-[c:CLAIM {quarter: r.quarter}]->(b)
SET c += r.props
""",
}


def _batches(rows: Iterable[dict], size: int = BATCH) -> Iterator[list[dict]]:
    it = iter(rows)
    while chunk := list(islice(it, size)):
        yield chunk


def _quarter_ordinal(quarter: str) -> int:
    year, q = quarter.split("-Q")
    return int(year) * 4 + int(q) - 1


def _cross_border(pairs: Iterable[tuple[str, str]]) -> Iterator[tuple[str, str]]:
    return ((a, b) for a, b in pairs if a != b and is_country(a) and is_country(b))


def plan(obs: Observations, names: dict[str, str]) -> dict[str, list[dict]]:
    """The rows each build statement receives, keyed by statement name in STATEMENTS order."""
    quarters = sorted(obs.quarters)
    latest = quarters[-1]

    quarter_rows, standing, exposure, missing, claims = [], [], [], [], []
    for q in quarters:
        tiers = classify(obs, q)
        interbank = obs.slice(q, INTERBANK)
        assets = obs.balance(q, "F")
        core = sorted(code for code, t in tiers.items() if t.propagates)
        quarter_rows.append(
            {
                "id": q,
                "ordinal": _quarter_ordinal(q),
                "latest": q == latest,
                "has_breakdown": q == latest,
                "core_systems": len(core),
            }
        )
        for code, tier in tiers.items():
            if tier.refusal is not None and tier.refusal.value == "NON_REPORTER":
                continue
            total = interbank.get((code, ALL_COUNTRIES))
            standing.append(
                {
                    "code": code,
                    "quarter": q,
                    "equity": tier.equity,
                    "assets": assets.get(code),
                    "leverage": tier.leverage,
                    "tier": "core" if tier.propagates else "refused",
                    "refusal": tier.refusal.value if tier.refusal else None,
                    # BIS world totals for domestic banks include claims on their own country;
                    # without the domestic figure the foreign part is unknown, not the total
                    "foreign_interbank": None
                    if total is None or (code, code) not in interbank
                    else total - interbank[(code, code)],
                }
            )
        for creditor in core:
            equity = tiers[creditor].equity
            for debtor in core:
                if creditor == debtor:
                    continue
                value = interbank.get((creditor, debtor))
                if value is None:
                    missing.append({"a": creditor, "b": debtor, "quarter": q})
                else:
                    w = min(1.0, max(0.0, value) / equity)
                    exposure.append(
                        {"a": creditor, "b": debtor, "quarter": q, "usd_m": value, "w": w}
                    )

        totals = obs.slice(q, TOTAL_CLAIMS)
        edges = {pair: {"usd_m": totals[pair]} for pair in _cross_border(totals)}
        # where the total is unpublished, keep the interbank figure to stand in for it
        for pair in _cross_border(interbank):
            if pair not in edges:
                edges[pair] = {"usd_m": None, "banks_usd_m": interbank[pair]}
        if q == latest:
            for prop, key in LATEST_BREAKDOWN.items():
                values = obs.slice(q, key)
                for pair in _cross_border(values):
                    edges.setdefault(pair, {"usd_m": None})[prop] = values[pair]
        claims.extend(
            {"a": a, "b": b, "quarter": q, "props": props} for (a, b), props in edges.items()
        )

    reporters = {r["code"] for r in standing}
    used = reporters | {c["a"] for c in claims} | {c["b"] for c in claims}
    jurisdictions = [
        {"code": c, "name": names.get(c, c), "reporter": c in reporters} for c in sorted(used)
    ]

    return {
        "jurisdictions": jurisdictions,
        "quarters": quarter_rows,
        "standing": standing,
        "exposure": exposure,
        "missing": missing,
        "claims": claims,
    }


def build(obs: Observations, names: dict[str, str], path: Path, source: dict | None = None) -> dict:
    rows = plan(obs, names)
    db = relate.connect(str(path))
    for index in INDEXES:
        db.execute(index)
    if source:
        db.execute(DATASET, {"source": source})
    for name, cypher in STATEMENTS.items():
        for chunk in _batches(rows[name]):
            db.execute(cypher, {"rows": chunk})
    db.close()
    return {name: len(rows[name]) for name in STATEMENTS}


def build_from_files(extract: Path, names_json: Path, out: Path) -> dict:
    if out.exists():
        out.unlink()
    obs = Observations.load(extract)
    names = json.loads(names_json.read_text())
    record = extract.parent / "SOURCE.json"
    source = json.loads(record.read_text()) if record.exists() else None
    return build(obs, names, out, source)

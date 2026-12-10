"""Build the Relate store: banking systems, their quarterly standing, and who is exposed to whom.

Direction is creditor to debtor throughout: (GB)-[:EXPOSURE]->(FR) means banks headquartered
in the UK hold claims on French banks, so French distress travels back along that edge to GB.
"""

from __future__ import annotations

import json
from collections.abc import Iterable, Iterator
from itertools import islice
from pathlib import Path

import relate

from contagium.observations import ALL_COUNTRIES, Observations, is_country
from contagium.tiers import classify

SECTORS = {
    "A": "all",
    "B": "banks",
    "O": "official",
    "F": "nonbank_financial",
    "R": "nonbank_private",
}
HISTORY_SLICES = [("U", "C", "A"), ("U", "C", "B")]
LATEST_ONLY_SLICES = [("U", "C", "O"), ("U", "C", "F"), ("U", "C", "R"), ("F", "C", "A")]
BATCH = 5_000


def _batches(rows: Iterable[dict], size: int = BATCH) -> Iterator[list[dict]]:
    it = iter(rows)
    while chunk := list(islice(it, size)):
        yield chunk


def _quarter_ordinal(quarter: str) -> int:
    year, q = quarter.split("-Q")
    return int(year) * 4 + int(q) - 1


def equity_quarters(obs: Observations) -> list[str]:
    return sorted(q for q in obs.quarters if obs.balance(q, "K"))


def build(obs: Observations, names: dict[str, str], path: Path) -> dict:
    quarters = equity_quarters(obs)
    latest = quarters[-1]
    db = relate.connect(str(path))
    run = db.execute

    run("CREATE INDEX jurisdiction_code IF NOT EXISTS FOR (j:Jurisdiction) ON (j.code)")
    run("CREATE INDEX quarter_id IF NOT EXISTS FOR (q:Quarter) ON (q.id)")

    reporters = set().union(*(obs.reporters(q) for q in quarters))
    codes = sorted({c for c in names if is_country(c)} | reporters)
    run(
        "UNWIND $rows AS r CREATE (:Jurisdiction {code: r.code, name: r.name, reporter: r.reporter})",
        {"rows": [{"code": c, "name": names.get(c, c), "reporter": c in reporters} for c in codes]},
    )
    run(
        "UNWIND $rows AS r CREATE (:Quarter {id: r.id, ordinal: r.ordinal, latest: r.latest})",
        {
            "rows": [
                {"id": q, "ordinal": _quarter_ordinal(q), "latest": q == latest} for q in quarters
            ]
        },
    )

    counts = {"quarters": len(quarters), "jurisdictions": len(codes)}
    standing, exposure, missing, claims = [], [], [], []
    for q in quarters:
        tiers = classify(obs, q)
        interbank = obs.slice(q, ("U", "C", "B"))
        totals = {rep: v for (rep, cp), v in interbank.items() if cp == ALL_COUNTRIES}
        core = sorted(code for code, t in tiers.items() if t.propagates)
        for code, tier in tiers.items():
            if tier.refusal is None or tier.refusal.value != "NON_REPORTER":
                standing.append(
                    {
                        "code": code,
                        "quarter": q,
                        "equity": tier.equity,
                        "leverage": tier.leverage,
                        "assets": obs.balance(q, "F").get(code),
                        "tier": "core" if tier.propagates else "refused",
                        "refusal": tier.refusal.value if tier.refusal else None,
                        "interbank_total": totals.get(code),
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
                    exposure.append(
                        {
                            "a": creditor,
                            "b": debtor,
                            "quarter": q,
                            "usd_m": value,
                            "w": min(1.0, value / equity),
                        }
                    )
        for key in HISTORY_SLICES + (LATEST_ONLY_SLICES if q == latest else []):
            for (rep, cp), value in obs.slice(q, key).items():
                if rep != cp and is_country(rep) and is_country(cp):
                    claims.append(
                        {
                            "a": rep,
                            "b": cp,
                            "quarter": q,
                            "usd_m": value,
                            "basis": "guarantor" if key[0] == "U" else "immediate",
                            "sector": SECTORS[key[2]],
                        }
                    )

    transfers = [
        {"a": rep, "b": cp, "quarter": latest, "usd_m": v}
        for (rep, cp), v in obs.slice(latest, ("Q", "C", "A")).items()
        if rep != cp and is_country(rep) and is_country(cp)
    ]

    statements = {
        "standing": (
            standing,
            """
            UNWIND $rows AS r
            MATCH (j:Jurisdiction {code: r.code}), (q:Quarter {id: r.quarter})
            CREATE (j)-[:STANDING {quarter: r.quarter, equity_usd_m: r.equity, assets_usd_m: r.assets,
                leverage: r.leverage, tier: r.tier, refusal: r.refusal,
                interbank_total_usd_m: r.interbank_total}]->(q)""",
        ),
        "exposure": (
            exposure,
            """
            UNWIND $rows AS r
            MATCH (a:Jurisdiction {code: r.a}), (b:Jurisdiction {code: r.b})
            CREATE (a)-[:EXPOSURE {quarter: r.quarter, usd_m: r.usd_m, w: r.w}]->(b)""",
        ),
        "missing": (
            missing,
            """
            UNWIND $rows AS r
            MATCH (a:Jurisdiction {code: r.a}), (b:Jurisdiction {code: r.b})
            CREATE (a)-[:MISSING_INTERBANK {quarter: r.quarter}]->(b)""",
        ),
        "claims": (
            claims,
            """
            UNWIND $rows AS r
            MATCH (a:Jurisdiction {code: r.a}), (b:Jurisdiction {code: r.b})
            CREATE (a)-[:CLAIM {quarter: r.quarter, basis: r.basis, sector: r.sector,
                usd_m: r.usd_m}]->(b)""",
        ),
        "risk_transfers": (
            transfers,
            """
            UNWIND $rows AS r
            MATCH (a:Jurisdiction {code: r.a}), (b:Jurisdiction {code: r.b})
            CREATE (a)-[:NET_RISK_TRANSFER {quarter: r.quarter, usd_m: r.usd_m}]->(b)""",
        ),
    }
    for name, (rows, cypher) in statements.items():
        for chunk in _batches(rows):
            run(cypher, {"rows": chunk})
        counts[name] = len(rows)
    db.close()
    return counts


def build_from_files(extract: Path, names_json: Path, out: Path) -> dict:
    if out.exists():
        out.unlink()
    obs = Observations.load(extract)
    names = json.loads(names_json.read_text())
    return build(obs, names, out)

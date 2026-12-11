"""Contagion computed by Relate: first-round losses, DebtRank rounds, named chains, what-ifs.

The store is only ever opened read-only, so it can sit behind a read-only MCP server while
scenarios run. Each scenario copies one quarter's core exposure graph into an in-memory Relate
database and runs the same Cypher there; severed links and distress never touch the file.
"""

from __future__ import annotations

import math
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
import relate

from contagium.oracle import spectral_radius
from contagium.tiers import Refusal

REVERBERATING = "reverberating"
SINGLE_PASS = "single_pass"
VARIANTS = (SINGLE_PASS, REVERBERATING)
TOLERANCE = 1e-12
MAX_ROUNDS = 10_000
MAX_LIMIT = 50

# The haircut is cast to a float: the browser's engine receives 1.0 as the integer 1, and its data
# keeps whole amounts as integers, so the division would otherwise truncate to 0.
# An unpublished all-sector total is replaced by the interbank figure, from the exposure edge for
# a core debtor and from the claim edge otherwise. That is a policy, not a bound: other sectors can
# be negative, so a bank figure can exceed the total it belongs to (GB on LV in 2026-Q2: 7 against
# 2). When the epicenter's banks fail, claims on them leave the haircut and arrive
# through the exposure edge at full distress instead, so nothing is counted twice. Otherwise the
# epicenter is the source of the shock and takes no part in the network.
FIRST_ROUND = """
MATCH (i:Jurisdiction)-[s:STANDING {quarter: $q, tier: 'core'}]->()
WHERE $fails OR i.code <> $x
OPTIONAL MATCH (i)-[c:CLAIM {quarter: $q}]->(:Jurisdiction {code: $x})
OPTIONAL MATCH (i)-[b:EXPOSURE {quarter: $q}]->(:Jurisdiction {code: $x})
WITH i, s, c, coalesce(b.usd_m, c.banks_usd_m, 0.0) AS reported_banks
WITH i, s, c, CASE WHEN reported_banks < 0.0 THEN 0.0 ELSE reported_banks END AS banks
WITH i, s, c, banks,
     coalesce(c.usd_m, banks) - CASE WHEN $fails THEN banks ELSE 0.0 END AS exposed
WITH i, s, c, banks, exposed, CASE WHEN i.code = $x THEN 1.0
                                   WHEN exposed <= 0.0 THEN 0.0
                                   ELSE toFloat($shock) * exposed / s.equity_usd_m END AS loss
RETURN i.code AS code, s.equity_usd_m AS equity, CASE WHEN loss > 1.0 THEN 1.0 ELSE loss END AS h0,
       c IS NOT NULL AND c.usd_m IS NULL AS total_unpublished, banks AS banks_usd_m,
       c.immediate_usd_m AS immediate_usd_m,
       CASE WHEN i.code = $x THEN null WHEN exposed <= 0.0 THEN 0.0 ELSE exposed END AS seed_usd_m
ORDER BY code
"""

ALL_EXPOSURES = """
MATCH (a:Jurisdiction)-[e:EXPOSURE]->(b:Jurisdiction)
RETURN e.quarter AS quarter, a.code AS a, b.code AS b, e.w AS w
"""

CORE_EXPOSURES = """
MATCH (a:Jurisdiction)-[e:EXPOSURE {quarter: $q}]->(b:Jurisdiction)
RETURN a.code AS a, b.code AS b, e.w AS w, e.usd_m AS usd_m
"""

SCRATCH_NODES = """
UNWIND $rows AS r
CREATE (:System {code: r.code, equity: r.equity, h0: r.h0, h: r.h0, h_prev: 0.0,
                 state: CASE WHEN r.h0 > 0 THEN 'D' ELSE 'U' END})
"""

SCRATCH_EDGES = """
UNWIND $rows AS r
MATCH (a:System {code: r.a}), (b:System {code: r.b})
CREATE (a)-[:EXPOSURE {w: r.w}]->(b)
"""

SEVER = """
MATCH (:System {code: $a})-[e:EXPOSURE]->(:System {code: $b})
DELETE e
"""

# Every system reads its neighbours' distress before any system writes, so a round is one
# synchronous step of the recursion and not a sequential sweep.
REVERBERATE = """
MATCH (i:System)
OPTIONAL MATCH (i)-[e:EXPOSURE]->(j:System)
WITH i, sum(CASE WHEN e IS NULL THEN 0.0 ELSE e.w * (j.h - j.h_prev) END) AS increment
WITH collect({node: i, increment: increment}) AS updates
UNWIND updates AS u
WITH u.node AS i, u.increment AS increment
SET i.h_prev = i.h, i.h = CASE WHEN i.h + increment > 1.0 THEN 1.0 ELSE i.h + increment END
RETURN max(abs(i.h - i.h_prev)) AS change
"""

SINGLE_PASS_SPREAD = """
MATCH (i:System)
OPTIONAL MATCH (i)-[e:EXPOSURE]->(j:System {state: 'D'})
WITH i, sum(CASE WHEN e IS NULL THEN 0.0 ELSE e.w * j.h END) AS increment
WITH collect({node: i, increment: increment}) AS updates
UNWIND updates AS u
WITH u.node AS i, u.increment AS increment
SET i.h_next = CASE WHEN i.h + increment > 1.0 THEN 1.0 ELSE i.h + increment END
"""

SINGLE_PASS_ADVANCE = """
MATCH (i:System)
WITH i, i.state AS before, i.h_next AS next, i.h_next - i.h AS delta
SET i.state = CASE WHEN before = 'D' THEN 'I' WHEN before = 'U' AND next > 0 THEN 'D' ELSE before END,
    i.h = next
RETURN count(CASE WHEN i.state = 'D' THEN 1 END) AS spreading, max(delta) AS change
"""

RESULT = """
MATCH (i:System)
RETURN i.code AS code, i.equity AS equity, i.h0 AS h0, i.h AS h ORDER BY code
"""

# A chain's weight is the first-order share of the target's distress that arrives along it:
# the product of exposure weights times the last system's own first-round hit. When the
# epicenter fails it is a node of the graph, and the last system's edge to it adds to that hit.
CHAINS = """
MATCH p = (t:System {code: $target})((:System)-[es:EXPOSURE]->(:System)){0,3}(m:System)
WHERE none(n IN nodes(p) WHERE n.code = $x)
  AND all(n IN nodes(p) WHERE single(k IN nodes(p) WHERE k = n))
OPTIONAL MATCH (m)-[last:EXPOSURE]->(:System {code: $x})
WITH p, es, m.h0 + coalesce(last.w, 0.0) AS hit
WITH [n IN nodes(p) | n.code] + [$x] AS chain, size(es) AS interbank_hops,
     reduce(acc = 1.0, e IN es | acc * e.w) * CASE WHEN hit > 1.0 THEN 1.0 ELSE hit END AS distress
WHERE distress > 0
RETURN chain, interbank_hops, distress ORDER BY distress DESC LIMIT $limit
"""

CYCLES = """
MATCH (a:Jurisdiction)-[e1:EXPOSURE {quarter: $q}]->(b:Jurisdiction)
      -[e2:EXPOSURE {quarter: $q}]->(c:Jurisdiction)-[e3:EXPOSURE {quarter: $q}]->(a)
WHERE a.code < b.code AND a.code < c.code
RETURN [a.code, b.code, c.code, a.code] AS cycle, e1.w * e2.w * e3.w AS loop_gain
ORDER BY loop_gain DESC LIMIT $limit
"""

# Everyone else who reports claims on the epicenter, so a result can say what it leaves out.
HOLDERS = """
MATCH (i:Jurisdiction)-[s:STANDING {quarter: $q}]->()
WHERE i.code <> $x
OPTIONAL MATCH (i)-[c:CLAIM {quarter: $q}]->(:Jurisdiction {code: $x})
RETURN i.code AS code, s.tier AS tier, s.refusal AS refusal, s.equity_usd_m AS equity,
       c IS NOT NULL AS has_claim, c.usd_m AS usd_m, c.banks_usd_m AS banks_usd_m,
       c.immediate_usd_m AS immediate_usd_m
ORDER BY code
"""

MISSING_LINKS = """
MATCH (a:Jurisdiction)-[:MISSING_INTERBANK {quarter: $q}]->(b:Jurisdiction)
WHERE a.code IN $codes AND b.code IN $codes
RETURN a.code AS creditor, b.code AS debtor ORDER BY creditor, debtor
"""

QUARTER = "MATCH (q:Quarter {id: $q}) RETURN q.core_systems AS core_systems"
NAMES = "MATCH (j:Jurisdiction) WHERE j.code IN $codes RETURN j.code AS code, j.name AS name"
CORE_QUARTERS = "MATCH (q:Quarter) WHERE q.core_systems > 0 RETURN q.id AS id ORDER BY q.ordinal"
DATASET = "MATCH (d:Dataset) RETURN properties(d) AS dataset"
LATEST_QUARTER = "MATCH (q:Quarter {latest: true}) RETURN q.id AS id"

STANDING = """
MATCH (j:Jurisdiction {code: $code})
OPTIONAL MATCH (j)-[s:STANDING {quarter: $q}]->()
RETURN j.code AS code, j.name AS name,
       CASE WHEN s IS NULL THEN 'refused' ELSE s.tier END AS tier,
       CASE WHEN s IS NULL THEN 'NON_REPORTER' ELSE s.refusal END AS refusal,
       s.equity_usd_m AS equity_usd_m, s.assets_usd_m AS assets_usd_m, s.leverage AS leverage
"""


class ChannelRefused(Exception):
    def __init__(self, refusal: Refusal, detail: str):
        super().__init__(f"{refusal.value}: {detail}")
        self.refusal = refusal


@dataclass
class Run:
    quarter: str
    epicenter: str
    shock: float
    codes: list[str]
    equity: np.ndarray
    h0: np.ndarray
    h: np.ndarray
    w: np.ndarray
    rounds: int
    severed: list[tuple[str, str]] = field(default_factory=list)
    epicenter_fails: bool = False
    coverage: dict = field(default_factory=dict)

    @property
    def _foreign(self) -> np.ndarray:
        return np.array([code != self.epicenter for code in self.codes])

    @property
    def direct_usd_m(self) -> float:
        """Equity lost in the first round by banking systems outside the epicenter."""
        return math.fsum((self.h0 * self.equity)[self._foreign])

    @property
    def total_usd_m(self) -> float:
        """Equity-weighted distress of systems outside the epicenter, first round included."""
        return math.fsum((self.h * self.equity)[self._foreign])

    def of(self, code: str) -> tuple[float, float]:
        i = self.codes.index(code)
        return float(self.h0[i]), float(self.h[i])


def _matrix(codes: list[str], edges: list[dict]) -> np.ndarray:
    index = {c: i for i, c in enumerate(codes)}
    w = np.zeros((len(codes), len(codes)))
    for e in edges:
        if e["a"] in index and e["b"] in index:
            w[index[e["a"]], index[e["b"]]] = e["w"]
    return w


# Inputs arrive as JSON from the MCP server and the browser, so each is checked for its JSON type
# here, and both engines refuse the same inputs with the same words. A wrong type is a ValueError
# like any other bad input: the CLI and MCP server report those, and a TypeError would escape.


def _code(value: object) -> str:
    if not isinstance(value, str):
        raise ValueError("a jurisdiction is given by its code, such as 'GB'")  # noqa: TRY004
    return value.upper()


def _check_shock(shock: object) -> None:
    if isinstance(shock, bool) or not isinstance(shock, int | float) or not 0.0 < shock <= 1.0:
        raise ValueError("shock is a haircut between 0 and 1")


def _check_fails(fails: object) -> None:
    if not isinstance(fails, bool):
        raise ValueError("epicenter_fails is true or false")  # noqa: TRY004


def _pairs(sever: object) -> list[tuple[str, str]]:
    malformed = ValueError("a ring-fence is a list of [creditor, debtor] pairs of codes")
    if sever is not None and not isinstance(sever, list | tuple):
        raise malformed
    pairs: list[tuple[str, str]] = []
    for pair in sever or []:
        if not isinstance(pair, list | tuple) or len(pair) != 2:
            raise malformed
        if not all(isinstance(code, str) for code in pair):
            raise malformed
        link = (pair[0].upper(), pair[1].upper())
        if link not in pairs:
            pairs.append(link)
    return pairs


def _check_limit(limit: int) -> None:
    if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= MAX_LIMIT:
        raise ValueError(f"limit must be a whole number from 1 to {MAX_LIMIT}")


def _fallbacks(seed: list[dict], epicenter: str) -> list[dict]:
    return [
        {
            "code": r["code"],
            "used": "interbank claims" if r["banks_usd_m"] > 0 else "nothing",
            "immediate_basis_usd_m": r["immediate_usd_m"],
        }
        for r in seed
        if r["total_unpublished"] and r["code"] != epicenter
    ]


def _published(holder: dict) -> str:
    if holder["usd_m"] is not None:
        return "total"
    if holder["banks_usd_m"] is not None:
        return "interbank only"
    if holder["immediate_usd_m"] is not None:
        return "immediate basis only"
    return "other items only"


def _direct_share(holder: dict, shock: float) -> float | None:
    """First-round loss on published claims for a system the network leaves out, where its own
    capital is usable; it is not propagated."""
    claims = holder["usd_m"]
    if holder["refusal"] != "MISSING_INTERBANK_BREAKDOWN" or claims is None or not holder["equity"]:
        return None
    return min(1.0, shock * max(0.0, claims) / holder["equity"])


def _coverage(
    seed: list[dict], holders: list[dict], missing: list[dict], epicenter: str, shock: float
) -> dict:
    modelled = {r["code"] for r in seed}
    excluded = [
        {
            "code": h["code"],
            "refusal": h["refusal"],
            "published": _published(h),
            "claims_usd_m": h["usd_m"] if h["usd_m"] is not None else h["banks_usd_m"],
            "immediate_basis_usd_m": h["immediate_usd_m"],
            "direct_share_not_propagated": _direct_share(h, shock),
        }
        for h in holders
        if h["tier"] != "core" and h["has_claim"]
    ]
    unpublished = sorted(h["code"] for h in holders if h["code"] in modelled and not h["has_claim"])
    fallbacks = _fallbacks(seed, epicenter)
    links = [[m["creditor"], m["debtor"]] for m in missing]
    return {
        "systems_modelled": sorted(modelled - {epicenter}),
        "missing_interbank_links": links,
        "totals_unpublished": fallbacks,
        "no_claims_published": unpublished,
        "excluded_holders": excluded,
        "complete": not (links or fallbacks or unpublished or excluded),
    }


class Engine:
    def __init__(self, path: Path):
        self.path = Path(path)
        if not self.path.exists():
            raise FileNotFoundError(f"no store at {self.path}; run `contagium build` first")

    def dataset(self) -> dict:
        """Where the store's data came from: source, retrieval time and hashes."""
        rows = self._query(DATASET, {})
        return rows[0]["dataset"] if rows else {}

    def provenance(self) -> dict:
        """The part of the dataset record every result cites."""
        dataset = self.dataset()
        keys = ("source", "retrieved_utc", "sha256", "extract_sha256", "attribution")
        return {key: dataset.get(key) for key in keys}

    def latest_quarter(self) -> str:
        return self._query(LATEST_QUARTER, {})[0]["id"]

    def _query(self, cypher: str, params: dict) -> list[dict]:
        db = relate.connect(str(self.path), read_only=True)
        try:
            return db.execute(cypher, params).fetchall()
        finally:
            db.close()

    def _quarter(self, quarter: str) -> int:
        rows = self._query(QUARTER, {"q": quarter})
        if not rows:
            raise ValueError(f"no BIS quarter {quarter} in the store")
        return rows[0]["core_systems"]

    def _require_core(self, quarter: str) -> None:
        if self._quarter(quarter) == 0:
            raise ChannelRefused(
                Refusal.UNREPORTED_CAPITAL,
                f"no reporting system published capital in {quarter}; "
                "the BIS capital series begins in 2013-Q4",
            )

    def _check_epicenter(self, quarter: str, epicenter: str, fails: object) -> None:
        _check_fails(fails)
        self._require_core(quarter)
        standing = self.standing(quarter, epicenter)
        if standing is None:
            raise ValueError(f"unknown jurisdiction {epicenter}")
        if fails and standing["tier"] != "core":
            raise ChannelRefused(
                Refusal(standing["refusal"]),
                f"{epicenter}'s banking system cannot be failed in {quarter}",
            )

    def network(self, quarter: str, epicenter: str, epicenter_fails: bool = False) -> dict:
        """What a scenario on this epicenter runs on, for drawing it: each system with its equity
        and the claims the haircut applies to, the interbank links with their amounts, and the
        links no one published."""
        epicenter = _code(epicenter)
        self._check_epicenter(quarter, epicenter, epicenter_fails)
        # the haircut only scales h0, which is not read here
        params = {"q": quarter, "x": epicenter, "shock": 1.0, "fails": epicenter_fails}
        seed = self._query(FIRST_ROUND, params)
        codes = [r["code"] for r in seed]
        names = {r["code"]: r["name"] for r in self._query(NAMES, {"codes": codes})}
        links = sorted(
            (
                e
                for e in self._query(CORE_EXPOSURES, {"q": quarter})
                if e["a"] in codes and e["b"] in codes
            ),
            key=lambda e: (e["a"], e["b"]),
        )
        missing = self._query(MISSING_LINKS, {"q": quarter, "codes": codes})
        return {
            "epicenter": epicenter,
            "epicenter_fails": epicenter_fails,
            "systems": [
                {
                    "code": r["code"],
                    "name": names[r["code"]],
                    "equity_usd_m": r["equity"],
                    "seed_usd_m": r["seed_usd_m"],
                }
                for r in seed
            ],
            "links": [
                {"creditor": e["a"], "debtor": e["b"], "usd_m": e["usd_m"], "w": e["w"]}
                for e in links
            ],
            "unpublished_links": [[m["creditor"], m["debtor"]] for m in missing],
        }

    @contextmanager
    def _scenario(
        self,
        quarter: str,
        epicenter: str,
        shock: float,
        sever: list[tuple[str, str]],
        fails: bool,
    ) -> Iterator[tuple[relate.Connection, dict, np.ndarray]]:
        """One quarter's core exposure graph in memory, seeded with first-round distress."""
        _check_shock(shock)
        self._check_epicenter(quarter, epicenter, fails)
        seed = self._query(
            FIRST_ROUND, {"q": quarter, "x": epicenter, "shock": shock, "fails": fails}
        )
        codes = [r["code"] for r in seed]
        edges = [
            e
            for e in self._query(CORE_EXPOSURES, {"q": quarter})
            if e["a"] in codes and e["b"] in codes
        ]
        present = {(e["a"], e["b"]) for e in edges}
        for pair in sever:
            if pair not in present:
                raise ValueError(f"no exposure from {pair[0]} to {pair[1]} in {quarter}")
        w = _matrix(codes, [e for e in edges if (e["a"], e["b"]) not in sever])
        rho = spectral_radius(w)
        # written so that a radius that is not a number is refused too
        if not rho < 1.0:
            raise ChannelRefused(
                Refusal.UNSTABLE_CHANNEL, f"spectral radius {rho:.3f} in {quarter}"
            )
        db = relate.connect(":memory:")
        try:
            db.execute(SCRATCH_NODES, {"rows": seed})
            db.execute(SCRATCH_EDGES, {"rows": edges})
            for a, b in sever:
                db.execute(SEVER, {"a": a, "b": b})
            coverage = _coverage(
                seed,
                self._query(HOLDERS, {"q": quarter, "x": epicenter}),
                self._query(MISSING_LINKS, {"q": quarter, "codes": codes}),
                epicenter,
                shock,
            )
            yield db, coverage, w
        finally:
            db.close()

    def run(
        self,
        quarter: str,
        epicenter: str,
        shock: float,
        sever: list[tuple[str, str]] | None = None,
        variant: str = REVERBERATING,
        epicenter_fails: bool = False,
    ) -> Run:
        if variant not in VARIANTS:
            raise ValueError(f"variant must be one of {VARIANTS}")
        epicenter, sever = _code(epicenter), _pairs(sever)
        with self._scenario(quarter, epicenter, shock, sever, epicenter_fails) as (db, coverage, w):
            rounds = 1
            for _ in range(MAX_ROUNDS):
                if variant == REVERBERATING:
                    if db.execute(REVERBERATE).fetchall()[0]["change"] < TOLERANCE:
                        break
                    rounds += 1
                else:
                    db.execute(SINGLE_PASS_SPREAD)
                    step = db.execute(SINGLE_PASS_ADVANCE).fetchall()[0]
                    rounds += step["change"] > 0
                    if step["spreading"] == 0:
                        break
            else:
                raise RuntimeError(f"distress did not settle within {MAX_ROUNDS} rounds")
            rows = db.execute(RESULT).fetchall()

        return Run(
            quarter,
            epicenter,
            shock,
            codes=[r["code"] for r in rows],
            equity=np.array([r["equity"] for r in rows]),
            h0=np.array([r["h0"] for r in rows]),
            h=np.array([r["h"] for r in rows]),
            w=w,
            rounds=rounds,
            severed=sever,
            epicenter_fails=epicenter_fails,
            coverage=coverage,
        )

    def band(
        self,
        quarter: str,
        epicenter: str,
        shock: float,
        sever: list[tuple[str, str]] | None = None,
        epicenter_fails: bool = False,
    ) -> tuple[Run, Run]:
        """Single-pass (lower) and reverberating (upper) runs of the same scenario."""
        return (
            self.run(quarter, epicenter, shock, sever, SINGLE_PASS, epicenter_fails),
            self.run(quarter, epicenter, shock, sever, REVERBERATING, epicenter_fails),
        )

    def explain(
        self,
        quarter: str,
        epicenter: str,
        shock: float,
        target: str,
        sever: list[tuple[str, str]] | None = None,
        epicenter_fails: bool = False,
        limit: int = 10,
    ) -> dict:
        """Simple routes from the target to the epicenter, strongest first, epicenter avoided,
        with the scenario's coverage."""
        epicenter, target = _code(epicenter), _code(target)
        _check_limit(limit)
        if target == epicenter:
            raise ValueError("the target must differ from the epicenter")
        self._require_core(quarter)
        standing = self.standing(quarter, target)
        if standing is None:
            raise ValueError(f"unknown jurisdiction {target}")
        if standing["tier"] != "core":
            raise ChannelRefused(
                Refusal(standing["refusal"]), f"{target} does not propagate in {quarter}"
            )
        scenario = self._scenario(quarter, epicenter, shock, _pairs(sever), epicenter_fails)
        with scenario as (db, coverage, _):
            params = {"target": target, "x": epicenter, "limit": limit}
            return {"chains": db.execute(CHAINS, params).fetchall(), "coverage": coverage}

    def chains(
        self,
        quarter: str,
        epicenter: str,
        shock: float,
        target: str,
        sever: list[tuple[str, str]] | None = None,
        epicenter_fails: bool = False,
        limit: int = 10,
    ) -> list[dict]:
        return self.explain(quarter, epicenter, shock, target, sever, epicenter_fails, limit)[
            "chains"
        ]

    def cycles(self, quarter: str, limit: int = 10) -> list[dict]:
        """Three-way loops of exposure, ranked by the product of their weights."""
        _check_limit(limit)
        self._require_core(quarter)
        return self._query(CYCLES, {"q": quarter, "limit": limit})

    def exposure_matrix(self, quarter: str) -> tuple[list[str], np.ndarray]:
        self._require_core(quarter)
        edges = self._query(CORE_EXPOSURES, {"q": quarter})
        codes = sorted({e["a"] for e in edges} | {e["b"] for e in edges})
        return codes, _matrix(codes, edges)

    def stability(self, quarter: str) -> float:
        return spectral_radius(self.exposure_matrix(quarter)[1])

    def stability_series(self) -> dict[str, float]:
        """Spectral radius for every quarter that has core systems, in time order."""
        by_quarter: dict[str, list[dict]] = {r["id"]: [] for r in self._query(CORE_QUARTERS, {})}
        for edge in self._query(ALL_EXPOSURES, {}):
            by_quarter[edge["quarter"]].append(edge)
        series = {}
        for quarter, edges in by_quarter.items():
            codes = sorted({e["a"] for e in edges} | {e["b"] for e in edges})
            series[quarter] = spectral_radius(_matrix(codes, edges)) if edges else 0.0
        return series

    def standing(self, quarter: str, code: str) -> dict | None:
        self._quarter(quarter)
        rows = self._query(STANDING, {"q": quarter, "code": _code(code)})
        return rows[0] if rows else None

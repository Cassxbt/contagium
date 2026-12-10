"""Contagion computed by Relate: first-round losses, DebtRank rounds, named chains, what-ifs.

Every run that writes scratch state (distress per system, a severed exposure) happens inside
one transaction that is rolled back, so the store on disk never changes.
"""

from __future__ import annotations

from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
import relate

from contagium.oracle import spectral_radius
from contagium.tiers import Refusal

REVERBERATING = "reverberating"
SINGLE_PASS = "single_pass"
TOLERANCE = 1e-12
MAX_ROUNDS = 10_000

# When the epicenter's own banks are assumed to fail, claims on them leave the haircut and
# arrive instead through the exposure edge at full distress, so they are not counted twice.
FIRST_ROUND = """
MATCH (i:Jurisdiction)-[s:STANDING {quarter: $q, tier: 'core'}]->()
OPTIONAL MATCH (i)-[c:CLAIM {quarter: $q, basis: 'guarantor', sector: 'all'}]->(:Jurisdiction {code: $x})
OPTIONAL MATCH (i)-[b:CLAIM {quarter: $q, basis: 'guarantor', sector: 'banks'}]->(:Jurisdiction {code: $x})
WITH i, s,
     CASE WHEN c IS NULL THEN 0.0 ELSE c.usd_m END
       - CASE WHEN $fails AND b IS NOT NULL THEN b.usd_m ELSE 0.0 END AS exposed
WITH i, s, CASE WHEN $fails AND i.code = $x THEN 1.0 ELSE $shock * exposed / s.equity_usd_m END AS loss
RETURN i.code AS code, s.equity_usd_m AS equity, CASE WHEN loss > 1.0 THEN 1.0 ELSE loss END AS h0
ORDER BY code
"""

SEED = """
UNWIND $rows AS r
MATCH (i:Jurisdiction {code: r.code})
SET i.h = r.h0, i.h_prev = 0.0, i.h0 = r.h0, i.equity = r.equity,
    i.state = CASE WHEN r.h0 > 0 THEN 'D' ELSE 'U' END
"""

REVERBERATE = """
MATCH (i:Jurisdiction) WHERE i.h IS NOT NULL
OPTIONAL MATCH (i)-[e:EXPOSURE {quarter: $q}]->(j:Jurisdiction)
WITH i, sum(CASE WHEN e IS NULL THEN 0.0 ELSE e.w * (j.h - j.h_prev) END) AS increment
WITH collect({node: i, increment: increment}) AS updates
UNWIND updates AS u
WITH u.node AS i, u.increment AS increment
SET i.h_prev = i.h, i.h = CASE WHEN i.h + increment > 1.0 THEN 1.0 ELSE i.h + increment END
RETURN max(abs(i.h - i.h_prev)) AS change
"""

SINGLE_PASS_SPREAD = """
MATCH (i:Jurisdiction) WHERE i.h IS NOT NULL
OPTIONAL MATCH (i)-[e:EXPOSURE {quarter: $q}]->(j:Jurisdiction {state: 'D'})
WITH i, sum(CASE WHEN e IS NULL THEN 0.0 ELSE e.w * j.h END) AS increment
WITH collect({node: i, increment: increment}) AS updates
UNWIND updates AS u
WITH u.node AS i, u.increment AS increment
SET i.h_next = CASE WHEN i.h + increment > 1.0 THEN 1.0 ELSE i.h + increment END
"""

SINGLE_PASS_ADVANCE = """
MATCH (i:Jurisdiction) WHERE i.h IS NOT NULL
WITH i, i.state AS before, i.h_next AS next
SET i.state = CASE WHEN before = 'D' THEN 'I' WHEN before = 'U' AND next > 0 THEN 'D' ELSE before END,
    i.h = next
RETURN count(CASE WHEN i.state = 'D' THEN 1 END) AS spreading
"""

RESULT = """
MATCH (i:Jurisdiction) WHERE i.h IS NOT NULL
RETURN i.code AS code, i.equity AS equity, i.h0 AS h0, i.h AS h ORDER BY code
"""

CHAINS = """
MATCH p = (t:Jurisdiction {code: $target})((a)-[es:EXPOSURE WHERE es.quarter = $q]->(b)){0,3}(m:Jurisdiction)
WHERE m.code <> $x
MATCH (m)-[c:CLAIM {quarter: $q, basis: 'guarantor', sector: 'all'}]->(:Jurisdiction {code: $x})
MATCH (m)-[s:STANDING {quarter: $q, tier: 'core'}]->()
WITH p, es, $shock * c.usd_m / s.equity_usd_m AS loss
WITH [n IN nodes(p) | n.code] + [$x] AS chain, size(es) AS hops,
     reduce(acc = 1.0, e IN es | acc * e.w) * CASE WHEN loss > 1.0 THEN 1.0 ELSE loss END AS distress
RETURN chain, hops, distress ORDER BY distress DESC LIMIT $limit
"""

SEVER = """
MATCH (:Jurisdiction {code: $a})-[e:EXPOSURE {quarter: $q}]->(:Jurisdiction {code: $b})
DELETE e
RETURN count(*) AS severed
"""

EXPOSURES = """
MATCH (a:Jurisdiction)-[e:EXPOSURE {quarter: $q}]->(b:Jurisdiction)
RETURN a.code AS a, b.code AS b, e.w AS w
"""

STANDING = """
MATCH (j:Jurisdiction {code: $code})
OPTIONAL MATCH (j)-[s:STANDING {quarter: $q}]->()
RETURN j.reporter AS reporter, s.tier AS tier, s.refusal AS refusal, s.leverage AS leverage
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
    rounds: int
    severed: list[tuple[str, str]] = field(default_factory=list)
    epicenter_fails: bool = False

    @property
    def _foreign(self) -> np.ndarray:
        return np.array([code != self.epicenter for code in self.codes])

    @property
    def direct_usd_m(self) -> float:
        """Equity lost in the first round by banking systems outside the epicenter."""
        return float((self.h0 * self.equity)[self._foreign].sum())

    @property
    def total_usd_m(self) -> float:
        """Equity-weighted distress of systems outside the epicenter, first round included."""
        return float((self.h * self.equity)[self._foreign].sum())

    def of(self, code: str) -> tuple[float, float]:
        i = self.codes.index(code)
        return float(self.h0[i]), float(self.h[i])


class Engine:
    def __init__(self, path: Path):
        self.path = Path(path)

    @contextmanager
    def _scratch(self):
        """A writable connection whose only transaction is always rolled back."""
        db = relate.connect(str(self.path))
        db.autocommit = False
        try:
            yield db
        finally:
            db.rollback()
            db.close()

    def _read(self):
        return relate.connect(str(self.path), read_only=True)

    def run(
        self,
        quarter: str,
        epicenter: str,
        shock: float,
        sever: list[tuple[str, str]] | None = None,
        variant: str = REVERBERATING,
        epicenter_fails: bool = False,
    ) -> Run:
        sever = sever or []
        codes, w = self.exposure_matrix(quarter)
        rho = spectral_radius(w)
        if rho >= 1.0:
            raise ChannelRefused(
                Refusal.UNSTABLE_CHANNEL, f"spectral radius {rho:.3f} in {quarter}"
            )
        if epicenter_fails and epicenter not in codes:
            raise ValueError(f"{epicenter} has no propagating banking system in {quarter}")
        with self._scratch() as db:
            for a, b in sever:
                db.execute(SEVER, {"q": quarter, "a": a, "b": b})
            seed = db.execute(
                FIRST_ROUND,
                {
                    "q": quarter,
                    "x": epicenter,
                    "shock": shock,
                    "fails": epicenter_fails,
                },
            ).fetchall()
            db.execute(SEED, {"rows": seed})
            rounds = 1
            while rounds < MAX_ROUNDS:
                if variant == REVERBERATING:
                    change = db.execute(REVERBERATE, {"q": quarter}).fetchall()[0]["change"]
                    if change < TOLERANCE:
                        break
                else:
                    db.execute(SINGLE_PASS_SPREAD, {"q": quarter})
                    spreading = db.execute(SINGLE_PASS_ADVANCE).fetchall()[0]["spreading"]
                    if spreading == 0:
                        break
                rounds += 1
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
            rounds=rounds,
            severed=sever,
            epicenter_fails=epicenter_fails,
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

    def chains(
        self, quarter: str, epicenter: str, shock: float, target: str, limit: int = 10
    ) -> list[dict]:
        db = self._read()
        try:
            return db.execute(
                CHAINS,
                {
                    "q": quarter,
                    "x": epicenter,
                    "shock": shock,
                    "target": target,
                    "limit": limit,
                },
            ).fetchall()
        finally:
            db.close()

    def exposure_matrix(self, quarter: str) -> tuple[list[str], np.ndarray]:
        db = self._read()
        try:
            edges = db.execute(EXPOSURES, {"q": quarter}).fetchall()
        finally:
            db.close()
        codes = sorted({e["a"] for e in edges} | {e["b"] for e in edges})
        index = {c: i for i, c in enumerate(codes)}
        w = np.zeros((len(codes), len(codes)))
        for e in edges:
            w[index[e["a"]], index[e["b"]]] = e["w"]
        return codes, w

    def stability(self, quarter: str) -> float:
        return spectral_radius(self.exposure_matrix(quarter)[1])

    def standing(self, quarter: str, code: str) -> dict | None:
        db = self._read()
        try:
            rows = db.execute(STANDING, {"q": quarter, "code": code}).fetchall()
        finally:
            db.close()
        return rows[0] if rows else None

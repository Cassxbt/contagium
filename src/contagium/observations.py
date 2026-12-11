"""In-memory view of the BIS extract, keyed by quarter and slice."""

from __future__ import annotations

import csv
import gzip
import re
from collections import defaultdict
from pathlib import Path

Slice = tuple[str, str, str]  # basis, position, counterparty sector
Pair = tuple[str, str]  # reporter, counterparty

ALL_COUNTRIES = "5J"
_COUNTRY = re.compile(r"^[A-Z]{2}$")
# Two-letter BIS area codes that are aggregates, not jurisdictions.
AGGREGATES = frozenset({"EU", "XM", "XW"})


def is_country(code: str) -> bool:
    return bool(_COUNTRY.match(code)) and code not in AGGREGATES


class Observations:
    def __init__(self) -> None:
        self._data: dict[tuple[str, Slice], dict[Pair, float]] = defaultdict(dict)
        self.quarters: set[str] = set()

    def add(self, quarter, reporter, basis, position, sector, counterparty, value) -> None:
        self._data[(quarter, (basis, position, sector))][(reporter, counterparty)] = float(value)
        self.quarters.add(quarter)

    def slice(self, quarter: str, key: Slice) -> dict[Pair, float]:
        return self._data.get((quarter, key), {})

    def balance(self, quarter: str, position: str) -> dict[str, float]:
        """Reporter-level balance-sheet totals: K is capital/equity, F is total assets."""
        rows = self.slice(quarter, ("F", position, "A"))
        return {
            rep: v
            for (rep, cp), v in rows.items()
            if cp == ALL_COUNTRIES and v > 0 and is_country(rep)
        }

    def reporters(self, quarter: str) -> set[str]:
        return {
            rep
            for (q, _), rows in self._data.items()
            if q == quarter
            for rep, _ in rows
            if is_country(rep)
        }

    def counterparties(self, quarter: str) -> set[str]:
        return {
            cp
            for (q, _), rows in self._data.items()
            if q == quarter
            for _, cp in rows
            if is_country(cp)
        }

    @classmethod
    def load(cls, path: Path) -> Observations:
        obs = cls()
        with gzip.open(path, "rt", newline="") as handle:
            for r in csv.DictReader(handle):
                obs.add(
                    r["quarter"],
                    r["reporter"],
                    r["basis"],
                    r["position"],
                    r["sector"],
                    r["counterparty"],
                    r["usd_m"],
                )
        return obs

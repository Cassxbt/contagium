"""Which banking systems may carry contagion in a quarter, and why the others are refused."""

from __future__ import annotations

from dataclasses import dataclass
from enum import Enum

from contagium.observations import Observations

# From 2013-Q4 to 2026-Q2 every reporter except India sits between 6.6x and 22.6x total
# assets over capital; India's series runs from 188x to 442x, which would inflate its
# exposure weights by an order of magnitude. Any gate between those ranges classifies alike.
MAX_LEVERAGE = 60.0

INTERBANK = ("U", "C", "B")


class Refusal(str, Enum):
    """Why a jurisdiction or a channel is refused instead of computed.

    UNREPORTED_CAPITAL covers a missing capital figure and a missing total-assets figure,
    since either one leaves the leverage check unverifiable. UNSTABLE_CHANNEL is raised by
    the engine when an exposure graph's spectral radius reaches 1.
    """

    NON_REPORTER = "NON_REPORTER"
    UNREPORTED_CAPITAL = "UNREPORTED_CAPITAL"
    ANOMALOUS_CAPITAL_SERIES = "ANOMALOUS_CAPITAL_SERIES"
    MISSING_INTERBANK_BREAKDOWN = "MISSING_INTERBANK_BREAKDOWN"
    UNSTABLE_CHANNEL = "UNSTABLE_CHANNEL"


@dataclass(frozen=True)
class Tier:
    refusal: Refusal | None
    equity: float | None = None
    leverage: float | None = None

    @property
    def propagates(self) -> bool:
        return self.refusal is None

    @classmethod
    def core(cls, equity: float | None = None, leverage: float | None = None) -> Tier:
        return cls(None, equity, leverage)


def classify(obs: Observations, quarter: str) -> dict[str, Tier]:
    reporters = obs.reporters(quarter)
    equity = obs.balance(quarter, "K")
    assets = obs.balance(quarter, "F")
    interbank = obs.slice(quarter, INTERBANK)
    reports_interbank = {
        rep for (rep, cp), value in interbank.items() if cp in reporters and cp != rep and value > 0
    }

    tiers: dict[str, Tier] = {}
    for rep in sorted(reporters):
        eq = equity.get(rep)
        leverage = assets[rep] / eq if eq and rep in assets else None
        if leverage is None:
            tiers[rep] = Tier(Refusal.UNREPORTED_CAPITAL, eq)
        elif leverage > MAX_LEVERAGE:
            tiers[rep] = Tier(Refusal.ANOMALOUS_CAPITAL_SERIES, eq, leverage)
        elif rep not in reports_interbank:
            tiers[rep] = Tier(Refusal.MISSING_INTERBANK_BREAKDOWN, eq, leverage)
        else:
            tiers[rep] = Tier.core(eq, leverage)

    for cp in sorted(obs.counterparties(quarter) - reporters):
        tiers[cp] = Tier(Refusal.NON_REPORTER)
    return tiers

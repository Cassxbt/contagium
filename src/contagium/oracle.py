"""Reference DebtRank in numpy, used to check the Cypher engine and the README numbers.

w[i, j] is the share of system i's equity lent to system j, capped at 1. Two published
variants bound the answer:

- single pass (Battiston et al., 2012): a distressed system passes its distress on once,
  then goes inactive, so losses stop at the first cycle;
- reverberating (Bardoscia et al., 2015): every new increment of distress keeps
  travelling, including around cycles, until it dies out or hits the cap of 1.
"""

from __future__ import annotations

import numpy as np

UNDISTRESSED, DISTRESSED, INACTIVE = 0, 1, 2


def debtrank(w: np.ndarray, h0: np.ndarray, max_rounds: int = 1000) -> tuple[np.ndarray, int]:
    """Return final distress per system and the number of rounds with any change."""
    h = np.clip(h0.astype(float), 0.0, 1.0)
    state = np.where(h > 0, DISTRESSED, UNDISTRESSED)
    rounds = 1
    for _ in range(max_rounds):
        spreading = state == DISTRESSED
        if not spreading.any():
            break
        increment = w[:, spreading] @ h[spreading]
        state[spreading] = INACTIVE
        h_next = np.minimum(1.0, h + increment)
        newly = (state == UNDISTRESSED) & (h_next > 0)
        state[newly] = DISTRESSED
        if not np.allclose(h_next, h):
            rounds += 1
        h = h_next
    return h, rounds


def debtrank_reverberating(
    w: np.ndarray, h0: np.ndarray, tol: float = 1e-12, max_rounds: int = 10_000
) -> tuple[np.ndarray, int]:
    """Return final distress per system and the number of rounds until increments vanish."""
    h_prev = np.zeros_like(h0, dtype=float)
    h = np.clip(h0.astype(float), 0.0, 1.0)
    rounds = 1
    while rounds < max_rounds:
        h_next = np.minimum(1.0, h + w @ (h - h_prev))
        if np.max(np.abs(h_next - h)) < tol:
            break
        h_prev, h = h, h_next
        rounds += 1
    else:
        raise RuntimeError(f"distress did not settle within {max_rounds} rounds")
    return h, rounds


def linear_bound(w: np.ndarray, h0: np.ndarray) -> np.ndarray:
    """Distress if every system kept re-spreading without a cap; defined only below a spectral radius of 1."""
    if spectral_radius(w) >= 1.0:
        raise ValueError("the linear bound diverges at a spectral radius of 1 or more")
    return np.linalg.solve(np.eye(len(h0)) - w, h0)


def spectral_radius(w: np.ndarray) -> float:
    return float(max(abs(np.linalg.eigvals(w)))) if len(w) else 0.0

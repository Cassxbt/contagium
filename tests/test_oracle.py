import numpy as np
import pytest

from contagium.oracle import debtrank, debtrank_reverberating, linear_bound


def test_chain_propagates_hop_by_hop():
    # A lends 50 to B, B lends 50 to C; equity 100 each. C loses 60 on the shock.
    w = np.array(
        [
            [0.0, 0.5, 0.0],
            [0.0, 0.0, 0.5],
            [0.0, 0.0, 0.0],
        ]
    )
    h, rounds = debtrank(w, np.array([0.0, 0.0, 0.6]))
    assert h == pytest.approx([0.15, 0.3, 0.6])
    assert rounds == 3


def test_each_system_passes_on_distress_once():
    # Mutual exposure: A's later gain does not travel back to B, unlike the linear solve.
    w = np.array([[0.0, 0.5], [0.5, 0.0]])
    h, _ = debtrank(w, np.array([0.6, 0.0]))
    assert h == pytest.approx([0.75, 0.3])
    assert linear_bound(w, np.array([0.6, 0.0])) == pytest.approx([0.8, 0.4])


def test_distress_is_capped_at_one():
    w = np.array([[0.0, 1.0], [0.0, 0.0]])
    h, _ = debtrank(w, np.array([0.0, 0.9]))
    assert h == pytest.approx([0.9, 0.9])
    h, _ = debtrank(w, np.array([0.5, 0.9]))
    assert h[0] == 1.0


def test_reverberating_variant_keeps_travelling_round_cycles():
    w = np.array([[0.0, 0.5], [0.5, 0.0]])
    h, _ = debtrank_reverberating(w, np.array([0.6, 0.0]))
    assert h == pytest.approx([0.8, 0.4])


def test_variants_agree_on_a_chain_and_respect_the_cap():
    chain = np.array([[0.0, 0.5, 0.0], [0.0, 0.0, 0.5], [0.0, 0.0, 0.0]])
    h, _ = debtrank_reverberating(chain, np.array([0.0, 0.0, 0.6]))
    assert h == pytest.approx([0.15, 0.3, 0.6])
    capped = np.array([[0.0, 1.0], [1.0, 0.0]])
    h, _ = debtrank_reverberating(capped, np.array([0.9, 0.0]))
    assert h == pytest.approx([1.0, 1.0])


def test_no_shock_means_no_distress():
    w = np.array([[0.0, 0.5], [0.5, 0.0]])
    for fn in (debtrank, debtrank_reverberating):
        h, _ = fn(w, np.zeros(2))
        assert h == pytest.approx([0.0, 0.0])


def test_linear_bound_refuses_a_divergent_graph():
    with pytest.raises(ValueError):
        linear_bound(np.array([[0.0, 1.0], [1.0, 0.0]]), np.array([0.1, 0.0]))


def test_matches_an_independent_transcription_on_random_graphs():
    rng = np.random.default_rng(7)
    for _ in range(200):
        n = 6
        w = rng.uniform(0, 0.25, (n, n)) * (rng.uniform(size=(n, n)) < 0.6)
        np.fill_diagonal(w, 0)
        h0 = rng.uniform(0, 0.5, n) * (rng.uniform(size=n) < 0.4)
        # reverberating below the cap equals the linear solution
        h, _ = debtrank_reverberating(w, h0)
        if np.all(h < 1):
            assert h == pytest.approx(linear_bound(w, h0), abs=1e-9)
        single, _ = debtrank(w, h0)
        assert np.all(single <= h + 1e-12)

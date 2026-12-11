import numpy as np
import pytest
import relate

from contagium.engine import SINGLE_PASS, ChannelRefused, Engine
from contagium.observations import Observations
from contagium.oracle import debtrank, debtrank_reverberating
from contagium.store import build
from contagium.tiers import Refusal

Q = "2026-Q2"
OLD = "2008-Q3"
NAMES = {"AA": "Alpha", "BB": "Beta", "CC": "Gamma", "XX": "Epicenter", "NL": "Holland"}


def network(*rows):
    obs = Observations()
    for quarter, rep, basis, pos, sector, cp, value in rows:
        obs.add(quarter, rep, basis, pos, sector, cp, value)
    return obs


def capital(code, equity=100, assets=1_500):
    return [(Q, code, "F", "K", "A", "5J", equity), (Q, code, "F", "F", "A", "5J", assets)]


@pytest.fixture(scope="module")
def store(tmp_path_factory):
    obs = network(
        *[row for c in ("AA", "BB", "CC", "NL") for row in capital(c)],
        # AA lends 50 to BB, BB lends 50 to CC, CC lends 40 to AA: a 3-cycle
        (Q, "AA", "U", "C", "B", "BB", 50),
        (Q, "BB", "U", "C", "B", "CC", 50),
        (Q, "CC", "U", "C", "B", "AA", 40),
        # only CC holds claims on the epicenter; BB reports a negative claim, as BIS sometimes does
        (Q, "CC", "U", "C", "A", "XX", 200),
        (Q, "BB", "U", "C", "A", "XX", -30),
        # NL reports claims but no interbank breakdown
        (Q, "NL", "U", "C", "A", "XX", 300),
        # a quarter from before any capital was published
        (OLD, "AA", "U", "C", "A", "XX", 10),
    )
    path = tmp_path_factory.mktemp("store") / "test.rl"
    counts = build(obs, NAMES, path)
    assert counts["exposure"] == 3
    return Engine(path)


def test_cypher_matches_the_oracle_for_both_variants(store):
    for variant, oracle in (("reverberating", debtrank_reverberating), (SINGLE_PASS, debtrank)):
        run = store.run(Q, "XX", 0.3, variant=variant)
        expected, _ = oracle(run.w, run.h0)
        assert run.h == pytest.approx(expected, abs=1e-12)
    run = store.run(Q, "XX", 0.3)
    assert run.of("CC")[0] == pytest.approx(0.6)
    assert run.of("BB")[0] == 0.0


def test_the_epicenter_sits_outside_the_network_unless_it_fails(store):
    assert "AA" not in store.run(Q, "AA", 0.3).codes
    failing = store.run(Q, "AA", 0.3, epicenter_fails=True)
    assert failing.of("AA") == (1.0, 1.0)
    # CC's 40 in claims on AA's banks arrive through the edge, not through the haircut
    assert failing.of("CC")[0] == 0.0
    assert failing.of("CC")[1] == pytest.approx(0.4)


def test_the_network_is_what_a_scenario_runs_on(store):
    net = store.network(Q, "XX")
    assert [s["code"] for s in net["systems"]] == ["AA", "BB", "CC"]
    assert [s["name"] for s in net["systems"]] == ["Alpha", "Beta", "Gamma"]
    # the haircut applies to CC's 200; BB's negative claim and AA's absent one leave nothing
    assert [s["seed_usd_m"] for s in net["systems"]] == [0.0, 0.0, 200.0]
    assert [s["equity_usd_m"] for s in net["systems"]] == [100.0, 100.0, 100.0]
    assert [(l["creditor"], l["debtor"], l["usd_m"]) for l in net["links"]] == [
        ("AA", "BB", 50.0),
        ("BB", "CC", 50.0),
        ("CC", "AA", 40.0),
    ]
    run = store.run(Q, "XX", 0.3)
    assert net["unpublished_links"] == run.coverage["missing_interbank_links"]
    assert [l["w"] for l in net["links"]] == [run.w[0, 1], run.w[1, 2], run.w[2, 0]]
    failing = store.network(Q, "AA", epicenter_fails=True)
    assert failing["systems"][0] == {
        "code": "AA",
        "name": "Alpha",
        "equity_usd_m": 100.0,
        "seed_usd_m": None,
    }
    # CC's claims on AA's banks arrive through the link when AA fails, so they leave the seed
    assert failing["systems"][2]["seed_usd_m"] == 0.0
    assert "AA" not in [s["code"] for s in store.network(Q, "AA")["systems"]]


def test_the_network_refuses_what_a_scenario_refuses(store):
    with pytest.raises(ChannelRefused) as old:
        store.network(OLD, "XX")
    assert old.value.refusal is Refusal.UNREPORTED_CAPITAL
    with pytest.raises(ChannelRefused):
        store.network(Q, "NL", epicenter_fails=True)
    for args, kwargs in (
        ((Q, "ZZ"), {}),
        (("2099-Q1", "XX"), {}),
        ((Q, "XX"), {"epicenter_fails": "yes"}),
    ):
        with pytest.raises(ValueError):
            store.network(*args, **kwargs)


def test_refusals(store):
    assert "NL" not in store.run(Q, "XX", 0.3).codes
    assert store.standing(Q, "NL")["refusal"] == "MISSING_INTERBANK_BREAKDOWN"
    assert store.standing(Q, "XX")["refusal"] == "NON_REPORTER"
    with pytest.raises(ChannelRefused) as old:
        store.run(OLD, "XX", 0.3)
    assert old.value.refusal is Refusal.UNREPORTED_CAPITAL
    with pytest.raises(ChannelRefused):
        store.run(Q, "NL", 0.3, epicenter_fails=True)
    with pytest.raises(ChannelRefused):
        store.chains(Q, "XX", 0.3, "NL")


@pytest.mark.parametrize(
    "args,kwargs",
    [
        (("2099-Q1", "XX", 0.3), {}),
        ((Q, "ZZ", 0.3), {}),
        ((Q, "XX", -0.5), {}),
        ((Q, "XX", 0.3), {"variant": "reverberate"}),
        ((Q, "XX", 0.3), {"sever": [("AA", "CC")]}),
    ],
)
def test_bad_scenarios_are_rejected(store, args, kwargs):
    with pytest.raises(ValueError):
        store.run(*args, **kwargs)
    if args[0] == Q and "variant" not in kwargs:
        with pytest.raises(ValueError):
            store.chains(*args, "AA", **kwargs)


def test_bad_lookups_are_rejected(store):
    with pytest.raises(ValueError):
        store.chains(Q, "AA", 0.3, "AA", epicenter_fails=True)
    with pytest.raises(ValueError):
        store.standing("2099-Q1", "AA")
    with pytest.raises(ChannelRefused):
        store.exposure_matrix(OLD)


def test_unstable_channel_is_refused(tmp_path):
    obs = network(
        *capital("AA"),
        *capital("BB"),
        (Q, "AA", "U", "C", "B", "BB", 100),
        (Q, "BB", "U", "C", "B", "AA", 100),
        (Q, "AA", "U", "C", "A", "XX", 10),
    )
    build(obs, NAMES, tmp_path / "unstable.rl")
    with pytest.raises(ChannelRefused) as refused:
        Engine(tmp_path / "unstable.rl").run(Q, "XX", 0.3)
    assert refused.value.refusal is Refusal.UNSTABLE_CHANNEL


def test_chains_are_simple_avoid_the_epicenter_and_respect_severed_links(store):
    chains = {tuple(c["chain"]): c for c in store.chains(Q, "XX", 0.3, "AA")}
    assert chains[("AA", "BB", "CC", "XX")]["distress"] == pytest.approx(0.5 * 0.5 * 0.6)
    assert chains[("AA", "BB", "CC", "XX")]["interbank_hops"] == 2
    for chain in chains:
        assert len(set(chain)) == len(chain) and "XX" not in chain[:-1]
    assert store.chains(Q, "XX", 0.3, "AA", sever=[("BB", "CC")]) == []
    failing = {
        tuple(c["chain"]): c["distress"]
        for c in store.chains(Q, "AA", 0.3, "BB", epicenter_fails=True)
    }
    # BB's route to AA runs BB -> CC, and CC's 40 on AA's failed banks is its whole hit
    assert failing == {("BB", "CC", "AA"): pytest.approx(0.5 * 0.4)}


def test_the_store_is_only_read_while_scenarios_run(store):
    reader = relate.connect(str(store.path), read_only=True)
    try:
        base = store.run(Q, "XX", 0.3)
        fenced = store.run(Q, "XX", 0.3, sever=[("BB", "CC")])
        edges = reader.execute("MATCH ()-[e:EXPOSURE]->() RETURN count(e) AS n").fetchall()
    finally:
        reader.close()
    assert fenced.of("BB")[1] == 0 and base.of("BB")[1] > 0
    assert edges[0]["n"] == 3


def test_cycles_and_stability(store):
    assert store.cycles(Q) == [{"cycle": ["AA", "BB", "CC", "AA"], "loop_gain": pytest.approx(0.1)}]
    assert store.stability(Q) == pytest.approx((0.5 * 0.5 * 0.4) ** (1 / 3))
    assert np.isfinite(store.stability(Q))


def test_negative_interbank_on_a_failing_epicenter_counts_as_zero(tmp_path):
    obs = network(
        *capital("AA"),
        *capital("BB"),
        *capital("CC"),
        (Q, "AA", "U", "C", "B", "BB", -30),
        (Q, "AA", "U", "C", "A", "BB", 100),
        (Q, "AA", "U", "C", "B", "CC", 5),
        (Q, "BB", "U", "C", "B", "AA", 10),
        (Q, "CC", "U", "C", "B", "AA", 10),
    )
    build(obs, NAMES, tmp_path / "negative.rl")
    run = Engine(tmp_path / "negative.rl").run(Q, "BB", 0.5, epicenter_fails=True)
    assert run.of("AA")[0] == pytest.approx(0.5)


def test_absent_claims_and_missing_links_are_disclosed(tmp_path):
    obs = network(
        *capital("AA"),
        *capital("BB"),
        *capital("CC"),
        (Q, "AA", "U", "C", "B", "BB", 10),
        (Q, "BB", "U", "C", "B", "AA", 10),
        (Q, "CC", "U", "C", "B", "AA", 10),
        (Q, "AA", "U", "C", "A", "XX", 50),
    )
    build(obs, NAMES, tmp_path / "gaps.rl")
    coverage = Engine(tmp_path / "gaps.rl").run(Q, "XX", 0.3).coverage
    assert coverage["no_claims_published"] == ["BB", "CC"]
    assert ["AA", "CC"] in coverage["missing_interbank_links"]
    assert not coverage["complete"]


def test_an_unknown_domestic_split_leaves_the_foreign_part_unknown(tmp_path):
    obs = network(
        *capital("AA"),
        *capital("BB"),
        (Q, "AA", "U", "C", "B", "5J", 1_000),
        (Q, "AA", "U", "C", "B", "BB", 10),
        (Q, "BB", "U", "C", "B", "5J", 500),
        (Q, "BB", "U", "C", "B", "BB", 200),
        (Q, "BB", "U", "C", "B", "AA", 10),
    )
    build(obs, NAMES, tmp_path / "domestic.rl")
    db = relate.connect(str(tmp_path / "domestic.rl"), read_only=True)
    rows = db.execute(
        "MATCH (j:Jurisdiction)-[s:STANDING]->() RETURN j.code AS code, s.foreign_interbank_usd_m AS f ORDER BY code"
    ).fetchall()
    db.close()
    assert rows == [{"code": "AA", "f": None}, {"code": "BB", "f": 300.0}]


def test_an_excluded_holder_with_only_guarantees_is_named_without_a_figure(tmp_path):
    obs = network(
        *capital("AA"),
        *capital("BB"),
        (Q, "AA", "U", "C", "B", "BB", 10),
        (Q, "BB", "U", "C", "B", "AA", 10),
        (Q, "AA", "U", "C", "A", "XX", 50),
        (Q, "CC", "F", "F", "A", "5J", 1_000),
        (Q, "CC", "U", "W", "A", "XX", 5),
    )
    build(obs, NAMES, tmp_path / "guarantees.rl")
    held = Engine(tmp_path / "guarantees.rl").run(Q, "XX", 0.3).coverage["excluded_holders"]
    assert held == [
        {
            "code": "CC",
            "refusal": "UNREPORTED_CAPITAL",
            "published": "other items only",
            "claims_usd_m": None,
            "immediate_basis_usd_m": None,
            "direct_share_not_propagated": None,
        }
    ]


def test_the_interbank_fallback_is_not_a_lower_bound(tmp_path):
    # GB on LV in 2026-Q2 as BIS published it: banks 7, all sectors 2 (official -4, private -1)
    def gb_on_lv(total):
        rows = [
            *capital("AA"),
            *capital("BB"),
            (Q, "AA", "U", "C", "B", "BB", 10),
            (Q, "BB", "U", "C", "B", "AA", 10),
            (Q, "AA", "U", "C", "B", "XX", 7),
        ]
        return network(*rows, *([(Q, "AA", "U", "C", "A", "XX", total)] if total else []))

    build(gb_on_lv(2), NAMES, tmp_path / "published.rl")
    build(gb_on_lv(None), NAMES, tmp_path / "withheld.rl")
    published = Engine(tmp_path / "published.rl").run(Q, "XX", 0.3)
    withheld = Engine(tmp_path / "withheld.rl").run(Q, "XX", 0.3)
    assert published.direct_usd_m == pytest.approx(0.6)
    assert withheld.direct_usd_m == pytest.approx(2.1)
    assert withheld.coverage["totals_unpublished"][0]["used"] == "interbank claims"


def test_a_core_quarter_without_core_links_stays_in_the_series(tmp_path):
    obs = network(
        *capital("AA"),
        (Q, "BB", "F", "F", "A", "5J", 1_000),
        (Q, "AA", "U", "C", "B", "BB", 10),
        (Q, "BB", "U", "C", "B", "AA", 5),
    )
    build(obs, NAMES, tmp_path / "isolated.rl")
    engine = Engine(tmp_path / "isolated.rl")
    assert engine.stability(Q) == 0.0
    assert engine.stability_series() == {Q: 0.0}

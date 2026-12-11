"""The CLI and the MCP tools, against the shipped store."""

import asyncio
import json

import pytest

from contagium import STORE, cli

pytestmark = pytest.mark.skipif(not STORE.exists(), reason="build data/contagium.rl first")


def test_cli_run_reports_the_band(capsys):
    assert cli.main(["run", "IT", "--json"]) == 0
    result = json.loads(capsys.readouterr().out)
    assert result["total_loss_usd_m"]["reverberating"] / 1e3 == pytest.approx(731.0, abs=0.05)
    assert "IT" not in {system["code"] for system in result["systems"]}


def test_cli_refusals_exit_with_their_reason(capsys):
    assert cli.main(["run", "US", "--quarter", "2008-Q3"]) == 2
    assert "UNREPORTED_CAPITAL" in capsys.readouterr().err
    assert cli.main(["run", "IT", "--sever", "GB:ZZ"]) == 1


def test_mcp_tools_are_read_only_and_refuse_with_reasons():
    from contagium.mcp_server import read_cypher, run_scenario, standing

    call = asyncio.run
    assert "error" in call(read_cypher("MATCH (j:Jurisdiction) DETACH DELETE j"))
    row = call(read_cypher("MATCH (j:Jurisdiction {code: 'GB'}) RETURN j"))["rows"][0]
    assert row["j"]["properties"]["name"] == "United Kingdom"
    path = call(
        read_cypher(
            "MATCH p = (:Jurisdiction {code: 'GB'})-[:EXPOSURE {quarter: '2026-Q2'}]->(:Jurisdiction {code: 'FR'}) RETURN p"
        )
    )["rows"][0]["p"]["path"]
    assert path["relationships"][0]["type"] == "EXPOSURE"
    assert call(read_cypher("RETURN 1 / 0.0 AS x"))["rows"][0]["x"] == "inf"
    assert call(run_scenario("2011-Q4", "GR", 0.5))["refused"] == "UNREPORTED_CAPITAL"
    fenced = call(run_scenario("2026-Q2", "it", 0.3, sever=[["GB", "FR"]]))
    assert fenced["total_loss_usd_m"]["reverberating"] / 1e3 == pytest.approx(535.3, abs=0.05)
    assert call(standing("2026-Q2", "CN"))["refusal"] == "NON_REPORTER"
    for bad in (
        run_scenario("2099-Q1", "IT", 0.3),
        run_scenario("2026-Q2", "IT", 0.3, [["GB"]]),
        standing("2026-Q2", "ZZ"),
    ):
        assert "error" in call(bad)


def test_unpublished_totals_name_the_figure_that_stands_in():
    from contagium.mcp_server import run_scenario

    bounds = asyncio.run(run_scenario("2026-Q2", "CN", 0.3))["coverage"]["totals_unpublished"]
    swiss = next(b for b in bounds if b["code"] == "CH")
    assert swiss["used"] == "nothing"
    assert swiss["immediate_basis_usd_m"] == pytest.approx(45_055.798)


def test_a_runaway_query_is_killed(monkeypatch):
    from contagium import mcp_server

    monkeypatch.setattr(mcp_server, "GRACE_SECONDS", 1.0)
    slow = "MATCH (a:Jurisdiction), (b:Jurisdiction), (c:Jurisdiction), (d:Jurisdiction), (e:Jurisdiction) RETURN count(*)"
    error = asyncio.run(mcp_server.read_cypher(slow, timeout_seconds=0.5))["error"]
    assert "timed out after 500ms" in error or "stopped after 0.5 s" in error
    assert (
        "at most 30" in asyncio.run(mcp_server.read_cypher("RETURN 1", timeout_seconds=31))["error"]
    )


def test_a_scenario_says_what_it_leaves_out():
    from contagium.mcp_server import explain_chains, run_scenario

    coverage = asyncio.run(run_scenario("2026-Q2", "IT", 0.3))["coverage"]
    assert len(coverage["missing_interbank_links"]) == 31 and not coverage["complete"]
    held = {h["code"]: h for h in coverage["excluded_holders"]}
    assert held["JP"]["refusal"] == "UNREPORTED_CAPITAL"
    assert held["NL"]["claims_usd_m"] / 1e3 == pytest.approx(43.7, abs=0.05)
    vatican = asyncio.run(run_scenario("2026-Q2", "VA", 0.3))["coverage"]
    assert len(vatican["no_claims_published"]) + len(vatican["totals_unpublished"]) == 14
    chains = asyncio.run(explain_chains("2026-Q2", "IT", 0.3, "GB", limit=1))
    assert (
        len(chains["coverage"]["missing_interbank_links"]) == 31
        and "not additive" in chains["reading"]
    )


def test_cli_json_carries_coverage(capsys):
    assert cli.main(["run", "CN", "--json"]) == 0
    coverage = json.loads(capsys.readouterr().out)["coverage"]
    assert {b["code"] for b in coverage["totals_unpublished"]} == {"CH", "SE"}


def test_excluded_holders_with_usable_capital_get_a_direct_share_only():
    from contagium.mcp_server import run_scenario

    held = {
        h["code"]: h
        for h in asyncio.run(run_scenario("2026-Q2", "IT", 0.3))["coverage"]["excluded_holders"]
    }
    assert held["NL"]["direct_share_not_propagated"] == pytest.approx(
        0.3 * held["NL"]["claims_usd_m"] / 188_966.13, abs=1e-6
    )
    assert held["JP"]["direct_share_not_propagated"] is None
    assert held["IN"]["direct_share_not_propagated"] is None


def test_results_cite_the_data_they_came_from():
    from contagium.mcp_server import run_scenario

    source = json.loads((STORE.parent / "SOURCE.json").read_text())
    provenance = asyncio.run(run_scenario("2026-Q2", "IT", 0.3))["provenance"]
    assert provenance["extract_sha256"] == source["extract_sha256"]
    assert provenance["source"].startswith("https://data.bis.org/")


@pytest.mark.parametrize("epicenter", ["FJ", "SM", "SZ"])
def test_holders_publishing_only_guarantees_or_commitments_do_not_crash(capsys, epicenter):
    assert cli.main(["run", epicenter]) == 0
    assert "AT publishes no claims figure" in capsys.readouterr().out
    assert cli.main(["run", epicenter, "--json"]) == 0
    held = json.loads(capsys.readouterr().out)["coverage"]["excluded_holders"]
    assert {"code": "AT", "published": "other items only"}.items() <= held[0].items()


def test_cli_results_carry_the_same_contract_as_mcp(capsys):
    from contagium.results import CHAIN_READING, SCENARIO_READING

    assert cli.main(["run", "IT", "--json"]) == 0
    run = json.loads(capsys.readouterr().out)
    assert run["reading"] == SCENARIO_READING and run["provenance"]["extract_sha256"]
    assert cli.main(["chains", "NO", "--target", "FI", "--json"]) == 0
    chains = json.loads(capsys.readouterr().out)
    assert chains["reading"] == CHAIN_READING and chains["provenance"]["extract_sha256"]
    assert chains["coverage"]["totals_unpublished"] and chains["chains"]
    assert cli.main(["chains", "NO", "--target", "FI"]) == 0
    text = capsys.readouterr().out
    assert "not additive" in text and "its interbank claims counted in its place" in text


def test_every_mcp_result_cites_its_source():
    from contagium.mcp_server import exposure_loops, stability, standing

    series = asyncio.run(stability())
    assert "reduced network" in series["reading"] and len(series["spectral_radius"]) == 51
    for result in (
        series,
        asyncio.run(stability("2026-Q2")),
        asyncio.run(exposure_loops("2026-Q2")),
        asyncio.run(standing("2026-Q2", "GB")),
    ):
        assert result["provenance"]["source"].startswith("https://data.bis.org/")


def test_no_reading_claims_a_guaranteed_floor_or_understatement():
    from contagium import mcp_server, results

    text = " ".join([*results.SCENARIO_READING, mcp_server.SCHEMA, mcp_server.run_scenario.__doc__])
    assert "is a floor" not in text and "understate exposure by an unknown amount" not in text
    assert "not a guaranteed lower bound" in text


def test_every_publication_state_reads_differently(capsys):
    def holder(published, claims=None, immediate=None):
        return {
            "code": "CC",
            "refusal": "UNREPORTED_CAPITAL",
            "published": published,
            "claims_usd_m": claims,
            "immediate_basis_usd_m": immediate,
            "direct_share_not_propagated": None,
        }

    states = [
        holder("total", 50_000),
        holder("interbank only", 50_000),
        holder("immediate basis only", immediate=50_000),
        holder("other items only"),
    ]
    cli._print_coverage(
        {
            "totals_unpublished": [{"code": "BB", "used": "nothing"}],
            "missing_interbank_links": [],
            "no_claims_published": [],
            "excluded_holders": states,
        }
    )
    lines = capsys.readouterr().out.splitlines()
    assert lines[0].endswith("total claims unpublished, counted as zero")
    assert len(set(lines[1:])) == 4 and "holds only interbank claims ($50.0B)" in lines[2]


def test_scenario_json_says_which_scenario_it_is(capsys):
    assert cli.main(["run", "it", "--shock", "0.2", "--sever", "FR:GB", "--json"]) == 0
    run = json.loads(capsys.readouterr().out)
    latest = cli.Engine(STORE).latest_quarter()
    assert (run["quarter"], run["epicenter"], run["shock"]) == (latest, "IT", 0.2)
    assert run["severed"] == [["FR", "GB"]] and run["epicenter_fails"] is False


def test_provenance_follows_a_rebuilt_store(monkeypatch):
    from contagium.mcp_server import Engine, stability

    before = asyncio.run(stability("2026-Q2"))["provenance"]["extract_sha256"]
    monkeypatch.setattr(Engine, "dataset", lambda self: {"extract_sha256": "rebuilt"})
    after = asyncio.run(stability("2026-Q2"))["provenance"]["extract_sha256"]
    assert before != "rebuilt" and after == "rebuilt"


def test_cli_and_mcp_give_the_same_answers(capsys):
    from contagium import mcp_server

    cases = [
        (
            ["run", "IT", "--quarter", "2026-Q2", "--sever", "GB:FR", "--json"],
            mcp_server.run_scenario("2026-Q2", "IT", 0.3, sever=[["GB", "FR"]]),
        ),
        (
            ["chains", "NO", "--quarter", "2026-Q2", "--target", "FI", "--top", "3", "--json"],
            mcp_server.explain_chains("2026-Q2", "NO", 0.3, "FI", limit=3),
        ),
        (
            ["loops", "--quarter", "2026-Q2", "--top", "3", "--json"],
            mcp_server.exposure_loops("2026-Q2", 3),
        ),
        (
            ["standing", "JP", "--quarter", "2026-Q2", "--json"],
            mcp_server.standing("2026-Q2", "JP"),
        ),
    ]
    for argv, call in cases:
        assert cli.main(argv) == 0
        assert json.loads(capsys.readouterr().out) == json.loads(
            json.dumps(asyncio.run(call), default=float)
        )


def test_read_cypher_takes_relates_own_arguments():
    import inspect

    from contagium.mcp_server import read_cypher

    assert list(inspect.signature(read_cypher).parameters) == [
        "statement",
        "parameters",
        "timeout_seconds",
    ]
    rows = asyncio.run(read_cypher("RETURN $x AS x", parameters={"x": 7}))["rows"]
    assert rows == [{"x": 7}]


@pytest.mark.parametrize(
    ("args", "message"),
    [
        (("IT", True), "shock is a haircut"),
        (("IT", float("nan")), "shock is a haircut"),
        (("IT", "0.3"), "shock is a haircut"),
        (("IT", 0.3, [123]), "ring-fence"),
        (("IT", 0.3, [{"a": "GB", "b": "FR"}]), "ring-fence"),
        (("IT", 0.3, [["GB", None]]), "ring-fence"),
        (("IT", 0.3, "GBFR"), "ring-fence"),
        ((5, 0.3), "jurisdiction is given by its code"),
        (("IT", 0.3, None, "yes"), "epicenter_fails"),
    ],
)
def test_malformed_json_is_an_input_error_not_a_crash(args, message):
    from contagium.mcp_server import run_scenario

    answer = asyncio.run(run_scenario("2026-Q2", *args))
    assert message in answer["error"]

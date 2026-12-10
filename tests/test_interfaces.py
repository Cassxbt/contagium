"""The CLI and the MCP tools, against the shipped store."""

import asyncio
import json

import pytest

from contagium import STORE, cli

pytestmark = pytest.mark.skipif(not STORE.exists(), reason="build data/contagium.rl first")


def test_cli_run_reports_the_band(capsys):
    assert cli.main(["run", "IT", "--json"]) == 0
    result = json.loads(capsys.readouterr().out)
    assert result["reverberating_usd_m"] / 1e3 == pytest.approx(731.0, abs=0.05)
    assert "IT" not in result["systems"]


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


def test_unpublished_totals_are_reported_as_lower_bounds():
    from contagium.mcp_server import run_scenario

    bounds = asyncio.run(run_scenario("2026-Q2", "CN", 0.3))["coverage"]["totals_unpublished"]
    swiss = next(b for b in bounds if b["code"] == "CH")
    assert swiss["used"] == "nothing"
    assert swiss["immediate_basis_usd_m"] == pytest.approx(45_055.798)


def test_a_runaway_query_is_killed(monkeypatch):
    from contagium import mcp_server

    monkeypatch.setattr(mcp_server, "STATEMENT_SECONDS", 0.5)
    monkeypatch.setattr(mcp_server, "GRACE_SECONDS", 1.0)
    slow = "MATCH (a:Jurisdiction), (b:Jurisdiction), (c:Jurisdiction), (d:Jurisdiction), (e:Jurisdiction) RETURN count(*)"
    assert "error" in asyncio.run(mcp_server.read_cypher(slow))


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

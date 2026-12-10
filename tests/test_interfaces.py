"""The CLI and the MCP tools, against the shipped store."""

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

    assert "error" in read_cypher("MATCH (j:Jurisdiction) DETACH DELETE j")
    row = read_cypher("MATCH (j:Jurisdiction {code: 'GB'}) RETURN j")["rows"][0]
    assert row["j"]["properties"]["name"] == "United Kingdom"
    assert run_scenario("2011-Q4", "GR", 0.5)["refused"] == "UNREPORTED_CAPITAL"
    fenced = run_scenario("2026-Q2", "IT", 0.3, sever=[["GB", "FR"]])
    assert fenced["total_loss_usd_m"]["reverberating"] / 1e3 == pytest.approx(535.3, abs=0.05)
    assert standing("2026-Q2", "CN")["refusal"] == "NON_REPORTER"

"""The browser gets its Cypher and data from this package, never from a hand-kept copy."""

import hashlib
import json

import pytest

from contagium import DATA, store, web
from contagium.observations import Observations


def test_the_browser_runs_the_packages_own_cypher():
    assert web.CYPHER_MODULE.read_text() == web.cypher_module(), "run `contagium export-web`"


def test_the_export_holds_every_row_the_store_is_built_from(tmp_path):
    obs = Observations.load(DATA / "bis_cbs_extract.csv.gz")
    names = json.loads((DATA / "names.json").read_text())
    source = json.loads((DATA / "SOURCE.json").read_text())
    web.export(obs, names, source, tmp_path)
    graph = json.loads((tmp_path / "graph.json").read_text())
    manifest = json.loads((tmp_path / "manifest.json").read_text())
    claims = [
        row
        for f in sorted((tmp_path / "claims").glob("*.json"))
        for row in json.loads(f.read_text())
    ]
    planned = store.plan(obs, names)
    assert graph["rows"] == {name: rows for name, rows in planned.items() if name != "claims"}
    assert sorted(map(json.dumps, claims)) == sorted(map(json.dumps, planned["claims"]))
    assert graph["dataset"] == source and manifest["extract_sha256"] == source["extract_sha256"]
    for name, digest in manifest["files"].items():
        assert hashlib.sha256((tmp_path / name).read_bytes()).hexdigest() == digest
    # the page states the archive's size without loading it
    for quarter, count in graph["claims"].items():
        assert count == len(json.loads((tmp_path / "claims" / f"{quarter}.json").read_text()))
    assert sum(graph["claims"].values()) == len(planned["claims"])


def test_the_exported_data_on_disk_belongs_to_this_extract():
    manifest_path = web.DATA / "manifest.json"
    if not manifest_path.exists():
        pytest.skip("run `contagium export-web` first")
    manifest = json.loads(manifest_path.read_text())
    source = json.loads((DATA / "SOURCE.json").read_text())
    assert manifest["extract_sha256"] == source["extract_sha256"]
    for name, digest in manifest["files"].items():
        assert hashlib.sha256((web.DATA / name).read_bytes()).hexdigest() == digest, name

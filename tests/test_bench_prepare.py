"""The benchmark's free preparation step rebuilds exactly the table experiment 1 queried."""

import hashlib
import importlib.util
import sqlite3
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "bench"))
spec = importlib.util.spec_from_file_location("prepare", ROOT / "bench" / "prepare.py")
prepare = importlib.util.module_from_spec(spec)
spec.loader.exec_module(prepare)

pytestmark = pytest.mark.slow


def digest(path: Path) -> str:
    db = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    content = hashlib.sha256()
    for table, order in (
        ("claims", "quarter, reporter, basis, position, sector, counterparty, usd_m"),
        ("names", "code"),
    ):
        for row in db.execute(f"SELECT * FROM {table} ORDER BY {order}"):
            content.update(repr(row).encode())
    db.close()
    return content.hexdigest()


@pytest.mark.skipif(not prepare.TABLE.exists(), reason="no experiment 1 table to compare with")
def test_the_table_is_rebuilt_row_for_row(tmp_path):
    assert digest(prepare.build_table(tmp_path / "bis.sqlite")) == digest(prepare.TABLE)


def test_the_tool_environment_matches_its_pins():
    if not prepare.TOOL_PYTHON.exists():
        pytest.skip("run python bench/prepare.py")
    assert prepare._installed(prepare.TOOL_PYTHON) == prepare._pinned()


def test_a_table_from_other_inputs_is_rebuilt(tmp_path, monkeypatch):
    table = tmp_path / "bis.sqlite"
    prepare.build_table(table)
    built = table.stat().st_mtime_ns
    assert prepare.build_table(table).stat().st_mtime_ns == built
    record = prepare._record(table)
    record.write_text(record.read_text().replace(prepare._inputs()["extract_sha256"], "0" * 64))
    prepare.build_table(table)
    assert table.stat().st_mtime_ns != built
    assert prepare._record(table).read_text().count("0" * 64) == 0
    record.unlink()
    rebuilt = table.stat().st_mtime_ns
    prepare.build_table(table)
    assert table.stat().st_mtime_ns != rebuilt


def test_a_damaged_record_or_table_is_rebuilt(tmp_path):
    table = tmp_path / "bis.sqlite"
    prepare.build_table(table)
    whole = digest(table)
    prepare._record(table).write_text("{")
    prepare.build_table(table)
    assert digest(table) == whole
    table.write_bytes(b"not a table")
    prepare.build_table(table)
    assert digest(table) == whole


def test_an_extra_package_in_the_tool_environment_is_a_mismatch(monkeypatch):
    import json
    import subprocess

    listing = {**prepare._pinned(), "pip": "26.0", "requests": "2.40.0"}

    def fake_run(*_, **__):
        return subprocess.CompletedProcess([], 0, stdout=json.dumps(listing))

    monkeypatch.setattr(prepare.subprocess, "run", fake_run)
    assert prepare._installed(Path("python")) == {**prepare._pinned(), "requests": "2.40.0"}
    del listing["requests"]
    assert prepare._installed(Path("python")) == prepare._pinned()

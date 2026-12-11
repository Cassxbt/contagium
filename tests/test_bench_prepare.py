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

"""Build what the benchmark's Python tool needs, with no API key: the BIS table that agents query
and the separate interpreter environment their code runs in.

    python bench/prepare.py
"""

from __future__ import annotations

import csv
import gzip
import hashlib
import json
import sqlite3
import subprocess
import sys
import venv
from pathlib import Path

from sandbox import REQUIREMENTS, ROOT, TOOL_PYTHON

from contagium.observations import is_country

TABLE = ROOT / "cache" / "bis.sqlite"
EXTRACT = ROOT / "data" / "bis_cbs_extract.csv.gz"
NAMES = ROOT / "data" / "names.json"
# pip may be present to install the pins; nothing else may be
TOOLING = {"pip"}
LIST_PACKAGES = (
    "import importlib.metadata as m, json; "
    "print(json.dumps({d.metadata['Name'].lower(): d.version for d in m.distributions()}))"
)


def build_table(path: Path = TABLE) -> Path:
    """The extract as one SQLite table, reporting countries only, plus jurisdiction names. A table
    is reused only when its record shows it was built from the current extract and names and has
    not changed since, and is rebuilt otherwise. The record sits beside the table, where agent code
    cannot read it."""
    record = _record(path)
    inputs = _inputs()
    if _built_from(path, record) == inputs:
        return path
    path.parent.mkdir(parents=True, exist_ok=True)
    partial = path.with_suffix(".partial")
    partial.unlink(missing_ok=True)
    db = sqlite3.connect(partial)
    db.execute(
        "CREATE TABLE claims (quarter TEXT, reporter TEXT, basis TEXT, position TEXT, "
        "sector TEXT, counterparty TEXT, usd_m REAL)"
    )
    with gzip.open(EXTRACT, "rt", newline="") as f:
        db.executemany(
            "INSERT INTO claims VALUES (?, ?, ?, ?, ?, ?, ?)",
            (
                (
                    r["quarter"],
                    r["reporter"],
                    r["basis"],
                    r["position"],
                    r["sector"],
                    r["counterparty"],
                    float(r["usd_m"]),
                )
                for r in csv.DictReader(f)
                if is_country(r["reporter"])
            ),
        )
    db.execute("CREATE INDEX claims_slice ON claims (quarter, basis, position, sector)")
    db.execute("CREATE TABLE names (code TEXT PRIMARY KEY, name TEXT)")
    db.executemany("INSERT INTO names VALUES (?, ?)", json.loads(NAMES.read_text()).items())
    db.commit()
    db.close()
    record.unlink(missing_ok=True)
    partial.replace(path)
    record.write_text(json.dumps({**inputs, "table_sha256": _sha256(path)}, indent=2) + "\n")
    return path


def _record(table: Path) -> Path:
    return table.with_name(table.name + ".source.json")


def _inputs() -> dict[str, str]:
    return {"extract_sha256": _sha256(EXTRACT), "names_sha256": _sha256(NAMES)}


def _built_from(table: Path, record: Path) -> dict | None:
    """The inputs the record names, if the table is still the one recorded."""
    try:
        recorded = json.loads(record.read_text())
        built = isinstance(recorded, dict) and recorded.pop("table_sha256", None) == _sha256(table)
    except (OSError, ValueError):
        return None
    return recorded if built else None


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def build_tool_environment(python: Path = TOOL_PYTHON) -> Path:
    """An environment holding only the pinned packages, so agent code cannot import the project."""
    if not python.exists():
        venv.create(python.parents[1], with_pip=True, symlinks=True)
    if _installed(python) != _pinned():
        subprocess.run(
            [str(python), "-m", "ensurepip", "--upgrade"], check=True, capture_output=True
        )
        subprocess.run(
            [
                str(python),
                "-m",
                "pip",
                "install",
                "--quiet",
                "--disable-pip-version-check",
                "-r",
                str(REQUIREMENTS),
            ],
            check=True,
        )
    if _installed(python) != _pinned():
        raise RuntimeError(f"{python} does not match {REQUIREMENTS.name}")
    return python


def _pinned() -> dict[str, str]:
    pins = (line.split("==") for line in REQUIREMENTS.read_text().split())
    return {name.lower(): version for name, version in pins}


def _installed(python: Path) -> dict[str, str]:
    """Every package the tool interpreter can import, with its version, besides pip."""
    listing = subprocess.run(
        [
            str(python),
            "-I",
            "-c",
            LIST_PACKAGES,
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    installed = json.loads(listing.stdout)
    return {name: version for name, version in installed.items() if name not in TOOLING}


def main() -> None:
    table = build_table()
    python = build_tool_environment()
    print(f"table: {table.relative_to(ROOT)}")
    packages = ", ".join(f"{name} {version}" for name, version in _pinned().items())
    print(f"tool interpreter: {python.relative_to(ROOT)} ({packages})")


if __name__ == "__main__":
    sys.exit(main())

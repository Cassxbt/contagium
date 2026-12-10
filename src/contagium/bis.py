"""Fetch the BIS consolidated banking statistics and cut the slice Contagium uses.

The extract keeps domestic banks (bank type 4B), all instruments, all maturities and
all currencies, in USD millions, from 2005-Q1 onward.
"""

from __future__ import annotations

import csv
import gzip
import hashlib
import io
import re
import urllib.request
import zipfile
from pathlib import Path

SOURCE_URL = "https://data.bis.org/static/bulk/WS_CBS_PUB_csv_col.zip"
FIRST_QUARTER = "2005-Q1"

CLAIM_SLICES = {
    ("U", "C", "A"),  # guarantor basis, total claims, all sectors
    ("U", "C", "B"),  # ... on banks
    ("U", "C", "O"),  # ... on the official sector
    ("U", "C", "F"),  # ... on non-bank financial institutions
    ("U", "C", "R"),  # ... on the non-bank private sector (includes F)
    ("F", "C", "A"),  # immediate counterparty basis, total claims
    ("Q", "C", "A"),  # net risk transfers
    ("U", "W", "A"),  # guarantees extended
    ("U", "X", "A"),  # credit commitments
}
BALANCE_SHEET_SLICES = {
    ("F", "K", "A"),  # capital / equity
    ("F", "F", "A"),  # total assets
}
ALL_COUNTRIES = "5J"
FIELDS = ["quarter", "reporter", "basis", "position", "sector", "counterparty", "usd_m"]

_QUARTER = re.compile(r"^\d{4}-Q[1-4]$")
_COUNTRY = re.compile(r"^[A-Z]{2}$")


def fetch(dest: Path, url: str = SOURCE_URL) -> str:
    """Download the bulk file and return its SHA-256."""
    request = urllib.request.Request(url, headers={"User-Agent": "contagium"})
    with urllib.request.urlopen(request, timeout=120) as response:
        payload = response.read()
    dest.write_bytes(payload)
    return hashlib.sha256(payload).hexdigest()


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _wanted(record: dict[str, str]) -> bool:
    if (
        record["FREQ"] != "Q"
        or record["L_MEASURE"] != "S"
        or record["CBS_BANK_TYPE"] != "4B"
        or record["L_INSTR"] != "A"
        or record["REM_MATURITY"] != "A"
        or record["CURR_TYPE_BOOK"] != "TO1"
    ):
        return False
    key = (record["CBS_BASIS"], record["L_POSITION"], record["L_CP_SECTOR"])
    counterparty = record["L_CP_COUNTRY"]
    if key in BALANCE_SHEET_SLICES:
        return counterparty == ALL_COUNTRIES
    if key in CLAIM_SLICES:
        return counterparty == ALL_COUNTRIES or bool(_COUNTRY.match(counterparty))
    return False


def extract(source_zip: Path, out_csv_gz: Path) -> dict:
    """Write the used slice as a gzipped long CSV and return a provenance summary."""
    names: dict[str, str] = {}
    observations = 0
    with zipfile.ZipFile(source_zip) as archive:
        member = next(n for n in archive.namelist() if n.endswith(".csv"))
        # mtime 0 and no embedded file name keep the extract byte-identical across rebuilds
        with (
            archive.open(member) as raw,
            open(out_csv_gz, "wb") as sink,
            gzip.GzipFile(filename="", fileobj=sink, mode="wb", mtime=0) as compressed,
            io.TextIOWrapper(compressed, encoding="utf-8", newline="") as out,
        ):
            reader = csv.reader(io.TextIOWrapper(raw, encoding="utf-8", newline=""))
            header = next(reader)
            quarters = [
                (i, column)
                for i, column in enumerate(header)
                if _QUARTER.match(column) and column >= FIRST_QUARTER
            ]
            writer = csv.writer(out)
            writer.writerow(FIELDS)
            for values in reader:
                record = dict(zip(header, values))
                if not _wanted(record):
                    continue
                names[record["L_REP_CTY"]] = record["Reporting country"]
                names[record["L_CP_COUNTRY"]] = record["Counterparty country"]
                for index, quarter in quarters:
                    value = values[index]
                    if not value or value.lower() == "nan":
                        continue
                    writer.writerow(
                        [
                            quarter,
                            record["L_REP_CTY"],
                            record["CBS_BASIS"],
                            record["L_POSITION"],
                            record["L_CP_SECTOR"],
                            record["L_CP_COUNTRY"],
                            value,
                        ]
                    )
                    observations += 1
    return {"member": member, "observations": observations, "names": dict(sorted(names.items()))}

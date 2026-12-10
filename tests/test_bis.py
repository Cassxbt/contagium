import csv
import gzip
import io
import zipfile

from contagium import bis

HEADER = [
    "FREQ",
    "Frequency",
    "L_MEASURE",
    "Measure",
    "L_REP_CTY",
    "Reporting country",
    "CBS_BANK_TYPE",
    "CBS bank type",
    "CBS_BASIS",
    "CBS reporting basis",
    "L_POSITION",
    "Balance sheet position",
    "L_INSTR",
    "Type of instruments",
    "REM_MATURITY",
    "Remaining maturity",
    "CURR_TYPE_BOOK",
    "Currency type of booking location",
    "L_CP_SECTOR",
    "Counterparty sector",
    "L_CP_COUNTRY",
    "Counterparty country",
    "2004-Q4",
    "2005-Q1",
    "2026-Q2",
]


def row(rep, basis, pos, sector, cp, values, bank_type="4B", instr="A", freq="Q"):
    return [
        freq,
        "Quarterly",
        "S",
        "Amounts outstanding / Stocks",
        rep,
        f"{rep} name",
        bank_type,
        "Domestic banks",
        basis,
        "basis",
        pos,
        "position",
        instr,
        "instr",
        "A",
        "All maturities",
        "TO1",
        "All currencies",
        sector,
        "sector",
        cp,
        f"{cp} name",
        *values,
    ]


def make_zip(rows):
    text = io.StringIO()
    writer = csv.writer(text)
    writer.writerow(HEADER)
    writer.writerows(rows)
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("WS_CBS_PUB_csv_col.csv", text.getvalue())
    return buffer.getvalue()


def extract(tmp_path, rows):
    source = tmp_path / "cbs.zip"
    source.write_bytes(make_zip(rows))
    out = tmp_path / "extract.csv.gz"
    summary = bis.extract(source, out)
    with gzip.open(out, "rt", newline="") as handle:
        return list(csv.DictReader(handle)), summary


def test_keeps_used_slices_from_first_quarter_and_skips_missing(tmp_path):
    rows = [
        row("GB", "U", "C", "B", "FR", ["1", "255247", "NaN"]),
        row("GB", "F", "K", "A", "5J", ["", "525004", "525004"]),
    ]
    kept, summary = extract(tmp_path, rows)
    observations = {
        (r["reporter"], r["basis"], r["position"], r["sector"], r["counterparty"], r["quarter"]): r[
            "usd_m"
        ]
        for r in kept
    }
    assert observations == {
        ("GB", "U", "C", "B", "FR", "2005-Q1"): "255247",
        ("GB", "F", "K", "A", "5J", "2005-Q1"): "525004",
        ("GB", "F", "K", "A", "5J", "2026-Q2"): "525004",
    }
    assert summary["observations"] == 3
    assert summary["names"]["FR"] == "FR name"


def test_drops_unused_slices_and_dimensions(tmp_path):
    rows = [
        row("GB", "U", "C", "B", "FR", ["", "1", ""], bank_type="4M"),
        row("GB", "U", "C", "B", "FR", ["", "1", ""], instr="G"),
        row("GB", "F", "I", "A", "FR", ["", "1", ""]),
        row("GB", "F", "K", "A", "FR", ["", "1", ""]),
        row("GB", "U", "C", "B", "FR", ["", "1", ""], freq="A"),
    ]
    kept, summary = extract(tmp_path, rows)
    assert kept == []
    assert summary["observations"] == 0

"""contagium: fetch BIS data, build the Relate store, and ask who is exposed to whom."""

from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timezone

import relate

from contagium import DATA, STORE, bis
from contagium.engine import CHAIN_READING, SCENARIO_READING, ChannelRefused, Engine

CACHE = DATA.parent / "cache"


def _pair(text: str) -> tuple[str, str]:
    creditor, _, debtor = text.upper().partition(":")
    if not (creditor and debtor):
        raise argparse.ArgumentTypeError("use CREDITOR:DEBTOR, e.g. GB:FR")
    return creditor, debtor


def _positive(text: str) -> int:
    value = int(text)
    if value < 1:
        raise argparse.ArgumentTypeError("must be 1 or more")
    return value


def _billions(usd_m: float) -> str:
    return f"${usd_m / 1e3:,.1f}B"


def fetch(_: argparse.Namespace) -> None:
    archive = CACHE / "WS_CBS_PUB_csv_col.zip"
    archive.parent.mkdir(exist_ok=True)
    source_sha = bis.fetch(archive)
    summary = bis.extract(archive, DATA / "bis_cbs_extract.csv.gz")
    record = {
        "source": bis.SOURCE_URL,
        "retrieved_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "sha256": source_sha,
        "extract_sha256": bis.sha256(DATA / "bis_cbs_extract.csv.gz"),
        "member": summary["member"],
        "first_quarter": bis.FIRST_QUARTER,
        "observations": summary["observations"],
        "attribution": "Source: Bank for International Settlements (BIS), Consolidated banking "
        "statistics. Not an official BIS product.",
    }
    (DATA / "SOURCE.json").write_text(json.dumps(record, indent=2) + "\n")
    (DATA / "names.json").write_text(
        json.dumps(summary["names"], indent=2, ensure_ascii=False) + "\n"
    )
    print(f"{summary['observations']:,} observations from {bis.SOURCE_URL}")


def build(_: argparse.Namespace) -> None:
    from contagium.store import build_from_files

    counts = build_from_files(DATA / "bis_cbs_extract.csv.gz", DATA / "names.json", STORE)
    print(f"{STORE}: " + ", ".join(f"{n:,} {name}" for name, n in counts.items()))


def run(args: argparse.Namespace) -> dict:
    engine = Engine(STORE)
    low, high = engine.band(args.quarter, args.epicenter, args.shock, args.sever, args.fails)
    result = {
        "quarter": args.quarter,
        "epicenter": low.epicenter,
        "shock": args.shock,
        "sever": [list(pair) for pair in low.severed],
        "epicenter_fails": args.fails,
        "first_round_usd_m": low.direct_usd_m,
        "single_pass_usd_m": low.total_usd_m,
        "reverberating_usd_m": high.total_usd_m,
        "coverage": low.coverage,
        "reading": SCENARIO_READING,
        "provenance": engine.provenance(),
        "systems": {
            code: {"first_round": low.h0[i], "single_pass": low.h[i], "reverberating": high.h[i]}
            for i, code in enumerate(low.codes)
        },
    }
    if args.json:
        return result
    fence = f", ring-fenced {', '.join(a + '>' + b for a, b in low.severed)}" if low.severed else ""
    fails = f", {args.epicenter} banks fail" if args.fails else ""
    print(f"{args.quarter}: {args.shock:.0%} haircut on claims on {args.epicenter}{fails}{fence}")
    print(f"  first round    {_billions(low.direct_usd_m)}")
    print(f"  with contagion {_billions(low.total_usd_m)} to {_billions(high.total_usd_m)}")
    print("  system   direct  single-pass  reverberating")
    ranked = sorted(result["systems"].items(), key=lambda kv: -kv[1]["reverberating"])
    for code, h in ranked[: args.top]:
        print(
            f"  {code:6} {h['first_round']:7.2%} {h['single_pass']:12.2%} {h['reverberating']:14.2%}"
        )
    _print_coverage(low.coverage)
    _print_reading(SCENARIO_READING)
    return result


def _print_coverage(coverage: dict) -> None:
    for fallback in coverage["totals_unpublished"]:
        counted = (
            "its interbank claims counted in its place"
            if fallback["used"] == "interbank claims"
            else "counted as zero"
        )
        print(f"  {fallback['code']}: total claims unpublished, {counted}")
    if coverage["missing_interbank_links"]:
        count = len(coverage["missing_interbank_links"])
        print(f"  {count} interbank links in this network are unpublished")
    if coverage["no_claims_published"]:
        unpublished = ", ".join(coverage["no_claims_published"])
        print(f"  no claims published by {unpublished}: counted as zero")
    for held in coverage["excluded_holders"]:
        code, refusal = held["code"], held["refusal"]
        if held["published"] == "total":
            holding = f"holds {_billions(held['claims_usd_m'])}"
        elif held["published"] == "interbank only":
            holding = f"holds only interbank claims ({_billions(held['claims_usd_m'])})"
        elif held["published"] == "immediate basis only":
            immediate = _billions(held["immediate_basis_usd_m"])
            holding = f"holds only immediate-basis claims ({immediate})"
        else:
            holding = "publishes no claims figure, only other items,"
        print(f"  {code} {holding} but is outside the model ({refusal})")


def _print_reading(reading: list[str] | str) -> None:
    for note in [reading] if isinstance(reading, str) else reading:
        print(f"  note: {note}")


def chains(args: argparse.Namespace) -> dict:
    engine = Engine(STORE)
    result = {
        **engine.explain(
            args.quarter, args.epicenter, args.shock, args.target, args.sever, args.fails, args.top
        ),
        "reading": CHAIN_READING,
        "provenance": engine.provenance(),
    }
    if args.json:
        return result
    for row in result["chains"]:
        print(f"  {' > '.join(row['chain']):24} +{row['distress']:.2%}")
    if not result["chains"]:
        print(f"  no route carries distress from {args.epicenter} to {args.target}")
    _print_coverage(result["coverage"])
    _print_reading(CHAIN_READING)
    return result


def loops(args: argparse.Namespace) -> list[dict]:
    rows = Engine(STORE).cycles(args.quarter, args.top)
    if not args.json:
        for row in rows:
            print(f"  {' > '.join(row['cycle']):18} gain {row['loop_gain']:.5f}")
    return rows


def standing(args: argparse.Namespace) -> dict:
    row = Engine(STORE).standing(args.quarter, args.code)
    if row is None:
        raise ValueError(f"unknown jurisdiction {args.code}")
    if not args.json:
        reason = f" ({row['refusal']})" if row["refusal"] else ""
        print(f"{row['code']} {row['name']}, {args.quarter}: {row['tier']}{reason}")
    return row


def serve(_: argparse.Namespace) -> None:
    from contagium.mcp_server import main as serve_mcp

    serve_mcp()


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="contagium", description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)

    commands.add_parser("fetch", help="download BIS data and write the extract").set_defaults(
        handler=fetch
    )
    commands.add_parser("build", help="build data/contagium.rl from the extract").set_defaults(
        handler=build
    )
    commands.add_parser("mcp", help="serve the store read-only over MCP (stdio)").set_defaults(
        handler=serve
    )

    def scenario(name: str, handler, summary: str) -> argparse.ArgumentParser:
        sub = commands.add_parser(name, help=summary)
        sub.add_argument("epicenter", type=str.upper)
        sub.add_argument("--quarter", default=None, help="default: the latest quarter")
        sub.add_argument("--shock", type=float, default=0.3, help="haircut between 0 and 1")
        sub.add_argument("--sever", type=_pair, action="append", default=[], metavar="A:B")
        sub.add_argument("--fails", action="store_true", help="the epicenter's banks fail")
        sub.add_argument("--top", type=_positive, default=10)
        sub.add_argument("--json", action="store_true")
        sub.set_defaults(handler=handler)
        return sub

    scenario("run", run, "shock an epicenter and propagate the losses")
    scenario("chains", chains, "name the routes to one target").add_argument(
        "--target", type=str.upper, required=True
    )

    sub = commands.add_parser("loops", help="three-way exposure loops")
    sub.add_argument("--quarter", default=None, help="default: the latest quarter")
    sub.add_argument("--top", type=_positive, default=10)
    sub.add_argument("--json", action="store_true")
    sub.set_defaults(handler=loops)

    sub = commands.add_parser("standing", help="can a system carry contagion, and why not")
    sub.add_argument("code", type=str.upper)
    sub.add_argument("--quarter", default=None, help="default: the latest quarter")
    sub.add_argument("--json", action="store_true")
    sub.set_defaults(handler=standing)
    return parser


def main(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    try:
        if getattr(args, "quarter", "") is None:
            args.quarter = Engine(STORE).latest_quarter()
        result = args.handler(args)
    except ChannelRefused as error:
        print(f"refused: {error}", file=sys.stderr)
        return 2
    except (ValueError, FileNotFoundError, relate.Error) as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    if getattr(args, "json", False):
        print(json.dumps(result, indent=2, default=float))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

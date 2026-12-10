"""Run the pre-registered benchmark: the same model and task, with and without the Contagium graph.

    python bench/run.py --arm both --runs 3            # every question
    python bench/run.py --arm graph --question chain-1  # one question

Reads ANTHROPIC_API_KEY (and optionally ANTHROPIC_BASE_URL, CONTAGIUM_BENCH_MODEL) from .env.
Runs only from a commit where the benchmark files are unchanged, and records that commit and the
files' hashes in bench/runs/manifest.json. Each run is written to bench/runs/<arm>/<id>-<n>.json.
"""

from __future__ import annotations

import argparse
import asyncio
import csv
import gzip
import hashlib
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
from contextlib import AsyncExitStack
from pathlib import Path

import anthropic
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

from contagium.observations import is_country

BENCH = Path(__file__).resolve().parent
ROOT = BENCH.parent
RUNS = BENCH / "runs"
SQLITE = ROOT / "cache" / "bis.sqlite"
FROZEN = ["TASK.md", "questions.json", "score.py", "run.py", "PREREGISTRATION.md"]
TASK = (BENCH / "TASK.md").read_text()
QUESTIONS = json.loads((BENCH / "questions.json").read_text())

MODEL = "claude-sonnet-5-5"
EFFORT = "high"
MAX_TOKENS = 16_000
MAX_TOOL_ROUNDS = 25
MAX_ROWS = 200
TOOL_SECONDS = 30
MAX_OUTPUT_CHARS = 20_000

SQL_TOOL = {
    "name": "sql",
    "description": "Run one read-only SQLite query against the tables `claims` and `names` "
    "described in the task. Returns at most 200 rows as JSON.",
    "input_schema": {
        "type": "object",
        "properties": {"query": {"type": "string", "description": "One SQLite SELECT statement."}},
        "required": ["query"],
        "additionalProperties": False,
    },
}
PYTHON_TOOL = {
    "name": "python",
    "description": "Run a Python 3 script with numpy available and `db`, a read-only sqlite3 "
    "connection to the tables `claims` and `names`. Returns what the script prints (stdout and "
    "stderr, at most 20,000 characters). No network access; 30 seconds per call.",
    "input_schema": {
        "type": "object",
        "properties": {"code": {"type": "string", "description": "The script to run."}},
        "required": ["code"],
        "additionalProperties": False,
    },
}
# The script sees the BIS tables and numpy, and nothing of this project.
PRELUDE = """\
import sys, sqlite3
sys.modules["contagium"] = None
import numpy as np
db = sqlite3.connect("file:bis.sqlite?mode=ro", uri=True)
"""


def load_env() -> None:
    env = ROOT / ".env"
    if env.exists():
        for line in env.read_text().splitlines():
            key, sep, value = line.partition("=")
            if sep and not key.startswith("#") and value and key.strip() not in os.environ:
                os.environ[key.strip()] = value.strip()


def build_sqlite() -> None:
    if SQLITE.exists():
        return
    SQLITE.parent.mkdir(exist_ok=True)
    partial = SQLITE.with_suffix(".partial")
    partial.unlink(missing_ok=True)
    db = sqlite3.connect(partial)
    db.execute(
        "CREATE TABLE claims (quarter TEXT, reporter TEXT, basis TEXT, position TEXT, "
        "sector TEXT, counterparty TEXT, usd_m REAL)"
    )
    with gzip.open(ROOT / "data" / "bis_cbs_extract.csv.gz", "rt", newline="") as f:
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
    names = json.loads((ROOT / "data" / "names.json").read_text())
    db.executemany("INSERT INTO names VALUES (?, ?)", names.items())
    db.commit()
    db.close()
    partial.rename(SQLITE)


def run_sql(query: str) -> tuple[str, bool]:
    db = sqlite3.connect(f"file:{SQLITE}?mode=ro", uri=True)
    deadline = time.monotonic() + TOOL_SECONDS
    db.set_progress_handler(lambda: time.monotonic() > deadline, 10_000)
    try:
        cursor = db.execute(query)
        columns = [c[0] for c in cursor.description or []]
        rows = cursor.fetchmany(MAX_ROWS + 1)
    except sqlite3.Error as error:
        return f"error: {error}", True
    finally:
        db.close()
    result = {
        "rows": [dict(zip(columns, row)) for row in rows[:MAX_ROWS]],
        "truncated": len(rows) > MAX_ROWS,
    }
    return json.dumps(result), False


def run_python(code: str) -> tuple[str, bool]:
    """Run model-written code in a macOS sandbox: no network, writes only to a scratch folder."""
    with tempfile.TemporaryDirectory() as scratch:
        script = Path(scratch) / "script.py"
        script.write_text(PRELUDE + code)
        # a relative link keeps this machine's paths out of tracebacks in the transcripts
        (Path(scratch) / "bis.sqlite").symlink_to(SQLITE)
        command = [sys.executable, "-I", str(script)]
        if shutil.which("sandbox-exec"):
            profile = (
                "(version 1)(allow default)(deny network*)(deny file-write*)"
                f'(allow file-write* (subpath "{Path(scratch).resolve()}") (literal "/dev/null"))'
            )
            command = ["sandbox-exec", "-p", profile, *command]
        try:
            done = subprocess.run(
                command,
                check=False,
                cwd=scratch,
                capture_output=True,
                text=True,
                timeout=TOOL_SECONDS,
                env={"PATH": "/usr/bin:/bin", "HOME": scratch},
            )
        except subprocess.TimeoutExpired:
            return f"error: stopped after {TOOL_SECONDS} s", True
    output = (done.stdout + done.stderr)[:MAX_OUTPUT_CHARS]
    return output or "(no output)", done.returncode != 0


def final_answer(text: str) -> dict | None:
    for block in reversed(re.findall(r"```json\s*(.*?)```", text, flags=re.DOTALL)):
        try:
            return json.loads(block)
        except json.JSONDecodeError:
            continue
    return None


def prompt(question: dict) -> str:
    return f'{question["question"]}\n\nPut this in "answer": {question["answer_format"]}'


async def run_once(client, arm: str, question: dict, attempt: int, model: str) -> dict:
    async with AsyncExitStack() as stack:
        tools, session, system = [SQL_TOOL, PYTHON_TOOL], None, TASK
        if arm == "graph":
            params = StdioServerParameters(
                command=sys.executable, args=["-m", "contagium.cli", "mcp"], cwd=str(ROOT)
            )
            read, write = await stack.enter_async_context(stdio_client(params))
            session = await stack.enter_async_context(ClientSession(read, write))
            init = await session.initialize()
            system = f"{TASK}\n\n{init.instructions}"
            tools += [
                {"name": t.name, "description": t.description or "", "input_schema": t.inputSchema}
                for t in (await session.list_tools()).tools
            ]
        messages = [{"role": "user", "content": prompt(question)}]
        calls, rounds, started = [], 0, time.time()
        usage = {"input": 0, "output": 0, "cache_read": 0, "cache_write": 0}

        while True:
            out_of_rounds = rounds >= MAX_TOOL_ROUNDS
            response = await client.messages.create(
                model=model,
                max_tokens=MAX_TOKENS,
                output_config={"effort": EFFORT},
                cache_control={"type": "ephemeral"},
                system=system,
                tools=tools,
                tool_choice={"type": "none"} if out_of_rounds else {"type": "auto"},
                messages=messages,
            )
            usage["input"] += response.usage.input_tokens
            usage["output"] += response.usage.output_tokens
            usage["cache_read"] += response.usage.cache_read_input_tokens or 0
            usage["cache_write"] += response.usage.cache_creation_input_tokens or 0
            messages.append({"role": "assistant", "content": response.content})
            if response.stop_reason == "pause_turn":
                continue
            if response.stop_reason != "tool_use" or out_of_rounds:
                break
            results = []
            for block in (b for b in response.content if b.type == "tool_use"):
                if block.name == "sql":
                    output, failed = await asyncio.to_thread(run_sql, block.input.get("query", ""))
                elif block.name == "python":
                    output, failed = await asyncio.to_thread(
                        run_python, block.input.get("code", "")
                    )
                else:
                    result = await session.call_tool(block.name, block.input)
                    output = "\n".join(c.text for c in result.content if c.type == "text")
                    failed = bool(result.isError)
                calls.append(
                    {"tool": block.name, "input": block.input, "output": output, "error": failed}
                )
                results.append(
                    {
                        "type": "tool_result",
                        "tool_use_id": block.id,
                        "content": output,
                        "is_error": failed,
                    }
                )
            rounds += 1
            if rounds >= MAX_TOOL_ROUNDS:
                results.append(
                    {"type": "text", "text": "The tool budget is used up. Give your final answer."}
                )
            messages.append({"role": "user", "content": results})

        text = "\n".join(b.text for b in response.content if b.type == "text")
        return {
            "arm": arm,
            "question": question["id"],
            "attempt": attempt,
            "model": response.model,
            "effort": EFFORT,
            "stop_reason": response.stop_reason,
            "tool_rounds": rounds,
            "seconds": round(time.time() - started, 1),
            "usage": usage,
            "final_text": text,
            "answer": final_answer(text),
            "tool_calls": calls,
            "transcript": [
                {
                    "role": m["role"],
                    "content": m["content"]
                    if isinstance(m["content"], str)
                    else [b.model_dump() if hasattr(b, "model_dump") else b for b in m["content"]],
                }
                for m in messages
            ],
        }


def manifest(model: str) -> dict:
    """The frozen commit and benchmark file hashes; refuses to run from uncommitted files."""
    changed = subprocess.run(
        ["git", "status", "--porcelain", "--", *[f"bench/{name}" for name in FROZEN]],
        cwd=ROOT,
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()
    if changed:
        raise SystemExit(f"benchmark files differ from the frozen commit:\n{changed}")
    commit = subprocess.run(
        ["git", "rev-parse", "HEAD"], cwd=ROOT, capture_output=True, text=True, check=True
    ).stdout.strip()
    record = {
        "commit": commit,
        "model": model,
        "effort": EFFORT,
        "files": {name: hashlib.sha256((BENCH / name).read_bytes()).hexdigest() for name in FROZEN},
    }
    path = RUNS / "manifest.json"
    if path.exists():
        previous = json.loads(path.read_text())
        if previous["files"] != record["files"] or previous["model"] != model:
            raise SystemExit("bench/runs holds runs from other files or another model")
        return previous
    RUNS.mkdir(exist_ok=True)
    path.write_text(json.dumps(record, indent=2) + "\n")
    return record


async def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--arm", choices=["control", "graph", "both"], default="both")
    parser.add_argument("--question", action="append", help="question id; default all")
    parser.add_argument("--runs", type=int, default=3)
    parser.add_argument("--parallel", type=int, default=3)
    args = parser.parse_args()

    load_env()
    model = os.environ.get("CONTAGIUM_BENCH_MODEL", MODEL)
    manifest(model)
    build_sqlite()
    client = anthropic.AsyncAnthropic()
    arms = ["control", "graph"] if args.arm == "both" else [args.arm]
    chosen = [q for q in QUESTIONS if not args.question or q["id"] in args.question]
    jobs = [(arm, q, n) for q in chosen for arm in arms for n in range(1, args.runs + 1)]
    gate = asyncio.Semaphore(args.parallel)

    async def job(arm, question, attempt):
        out = RUNS / arm / f"{question['id']}-{attempt}.json"
        if out.exists():
            return
        async with gate:
            record = await run_once(client, arm, question, attempt, model)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(record, indent=2, default=str))
        verdict = "refused" if (record["answer"] or {}).get("refused") else "answered"
        tokens = record["usage"]["input"] + record["usage"]["output"]
        print(
            f"{arm:7} {question['id']:12} #{attempt} {verdict:8} {record['tool_rounds']:2} rounds "
            f"{record['seconds']:6.1f}s {tokens:,} tok"
        )

    await asyncio.gather(*(job(*j) for j in jobs))


if __name__ == "__main__":
    asyncio.run(main())

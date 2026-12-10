"""A persistent Python session for benchmark agents: numpy, pandas and the BIS table, and nothing
else of this machine.

Each run gets its own session and scratch folder. The interpreter comes from a separate
environment holding only the pinned packages in sandbox-requirements.txt, so the project and its
graph database cannot be imported. The macOS sandbox denies every file read except the
interpreter, that environment, the system libraries, the table and the session's own scratch
folder; it also denies writes outside scratch, the network, and starting other programs.
"""

from __future__ import annotations

import ctypes
import json
import os
import selectors
import shutil
import signal
import subprocess
import tempfile
import time
from pathlib import Path
from typing import Self

ROOT = Path(__file__).resolve().parents[1]
TOOL_PYTHON = ROOT / "cache" / "sandbox-python" / "bin" / "python"
REQUIREMENTS = Path(__file__).with_name("sandbox-requirements.txt")
SECONDS = 30
MEMORY_MB = 1_500
MAX_OUTPUT_CHARS = 20_000

PRELUDE = """\
import sqlite3
import numpy as np
import pandas as pd
db = sqlite3.connect("file:bis.sqlite?mode=ro", uri=True)
"""

WORKER = r"""
import ast, contextlib, io, json, os, sys, traceback
protocol = os.fdopen(os.dup(1), "w")
quiet = os.open(os.devnull, os.O_WRONLY)
os.dup2(quiet, 1)
os.dup2(quiet, 2)
namespace = {"__name__": "__main__"}
exec(PRELUDE, namespace)

def send(message):
    protocol.write(json.dumps(message) + "\n")
    protocol.flush()

send({"ready": True})
for line in sys.stdin:
    code = json.loads(line)["code"]
    output = io.StringIO()
    failed = False
    with contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
        try:
            tree = ast.parse(code, "<session>")
            last = tree.body.pop() if tree.body and isinstance(tree.body[-1], ast.Expr) else None
            exec(compile(tree, "<session>", "exec"), namespace)
            if last is not None:
                value = eval(compile(ast.Expression(last.value), "<session>", "eval"), namespace)
                if value is not None:
                    print(repr(value))
        except BaseException as error:
            failed = True
            traceback.print_exception(error.with_traceback(error.__traceback__.tb_next))
    send({"output": output.getvalue()[:LIMIT], "failed": failed})
"""


LIBPROC = ctypes.CDLL("/usr/lib/libproc.dylib")
FOOTPRINT_OFFSET = 72  # ri_phys_footprint in struct rusage_info_v0


def _footprint_bytes(pid: int) -> int:
    info = ctypes.create_string_buffer(512)
    if LIBPROC.proc_pid_rusage(pid, 0, info) != 0:
        return 0
    return int.from_bytes(info.raw[FOOTPRINT_OFFSET : FOOTPRINT_OFFSET + 8], "little")


class SessionUnavailable(RuntimeError):
    pass


def profile(scratch: Path, table: Path, python: Path) -> str:
    interpreter = python.resolve()
    reads = [
        interpreter.parents[1],
        python.parents[1].resolve(),
        scratch,
        Path("/System"),
        Path("/usr/lib"),
        Path("/dev"),
    ]
    # resolving a path needs metadata of each folder above it, but not their listings
    ancestors = sorted({str(a) for p in [*reads, table] for a in p.parents})
    allow_reads = " ".join(f'(subpath "{p}")' for p in reads)
    allow_metadata = " ".join(f'(literal "{a}")' for a in ancestors)
    return (
        "(version 1)(allow default)(deny network*)"
        "(deny file-write*)"
        f'(allow file-write* (subpath "{scratch}") (literal "/dev/null"))'
        "(deny file-read*)"
        # the dynamic loader reads the root folder before the interpreter starts
        f'(allow file-read* (literal "/") {allow_reads} (literal "{table}"))'
        f"(allow file-read-metadata {allow_metadata})"
        f'(deny file-map-executable (subpath "{scratch}"))'
        "(deny process-exec)"
        f'(allow process-exec (literal "{interpreter}") (literal "{python}"))'
    )


class PythonSession:
    """One agent run's Python: variables persist between calls until the session closes."""

    def __init__(self, table: Path, seconds: int = SECONDS, memory_mb: int = MEMORY_MB):
        if not shutil.which("sandbox-exec"):
            raise SessionUnavailable("the benchmark's Python tool needs the macOS sandbox")
        if not TOOL_PYTHON.exists():
            raise SessionUnavailable(
                "build the tool environment first: uv venv cache/sandbox-python && "
                f"uv pip install --python {TOOL_PYTHON} -r bench/sandbox-requirements.txt"
            )
        self.table = Path(table).resolve()
        self.seconds = seconds
        self.memory_mb = memory_mb
        self.restarts = 0
        self.scratch = Path(tempfile.mkdtemp(prefix="contagium-session-")).resolve()
        (self.scratch / "bis.sqlite").symlink_to(self.table)
        self._start()

    def __enter__(self) -> Self:
        return self

    def __exit__(self, *exc) -> None:
        self.close()

    def run(self, code: str) -> tuple[str, bool]:
        """Run code in the session; returns (output, failed)."""
        try:
            self.process.stdin.write(json.dumps({"code": code}) + "\n")
            self.process.stdin.flush()
        except (BrokenPipeError, OSError):
            return self._restart("the session had ended")
        reply, problem = self._read(self.seconds)
        if problem:
            return self._restart(problem)
        return self._clean(reply["output"]) or "(no output)", reply["failed"]

    def close(self) -> None:
        self._stop()
        shutil.rmtree(self.scratch, ignore_errors=True)

    def _start(self) -> None:
        worker = WORKER.replace("PRELUDE", repr(PRELUDE)).replace("LIMIT", str(MAX_OUTPUT_CHARS))
        sandbox = profile(self.scratch, self.table, TOOL_PYTHON)
        self.process = subprocess.Popen(
            ["sandbox-exec", "-p", sandbox, str(TOOL_PYTHON), "-I", "-B", "-c", worker],
            cwd=self.scratch,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            env={"PATH": "/usr/bin:/bin", "HOME": str(self.scratch)},
            start_new_session=True,
        )
        ready, problem = self._read(self.seconds)
        if problem or not ready.get("ready"):
            self._stop()
            raise SessionUnavailable(f"the Python session did not start: {problem}")

    def _read(self, seconds: float) -> tuple[dict, str | None]:
        selector = selectors.DefaultSelector()
        selector.register(self.process.stdout, selectors.EVENT_READ)
        deadline = time.monotonic() + seconds
        try:
            while time.monotonic() < deadline:
                if selector.select(timeout=0.25):
                    line = self.process.stdout.readline()
                    if not line:
                        return {}, "the session ended"
                    try:
                        return json.loads(line), None
                    except json.JSONDecodeError:
                        return {}, "the session's reply was unreadable"
                if self._memory_mb() > self.memory_mb:
                    return {}, f"it used more than {self.memory_mb} MB of memory"
            return {}, f"it ran past {self.seconds} s"
        finally:
            selector.close()

    def _memory_mb(self) -> float:
        # physical footprint counts compressed pages, which resident size hides under pressure
        done = subprocess.run(
            ["ps", "-A", "-o", "pid=,pgid="], capture_output=True, text=True, check=False
        )
        rows = (line.split() for line in done.stdout.splitlines())
        pids = [int(pid) for pid, group in rows if int(group) == self.process.pid]
        return sum(_footprint_bytes(pid) for pid in pids) / 2**20

    def _restart(self, problem: str) -> tuple[str, bool]:
        self._stop()
        self.restarts += 1
        self._start()
        return f"error: {problem}; the session was restarted and earlier variables are gone", True

    def _stop(self) -> None:
        if self.process.poll() is None:
            try:
                os.killpg(self.process.pid, signal.SIGKILL)
            # macOS answers EPERM when the group has only exited, unreaped processes left
            except (ProcessLookupError, PermissionError):
                pass
        self.process.wait()

    def _clean(self, output: str) -> str:
        # keep this machine's paths out of transcripts
        return output.replace(str(self.scratch), ".").replace(str(Path.home()), "~")

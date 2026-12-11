"""A persistent Python session for benchmark agents: numpy, pandas and the BIS table, and nothing
else of this machine.

Each run gets its own session. The interpreter comes from a separate environment holding only the
pinned packages in sandbox-requirements.txt, so the project and its graph database cannot be
imported. The macOS sandbox lets the session read only the interpreter, that environment, the
system libraries, a few devices, the table and its own working folder. It cannot write files,
reach the network, start or fork processes, signal or inspect any process but itself, look up
system services, or share memory with anything.

Between calls the worker is stopped, so nothing it started can run while the model thinks. A
guardian process outside the sandbox kills the worker if the harness dies.

The reply token only separates the worker's replies from other bytes on the channel. Code in the
session runs in the worker's process and can always misreport its own output; it cannot reach
anything else.
"""

from __future__ import annotations

import ctypes
import json
import os
import re
import secrets
import select
import shutil
import signal
import socket
import subprocess
import sys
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
# a reply is JSON with UTF-8 text; the worst character, an escaped control code, takes 6 bytes
MAX_REPLY_BYTES = 6 * MAX_OUTPUT_CHARS + 4_096
DEVICES = ("/dev", "/dev/null", "/dev/zero", "/dev/random", "/dev/urandom")

PRELUDE = """\
import sqlite3
import numpy as np
import pandas as pd

_connect = sqlite3.connect


def _in_memory_connect(*args, **kwargs):
    connection = _connect(*args, **kwargs)
    connection.execute("PRAGMA temp_store = MEMORY")
    return connection


sqlite3.connect = _in_memory_connect
db = sqlite3.connect("file:bis.sqlite?mode=ro", uri=True)
"""

WORKER = r"""
import ast, contextlib, io, json, os, sys, traceback
protocol = os.fdopen(os.dup(1), "w", encoding="utf-8", errors="replace")
quiet = os.open(os.devnull, os.O_WRONLY)
os.dup2(quiet, 1)
os.dup2(quiet, 2)
namespace = {"__name__": "__main__"}
exec(PRELUDE, namespace)

def send(token, output, failed):
    reply = {"token": token, "output": output, "failed": failed}
    protocol.write("\n" + json.dumps(reply, ensure_ascii=False) + "\n")
    protocol.flush()

send("ready", "", False)
for line in sys.stdin:
    request = json.loads(line)
    output = io.StringIO()
    failed = False
    with contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
        try:
            tree = ast.parse(request["code"], "<session>")
            last = tree.body.pop() if tree.body and isinstance(tree.body[-1], ast.Expr) else None
            exec(compile(tree, "<session>", "exec"), namespace)
            if last is not None:
                value = eval(compile(ast.Expression(last.value), "<session>", "eval"), namespace)
                if value is not None:
                    print(repr(value))
        except BaseException as error:
            failed = True
            traceback.print_exception(error.with_traceback(error.__traceback__.tb_next))
    send(request["token"], output.getvalue()[:LIMIT], failed)
"""

GUARDIAN = r"""
import os, shutil, signal, sys, time
harness, worker, folder = int(sys.argv[1]), int(sys.argv[2]), sys.argv[3]
while os.getppid() == harness:
    time.sleep(0.5)
try:
    os.killpg(worker, signal.SIGKILL)
except OSError:
    pass
shutil.rmtree(folder, ignore_errors=True)
"""

LIBPROC = ctypes.CDLL("/usr/lib/libproc.dylib")
LIBC = ctypes.CDLL(None)
PT_KILL = 8
REAP_SECONDS = 5
FOOTPRINT_OFFSET = 72  # ri_phys_footprint in struct rusage_info_v0
PROC_PIDTBSDINFO = 3
PROC_FLAG_TRACED = 0x2  # pbi_flags, the first field of struct proc_bsdinfo


def _traced(pid: int) -> bool:
    info = ctypes.create_string_buffer(256)
    if LIBPROC.proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, info, len(info)) <= 0:
        return False
    return bool(int.from_bytes(info.raw[:4], "little") & PROC_FLAG_TRACED)


def _footprint_bytes(pid: int) -> int:
    info = ctypes.create_string_buffer(512)
    if LIBPROC.proc_pid_rusage(pid, 0, info) != 0:
        return 0
    return int.from_bytes(info.raw[FOOTPRINT_OFFSET : FOOTPRINT_OFFSET + 8], "little")


class SessionUnavailable(RuntimeError):
    pass


def _quoted(path: Path | str) -> str:
    text = str(path)
    if '"' in text or "\\" in text:
        raise SessionUnavailable(f"the sandbox cannot name a path containing quotes: {text}")
    return f'"{text}"'


def profile(folder: Path, table: Path, python: Path) -> str:
    interpreter = python.resolve()
    reads = [
        interpreter.parents[1],
        python.parents[1].resolve(),
        folder,
        Path("/System"),
        Path("/usr/lib"),
        Path("/dev/fd"),
    ]
    # resolving a path needs metadata of each folder above it, but not their listings
    ancestors = sorted({str(a) for p in [*reads, table] for a in p.parents})
    allow_reads = " ".join(f"(subpath {_quoted(p)})" for p in reads)
    devices = " ".join(f"(literal {_quoted(d)})" for d in DEVICES)
    allow_metadata = " ".join(f"(literal {_quoted(a)})" for a in ancestors)
    return (
        "(version 1)(allow default)(deny network*)"
        '(deny file-write*)(allow file-write* (literal "/dev/null"))'
        "(deny file-read*)"
        # without reading the root folder the interpreter aborts before it starts
        f'(allow file-read* (literal "/") {allow_reads} {devices} (literal {_quoted(table)}))'
        f"(allow file-read-metadata {allow_metadata})"
        f"(deny file-map-executable (subpath {_quoted(folder)}))"
        "(deny process-fork)"
        "(deny process-exec)"
        f"(allow process-exec (literal {_quoted(interpreter)}) (literal {_quoted(python)}))"
        "(deny signal)(allow signal (target self))"
        # other processes' arguments, environment and listing; the interpreter needs the host name,
        # so transcripts have it replaced instead
        "(deny process-info*)(allow process-info* (target self))"
        '(deny sysctl-read (sysctl-name-prefix "kern.proc"))'
        "(deny mach-lookup)(deny mach-task-name)"
        # hardware serial and UUID, network interfaces and addresses, and preferences
        "(deny iokit-open)(deny iokit-get-properties)(deny system-socket)"
        "(deny user-preference-read)"
        '(deny sysctl-read (sysctl-name-prefix "net.route")'
        ' (sysctl-name-prefix "net.link.generic.system.port_used")'
        ' (sysctl-name "kern.uuid") (sysctl-name "kern.bootsessionuuid") (sysctl-name "kern.hostid")'
        ' (sysctl-name "kern.bootuuid") (sysctl-name "kern.apfsprebootuuid")'
        ' (sysctl-name "kern.targetsystemvolgroupuuid") (sysctl-name "kern.kernelcacheuuid")'
        ' (sysctl-name "kern.filesetuuid") (sysctl-name "kern.ipc.io_policy.uuid")'
        ' (sysctl-name "hw.model") (sysctl-name "hw.targettype") (sysctl-name "hw.target"))'
        "(deny ipc-posix-shm*)(deny ipc-posix-sem)"
        "(deny ipc-sysv-shm)(deny ipc-sysv-sem)(deny ipc-sysv-msg)"
    )


def _reap(process: subprocess.Popen) -> None:
    """Collect a killed worker. Code that asked to be traced makes the harness its tracer as well as
    its parent: the worker reports stops instead of dying, may ignore a first kill, and its exit is
    reported once to each role. So kill on every pass and collect until nothing is left."""
    deadline = time.monotonic() + REAP_SECONDS
    while time.monotonic() < deadline:
        try:
            pid, status = os.waitpid(process.pid, os.WNOHANG)
        except ChildProcessError:
            return
        if pid and (os.WIFEXITED(status) or os.WIFSIGNALED(status)):
            process.returncode = os.waitstatus_to_exitcode(status)
            continue
        LIBC.ptrace(PT_KILL, process.pid, None, 0)
        try:
            os.kill(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        time.sleep(0.02)
    raise SessionUnavailable(f"the Python worker {process.pid} could not be stopped")


def _identity_patterns() -> list[tuple[re.Pattern, str]]:
    """This machine's host name, hardware addresses and network addresses in the text forms code
    usually prints them in. The sandbox cannot hide them: a plain socket's ioctl reads them."""
    patterns = []
    host = socket.gethostname()
    for name in sorted({host, host.split(".")[0]}, key=len, reverse=True):
        parts = [re.escape(part) for part in re.split(r"[-_. ]", name) if part]
        if len("".join(parts)) < 4:
            continue
        body = "[-_. ]?".join(parts)
        # a short name is only replaced as a whole word, so it cannot eat into ordinary words
        pattern = body if len(name) >= 8 else rf"(?<![\w-]){body}(?![\w-])"
        patterns.append((re.compile(pattern, re.IGNORECASE), "<host>"))
    listing = subprocess.run(["/sbin/ifconfig"], capture_output=True, text=True, check=False).stdout
    for mac in sorted(set(re.findall(r"\bether ([0-9a-f:]{17})", listing))):
        if mac != "00:00:00:00:00:00":
            octets = mac.split(":")
            patterns.append((re.compile("[-:]?".join(octets), re.IGNORECASE), "<mac>"))
    for address in sorted(set(re.findall(r"\binet6? ([0-9a-f:.]+)", listing))):
        if address not in ("127.0.0.1", "::1"):
            pattern = rf"(?<![\w.:]){re.escape(address)}(?![\w:]|\.\d)"
            patterns.append((re.compile(pattern, re.IGNORECASE), "<address>"))
    return patterns


def _reply(line: bytes, token: str) -> dict | None:
    """The worker's reply to this call, or None for anything else on the channel."""
    try:
        reply = json.loads(line)
    # malformed text, numbers past the conversion limit and deep nesting are all just noise
    except (ValueError, RecursionError):
        return None
    valid = (
        isinstance(reply, dict)
        and reply.get("token") == token
        and isinstance(reply.get("output"), str)
        and isinstance(reply.get("failed"), bool)
    )
    return reply if valid else None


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
        self.process = self.guardian = None
        created = tempfile.mkdtemp(prefix="contagium-session-")
        self.folder = Path(created).resolve()
        aliases = {
            created: ".",
            str(self.folder): ".",
            str(self.table): "bis.sqlite",
            str(Path(table)): "bis.sqlite",
            str(TOOL_PYTHON.parents[1]): "<python>",
            str(TOOL_PYTHON.resolve().parents[1]): "<python>",
            str(Path.home()): "~",
        }
        self._aliases = sorted(aliases.items(), key=lambda pair: -len(pair[0]))
        self._identity = _identity_patterns()
        try:
            (self.folder / "bis.sqlite").symlink_to(self.table)
            self._start()
        except BaseException:
            try:
                self._stop()
            finally:
                shutil.rmtree(self.folder, ignore_errors=True)
            raise

    def __enter__(self) -> Self:
        return self

    def __exit__(self, *exc) -> None:
        self.close()

    def run(self, code: str) -> tuple[str, bool]:
        """Run code in the session; returns (output, failed)."""
        if self.process is None:
            raise SessionUnavailable("the session is closed")
        if self.guardian.poll() is not None:
            self._guard()
        changed = self._changed()
        if changed:
            return self._restart(changed)
        token = secrets.token_hex(8)
        deadline = time.monotonic() + self.seconds
        self._signal(signal.SIGCONT)
        problem = self._write(json.dumps({"code": code, "token": token}).encode() + b"\n", deadline)
        reply, problem = (None, problem) if problem else self._read(token, deadline)
        if problem:
            return self._restart(problem)
        self._signal(signal.SIGSTOP)
        output = self._clean(reply["output"][:MAX_OUTPUT_CHARS])
        return output or "(no output)", reply["failed"]

    def close(self) -> None:
        try:
            self._stop()
        finally:
            shutil.rmtree(self.folder, ignore_errors=True)

    def _start(self) -> None:
        worker = WORKER.replace("PRELUDE", repr(PRELUDE)).replace("LIMIT", str(MAX_OUTPUT_CHARS))
        sandbox = profile(self.folder, self.table, TOOL_PYTHON)
        self.process = subprocess.Popen(
            ["sandbox-exec", "-p", sandbox, str(TOOL_PYTHON), "-I", "-B", "-c", worker],
            cwd=self.folder,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            env={"PATH": "/usr/bin:/bin", "HOME": str(self.folder)},
            start_new_session=True,
        )
        self._guard()
        os.set_blocking(self.process.stdin.fileno(), False)
        os.set_blocking(self.process.stdout.fileno(), False)
        self._buffer = b""
        _, problem = self._read("ready", time.monotonic() + self.seconds)
        if problem:
            self._stop()
            raise SessionUnavailable(f"the Python session did not start: {problem}")
        self._signal(signal.SIGSTOP)

    def _guard(self) -> None:
        self.guardian = subprocess.Popen(
            [
                sys.executable,
                "-I",
                "-c",
                GUARDIAN,
                str(os.getpid()),
                str(self.process.pid),
                str(self.folder),
            ],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )

    def _write(self, data: bytes, deadline: float) -> str | None:
        stdin = self.process.stdin.fileno()
        while data:
            if time.monotonic() >= deadline:
                return f"it ran past {self.seconds} s"
            if select.select([], [stdin], [], 0.25)[1]:
                try:
                    data = data[os.write(stdin, data) :]
                except BlockingIOError:
                    continue
                except OSError:
                    return "the session had ended"
        return None

    def _read(self, token: str, deadline: float) -> tuple[dict | None, str | None]:
        stdout = self.process.stdout.fileno()
        while time.monotonic() < deadline:
            if self._over_memory():
                return None, f"it used more than {self.memory_mb} MB of memory"
            if select.select([stdout], [], [], 0.25)[0]:
                try:
                    chunk = os.read(stdout, 65_536)
                except BlockingIOError:
                    chunk = None
                if chunk == b"":
                    return None, "the session ended"
                self._buffer += chunk or b""
                while b"\n" in self._buffer:
                    line, self._buffer = self._buffer.split(b"\n", 1)
                    if reply := _reply(line, token):
                        if self._over_memory():
                            return None, f"it used more than {self.memory_mb} MB of memory"
                        return reply, None
                if len(self._buffer) > MAX_REPLY_BYTES:
                    return None, "the session's reply was unreadable"
        return None, f"it ran past {self.seconds} s"

    def _over_memory(self) -> bool:
        return _footprint_bytes(self.process.pid) / 2**20 > self.memory_mb

    def _signal(self, number: int) -> None:
        try:
            os.kill(self.process.pid, number)
        except ProcessLookupError:
            pass

    def _changed(self) -> str | None:
        """Between calls the worker is stopped and unchanged, unless it put itself under a
        debugger or died; either way it cannot run the next call. The kernel marks a traced
        process at once, so the flag is read rather than waiting for the stop to be reported."""
        if _traced(self.process.pid):
            return "the session put itself under a debugger"
        try:
            pid, status = os.waitpid(self.process.pid, os.WNOHANG)
        except ChildProcessError:
            return "the session ended"
        if not pid:
            return None
        if os.WIFEXITED(status) or os.WIFSIGNALED(status):
            self.process.returncode = os.waitstatus_to_exitcode(status)
            return "the session ended"
        return "the session put itself under a debugger"

    def _restart(self, problem: str) -> tuple[str, bool]:
        self._stop()
        self.restarts += 1
        self._start()
        return f"error: {problem}; the session was restarted and earlier variables are gone", True

    def _stop(self) -> None:
        process, self.process = self.process, None
        guardian, self.guardian = self.guardian, None
        try:
            if process is not None:
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                # macOS answers EPERM when the group has only exited, unreaped processes left
                except (ProcessLookupError, PermissionError):
                    pass
                try:
                    _reap(process)
                finally:
                    process.stdin.close()
                    process.stdout.close()
        finally:
            if guardian is not None:
                guardian.kill()
                guardian.wait()

    def _clean(self, output: str) -> str:
        # keep this machine's paths and names out of transcripts
        for path, alias in self._aliases:
            output = output.replace(path, alias)
        for pattern, alias in self._identity:
            output = pattern.sub(alias, output)
        return output

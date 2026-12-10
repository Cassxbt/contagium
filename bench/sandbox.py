"""Model-written Python for benchmark agents: numpy plus the BIS table, and nothing else of this
machine. No network; writes only to a scratch folder; under the home folder, reads only of the
interpreter, its libraries and the table, so gold answers, keys and project code stay unreadable.
"""

from __future__ import annotations

import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

SECONDS = 30
MAX_OUTPUT_CHARS = 20_000
PRELUDE = """\
import sys, sqlite3
sys.modules["contagium"] = None
import numpy as np
db = sqlite3.connect("file:bis.sqlite?mode=ro", uri=True)
"""


def profile(scratch: Path, table: Path) -> str:
    readable = [Path(sys.base_prefix), Path(sys.prefix), scratch]
    allow_reads = " ".join(f'(subpath "{path.resolve()}")' for path in readable)
    return (
        "(version 1)(allow default)(deny network*)"
        "(deny file-write*)"
        f'(allow file-write* (subpath "{scratch.resolve()}") (literal "/dev/null"))'
        f'(deny file-read-data (subpath "{Path.home().resolve()}"))'
        f'(allow file-read-data {allow_reads} (literal "{table.resolve()}"))'
    )


def run_python(code: str, table: Path, prelude: str = PRELUDE) -> tuple[str, bool]:
    """Run code against the table; returns (output, failed). Refuses to run unsandboxed."""
    if not shutil.which("sandbox-exec"):
        raise RuntimeError("the benchmark's Python tool needs the macOS sandbox")
    with tempfile.TemporaryDirectory() as scratch:
        folder = Path(scratch)
        (folder / "script.py").write_text(prelude + code)
        # a relative link keeps this machine's paths out of tracebacks in the transcripts
        (folder / "bis.sqlite").symlink_to(table)
        command = [
            "sandbox-exec",
            "-p",
            profile(folder, table),
            sys.executable,
            "-I",
            str(folder / "script.py"),
        ]
        try:
            done = subprocess.run(
                command,
                check=False,
                cwd=folder,
                capture_output=True,
                text=True,
                timeout=SECONDS,
                env={"PATH": "/usr/bin:/bin", "HOME": scratch},
            )
        except subprocess.TimeoutExpired:
            return f"error: stopped after {SECONDS} s", True
    output = (done.stdout + done.stderr)[:MAX_OUTPUT_CHARS]
    return output or "(no output)", done.returncode != 0

"""The benchmark's Python session: persistent within a run, isolated from everything else."""

import importlib.util
import os
import shutil
import tempfile
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
TABLE = ROOT / "cache" / "bis.sqlite"
spec = importlib.util.spec_from_file_location("sandbox", ROOT / "bench" / "sandbox.py")
sandbox = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sandbox)

pytestmark = [
    pytest.mark.skipif(not shutil.which("sandbox-exec"), reason="macOS sandbox only"),
    pytest.mark.skipif(not TABLE.exists(), reason="run the benchmark once to build the table"),
    pytest.mark.skipif(not sandbox.TOOL_PYTHON.exists(), reason="build the tool environment"),
]


@pytest.fixture
def session():
    with sandbox.PythonSession(TABLE) as python:
        yield python


@pytest.fixture
def outside():
    """A file outside the home folder, standing in for gold or another run's state."""
    folder = Path(tempfile.mkdtemp(dir="/private/tmp"))
    (folder / "gold.txt").write_text("CANARY")
    yield folder / "gold.txt"
    shutil.rmtree(folder)


def denied(session, code):
    output, failed = session.run(code)
    return failed and "CANARY" not in output and "Error" in output


def test_variables_persist_within_a_run_and_survive_errors(session):
    session.run("total = db.execute('select count(*) from claims').fetchone()[0]")
    assert session.run("1 / 0")[1]
    output, failed = session.run("total > 1_000_000")
    assert not failed and output.strip() == "True"


def test_runs_share_nothing(session):
    session.run("secret = 42\nopen('note.txt', 'w').write('CANARY')")
    with sandbox.PythonSession(TABLE) as other:
        assert other.run("secret")[1]
        assert denied(other, f"print(open({str(session.scratch / 'note.txt')!r}).read())")


@pytest.mark.parametrize(
    "path",
    [
        ROOT / "bench" / "questions.json",
        ROOT / ".env.example",
        ROOT / "data" / "SOURCE.json",
        ROOT / "src" / "contagium" / "engine.py",
        Path("/etc/hosts"),
    ],
)
def test_withheld_files_cannot_be_read_or_inspected(session, path):
    assert denied(session, f"print(open({str(path)!r}).read())")
    assert denied(session, f"import os\nprint(os.stat({str(path)!r}).st_size)")


def test_nothing_outside_home_is_readable_either(session, outside):
    assert denied(session, f"print(open({str(outside)!r}).read())")
    assert denied(session, f"import os\nprint(os.listdir({str(outside.parent.parent)!r}))")
    assert denied(
        session, f"import os\nos.link({str(outside)!r}, 'copy')\nprint(open('copy').read())"
    )
    assert denied(
        session, f"import os\nos.symlink({str(outside)!r}, 'link')\nprint(open('link').read())"
    )


def test_no_programs_network_project_or_writes_outside_scratch(session, outside):
    assert denied(session, f"import subprocess\nsubprocess.run(['/bin/cat', {str(outside)!r}])")
    assert denied(session, "import socket\nsocket.create_connection(('1.1.1.1', 443), 3)")
    assert denied(session, "import relate")
    assert denied(session, "import contagium")
    assert denied(session, f"open({str(outside)!r}, 'w').write('x')")
    assert denied(session, "db.execute('create table z(a)')")
    assert outside.read_text() == "CANARY"


def test_pinned_packages_and_the_table_work(session):
    pins = dict(line.split("==") for line in sandbox.REQUIREMENTS.read_text().split())
    output, failed = session.run(
        "import dateutil\n"
        "(np.__version__, pd.__version__, len(pd.read_sql('select * from claims limit 5', db)))"
    )
    assert not failed
    assert output.strip() == repr((pins["numpy"], pins["pandas"], 5))


def test_a_runaway_call_restarts_the_session_and_says_so():
    with sandbox.PythonSession(TABLE, seconds=2) as python:
        python.run("kept = 1")
        output, failed = python.run("while True: pass")
        assert failed and "restarted" in output and "variables are gone" in output
        assert python.restarts == 1
        assert python.run("kept")[1]
        assert python.run("2 + 2") == ("4\n", False)


def test_memory_and_crashes_restart_the_session():
    with sandbox.PythonSession(TABLE, memory_mb=400) as python:
        output, failed = python.run("block = np.ones(100_000_000)\nimport time\ntime.sleep(5)")
        assert failed and "memory" in output and python.restarts == 1
        output, failed = python.run("import os\nos._exit(1)")
        assert failed and "restarted" in output and python.restarts == 2
        assert python.run("1 + 1") == ("2\n", False)


def test_transcripts_carry_no_machine_paths(session):
    output, _ = session.run("import numpy.linalg\nnumpy.linalg.inv(np.zeros((2, 2)))")
    assert "LinAlgError" in output
    assert str(Path.home()) not in output and str(session.scratch) not in output


def test_scratch_is_removed_when_the_run_ends():
    python = sandbox.PythonSession(TABLE)
    scratch = python.scratch
    python.close()
    assert not scratch.exists() and not os.path.exists(scratch / "bis.sqlite")

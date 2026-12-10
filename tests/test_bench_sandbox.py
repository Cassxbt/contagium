"""The benchmark's Python tool: it may read the BIS table and nothing else of this machine."""

import importlib.util
import shutil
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
]


def run(code):
    return sandbox.run_python(code, TABLE)


@pytest.mark.parametrize(
    "path",
    [
        ROOT / "bench" / "questions.json",
        ROOT / ".env.example",
        ROOT / "data" / "SOURCE.json",
        ROOT / "src" / "contagium" / "engine.py",
        Path.home() / ".zshrc",
    ],
)
def test_withheld_files_cannot_be_read(path):
    output, failed = run(f"print(open({str(path)!r}).read()[:20])")
    assert failed and ("PermissionError" in output or "FileNotFoundError" in output)


def test_the_project_cannot_be_imported_and_the_network_is_closed():
    assert run("import contagium")[1]
    output, _ = run(
        "import urllib.request\ntry:\n    urllib.request.urlopen('https://example.com', timeout=3)\n"
        "    print('open')\nexcept Exception:\n    print('closed')"
    )
    assert output.strip() == "closed"


def test_the_bis_table_numpy_and_scratch_files_work():
    output, failed = run(
        "open('x', 'w').write('1')\nprint(db.execute('select count(*) from claims').fetchone()[0] > 0, np.pi > 3)"
    )
    assert not failed and output.strip() == "True True"

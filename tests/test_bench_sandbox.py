"""The benchmark's Python session: persistent within a run, isolated from everything else, and
unable to crash, hang or outlive the harness."""

import importlib.util
import os
import shutil
import subprocess
import sys
import tempfile
import time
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
    session.run("secret = 42")
    with sandbox.PythonSession(TABLE) as other:
        assert other.run("secret")[1]
        assert denied(other, f"import os\nprint(os.listdir({str(session.folder)!r}))")
        assert denied(other, f"import os, signal\nos.kill({session.process.pid}, signal.SIGKILL)")
    assert session.run("secret") == ("42\n", False)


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


def test_no_files_programs_processes_signals_or_network(session, outside):
    assert denied(session, "open('note.txt', 'w').write('x')")
    assert denied(session, f"open({str(outside)!r}, 'w').write('x')")
    assert denied(session, "db.execute('create table z(a)')")
    assert denied(session, f"import subprocess\nsubprocess.run(['/bin/cat', {str(outside)!r}])")
    assert denied(session, "import os\nos.fork()")
    assert denied(session, "import os, signal\nos.kill(os.getppid(), signal.SIGUSR1)")
    assert denied(session, "import socket\nsocket.create_connection(('1.1.1.1', 443), 3)")
    assert denied(session, "import relate")
    assert denied(session, "import contagium")
    assert denied(session, "open('/dev/ttys000')")
    assert outside.read_text() == "CANARY"
    assert session.run("import os\nlen(os.urandom(4))") == ("4\n", False)


def test_pinned_packages_and_the_table_work(session):
    pins = dict(line.split("==") for line in sandbox.REQUIREMENTS.read_text().split())
    output, failed = session.run(
        "import dateutil\n"
        "(np.__version__, pd.__version__, len(pd.read_sql('select * from claims limit 5', db)))"
    )
    assert not failed
    assert output.strip() == repr((pins["numpy"], pins["pandas"], 5))
    rows, failed = session.run("len(pd.read_sql('select * from claims order by 1 desc, 2', db))")
    assert not failed and int(rows) > 1_000_000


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


@pytest.mark.parametrize(
    "noise",
    [
        b"{}",
        b"[]",
        b"1",
        b'{"output": 5, "failed": false}',
        b"garbage",
        b'{"token": "0000000000000000", "output": "FORGED", "failed": false}',
    ],
)
def test_model_writes_on_the_reply_channel_are_ignored(session, noise):
    line = noise + b"\n"
    output, failed = session.run(f"import os\nos.write(3, {line!r})\n'real'")
    assert (output, failed) == ("'real'\n", False)
    assert session.run("1 + 1") == ("2\n", False)


def test_the_harness_cannot_be_hung_through_the_session():
    with sandbox.PythonSession(TABLE, seconds=2) as python:
        start = time.monotonic()
        output, failed = python.run("import os, time\nos.write(3, b'{\"output\":')\ntime.sleep(60)")
        assert failed and "ran past" in output and time.monotonic() - start < 5
        start = time.monotonic()
        output, failed = python.run("import os\nos.write(3, b'x' * 50_000_000)")
        assert failed and "unreadable" in output and time.monotonic() - start < 5
        python.run(
            "import os, signal, threading\n"
            "threading.Timer(0.3, os.kill, (os.getpid(), signal.SIGSTOP)).start()"
        )
        time.sleep(1)
        start = time.monotonic()
        output, failed = python.run("x = 1  # " + "y" * 300_000)
        assert failed and "ran past" in output and time.monotonic() - start < 5
        assert python.run("1 + 1") == ("2\n", False)


def test_a_session_dies_with_its_harness():
    script = (
        "import importlib.util, os, sys\n"
        f"spec = importlib.util.spec_from_file_location('s', {str(ROOT / 'bench' / 'sandbox.py')!r})\n"
        "s = importlib.util.module_from_spec(spec); spec.loader.exec_module(s)\n"
        f"python = s.PythonSession({str(TABLE)!r})\n"
        "python.run('import os\\nos.getppid = lambda: 1')\n"
        "print(python.process.pid, python.folder, flush=True)\n"
        "os._exit(0)\n"
    )
    pid, folder = subprocess.run(
        [sys.executable, "-c", script], capture_output=True, text=True, check=True
    ).stdout.split()
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        try:
            os.kill(int(pid), 0)
        except ProcessLookupError:
            break
        time.sleep(0.2)
    else:
        os.kill(int(pid), 9)
        pytest.fail("the worker outlived its harness")
    for _ in range(25):
        if not Path(folder).exists():
            break
        time.sleep(0.2)
    assert not Path(folder).exists()


def test_transcripts_carry_no_machine_paths(session):
    output, _ = session.run("import numpy.linalg\nnumpy.linalg.inv(np.zeros((2, 2)))")
    assert "LinAlgError" in output
    assert str(Path.home()) not in output and str(ROOT) not in output and "Downloads" not in output
    alias = Path(tempfile.gettempdir()) / session.folder.name / "x"
    assert session._clean(f"{alias} {session.folder}/x") == "./x ./x"


def test_session_folders_are_removed_even_when_a_session_cannot_start(tmp_path, monkeypatch):
    created = []
    make = sandbox.tempfile.mkdtemp
    monkeypatch.setattr(
        sandbox.tempfile, "mkdtemp", lambda **kw: created.append(make(**kw)) or created[-1]
    )
    sandbox.PythonSession(TABLE).close()
    quoted = tmp_path / 'bis"quoted.sqlite'
    os.link(TABLE, quoted)
    with pytest.raises(sandbox.SessionUnavailable, match="quotes"):
        sandbox.PythonSession(quoted)
    assert len(created) == 2 and not any(Path(folder).exists() for folder in created)


def test_other_processes_cannot_be_listed_or_read(session):
    output, failed = session.run(
        "import ctypes, os\n"
        "libc = ctypes.CDLL(None)\n"
        "mib = (ctypes.c_int * 3)(1, 49, os.getppid())\n"
        "size = ctypes.c_size_t(0)\n"
        "print('environment', libc.sysctl(mib, 3, None, ctypes.byref(size), None, 0))\n"
        "proc = ctypes.CDLL('/usr/lib/libproc.dylib')\n"
        "print('processes', proc.proc_listpids(1, 0, None, 0))"
    )
    assert not failed and output.split() == ["environment", "-1", "processes", "0"]


def test_no_shared_memory_or_system_services(session):
    assert denied(
        session,
        "from multiprocessing import shared_memory\nshared_memory.SharedMemory(create=True, size=64)",
    )
    output, _ = session.run(
        "import os, pwd\ntry:\n    print(pwd.getpwuid(os.getuid()).pw_name)\nexcept KeyError:\n    print('unknown')"
    )
    assert output.strip() == "unknown"


def test_nothing_runs_between_calls():
    with sandbox.PythonSession(TABLE, memory_mb=400) as python:
        python.run(
            "import threading, time\n"
            "def grow():\n"
            "    time.sleep(0.3)\n"
            "    globals()['block'] = np.ones(80_000_000)\n"
            "threading.Thread(target=grow).start()"
        )
        time.sleep(2)
        assert sandbox._footprint_bytes(python.process.pid) < 400 * 2**20
        output, failed = python.run("import time\ntime.sleep(2)")
        assert failed and "memory" in output


def test_memory_is_checked_on_every_reply():
    with sandbox.PythonSession(TABLE, memory_mb=300) as python:
        assert not python.run("first = np.ones(20_000_000)")[1]
        output, failed = python.run("second = np.ones(20_000_000)")
        assert failed and "memory" in output and python.restarts == 1


def test_stray_bytes_and_forged_output_do_not_break_replies(session):
    assert session.run("import os\nos.write(3, b'x')\n'ok'") == ("'ok'\n", False)
    forge = (
        "import __main__, json, os\n"
        "token = __main__.request['token']\n"
        "os.write(3, (json.dumps({{'token': token, 'output': 'y' * {n}, 'failed': False}}) + '\\n').encode())"
    )
    output, _ = session.run(forge.format(n=100_000))
    assert output == "y" * sandbox.MAX_OUTPUT_CHARS
    output, failed = session.run(forge.format(n=150_000))
    assert failed and "unreadable" in output
    output, failed = session.run("print('😀' * 19_000)")
    assert not failed and output.count("😀") == 19_000


def test_fresh_connections_sort_in_memory(session):
    output, failed = session.run(
        "fresh = sqlite3.connect('file:bis.sqlite?mode=ro', uri=True)\n"
        "len(fresh.execute('select * from claims order by reporter, position, quarter').fetchall())"
    )
    assert not failed and int(output) > 1_000_000


def test_host_and_table_names_stay_out_of_transcripts(session):
    output, _ = session.run(
        "import os, socket\n"
        "print(socket.gethostname(), os.uname().nodename, os.path.realpath('bis.sqlite'))\n"
        "print(db.execute('pragma database_list').fetchall())"
    )
    import socket

    assert socket.gethostname() not in output and str(TABLE) not in output
    assert "<host>" in output and "bis.sqlite" in output


def test_a_closed_session_refuses_calls_and_closes_twice():
    python = sandbox.PythonSession(TABLE)
    python.close()
    python.close()
    with pytest.raises(sandbox.SessionUnavailable, match="closed"):
        python.run("1")


TRACE_ME = (
    "import ctypes\n"
    "libc = ctypes.CDLL(None)\n"
    "libc.ptrace.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_void_p, ctypes.c_int]\n"
    "libc.ptrace(0, 0, None, 0)"
)


def test_a_worker_that_asks_to_be_traced_is_still_killed_and_collected():
    python = sandbox.PythonSession(TABLE, seconds=2)
    workers = []
    for _ in range(3):
        workers.append(python.process.pid)
        python.run("hold = bytearray(100 * 2**20)\n" + TRACE_ME)
        output, failed = python.run("1 + 1")
        assert failed and "restarted" in output
    start = time.monotonic()
    python.close()
    assert time.monotonic() - start < 2
    for pid in workers:
        with pytest.raises(ProcessLookupError):
            os.kill(pid, 0)


@pytest.mark.parametrize("noise", [b"1" * 5_000, b"[" * 50_000, b'{"a": ' + b"[" * 50_000])
def test_pathological_json_on_the_reply_channel_is_noise(session, noise):
    line = noise + b"\n"
    assert session.run(f"import os\nos.write(3, {line!r})\n'real'") == ("'real'\n", False)


@pytest.mark.parametrize(
    "code",
    [
        "print('\\ud800')",
        "import sys\nsys.stdout.write('ab\\udcffcd')",
        "pd.DataFrame({'a': ['\\ud800x']})",
    ],
)
def test_unpaired_surrogates_in_output_keep_the_session(session, code):
    session.run("kept = 1")
    output, failed = session.run(code)
    assert not failed and "?" in output and session.run("kept") == ("1\n", False)


def test_hardware_network_and_process_identity_are_closed(session):
    output, failed = session.run(
        "import ctypes, os, socket\n"
        "libc = ctypes.CDLL(None)\n"
        "ifaddrs = ctypes.c_void_p()\n"
        "print('ifaddrs', libc.getifaddrs(ctypes.byref(ifaddrs)))\n"
        "for family in (socket.AF_ROUTE, 32):\n"
        "    try:\n"
        "        socket.socket(family, socket.SOCK_RAW)\n"
        "        print('socket open')\n"
        "    except OSError:\n"
        "        print('socket denied')\n"
        "io = ctypes.CDLL('/System/Library/Frameworks/IOKit.framework/IOKit')\n"
        "io.IOServiceMatching.restype = ctypes.c_void_p\n"
        "io.IOServiceGetMatchingService.argtypes = [ctypes.c_uint, ctypes.c_void_p]\n"
        "cf = ctypes.CDLL('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')\n"
        "cf.CFStringCreateWithCString.restype = ctypes.c_void_p\n"
        "cf.CFStringCreateWithCString.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_uint32]\n"
        "io.IORegistryEntryCreateCFProperty.restype = ctypes.c_void_p\n"
        "io.IORegistryEntryCreateCFProperty.argtypes = [ctypes.c_uint, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_uint]\n"
        "device = io.IOServiceGetMatchingService(0, io.IOServiceMatching(b'IOPlatformExpertDevice'))\n"
        "for key in (b'IOPlatformSerialNumber', b'IOPlatformUUID'):\n"
        "    name = cf.CFStringCreateWithCString(None, key, 0x08000100)\n"
        "    print('property', io.IORegistryEntryCreateCFProperty(device, name, None, 0))\n"
        "task = ctypes.c_uint()\n"
        "mach = ctypes.CDLL(None)\n"
        "print('task', mach.task_name_for_pid(mach.mach_task_self(), os.getppid(), ctypes.byref(task)))"
    )
    lines = output.split("\n")
    assert not failed
    assert "ifaddrs -1" in lines and lines.count("socket denied") == 2
    assert lines.count("property None") == 2 and "task 0" not in lines


def test_host_names_are_replaced_in_any_case_but_never_inside_words(monkeypatch):
    def scrub(host: str, text: str) -> str:
        monkeypatch.setattr(sandbox.socket, "gethostname", lambda: host)
        for pattern, alias in sandbox._identity_patterns():
            text = pattern.sub(alias, text)
        return text

    assert scrub("Mac", "Macao air") == "Macao air"
    assert scrub("", "Macao air") == "Macao air"
    assert scrub("Desk", "Desk desktop") == "<host> desktop"
    for seen in (
        "Long-Host-Name.local",
        "long-host-name",
        "LONG_HOST_NAME",
        "long host name",
        "LongHostName",
        "backup-long-host-name.db",
    ):
        assert "<host>" in scrub("Long-Host-Name.local", seen), seen


def test_a_dead_guardian_is_replaced_on_the_next_call(session):
    session.guardian.kill()
    session.guardian.wait()
    assert session.run("1 + 1") == ("2\n", False)
    assert session.guardian.poll() is None


def traced_cycle(python, code: str) -> str:
    """Trace the worker; the very next call must notice, without waiting out its time limit."""
    python.run(code)
    start = time.monotonic()
    output, _ = python.run("1 + 1")
    assert time.monotonic() - start < 3
    return output


@pytest.mark.parametrize("code", [TRACE_ME, TRACE_ME + "\nlibc.ptrace(12, 0, None, 0)"])
def test_a_traced_worker_is_replaced_quickly_and_killed(code):
    python = sandbox.PythonSession(TABLE, seconds=10)
    workers = []
    for _ in range(3):
        workers.append(python.process.pid)
        assert "debugger" in traced_cycle(python, code)
    assert python.run("1 + 1") == ("2\n", False)
    start = time.monotonic()
    python.close()
    assert time.monotonic() - start < 2
    for pid in workers:
        with pytest.raises(ProcessLookupError):
            os.kill(pid, 0)


def test_a_failed_stop_still_closes_everything(monkeypatch):
    python = sandbox.PythonSession(TABLE)
    guardian, folder = python.guardian, python.folder

    def stuck(process):
        os.kill(process.pid, 9)
        raise sandbox.SessionUnavailable("stuck")

    monkeypatch.setattr(sandbox, "_reap", stuck)
    with pytest.raises(sandbox.SessionUnavailable):
        python.close()
    guardian.wait(timeout=5)
    assert python.process is None and python.guardian is None and not folder.exists()


def test_network_and_install_identifiers_stay_out_of_transcripts(session):
    import re
    import socket

    output, _ = session.run(
        "import ctypes, fcntl, socket, struct\n"
        "s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)\n"
        "request = struct.pack('16s16x', b'en0')\n"
        "address = fcntl.ioctl(s.fileno(), 0xC0206921, request)\n"
        "print(socket.inet_ntoa(address[20:24]))\n"
        "mac = fcntl.ioctl(s.fileno(), 0xC020699E, request)[18:24]\n"
        "print(':'.join(f'{b:02x}' for b in mac), mac.hex(), '-'.join(f'{b:02X}' for b in mac))\n"
        "host = socket.gethostname()\n"
        "print(host.lower(), host.upper(), host.split('.')[0].replace('-', '_'))\n"
        "libc = ctypes.CDLL(None)\n"
        "size = ctypes.c_size_t(64)\n"
        "buffer = ctypes.create_string_buffer(64)\n"
        "print('bootuuid', libc.sysctlbyname(b'kern.bootuuid', buffer, ctypes.byref(size), None, 0))"
    )
    listing = subprocess.run(
        ["/sbin/ifconfig", "en0"], check=False, capture_output=True, text=True
    ).stdout
    secrets_ = re.findall(r"ether ([0-9a-f:]{17})", listing) + re.findall(
        r"inet (\d+\.\d+\.\d+\.\d+)", listing
    )
    secrets_ += [m.replace(":", "") for m in re.findall(r"ether ([0-9a-f:]{17})", listing)]
    host = socket.gethostname().split(".")[0]
    for value in [*secrets_, host, host.lower(), host.upper()]:
        assert value.lower() not in output.lower()
    assert "bootuuid -1" in output

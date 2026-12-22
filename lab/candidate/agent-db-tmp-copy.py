"""Linux Candidate. Signal only a synthetic writer we own. No Gateway or real DB."""
import importlib.util
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
from types import SimpleNamespace
from unittest import mock

root = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("agentshell", root / "scripts/v-agent-shell-cgroup.py")
guard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(guard)


def check():
    with tempfile.TemporaryDirectory(dir="/tmp") as scratch:
        work = Path(scratch)
        src, dst = work / "source", work / "out"
        src.write_bytes(b"fixture")
        with subprocess.Popen([sys.executable, "-u", "-c", """
import sys, time
with open(sys.argv[1], 'rb') as src, open(sys.argv[2], 'wb') as out:
    print('ready')
    time.sleep(20)
""", str(src), str(dst)], stdout=subprocess.PIPE) as writer:
            try:
                assert writer.stdout.readline() == b"ready\n"
                group = guard.AgentShellCgroup(scratch, tmp_db_copy="report")
                os.mkdir(group.group_dir)
                Path(group.group_dir, "cgroup.procs").write_text(str(writer.pid))
                group.group_path = group.proc.cgroup(writer.pid)
                assert group.group_path is not None
                exe = f"/proc/{writer.pid}/exe"
                link, stat = os.readlink, os.stat

                def names(path):
                    if path == exe:
                        return "/usr/bin/cp"
                    name = link(path)
                    if name == str(src):
                        return "/home/openclaw/.openclaw/agents/fixture/agent/openclaw-agent.sqlite"
                    return name

                def sizes(path):
                    info = stat(path)
                    if path == "/":
                        return stat(scratch)  # Candidate /tmp need not be the system volume
                    if path.startswith("/proc/") and link(path) == str(src):
                        return SimpleNamespace(st_ino=info.st_ino, st_dev=info.st_dev, st_mode=info.st_mode,
                                               st_size=72 << 30, st_blocks=72 << 21)
                    return info

                space = SimpleNamespace(f_frsize=1024**3, f_bavail=25)
                with mock.patch("os.readlink", side_effect=names), mock.patch("os.stat", side_effect=sizes), \
                        mock.patch("os.statvfs", return_value=space):
                    group.check_tmp_copies()
                    assert writer.pid in group.reported_copies and writer.poll() is None
                    group.reported_copies.clear()
                    group.tmp_db_copy = "stop"
                    group.check_tmp_copies()
                    assert writer.wait(timeout=3) == -signal.SIGTERM
                assert src.read_bytes() == b"fixture" and dst.exists()
            finally:
                if writer.poll() is None:
                    writer.terminate()


if __name__ == "__main__":
    check()

#!/usr/bin/env python3
"""Offline tests for scripts/v-agent-shell-cgroup.py against a fake /proc and a fake cgroup tree.

The process tree is V's own (2026-11-10, Gateway pid 1992119): Workers and Chrome under the
Gateway, OpenClaw exec shells (`/bin/bash --noprofile --norc -c`, seen in the VLab candidate of
2026-11-10), OpenClaw service relays (relay -> group anchor -> command), the shared Codex app-server
with a shell it started and its hook relay.
"""
import importlib.util
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock
from io import StringIO

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("agentshell", os.path.join(HERE, "..", "scripts", "v-agent-shell-cgroup.py"))
agentshell = importlib.util.module_from_spec(spec)
spec.loader.exec_module(agentshell)

NODE = "/opt/node-v22.23.1/bin/node"
CORE = "/opt/openclaw-experiments/db91-release-v2026.9.1-db91.6/core/dist"
CODEX = "/opt/codex-0.159.2-v/node_modules/@openai/codex-linux-x64/vendor/x86_64-unknown-linux-musl/bin/codex"

TREE = {
    # pid: (ppid, argv)
    100: (1, [NODE, "--max-old-space-size=12288", f"{CORE}/index.js", "gateway", "--port", "22793"]),
    101: (100, [NODE, "--max-old-space-size=12288", f"{CORE}/worker.js"]),
    110: (100, [NODE, f"{CORE}/process/supervisor/service-child-relay.js"]),
    111: (110, [NODE, f"{CORE}/process/supervisor/service-child-group-anchor.js"]),
    112: (111, ["grep", "-rl", "NIGHTSHIFT_URL", "/home/openclaw/.openclaw"]),
    120: (101, [NODE, f"{CORE}/process/supervisor/service-child-relay.js"]),  # exec inside a Worker
    121: (120, [NODE, f"{CORE}/process/supervisor/service-child-group-anchor.js"]),
    122: (121, ["ffmpeg", "-i", "in.mp4", "out.mp4"]),
    130: (100, [CODEX, "-c", "x=1", "app-server", "--listen", "stdio://"]),
    131: (130, ["/bin/bash", "-lc", "grep -rl chengpian-daily /home/openclaw/.openclaw"]),
    132: (131, ["grep", "-rl", "chengpian-daily", "/home/openclaw/.openclaw"]),
    133: (130, [NODE, f"{CORE}/index.js", "hooks", "relay", "--provider", "codex"]),
    150: (100, ["/bin/bash", "--noprofile", "--norc", "-c", "if [ -r '/tmp/snap' ]; then . '/tmp/snap'; fi; grep -rl media-manifest /home/openclaw/.openclaw/nightshift"]),
    151: (150, ["grep", "-rl", "media-manifest", "/home/openclaw/.openclaw/nightshift"]),
    155: (101, ["/bin/bash", "--noprofile", "--norc", "-c", "makaron-cli responses get r1 --wait"]),  # exec in a Worker
    156: (155, [NODE, "/usr/local/bin/makaron-cli", "responses", "get", "r1", "--wait"]),
    160: (100, ["/bin/bash", "-c", "some gateway helper"]),  # not OpenClaw exec's shell form: stays
    140: (100, ["/usr/bin/google-chrome", "--remote-debugging-port=22804"]),
    141: (140, ["/opt/google/chrome/chrome", "--type=renderer"]),
}


FG = "/openclaw-gateway.service/foreground"
AGENT_SHELL = "/openclaw-gateway.service/agent-shell"


def fake_proc(root, tree, cgroup=FG):
    for pid, (ppid, argv) in tree.items():
        d = os.path.join(root, str(pid))
        os.makedirs(d)
        with open(os.path.join(d, "cgroup"), "w") as f:
            f.write(f"0::{cgroup}\n")
        comm = os.path.basename(argv[0])[:15]
        with open(os.path.join(d, "stat"), "w") as f:
            f.write(f"{pid} ({comm} (x)) S {ppid} {pid} {pid} 0 -1\n")
        with open(os.path.join(d, "cmdline"), "wb") as f:
            f.write(b"\0".join(a.encode() for a in argv) + b"\0")


def fake_cgroup(root, members, controllers="cpuset cpu io memory pids", enabled="memory"):
    service = os.path.join(root, "openclaw-gateway.service")
    fg = os.path.join(service, "foreground")
    os.makedirs(fg)
    for name, value in [("cgroup.controllers", controllers), ("cgroup.subtree_control", enabled), ("cgroup.procs", "")]:
        with open(os.path.join(service, name), "w") as f:
            f.write(value + "\n")
    with open(os.path.join(fg, "cgroup.procs"), "w") as f:
        f.write("\n".join(str(p) for p in members) + "\n")
    return service


class FakeCgroupFs(agentshell.AgentShellCgroup):
    """cgroup.procs in a real cgroupfs moves the pid; a plain file only records the last write."""

    def __init__(self, *a, **kw):
        kw.setdefault("cgroup_root", os.path.dirname(os.path.dirname(a[0])))
        super().__init__(*a, **kw)
        self.writes = []

    def _write(self, path, value):
        self.writes.append((os.path.relpath(path, self.service), value))
        if self.dry_run:
            return
        if path.endswith("cgroup.subtree_control"):
            with open(path) as f:
                cur = f.read().split()
            with open(path, "w") as f:
                f.write(" ".join(sorted(set(cur) | {value.lstrip("+")})) + "\n")
            return
        if path.endswith("cgroup.procs"):
            src = os.path.join(self.source_dir, "cgroup.procs")
            with open(src) as f:
                left = [p for p in f.read().split() if p != value]
            with open(src, "w") as f:
                f.write("\n".join(left) + "\n")
            with open(os.path.join(self.proc.root, value, "cgroup"), "w") as f:
                f.write(f"0::{self.group_path}\n")
        super()._write(path, value)


class AgentShellTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.proc_root = os.path.join(self.tmp.name, "proc")
        fake_proc(self.proc_root, TREE)
        self.proc = agentshell.Proc(self.proc_root)
        self.out = StringIO()
        self._stdout, sys.stdout = sys.stdout, self.out

    def tearDown(self):
        sys.stdout = self._stdout
        self.tmp.cleanup()

    def events(self, kind):
        return [json.loads(l) for l in self.out.getvalue().splitlines() if json.loads(l)["event"] == f"agent-shell-cgroup.{kind}"]

    def test_plan_moves_exec_relays_and_codex_commands_only(self):
        moves = agentshell.plan_moves(sorted(TREE), self.proc)
        moved = {pid: why for pid, why, _ in moves}
        self.assertEqual(moved, {
            110: "openclaw-service", 111: "openclaw-service", 112: "openclaw-service",
            120: "openclaw-service", 121: "openclaw-service", 122: "openclaw-service",
            131: "codex-command", 132: "codex-command",
            150: "openclaw-exec", 151: "openclaw-exec", 155: "openclaw-exec", 156: "openclaw-exec",
        })
        for pid in (100, 101, 130, 133, 140, 141, 160):  # Gateway, Worker, app-server, hook relay, Chrome, helper
            self.assertNotIn(pid, moved)

    def test_tick_creates_group_enables_io_sets_limits_and_moves(self):
        service = fake_cgroup(os.path.join(self.tmp.name, "cg"), sorted(TREE))
        group = FakeCgroupFs(service, memory_high=4 * 1024**3, io_read_bps=80 * 1024**2,
                             io_write_bps=80 * 1024**2, io_paths=[self.tmp.name], proc=self.proc)
        moved = group.tick()
        self.assertEqual(sorted(moved), [110, 111, 112, 120, 121, 122, 131, 132, 150, 151, 155, 156])
        with open(os.path.join(service, "cgroup.subtree_control")) as f:
            self.assertIn("io", f.read().split())
        with open(os.path.join(service, "agent-shell", "memory.high")) as f:
            self.assertEqual(f.read(), str(4 * 1024**3))
        with open(os.path.join(service, "foreground", "cgroup.procs")) as f:
            self.assertEqual(sorted(int(p) for p in f.read().split()), [100, 101, 130, 133, 140, 141, 160])
        self.assertEqual(len(self.events("moved")), 12)
        # A second pass finds nothing left to move and does not re-apply the limits.
        writes = len(group.writes)
        self.assertEqual(group.tick(), [])
        self.assertEqual(len(group.writes), writes)

    def test_pids_max_enables_pids_and_caps_agent_shell(self):
        service = fake_cgroup(os.path.join(self.tmp.name, "cg"), sorted(TREE), enabled="io memory")
        group = FakeCgroupFs(service, pids_max=10240, proc=self.proc)
        group.tick()
        with open(os.path.join(service, "cgroup.subtree_control")) as f:
            self.assertIn("pids", f.read().split())
        with open(os.path.join(service, "agent-shell", "pids.max")) as f:
            self.assertEqual(f.read(), "10240")
        self.assertEqual(self.events("prepared")[0]["limits"]["pids.max"], "10240")

    def test_without_pids_max_pids_stays_off(self):
        service = fake_cgroup(os.path.join(self.tmp.name, "cg"), sorted(TREE), enabled="io memory")
        group = FakeCgroupFs(service, proc=self.proc)
        group.tick()
        with open(os.path.join(service, "cgroup.subtree_control")) as f:
            self.assertNotIn("pids", f.read().split())
        self.assertFalse(os.path.exists(os.path.join(service, "agent-shell", "pids.max")))

    def test_gateway_not_running_is_a_no_op(self):
        group = FakeCgroupFs(os.path.join(self.tmp.name, "missing.service"), proc=self.proc)
        self.assertEqual(group.tick(), [])
        self.assertEqual(group.writes, [])

    def test_dry_run_changes_nothing(self):
        service = fake_cgroup(os.path.join(self.tmp.name, "cg"), sorted(TREE))
        group = FakeCgroupFs(service, proc=self.proc, dry_run=True)
        group.tick()
        self.assertFalse(os.path.exists(os.path.join(service, "agent-shell")))
        with open(os.path.join(service, "foreground", "cgroup.procs")) as f:
            self.assertEqual(len(f.read().split()), len(TREE))
        self.assertEqual(len(self.events("moved")), 12)

    # V, 2026-12-12 10:06:17: the sidecar moved an OpenClaw service relay (3571770) and its group
    # anchor (3571777); the anchor had just forked `bash -c grep -rl … ~/.openclaw` (3571784 ->
    # 3571785), which stayed in foreground because its parent was no longer a foreground member.
    RACE = {
        210: (100, [NODE, f"{CORE}/process/supervisor/service-child-relay.js"]),
        211: (210, [NODE, f"{CORE}/process/supervisor/service-child-group-anchor.js"]),
        212: (211, ["/bin/bash", "--noprofile", "--norc", "-c", "grep -rl cd112bee /home/openclaw/.openclaw --include=*.json"]),
        213: (212, ["grep", "-rl", "cd112bee", "/home/openclaw/.openclaw", "--include=*.json"]),
    }

    def append_members(self, service, pids):
        with open(os.path.join(service, "foreground", "cgroup.procs"), "a") as f:
            f.write("\n".join(str(p) for p in pids) + "\n")

    def test_child_forked_during_the_move_is_moved_as_late_child(self):
        fake_proc(self.proc_root, self.RACE)
        service = fake_cgroup(os.path.join(self.tmp.name, "cg"), [100, 210, 211])
        group = FakeCgroupFs(service, proc=self.proc)
        self.assertEqual(group.tick(), [210, 211])
        # forked by the anchor between the read of foreground's members and the anchor's move
        self.append_members(service, [212, 213])
        # the rules before late-child cannot reach them: their parent left foreground
        self.assertEqual(agentshell.plan_moves([100, 212, 213], self.proc), [])
        self.assertEqual(group.tick(), [212, 213])
        moved = {e["pid"]: e["why"] for e in self.events("moved")}
        self.assertEqual(moved[212], "late-child")
        self.assertEqual(moved[213], "late-child")
        with open(os.path.join(service, "foreground", "cgroup.procs")) as f:
            self.assertEqual([int(p) for p in f.read().split()], [100])

    def test_child_forked_while_moving_follows_in_the_same_tick(self):
        fake_proc(self.proc_root, self.RACE)
        service = fake_cgroup(os.path.join(self.tmp.name, "cg"), [100, 210, 211])
        test = self

        class ForksDuringMove(FakeCgroupFs):
            def _write(self, path, value):
                super()._write(path, value)
                if path.endswith("cgroup.procs") and value == "211":
                    test.append_members(service, [212, 213])

        group = ForksDuringMove(service, proc=self.proc)
        self.assertEqual(group.tick(), [210, 211, 212, 213])

    def test_child_of_a_process_in_another_cgroup_stays(self):
        # e.g. the Gateway's database verifier: not agent-shell, so its children are not adopted
        other = {219: (100, [NODE, f"{CORE}/verifier.js"])}
        fake_proc(self.proc_root, other, cgroup="/openclaw-gateway.service/database-verifier")
        fake_proc(self.proc_root, {220: (219, ["sqlite3", "x.sqlite", "pragma quick_check"])})
        service = fake_cgroup(os.path.join(self.tmp.name, "cg"), [100, 220])
        group = FakeCgroupFs(service, proc=self.proc)
        self.assertEqual(group.tick(), [])

    def test_copy_requires_real_writer_and_insufficient_root_space(self):
        pid = 12345
        fake_proc(self.proc_root, {pid: (110, ["cp"])}, cgroup=AGENT_SHELL)
        base = Path(self.proc_root, str(pid))
        (base / "exe").symlink_to("/usr/bin/cp")
        (base / "fd").mkdir()
        (base / "fdinfo").mkdir()
        src = base / "fd" / "4"
        dst = base / "fd" / "5"
        src.symlink_to("/home/openclaw/.openclaw/agents/a/agent/openclaw-agent.sqlite")
        dst.symlink_to("/tmp/nested/partial.sqlite")
        (base / "fdinfo" / "4").write_text("flags: 0100000\n")
        flags = base / "fdinfo" / "5"
        flags.write_text("flags: 0100001\n")
        gb = 1024**3
        def info(ino, size):
            return SimpleNamespace(st_ino=ino, st_dev=1, st_mode=0o100600,
                                   st_size=size, st_blocks=size // 512)
        stats = {str(src): info(11, 72 * gb), str(dst): info(22, 2 * gb), "/": info(1, 0)}
        space = SimpleNamespace(f_bavail=25, f_frsize=gb)
        def matched():
            with mock.patch("os.stat", side_effect=stats.__getitem__), mock.patch("os.statvfs", return_value=space):
                return agentshell.oversized_copy(self.proc, pid, AGENT_SHELL)
        self.assertTrue(matched())
        space.f_bavail = 71
        self.assertFalse(matched())
        space.f_bavail = 25
        stats[str(dst)].st_dev = 2
        self.assertFalse(matched())
        stats[str(dst)].st_dev = 1
        flags.write_text("flags: 0100000\n")
        self.assertFalse(matched())
        flags.write_text("flags: 0100001\n")
        stats[str(src)].st_blocks = gb // 512
        self.assertFalse(matched())
        stats[str(src)] = info(11, 72 * gb)
        dst.unlink()
        dst.symlink_to("/tmp/nested/partial.sqlite (deleted)")
        self.assertTrue(matched())
        dst.unlink()
        dst.symlink_to("/tmp-archive/partial.sqlite")
        self.assertFalse(matched())
        (base / "cgroup").write_text("0::" + FG + "\n")
        self.assertFalse(matched())

    def test_inherited_cp_requires_opt_in_and_pidfd(self):
        service = fake_cgroup(os.path.join(self.tmp.name, "cg"), [])
        group = FakeCgroupFs(service, proc=self.proc)
        group.prepare()
        Path(group.group_dir, "cgroup.procs").write_text("150\n151\n")
        Path(self.proc_root, "150", "exe").symlink_to("/usr/bin/bash")
        Path(self.proc_root, "151", "exe").symlink_to("/usr/bin/cp")
        with mock.patch.object(os, "pidfd_open", return_value=678, create=True) as pin, \
                mock.patch.object(os, "close") as close, \
                mock.patch.object(agentshell, "oversized_copy", return_value=True) as check, \
                mock.patch.object(agentshell.signal, "pidfd_send_signal", create=True) as send:
            group.tick()
            pin.assert_not_called()
            for mode, dry in [("report", False), ("stop", True), ("stop", False)]:
                group.reported_copies.clear()
                group.tmp_db_copy, group.dry_run = mode, dry
                group.tick()
                group.tick()
                if mode != "stop" or dry:
                    send.assert_not_called()
            send.assert_called_once_with(678, agentshell.signal.SIGTERM)
            self.assertEqual(pin.call_count, 3)
            pin.assert_called_with(151)
            self.assertEqual(close.call_count, 3)
            check.assert_called_with(self.proc, 151, group.group_path)
            group.reported_copies.clear()
            check.side_effect = ProcessLookupError(3, "gone")
            group.tick()
            self.assertEqual(close.call_count, 4)
            self.assertEqual(send.call_count, 1)

    def test_parse_size(self):
        self.assertEqual(agentshell.parse_size("4G"), 4 * 1024**3)
        self.assertEqual(agentshell.parse_size("80M"), 80 * 1024**2)
        self.assertEqual(agentshell.parse_size("80MiB"), 80 * 1024**2)
        self.assertIsNone(agentshell.parse_size("max"))


if __name__ == "__main__":
    unittest.main()

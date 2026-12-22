#!/usr/bin/env python3
"""Keep the shell commands V's agents run in their own cgroup next to the Gateway's.

Why (docs/incidents/2026-11-09-recursive-scan.md): an agent's `grep -r` over ~/.openclaw ran in
the Gateway's own cgroup. It read tens of GB, its page cache pushed the Gateway's database pages
out, and the Gateway froze (89 s, 52 s). Nothing is wrong with an agent searching; it should only
slow itself down.

How: the Gateway unit is already delegated (94-verifier-resource-group: Delegate=memory,
DelegateSubgroup=foreground), and the Gateway already moves its database verifier into a sibling
cgroup the same way. This sidecar runs as the service user and, about once a second, moves into a
sibling `agent-shell` cgroup:

  * every shell OpenClaw exec starts (the Gateway or a Worker runs `/bin/bash --noprofile --norc -c`
    for each exec call), with its descendants;
  * every OpenClaw service relay (core/dist/process/supervisor/service-child-relay.js) with its
    descendants: long-running services agents start (watchers, bridges) run under one;
  * every process the Codex app-server starts, with its descendants, except Codex's own hook relay
    (`openclaw hooks relay`), which must answer within Codex's 10 s hook budget.

  * every process whose parent is already in agent-shell but which is itself still in foreground
    ("late-child"), with its descendants. Moving a process moves only that process: a child it
    forked between our read of foreground's members and our write is left behind, and its parent
    is no longer a foreground member, so none of the rules above can reach it. On V on
    2026-12-12 10:06 an OpenClaw service relay and its group anchor were moved, the anchor's
    `bash -c grep -rl … ~/.openclaw` had just been forked and stayed in foreground, unthrottled,
    and the Gateway froze 40 s and 93 s. Each tick also reads the members again after moving, so
    such a child is normally caught in the same tick.

The Gateway, its Workers, the Codex app-server itself and Chrome stay where they are. A process
started inside agent-shell stays there (children inherit their cgroup).

Limits on agent-shell:
  memory.high  (default 12G): page cache the agent's commands pull in is charged to agent-shell and
               reclaimed there first, so a whole-disk scan cannot push the Gateway's pages out.
               Above it the kernel throttles the group instead of killing it.
  io.max       (when the unit also delegates the io controller): read/write bandwidth per disk, so
               a scan cannot saturate the disks the Gateway writes to.
  pids.max     (--pids-max, off by default): processes + threads in agent-shell. The Gateway unit's
               TasksMax counts agent-shell too; on 2026-11-26 an agent's Chrome that kept opening
               tabs plus per-thread MCP servers used up all 4096 and the Gateway itself failed to
               spawn and exited. With a cap here an agent that leaks hits it first: its own next
               fork fails with EAGAIN while the Gateway keeps the rest of the unit's budget.

By default nothing is killed. --tmp-db-copy stop opts into stopping only a verified
cp writing a live agent database to root-backed /tmp without room to finish. Above pids.max new processes
and threads in agent-shell are refused.

Usage (systemd: systemd/v-agent-shell-cgroup.service):
  v-agent-shell-cgroup.py --service-cgroup /sys/fs/cgroup/system.slice/openclaw-gateway.service
  ... --once            one pass, then exit
  ... --dry-run         report what it would move and set, change nothing
Logs one JSON line per move or limit change to stdout (the journal).
"""

from __future__ import annotations

import argparse
import errno
import json
import os
import signal
import stat
import sys
import time

RELAY_MARK = "/process/supervisor/service-child-relay.js"
DEFAULT_GROUP = "agent-shell"
DEFAULT_SOURCE = "foreground"


def parse_size(text: str | None) -> int | None:
    if text is None or text == "" or text == "max":
        return None
    units = {"k": 1024, "m": 1024**2, "g": 1024**3, "t": 1024**4}
    t = text.strip().lower().rstrip("b").rstrip("i")
    if t and t[-1] in units:
        return int(float(t[:-1]) * units[t[-1]])
    return int(t)


def log(event: str, **fields) -> None:
    sys.stdout.write(json.dumps({"event": f"agent-shell-cgroup.{event}", **fields}, ensure_ascii=False) + "\n")
    sys.stdout.flush()


class Proc:
    """Reads /proc. A separate class so the tests can hand in a fake tree."""

    def __init__(self, root: str = "/proc"):
        self.root = root

    def ppid(self, pid: int) -> int | None:
        try:
            with open(f"{self.root}/{pid}/stat", "rb") as fh:
                data = fh.read().decode("utf-8", "replace")
        except OSError:
            return None
        # comm may contain spaces and parentheses: fields after the last ')' are fixed.
        rest = data[data.rfind(")") + 2 :].split()
        try:
            return int(rest[1])
        except (IndexError, ValueError):
            return None

    def cgroup(self, pid: int) -> str | None:
        """The cgroup v2 path of `pid` (the `0::` line of /proc/<pid>/cgroup)."""
        try:
            with open(f"{self.root}/{pid}/cgroup") as fh:
                for line in fh:
                    if line.startswith("0::"):
                        return line[3:].strip()
        except OSError:
            return None
        return None

    def argv(self, pid: int) -> list[str]:
        try:
            with open(f"{self.root}/{pid}/cmdline", "rb") as fh:
                raw = fh.read()
        except OSError:
            return []
        return [part.decode("utf-8", "replace") for part in raw.split(b"\0") if part]


def is_relay(argv: list[str]) -> bool:
    return any(RELAY_MARK in arg for arg in argv[:3])


def is_codex_app_server(argv: list[str]) -> bool:
    return bool(argv) and os.path.basename(argv[0]) == "codex" and "app-server" in argv


SHELLS = {"bash", "sh", "zsh", "dash"}


def is_openclaw_exec_shell(argv: list[str], parent_argv: list[str]) -> bool:
    # OpenClaw exec (Gateway-hosted or in a Worker) runs each command as
    # `/bin/bash --noprofile --norc -c <script>`, a direct child of a node process.
    return (bool(argv) and os.path.basename(argv[0]) in SHELLS and "--noprofile" in argv and "--norc" in argv
            and "-c" in argv and bool(parent_argv) and os.path.basename(parent_argv[0]).startswith("node"))


def is_codex_hook_relay(argv: list[str]) -> bool:
    # Codex runs `<node> <openclaw entry> hooks relay ...` for every hooked tool call.
    return "hooks" in argv and "relay" in argv


def plan_moves(pids: list[int], proc: Proc, group_path: str | None = None) -> list[tuple[int, str, list[str]]]:
    """The processes of `pids` (one cgroup's members) that belong in agent-shell, with why.

    `group_path` is agent-shell's cgroup path (as /proc/<pid>/cgroup spells it): a member whose
    parent is already there was forked while its parent was being moved and belongs there too."""
    members = set(pids)
    parent = {pid: proc.ppid(pid) for pid in pids}
    argv = {pid: proc.argv(pid) for pid in pids}
    roots: dict[int, str] = {}
    for pid in pids:
        a = argv[pid]
        if not a:
            continue
        pp = parent[pid]
        if group_path and pp is not None and pp not in members and proc.cgroup(pp) == group_path:
            roots[pid] = "late-child"
            continue
        if is_relay(a):
            roots[pid] = "openclaw-service"
            continue
        pp = parent[pid]
        if pp in members and is_openclaw_exec_shell(a, argv.get(pp, [])):
            roots[pid] = "openclaw-exec"
            continue
        if pp in members and is_codex_app_server(argv.get(pp, [])) and not is_codex_app_server(a) and not is_codex_hook_relay(a):
            roots[pid] = "codex-command"
    moves = []
    for pid in pids:
        cur, seen = pid, 0
        while cur is not None and seen < 64:
            if cur in roots:
                moves.append((pid, roots[cur], argv[pid]))
                break
            cur = parent.get(cur) if cur in members else None
            seen += 1
    return moves


def disk_of(path: str, sysfs: str = "/sys") -> str | None:
    """MAJ:MIN of the whole disk holding `path` (io.max takes disks, not partitions)."""
    try:
        dev = os.stat(path).st_dev
    except OSError:
        return None
    node = f"{sysfs}/dev/block/{os.major(dev)}:{os.minor(dev)}"
    try:
        real = os.path.realpath(node)
        if os.path.exists(os.path.join(real, "partition")):
            real = os.path.dirname(real)
        with open(os.path.join(real, "dev")) as fh:
            return fh.read().strip()
    except OSError:
        return None


def oversized_copy(proc: Proc, pid: int, group_path: str) -> bool:
    """Match actual open files, not shell text. PrivateTmp hides the destination
    from this sidecar, so use the writer's fds for both name and device."""
    base = f"{proc.root}/{pid}"
    if proc.cgroup(pid) != group_path or os.readlink(f"{base}/exe") != "/usr/bin/cp":
        return False
    source = dest = None
    for fd in os.listdir(f"{base}/fd"):
        path = f"{base}/fd/{fd}"
        name = os.readlink(path).removesuffix(" (deleted)")
        if not (name.startswith("/tmp/") or name.startswith("/home/openclaw/.openclaw/agents/")):
            continue
        info = os.stat(path)
        if not stat.S_ISREG(info.st_mode):
            continue
        with open(f"{base}/fdinfo/{fd}") as fh:
            flags = next((int(line.split()[1], 8) for line in fh if line.startswith("flags:")), None)
        if flags is None or flags & getattr(os, "O_PATH", 0):
            continue
        mode = flags & os.O_ACCMODE
        if name.startswith("/tmp/") and mode == os.O_WRONLY and info.st_dev == os.stat("/").st_dev:
            if dest is not None:
                return False
            dest = info
        elif (name.startswith("/home/openclaw/.openclaw/agents/")
              and name.endswith("/agent/openclaw-agent.sqlite") and mode == os.O_RDONLY):
            source = info
    if source is None or dest is None or os.path.samestat(source, dest):
        return False
    space = os.statvfs("/")
    # Discount holes in the source and any already allocated destination blocks.
    size = min(source.st_size, source.st_blocks * 512)
    return size >= 4 * 1024**3 and size - dest.st_blocks * 512 > space.f_bavail * space.f_frsize


class AgentShellCgroup:
    def __init__(self, service: str, group: str = DEFAULT_GROUP, source: str = DEFAULT_SOURCE,
                 memory_high: int | None = 12 * 1024**3, memory_max: int | None = None,
                 pids_max: int | None = None, io_read_bps: int | None = None, io_write_bps: int | None = None,
                 io_paths: list[str] | None = None, dry_run: bool = False, proc: Proc | None = None,
                 sysfs: str = "/sys", cgroup_root: str = "/sys/fs/cgroup", tmp_db_copy: str = "off"):
        self.service = service.rstrip("/")
        self.group_dir = os.path.join(self.service, group)
        self.source_dir = os.path.join(self.service, source)
        # agent-shell as /proc/<pid>/cgroup names it, e.g. /system.slice/openclaw-gateway.service/agent-shell
        self.group_path = "/" + os.path.relpath(self.group_dir, cgroup_root)
        self.memory_high = memory_high
        self.memory_max = memory_max
        self.pids_max = pids_max
        self.io_read_bps = io_read_bps
        self.io_write_bps = io_write_bps
        self.io_paths = io_paths or []
        self.dry_run = dry_run
        self.proc = proc or Proc()
        self.tmp_db_copy = tmp_db_copy
        self.reported_copies: set[int] = set()
        self.sysfs = sysfs
        self.prepared_inode: int | None = None

    # -- setup -------------------------------------------------------------------------------
    def _read(self, name: str, base: str | None = None) -> str:
        with open(os.path.join(base or self.service, name)) as fh:
            return fh.read().strip()

    def _write(self, path: str, value: str) -> None:
        if self.dry_run:
            return
        with open(path, "w") as fh:
            fh.write(value)

    def prepare(self) -> bool:
        """Create agent-shell and apply its limits. False when the Gateway is not running."""
        if not os.path.isdir(self.source_dir):
            return False
        try:
            inode = os.stat(self.service).st_ino
        except OSError:
            return False
        if self.prepared_inode == inode and os.path.isdir(self.group_dir):
            return True
        available = self._read("cgroup.controllers").split()
        enabled = self._read("cgroup.subtree_control").split()
        wanted = ("memory", "io", "pids") if self.pids_max else ("memory", "io")
        for controller in wanted:
            if controller in available and controller not in enabled:
                # Allowed only while the service cgroup itself holds no process (DelegateSubgroup
                # put them all in foreground).
                self._write(os.path.join(self.service, "cgroup.subtree_control"), f"+{controller}")
                log("controller", controller=controller, dryRun=self.dry_run)
        if not os.path.isdir(self.group_dir) and not self.dry_run:
            os.mkdir(self.group_dir)
        limits = []
        if os.path.isdir(self.group_dir) or self.dry_run:
            limits.append(("memory.high", str(self.memory_high) if self.memory_high else "max"))
            limits.append(("memory.max", str(self.memory_max) if self.memory_max else "max"))
            pids_enabled = "pids" in (self._read("cgroup.subtree_control").split() if not self.dry_run else available)
            if self.pids_max and pids_enabled:
                limits.append(("pids.max", str(self.pids_max)))
            io_enabled = "io" in (self._read("cgroup.subtree_control").split() if not self.dry_run else available)
            if io_enabled and (self.io_read_bps or self.io_write_bps):
                for disk in sorted({d for d in (disk_of(p, self.sysfs) for p in self.io_paths) if d}):
                    rb = self.io_read_bps or "max"
                    wb = self.io_write_bps or "max"
                    limits.append(("io.max", f"{disk} rbps={rb} wbps={wb}"))
        for name, value in limits:
            self._write(os.path.join(self.group_dir, name), value)
        log("prepared", group=self.group_dir, limits=dict((n, v) for n, v in limits if n != "io.max"),
            io=[v for n, v in limits if n == "io.max"], dryRun=self.dry_run)
        self.prepared_inode = inode
        return True

    # -- moving ------------------------------------------------------------------------------
    def members(self) -> list[int]:
        try:
            with open(os.path.join(self.source_dir, "cgroup.procs")) as fh:
                return [int(x) for x in fh.read().split()]
        except OSError:
            return []

    def check_tmp_copies(self) -> None:
        # Children of already moved shells can inherit the cgroup between ticks.
        # Look at this group only, not every process or file on the host.
        if self.tmp_db_copy == "off" or not os.path.isdir(self.group_dir):
            return
        members = {int(p) for p in self._read("cgroup.procs", self.group_dir).split()}
        self.reported_copies.intersection_update(members)
        for pid in members - self.reported_copies:
            try:
                if os.readlink(f"{self.proc.root}/{pid}/exe") != "/usr/bin/cp":
                    continue
                # Pin identity before checking membership and descriptors. Never
                # fall back to signalling a numeric PID that may have been reused.
                handle = os.pidfd_open(pid)
                try:
                    if not oversized_copy(self.proc, pid, self.group_path):
                        continue
                    stop = self.tmp_db_copy == "stop" and not self.dry_run
                    if stop:
                        signal.pidfd_send_signal(handle, signal.SIGTERM)
                    self.reported_copies.add(pid)
                    log("tmp-db-copy", pid=pid, action="term-sent" if stop else "report")
                finally:
                    os.close(handle)
            except OSError as error:
                if error.errno not in (errno.ENOENT, errno.ESRCH, errno.EACCES):
                    log("tmp-db-copy-check-failed", pid=pid, errno=error.errno)

    def tick(self) -> list[int]:
        if not self.prepare():
            return []
        moved: list[int] = []
        # A process forked while its parent was being moved is left behind; read the members again
        # so it follows in this tick rather than (as "late-child") in the next one.
        for _ in range(4):
            this_pass = []
            for pid, why, argv in plan_moves(self.members(), self.proc, self.group_path):
                if self.dry_run and pid in moved:
                    continue
                try:
                    self._write(os.path.join(self.group_dir, "cgroup.procs"), str(pid))
                except OSError as error:
                    if error.errno in (errno.ESRCH, errno.ENOENT):
                        continue  # it exited
                    log("move-failed", pid=pid, error=str(error))
                    continue
                this_pass.append(pid)
                log("moved", pid=pid, why=why, cmd=" ".join(argv)[:160], dryRun=self.dry_run)
            moved += this_pass
            if not this_pass or self.dry_run:
                break
        self.check_tmp_copies()
        return moved


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--service-cgroup", required=True)
    ap.add_argument("--group", default=DEFAULT_GROUP)
    ap.add_argument("--source", default=DEFAULT_SOURCE)
    ap.add_argument("--memory-high", default="12G")
    ap.add_argument("--memory-max", default="max")
    ap.add_argument("--pids-max", type=int, default=None,
                    help="cap on processes + threads in agent-shell; needs the pids controller")
    ap.add_argument("--io-read-bps", default=None, help="e.g. 80M; needs the io controller delegated")
    ap.add_argument("--io-write-bps", default=None)
    ap.add_argument("--io-path", action="append", default=[], help="a path on each disk to limit")
    ap.add_argument("--interval", type=float, default=1.0)
    ap.add_argument("--once", action="store_true")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--tmp-db-copy", choices=("off", "report", "stop"), default="off",
                    help="root-backed /tmp agent DB copies that cannot fit (default: off)")
    args = ap.parse_args(argv)
    if args.tmp_db_copy != "off" and not (hasattr(os, "pidfd_open") and hasattr(signal, "pidfd_send_signal")):
        ap.error("--tmp-db-copy requires Linux pidfd support")
    group = AgentShellCgroup(
        args.service_cgroup, group=args.group, source=args.source,
        memory_high=parse_size(args.memory_high), memory_max=parse_size(args.memory_max),
        pids_max=args.pids_max, io_read_bps=parse_size(args.io_read_bps), io_write_bps=parse_size(args.io_write_bps),
        io_paths=args.io_path, dry_run=args.dry_run, tmp_db_copy=args.tmp_db_copy)
    stop = {"now": False}
    signal.signal(signal.SIGTERM, lambda *_: stop.__setitem__("now", True))
    while True:
        try:
            group.tick()
        except Exception as error:  # never die on one bad pass; systemd would restart-loop
            log("error", error=repr(error))
        if args.once or stop["now"]:
            return 0
        time.sleep(args.interval)


if __name__ == "__main__":
    sys.exit(main())

#!/usr/bin/env python3
"""Let V restart its own Gateway, optionally with config changes. Runs on V.

On 2026-10-06 V shipped a plugin update and then spent half an hour failing to
restart itself. It asked the OpenClaw system agent, which raises an approval
card; the card is bound to the turn that asked, so it was cancelled the moment
V finished its reply, one second before Tianyi clicked it. Three config writes
before that were approved and silently not applied: the running Gateway still
had the old plugin's schema, which rejects the new key. V does have sudo, but
the Claude Code process it runs in lives inside the Gateway's cgroup, so
"stop; write config; start" typed into a turn kills itself at "stop" and leaves
production down with nobody to start it again.

This is the procedure that worked by hand that day, as one command:

    sudo v-self-restart --reason "load PR #231" --requested-by "Tianyi in group" \\
        --chat oc_xxx --session-key agent:makaron:feishu:group:oc_xxx \\
        [--set plugins.entries.x.config.targets=@/tmp/targets.json] [--then "next step"]

The request validates every --set with `openclaw config set --dry-run`, then
hands itself to a transient systemd unit (outside the Gateway's cgroup) and
returns. That unit waits --delay seconds so V can finish its reply, then waits
until V is idle (no Worker turn running or queued apart from the requester's
own, no cron turn running, no inter-session (sessions_send) turn running, no
Feishu dispatch in flight, no inbound message for 90 s; --idle-timeout /
--if-busy), stops the Gateway, backs up both configs
(the Gateway's and the Worker's), applies the sets, runs --while-stopped,
clears Codex app-server registrations left by the dead Gateway, starts it, and
waits for "[gateway] ready". If anything after the stop fails it restores both
config backups and starts again. After the start it waits for every enabled
stream cron to be running again and the Worker pool to be ready, then counts
known post-restart errors in the journal. The result goes straight to the
Feishu chat (not through the Gateway), and the requesting session is woken
with a summary.

This is the only way V's Gateway is restarted, by V itself or by a release:

    sudo v-self-restart --reason "activate X" --requested-by "release" \
        --if-busy abort --idle-timeout 3600 --delay 0 \
        --while-stopped "node /path/to/activate.mjs --apply-config"

    v-self-restart --check ...     validate only; change nothing
    v-self-restart --status [ID]   print the last (or given) run record

Every path and name has a V default and a V_SELF_RESTART_* override, so the
same code runs against a private candidate Gateway on VLab.
"""
import argparse
import datetime
import json
import os
import re
import select
import secrets
import shlex
import shutil
import subprocess
import sys
import time
import tempfile

# realpath: on V this runs through the /usr/local/sbin/v-self-restart symlink,
# and sentinel.py and the Gateway helper live beside the real file.
HERE = os.path.dirname(os.path.realpath(__file__))
sys.path.insert(0, HERE)

TZ = datetime.timezone(datetime.timedelta(hours=8))  # Asia/Shanghai, no DST


def env(name, default):
    return os.environ.get("V_SELF_RESTART_" + name, default)


UNIT = env("UNIT", "openclaw-gateway.service")
CONFIG = env("CONFIG", "/home/openclaw/.openclaw/openclaw.json")
# The Worker reads its own copy (memory v-worker-config-second-file); a change
# made while stopped may touch it, so it is backed up and rolled back too.
WORKER_CONFIG = env("WORKER_CONFIG",
                    "/home/openclaw/.openclaw/experiments/agent-worker-isolation-v1/worker-openclaw.json")
GATEWAY_HELPER = env("GATEWAY_HELPER", "")
STATE_DB = env("STATE_DB", "/home/openclaw/.openclaw/state/openclaw.sqlite")
RUN_AS = env("RUN_AS", "openclaw")
RUN_AS_HOME = env("RUN_AS_HOME", "/home/openclaw")
OPENCLAW = env("OPENCLAW", "/usr/local/bin/openclaw")
STATE_DIR = env("STATE_DIR", "/var/lib/v-self-restart")
AGENT = env("AGENT", "makaron")

READY_MARK = "[gateway] ready"
# One restart at a time, and not in a loop: a second request inside this window
# needs --force. A Gateway that keeps needing restarts needs a person.
MIN_INTERVAL_S = 600
DEFAULT_DELAY_S = 30
# Measured ready times on V: 1m51s (2026-10-06 00:53), 3m05s (15:56, of which the
# db91 integrity preflight was 2m13s). 9.x cold starts have taken up to 16 min.
DEFAULT_READY_TIMEOUT_S = 1200
STOP_TIMEOUT_S = 360
CLI_TIMEOUT_S = 180
WAKE_TIMEOUT_S = 900
# Idle gate. V restarting itself waits a few minutes at most and then restarts
# anyway; a release passes --if-busy abort --idle-timeout 3600.
DEFAULT_IDLE_TIMEOUT_S = 300
IDLE_POLL_S = 15
DISPATCH_WINDOW_S = 240
INBOUND_QUIET_S = 90
DEFAULT_WHILE_STOPPED_TIMEOUT_S = 900
# After ready: how long stream crons and the Worker pool get to come back.
DEFAULT_SETTLE_TIMEOUT_S = 180
SETTLE_POLL_S = 5
RUN_ID_RE = re.compile(r"^[0-9]{8}-[0-9]{6}-[0-9a-f]{4}$")
SESSION_KEY_RE = re.compile(r"^agent:[A-Za-z0-9_-]+:[A-Za-z0-9:_.@-]+$")
CHAT_RE = re.compile(r"^oc_[0-9a-f]{20,64}$")
PATH_RE = re.compile(r"^[A-Za-z0-9_][A-Za-z0-9_.\[\]-]*$")


def now():
    return datetime.datetime.now(TZ)


def stamp():
    return now().strftime("%Y-%m-%d %H:%M:%S CST")


def sh(argv, timeout=60, input_text=None, check=False):
    p = subprocess.run(argv, capture_output=True, text=True, timeout=timeout, input=input_text)
    if check and p.returncode != 0:
        raise RuntimeError("%s exited %d: %s" % (" ".join(argv[:4]), p.returncode, (p.stderr or p.stdout)[-800:]))
    return p


def as_user(argv, extra_env=()):
    """Run as the Gateway's own user, so nothing it owns becomes root-owned."""
    if os.geteuid() != 0:
        return (["env"] + list(extra_env) + argv) if extra_env else argv
    return ["runuser", "-u", RUN_AS, "--", "env", "HOME=" + RUN_AS_HOME] + cli_env() + list(extra_env) + argv


def cli_env():
    """Extra KEY=VALUE pairs for the openclaw CLI (candidate runs point it at a
    private config and state dir). Space-separated, shell-quoted."""
    return [kv for kv in shlex.split(os.environ.get("V_SELF_RESTART_CLI_ENV", "")) if "=" in kv]


def log(msg):
    # stderr: stdout of a request is the JSON V reads back.
    print("[%s] %s" % (stamp(), msg), file=sys.stderr, flush=True)
    try:
        subprocess.run(["logger", "-t", "v-self-restart", "--", msg], timeout=5)
    except Exception:
        pass


# ---------------------------------------------------------------- run records

def record_path(run_id):
    return os.path.join(STATE_DIR, run_id + ".json")


def save(rec):
    # Records hold the config values that were set, so root-only.
    os.makedirs(STATE_DIR, mode=0o700, exist_ok=True)
    tmp = record_path(rec["id"]) + ".tmp"
    with open(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as f:
        json.dump(rec, f, ensure_ascii=False, indent=1)
    os.replace(tmp, record_path(rec["id"]))


def load(run_id):
    with open(record_path(run_id)) as f:
        return json.load(f)


def all_records():
    try:
        names = sorted(n[:-5] for n in os.listdir(STATE_DIR) if n.endswith(".json") and RUN_ID_RE.match(n[:-5]))
    except FileNotFoundError:
        return []
    out = []
    for n in names:
        try:
            out.append(load(n))
        except Exception:
            pass
    return out


def step(rec, name, **fields):
    rec.setdefault("steps", []).append(dict({"step": name, "at": stamp()}, **fields))
    save(rec)
    log("%s %s %s" % (rec["id"], name, json.dumps(fields, ensure_ascii=False)[:600] if fields else ""))


# -------------------------------------------------------------- unit control

def unit_prop(name):
    return sh(["systemctl", "show", UNIT, "-p", name, "--value"]).stdout.strip()


def unit_active():
    return sh(["systemctl", "is-active", UNIT]).stdout.strip()


ANSI_RE = re.compile(r"\x1b\[[0-9;]*m")


def journal_since_invocation(invocation, *, timeout=60):
    if not invocation:
        return ""
    out = sh(["journalctl", "_SYSTEMD_INVOCATION_ID=" + invocation, "-o", "cat", "--no-pager"],
             timeout=timeout).stdout
    # The Gateway colours its log when it thinks it has a terminal; on VLab the
    # journal held "[gateway]\x1b[39m \x1b[36mready", which a plain match misses.
    return ANSI_RE.sub("", out)


FEISHU_RECEIPT = "/run/v-self-restart-feishu.json"
FEISHU_CONNECT = re.compile(
    r"^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}(?:Z|[+-]\d\d:\d\d)) "
    r"\[feishu\] feishu\[default\]: starting WebSocket connection\.\.\.$", re.M)


def publish_feishu_gap(invocation, stopped, journal):
    """Expose only this successful restart's closed interval, never the privileged record."""
    if not re.fullmatch(r"[0-9a-f]{32}", invocation or "") or not stopped:
        return
    match = FEISHU_CONNECT.search(journal)
    if not match:
        return
    connecting = int(datetime.datetime.fromisoformat(match[1].replace("Z", "+00:00")).timestamp() * 1000)
    if not 65000 < connecting - stopped <= 600000 or connecting > time.time() * 1000:
        return
    with tempfile.NamedTemporaryFile("w", dir=os.path.dirname(FEISHU_RECEIPT), delete=False) as f:
        json.dump(dict(invocation=invocation, stopped=stopped, connecting=connecting), f)
        os.fchmod(f.fileno(), 0o644)
    os.replace(f.name, FEISHU_RECEIPT)


def wait_ready(timeout_s, start_restarts, stopped=None):
    """Ready = this invocation logged READY_MARK. Fail fast if the unit dies or
    systemd has already restarted it (a crash loop never prints ready)."""
    deadline = time.monotonic() + timeout_s
    invocation = unit_prop("InvocationID")
    queued_until = min(deadline, time.monotonic() + 15)
    seen_start = False
    while time.monotonic() < deadline:
        state = unit_active()
        restarts = unit_prop("NRestarts")
        if state in ("failed", "inactive") and (seen_start or time.monotonic() >= queued_until):
            return False, "unit %s" % state
        seen_start = seen_start or state in ("activating", "active")
        if restarts.isdigit() and start_restarts.isdigit() and int(restarts) > int(start_restarts):
            return False, "systemd restarted the unit (NRestarts %s -> %s)" % (start_restarts, restarts)
        current = unit_prop("InvocationID")
        if current and current != invocation:
            if invocation:
                stopped = None
            invocation = current
        journal = journal_since_invocation(invocation) if state == "active" else ""
        if READY_MARK in journal:
            if stopped and current == invocation and start_restarts == restarts == "0":
                try:
                    publish_feishu_gap(invocation, stopped, journal)
                except Exception as exc:
                    # A receipt is optional; never roll a healthy Gateway back for it.
                    log("Feishu restart gap unavailable: %s" % type(exc).__name__)
            return True, "ready"
        time.sleep(5)
    return False, "no '%s' within %ds" % (READY_MARK, timeout_s)


class StopIncomplete(RuntimeError):
    """A stop request is not proof that the old process has exited."""


def remaining_unit_processes(group):
    if not group:
        return []
    root = "/sys/fs/cgroup" + group
    try:
        # cgroup.procs contains direct members only; Workers use child cgroups.
        # populated includes every descendant, including concurrent child exits.
        with open(root + "/cgroup.events") as f:
            events = dict(line.split() for line in f if line.strip())
        if events.get("populated") == "0":
            return []
        if events.get("populated") != "1":
            raise StopIncomplete("Cannot verify the previous unit cgroup population")
        pids = []
        for directory, _, _ in os.walk(root):
            try:
                with open(directory + "/cgroup.procs") as f:
                    pids.extend(int(pid) for pid in f.read().split())
            except FileNotFoundError:
                pass
        return sorted(set(pids)) or ["populated-descendants"]
    except FileNotFoundError:
        return []
    except OSError as error:
        raise StopIncomplete("Cannot verify the previous unit cgroup is empty") from error


def stop_unit(rec):
    rec["oldMainPid"] = unit_prop("MainPID")
    old_group = unit_prop("ControlGroup")
    save(rec)
    try:
        p = sh(["systemctl", "stop", "--no-block", UNIT], timeout=30)
    except subprocess.TimeoutExpired as error:
        step(rec, "stop-incomplete", state=unit_active(), mainPid=unit_prop("MainPID"), timeout=True)
        raise StopIncomplete("Gateway stop is still pending; config was not changed") from error
    deadline = time.monotonic() + STOP_TIMEOUT_S
    state, main_pid = unit_active(), unit_prop("MainPID")
    remaining = remaining_unit_processes(old_group)
    while (state not in ("inactive", "failed") or main_pid != "0" or remaining) and time.monotonic() < deadline:
        time.sleep(1)
        state, main_pid = unit_active(), unit_prop("MainPID")
        remaining = remaining_unit_processes(old_group)
    if state not in ("inactive", "failed") or main_pid != "0" or remaining:
        step(rec, "stop-incomplete", rc=p.returncode, state=state, mainPid=main_pid, remainingPids=remaining)
        raise StopIncomplete("Gateway has not stopped (%s, MainPID=%s); config was not changed" % (state, main_pid))
    rec["stoppedAtMs"] = int(time.time() * 1000)
    # An empty failed unit allows recovery but cannot attest a clean shutdown.
    # Remember this even if a subsequent rollback stops a different process.
    if state == "failed":
        rec["failedStopObserved"] = True
    step(rec, "stopped", rc=p.returncode, state=state, oldMainPid=rec["oldMainPid"], mainPid=main_pid)


def start_unit(rec, label):
    restarts = unit_prop("NRestarts")
    p = sh(["systemctl", "start", "--no-block", UNIT], timeout=30)
    if p.returncode != 0:
        raise RuntimeError("Gateway start request failed: %s" % (p.stderr or p.stdout)[-500:])
    t0 = time.monotonic()
    stopped = rec.get("stoppedAtMs") if (label == "start" and rec.get("oldMainPid") not in
                                        (None, "", "0") and UNIT == "openclaw-gateway.service") else None
    ok, why = wait_ready(rec["readyTimeoutS"], restarts, stopped)
    step(rec, label, rc=p.returncode, ok=ok, why=why, seconds=round(time.monotonic() - t0),
         mainPid=unit_prop("MainPID"))
    return ok, why


# ------------------------------------------------------------- config writes

def parse_set(spec):
    """PATH=JSON or PATH=@FILE (file holds JSON). Returns (path, json_text)."""
    if "=" not in spec:
        raise ValueError("--set needs PATH=VALUE: %r" % spec)
    path, value = spec.split("=", 1)
    path = path.strip()
    if not PATH_RE.match(path):
        raise ValueError("bad config path: %r" % path)
    if value.startswith("@"):
        with open(value[1:], encoding="utf-8") as f:
            value = f.read()
    json.loads(value)  # strict JSON only; strings must be quoted
    return path, value.strip()


def config_set(path, value, dry_run):
    argv = [OPENCLAW, "config", "set", path, value, "--strict-json"]
    if dry_run:
        argv.append("--dry-run")
    p = sh(as_user(argv), timeout=CLI_TIMEOUT_S)
    out = (p.stdout + p.stderr).strip()
    # The CLI warns about env refs the Gateway resolves from its own env files.
    out = "\n".join(l for l in out.splitlines() if "missing env var" not in l)
    return p.returncode == 0, out[-600:]


def config_paths():
    """The Gateway's config and the Worker's own copy, whichever exist."""
    return [p for p in dict.fromkeys([CONFIG, WORKER_CONFIG]) if p and os.path.exists(p)]


def backup_configs(rec):
    """Byte copies beside the originals, owned like them."""
    backups = {}
    for path in config_paths():
        st = os.stat(path)
        backup = "%s.bak-self-restart-%s" % (path, rec["id"])
        shutil.copy2(path, backup)
        os.chown(backup, st.st_uid, st.st_gid)
        backups[path] = {"backup": backup, "uid": st.st_uid, "gid": st.st_gid, "mode": st.st_mode & 0o7777}
    rec["configBackups"] = backups
    rec["configBackup"] = (backups.get(CONFIG) or {}).get("backup")
    save(rec)
    return backups


def restore_configs(rec):
    restored = []
    for path, b in (rec.get("configBackups") or {}).items():
        shutil.copy2(b["backup"], path)
        os.chown(path, b["uid"], b["gid"])
        os.chmod(path, b["mode"])
        restored.append(path)
    return restored


def keep_config_owners(rec):
    """A command running as root that rewrites a config by rename leaves it
    root-owned, and the Gateway (running as RUN_AS) then cannot read it."""
    fixed = []
    for path, b in (rec.get("configBackups") or {}).items():
        if not os.path.exists(path):
            continue
        st = os.stat(path)
        if (st.st_uid, st.st_gid, st.st_mode & 0o7777) != (b["uid"], b["gid"], b["mode"]):
            os.chown(path, b["uid"], b["gid"])
            os.chmod(path, b["mode"])
            fixed.append(path)
    return fixed


def validate_configs():
    """[(path, ok, note)] for both configs: strict JSON, then `openclaw config
    validate` as the service user. A validator that times out says nothing
    about the file, so it does not count as a failure; readiness still decides."""
    out = []
    for path in config_paths():
        try:
            with open(path, encoding="utf-8") as f:
                json.load(f)
        except Exception as e:
            out.append((path, False, "not JSON: %s" % e))
            continue
        try:
            p = sh(as_user([OPENCLAW, "config", "validate"], ["OPENCLAW_CONFIG_PATH=" + path]), timeout=CLI_TIMEOUT_S)
        except subprocess.TimeoutExpired:
            out.append((path, True, "validator timed out"))
            continue
        text = "\n".join(l for l in (p.stdout + p.stderr).splitlines() if "missing env var" not in l).strip()
        out.append((path, p.returncode == 0, text[-300:]))
    return out


def command_problem(cmd):
    """Why --while-stopped CMD cannot run, or None. Checked before anything stops."""
    try:
        words = shlex.split(cmd)
    except ValueError as e:
        return "cannot parse: %s" % e
    if not words:
        return "empty command"
    exe = words[0]
    if "/" in exe:
        return None if os.path.isfile(exe) and os.access(exe, os.X_OK) else "%s is not an executable file" % exe
    return None if shutil.which(exe) or exe in ("cd", "set", "test", "[", "true", "exit") else "%s not found on PATH" % exe


def run_while_stopped(rec):
    """Run the command as root through /bin/sh while the Gateway is down. Its
    whole process group is killed on timeout so nothing outlives the window."""
    import signal
    cmd = rec["whileStopped"]
    timeout = rec.get("whileStoppedTimeoutS") or DEFAULT_WHILE_STOPPED_TIMEOUT_S
    child_env = dict(os.environ, V_SELF_RESTART_RUN_ID=rec["id"], V_SELF_RESTART_CONFIG=CONFIG,
                     V_SELF_RESTART_WORKER_CONFIG=WORKER_CONFIG)
    t0 = time.monotonic()
    p = subprocess.Popen(["/bin/sh", "-c", cmd], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                         env=child_env, start_new_session=True)
    try:
        out, err = p.communicate(timeout=timeout)
        rc, timed_out = p.returncode, False
    except subprocess.TimeoutExpired:
        os.killpg(p.pid, signal.SIGKILL)
        out, err = p.communicate()
        rc, timed_out = None, True
    result = {"command": cmd, "rc": rc, "timedOut": timed_out, "seconds": round(time.monotonic() - t0),
              "stdoutTail": (out or "")[-1500:], "stderrTail": (err or "")[-1500:]}
    rec["whileStoppedResult"] = result
    step(rec, "while-stopped", command=cmd, rc=rc, timedOut=timed_out, seconds=result["seconds"])
    if rc != 0:
        raise RuntimeError("--while-stopped %s (%s)" % ("timed out after %ds" % timeout if timed_out
                                                         else "exited %s" % rc, result["stderrTail"][-300:]))
    return result


# ------------------------------------------------- Codex app-server leftovers

ORPHAN_SQL_SELECT = ("SELECT rowid, value_json FROM plugin_state_entries "
                     "WHERE plugin_id='codex' AND namespace='app-server-processes'")


def pid_alive(pid):
    try:
        return isinstance(pid, int) and pid > 0 and os.path.isdir("/proc/%d" % pid)
    except Exception:
        return False


def clear_codex_orphans(db_path):
    """Delete Codex app-server registrations whose parent and child are both
    gone. With the Gateway stopped every registration is stale; a live pid that
    matches is left alone in case the number was reused. Without this, the first
    Codex turn after each restart failed with "Cannot reap registered Codex
    process" (2026-09-25 .. 10-06, six-plus times). Runs as RUN_AS."""
    import sqlite3
    if not os.path.exists(db_path):
        return {"skipped": "no state db"}
    con = sqlite3.connect(db_path, timeout=10)
    try:
        try:
            rows = con.execute(ORPHAN_SQL_SELECT).fetchall()
        except sqlite3.OperationalError as e:
            return {"skipped": str(e)}
        stale, kept = [], []
        for rowid, value in rows:
            try:
                v = json.loads(value)
                parent, child = v.get("parent", {}).get("pid"), v.get("child", {}).get("pid")
            except Exception:
                kept.append(rowid)
                continue
            (kept if pid_alive(parent) or pid_alive(child) else stale).append((rowid, value))
        if stale:
            con.executemany("DELETE FROM plugin_state_entries WHERE rowid=?", [(r,) for r, _ in stale])
            con.commit()
        return {"deleted": [{"rowid": r, "value": v} for r, v in stale], "kept": kept}
    finally:
        con.close()


def run_orphan_cleanup():
    if os.geteuid() == 0:
        p = sh(as_user(["python3", os.path.abspath(__file__), "--clear-codex-orphans", STATE_DB]), timeout=60)
        try:
            return json.loads(p.stdout.strip().splitlines()[-1])
        except Exception:
            return {"error": (p.stderr or p.stdout)[-400:]}
    return clear_codex_orphans(STATE_DB)


# ------------------------------------------------------------- Gateway queries

def helper_path():
    if GATEWAY_HELPER:
        return GATEWAY_HELPER
    for name in ("self-restart-gateway.mjs", "v-self-restart-gateway.mjs"):  # installed / repo
        if os.path.exists(os.path.join(HERE, name)):
            return os.path.join(HERE, name)
    return os.path.join(HERE, "self-restart-gateway.mjs")


def gateway_endpoint():
    """node binary, core dir and port exactly as the running Gateway was started."""
    pid = unit_prop("MainPID")
    if not pid.isdigit() or pid == "0":
        return None
    try:
        with open("/proc/%s/cmdline" % pid, "rb") as f:
            argv = [a.decode(errors="replace") for a in f.read().split(b"\0") if a]
    except OSError:
        return None
    entry = next((a for a in argv if a.endswith("/dist/index.js")), "")
    port = argv[argv.index("--port") + 1] if "--port" in argv[:-1] else ""
    if not port:
        try:
            with open(CONFIG) as f:
                port = str(json.load(f).get("gateway", {}).get("port") or "")
        except Exception:
            pass
    node = env("NODE", argv[0] if argv and os.path.basename(argv[0]).startswith("node") else "node")
    core = env("GATEWAY_CORE", os.path.dirname(os.path.dirname(entry)) if entry else "")
    if not core or not port:
        return None
    return {"pid": pid, "node": node, "core": core, "port": port}


def gateway_query(*, timeout=90, passive_ms=0):
    """{"workers": ..., "cron": {"jobs": [...]}, "relay": ...} from the running
    Gateway, read only (self-restart-gateway.mjs). {"error": ...} when it cannot
    be asked."""
    ep = gateway_endpoint()
    if not ep:
        return {"error": "Gateway endpoint unknown (unit %s)" % unit_active()}
    args = [ep["node"], "--no-warnings", helper_path(), "--core", ep["core"], "--port", ep["port"],
            "--pid", ep["pid"], "--config", CONFIG]
    if type(passive_ms) is int and 0 < passive_ms <= 6000:
        args += ["--wait-health-ms", str(passive_ms)]
    try:
        p = sh(args, timeout=timeout)
    except subprocess.TimeoutExpired:
        return {"error": "Gateway query timed out"}
    try:
        return json.loads(p.stdout.strip().splitlines()[-1])
    except Exception:
        return {"error": "Gateway query rc %d: %s" % (p.returncode, (p.stderr or p.stdout)[-300:])}


def dispatch_journal(invocation, since):
    """Bootstrap from this process only, then read overlapping incremental windows."""
    args = ["journalctl", "-u", UNIT, "_SYSTEMD_INVOCATION_ID=" + invocation,
            "--no-pager", "-q", "-o", "short-unix",
            "--grep", r"dispatching to agent|firsttext-e2e\.1|received message"]
    if since:
        args.extend(["--since", "@%d" % int(since)])
    p = sh(args, timeout=60)
    # journalctl --grep exits 1 when a quiet window contains no matches.
    if p.returncode and not (p.returncode == 1 and not p.stdout and not p.stderr):
        raise BusyAbort("Cannot verify Gateway dispatch history")
    lines = []
    for line in ANSI_RE.sub("", p.stdout).splitlines():
        m = re.match(r"^(\d+(?:\.\d+)?) (.*)$", line)
        if m:
            lines.append((float(m.group(1)), m.group(2)))
    return lines


# ------------------------------------------------------------------- idle gate

DISPATCH_RE = re.compile(r"dispatching to agent")
DISPATCH_SESSION_RE = re.compile(r"dispatching to agent \(session=([^)]+)\)")
E2E_RE = re.compile(r"\[firsttext-e2e\.1\] (\{.*\})")
INBOUND_RE = re.compile(r"received message|dispatching to agent")
NO_METHOD_RE = re.compile(r"unknown method|method not found|no handler", re.I)
# vrelay.list belongs to the v-session-relay plugin (docs/inter-session/design.md
# §2.b, §6.6). Without the plugin the method is not registered, and the Gateway
# checks scopes before it looks a method up: an unregistered method needs
# operator.admin, so a read-only client is told "missing scope: operator.admin"
# rather than "unknown method".
RELAY_ABSENT_RE = re.compile(r"unknown method: vrelay\.|missing scope: operator\.admin")
# Send phases whose target turn is running or about to start. Queued sends and
# ones waiting on their own children or background work have no turn in flight;
# the relay re-queues them after a restart, so they are not a reason to wait.
RELAY_RUNNING_PHASES = ("starting", "running")


class BusyAbort(RuntimeError):
    """--if-busy abort and V never became idle: nothing was stopped."""


def requester_token(rec):
    """The chat/user id at the end of the requester's session key, as it
    appears in Feishu's "received message ... in oc_x" and "session=..." lines."""
    tail = (rec.get("sessionKey") or "").rsplit(":", 1)[-1]
    return tail if len(tail) >= 8 else None


def relay_running(relay, own_key):
    """Inter-session turns in flight per vrelay.list({active: true}), not counting
    one whose target is the requester's own session (that turn ends with the
    Gateway, like its Worker turn)."""
    items = [i for i in relay.get("items") or [] if isinstance(i, dict)]
    running = [i for i in items if i.get("phase") in RELAY_RUNNING_PHASES]
    own = sum(1 for i in running if own_key and i.get("target") == own_key)
    n = (relay.get("counts") or {}).get("running")
    if not isinstance(n, int) or isinstance(n, bool) or n < 0:
        n = len(running)
    # counts.running is the relay's own figure; never let the own-turn
    # subtraction hide a running turn the items do show.
    return max(0, n - own, len(running) - own)


class DispatchTracker:
    """Keep in-flight dispatches across overlapping journal polls for one restart only."""

    def __init__(self):
        self.pending = {}
        self.seen = set()
        # Keep receipt identities for this restart, even after their journal
        # window expires. Re-logging the same dispatch cannot earn new credit.
        self.receipts = set()
        self.ambiguous = {}
        self.invocation = None
        self.last_poll = None

    def update(self, journal, since, own):
        # Keep seen starts through the end of their journal window. A receipt
        # must never discharge a second turn when journalctl repeats a line.
        self.seen = {start for start in self.seen if start[0] >= since}
        for ts, line in journal:
            if ts < since:
                continue
            if DISPATCH_RE.search(line):
                match = DISPATCH_SESSION_RE.search(line)
                start = (ts, match.group(1) if match else None)
                if start not in self.seen:
                    self.seen.add(start)
                    self.pending[start] = own(ts, line)
                continue
            receipt = E2E_RE.search(line)
            if not receipt:
                continue
            try:
                record = json.loads(receipt.group(1))
            except (ValueError, RecursionError):
                continue
            key, at = record.get("sessionKey"), record.get("dispatcherAtMs")
            if not isinstance(key, str) or type(at) is not int:
                continue
            receipt_id = (key, at)
            if receipt_id in self.receipts:
                continue
            self.receipts.add(receipt_id)
            # Feishu timestamps the dispatcher immediately before logging
            # the session. Allow up to one second of journal delivery lag.
            matches = {start for start in self.pending
                       if start[1] == key and start[0] <= ts
                       and 0 <= round(start[0] * 1000) - at <= 1000}
            if len(matches) == 1:
                self._complete(key, matches.pop())
            elif matches:
                # Freeze candidates at receipt time. Future starts can never
                # be matched by this completion, even on overlapping polls.
                self.ambiguous.setdefault(key, []).append(matches)
        return sum(not requester for requester in self.pending.values())

    def _complete(self, key, start):
        """Only a unique match can resolve another receipt in the same session."""
        del self.pending[start]
        remaining = self.ambiguous.get(key)
        while remaining:
            resolved = False
            deferred = []
            for candidates in remaining:
                candidates.intersection_update(self.pending)
                if len(candidates) == 1:
                    del self.pending[candidates.pop()]
                    resolved = True
                elif candidates:
                    deferred.append(candidates)
            remaining = deferred
            if not resolved:
                break
        if remaining:
            self.ambiguous[key] = remaining
        else:
            self.ambiguous.pop(key, None)


def busy_reasons(rec, query, journal, now_s, tracker=None, since=None):
    """Why V is not idle right now; [] means idle. The requester's own turn is
    not a reason: the delay is there for it, and it ends with the Gateway. Its
    chat's messages from before the request are not either; later ones are."""
    reasons = []
    key = rec.get("sessionKey")
    requested = rec.get("requestedEpoch") or 0
    own_active = False
    w = query.get("workers") or {"error": query.get("error", "no answer")}
    if w.get("error"):
        if not NO_METHOD_RE.search(w["error"]):  # a Gateway without the Worker pool has no Worker turns
            reasons.append("查询 worker 状态失败：%s" % w["error"][:120])
    else:
        others, queued = 0, int(w.get("pending") or 0)
        for x in w.get("workers") or []:
            queued += int(x.get("queued") or 0)
            listed = x.get("active") or []
            for a in listed:
                if key and a.get("sessionKey") == key:
                    own_active = True
                else:
                    others += 1
            if not listed:
                others += int(x.get("activeCount") or 0)
        if others:
            reasons.append("worker 有 %d 个回合在跑" % others)
        if queued:
            reasons.append("worker 有 %d 个回合在排队" % queued)
    c = query.get("cron") or {"error": query.get("error", "no answer")}
    if c.get("error"):
        reasons.append("查询 cron 失败：%s" % c["error"][:120])
    else:
        # A stream cron's resident watcher has only streamStatus=running; it is
        # never idle and is restarted with the Gateway. runningAtMs is a turn.
        running = [j.get("name") or j.get("id") for j in c.get("jobs") or [] if j.get("runningAtMs")]
        if running:
            reasons.append("cron 回合在跑：%s" % "、".join(str(n) for n in running[:3]))
    # No "relay" at all: the Gateway could not be asked (already a reason above)
    # or the installed helper predates the relay query.
    r = query.get("relay")
    if isinstance(r, dict) and r.get("error"):
        if not (NO_METHOD_RE.search(r["error"]) or RELAY_ABSENT_RE.search(r["error"])):
            reasons.append("查询会话协作失败：%s" % r["error"][:120])
    elif isinstance(r, dict):
        n = relay_running(r, key)
        if n:
            reasons.append("会话协作有 %d 个回合在跑" % n)
    token = requester_token(rec)

    def own(ts, msg):
        return bool(token) and ts < requested and token in msg

    if since is None:
        since = now_s - DISPATCH_WINDOW_S
    inflight = (tracker or DispatchTracker()).update(journal, since, own)
    if inflight:
        reasons.append("有 %d 条消息分发后还没确认完成" % inflight)
    inbound = [ts for ts, m in journal if INBOUND_RE.search(m) and not own(ts, m)]
    if inbound and now_s - max(inbound) < INBOUND_QUIET_S:
        reasons.append("%d 秒内有新消息进来" % INBOUND_QUIET_S)
    return reasons, own_active


def running_streams(query):
    jobs = (query.get("cron") or {}).get("jobs")
    if jobs is None:
        return None
    return [j["id"] for j in jobs if j.get("kind") == "stream" and j.get("enabled") and j.get("streamStatus") == "running"]


def passive_health_budget(rec, deadline):
    """Order a planned WAL checkpoint behind the existing passive read when possible."""
    if (rec.get("prepareReads") != "checkpoint" or rec.get("ifBusy") != "abort"
            or rec.get("sets") or rec.get("whileStopped") or rec.get("readPreparation")):
        return 0
    left = int(1000 * (deadline - time.monotonic()))
    if left <= 0:
        return 0
    try:
        wal = read_file_generation(os.path.join(os.path.dirname(CONFIG), "agents", AGENT,
                                                "agent", "openclaw-agent.sqlite-wal"))
    except OSError:
        return 0
    return min(6000, left) if wal and 0 < wal[2] <= 64 * 1024 ** 2 else 0


def check_idle(rec, tracker, *, passive_ms=0):
    state = unit_active()
    if state != "active":
        return [], {"unit": state}
    invocation = unit_prop("InvocationID")
    if not invocation or tracker.invocation not in (None, invocation):
        raise BusyAbort("Gateway invocation unavailable or changed while checking idle")
    query = gateway_query(passive_ms=passive_ms) if passive_ms else gateway_query()
    if passive_ms:
        info = query.get("passiveHealth") if isinstance(query, dict) else None
        if (isinstance(info, dict) and info.get("result") in ("advanced", "timeout", "unsupported")
                and type(info.get("ms")) is int and 0 <= info["ms"] <= 90000):
            rec["passiveHealth"] = {"result": info["result"], "ms": info["ms"]}
    streams = running_streams(query)
    if streams is not None:
        rec["streamsBefore"] = streams
    now_s = time.time()
    # A Feishu turn can predate the restart request by much more than 4 min.
    # Never charge this process for unfinished dispatches from an earlier one.
    since = 0 if tracker.last_poll is None else min(tracker.last_poll, now_s - DISPATCH_WINDOW_S)
    journal = dispatch_journal(invocation, since)
    if unit_prop("InvocationID") != invocation:
        raise BusyAbort("Gateway changed during dispatch history read")
    reasons, own_active = busy_reasons(rec, query, journal, now_s, tracker, since)
    tracker.invocation = invocation
    tracker.last_poll = now_s
    detail = {"ownTurnActive": own_active}
    if rec.get("sequenceWorkerTurn"):
        detail["twoBackgroundWorkers"] = has_two_background_workers(query)
    return reasons, detail


def idle_gate(rec, t0, deadline, tracker):
    """Return once V is idle, or once the deadline passes with
    --if-busy wait-then-proceed; raise BusyAbort with --if-busy abort."""
    mode = rec.get("ifBusy") or "wait-then-proceed"
    if (rec.get("idleTimeoutS") if rec.get("idleTimeoutS") is not None else DEFAULT_IDLE_TIMEOUT_S) <= 0:
        # Still note which streams run, for the check after the restart.
        streams = running_streams(gateway_query()) if unit_active() == "active" else None
        if streams is not None:
            rec["streamsBefore"] = streams
        rec["idleGate"] = {"result": "skipped"}
        step(rec, "idle-gate-skipped")
        return
    rec["phase"] = "waiting-idle"
    checks, last = 0, None
    while True:
        # This wait precedes all status/dispatch checks, never a stop
        # authorization. A busy database still cancels with no retries.
        ms = passive_health_budget(rec, deadline)
        reasons, detail = check_idle(rec, tracker, passive_ms=ms) if ms else check_idle(rec, tracker)
        checks += 1
        waited = round(time.monotonic() - t0)
        if not reasons:
            rec["idleGate"] = dict({"result": "idle", "waitedS": waited, "checks": checks}, **detail)
            step(rec, "idle", waitedS=waited, checks=checks, **detail)
            rec.pop("phase", None)
            return
        if reasons != last:
            step(rec, "busy", reasons=reasons, waitedS=waited)
            last = reasons
        if time.monotonic() >= deadline:
            rec["idleGate"] = {"result": "timeout", "mode": mode, "waitedS": waited, "checks": checks,
                               "reasons": reasons}
            rec.pop("phase", None)
            if mode == "abort":
                raise BusyAbort("V stayed busy for %ds: %s" % (waited, "; ".join(reasons)))
            step(rec, "busy-timeout-proceed", waitedS=waited, reasons=reasons)
            return
        time.sleep(max(1, min(IDLE_POLL_S, deadline - time.monotonic())))


def gate_and_revalidate(rec):
    """Idle gate, then the --set dry-runs again (the config may have changed
    while waiting). Dry-runs take seconds each, so look once more after them."""
    timeout = rec.get("idleTimeoutS") if rec.get("idleTimeoutS") is not None else DEFAULT_IDLE_TIMEOUT_S
    t0 = time.monotonic()
    deadline = t0 + max(0, timeout)
    tracker = DispatchTracker()
    while True:
        idle_gate(rec, t0, deadline, tracker)
        for s in rec["sets"]:
            ok, out = config_set(s["path"], s["value"], dry_run=True)
            if not ok:
                raise RuntimeError("dry-run no longer passes for %s: %s" % (s["path"], out))
        if not rec["sets"] or rec["idleGate"]["result"] != "idle":
            return tracker
        reasons, _ = check_idle(rec, tracker)
        if not reasons:
            return tracker
        step(rec, "busy-again", reasons=reasons)


# ------------------------------------------------------------ after the restart

POST_CHECK_PATTERNS = {
    "cannotReap": "Cannot reap registered Codex process",
    "invalidConfig": "InvalidConfigError",
    "restartRecoveryClaimChanged": "restart recovery claim changed",
    "streamAckTimeout": "Worker stream acknowledgement timed out",
    "codexInspectFailed": "Cannot inspect Codex processes",
    "rebuilding": "is rebuilding",
}
POST_CHECK_LABELS = {
    "cannotReap": "Cannot reap", "invalidConfig": "InvalidConfig", "restartRecoveryClaimChanged": "恢复冲突",
    "streamAckTimeout": "stream-ack 超时", "codexInspectFailed": "Cannot inspect Codex", "rebuilding": "rebuilding",
}


def post_checks(text):
    out = {k: text.count(v) for k, v in POST_CHECK_PATTERNS.items()}
    out["workersReady"] = text.count('"stage":"pool-ready"')
    return out


def stream_state(query, before):
    """Every enabled stream cron must be running again; one that ran before the
    restart and is now gone or disabled is reported too."""
    cron = query.get("cron") or {"error": query.get("error", "no answer")}
    if cron.get("error"):
        return {"ok": False, "error": cron["error"][:200]}
    streams = [j for j in cron.get("jobs") or [] if j.get("kind") == "stream" and j.get("enabled")]
    not_running = [{"id": j["id"], "name": j.get("name"), "status": j.get("streamStatus")}
                   for j in streams if j.get("streamStatus") != "running"]
    missing = [i for i in before or [] if i not in {j["id"] for j in streams}]
    return {"ok": not not_running and not missing, "enabled": len(streams),
            "running": len(streams) - len(not_running), "notRunning": not_running, "missing": missing}


WARM_LINE = re.compile(r"\[vlab-worker:([0-9]{1,5})\]\s+\[worker-runtime-prewarm\.3\]\s+(\{.{1,4096}\})\s*$")


def prewarm_counts(query, text):
    """Pool-ready includes deferred-to-normal-turn. Require all three proofs,
    matched to the unique active slot and PID. Never copy journal text."""
    workers = query.get("workers") or {}
    live = [w for w in workers.get("workers") or [] if w.get("ready") and not w.get("retiring")]
    if not live:
        return None
    slots = [w.get("slot") for w in live]
    pids = [w.get("pid") for w in live]
    seen = {}
    for line in text.splitlines():
        if "[worker-runtime-prewarm.3]" not in line:
            continue
        match = WARM_LINE.search(line)
        if not match:
            continue
        try:
            result = json.loads(match[2])
            if type(result.get("pid")) is not int:
                continue
            pair = (int(match[1]), result["pid"])
            status = result.get("status")
            complete = status == "ready" and all(
                result.get(k) is True for k in ("sessionStorePrepared", "sessionKeysPrepared", "skillSnapshotPrepared"))
            category = "verified" if complete else "deferred" if status == "deferred-to-normal-turn" else "unknown"
            # Ambiguous receipts cannot be reconciled from a single poll.
            seen[pair] = category if pair not in seen else "unknown"
        except (AttributeError, ValueError, RecursionError):
            continue
    counts = dict(verified=0, deferred=0, unknown=0, active=len(live))
    for slot, pid in zip(slots, pids):
        if (type(slot) is int and slot >= 0 and slots.count(slot) == 1 and
                type(pid) is int and pid > 1 and pids.count(pid) == 1):
            counts[seen.get((slot, pid), "unknown")] += 1
        else:
            counts["unknown"] += 1
    return counts


def worker_state(query):
    w = query.get("workers") or {"error": query.get("error", "no answer")}
    if w.get("error"):
        if NO_METHOD_RE.search(w["error"]):
            return {"ok": True, "skipped": "no Worker pool"}
        return {"ok": False, "error": w["error"][:200]}
    ready = sum(1 for x in w.get("workers") or [] if x.get("ready") and not x.get("retiring"))
    want = int(w.get("minWorkers") or 1)
    result = {"ok": ready >= want and not w.get("closing"), "ready": ready, "minWorkers": want}
    phase = w.get("startupPhase")
    if w.get("startupMode") == "background-vds" and phase in ("warming", "ready", "retrying", "degraded", "closed"):
        if w.get("closing") and phase != "retrying":
            phase = "closed"
        result.update(background=True, phase=phase)
        result["ok"] = result["ok"] and phase == "ready"
    return result


def has_two_background_workers(query):
    w = worker_state(query)
    if not (w.get("ok") and w.get("background") and w.get("minWorkers") == 2 and w.get("ready") == 2):
        return False
    active = [x for x in query["workers"]["workers"] if x.get("ready") and not x.get("retiring")]
    for field, lower in (("slot", 0), ("pid", 2)):
        ids = [x.get(field) for x in active]
        if not all(type(v) is int and v >= lower for v in ids) or len(set(ids)) != 2:
            return False
    return True


def settle(rec):
    """Wait for streams and foreground pools. Record background capacity separately."""
    timeout = rec.get("settleTimeoutS") if rec.get("settleTimeoutS") is not None else DEFAULT_SETTLE_TIMEOUT_S
    t0 = time.monotonic()
    while True:
        query = gateway_query()
        streams, workers = stream_state(query, rec.get("streamsBefore")), worker_state(query)
        if (streams["ok"] and (workers["ok"] or workers.get("background"))) or time.monotonic() - t0 >= timeout:
            break
        time.sleep(SETTLE_POLL_S)
    rec["streams"], rec["workerPool"] = streams, workers
    step(rec, "settled", seconds=round(time.monotonic() - t0), streams=streams, workers=workers)
    return query


def after_start(rec):
    invocation = unit_prop("InvocationID")
    query = settle(rec)
    text = journal_since_invocation(invocation)
    rec["postChecks"] = post_checks(text)
    rec.pop("workerPrewarm", None)
    if invocation and unit_prop("InvocationID") == invocation:
        counts = prewarm_counts(query, text)
        if counts is not None:
            rec["workerPrewarm"] = counts
    rec["warnings"] = warnings(rec)


def gateway_ready_text(rec):
    return "Gateway 已就绪，用户可见回复尚未验证" + ("；有 %d 项告警" % len(rec["warnings"]) if rec["warnings"] else "")


def warnings(rec):
    out = []
    if rec.get("failedStopObserved"):
        out.append("停机时检测到旧服务处于 failed 状态，不能按正常关停验收，请核对上一次退出原因")
    gate = rec.get("idleGate") or {}
    if gate.get("result") == "timeout":
        out.append("等了 %s 秒 V 仍在忙（%s），按 wait-then-proceed 照常重启" % (
            gate.get("waitedS"), "；".join(gate.get("reasons") or [])))
    st = rec.get("streams")
    if st and not st.get("ok"):
        if st.get("error"):
            out.append("stream cron 状态查不到：%s" % st["error"])
        for j in st.get("notRunning") or []:
            out.append("stream cron 没有恢复：%s（%s）" % (j.get("name") or j["id"], j.get("status")))
        for i in st.get("missing") or []:
            out.append("重启前在跑的 stream cron %s 现在不在或已停用" % i)
    wp = rec.get("workerObserved") or rec.get("workerPool")
    end = rec.get("workerObservationEnd")
    if end and not rec.get("workerObserved"):
        out.append("备用 Worker 后续状态未核实（%s）" % end)
    if wp and not wp.get("ok") and wp.get("phase") != "warming":
        label = "备用 Worker 降级" if wp.get("background") else "worker 池未就绪"
        out.append("%s：%s" % (label, wp.get("error") or "%s/%s" % (wp.get("ready"), wp.get("minWorkers"))))
    warm = rec.get("workerPrewarm")
    if wp and wp.get("background") and wp.get("ok") and warm and warm["verified"] < warm["active"]:
        out.append("备用 Worker 预热未全部核实（%d/%d）" % (warm["verified"], warm["active"]))
    pc = rec.get("postChecks") or {}
    bad = ["%s %d 次" % (POST_CHECK_LABELS[k], pc[k]) for k in POST_CHECK_PATTERNS if pc.get(k)]
    if bad:
        out.append("启动后日志：" + "、".join(bad))
    return out


def notify(rec, text):
    """To --chat; without one, only failures and warnings go to the sentinel's
    alert chat, so a restart nobody asked to hear about stays quiet."""
    chat = rec.get("chat")
    if not chat and rec.get("outcome") == "ok" and not rec.get("warnings"):
        return None
    try:
        import sentinel
    except Exception as e:
        log("no sentinel module for Feishu: %s" % e)
        return False
    if chat:
        sentinel.ALERT_CHAT = chat
    return bool(sentinel.feishu(text))


def wake(rec, text):
    key = rec.get("sessionKey")
    if not key:
        return None
    import pwd
    import tempfile
    fd, msg_path = tempfile.mkstemp(prefix="v-self-restart-wake-", suffix=".txt")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(text)
    if os.geteuid() == 0:
        pw = pwd.getpwnam(RUN_AS)
        os.chown(msg_path, pw.pw_uid, pw.pw_gid)
    base = [OPENCLAW, "agent", "--agent", AGENT, "--session-key", key, "--message-file", msg_path,
            "--json", "--timeout", str(WAKE_TIMEOUT_S - 60)]
    attempts = []
    try:
        # With --deliver the reply goes back to the session's own chat. If the
        # Gateway cannot resolve a delivery route it refuses the whole request
        # and no turn runs, so retry without delivery: the turn still runs and
        # the agent can post with its message tool.
        for deliver in (True, False):
            argv = base + (["--deliver"] if deliver else [])
            p = sh(as_user(["timeout", "-k", "15", str(WAKE_TIMEOUT_S)] + argv), timeout=WAKE_TIMEOUT_S + 30)
            out = p.stdout + p.stderr
            attempts.append({"deliver": deliver, "rc": p.returncode, "tail": out[-400:]})
            if p.returncode == 0 or not re.search(r"[Cc]hannel is required|deliver", out):
                break
        return dict(attempts[-1], attempts=len(attempts))
    except Exception as e:
        return {"error": str(e), "attempts": attempts}
    finally:
        os.unlink(msg_path)


def summary(rec):
    sets = ", ".join(s["path"] for s in rec.get("sets", [])) or "无"
    lines = ["V 自重启 %s：%s" % (rec["id"], rec["outcomeText"]),
             "原因：%s（%s）" % (rec["reason"], rec["requestedBy"]),
             "配置改动：%s" % sets]
    gate = rec.get("idleGate") or {}
    if gate.get("result") == "idle":
        lines.append("空闲闸门：等了 %s 秒确认空闲（查了 %s 次）" % (gate.get("waitedS"), gate.get("checks")))
    elif gate.get("result") == "skipped":
        lines.append("空闲闸门：跳过（--idle-timeout 0）")
    elif gate.get("result") == "timeout":
        lines.append("空闲闸门：等了 %s 秒仍忙（%s）" % (gate.get("waitedS"), "；".join(gate.get("reasons") or [])))
    ws = rec.get("whileStoppedResult")
    if ws:
        lines.append("停服期间命令：%s → %s，%s 秒" % (
            ws["command"], "超时被终止" if ws.get("timedOut") else "退出码 %s" % ws["rc"], ws["seconds"]))
    if rec.get("configValidation"):
        bad = [v for v in rec["configValidation"] if not v["ok"]]
        lines.append("配置校验：%s" % ("通过" if not bad else "不通过 " + "；".join(
            "%s：%s" % (os.path.basename(v["path"]), v["note"][-120:]) for v in bad)))
    prep = rec.get("readPreparation")
    if prep and prep.get("discarded") == "unit-failed":
        lines.append("旧服务异常退出，本轮预读结果已撤销，按原生路径恢复")
    elif prep:
        lines.append("旧服务在线准备耗时 %.1f 秒" % (prep["ms"] / 1000))
    if rec.get("readPreparationSkipped") == "nonempty-wal":
        if rec.get("outcome") == "preparation-aborted":
            lines.append("主库 WAL 非空，未获准执行检查点，原服务仍在运行")
        else:
            lines.append("主库 WAL 非空，未执行在线检查点，本次走常规启动检查")
    if rec.get("gatewayAfterStopMs") is not None:
        lines.append("发出停机请求至 Gateway 就绪 %.1f 秒" % (rec["gatewayAfterStopMs"] / 1000))
    elif rec.get("readySeconds") is not None:
        lines.append("请求启动至 Gateway 检查结束 %s 秒" % rec["readySeconds"])
    st = rec.get("streams")
    if st:
        lines.append("stream cron：%s" % ("%d/%d 已恢复 running" % (st["running"], st["enabled"]) if st.get("ok")
                                         else "⚠️ 未全部恢复" if not st.get("error") else "⚠️ 状态查不到"))
    wp = rec.get("workerObserved") or rec.get("workerPool")
    if wp and not wp.get("skipped"):
        counts = "%s/%s" % (wp.get("ready", "?"), wp.get("minWorkers", "?"))
        if wp.get("background"):
            phase = {"warming": "后台启动中", "retrying": "等待重试", "ready": "已就绪",
                     "degraded": "降级运行", "closed": "已关闭"}.get(wp.get("phase"), "状态未知")
            if rec.get("workerObservationEnd") and not rec.get("workerObserved"):
                phase = "后续状态未核实，初次观察"
            elif wp.get("phase") == "ready" and not wp.get("ok"):
                phase = "容量不足"
            lines.append("备用 Worker %s，%s 就绪" % (phase, counts))
        else:
            lines.append("worker 池：%s 就绪" % counts)
    warm = rec.get("workerPrewarm")
    if warm:
        lines.append("在岗 Worker 已核实完整预热 %d/%d，推迟 %d，未核实 %d" % (
            warm["verified"], warm["active"], warm["deferred"], warm["unknown"]))
    pc = rec.get("postChecks") or {}
    if pc:
        lines.append("Codex 旧登记清理 %d 行；启动后 %s" % (
            len((rec.get("codexOrphans") or {}).get("deleted", [])),
            "、".join("%s %d 次" % (POST_CHECK_LABELS[k], pc.get(k, 0)) for k in POST_CHECK_PATTERNS)))
    for w in rec.get("warnings") or []:
        lines.append("⚠️ " + w)
    if rec.get("error"):
        lines.append("错误：%s" % rec["error"])
    lines.append("记录：sudo v-self-restart --status %s" % rec["id"])
    return "\n".join(lines)


def wake_text(rec):
    text = "[v-self-restart] 你 %s 发起的 Gateway 重启已结束：%s。\n\n%s" % (
        rec["requestedAt"], rec["outcomeText"], summary(rec))
    if rec.get("then"):
        text += "\n\n你重启前留给自己的下一步：%s" % rec["then"]
    return text


class PreparationAbort(Exception):
    """A planned handoff failed before the Gateway received a stop request."""


def preparation_budget_ok():
    # Resource checks run only while this one planned preparation is in flight.
    # Do not start blind or compete for memory with the serving Gateway.
    try:
        # Load is host-wide, so compare with host logical CPUs, not this
        # helper's affinity. Catch sustained severe contention even when
        # PSI is absent. Never turn this into a gate on native recovery.
        logical = os.cpu_count()
        if not logical or not 0 <= os.getloadavg()[0] < 3 * logical:
            return False
        with open("/proc/meminfo", encoding="ascii") as fp:
            available = next(int(s.split()[1]) for s in fp if s.startswith("MemAvailable:"))
        if available < 1024 * 1024:  # KiB
            return False
        for resource, limit in (("memory", 1.0), ("io", 10.0)):
            name = "/proc/pressure/" + resource
            if os.path.exists(name):
                with open(name, encoding="ascii") as fp:
                    for line in fp:
                        if line.startswith("full avg10=") and float(line.split()[1].split("=")[1]) >= limit:
                            return False
        return True
    except (OSError, ValueError, IndexError, StopIteration):
        return False


def available_memory_bytes():
    with open("/proc/meminfo", encoding="ascii") as fp:
        free = next(int(s.split()[1]) for s in fp if s.startswith("MemAvailable:")) * 1024
    return max(0, free)


def state_warm_headroom(pid):
    """Respect the serving process's explicit read-ahead opt-in. Export one number, no environment."""
    if not re.fullmatch(r"[1-9][0-9]*", str(pid)):
        return 0
    try:
        with open("/proc/%s/environ" % pid, "rb") as fp:
            if b"OPENCLAW_DB91_STATE_READ_AHEAD_ENABLE=1" not in fp.read(1024 * 1024).split(b"\0"):
                return 0
        return available_memory_bytes()
    except (OSError, ValueError, IndexError, StopIteration):
        return 0


def read_file_generation(file):
    try:
        st = os.stat(file, follow_symlinks=False)
    except FileNotFoundError:
        return None
    return st.st_dev, st.st_ino, st.st_size, st.st_ctime_ns, st.st_mtime_ns


class RestartReader:
    """One disposable helper. Physical checkpoint and read-only scans never share a process."""
    def __init__(self, endpoint, entry, mode, *, sequence=False):
        import pwd
        user = pwd.getpwnam(RUN_AS)
        if user.pw_uid == 0 or not os.path.isabs(endpoint["node"]):
            raise PreparationAbort("no unprivileged reader")
        self.pid = endpoint["pid"]
        self.root = os.path.dirname(CONFIG)
        self.db = os.path.join(self.root, "agents", AGENT, "agent", "openclaw-agent.sqlite")
        self.generation = self.files()
        if not self.generation[0] or self.generation[2]:
            raise PreparationAbort("store unavailable")
        # Run only after setuid, with no inherited tokens or NODE_OPTIONS.
        argv = ["/usr/bin/nice", "-n", "12"]
        if os.path.isfile("/usr/bin/ionice"):
            argv += ["/usr/bin/ionice", "-c", "3"]
        argv += [endpoint["node"], "--max-old-space-size=384", entry, AGENT, self.pid, mode]
        room = state_warm_headroom(self.pid) if mode != "checkpoint" else 0
        self.allow_after_exit = mode == "full" and room > 0
        self.deferred_size = 0
        self.proc = subprocess.Popen(
            argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            bufsize=0, start_new_session=True, cwd=RUN_AS_HOME,
            user=user.pw_uid, group=user.pw_gid, extra_groups=[], umask=0o077,
            env={"HOME": RUN_AS_HOME, "PATH": "/usr/bin:/bin", "NODE_NO_WARNINGS": "1",
                 "OPENCLAW_STATE_DIR": self.root, "OPENCLAW_CONFIG_PATH": CONFIG,
                 "OPENCLAW_DB91_INTEGRITY_STATE_ROOT": self.root,
                 "OPENCLAW_RESTART_READ_HEADROOM": str(room),
                 "OPENCLAW_RESTART_TURN_HARNESS": "vlab-worker" if sequence and mode == "full" else "",
                 "OPENCLAW_RESTART_READ_AFTER_EXIT": "1" if self.allow_after_exit else "0",
                 "OPENCLAW_DB91_STATE_READ_AHEAD_ENABLE": "1" if room else "0"})
        self.armed_at = None

    def files(self):
        return tuple(read_file_generation(self.db + suffix) for suffix in ("", "-wal", "-journal"))

    def read(self, timeout, *, checkpoint=False):
        deadline = time.monotonic() + timeout
        reply = bytearray()
        while True:
            # Bound even the native FTS worker's read transaction on the first write.
            if not checkpoint and self.files() != self.generation:
                raise PreparationAbort("store changed")
            if not preparation_budget_ok():
                raise PreparationAbort("resource pressure")
            left = deadline - time.monotonic()
            if left <= 0:
                raise PreparationAbort("reader timeout")
            if not select.select([self.proc.stdout], [], [], min(0.5, left))[0]:
                continue
            chunk = os.read(self.proc.stdout.fileno(), 128)
            reply.extend(chunk)
            if not chunk or len(reply) > 96:
                raise PreparationAbort("reader unavailable")
            if reply.endswith(b"\n"):
                return bytes(reply)

    def checkpoint(self, size):
        if self.read(8, checkpoint=True) != b"CHECKPOINTED %d\n" % size or self.proc.wait(timeout=1) != 0:
            raise PreparationAbort("checkpoint unavailable")
        main, wal, journal = self.files()
        if (not main or main[:2] != self.generation[0][:2] or not wal or
                wal[:2] != self.generation[1][:2] or wal[2] != 0 or journal):
            raise PreparationAbort("checkpoint changed identity")

    def prepare(self):
        match = re.fullmatch(rb"PREPARED ([1-9][0-9]{0,5}) ([0-9]{1,15})"
                             rb"(?: ([0-9]{1,10}) ([0-9]{1,6})| AFTER ([1-9][0-9]{0,9}))?\n", self.read(600))
        if not match:
            raise PreparationAbort("no clean preparation")
        counts = {"sessions": int(match[1]), "ftsRows": int(match[2])}
        if counts["sessions"] > 100000:
            raise PreparationAbort("session count out of range")
        if match[3]:
            if int(match[3]) > 2 * 1024 ** 3 or int(match[4]) > 600000:
                raise PreparationAbort("invalid read-ahead counters")
            counts.update(stateReadBytes=int(match[3]), stateReadMs=int(match[4]))
        if match[5]:
            if not self.allow_after_exit or not 1024 ** 3 < int(match[5]) <= 2 * 1024 ** 3:
                raise PreparationAbort("invalid deferred read size")
            self.deferred_size = int(match[5])
        return counts

    def request_after_exit(self):
        # This private pipe is unbuffered. Never wait for a reply or reuse it
        # to signal readiness. Both sides recheck the budget after shutdown.
        size, self.deferred_size = self.deferred_size, 0
        if (not size or not self.allow_after_exit or self.armed_at is None
                or not 0 <= time.monotonic() - self.armed_at < 30 or self.proc.poll() is not None
                or not preparation_budget_ok()):
            return False
        room = available_memory_bytes()
        if not 2 * size + 1024 ** 3 <= room < 2 ** 53:
            return False
        command = b"WARM %d\n" % room
        fd = self.proc.stdin.fileno()
        os.set_blocking(fd, False)
        return os.write(fd, command) == len(command)

    def arm(self):
        if unit_prop("MainPID") != self.pid:
            raise PreparationAbort("Gateway changed")
        self.proc.stdin.write(b"ARM\n")
        if self.read(2) != b"ARMED\n":
            raise PreparationAbort("reader rejected cutover")
        # A pressure spike or a commit can race the last blocking read.
        if not preparation_budget_ok():
            raise PreparationAbort("resource pressure")
        if self.files() != self.generation:
            raise PreparationAbort("store changed")
        self.armed_at = time.monotonic()

    def close(self):
        # No helper failure may suppress native rollback, notification or wake.
        try:
            self.proc.stdin.close()
        except OSError:
            pass
        for action in (None, self.proc.terminate, self.proc.kill):
            try:
                if action is not None:
                    action()
                self.proc.wait(timeout=1)
                break
            except (OSError, subprocess.TimeoutExpired):
                continue
        try:
            self.proc.stdout.close()
        except OSError:
            pass


def plan_reader(rec):
    requested = rec.get("prepareReads", "off")
    if requested == "off":
        return None
    if rec.get("sets") or rec.get("whileStopped") or (rec.get("idleGate") or {}).get("result") != "idle":
        return None
    if rec.get("sequenceWorkerTurn") and (
            requested not in ("required", "checkpoint") or rec.get("ifBusy") != "abort"
            or not rec["idleGate"].get("twoBackgroundWorkers")):
        raise PreparationAbort("requires a healthy two-worker background pool")
    if requested == "auto" and rec.get("ifBusy") != "abort":
        return None  # emergency and forced restarts retain the original path
    endpoint = gateway_endpoint()
    if not endpoint:
        return None
    entry = os.path.join(endpoint["core"], "dist", "restart-read-main.mjs")
    if not os.path.isfile(entry):
        return None
    if not preparation_budget_ok():
        raise PreparationAbort("resource pressure")
    db = os.path.join(os.path.dirname(CONFIG), "agents", AGENT, "agent", "openclaw-agent.sqlite")
    wal = read_file_generation(db + "-wal")
    # Never turn a normal read-only request into a physical write. The
    # separate opt-in operation reuses SQLite's native checkpoint, with no
    # lock wait and query_only enabled. All proof work happens afterwards.
    if wal and wal[2] > 0:
        if requested != "checkpoint":
            rec["readPreparationSkipped"] = "nonempty-wal"
            return None
        if wal[2] > 64 * 1024 * 1024 or unit_prop("MainPID") != endpoint["pid"]:
            raise PreparationAbort("checkpoint ineligible")
        before = time.monotonic()
        helper = RestartReader(endpoint, entry, "checkpoint")
        try:
            helper.checkpoint(wal[2])
        finally:
            helper.close()
        rec["readCheckpoint"] = {"ms": round(1000 * (time.monotonic() - before)), "bytes": wal[2]}
        if unit_prop("MainPID") != endpoint["pid"] or not preparation_budget_ok():
            raise PreparationAbort("checkpoint no longer current")
    if rec.get("sequenceWorkerTurn"):
        return RestartReader(endpoint, entry, "full", sequence=True)
    return RestartReader(endpoint, entry, requested if requested in ("shadow", "scans") else "full")


def prepare_cutover(rec, tracker):
    """Prepare at most once. Never stop on stale idle or cross a config/migration boundary."""
    started = time.monotonic()
    reader = None
    try:
        reader = plan_reader(rec)
        if reader is None:
            if rec.get("prepareReads", "off") not in ("off", "auto"):
                raise PreparationAbort("read preparation unavailable")
            return None
        rec["phase"] = "preparing-reads"
        step(rec, "read-preparation-started", mode=rec.get("prepareReads", "off"))
        counts = reader.prepare()
        prep = {"ms": round(1000 * (time.monotonic() - started)), **counts}
        rec["readPreparation"] = prep
        step(rec, "reads-prepared", **prep)
        rec.pop("phase", None)
        # Recheck once using the same dispatch tracker. Do not reset --idle-timeout.
        initial = rec["idleGate"]
        reasons, detail = check_idle(rec, tracker)
        if reasons:
            step(rec, "busy-after-preparation", reasons=reasons)
            if rec.get("ifBusy") == "abort":
                raise BusyAbort("V became busy during preparation")
            raise PreparationAbort("no quiet handoff")
        if rec.get("sequenceWorkerTurn") and not detail.get("twoBackgroundWorkers"):
            raise PreparationAbort("background pool changed during preparation")
        rec["idleGate"] = {**initial, **detail, "checks": initial["checks"] + 1}
        prep["revalidatedMs"] = round(1000 * (time.monotonic() - started)) - prep["ms"]
        reader.arm()
        prep["armed"] = True
        return reader
    except (PreparationAbort, BusyAbort):
        if reader:
            reader.close()
        raise
    except Exception as exc:
        if reader:
            reader.close()
        # Never echo untrusted reader output or file paths into a receipt.
        raise PreparationAbort("reader error: " + type(exc).__name__) from None
    finally:
        rec.pop("phase", None)


def maybe_warm_after_stop(rec, reader):
    if (reader is None or rec.get("prepareReads") not in ("required", "checkpoint")
            or not (rec.get("readPreparation") or {}).get("armed")):
        return
    try:
        if reader.request_after_exit() is True:
            rec["readPreparation"]["postStopReadRequested"] = True
    except Exception:
        pass  # An optional page read must never interfere with service recovery.


def give_worker_reads_head_start(rec, reader, cutover):
    """Delay only the optional automatic writing turn, never the receipt or incoming requests.

    A hint means the helper sent an offer. It proves nothing about consumption or Worker readiness.
    No new Gateway queries, no journal scans, no timing dependency on a systemctl call.
    """
    pool = rec.get("workerPool") or {}
    want = pool.get("minWorkers")
    if (reader is None or cutover is None or not rec.get("sessionKey") or rec.get("outcome") != "ok"
            or not rec.get("readyInvocation") or rec.get("prepareReads") in ("off", "shadow")
            or not pool.get("background") or pool.get("ok") or pool.get("phase") != "warming"
            or type(want) is not int or want not in (1, 2)):
        return
    start = time.monotonic()
    offers = 0
    try:
        end = min(start + 8, cutover + 30, reader.armed_at + 90)
        if start >= end:
            return
        while offers < want and time.monotonic() < end:
            if reader.proc.poll() is not None or reader.files() != reader.generation:
                break
            left = end - time.monotonic()
            if left <= 0:
                break
            if not select.select([reader.proc.stdout], [], [], min(0.5, left))[0]:
                continue
            data = os.read(reader.proc.stdout.fileno(), want - offers)
            if not data or data != b"W" * len(data):
                break
            offers += len(data)
        # Give the receivers a moment to recheck their own SQLite snapshots.
        if offers == want:
            time.sleep(min(0.25, max(0, end - time.monotonic())))
    except Exception:
        pass  # A failed scheduling hint must never suppress the requested wake.
    rec["wakeReadWaitMs"] = round(1000 * (time.monotonic() - start))
    rec["workerReadOffers"] = offers


def observe_background(rec, reader, cutover):
    """Resolve capacity separately from prewarm. Never attach another generation's data."""
    expected = rec.get("readyInvocation")
    if not expected:
        return "invocation-unavailable"
    end = min(reader.armed_at + 90, time.monotonic() + 30)
    while time.monotonic() < end:
        if reader.proc.poll() is not None:
            return "reader-exited"
        time.sleep(min(2, max(0, end - time.monotonic())))
        left = end - time.monotonic()
        if left < 1:
            break
        if unit_prop("InvocationID") != expected:
            return "invocation-changed"
        if reader.proc.poll() is not None:
            return "reader-exited"
        query = gateway_query(timeout=min(5, left))
        observed = worker_state(query)
        if unit_prop("InvocationID") != expected:
            return "invocation-changed"
        if observed.get("phase") == "warming":
            continue
        if observed.get("ready") is None or not (observed.get("ok") or observed.get("background")):
            return "query-unavailable"
        stamp_ms = round(1000 * (time.monotonic() - cutover))
        live = (query.get("workers") or {}).get("workers") or []
        remaining = end - time.monotonic()
        if remaining <= 0:
            break
        text = journal_since_invocation(expected, timeout=min(5, remaining)) if any(w.get("pid") for w in live) else ""
        counts = prewarm_counts(query, text)
        if unit_prop("InvocationID") != expected:
            return "invocation-changed"
        if time.monotonic() >= end:
            break
        rec["workerCheckedAfterStopMs"] = stamp_ms
        rec["workerObserved"] = observed
        if counts is not None:
            rec["workerPrewarm"] = counts
        if observed["ok"]:
            rec["workerObservedAfterStopMs"] = stamp_ms
            return "capacity-observed"
        phase = observed.get("phase")
        return phase if phase in ("retrying", "degraded", "closed") else "insufficient-capacity"
    return "timeout"


def finish_reader(rec, reader, cutover):
    """Follow the initial receipt with one bounded local status update, never a second wake."""
    if reader is None:
        return
    try:
        pool = rec.get("workerPool") or {}
        if rec.get("outcome") != "ok" or pool.get("ok") or pool.get("phase") != "warming":
            return
        # workerPool is the initial snapshot. Match subsequent proof to the new sample only.
        if "workerPrewarm" in rec:
            rec["workerPrewarmAtReady"] = rec.pop("workerPrewarm")
        try:
            reason = observe_background(rec, reader, cutover)
        except Exception:
            reason = "observation-error"
        rec["workerObservationEnd"] = reason
        rec["workerObservationEndedAfterStopMs"] = round(1000 * (time.monotonic() - cutover))
        rec["warnings"] = warnings(rec)
        rec["outcomeText"] = gateway_ready_text(rec)
        save(rec)
    except Exception:
        log("Worker follow-up status could not be saved")
    finally:
        reader.close()


# --------------------------------------------------------------- the run itself

def execute(run_id):
    rec = load(run_id)
    rec["state"] = "running"
    rec["unit"] = "v-self-restart-%s.service" % run_id
    step(rec, "started", delay=rec["delayS"])
    time.sleep(rec["delayS"])
    applied = False
    reader = None
    cutover = None
    try:
        tracker = gate_and_revalidate(rec)
        reader = prepare_cutover(rec, tracker)
        cutover = time.monotonic()
        stop_unit(rec)
        rec["stopMs"] = round(1000 * (time.monotonic() - cutover))
        if reader is not None and rec.get("failedStopObserved"):
            rec["readPreparation"]["discarded"] = "unit-failed"
            reader.close()
            reader = None
            step(rec, "reads-discarded", reason="unit-failed")
        else:
            maybe_warm_after_stop(rec, reader)
        if rec["sets"] or rec.get("whileStopped"):
            backup_configs(rec)
            applied = True
            for s in rec["sets"]:
                ok, out = config_set(s["path"], s["value"], dry_run=False)
                step(rec, "config-set", path=s["path"], ok=ok, out=out[-300:])
                if not ok:
                    raise RuntimeError("config set failed for %s: %s" % (s["path"], out))
            if rec.get("whileStopped"):
                try:
                    run_while_stopped(rec)
                finally:
                    fixed = keep_config_owners(rec)
                    if fixed:
                        step(rec, "config-owner-restored", paths=fixed)
                checks = validate_configs()
                rec["configValidation"] = [{"path": p, "ok": ok, "note": note} for p, ok, note in checks]
                step(rec, "config-validate", results=rec["configValidation"])
                bad = [c for c in rec["configValidation"] if not c["ok"]]
                if bad:
                    raise RuntimeError("config invalid after --while-stopped: %s" % "; ".join(
                        "%s: %s" % (c["path"], c["note"][-200:]) for c in bad))
        rec["codexOrphans"] = run_orphan_cleanup()
        step(rec, "codex-orphans", deleted=len(rec["codexOrphans"].get("deleted", [])),
             note=rec["codexOrphans"].get("skipped") or rec["codexOrphans"].get("error"))
        t0 = time.monotonic()
        ok, why = start_unit(rec, "start")
        rec["readySeconds"] = round(time.monotonic() - t0)
        if not ok:
            raise RuntimeError("Gateway did not become ready: %s" % why)
        rec["gatewayAfterStopMs"] = round(1000 * (time.monotonic() - cutover))
        invocation = unit_prop("InvocationID")
        after_start(rec)
        if invocation and unit_prop("InvocationID") == invocation:
            rec["readyInvocation"] = invocation
        if (rec.get("readyInvocation") and rec["workerPool"].get("ok") and
                rec["workerPool"].get("ready") is not None):
            rec["workerObservedAfterStopMs"] = round(1000 * (time.monotonic() - cutover))
        rec["outcome"] = "ok"
        rec["visibleReply"] = "not-verified"
        rec["outcomeText"] = gateway_ready_text(rec)
    except PreparationAbort as e:
        rec["error"] = str(e)[:120]
        rec["outcome"] = "preparation-aborted"
        rec["outcomeText"] = "在线准备未通过，已取消这次重启，原服务保持运行"
        step(rec, "preparation-aborted", error=rec["error"])
    except BusyAbort as e:
        rec["error"] = str(e)[-800:]
        rec["outcome"] = "busy-aborted"
        rec["outcomeText"] = "V 一直在忙，按 --if-busy abort 放弃；没有停服，也没有改配置"
        step(rec, "busy-aborted", error=rec["error"])
    except StopIncomplete as e:
        if reader:
            reader.close()
            reader = None
        rec["error"] = str(e)[-800:]
        rec["outcome"], rec["outcomeText"] = "stop-pending", "停止未完成，未修改配置；请检查原进程，不自动重复启动"
        step(rec, "stop-pending", error=rec["error"])
    except Exception as e:
        if reader:
            reader.close()
            reader = None
        rec["error"] = str(e)[-800:]
        rec["outcome"], rec["outcomeText"] = "failed", "失败"
        step(rec, "failed", error=rec["error"])
        if unit_active() != "active" or applied:
            # Put the old configs back and bring the Gateway up on them.
            try:
                if applied:
                    stop_unit(rec)
                    step(rec, "config-restored", paths=restore_configs(rec))
                rec["codexOrphans2"] = run_orphan_cleanup()
                ok, why = start_unit(rec, "rollback-start")
                rec["outcome"] = "rolled-back" if ok else "down"
                rec["outcomeText"] = ("失败，已恢复原配置并重新启动，Gateway 已就绪" if ok and applied
                                      else "失败，按原配置重新启动成功" if ok
                                      else "失败，回滚后 Gateway 仍未就绪，需要人工处理")
                if ok:
                    after_start(rec)
            except Exception as e2:
                rec["outcome"], rec["outcomeText"] = "down", "失败，回滚也出错，需要人工处理"
                rec["rollbackError"] = str(e2)[-800:]
    try:
        rec["state"] = "finished"
        rec["finishedAt"] = stamp()
        rec["finishedEpoch"] = time.time()
        save(rec)
        rec["notified"] = notify(rec, summary(rec))
        save(rec)
        # Wake whenever there is a Gateway to wake into, including a failure that
        # never stopped it (e.g. a dry-run that stopped passing during the delay).
        give_worker_reads_head_start(rec, reader, cutover)
        if unit_active() == "active":
            rec["wake"] = wake(rec, wake_text(rec))
            save(rec)
        log("%s finished: %s" % (run_id, rec["outcome"]))
        return 0 if rec["outcome"] == "ok" else 1
    finally:
        finish_reader(rec, reader, cutover)


# -------------------------------------------------------------------- request

def in_progress():
    for r in all_records():
        if r.get("state") in ("requested", "running"):
            unit = "v-self-restart-%s.service" % r["id"]
            if sh(["systemctl", "is-active", unit]).stdout.strip() in ("active", "activating"):
                return r
    return None


def last_finished_ago():
    best = None
    for r in all_records():
        # A run that gave up while V was busy never stopped anything.
        if r.get("state") == "finished" and r.get("finishedEpoch") and r.get("outcome") not in ("busy-aborted", "preparation-aborted"):
            ago = time.time() - r["finishedEpoch"]
            best = ago if best is None else min(best, ago)
    return best


def request(args):
    if os.geteuid() != 0:
        print("v-self-restart must run as root: sudo v-self-restart ...", file=sys.stderr)
        return 2
    if not args.reason or not args.requested_by:
        print("--reason and --requested-by are required", file=sys.stderr)
        return 2
    if args.chat and not CHAT_RE.match(args.chat):
        print("--chat must be a Feishu chat id (oc_...)", file=sys.stderr)
        return 2
    if args.session_key and not SESSION_KEY_RE.match(args.session_key):
        print("--session-key must look like agent:<id>:...", file=sys.stderr)
        return 2
    if args.sequence_worker_turn and args.prepare_reads not in ("required", "checkpoint"):
        print("--sequence-worker-turn requires --prepare-reads required or checkpoint", file=sys.stderr)
        return 2
    if args.prepare_reads not in ("auto", "off"):
        if args.set or args.while_stopped or args.idle_timeout <= 0 or args.if_busy != "abort":
            print("explicit read preparation needs a gated, abort-if-busy plain restart", file=sys.stderr)
            return 2
        if args.prepare_reads == "shadow" and UNIT == "openclaw-gateway.service":
            print("shadow comparison is only for isolated candidates", file=sys.stderr)
            return 2
    sets = []
    for spec in args.set or []:
        try:
            path, value = parse_set(spec)
        except Exception as e:
            print("invalid --set: %s" % e, file=sys.stderr)
            return 2
        ok, out = config_set(path, value, dry_run=True)
        print("dry-run %s: %s" % (path, "ok" if ok else "FAILED"))
        if not ok:
            print(out, file=sys.stderr)
            return 3
        sets.append({"path": path, "value": value})
    if args.while_stopped is not None:
        problem = command_problem(args.while_stopped)
        if problem:
            print("invalid --while-stopped: %s" % problem, file=sys.stderr)
            return 2
    busy = in_progress()
    if busy:
        print("another self-restart is in progress: %s" % busy["id"], file=sys.stderr)
        return 4
    ago = last_finished_ago()
    if ago is not None and ago < MIN_INTERVAL_S and not args.force:
        print("last self-restart finished %ds ago (< %ds); add --force if this is intended"
              % (ago, MIN_INTERVAL_S), file=sys.stderr)
        return 4
    if args.check:
        print("check passed: %d config change(s) validated%s; nothing changed"
              % (len(sets), ", --while-stopped command found" if args.while_stopped else ""))
        return 0
    run_id = now().strftime("%Y%m%d-%H%M%S-") + secrets.token_hex(2)
    rec = {"id": run_id, "state": "requested", "requestedAt": stamp(), "requestedEpoch": time.time(),
           "prepareReads": args.prepare_reads, "sequenceWorkerTurn": args.sequence_worker_turn,
           "reason": args.reason, "requestedBy": args.requested_by, "chat": args.chat,
           "sessionKey": args.session_key, "then": args.then, "sets": sets, "delayS": args.delay,
           "readyTimeoutS": args.ready_timeout, "idleTimeoutS": args.idle_timeout, "ifBusy": args.if_busy,
           "whileStopped": args.while_stopped, "whileStoppedTimeoutS": args.while_stopped_timeout,
           "settleTimeoutS": args.settle_timeout, "gatewayUnit": UNIT}
    save(rec)
    unit = "v-self-restart-%s" % run_id
    argv = ["systemd-run", "--unit", unit, "--description", "V self-restart %s" % run_id, "--collect",
            "--property", "TimeoutStartSec=infinity"]
    for k in sorted(os.environ):
        if k.startswith("V_SELF_RESTART_"):
            argv += ["--setenv", "%s=%s" % (k, os.environ[k])]
    argv += ["/usr/bin/python3", os.path.abspath(__file__), "--run", run_id]
    p = sh(argv, timeout=30)
    if p.returncode != 0:
        rec["state"], rec["error"] = "finished", "systemd-run failed: " + (p.stderr or p.stdout)[-400:]
        rec["outcome"], rec["outcomeText"] = "failed", "未能启动"
        rec["finishedEpoch"] = time.time()
        save(rec)
        print(rec["error"], file=sys.stderr)
        return 5
    print(json.dumps({"id": run_id, "unit": unit + ".service", "delaySeconds": args.delay,
                      "idleTimeoutSeconds": args.idle_timeout, "ifBusy": args.if_busy,
                      "configChanges": [s["path"] for s in sets], "whileStopped": args.while_stopped,
                      "next": "Finish your reply now. In %ds the tool starts waiting for V to be idle "
                              "(other turns, cron runs, new messages; up to %ds), then the Gateway stops "
                              "and this turn ends with it. The result goes to the chat and wakes this "
                              "session." % (args.delay, args.idle_timeout)},
                     ensure_ascii=False, indent=1))
    log("%s requested by %s: %s (sets: %s)" % (run_id, args.requested_by, args.reason,
                                               ", ".join(s["path"] for s in sets) or "none"))
    return 0


def status(run_id):
    recs = all_records()
    if run_id:
        recs = [r for r in recs if r["id"] == run_id]
    if not recs:
        print("no self-restart records")
        return 1
    print(json.dumps(recs[-1], ensure_ascii=False, indent=1))
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser(prog="v-self-restart", description=__doc__.split("\n\n")[0])
    ap.add_argument("--reason")
    ap.add_argument("--requested-by", help="who asked, e.g. 'Tianyi in V｜接管Mac办事 15:43'")
    ap.add_argument("--chat", help="Feishu chat id that gets the result")
    ap.add_argument("--session-key", help="session to wake with the result")
    ap.add_argument("--set", action="append", metavar="PATH=JSON|PATH=@FILE")
    ap.add_argument("--then", help="what you want to do after the restart; included in the wake message")
    ap.add_argument("--delay", type=int, default=DEFAULT_DELAY_S)
    ap.add_argument("--ready-timeout", type=int, default=DEFAULT_READY_TIMEOUT_S)
    ap.add_argument("--idle-timeout", type=int, default=DEFAULT_IDLE_TIMEOUT_S, metavar="S",
                    help="after --delay, wait up to S seconds for V to be idle; 0 skips the gate")
    ap.add_argument("--if-busy", choices=("wait-then-proceed", "abort"), default="wait-then-proceed",
                    help="still busy after --idle-timeout: restart anyway (default) or give up untouched")
    ap.add_argument("--sequence-worker-turn", action="store_true",
                    help="only with required/checkpoint and two ready background workers; give both "
                         "readers up to six seconds before an eligible first direct Worker turn")
    ap.add_argument("--prepare-reads", choices=("auto", "off", "required", "checkpoint", "scans", "shadow"), default="off",
                    help="auto prepares an idle, same-release --if-busy abort restart only with an empty WAL; "
                         "checkpoint explicitly permits a physical WAL checkpoint up to 64 MiB; "
                         "required/checkpoint/scans/shadow abort before stopping if unavailable; "
                         "off (default) runs the native path")
    ap.add_argument("--while-stopped", metavar="CMD",
                    help="shell command run as root while the Gateway is stopped; both configs are "
                         "backed up first and restored if it fails, a config stops validating, or "
                         "the Gateway does not come back")
    ap.add_argument("--while-stopped-timeout", type=int, default=DEFAULT_WHILE_STOPPED_TIMEOUT_S, metavar="S")
    ap.add_argument("--settle-timeout", type=int, default=DEFAULT_SETTLE_TIMEOUT_S, metavar="S",
                    help="after ready, wait up to S seconds for stream crons and the Worker pool")
    ap.add_argument("--force", action="store_true", help="allow a restart within 10 min of the last")
    ap.add_argument("--check", action="store_true", help="validate only")
    ap.add_argument("--status", nargs="?", const="", metavar="ID")
    ap.add_argument("--run", metavar="ID", help=argparse.SUPPRESS)
    ap.add_argument("--clear-codex-orphans", metavar="DB", help=argparse.SUPPRESS)
    args = ap.parse_args(argv)
    if args.clear_codex_orphans:
        print(json.dumps(clear_codex_orphans(args.clear_codex_orphans), ensure_ascii=False))
        return 0
    if args.status is not None:
        return status(args.status)
    if args.run:
        if not RUN_ID_RE.match(args.run):
            return 2
        return execute(args.run)
    if not (0 <= args.delay <= 600) or not (60 <= args.ready_timeout <= 3600):
        print("--delay must be 0..600 and --ready-timeout 60..3600", file=sys.stderr)
        return 2
    if not (0 <= args.idle_timeout <= 14400) or not (10 <= args.while_stopped_timeout <= 7200) \
            or not (0 <= args.settle_timeout <= 1800):
        print("--idle-timeout must be 0..14400, --while-stopped-timeout 10..7200 and "
              "--settle-timeout 0..1800", file=sys.stderr)
        return 2
    return request(args)


if __name__ == "__main__":
    sys.exit(main())

#!/usr/bin/env python3
"""V restarting itself must never leave production down: changes are validated
before the Gateway stops, a Gateway that does not come back gets its old config
and another start, and only stale Codex registrations are removed. It must not
cut off somebody else's turn either: it waits for V to be idle first, and after
the start it checks that stream crons and the Worker pool came back."""
import importlib.util
import json
import os
import pwd
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("v_self_restart", os.path.join(HERE, "..", "scripts", "v-self-restart.py"))
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
REAL_NOTIFY = mod.notify


class FeishuGapTests(unittest.TestCase):
    journal = ("2026-12-20T00:25:18.789+08:00 [feishu] feishu[default]: starting WebSocket connection...\n"
               "2026-12-20T00:25:46.006+08:00 [gateway] ready\n"
               "2026-12-20T00:26:02.111+08:00 [feishu] feishu[default]: starting WebSocket connection...")
    invocation = "a" * 32
    stopped = 1797697308000

    def test_publish_only_first_socket_after_confirmed_stop(self):
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(mod, "FEISHU_RECEIPT", os.path.join(tmp, "receipt")), \
                mock.patch.object(mod.time, "time", return_value=1797697550):
            for invocation, stopped, journal in [
                ("", self.stopped, self.journal), (self.invocation, None, self.journal),
                (self.invocation, self.stopped - 720000, self.journal),
                (self.invocation, self.stopped + 300000, self.journal),
                (self.invocation, self.stopped, self.journal.replace("default", "other"))]:
                mod.publish_feishu_gap(invocation, stopped, journal)
                self.assertFalse(os.path.exists(mod.FEISHU_RECEIPT))
            mod.publish_feishu_gap(self.invocation, self.stopped, self.journal)
            with open(mod.FEISHU_RECEIPT) as f:
                self.assertEqual(json.load(f), dict(invocation=self.invocation, stopped=self.stopped,
                                                   connecting=1797697518789))

    def test_ready_without_receipt_on_restart_or_write_failure(self):
        with mock.patch.object(mod, "unit_active", return_value="active"), \
                mock.patch.object(mod, "journal_since_invocation", return_value=self.journal), \
                mock.patch.object(mod, "log"), mock.patch.object(mod, "publish_feishu_gap", side_effect=OSError) as publish:
            for current, count, stopped in [("b" * 32, "0", self.stopped),
                                            (self.invocation, "1", self.stopped),
                                            (self.invocation, "0", None),
                                            (self.invocation, "0", self.stopped)]:
                with mock.patch.object(mod, "unit_prop", side_effect=[self.invocation, count, current]):
                    self.assertEqual(mod.wait_ready(120, count, stopped), (True, "ready"))
            publish.assert_called_once_with(self.invocation, self.stopped, self.journal)


class FakeClock:
    """time.sleep advances the clock, so waits with deadlines finish at once."""

    def __init__(self):
        self.now = 0.0
        self.epoch0 = 1792240000.0

    def sleep(self, s):
        self.now += max(0, s)

    def monotonic(self):
        return self.now

    def time(self):
        return self.epoch0 + self.now


STREAM = {"id": "42775b92", "name": "GrokBot bridge", "enabled": True, "kind": "stream",
          "runningAtMs": None, "streamStatus": "running"}


def idle_workers(*active, queued=0, pending=0, min_workers=1):
    return {"minWorkers": min_workers, "pending": pending, "workers": [
        {"slot": 0, "ready": True, "retiring": False, "activeCount": len(active), "queued": queued,
         "active": [{"sessionKey": k, "kind": "agent"} for k in active]}]}


class FakeHost:
    """systemctl, journalctl, `openclaw config set/validate` and the Gateway's
    read-only RPC against in-memory state."""

    def __init__(self, config_path, ready=True, crash=False, bad_paths=(), clock=None):
        self.config_path = config_path
        self.ready = ready
        self.crash = crash
        self.bad_paths = set(bad_paths)
        self.active = True
        self.pid = 100
        self.invocation = "inv0"
        self.restarts = 0
        self.journal = {}
        self.calls = []
        self.launched = []
        self.wakes = []
        self.no_channel = False
        self.clock = clock
        self.recent = []          # [(epoch, message)] for journalctl -u
        self.busy_until = None    # clock time until which `busy_query` is answered
        self.busy_query = None
        self.queries = 0
        self.streams_after_start = ["running"]  # streamStatus per poll after a start; last repeats
        self.stream_polls = 0
        self.last_env = {}

    def gateway_query(self, *, passive_ms=0):
        self.queries += 1
        if not self.active:
            return {"error": "Gateway endpoint unknown (unit inactive)"}
        if self.busy_query is not None and (self.busy_until is None or self.clock.now < self.busy_until):
            return self.busy_query
        status = STREAM["streamStatus"]
        if self.pid > 100:  # restarted at least once
            seq = self.streams_after_start
            status = seq[min(self.stream_polls, len(seq) - 1)]
            self.stream_polls += 1
        return {"workers": idle_workers(), "cron": {"jobs": [dict(STREAM, streamStatus=status)]}}

    def result(self, out="", rc=0, err=""):
        return subprocess.CompletedProcess([], rc, out, err)

    def sh(self, argv, timeout=60, input_text=None, check=False):
        if argv[:1] == ["runuser"]:
            argv = argv[argv.index("--") + 1:]
            if argv[:1] == ["env"]:
                argv = argv[1:]
            self.last_env = {}
            while argv and "=" in argv[0] and not argv[0].startswith("/"):
                k, v = argv[0].split("=", 1)
                self.last_env[k] = v
                argv = argv[1:]
        self.calls.append(argv)
        if argv[0] == "systemctl":
            return self.systemctl(argv[1:])
        if argv[0] == "journalctl":
            if argv[1] == "-u":
                assert "_SYSTEMD_INVOCATION_ID=" + self.invocation in argv
                since = float(argv[argv.index("--since") + 1][1:]) if "--since" in argv else 0
                return self.result("".join("%.6f host node[1]: %s\n" % (ts, m) for ts, m in self.recent if ts >= since))
            inv = argv[1].split("=", 1)[1]
            return self.result(self.journal.get(inv, ""))
        if argv[0] == "systemd-run":
            self.launched.append(argv)
            return self.result()
        if argv[0] == "timeout":  # wake
            self.wakes.append(argv)
            if "--deliver" in argv and self.no_channel:
                return self.result("", 1, "Reason: Channel is required (no configured channels detected).")
            return self.result('{"ok":true}')
        if argv[0] == "python3":  # orphan cleanup as the run-as user
            return self.result('{"deleted": [], "kept": []}')
        if argv[1:3] == ["config", "validate"]:
            with open(self.last_env["OPENCLAW_CONFIG_PATH"]) as f:
                bad = json.load(f).get("invalid")
            return self.result("", 1, "× invalid: unknown key") if bad else self.result("Config valid")
        if argv[1:3] == ["config", "set"]:
            path, value = argv[3], argv[4]
            if path in self.bad_paths:
                return self.result("", 1, "Error: unknown key %s" % path)
            if "--dry-run" in argv:
                return self.result("Dry run successful: 1 update(s) validated")
            with open(self.config_path) as f:
                cfg = json.load(f)
            cfg[path] = json.loads(value)
            with open(self.config_path, "w") as f:
                json.dump(cfg, f)
            return self.result("Updated %s. Restart the gateway to apply." % path)
        raise AssertionError("unexpected command %r" % argv)

    def systemctl(self, args):
        if args[0] == "show":
            prop = args[3]
            return self.result({"MainPID": str(self.pid if self.active else 0), "InvocationID": self.invocation,
                                "ControlGroup": "", "NRestarts": str(self.restarts)}[prop])
        if args[0] == "is-active":
            if args[1] != mod.UNIT:
                return self.result("inactive", 3)
            return self.result("active" if self.active else "inactive")
        if args[0] == "stop":
            self.active = False
            return self.result()
        if args[0] == "start":
            self.active = True
            self.pid += 1
            self.invocation = "inv%d" % self.pid
            if self.crash:
                self.restarts += 1
            elif self.ready:
                self.journal[self.invocation] = "... [gateway] starting...\n2026 [gateway] ready\n"
            return self.result()
        raise AssertionError("unexpected systemctl %r" % args)


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.config = os.path.join(self.tmp.name, "openclaw.json")
        with open(self.config, "w") as f:
            json.dump({"keep": 1}, f)
        self.worker_config = os.path.join(self.tmp.name, "worker-openclaw.json")
        with open(self.worker_config, "w") as f:
            json.dump({"worker": 1}, f)
        self.clock = FakeClock()
        self.notified = []
        self.patches = [
            mock.patch.object(mod, "CONFIG", self.config),
            mock.patch.object(mod, "WORKER_CONFIG", self.worker_config),
            mock.patch.object(mod, "time", self.clock),
            mock.patch.object(mod, "STATE_DIR", os.path.join(self.tmp.name, "state")),
            mock.patch.object(mod, "RUN_AS", pwd.getpwuid(os.getuid()).pw_name),
            mock.patch.object(mod, "log", lambda m: None),
            mock.patch.object(mod.os, "geteuid", lambda: 0),
            mock.patch.object(mod.os, "chown", lambda *a: None),
            mock.patch.object(mod, "notify", lambda rec, text: self.notified.append(text)),
        ]
        for p in self.patches:
            p.start()

    def tearDown(self):
        for p in self.patches:
            p.stop()
        self.tmp.cleanup()

    def host(self, **kw):
        h = FakeHost(self.config, clock=self.clock, **kw)
        for p in (mock.patch.object(mod, "sh", h.sh), mock.patch.object(mod, "gateway_query", h.gateway_query)):
            p.start()
            self.patches.append(p)
        return h

    def read_config(self, path=None):
        with open(path or self.config) as f:
            return json.load(f)

    def request(self, *extra):
        return mod.main(["--reason", "test", "--requested-by", "unit test", *extra])

    def run_last(self):
        rid = mod.all_records()[-1]["id"]
        mod.execute(rid)
        return mod.load(rid)


class Request(Base):
    def test_bad_change_is_refused_before_anything_stops(self):
        h = self.host(bad_paths={"plugins.x"})
        self.assertEqual(self.request("--set", 'plugins.x={"a":1}'), 3)
        self.assertEqual(h.launched, [])
        self.assertNotIn(["systemctl", "stop", "--no-block", mod.UNIT], h.calls)

    def test_launches_outside_the_gateway_and_returns(self):
        h = self.host()
        self.assertEqual(self.request("--set", 'a.b={"x":1}', "--delay", "5"), 0)
        self.assertEqual(len(h.launched), 1)
        argv = h.launched[0]
        self.assertIn("--collect", argv)
        self.assertEqual(argv[-2:], ["--run", mod.all_records()[-1]["id"]])
        self.assertNotIn(["systemctl", "stop", "--no-block", mod.UNIT], h.calls)  # the request itself never stops anything

    def test_check_changes_nothing(self):
        h = self.host()
        self.assertEqual(self.request("--set", 'a.b=1', "--check"), 0)
        self.assertEqual(h.launched, [])
        self.assertEqual(mod.all_records(), [])

    def test_unquoted_string_is_rejected(self):
        self.host()
        self.assertEqual(self.request("--set", "a.b=hello"), 2)

    def test_value_from_file(self):
        f = os.path.join(self.tmp.name, "v.json")
        with open(f, "w") as fh:
            json.dump({"tianyi-mac": {"adminUrl": "http://127.0.0.1:23953"}}, fh)
        self.assertEqual(mod.parse_set("p.targets=@" + f)[0], "p.targets")

    def test_second_restart_within_ten_minutes_needs_force(self):
        self.host()
        self.assertEqual(self.request(), 0)
        self.run_last()
        self.assertEqual(self.request(), 4)
        self.assertEqual(self.request("--force"), 0)

    def test_bad_chat_and_session_key(self):
        self.host()
        self.assertEqual(self.request("--chat", "group1"), 2)
        self.assertEqual(self.request("--session-key", "main"), 2)


class Execute(Base):
    def test_idle_gate_to_ready_uses_verified_stop_and_first_socket(self):
        h = self.host()
        self.clock.epoch0 = mod.datetime.datetime.fromisoformat("2026-12-24T22:23:57+08:00").timestamp()
        systemctl = h.systemctl
        receipt = os.path.join(self.tmp.name, "feishu.json")

        def simulate_start(args):
            result = systemctl(args)
            if args[0] == "start":
                h.invocation = "b" * 32
                h.journal[h.invocation] = (
                    "2026-12-24T22:28:14.047+08:00 [feishu] feishu[default]: starting WebSocket connection...\n"
                    "2026-12-24T22:28:52.000+08:00 [gateway] ready\n")
                self.clock.sleep(295)
            return result

        h.systemctl = simulate_start
        with mock.patch.object(mod, "FEISHU_RECEIPT", receipt):
            self.request("--delay", "0", "--if-busy", "abort", "--idle-timeout", "900")
            rec = self.run_last()
        self.assertEqual(rec["outcome"], "ok")
        with open(receipt) as f:
            gap = json.load(f)
        self.assertEqual(gap["invocation"], h.invocation)
        self.assertEqual(gap["stopped"], rec["stoppedAtMs"])
        self.assertEqual(gap["connecting"], int(self.clock.epoch0 * 1000) + 257047)

    def test_deactivating_process_never_gets_config_writes_or_a_parallel_start(self):
        h = self.host()
        original = h.systemctl
        def delayed_stop(args):
            if args[0] == "stop":
                return h.result("", 1, "stop job canceled; old process is still exiting")
            return original(args)
        h.systemctl = delayed_stop
        self.request("--set", 'plugins.t={"mac":1}')
        with mock.patch.object(mod, "unit_active", return_value="deactivating"), mock.patch.object(mod, "STOP_TIMEOUT_S", 0):
            rec = self.run_last()
        self.assertEqual(rec["outcome"], "stop-pending")
        self.assertEqual(self.read_config(), {"keep": 1})
        self.assertFalse(any(c[0] == "systemctl" and c[1] == "start" for c in h.calls))
        self.assertFalse(any(c[1:3] == ["config", "set"] and "--dry-run" not in c for c in h.calls))
        self.assertFalse(any(x["step"] == "stopped" for x in rec["steps"]))

    def test_stop_timeout_retains_existing_config_without_attempting_a_second_start(self):
        h = self.host()
        original = h.systemctl
        def timed_out_stop(args):
            if args[0] == "stop":
                raise subprocess.TimeoutExpired(["systemctl", "stop", "--no-block", mod.UNIT], mod.STOP_TIMEOUT_S)
            return original(args)
        h.systemctl = timed_out_stop
        self.request("--set", 'plugins.t={"mac":1}')
        with mock.patch.object(mod, "unit_active", return_value="deactivating"), mock.patch.object(mod, "STOP_TIMEOUT_S", 0):
            rec = self.run_last()
        self.assertEqual(rec["outcome"], "stop-pending")
        self.assertEqual(self.read_config(), {"keep": 1})
        self.assertFalse(any(c[0] == "systemctl" and c[1] == "start" for c in h.calls))

    def test_deactivating_stop_waits_for_pid_zero_before_config_write(self):
        h = self.host()
        self.request("--set", 'plugins.t={"mac":1}')
        with mock.patch.object(mod, "unit_active", side_effect=["active", "deactivating", "inactive", "active", "active"]):
            rec = self.run_last()
        self.assertEqual(rec["outcome"], "ok", rec)
        self.assertEqual(self.read_config()["plugins.t"], {"mac": 1})

    def test_start_dispatch_is_nonblocking_and_ready_budget_owns_wait(self):
        h = self.host()
        rec = {"id": "20261016-010101-aabb", "readyTimeoutS": 1200}
        with mock.patch.object(mod, "wait_ready", return_value=(True, "ready")) as wait:
            ok, _ = mod.start_unit(rec, "start")
        self.assertTrue(ok)
        self.assertIn(["systemctl", "start", "--no-block", mod.UNIT], h.calls)
        wait.assert_called_once_with(1200, "0", None)

    def test_ready_wait_allows_queued_start_then_activation(self):
        h = self.host()
        h.journal[h.invocation] = "[gateway] ready"
        with mock.patch.object(mod, "unit_active", side_effect=["inactive", "activating", "active"]):
            self.assertEqual(mod.wait_ready(1200, "0"), (True, "ready"))

    def test_remaining_cgroup_child_prevents_configuration_write(self):
        h = self.host()
        self.request("--set", 'plugins.t={"mac":1}')
        with mock.patch.object(mod, "remaining_unit_processes", return_value=[123]), mock.patch.object(mod, "STOP_TIMEOUT_S", 0):
            rec = self.run_last()
        self.assertEqual(rec["outcome"], "stop-pending", rec)
        self.assertEqual(self.read_config(), {"keep": 1})
        self.assertFalse(any(c[:2] == ["systemctl", "start"] for c in h.calls))

    def test_remaining_child_exit_is_waited_before_configuration_write(self):
        h = self.host()
        self.request("--set", 'plugins.t={"mac":1}')
        with mock.patch.object(mod, "remaining_unit_processes", side_effect=[[123], []]):
            rec = self.run_last()
        self.assertEqual(rec["outcome"], "ok", rec)

    def test_nested_worker_cgroup_is_not_mistaken_for_an_empty_unit(self):
        files = {"/sys/fs/cgroup/test/cgroup.events": "populated 1\nfrozen 0\n", "/sys/fs/cgroup/test/cgroup.procs": "", "/sys/fs/cgroup/test/worker/cgroup.procs": "4321\n"}
        import io
        def read(name, *args, **kwargs):
            return io.StringIO(files[name])
        with mock.patch("builtins.open", side_effect=read), mock.patch.object(mod.os, "walk", return_value=[("/sys/fs/cgroup/test", ["worker"], []), ("/sys/fs/cgroup/test/worker", [], [])]):
            self.assertEqual(mod.remaining_unit_processes("/test"), [4321])

    def test_happy_path_order(self):
        h = self.host()
        self.request("--set", 'plugins.t={"mac":1}', "--session-key", "agent:makaron:feishu:group:oc_" + "a" * 32)
        rec = self.run_last()
        self.assertEqual(rec["outcome"], "ok", rec)
        ops = [c[:2] for c in h.calls if c[0] == "systemctl" and c[1] in ("stop", "start")]
        self.assertEqual(ops, [["systemctl", "stop"], ["systemctl", "start"]])
        stop_i = h.calls.index(["systemctl", "stop", "--no-block", mod.UNIT])
        write_i = next(i for i, c in enumerate(h.calls) if c[1:3] == ["config", "set"] and "--dry-run" not in c)
        start_i = h.calls.index(["systemctl", "start", "--no-block", mod.UNIT])
        self.assertLess(stop_i, write_i)   # never written into a running Gateway (it would hot-reload)
        self.assertLess(write_i, start_i)
        self.assertEqual(self.read_config(), {"keep": 1, "plugins.t": {"mac": 1}})
        self.assertTrue(os.path.exists(rec["configBackup"]))
        self.assertTrue(any(c[0] == "timeout" and "agent" in c for c in h.calls))  # woke the session

    def test_not_ready_restores_config_and_starts_again(self):
        h = self.host(ready=False)
        self.request("--set", 'plugins.t={"mac":1}', "--ready-timeout", "60")
        with mock.patch.object(mod, "wait_ready", side_effect=[(False, "readiness budget expired"), (True, "ready")]):
            # first start never logs ready; let the rollback start succeed
            orig_start = h.systemctl

            def systemctl(args):
                r = orig_start(args)
                if args[0] == "start" and h.pid >= 102:
                    h.journal[h.invocation] = "[gateway] ready\n"
                return r
            h.systemctl = systemctl
            rec = self.run_last()
        self.assertEqual(rec["outcome"], "rolled-back", rec)
        self.assertEqual(self.read_config(), {"keep": 1})
        self.assertTrue(h.active)

    def test_wake_falls_back_when_delivery_cannot_be_routed(self):
        h = self.host()
        h.no_channel = True
        self.request("--session-key", "agent:makaron:drill")
        rec = self.run_last()
        self.assertEqual(rec["wake"]["rc"], 0)
        self.assertEqual(rec["wake"]["attempts"], 2)
        self.assertEqual(["--deliver" in w for w in h.wakes], [True, False])

    def test_coloured_journal_still_counts_as_ready(self):
        h = self.host()
        orig = h.systemctl

        def systemctl(args):
            r = orig(args)
            if args[0] == "start":
                h.journal[h.invocation] = "\x1b[36m[gateway]\x1b[39m \x1b[36mready\x1b[39m\n"
            return r
        h.systemctl = systemctl
        self.request()
        self.assertEqual(self.run_last()["outcome"], "ok")

    def test_crash_loop_is_detected_without_waiting_out_the_timeout(self):
        self.host(crash=True)
        self.request()
        rec = self.run_last()
        self.assertNotEqual(rec["outcome"], "ok")
        self.assertIn("NRestarts", json.dumps(rec["steps"]))

    def test_dry_run_failing_after_the_delay_keeps_the_gateway_up(self):
        h = self.host()
        self.request("--set", 'plugins.t=1')
        h.bad_paths.add("plugins.t")
        rec = self.run_last()
        self.assertEqual(rec["outcome"], "failed")
        self.assertNotIn(["systemctl", "stop", "--no-block", mod.UNIT], h.calls)
        self.assertTrue(h.active)


OWN = "agent:makaron:feishu:group:oc_" + "a" * 32
OTHER = "agent:makaron:feishu:group:oc_" + "b" * 32


def dispatch(key, start):
    return start, f"[feishu] feishu[default]: dispatching to agent (session={key})"


def finished(key, start, end):
    return [(end, "[feishu] feishu[default]: dispatch complete (queuedFinal=true, replies=1)"),
            (end, "[firsttext-e2e.1] " + json.dumps({
                "sessionKey": key, "dispatcherAtMs": round(start * 1000) - 2,
                "endAtMs": round(end * 1000)}))]


class BusyReasons(unittest.TestCase):
    """The idle definition, one condition at a time."""

    NOW = 1792240000.0

    def reasons(self, query=None, journal=(), session_key=OWN, requested=None):
        rec = {"sessionKey": session_key, "requestedEpoch": self.NOW - 60 if requested is None else requested}
        q = query if query is not None else {"workers": idle_workers(), "cron": {"jobs": [STREAM]}}
        return mod.busy_reasons(rec, q, list(journal), self.NOW)

    def test_idle(self):
        self.assertEqual(self.reasons(), ([], False))

    def test_other_worker_turn_is_busy_but_the_requesters_own_is_not(self):
        r, own = self.reasons({"workers": idle_workers(OWN), "cron": {"jobs": []}})
        self.assertEqual((r, own), ([], True))
        r, _ = self.reasons({"workers": idle_workers(OWN, OTHER), "cron": {"jobs": []}})
        self.assertEqual(r, ["worker 有 1 个回合在跑"])

    def test_without_a_requester_every_turn_counts(self):
        r, _ = self.reasons({"workers": idle_workers(OWN), "cron": {"jobs": []}}, session_key=None)
        self.assertEqual(r, ["worker 有 1 个回合在跑"])

    def test_queued_and_pending_turns_are_busy(self):
        r, _ = self.reasons({"workers": idle_workers(queued=1, pending=2), "cron": {"jobs": []}})
        self.assertEqual(r, ["worker 有 3 个回合在排队"])

    def test_running_cron_turn_is_busy_but_a_resident_stream_is_not(self):
        self.assertEqual(self.reasons({"workers": idle_workers(), "cron": {"jobs": [STREAM]}})[0], [])
        job = {"id": "x", "name": "daily report", "enabled": True, "kind": "cron", "runningAtMs": 1, "streamStatus": None}
        r, _ = self.reasons({"workers": idle_workers(), "cron": {"jobs": [STREAM, job]}})
        self.assertEqual(r, ["cron 回合在跑：daily report"])

    def test_query_failure_is_busy_but_a_gateway_without_workers_is_not(self):
        r, _ = self.reasons({"error": "connect timeout"})
        self.assertEqual(len(r), 2)
        r, _ = self.reasons({"workers": {"error": "unknown method: vlab.workers.status"}, "cron": {"jobs": []}})
        self.assertEqual(r, [])

    def test_dispatch_without_complete_is_busy(self):
        t = self.NOW - 120
        busy = [(t, "[feishu] feishu[default]: dispatching to agent (session=%s)" % OTHER)]
        self.assertEqual(self.reasons(journal=busy)[0], ["有 1 条消息分发后还没确认完成"])
        done = busy + [(t + 5, "[feishu] feishu[default]: dispatch complete (queuedFinal=true, replies=1)")]
        # A bare completion cannot identify the turn, even on an old build.
        self.assertTrue(self.reasons(journal=done)[0])
        self.assertEqual(self.reasons(journal=busy + finished(OTHER, t, t + 5))[0], [])
        # the [diagnostic] line is a different event and must not close a dispatch
        diag = busy + [(t + 5, "[diagnostic] message dispatch completed: channel=feishu outcome=error")]
        self.assertEqual(len(self.reasons(journal=diag)[0]), 1)

    def test_only_a_matching_session_and_dispatch_time_close_a_turn(self):
        start = self.NOW - 206
        busy = [dispatch(OTHER, start)]
        for key, at in [(OWN, start), (OTHER, start - 45), (OTHER, start + 30)]:
            with self.subTest(key=key, at=at):
                self.assertTrue(self.reasons(journal=busy + finished(key, at, self.NOW - 100))[0])
        for data in ["{", "null", "[]", '{"sessionKey":[],"dispatcherAtMs":1}', '{}']:
            self.assertTrue(self.reasons(journal=busy + [(start + 5, "[firsttext-e2e.1] " + data)])[0])

    def test_close_dispatches_need_two_independent_receipts_in_either_order(self):
        t = self.NOW - 200
        starts = [dispatch(OTHER, t), dispatch(OTHER, t + .586)]
        first = finished(OTHER, t, t + 7.99)
        second = finished(OTHER, t + .586, t + 8.17)
        for a, b in [(first, second), (second, first)]:
            tracker = mod.DispatchTracker()
            for _ in range(2):
                self.assertGreater(tracker.update(starts + a, t - 1, lambda *_: False), 0)
            for _ in range(2):
                self.assertEqual(tracker.update(starts + a + b, t - 1, lambda *_: False), 0)

    def test_duplicate_receipt_under_another_journal_time_cannot_close_another_turn(self):
        t = self.NOW - 200
        starts = [dispatch(OTHER, t), dispatch(OTHER, t + .5)]
        early = finished(OTHER, t, t + 5)
        tracker = mod.DispatchTracker()
        self.assertEqual(tracker.update(starts + early, 0, lambda *_: False), 2)
        replay = [(t + 600, early[-1][1])]
        self.assertEqual(tracker.update(replay, t + 300, lambda *_: False), 2)
        self.assertEqual(tracker.update(finished(OTHER, t + .5, t + 601),
                                        t + 300, lambda *_: False), 0)

    def test_unresolved_ties_and_cross_session_receipts_stay_busy(self):
        t = self.NOW - 200
        starts = [dispatch(OTHER, t), dispatch(OTHER, t + .5)]
        # Both dispatcher timestamps precede both starts. Neither is unique.
        tied = finished(OTHER, t - .1, t + 3) + finished(OTHER, t, t + 4)
        tracker = mod.DispatchTracker()
        self.assertEqual(tracker.update(starts + tied + finished(OWN, t + .5, t + 7),
                                        0, lambda *_: False), 2)

    def test_distinct_late_receipt_resolves_chain_without_releasing_next_turn(self):
        t = self.NOW - 200
        tracker = mod.DispatchTracker()
        starts = [dispatch(OTHER, t + i * .4) for i in range(3)]
        lines = starts + finished(OTHER, t, t + 2) + finished(OTHER, t + .4, t + 3)
        self.assertEqual(tracker.update(lines, 0, lambda *_: False), 3)
        later = [dispatch(OTHER, t + 500)] + finished(OTHER, t + .8, t + 501)
        self.assertEqual(tracker.update(later, t + 400, lambda *_: False), 1)
        self.assertIn((t + 500, OTHER), tracker.pending)

    def test_receipt_cannot_match_a_start_observed_after_it(self):
        t = self.NOW - 200
        early = finished(OTHER, t, t + .2)
        tracker = mod.DispatchTracker()
        self.assertEqual(tracker.update(early + [dispatch(OTHER, t + .3)], 0, lambda *_: False), 1)
        self.assertEqual(tracker.update([(t + .5, early[-1][1])], 0, lambda *_: False), 1)

    def test_out_of_order_same_session_completions(self):
        t = self.NOW - 200
        a = [dispatch(OTHER, t), dispatch(OTHER, t + 5)]
        b = finished(OTHER, t + 5, t + 10)
        self.assertTrue(self.reasons(journal=a + b + b)[0])
        self.assertEqual(self.reasons(journal=a + b + finished(OTHER, t, t + 12))[0], [])

    def test_requesters_own_dispatch_before_the_request_is_not_busy(self):
        own = [(self.NOW - 150, "dispatching to agent (session=%s)" % OWN)]
        self.assertEqual(self.reasons({"workers": idle_workers(OWN), "cron": {"jobs": []}}, journal=own)[0], [])
        # its completion must not hide somebody else's open dispatch
        mixed = own + [(self.NOW - 140, "dispatching to agent (session=%s)" % OTHER),
                       (self.NOW - 130, "dispatch complete (queuedFinal=true, replies=1)")]
        self.assertEqual(len(self.reasons(journal=mixed)[0]), 1)

    def test_new_message_in_the_requesters_chat_after_the_request_is_busy(self):
        later = [(self.NOW - 30, "received message from ou_x in oc_%s (group)" % ("a" * 32))]
        self.assertEqual(self.reasons(journal=later)[0], ["90 秒内有新消息进来"])
        earlier = [(self.NOW - 70, "received message from ou_x in oc_%s (group)" % ("a" * 32))]
        self.assertEqual(self.reasons(journal=earlier, requested=self.NOW - 60)[0], [])

    # Inter-session collaboration (docs/inter-session/design.md §6.6): a release
    # must not restart under a room turn the relay started.
    def relay(self, relay, **kw):
        return self.reasons({"workers": idle_workers(), "cron": {"jobs": [STREAM]}, "relay": relay}, **kw)[0]

    def test_running_collaboration_turn_is_busy(self):
        items = [{"phase": "running", "target": OTHER}, {"phase": "starting", "target": OTHER + "x"},
                 {"phase": "queued", "target": OTHER}]
        self.assertEqual(self.relay({"counts": {"running": 2, "queued": 1, "awaiting": 0}, "items": items}),
                         ["会话协作有 2 个回合在跑"])

    def test_queued_or_waiting_collaboration_is_not_busy(self):
        # the relay re-queues them after the restart; no turn is in flight
        items = [{"phase": p, "target": OTHER} for p in ("queued", "posted", "awaiting_children", "result_ready")]
        self.assertEqual(self.relay({"counts": {"running": 0, "queued": 2, "awaiting": 2}, "items": items}), [])
        self.assertEqual(self.relay({"counts": {}, "items": []}), [])

    def test_without_counts_the_items_are_counted(self):
        items = [{"phase": "running", "target": OTHER}, {"phase": "queued", "target": OTHER}, "junk"]
        self.assertEqual(self.relay({"items": items}), ["会话协作有 1 个回合在跑"])

    def test_requesters_own_room_turn_is_not_a_reason(self):
        items = [{"phase": "running", "target": OWN}]
        self.assertEqual(self.relay({"counts": {"running": 1}, "items": items}), [])
        self.assertEqual(self.relay({"counts": {"running": 1}, "items": items}, session_key=None),
                         ["会话协作有 1 个回合在跑"])
        items.append({"phase": "running", "target": OTHER})
        self.assertEqual(self.relay({"counts": {"running": 2}, "items": items}), ["会话协作有 1 个回合在跑"])
        # a relay whose counts.running leaves out "starting": subtracting the own
        # starting turn must not hide the other room's running one
        mixed = [{"phase": "starting", "target": OWN}, {"phase": "running", "target": OTHER}]
        self.assertEqual(self.relay({"counts": {"running": 1}, "items": mixed}), ["会话协作有 1 个回合在跑"])

    def test_gateway_without_the_relay_plugin_is_not_busy(self):
        # what a read-only client is told for an unregistered method, and the plain form
        for error in ("missing scope: operator.admin", "unknown method: vrelay.list"):
            self.assertEqual(self.relay({"error": error}), [], error)
        # a helper installed before the relay query
        self.assertEqual(self.reasons({"workers": idle_workers(), "cron": {"jobs": [STREAM]}})[0], [])

    def test_relay_query_failure_is_busy(self):
        self.assertEqual(self.relay({"error": "request timeout after 20000ms"}),
                         ["查询会话协作失败：request timeout after 20000ms"])
        # the Gateway not answering at all is reported once per query, not again for the relay
        self.assertEqual(len(self.reasons({"error": "connect timeout"})[0]), 2)

    def test_inbound_quiet_window(self):
        self.assertEqual(self.reasons(journal=[(self.NOW - 89, "received message from ou_y in oc_z (p2p)")])[0],
                         ["90 秒内有新消息进来"])
        self.assertEqual(self.reasons(journal=[(self.NOW - 91, "received message from ou_y in oc_z (p2p)")])[0], [])


class IdleGate(Base):
    def stop_index(self, h):
        return h.calls.index(["systemctl", "stop", "--no-block", mod.UNIT])

    def test_first_check_finds_a_six_minute_dispatch_even_after_another_chat_finished(self):
        h = self.host()
        t = self.clock.time()
        h.recent = [dispatch(OTHER, t - 362), dispatch(OWN, t - 271)]
        h.recent += finished(OWN, t - 271, t - 13)
        self.request("--delay", "0", "--if-busy", "abort", "--idle-timeout", "900")
        rec = self.run_last()
        self.assertEqual(rec["outcome"], "busy-aborted")
        self.assertNotIn(["systemctl", "stop", "--no-block", mod.UNIT], h.calls)
        reads = [a for a in h.calls if a[:2] == ["journalctl", "-u"]]
        self.assertGreater(len(reads), 1)
        self.assertNotIn("--since", reads[0])
        self.assertTrue(all("--since" in a for a in reads[1:]))
        self.assertTrue(all("--grep" in a for a in reads))

    def test_close_dispatches_wait_for_second_unique_receipt_before_stop(self):
        h = self.host()
        t = self.clock.time() - 600
        h.recent = [dispatch(OTHER, t), dispatch(OTHER, t + .586)]
        h.recent += finished(OTHER, t, t + 7.99)
        query = h.gateway_query

        def complete():
            if self.clock.now == 15:
                h.recent.extend(finished(OTHER, t + .586, t + 610))
            return query()

        with mock.patch.object(mod, "gateway_query", complete):
            self.request("--delay", "0", "--if-busy", "abort", "--idle-timeout", "45")
            rec = self.run_last()
        self.assertEqual(rec["outcome"], "ok")
        self.assertEqual(rec["idleGate"]["waitedS"], 15)

    def test_close_dispatches_missing_one_completion_abort_without_stop(self):
        h = self.host()
        t = self.clock.time() - 600
        h.recent = [dispatch(OTHER, t), dispatch(OTHER, t + .586)]
        h.recent += finished(OTHER, t, t + 7.99) + finished(OTHER, t, t + 8.17)
        self.request("--delay", "0", "--if-busy", "abort", "--idle-timeout", "45")
        self.assertEqual(self.run_last()["outcome"], "busy-aborted")
        self.assertNotIn(["systemctl", "stop", "--no-block", mod.UNIT], h.calls)

    def test_finished_old_dispatch_does_not_block_and_late_receipt_releases_the_other(self):
        h = self.host()
        t = self.clock.time()
        h.recent = [dispatch(OTHER, t - 900), dispatch(OTHER, t - 362)]
        h.recent += finished(OTHER, t - 900, t - 300)
        query = h.gateway_query

        def complete():
            if self.clock.now == 15:
                h.recent.extend(finished(OTHER, t - 362, t + 8))
            return query()

        with mock.patch.object(mod, "gateway_query", complete):
            self.request("--delay", "0", "--if-busy", "abort", "--idle-timeout", "45")
            rec = self.run_last()
        self.assertEqual(rec["outcome"], "ok")
        self.assertEqual(rec["idleGate"]["waitedS"], 15)

    def test_invocation_change_during_read_aborts_before_stop(self):
        h = self.host()
        read = mod.dispatch_journal

        def rotate(invocation, since):
            lines = read(invocation, since)
            h.invocation = "another"
            return lines

        with mock.patch.object(mod, "dispatch_journal", rotate):
            self.request("--delay", "0", "--if-busy", "abort")
            rec = self.run_last()
        self.assertEqual(rec["outcome"], "busy-aborted")
        self.assertTrue(h.active)
        self.assertEqual(h.pid, 100)

    def test_quiet_grep_is_empty_but_journal_failure_is_not_idle(self):
        h = self.host()
        with mock.patch.object(mod, "sh", return_value=h.result("", 1)):
            self.assertEqual(mod.dispatch_journal("inv0", 0), [])
        with mock.patch.object(mod, "sh", return_value=h.result("", 1, "read failed")):
            with self.assertRaises(mod.BusyAbort):
                mod.dispatch_journal("inv0", 0)

    def test_older_completion_cannot_hide_a_live_turn_even_when_it_ages_out(self):
        h = self.host()
        t = self.clock.time()
        # At the gate A is 251s old, B 206s. Only A has finished. During
        # this 45s wait B crosses the 240s journal boundary as well.
        h.recent = [dispatch(OWN, t - 251), dispatch(OTHER, t - 206)]
        h.recent += finished(OWN, t - 251, t - 196)
        self.request("--delay", "0", "--if-busy", "abort", "--idle-timeout", "45")
        rec = self.run_last()
        self.assertEqual(rec["outcome"], "busy-aborted")
        self.assertNotIn(["systemctl", "stop", "--no-block", mod.UNIT], h.calls)

    def test_late_receipt_releases_turn_after_it_ages_out(self):
        h = self.host()
        t = self.clock.time()
        h.recent = [dispatch(OTHER, t - 235)]
        query = h.gateway_query

        def complete():
            if self.clock.now >= 15:
                h.recent.extend(finished(OTHER, t - 235, t + 10))
            return query()

        with mock.patch.object(mod, "gateway_query", complete):
            self.request("--delay", "0", "--if-busy", "abort", "--idle-timeout", "45")
            rec = self.run_last()
        self.assertEqual(rec["outcome"], "ok")
        self.assertEqual(rec["idleGate"]["waitedS"], 15)

    def test_waits_for_another_turn_then_restarts(self):
        h = self.host()
        h.busy_query = {"workers": idle_workers(OTHER), "cron": {"jobs": [STREAM]}}
        h.busy_until = 100
        self.request("--delay", "5")
        rec = self.run_last()
        self.assertEqual(rec["outcome"], "ok", rec)
        self.assertEqual(rec["idleGate"]["result"], "idle")
        self.assertGreaterEqual(rec["idleGate"]["waitedS"], 95)
        self.assertGreater(rec["idleGate"]["checks"], 1)
        busy = next(x for x in rec["steps"] if x["step"] == "busy")
        self.assertEqual(busy["reasons"], ["worker 有 1 个回合在跑"])
        names = [x["step"] for x in rec["steps"]]
        self.assertLess(names.index("idle"), names.index("stopped"))
        self.assertEqual(rec["warnings"], [])

    def test_still_busy_wait_then_proceed_restarts_with_a_warning(self):
        h = self.host()
        h.busy_query = {"workers": idle_workers(OTHER), "cron": {"jobs": [STREAM]}}
        h.busy_until = 10 ** 6
        self.request("--idle-timeout", "120")
        rec = self.run_last()
        self.assertEqual(rec["outcome"], "ok")
        self.assertEqual(rec["idleGate"]["result"], "timeout")
        self.assertIn("照常重启", rec["warnings"][0])
        self.assertIn(["systemctl", "stop", "--no-block", mod.UNIT], h.calls)

    def test_still_busy_abort_leaves_everything_untouched(self):
        h = self.host()
        h.busy_query = {"workers": idle_workers(OTHER), "cron": {"jobs": [STREAM]}}
        h.busy_until = 10 ** 6
        self.request("--if-busy", "abort", "--idle-timeout", "3600", "--set", 'plugins.t=1',
                     "--while-stopped", "true")
        rec = self.run_last()
        self.assertEqual(rec["outcome"], "busy-aborted")
        self.assertEqual(rec["idleGate"]["waitedS"], 3600)
        self.assertNotIn(["systemctl", "stop", "--no-block", mod.UNIT], h.calls)
        self.assertEqual(self.read_config(), {"keep": 1})
        self.assertNotIn("whileStoppedResult", rec)
        self.assertTrue(self.notified and "放弃" in self.notified[0])
        # nothing was restarted, so the ten-minute spacing does not apply
        h.busy_query = None
        self.assertEqual(self.request(), 0)

    def test_release_waits_for_a_collaboration_turn_and_aborts_if_it_never_ends(self):
        relay = {"counts": {"running": 1, "queued": 0, "awaiting": 0}, "items": [{"phase": "running", "target": OTHER}]}
        h = self.host()
        h.busy_query = {"workers": idle_workers(), "cron": {"jobs": [STREAM]}, "relay": relay}
        h.busy_until = 10 ** 6
        self.request("--if-busy", "abort", "--idle-timeout", "3600", "--while-stopped", "true")
        rec = self.run_last()
        self.assertEqual(rec["outcome"], "busy-aborted")
        self.assertEqual(rec["idleGate"]["reasons"], ["会话协作有 1 个回合在跑"])
        self.assertNotIn(["systemctl", "stop", "--no-block", mod.UNIT], h.calls)
        # once the turn is over the same request goes through
        h.busy_until = self.clock.now + 60
        self.request("--if-busy", "abort", "--idle-timeout", "3600")
        rec = self.run_last()
        self.assertEqual(rec["outcome"], "ok", rec)
        self.assertEqual(next(x for x in rec["steps"] if x["step"] == "busy")["reasons"], ["会话协作有 1 个回合在跑"])
        self.assertIn(["systemctl", "stop", "--no-block", mod.UNIT], h.calls)

    def test_zero_timeout_skips_the_gate(self):
        h = self.host()
        h.busy_query = {"workers": idle_workers(OTHER), "cron": {"jobs": [STREAM]}}
        h.busy_until = 10 ** 6
        self.request("--idle-timeout", "0")
        rec = self.run_last()
        self.assertEqual(rec["idleGate"], {"result": "skipped"})
        self.assertIn(["systemctl", "stop", "--no-block", mod.UNIT], h.calls)

    def test_gate_runs_only_after_the_delay(self):
        h = self.host()
        seen = []
        orig = h.gateway_query
        h.gateway_query = None

        def query():
            seen.append(self.clock.now)
            return orig()
        with mock.patch.object(mod, "gateway_query", query):
            self.request("--delay", "30")
            self.run_last()
        self.assertGreaterEqual(min(seen), 30)

    def test_busy_again_after_the_dry_runs_waits_again(self):
        h = self.host()
        answers = iter([[], ["worker 有 1 个回合在跑"], [], []])
        with mock.patch.object(mod, "check_idle", lambda rec, pending: (next(answers), {})):
            self.request("--set", 'plugins.t=1')
            rec = self.run_last()
        self.assertEqual(rec["outcome"], "ok", rec)
        self.assertIn("busy-again", [x["step"] for x in rec["steps"]])


class WhileStopped(Base):
    def edit(self, path, data):
        return "python3 -c 'import json,sys; json.dump(%s, open(sys.argv[1], \"w\"))' %s" % (data, path)

    def test_command_runs_while_stopped_and_both_configs_are_backed_up(self):
        h = self.host()
        cmd = self.edit(self.config, '{"keep": 1, "web": "deepseek"}') + " && " + self.edit(self.worker_config, '{"worker": 2}')
        self.assertEqual(self.request("--while-stopped", cmd), 0)
        rec = self.run_last()
        self.assertEqual(rec["outcome"], "ok", rec)
        self.assertEqual(self.read_config()["web"], "deepseek")
        self.assertEqual(self.read_config(self.worker_config), {"worker": 2})
        backups = rec["configBackups"]
        self.assertEqual(set(backups), {self.config, self.worker_config})
        self.assertEqual(self.read_config(backups[self.worker_config]["backup"]), {"worker": 1})
        self.assertEqual(rec["whileStoppedResult"]["rc"], 0)
        self.assertEqual(rec["whileStoppedResult"]["command"], cmd)
        names = [x["step"] for x in rec["steps"]]
        self.assertLess(names.index("stopped"), names.index("while-stopped"))
        self.assertLess(names.index("while-stopped"), names.index("start"))
        self.assertTrue(all(v["ok"] for v in rec["configValidation"]))
        self.assertTrue(any("停服期间命令" in t and "退出码 0" in t for t in self.notified))

    def assert_rolled_back(self, rec, h):
        self.assertEqual(rec["outcome"], "rolled-back", rec)
        self.assertEqual(self.read_config(), {"keep": 1})
        self.assertEqual(self.read_config(self.worker_config), {"worker": 1})
        self.assertTrue(h.active)
        self.assertIn("config-restored", [x["step"] for x in rec["steps"]])

    def test_failing_command_restores_both_configs_and_starts_on_them(self):
        h = self.host()
        cmd = self.edit(self.config, '{"half": 1}') + " && " + self.edit(self.worker_config, '{"half": 1}') + " && exit 3"
        self.request("--while-stopped", cmd)
        rec = self.run_last()
        self.assert_rolled_back(rec, h)
        self.assertEqual(rec["whileStoppedResult"]["rc"], 3)
        self.assertIn("exited 3", rec["error"])
        starts = [c for c in h.calls if c[:2] == ["systemctl", "start"]]
        self.assertEqual(len(starts), 1)   # only the rollback start; never started on the half-written config

    def test_invalid_config_after_the_command_rolls_back(self):
        h = self.host()
        self.request("--while-stopped", self.edit(self.worker_config, '{"invalid": True}'))
        rec = self.run_last()
        self.assert_rolled_back(rec, h)
        self.assertEqual(rec["whileStoppedResult"]["rc"], 0)
        self.assertIn("config invalid", rec["error"])
        self.assertIn(self.worker_config, rec["error"])

    def test_gateway_not_ready_after_the_command_rolls_back(self):
        h = self.host()
        self.request("--while-stopped", self.edit(self.config, '{"web": "broken"}'))
        with mock.patch.object(mod, "wait_ready", side_effect=[(False, "unit failed"), (True, "ready")]):
            rec = self.run_last()
        self.assert_rolled_back(rec, h)

    def test_command_that_hangs_is_killed_and_rolled_back(self):
        h = self.host()
        self.request("--while-stopped", "sleep 30", "--while-stopped-timeout", "10")
        with mock.patch.object(mod.subprocess.Popen, "communicate",
                               side_effect=[subprocess.TimeoutExpired("sh", 10), ("", "")]), \
                mock.patch.object(mod.os, "killpg") as killpg:
            rec = self.run_last()
        killpg.assert_called_once()
        self.assertTrue(rec["whileStoppedResult"]["timedOut"])
        self.assert_rolled_back(rec, h)

    def test_unknown_command_is_refused_at_request(self):
        h = self.host()
        self.assertEqual(self.request("--while-stopped", "/nonexistent/activate.mjs"), 2)
        self.assertEqual(self.request("--while-stopped", "no-such-tool-xyz --x"), 2)
        self.assertEqual(h.launched, [])

    def test_restores_ownership_a_root_command_changed(self):
        rec = {"configBackups": {self.config: {"backup": "x", "uid": 4242, "gid": 4242, "mode": 0o600}}}
        with mock.patch.object(mod.os, "chown") as chown, mock.patch.object(mod.os, "chmod"):
            self.assertEqual(mod.keep_config_owners(rec), [self.config])
        chown.assert_called_once_with(self.config, 4242, 4242)


class AfterStart(Base):
    def test_waits_for_streams_to_come_back(self):
        h = self.host()
        h.streams_after_start = ["stopped", "starting", "running"]
        self.request()
        rec = self.run_last()
        self.assertEqual(rec["outcome"], "ok")
        self.assertEqual(rec["streams"]["running"], 1)
        self.assertEqual(rec["warnings"], [])
        self.assertTrue(any("stream cron：1/1 已恢复 running" in t for t in self.notified))

    def test_stream_that_never_comes_back_is_a_warning(self):
        h = self.host()
        h.streams_after_start = ["stopped"]
        self.request("--settle-timeout", "60")
        rec = self.run_last()
        self.assertEqual(rec["outcome"], "ok")
        self.assertFalse(rec["streams"]["ok"])
        self.assertIn("stream cron 没有恢复：GrokBot bridge（stopped）", rec["warnings"])
        self.assertIn("有 1 项告警", rec["outcomeText"])
        self.assertTrue(any("⚠️ stream cron 没有恢复" in t for t in self.notified))

    def test_stream_that_disappeared_is_a_warning(self):
        state = mod.stream_state({"cron": {"jobs": []}}, ["42775b92"])
        self.assertFalse(state["ok"])
        self.assertEqual(state["missing"], ["42775b92"])

    def test_post_check_errors_are_warnings(self):
        h = self.host()
        orig = h.systemctl

        def systemctl(args):
            r = orig(args)
            if args[0] == "start":
                h.journal[h.invocation] = ("[gateway] ready\nError: Cannot inspect Codex processes. Process inspection exceeded\n"
                                           "Worker stream acknowledgement timed out\nInvalidConfigError: x\n")
            return r
        h.systemctl = systemctl
        self.request()
        rec = self.run_last()
        pc = rec["postChecks"]
        self.assertEqual((pc["codexInspectFailed"], pc["streamAckTimeout"], pc["invalidConfig"]), (1, 1, 1))
        self.assertIn("启动后日志：InvalidConfig 1 次、stream-ack 超时 1 次、Cannot inspect Codex 1 次", rec["warnings"])

    def test_background_worker_is_observed_without_delaying_streams(self):
        h = self.host()
        h.streams_after_start = ["starting", "running"]
        def query():
            q = h.gateway_query()
            if h.pid > 100:
                q["workers"] = dict(idle_workers(min_workers=2), startupMode="background-vds",
                                    startupPhase="warming", workers=[])
            return q
        with mock.patch.object(mod, "gateway_query", query):
            self.request()
            rec = self.run_last()
        self.assertEqual(h.stream_polls, 2)
        self.assertTrue(rec["streams"]["ok"])
        self.assertFalse(rec["workerPool"]["ok"])
        self.assertEqual(rec["workerPool"]["ready"], 0)
        self.assertEqual(rec["warnings"], [])
        self.assertTrue(any("后台启动中" in t and "0/2" in t for t in self.notified))

    def test_background_failure_reports_immediately_and_never_masks_stream_failure(self):
        for phase in ("retrying", "degraded", "closed"):
            with self.subTest(phase=phase):
                q = {"workers": dict(idle_workers(min_workers=2), startupMode="background-vds",
                                     startupPhase=phase), "cron": {"jobs": []}}
                rec = {"settleTimeoutS": 60, "streamsBefore": []}
                with mock.patch.object(mod, "gateway_query", return_value=q) as query, mock.patch.object(mod, "step"):
                    mod.settle(rec)
                self.assertEqual(query.call_count, 1)
                self.assertFalse(rec["workerPool"]["ok"])
                self.assertIn("备用 Worker 降级", mod.warnings(rec)[0])
                rec["streamsBefore"] = ["missing"]
                with mock.patch.object(mod, "gateway_query", return_value=q) as query, mock.patch.object(mod, "step"):
                    mod.settle(rec)
                self.assertGreater(query.call_count, 1)
                self.assertFalse(rec["streams"]["ok"])

    def test_foreground_and_unknown_worker_policy_keep_the_existing_wait(self):
        for fields in ({}, {"startupMode": "background-vds", "startupPhase": "unknown"}):
            q = {"workers": dict(idle_workers(min_workers=2), **fields), "cron": {"jobs": []}}
            rec = {"settleTimeoutS": 15}
            with mock.patch.object(mod, "gateway_query", return_value=q) as query, mock.patch.object(mod, "step"):
                mod.settle(rec)
            self.assertGreater(query.call_count, 1)
            self.assertFalse(rec["workerPool"]["ok"])
            self.assertIn("worker 池未就绪", mod.warnings(rec)[0])

    def test_worker_pool_short_is_a_warning(self):
        state = mod.worker_state({"workers": idle_workers(min_workers=5)})
        self.assertEqual(state, {"ok": False, "ready": 1, "minWorkers": 5})
        self.assertEqual(mod.worker_state({"workers": {"error": "unknown method: vlab.workers.status"}})["ok"], True)


class Notify(Base):
    def test_quiet_without_chat_unless_something_is_wrong(self):
        sent = []
        fake = mock.MagicMock(feishu=lambda text: sent.append(text) or True, ALERT_CHAT="default")
        with mock.patch.dict(sys.modules, {"sentinel": fake}):
            notify = REAL_NOTIFY
            self.assertIsNone(notify({"outcome": "ok", "warnings": []}, "x"))
            self.assertTrue(notify({"outcome": "ok", "warnings": ["stream"]}, "y"))
            self.assertEqual(fake.ALERT_CHAT, "default")
            self.assertTrue(notify({"outcome": "ok", "chat": "oc_c", "warnings": []}, "z"))
            self.assertEqual(fake.ALERT_CHAT, "oc_c")
        self.assertEqual(sent, ["y", "z"])


class CodexOrphans(unittest.TestCase):
    def test_only_rows_with_both_pids_dead_are_deleted(self):
        with tempfile.TemporaryDirectory() as d:
            db = os.path.join(d, "s.sqlite")
            con = sqlite3.connect(db)
            con.execute("CREATE TABLE plugin_state_entries (plugin_id TEXT, namespace TEXT, value_json TEXT)")
            dead = 2 ** 22 + 12345
            rows = [("codex", "app-server-processes", json.dumps({"parent": {"pid": dead}, "child": {"pid": dead + 1}})),
                    ("codex", "app-server-processes", json.dumps({"parent": {"pid": dead}, "child": {"pid": os.getpid()}})),
                    ("other", "app-server-processes", json.dumps({"parent": {"pid": dead}, "child": {"pid": dead}}))]
            con.executemany("INSERT INTO plugin_state_entries VALUES (?,?,?)", rows)
            con.commit()
            con.close()
            with mock.patch.object(mod, "pid_alive", lambda p: p == os.getpid()):
                out = mod.clear_codex_orphans(db)
            self.assertEqual(len(out["deleted"]), 1)
            con = sqlite3.connect(db)
            left = con.execute("SELECT plugin_id, value_json FROM plugin_state_entries").fetchall()
            con.close()
            self.assertEqual(len(left), 2)
            self.assertTrue(any(str(os.getpid()) in v for _, v in left))


class ObservedPrewarm(Base):
    def pool(self):
        return {"workers": {"minWorkers": 2, "workers": [
            {"slot": 0, "pid": 1001, "ready": True}, {"slot": 1, "pid": 1002, "ready": True},
            {"slot": 2, "pid": 1003, "ready": True, "retiring": True},
            {"slot": 3, "pid": 1004, "ready": False}]}}

    def log(self, slot, pid, **fields):
        msg = {"pid": pid, "status": "ready", "sessionStorePrepared": True, "sessionKeysPrepared": True,
               "skillSnapshotPrepared": True, "error": "sensitive", **fields}
        return "stamp [vlab-worker:%s] [worker-runtime-prewarm.3] %s\n" % (slot, json.dumps(msg))

    def test_two_ready_slots_do_not_imply_two_prewarms(self):
        query = self.pool()
        self.assertTrue(mod.worker_state(query)["ok"])
        text = self.log(0, 1001) + self.log(1, 1002, status="deferred-to-normal-turn")
        counts = mod.prewarm_counts(query, text)
        self.assertEqual(counts, dict(active=2, verified=1, deferred=1, unknown=0))
        self.assertNotIn("sensitive", json.dumps(counts))

    def test_missing_conflicting_wrong_slot_or_wrong_pid_cannot_count(self):
        for wrong in ("", "junk", self.log(0, 1001), self.log(0, 1002), self.log(1, 9009),
                      self.log(1, 1002, sessionKeysPrepared=False), self.log(1, 1002, sessionStorePrepared=1),
                      self.log(1, 1002, skillSnapshotPrepared=None), self.log(1, 1002, status="disabled"),
                      "[vlab-worker:1] [worker-runtime-prewarm.3] {invalid}\n"):
            text = self.log(0, 1001)
            counts = mod.prewarm_counts(self.pool(), text + wrong)
            self.assertGreaterEqual(counts["unknown"], 1)
            self.assertLess(counts["verified"], 2)
        self.assertEqual(mod.prewarm_counts(self.pool(), self.log(0, 1001) + self.log(1, 1002)),
                         dict(active=2, verified=2, deferred=0, unknown=0))

    def observe_later(self, phase, live=1, status="ready", invocation="after"):
        query = self.pool()
        query["workers"].update(startupMode="background-vds", startupPhase=phase)
        query["workers"]["workers"] = query["workers"]["workers"][:live]
        text = self.log(0, 1001) + self.log(1, 1002, status=status)
        reader = mock.Mock(armed_at=self.clock.monotonic())
        reader.proc.poll.return_value = None
        rec = dict(id="test", reason="test", requestedBy="test", outcome="ok",
                   outcomeText="initial", readyInvocation="after", warnings=[],
                   workerPool=dict(phase="warming", background=True, ok=False, minWorkers=2, ready=0),
                   workerPrewarm=dict(verified=1, active=1, deferred=0, unknown=0))
        with mock.patch.object(mod, "gateway_query", return_value=query), \
                mock.patch.object(mod, "unit_prop", side_effect=["after", "after", invocation]), \
                mock.patch.object(mod, "journal_since_invocation", return_value=text), \
                mock.patch.object(mod, "notify") as notify, mock.patch.object(mod, "save") as save:
            mod.finish_reader(rec, reader, self.clock.monotonic())
        reader.close.assert_called_once()
        notify.assert_not_called()
        self.assertNotIn("sensitive", json.dumps(rec))
        self.assertEqual(rec["workerPool"]["phase"], "warming")
        save.assert_called_once()
        self.assertEqual(rec["workerPrewarmAtReady"]["active"], 1)
        return rec

    def test_late_degradation_cannot_look_like_capacity_or_keep_stale_prewarm(self):
        for phase in ("retrying", "degraded", "closed", "ready"):
            with self.subTest(phase=phase):
                rec = self.observe_later(phase, live=0)
                self.assertFalse(rec["workerObserved"]["ok"])
                self.assertEqual(rec["workerObserved"]["phase"], phase)
                self.assertEqual(rec["workerCheckedAfterStopMs"], 2000)
                self.assertNotIn("workerObservedAfterStopMs", rec)
                self.assertNotIn("workerPrewarm", rec)
                self.assertIn("备用 Worker 降级", rec["warnings"][0])
                self.assertNotIn("后台启动中", mod.summary(rec))

    def test_late_capacity_with_deferred_prewarm_warns_separately(self):
        rec = self.observe_later("ready", live=2, status="deferred-to-normal-turn")
        self.assertTrue(rec["workerObserved"]["ok"])
        self.assertEqual(rec["workerObservedAfterStopMs"], 2000)
        self.assertEqual(rec["workerPrewarm"]["verified"], 1)
        self.assertIn("预热未全部核实", rec["warnings"][0])
        self.assertIn("推迟 1", mod.summary(rec))
        self.assertNotIn("后台启动中", mod.summary(rec))

    def test_prewarm_warning_also_applies_at_initial_capacity(self):
        pool = self.pool()
        pool["workers"].update(startupMode="background-vds", startupPhase="ready")
        for status in ("disabled", "deferred-to-normal-turn"):
            text = self.log(0, 1001) + self.log(1, 1002, status=status)
            rec = dict(workerPool=mod.worker_state(pool), workerPrewarm=mod.prewarm_counts(pool, text))
            self.assertIn("预热未全部核实", mod.warnings(rec)[0])

    def test_late_degradation_cannot_cross_invocations(self):
        rec = self.observe_later("degraded", invocation="changed")
        self.assertNotIn("workerObserved", rec)
        self.assertNotIn("workerCheckedAfterStopMs", rec)
        self.assertNotIn("workerPrewarm", rec)
        self.assertEqual(rec["workerObservationEnd"], "invocation-changed")
        self.assertIn("后续状态未核实", rec["warnings"][0])

    def test_unverified_followup_records_why_it_ended_without_leaking_errors(self):
        steady = {"workers": dict(idle_workers(min_workers=2), startupMode="background-vds",
                                   startupPhase="warming", workers=[])}
        for reason in ("timeout", "reader-exited", "query-unavailable", "observation-error"):
            with self.subTest(reason=reason):
                start = self.clock.monotonic()
                reader = mock.Mock(armed_at=start)
                reader.proc.poll.return_value = 1 if reason == "reader-exited" else None
                rec = dict(outcome="ok", readyInvocation="same", workerPool=dict(phase="warming", ok=False))
                response = {"error": "sensitive"} if reason == "query-unavailable" else steady
                with mock.patch.object(mod, "unit_prop", return_value="same"), \
                        mock.patch.object(mod, "gateway_query", return_value=response) as rpc, \
                        mock.patch.object(mod, "save") as save:
                    if reason == "observation-error":
                        rpc.side_effect = OSError("sensitive")
                    mod.finish_reader(rec, reader, start)
                self.assertEqual(rec["workerObservationEnd"], reason)
                self.assertLessEqual(rec["workerObservationEndedAfterStopMs"], 30000)
                if reason == "timeout":
                    self.assertEqual(rec["workerObservationEndedAfterStopMs"], 30000)
                self.assertNotIn("workerObserved", rec)
                self.assertNotIn("workerObservedAfterStopMs", rec)
                self.assertNotIn("sensitive", json.dumps(rec))
                self.assertTrue(rec["warnings"])
                save.assert_called_once()
                reader.close.assert_called_once()

    def test_late_complete_prewarm_is_not_a_warning(self):
        rec = self.observe_later("ready", live=2)
        self.assertEqual(rec["workerPrewarm"]["verified"], 2)
        self.assertEqual(rec["warnings"], [])

    def test_wrong_invocation_drops_prewarm_observation(self):
        rec = {"workerPrewarm": {"verified": 2}}
        with mock.patch.object(mod, "settle", return_value=self.pool()), \
                mock.patch.object(mod, "journal_since_invocation", return_value=self.log(0, 1001)), \
                mock.patch.object(mod, "unit_prop", side_effect=["old", "new"]):
            mod.after_start(rec)
        self.assertNotIn("workerPrewarm", rec)

    def test_background_completion_rechecks_invocation_after_reading_logs(self):
        for after in ("after", "changed"):
            reader = mock.Mock(armed_at=self.clock.monotonic())
            reader.proc.poll.return_value = None
            rec = {"id": "test", "outcome": "ok", "readyInvocation": "after",
                   "workerPool": {"phase": "warming", "ok": False}}
            with mock.patch.object(mod, "gateway_query", return_value=self.pool()), \
                    mock.patch.object(mod, "unit_prop", side_effect=["after", "after", after]), \
                    mock.patch.object(mod, "journal_since_invocation", return_value=self.log(0, 1001)+self.log(1, 1002)), \
                    mock.patch.object(mod, "save") as save:
                mod.finish_reader(rec, reader, 0)
            self.assertEqual("workerPrewarm" in rec, after == "after")
            save.assert_called_once()
            self.assertEqual(rec["workerObservationEnd"], "capacity-observed" if after == "after" else "invocation-changed")
            if after == "after":
                self.assertEqual(rec["workerPrewarm"]["verified"], 2)


class PreparedReads(Base):
    def start(self, *args):
        self.assertEqual(self.request("--delay", "0", "--if-busy", "abort", "--idle-timeout", "18", *args), 0)

    def reader(self):
        reader = mock.Mock()
        reader.prepare.return_value = {"sessions": 32500, "ftsRows": 390000}
        reader.armed_at = self.clock.monotonic()
        return reader

    def test_preparation_is_online_not_counted_as_idle_or_downtime(self):
        h = self.host()
        self.start("--prepare-reads", "auto")
        reader = self.reader()
        def prepare():
            self.assertTrue(h.active)
            self.assertEqual(h.pid, 100)
            self.clock.sleep(95)
            return {"sessions": 32500, "ftsRows": 390000}
        reader.prepare.side_effect = prepare
        with mock.patch.object(mod, "plan_reader", return_value=reader):
            rec = self.run_last()
        self.assertEqual(rec["outcome"], "ok")
        self.assertTrue(rec["readPreparation"]["armed"])
        self.assertEqual(rec["readPreparation"]["ms"], 95000)
        self.assertLess(rec["idleGate"]["waitedS"], 18)
        self.assertGreaterEqual(rec["idleGate"]["checks"], 2)
        self.assertLess(rec["gatewayAfterStopMs"], 95000)
        self.assertIn("workerObservedAfterStopMs", rec)
        reader.arm.assert_called_once()
        reader.close.assert_called_once()

    def test_failed_stop_revokes_the_read_handoff_before_recovery(self):
        host = self.host()
        self.start("--prepare-reads", "checkpoint")
        reader = self.reader()
        original, start = mod.unit_active, mod.start_unit

        def state():
            return original() if host.active else "failed"

        def recover(rec, label):
            reader.close.assert_called_once()
            self.assertEqual(rec["readPreparation"]["discarded"], "unit-failed")
            return start(rec, label)

        with mock.patch.object(mod, "plan_reader", return_value=reader), \
                mock.patch.object(mod, "unit_active", state), \
                mock.patch.object(mod, "start_unit", recover), \
                mock.patch.object(mod, "maybe_warm_after_stop") as warm:
            rec = self.run_last()
        self.assertTrue(host.active)
        self.assertEqual(host.pid, 101)
        self.assertEqual(rec["outcome"], "ok")
        self.assertTrue(rec["failedStopObserved"])
        self.assertIn("旧服务处于 failed", mod.summary(rec))
        self.assertIn("预读结果已撤销", mod.summary(rec))
        reader.close.assert_called_once()
        warm.assert_not_called()

    def test_signal_failure_is_visible_even_without_a_reader(self):
        host = self.host()
        self.start("--prepare-reads", "off")
        original = mod.unit_active
        with mock.patch.object(mod, "unit_active", lambda: original() if host.active else "failed"):
            rec = self.run_last()
        self.assertTrue(host.active)
        self.assertEqual(rec["outcome"], "ok")
        self.assertNotIn("readPreparation", rec)
        self.assertTrue(any("旧服务处于 failed" in w for w in rec["warnings"]))
        self.assertNotIn("预读结果已撤销", mod.summary(rec))

    def test_recheck_busy_does_not_stop_and_never_arms(self):
        h = self.host()
        self.start("--prepare-reads", "auto")
        reader = self.reader()
        with mock.patch.object(mod, "plan_reader", return_value=reader), \
                mock.patch.object(mod, "check_idle", side_effect=[([], {}), (["new turn"], {})]):
            rec = self.run_last()
        self.assertEqual(rec["outcome"], "busy-aborted")
        self.assertEqual(h.pid, 100)
        self.assertTrue(h.active)
        self.assertFalse(any(c[:2] == ["systemctl", "stop"] for c in h.calls))
        reader.arm.assert_not_called()
        reader.close.assert_called_once()

    def test_rejected_preparation_keeps_old_service_and_does_not_start_cooldown(self):
        h = self.host()
        self.start("--prepare-reads", "auto")
        reader = self.reader()
        reader.arm.side_effect = BrokenPipeError("sensitive-helper-output")
        with mock.patch.object(mod, "plan_reader", return_value=reader):
            rec = self.run_last()
        self.assertEqual(rec["outcome"], "preparation-aborted")
        self.assertTrue(h.active)
        self.assertIsNone(mod.last_finished_ago())
        self.assertNotIn("sensitive-helper-output", json.dumps(rec))
        self.assertFalse(any(c[:2] == ["systemctl", "stop"] for c in h.calls))
        reader.close.assert_called_once()

    def test_fallback_can_never_use_a_reader_from_the_failed_generation(self):
        h = self.host()
        reader = self.reader()
        self.start("--prepare-reads", "auto")
        def start_unit(rec, label):
            if label == "start":
                h.active = False
                return False, "failed"
            reader.close.assert_called_once()
            h.active = True
            h.pid += 1
            return True, "ready"
        with mock.patch.object(mod, "plan_reader", return_value=reader), \
                mock.patch.object(mod, "start_unit", side_effect=start_unit):
            rec = self.run_last()
        self.assertEqual(rec["outcome"], "rolled-back")
        reader.close.assert_called_once()

    def test_no_preparation_on_check_config_command_force_or_busy(self):
        self.host()
        with mock.patch.object(mod, "plan_reader") as plan:
            self.assertEqual(self.request("--check", "--if-busy", "abort", "--prepare-reads", "required"), 0)
            plan.assert_not_called()
        rec = {"idleGate": {"result": "idle"}, "ifBusy": "abort", "prepareReads": "auto"}
        with mock.patch.object(mod, "gateway_endpoint") as endpoint:
            for extra in [{"sets": [1]}, {"whileStopped": "true"}, {"prepareReads": "off"},
                          {"idleGate": {"result": "timeout"}}, {"ifBusy": "wait-then-proceed"}]:
                self.assertIsNone(mod.plan_reader({**rec, **extra}))
            endpoint.assert_not_called()
        self.assertEqual(self.request("--prepare-reads", "required", "--if-busy", "abort", "--set", "plugins.x=1"), 2)
        self.assertEqual(self.request("--prepare-reads", "scans", "--if-busy", "abort", "--idle-timeout", "0"), 2)
        with mock.patch.object(mod, "UNIT", "openclaw-gateway.service"):
            self.assertEqual(self.request("--prepare-reads", "shadow", "--if-busy", "abort"), 2)

    def test_disabled_or_uninstalled_keeps_native_but_required_aborts(self):
        h = self.host()
        self.start("--prepare-reads", "required")
        with mock.patch.object(mod, "gateway_endpoint", return_value=None):
            rec = self.run_last()
        self.assertEqual(rec["outcome"], "preparation-aborted")
        self.assertEqual(h.pid, 100)
        self.start("--prepare-reads", "off")
        # IDs have a random suffix, so two requests in one second need not sort in submission order.
        rid, = [r["id"] for r in mod.all_records() if r["id"] != rec["id"]]
        self.assertEqual(mod.execute(rid), 0)
        self.assertEqual(mod.load(rid)["outcome"], "ok")
        self.assertGreater(h.pid, 100)

    def test_passive_hint_is_limited_to_checkpoint_and_remaining_idle_budget(self):
        self.host()
        now = self.clock.monotonic()
        rec = {"prepareReads": "checkpoint", "ifBusy": "abort"}
        with mock.patch.object(mod, "read_file_generation", return_value=(7, 3, 1024)):
            self.assertEqual(mod.passive_health_budget(rec, now + 20), 6000)
            self.assertEqual(mod.passive_health_budget(rec, now + 1.5), 1500)
            self.assertEqual(mod.passive_health_budget(rec, now - 1), 0)
            for delta in ({"ifBusy": "wait-then-proceed"}, {"sets": [1]}, {"whileStopped": "cmd"},
                          {"prepareReads": "auto"}, {"prepareReads": "required"}, {"prepareReads": "off"},
                          {"readPreparation": {"ms": 50}}):
                self.assertEqual(mod.passive_health_budget({**rec, **delta}, now + 20), 0)
        for wal in (None, (7, 3, 0), (7, 3, 67108865)):
            with mock.patch.object(mod, "read_file_generation", return_value=wal):
                self.assertEqual(mod.passive_health_budget(rec, now + 20), 0)
        with mock.patch.object(mod, "read_file_generation", side_effect=OSError()):
            self.assertEqual(mod.passive_health_budget(rec, now + 20), 0)

    def test_passive_hint_never_replaces_live_revalidation_or_stores_the_event(self):
        host = self.host()
        self.start("--prepare-reads", "checkpoint")
        reader = self.reader()
        asked = []
        def poll(*, passive_ms=0):
            asked.append(passive_ms)
            return {**host.gateway_query(), "passiveHealth": {"result": "advanced", "ms": 113, "secret": "private-fixture-hint"}}
        with mock.patch.object(mod, "read_file_generation", return_value=(7, 3, 4096)), \
                mock.patch.object(mod, "gateway_query", poll), \
                mock.patch.object(mod, "plan_reader", return_value=reader):
            rec = self.run_last()
        self.assertEqual(asked[:2], [6000, 0])
        self.assertEqual(asked.count(6000), 1)
        self.assertGreaterEqual(rec["idleGate"]["checks"], 2)
        self.assertEqual(rec["outcome"], "ok")
        self.assertEqual(rec["passiveHealth"], {"result": "advanced", "ms": 113})
        self.assertNotIn("private-fixture-hint", json.dumps(rec))

    def test_passive_hint_cannot_permit_a_busy_checkpoint(self):
        host = self.host()
        self.start("--prepare-reads", "checkpoint")
        reader = self.reader()
        reader.checkpoint.side_effect = mod.PreparationAbort("busy")
        def poll(*, passive_ms=0):
            return {**host.gateway_query(), "passiveHealth": {"result": "advanced", "ms": 21}}
        with mock.patch.object(mod, "gateway_endpoint", return_value={"core": self.tmp.name, "pid": "100"}), \
                mock.patch.object(mod.os.path, "isfile", return_value=True), \
                mock.patch.object(mod, "preparation_budget_ok", return_value=True), \
                mock.patch.object(mod, "gateway_query", poll), \
                mock.patch.object(mod, "read_file_generation", return_value=(7, 3, 4096)), \
                mock.patch.object(mod, "RestartReader", return_value=reader) as create:
            rec = self.run_last()
        self.assertEqual(create.call_count, 1)
        self.assertEqual(rec["outcome"], "preparation-aborted")
        self.assertEqual(host.pid, 100)
        self.assertNotIn("stopMs", rec)
        reader.close.assert_called_once()

    def test_read_budget_refuses_extreme_host_load_even_if_memory_looks_free(self):
        contents = "MemAvailable: 8200000 kB\n"
        for logical, load, ok in ((15, 8.0, True), (15, 44.99, True), (15, 45.0, False),
                                   (15, 65.51, False), (1, 3.0, False), (4, 3.0, True),
                                   (None, 0, False), (0, 0, False), (8, float("nan"), False)):
            with self.subTest(logical=logical, load=load), \
                    mock.patch.object(mod.os, "cpu_count", return_value=logical), \
                    mock.patch.object(mod.os, "getloadavg", return_value=(load, 1.0, 1.0)), \
                    mock.patch.object(mod.os.path, "exists", return_value=False), \
                    mock.patch("builtins.open", mock.mock_open(read_data=contents)):
                self.assertIs(mod.preparation_budget_ok(), ok)

    def test_read_budget_pressure_and_memory_gates_are_independent_of_load(self):
        for kib, kind, avg, ok in ((1048575, "io", 0, False), (1048576, "io", 9.5, True),
                                   (2097152, "io", 10.0, False), (2097152, "memory", 1.0, False),
                                   (2097152, "memory", 0.5, True)):
            def metric(name, **kwargs):
                text = ("MemAvailable: %d kB\n" % kib if name == "/proc/meminfo" else
                        "full avg10=%.2f avg60=0.00 avg300=0.00 total=10\n" % avg)
                return mock.mock_open(read_data=text)()
            with self.subTest(kind=kind, avg=avg), \
                    mock.patch.object(mod.os, "cpu_count", return_value=2), \
                    mock.patch.object(mod.os, "getloadavg", return_value=(0.5, 0.5, 0.5)), \
                    mock.patch.object(mod.os.path, "exists", side_effect=lambda path: path.endswith("/"+kind)), \
                    mock.patch("builtins.open", side_effect=metric):
                self.assertIs(mod.preparation_budget_ok(), ok)

    def test_read_budget_still_required_after_arming(self):
        reader = mod.RestartReader.__new__(mod.RestartReader)
        reader.pid = "100"
        reader.generation = ("original", None, None)
        reader.files = mock.Mock(return_value=reader.generation)
        reader.proc = mock.Mock()
        reader.armed_at = None
        with mock.patch.object(mod, "unit_prop", return_value="100"), \
                mock.patch.object(mod, "preparation_budget_ok", side_effect=[True, False]), \
                mock.patch.object(mod.select, "select", return_value=([reader.proc.stdout], [], [])), \
                mock.patch.object(mod.os, "read", return_value=b"ARMED\n"), \
                self.assertRaises(mod.PreparationAbort):
            reader.arm()
        reader.proc.stdin.write.assert_called_once_with(b"ARM\n")
        self.assertIsNone(reader.armed_at)

    def test_read_budget_fails_closed_when_host_load_is_unreadable(self):
        with mock.patch.object(mod.os, "cpu_count", return_value=4), \
                mock.patch.object(mod.os, "getloadavg", side_effect=OSError("no load average")):
            self.assertFalse(mod.preparation_budget_ok())

    def test_commit_during_last_arm_read_keeps_old_service_running(self):
        reader = mod.RestartReader.__new__(mod.RestartReader)
        reader.pid = "100"
        reader.generation = ("original", None, None)
        reader.files = mock.Mock(side_effect=[reader.generation, ("original", "new WAL", None)])
        reader.proc = mock.Mock()
        reader.armed_at = None
        with mock.patch.object(mod, "unit_prop", return_value="100"), \
                mock.patch.object(mod, "preparation_budget_ok", return_value=True), \
                mock.patch.object(mod.select, "select", return_value=([reader.proc.stdout], [], [])), \
                mock.patch.object(mod.os, "read", return_value=b"ARMED\n"), \
                self.assertRaisesRegex(mod.PreparationAbort, "store changed"):
            reader.arm()
        self.assertIsNone(reader.armed_at)

    def test_existing_requests_do_not_opt_in_to_preparation(self):
        host = self.host()
        self.start()
        with mock.patch.object(mod, "preparation_budget_ok", return_value=False) as budget, \
                mock.patch.object(mod, "RestartReader") as reader:
            rec = self.run_last()
            self.assertEqual(rec["prepareReads"], "off")
            self.assertEqual(rec["visibleReply"], "not-verified")
            self.assertIn("用户可见回复尚未验证", mod.summary(rec))
            self.assertEqual(rec["outcome"], "ok")
            self.assertGreater(host.pid, 100)
            self.assertIsNone(mod.plan_reader({"idleGate": {"result": "idle"}, "ifBusy": "abort"}))
            reader.assert_not_called()
            budget.assert_not_called()

    def test_explicit_auto_under_pressure_cancels_even_with_a_nonempty_wal(self):
        host = self.host()
        self.start("--prepare-reads", "auto")
        with mock.patch.object(mod, "gateway_endpoint", return_value={"core": self.tmp.name, "pid": "100"}), \
                mock.patch.object(mod.os.path, "isfile", return_value=True), \
                mock.patch.object(mod, "preparation_budget_ok", return_value=False), \
                mock.patch.object(mod, "read_file_generation", return_value=(7, 3, 66536)) as wal, \
                mock.patch.object(mod, "RestartReader") as reader:
            rec = self.run_last()
            reader.assert_not_called()
            wal.assert_not_called()
        self.assertNotIn("readPreparationSkipped", rec)
        self.assertEqual(rec["outcome"], "preparation-aborted")
        self.assertIn("resource pressure", rec["error"])
        self.assertTrue(host.active)
        self.assertEqual(host.pid, 100)

    def test_pressure_aborts_before_spawning(self):
        h = self.host()
        self.start("--prepare-reads", "required")
        with mock.patch.object(mod, "gateway_endpoint", return_value={"core": self.tmp.name}), \
                mock.patch.object(mod.os.path, "isfile", return_value=True), \
                mock.patch.object(mod, "preparation_budget_ok", return_value=False), \
                mock.patch.object(mod, "RestartReader") as reader:
            rec = self.run_last()
            reader.assert_not_called()
        self.assertEqual(rec["outcome"], "preparation-aborted")
        self.assertTrue(h.active)
        self.assertEqual(h.pid, 100)

    def test_control_protocol_is_bounded_and_never_accepts_stale_readiness(self):
        r = mod.RestartReader.__new__(mod.RestartReader)
        r.pid = "100"
        r.generation = ("a", None, None)
        r.files = mock.Mock(return_value=r.generation)
        r.proc = mock.Mock()
        with mock.patch.object(mod, "preparation_budget_ok", return_value=True), \
                mock.patch.object(mod.select, "select", return_value=([True], [], [])), \
                mock.patch.object(mod.os, "read", side_effect=[b"PREPA", b"RED 321 5000\n", b"x"*120]):
            self.assertEqual(r.prepare(), {"sessions": 321, "ftsRows": 5000})
            with self.assertRaises(mod.PreparationAbort):
                r.prepare()
            r.files.return_value = ("a", "wal", None)
            with self.assertRaises(mod.PreparationAbort):
                r.prepare()
        with mock.patch.object(mod, "unit_prop", return_value="101"), self.assertRaises(mod.PreparationAbort):
            r.arm()
        r.proc.stdin.write.assert_not_called()

    def test_executable_only_runs_unprivileged_with_fixed_environment(self):
        identity = mock.Mock(pw_uid=99, pw_gid=199)
        with mock.patch("pwd.getpwnam", return_value=identity), \
                mock.patch.object(mod, "state_warm_headroom", return_value=0), \
                mock.patch.object(mod.RestartReader, "files", return_value=("ok", None, None)), \
                mock.patch.object(mod.subprocess, "Popen") as launch:
            r = mod.RestartReader({"node": "/usr/bin/node", "pid": "100"}, "/dist/reader.mjs", "full")
            argv = launch.call_args.args[0]
            kw = launch.call_args.kwargs
            self.assertEqual(kw["user"], 99)
            self.assertEqual(kw["group"], 199)
            self.assertEqual(kw["extra_groups"], [])
            self.assertFalse(kw.get("shell"))
            self.assertNotIn("NODE_OPTIONS", kw["env"])
            self.assertEqual(argv[-4:], ["/dist/reader.mjs", mod.AGENT, "100", "full"])
            r.close()
            identity.pw_uid = 0
            with self.assertRaises(mod.PreparationAbort):
                mod.RestartReader({"node": "/usr/bin/node", "pid": "100"}, "/dist/reader.mjs", "full")

    def test_never_takes_checkpoint_without_explicit_request(self):
        rec = {"idleGate": {"result": "idle"}, "ifBusy": "abort"}
        with mock.patch.object(mod, "gateway_endpoint", return_value={"core": self.tmp.name, "pid": "100"}), \
                mock.patch.object(mod.os.path, "isfile", return_value=True), \
                mock.patch.object(mod, "preparation_budget_ok", return_value=True), \
                mock.patch.object(mod, "read_file_generation", return_value=(7, 3, 66536)), \
                mock.patch.object(mod, "RestartReader") as launch:
            for mode in ("auto", "scans", "required", "shadow", "off"):
                self.assertIsNone(mod.plan_reader({**rec, "prepareReads": mode}))
            launch.assert_not_called()

    def test_report_distinguishes_nonempty_wal_fallback_from_declined_preparation(self):
        rec = dict(id="id", reason="reason", requestedBy="test", outcomeText="result",
                   readPreparationSkipped="nonempty-wal")
        self.assertIn("本次走常规启动检查", mod.summary({**rec, "outcome": "ok"}))
        text = mod.summary({**rec, "outcome": "preparation-aborted"})
        self.assertIn("原服务仍在运行", text)
        self.assertNotIn("本次走常规启动检查", text)
        rec.pop("readPreparationSkipped")
        self.assertNotIn("WAL", mod.summary(rec))

    def test_checkpoint_requires_success_and_new_scanner_with_an_unchanged_owner(self):
        h = self.host()
        self.start("--prepare-reads", "checkpoint")
        first, second = self.reader(), self.reader()
        with mock.patch.object(mod, "gateway_endpoint", return_value={"core": self.tmp.name, "pid": "100"}), \
                mock.patch.object(mod.os.path, "isfile", return_value=True), \
                mock.patch.object(mod, "preparation_budget_ok", return_value=True), \
                mock.patch.object(mod, "read_file_generation", return_value=(7, 3, 67108864)), \
                mock.patch.object(mod, "RestartReader", side_effect=[first, second]) as launch:
            rec = self.run_last()
        self.assertEqual([x.args[-1] for x in launch.call_args_list], ["checkpoint", "full"])
        first.checkpoint.assert_called_once_with(67108864)
        first.close.assert_called_once()
        first.prepare.assert_not_called()
        second.prepare.assert_called_once()
        second.close.assert_called_once()
        self.assertEqual(rec["outcome"], "ok")
        self.assertEqual(rec["readCheckpoint"]["bytes"], 67108864)
        self.assertGreater(h.pid, 100)

    def test_failed_checkpoint_preserves_old_service_and_suppresses_error_details(self):
        h = self.host()
        self.start("--prepare-reads", "checkpoint")
        first = self.reader()
        first.checkpoint.side_effect = OSError("not-safe-to-print")
        with mock.patch.object(mod, "gateway_endpoint", return_value={"core": self.tmp.name, "pid": "100"}), \
                mock.patch.object(mod.os.path, "isfile", return_value=True), \
                mock.patch.object(mod, "preparation_budget_ok", return_value=True), \
                mock.patch.object(mod, "read_file_generation", return_value=(7, 3, 110)), \
                mock.patch.object(mod, "RestartReader", return_value=first) as launch:
            rec = self.run_last()
        self.assertEqual(rec["outcome"], "preparation-aborted")
        self.assertEqual(launch.call_count, 1)
        first.close.assert_called_once()
        first.prepare.assert_not_called()
        self.assertEqual(h.pid, 100)
        self.assertNotIn("not-safe-to-print", json.dumps(rec))

    def test_rejects_checkpoint_replacement_or_incomplete_protocol(self):
        r = mod.RestartReader.__new__(mod.RestartReader)
        r.generation = ((1, 2, 3), (1, 3, 9), None)
        r.proc = mock.Mock()
        r.proc.wait.return_value = 0
        r.read = mock.Mock(return_value=b"CHECKPOINTED 9\n")
        r.files = mock.Mock(return_value=((1, 2, 6), (1, 3, 0), None))
        r.checkpoint(9)
        with self.assertRaises(mod.PreparationAbort):
            r.checkpoint(8)
        for invalid in [((1, 9), (1, 3, 0), None), ((1, 2), (1, 3, 5), None),
                        ((1, 2), (1, 0, 0), None), ((1, 2), (1, 3, 0), (1, 5, 0))]:
            r.files.return_value = invalid
            with self.assertRaises(mod.PreparationAbort):
                r.checkpoint(9)

    def test_new_invocation_never_receives_capacity_credit_for_earlier_start(self):
        for ids in (["different"], ["expected", "different"]):
            reader = self.reader()
            reader.proc.poll.return_value = None
            rec = {"id": "test", "outcome": "ok", "readyInvocation": "expected",
                   "workerPool": {"phase": "warming", "ok": False}}
            with mock.patch.object(mod, "gateway_query", return_value={"workers": idle_workers()}), \
                    mock.patch.object(mod, "unit_prop", side_effect=ids), \
                    mock.patch.object(mod, "save") as save:
                mod.finish_reader(rec, reader, 0)
                save.assert_called_once()
            self.assertEqual(rec["workerObservationEnd"], "invocation-changed")
            self.assertNotIn("workerObserved", rec)
            self.assertNotIn("workerPrewarm", rec)
            self.assertNotIn("workerObservedAfterStopMs", rec)
            reader.close.assert_called_once()

    def hint_context(self):
        rec = dict(sessionKey="agent:main:resume", outcome="ok", readyInvocation="after", prepareReads="checkpoint",
                   workerPool=dict(background=True, ok=False, minWorkers=2, phase="warming"))
        reader = self.reader()
        reader.proc.poll.return_value = None
        reader.files.return_value = reader.generation = ("unchanged",)
        return rec, reader

    def test_only_a_successful_background_self_wake_can_wait(self):
        rec, reader = self.hint_context()
        variants = [dict(sessionKey=None), dict(readyInvocation=None), dict(outcome="rolled-back"),
                    dict(prepareReads="shadow"), dict(prepareReads="off")]
        variants += [dict(workerPool={**rec["workerPool"], **delta}) for delta in
                     [dict(background=False), dict(ok=True), dict(phase="retrying"), dict(phase="closed"),
                      dict(phase="degraded"), dict(minWorkers=4), dict(minWorkers=True)]]
        with mock.patch.object(mod.select, "select") as poll:
            for delta in variants:
                mod.give_worker_reads_head_start({**rec, **delta}, reader, 0)
            mod.give_worker_reads_head_start(rec, None, 0)
            mod.give_worker_reads_head_start(rec, reader, None)
            mod.give_worker_reads_head_start(rec, reader, -30)
            poll.assert_not_called()
        self.assertEqual(self.clock.monotonic(), 0)

    def test_wake_wait_finishes_at_the_first_deadline(self):
        for elapsed, armed, budget in [(0, 0, 8), (28.75, 28.75, 1.25), (11, 89.5, .5)]:
            rec, reader = self.hint_context()
            now = self.clock.monotonic()
            reader.armed_at = now - armed
            def poll(_read, _write, _err, secs):
                self.clock.sleep(secs)
                return [], [], []
            with mock.patch.object(mod.select, "select", side_effect=poll):
                mod.give_worker_reads_head_start(rec, reader, now - elapsed)
            self.assertEqual(rec["wakeReadWaitMs"], round(budget * 1000))
            self.assertEqual(rec["workerReadOffers"], 0)
            self.assertNotIn("workerPrewarm", rec)
            reader.close.assert_not_called()

    def test_wake_hints_are_bounded_and_never_become_proof(self):
        for result, n in [(b"WW", 2), (b"W", 2), (b"", 0), (b"?", 0), (BrokenPipeError(), 0)]:
            rec, reader = self.hint_context()
            with mock.patch.object(mod.select, "select", return_value=([1], [], [])), \
                    mock.patch.object(mod.os, "read", side_effect=[result, result]):
                mod.give_worker_reads_head_start(rec, reader, self.clock.monotonic())
            self.assertEqual(rec["workerReadOffers"], n)
            self.assertEqual(rec["wakeReadWaitMs"], 250 if n else 0)
            self.assertNotIn("workerPrewarm", rec)
            self.assertNotIn("workerObservedAfterStopMs", rec)
        for reason in ("dead", "written"):
            rec, reader = self.hint_context()
            if reason == "dead":
                reader.proc.poll.return_value = 1
            else:
                reader.files.return_value = ("changed",)
            with mock.patch.object(mod.select, "select") as poll:
                mod.give_worker_reads_head_start(rec, reader, self.clock.monotonic())
                poll.assert_not_called()

    def test_self_wake_is_after_notification_and_its_only_reader_closes_once(self):
        h = self.host()
        self.start("--session-key", "agent:main:resume", "--prepare-reads", "auto")
        _, reader = self.hint_context()
        seq = []
        def query(**_kwargs):
            q = h.gateway_query()
            if h.pid > 100:
                q["workers"] = dict(idle_workers(min_workers=2), startupMode="background-vds",
                                     startupPhase="warming", workers=[])
            return q
        def wake(rec, text):
            self.assertEqual(rec["workerReadOffers"], 2)
            reader.proc.poll.return_value = 0
            seq.append("wake")
        def read(*args):
            seq.append("hints")
            return b"WW"
        real_read = os.read
        def select_hint(*args):
            return ([1], [], [])
        with mock.patch.object(mod, "plan_reader", return_value=reader), \
                mock.patch.object(mod, "gateway_query", query), \
                mock.patch.object(mod, "notify", lambda *_: seq.append("notify")), \
                mock.patch.object(mod, "wake", wake), \
                mock.patch.object(mod.select, "select", select_hint), \
                mock.patch.object(mod.os, "read", lambda fd, n: read() if fd == reader.proc.stdout.fileno() else real_read(fd, n)):
            rec = self.run_last()
        self.assertEqual(seq, ["notify", "hints", "wake"])
        self.assertEqual(rec["outcome"], "ok")
        self.assertEqual(rec["wakeReadWaitMs"], 250)
        self.assertNotIn("workerPrewarm", rec)
        reader.close.assert_called_once()

    def test_notification_failure_does_not_keep_reader_alive(self):
        self.host()
        self.start("--prepare-reads", "auto")
        reader = self.reader()
        with mock.patch.object(mod, "plan_reader", return_value=reader), \
                mock.patch.object(mod, "notify", side_effect=OSError()), self.assertRaises(OSError):
            self.run_last()
        reader.close.assert_called_once()

    def test_warmup_requires_existing_opt_in_and_never_returns_the_environment(self):
        import io
        def opt_in(filename, *args, **kwargs):
            if filename.endswith("/environ"):
                return io.BytesIO(b"PRIVATE=test\0OPENCLAW_DB91_STATE_READ_AHEAD_ENABLE=1\0")
            if filename == "/proc/meminfo":
                return io.StringIO("MemAvailable: 6291456 kB\n")
            raise AssertionError(filename)
        with mock.patch("builtins.open", side_effect=opt_in):
            self.assertEqual(mod.state_warm_headroom("24"), 6 * 1024 ** 3)
            self.assertEqual(mod.state_warm_headroom("invalid"), 0)
        with mock.patch("builtins.open", return_value=io.BytesIO(b"OPENCLAW_DB91_STATE_READ_AHEAD_ENABLE=0\0")):
            self.assertEqual(mod.state_warm_headroom("24"), 0)
        with mock.patch("builtins.open", side_effect=OSError()):
            self.assertEqual(mod.state_warm_headroom("24"), 0)

    def test_sequence_turn_flag_is_voluntary_and_requires_full_explicit_mode(self):
        self.host()
        for mode in ("auto", "off", "scans", "shadow"):
            self.assertEqual(self.request("--check", "--sequence-worker-turn", "--if-busy", "abort",
                                          "--prepare-reads", mode), 2)
        for mode in ("checkpoint", "required"):
            self.assertEqual(self.request("--check", "--sequence-worker-turn", "--prepare-reads", mode), 2)
            self.assertEqual(self.request("--check", "--sequence-worker-turn", "--if-busy", "abort",
                                          "--prepare-reads", mode), 0)
        self.assertFalse(mod.all_records())

    def test_sequence_needs_background_mode_and_two_ready_workers(self):
        h = self.host()
        self.start("--prepare-reads", "required", "--sequence-worker-turn")
        with mock.patch.object(mod, "RestartReader") as reader:
            rec = self.run_last()
        self.assertEqual(rec["outcome"], "preparation-aborted")
        self.assertTrue(rec["sequenceWorkerTurn"])
        self.assertFalse(rec["idleGate"]["twoBackgroundWorkers"])
        reader.assert_not_called()
        self.assertEqual(h.pid, 100)
        self.assertTrue(h.active)

    def test_sequence_needs_distinct_worker_slots_and_processes(self):
        for key, bad in (("slot", 0), ("slot", -1), ("pid", True), ("pid", 1001), ("pid", 1), ("pid", None)):
            q = ObservedPrewarm.pool(self)
            q["workers"].update(startupMode="background-vds", startupPhase="ready")
            self.assertTrue(mod.has_two_background_workers(q))
            q["workers"]["workers"][1][key] = bad
            self.assertFalse(mod.has_two_background_workers(q))

    def test_reruns_both_worker_checks_before_a_sequenced_switch(self):
        h = self.host()
        self.start("--prepare-reads", "required", "--sequence-worker-turn")
        dual = ObservedPrewarm.pool(self)
        # Only the two active workers count. The other two are retiring or not ready.
        dual["workers"].update(startupMode="background-vds", startupPhase="ready")
        h.busy_query = dict(**dual, cron={"jobs": [STREAM]})
        r = self.reader()
        def change():
            dual["workers"]["startupPhase"] = "degraded"
            return {"sessions": 10, "ftsRows": 0}
        r.prepare.side_effect = change
        with mock.patch.object(mod, "gateway_endpoint", return_value={"core": self.tmp.name, "pid": "100"}), \
                mock.patch.object(mod.os.path, "isfile", return_value=True), \
                mock.patch.object(mod, "preparation_budget_ok", return_value=True), \
                mock.patch.object(mod, "read_file_generation", return_value=None), \
                mock.patch.object(mod, "RestartReader", return_value=r) as launch:
            rec = self.run_last()
        self.assertEqual(launch.call_args.kwargs, {"sequence": True})
        self.assertTrue(rec["idleGate"]["twoBackgroundWorkers"])
        self.assertEqual(rec["outcome"], "preparation-aborted")
        self.assertEqual(h.pid, 100)
        self.assertNotIn("stopMs", rec)
        r.arm.assert_not_called()
        r.close.assert_called_once()

    def test_sequence_harness_is_not_inherited_or_given_to_checkpoint_or_shadow(self):
        identity = mock.Mock(pw_uid=99, pw_gid=199)
        with mock.patch("pwd.getpwnam", return_value=identity), \
                mock.patch.dict(mod.os.environ, {"OPENCLAW_RESTART_TURN_HARNESS": "test"}), \
                mock.patch.object(mod, "state_warm_headroom", return_value=1), \
                mock.patch.object(mod.RestartReader, "files", return_value=("ok", None, None)), \
                mock.patch.object(mod.subprocess, "Popen") as launch:
            for mode in ("full", "checkpoint", "shadow", "scans"):
                for enabled in (True, False):
                    r = mod.RestartReader({"node": "/usr/bin/node", "pid": "100"}, "/dist/reader.mjs",
                                          mode, sequence=enabled)
                    self.assertEqual(launch.call_args.kwargs["env"]["OPENCLAW_RESTART_TURN_HARNESS"],
                                     "vlab-worker" if enabled and mode == "full" else "")
                    r.close()

    def test_negotiates_after_exit_only_with_eligible_opt_in(self):
        r = mod.RestartReader.__new__(mod.RestartReader)
        r.allow_after_exit = False
        r.deferred_size = 0
        r.read = mock.Mock(return_value=b"PREPARED 2 10 AFTER 1504043008\n")
        with self.assertRaises(mod.PreparationAbort):
            r.prepare()
        r.allow_after_exit = True
        for bad in (b" AFTER 100", b" AFTER 1073741824", b" AFTER 2147483649",
                    b" AFTER -1504043008", b" AFTER 1504043008 55", b" 1 2 AFTER 1504043008"):
            r.read.return_value = b"PREPARED 2 10" + bad + b"\n"
            with self.assertRaises(mod.PreparationAbort):
                r.prepare()
        r.read.return_value = b"PREPARED 2 10\n"  # Previous helper.
        self.assertEqual(r.prepare(), {"sessions": 2, "ftsRows": 10})
        self.assertFalse(r.request_after_exit())
        r.read.return_value = b"PREPARED 2 10 AFTER 1504043008\n"
        self.assertEqual(r.prepare(), {"sessions": 2, "ftsRows": 10})
        self.assertEqual(r.deferred_size, 1504043008)

    def test_after_exit_is_one_nonblocking_request_no_reply_required(self):
        r = mod.RestartReader.__new__(mod.RestartReader)
        r.allow_after_exit = True
        r.deferred_size = 1504043008
        r.armed_at = self.clock.monotonic()
        r.proc = mock.Mock()
        r.proc.poll.return_value = None
        incoming, outgoing = os.pipe()
        with os.fdopen(incoming, "rb", buffering=0) as stream, os.fdopen(outgoing, "wb", buffering=0) as tx, \
                mock.patch.object(mod, "preparation_budget_ok", return_value=True), \
                mock.patch.object(mod, "available_memory_bytes", return_value=4081827840):
            r.proc.stdin = tx
            self.assertTrue(r.request_after_exit())
            self.assertFalse(os.get_blocking(tx.fileno()))
            self.assertFalse(r.request_after_exit())
            tx.close()
            self.assertEqual(stream.read(), b"WARM 4081827840\n")
        r.proc.stdout.read.assert_not_called()
        r.proc.wait.assert_not_called()

    def test_after_exit_skips_pressure_expiry_dead_helper_and_bad_budget(self):
        r = mod.RestartReader.__new__(mod.RestartReader)
        r.proc = mock.Mock()
        r.allow_after_exit = True
        for ok, age, rc, room in ((False, 3, None, 2**33), (True, 30, None, 2**33),
                (True, -1, None, 2**33), (True, None, None, 2**33), (True, 3, 1, 2**33),
                (True, 3, None, 4081827839), (True, 3, None, 2**53)):
            r.armed_at = self.clock.monotonic() - age if age is not None else None
            r.proc.poll.return_value = rc
            r.deferred_size = 1504043008
            with mock.patch.object(mod, "preparation_budget_ok", return_value=ok), \
                    mock.patch.object(mod, "available_memory_bytes", return_value=room):
                self.assertFalse(r.request_after_exit())
        r.proc.stdin.fileno.assert_not_called()

    def test_only_an_explicit_armed_handoff_can_trigger_a_post_stop_read(self):
        r = self.reader()
        r.request_after_exit.return_value = True
        for mode in ("auto", "off", "shadow", "scans", "required", "checkpoint"):
            for armed in (False, True):
                rec = {"prepareReads": mode, "readPreparation": {"armed": armed}}
                r.request_after_exit.reset_mock()
                mod.maybe_warm_after_stop(rec, r)
                expect = armed and mode in ("required", "checkpoint")
                self.assertEqual(r.request_after_exit.called, expect)
                self.assertEqual(rec["readPreparation"].get("postStopReadRequested", False), expect)

    def test_after_exit_failure_cannot_delay_or_prevent_restart(self):
        h = self.host()
        self.start("--prepare-reads", "checkpoint")
        r = self.reader()
        calls = []
        def unavailable():
            calls.append(h.active)
            raise BrokenPipeError()
        r.request_after_exit.side_effect = unavailable
        with mock.patch.object(mod, "plan_reader", return_value=r):
            rec = self.run_last()
        self.assertEqual(calls, [False])
        self.assertEqual(rec["outcome"], "ok")
        self.assertTrue(h.active)
        self.assertNotIn("postStopReadRequested", rec["readPreparation"])
        r.close.assert_called_once()

    def test_validates_optional_state_read_counts(self):
        reader = mod.RestartReader.__new__(mod.RestartReader)
        reader.read = mock.Mock(return_value=b"PREPARED 32500 390000 1502048256 3148\n")
        self.assertEqual(reader.prepare(), {"sessions": 32500, "ftsRows": 390000,
                         "stateReadBytes": 1502048256, "stateReadMs": 3148})
        for data in (b"PREPARED 100001 390000\n", b"PREPARED 32500 390000 2147483649 131\n",
                     b"PREPARED 32500 390000 1547136 600001\n"):
            reader.read.return_value = data
            with self.assertRaises(mod.PreparationAbort):
                reader.prepare()

    def test_delayed_background_capacity_is_recorded_separately(self):
        reader = self.reader()
        reader.proc.poll.return_value = None
        rec = {"id": "test", "outcome": "ok", "readyInvocation": "after", "workerPool": {"phase": "warming", "ok": False}}
        with mock.patch.object(mod, "gateway_query", return_value={"workers": idle_workers()}), \
                mock.patch.object(mod, "unit_prop", return_value="after"), \
                mock.patch.object(mod, "save") as save:
            mod.finish_reader(rec, reader, 0)
            save.assert_called_once()
        self.assertEqual(rec["workerObservedAfterStopMs"], 2000)
        self.assertEqual(rec["workerPool"]["phase"], "warming")
        reader.close.assert_called_once()



if __name__ == "__main__":
    unittest.main()

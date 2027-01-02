"""Local mode: the collector on the OpenClaw host and the publisher that takes its output."""
import datetime as dt
import gzip
import json
import os
import stat
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import local_snapshot
from local_snapshot import full_due, run
from sync import sync
from test_incremental import Fixture


class CollectorTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        base = Path(self.tmp.name)
        self.root, self.out = base / "openclaw", base / "stage"
        self.root.mkdir()
        self.out.mkdir()
        self.fx = Fixture(self.root)

    def tearDown(self):
        self.fx.db.close()
        self.tmp.cleanup()

    def snapshot(self):
        with gzip.open(self.out / "snapshot.gz", "rt") as source:
            return json.load(source)

    def test_first_run_is_full_then_incremental_with_the_same_result(self):
        first = run(self.root, self.out, now=60)
        self.assertEqual(first["mode"], "full")
        self.assertEqual(first["sources"]["sessionsRead"], 2)
        before = self.snapshot()
        self.assertEqual(stat.S_IMODE((self.out / "snapshot.gz").stat().st_mode), 0o640)
        self.assertEqual(stat.S_IMODE((self.out / "cache.pickle").stat().st_mode), 0o600)
        second = run(self.root, self.out, now=60)
        self.assertEqual(second["mode"], "incremental")
        self.assertEqual(second["sources"].get("sessionsRead", 0), 0)
        self.assertEqual(self.snapshot()["rows"], before["rows"])
        self.assertEqual(json.loads((self.out / "collect.json").read_text())["lastFull"], 60)
        self.assertEqual(run(self.root, self.out, full=True, now=60)["mode"], "full")
        (self.out / "full-requested").touch()
        self.assertEqual(run(self.root, self.out, now=60)["mode"], "full")
        self.assertFalse((self.out / "full-requested").exists())
        self.assertEqual(run(self.root, self.out, now=60)["mode"], "incremental")

    def test_catch_up_before_rebuild_and_back_off_after_failed_rebuild(self):
        run(self.root, self.out, now=60)
        now = 2 * 86400
        self.assertEqual(run(self.root, self.out, now=now)["mode"], "incremental")
        with patch.object(local_snapshot, "collect", side_effect=RuntimeError), self.assertRaises(RuntimeError):
            run(self.root, self.out, now=now+900)
        self.assertEqual(run(self.root, self.out, now=now+1800)["mode"], "incremental")
        self.assertEqual(json.loads((self.out / "collect.json").read_text())["lastFull"], 60)
        run(self.root, self.out, now=now+11400)
        self.assertEqual(run(self.root, self.out, now=now+12000)["mode"], "full")
        self.assertFalse((self.out / "full-attempt.json").exists())

    def test_recovery_does_not_trigger_a_daytime_full_scan(self):
        now = dt.datetime(2026, 12, 20, 21, 0).timestamp()
        self.assertEqual(run(self.root, self.out, now=now-86400, full_window=3)["mode"], "full")
        for t in (now, now+900, now+7*3600-900):
            self.assertEqual(run(self.root, self.out, now=t, full_window=3)["mode"], "incremental")
        self.assertEqual(run(self.root, self.out, now=now+7*3600, full_window=3)["mode"], "full")

    def test_a_damaged_cache_means_a_full_run(self):
        run(self.root, self.out, now=60)
        (self.out / "cache.pickle").write_bytes(b"not a pickle")
        self.assertEqual(run(self.root, self.out, now=60)["mode"], "full")

    def test_daily_full_run_after_the_configured_hour(self):
        now = dt.datetime(2026, 12, 1, 4, 30).astimezone().timestamp()
        self.assertTrue(full_due(now - 25 * 3600, now, 4))
        self.assertTrue(full_due(now - 3600, now, 4))       # last full was before 04:00 today
        self.assertFalse(full_due(now - 600, now, 4))       # 04:20 today already ran it
        self.assertFalse(full_due(now - 3600, now - 2400, 4))  # at 03:50 today's 04:00 has not come yet

    def test_a_second_collector_does_not_start_while_one_runs(self):
        import fcntl
        with (self.out / "collect.lock").open("a") as held:
            fcntl.flock(held, fcntl.LOCK_EX)
            with patch.object(sys, "argv", ["local_snapshot.py", "--root", str(self.root), "--out", str(self.out)]):
                self.assertEqual(local_snapshot.main(), local_snapshot.BUSY)
        self.assertFalse((self.out / "snapshot.gz").exists())

    def test_the_ssh_collectors_global_lock_is_respected(self):
        import fcntl
        shared = self.out.parent / "global.lock"
        argv = ["local_snapshot.py", "--root", str(self.root), "--out", str(self.out), "--global-lock", str(shared)]
        with patch.object(sys, "argv", argv):
            self.assertEqual(local_snapshot.main(), 0)  # missing lock file: collects without it
            shared.touch()
            with shared.open("a") as held:
                fcntl.flock(held, fcntl.LOCK_EX)
                self.assertEqual(local_snapshot.main(), local_snapshot.BUSY)
            self.assertEqual(local_snapshot.main(), 0)


class PublisherTest(unittest.TestCase):
    def stage(self, folder, end, rows=None):
        rows = [[1, "feishu", "u", "a/s", "p", "m", 1, 0, 0, 0, 1, 1]] if rows is None else rows
        data = {"start": 0, "end": end, "rows": rows,
                "names": {"u": "甲"}, "nameSources": {"u": "飞书通讯录"}}
        (folder / "snapshot.gz").write_bytes(gzip.compress(json.dumps(data).encode()))

    def test_publishes_each_newer_staged_snapshot_once(self):
        with tempfile.TemporaryDirectory() as tmp:
            state, stage = Path(tmp) / "state", Path(tmp) / "stage"
            state.mkdir()
            stage.mkdir()
            with patch("sync.subprocess.run") as publish:
                sync(state, stage=stage)  # nothing collected yet
                publish.assert_not_called()
                self.stage(stage, 100)
                sync(state, stage=stage)
                sync(state, stage=stage)
                self.assertEqual(publish.call_count, 1)
                self.assertEqual(json.loads((state / "published-public.json").read_text())["end"], 100)
                self.stage(stage, 200)
                sync(state, stage=stage, publish=False)
                self.assertEqual(publish.call_count, 1)
                sync(state, stage=stage)  # the snapshot taken without publishing goes out now
                self.assertEqual(publish.call_count, 2)
                self.stage(stage, 300, rows=[])  # a new install without usage yet: kept, not published
                sync(state, stage=stage)
                self.assertEqual(publish.call_count, 2)
                self.stage(stage, 150)  # never go back to an older collection
                sync(state, stage=stage)
                self.assertEqual(publish.call_count, 2)
            with gzip.open(state / "snapshot.json.gz", "rt") as source:
                self.assertEqual(json.load(source)["end"], 300)

    def test_staged_snapshot_must_look_like_one(self):
        with tempfile.TemporaryDirectory() as tmp:
            state, stage = Path(tmp) / "state", Path(tmp) / "stage"
            state.mkdir()
            stage.mkdir()
            (stage / "snapshot.gz").write_bytes(gzip.compress(b'{"end": 5}'))
            with patch("sync.subprocess.run") as publish, self.assertRaises(ValueError):
                sync(state, stage=stage)
            publish.assert_not_called()


if __name__ == "__main__":
    unittest.main()


class CompareTest(unittest.TestCase):
    def test_only_complete_days_count_as_differences(self):
        import compare
        from contextlib import redirect_stdout
        from io import StringIO
        def snap(folder, name, rows):
            path = Path(folder) / name
            path.write_bytes(gzip.compress(json.dumps({"rows": rows}).encode()))
            return path
        row = lambda day, tokens, user="u": [day, "feishu", user, "a/s", "p", "m", 0, 0, 0, 0, tokens, 1]
        with tempfile.TemporaryDirectory() as tmp, redirect_stdout(StringIO()) as out:
            a = snap(tmp, "a.gz", [row("2026-11-30", 5), row("2026-12-01", 1)])
            b = snap(tmp, "b.gz", [row("2026-11-30", 5), row("2026-12-01", 9), row("2026-12-02", 3)])
            self.assertEqual(compare.main(a, b), 0)
            c = snap(tmp, "c.gz", [row("2026-11-30", 6, "v"), row("2026-12-01", 9)])
            self.assertEqual(compare.main(a, c), 1)
        self.assertNotIn('"u"', out.getvalue())

import json
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch

import collect
import local_snapshot as app
from test_incremental import Fixture


class MaintenanceTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.out = Path(tmp.name)
        self.slice = self.out / "system.slice"
        self.control = self.slice / "v-self-restart-20270102-174509-99b3.service"
        self.events = self.control / "cgroup.events"
        for name in ("memory", "io"):
            (self.out / name).write_text("full avg10=0.0")
        self.guard = app.Pressure(self.out, steady=True)
        root = patch.object(app, "SYSTEM_SLICE", self.slice)
        root.start()
        self.addCleanup(root.stop)

    def active(self):
        self.control.mkdir(parents=True, exist_ok=True)
        self.events.write_text("frozen 0\npopulated 1\n")

    def test_missing_systemd_and_unrelated_or_exited_units(self):
        self.guard.recheck()
        for name in ("v-self-restart-report.service", "v-self-restart-20270102-174509-99b3.service.d",
                     "v-self-restart-20270102-174509-zzzz.service", "other.service"):
            path = self.slice / name
            path.mkdir(parents=True)
            (path / "cgroup.events").write_text("populated 1")
        self.guard.recheck()
        self.active()
        with self.assertRaisesRegex(app.Deferred, "planned maintenance"):
            self.guard.recheck()
        self.events.write_text("populated 0\nfrozen 0\n")
        self.guard.recheck()
        self.events.unlink()
        self.guard.recheck()

    def test_unreadable_state_yields_but_unguarded_legacy_unaffected(self):
        self.active()
        self.events.write_text("frozen 0\n")
        with self.assertRaisesRegex(app.Deferred, "unavailable"):
            self.guard.recheck()
        with patch.object(app.os, "scandir", side_effect=PermissionError):
            with self.assertRaisesRegex(app.Deferred, "unavailable"):
                self.guard.recheck()
            app.Pressure(self.out)()

    def test_admission_does_not_charge_attempt(self):
        argv = ["collect", "--out", str(self.out), "--guarded-incremental"]
        with patch.object(sys, "argv", argv), patch.object(app, "Pressure", return_value=self.guard), \
                patch.object(app, "run") as run, patch.object(app.time, "sleep", side_effect=lambda _: self.active()):
            self.assertEqual(app.main(), 75)
            self.assertEqual(app.main(), 75)
            run.assert_not_called()
        self.assertFalse((self.out / "collect-retry.json").exists())

    def test_active_sql_releases_wal_reader_for_checkpoint(self):
        path = self.out / "source.sqlite"
        writer = sqlite3.connect(path, timeout=0)
        self.addCleanup(writer.close)
        self.assertEqual(writer.execute("PRAGMA journal_mode=WAL").fetchone()[0], "wal")
        writer.execute("CREATE TABLE t(n)")
        writer.executemany("INSERT INTO t VALUES (?)", ((n,) for n in range(20000)))
        writer.commit()
        token = collect.checkpoint.set(self.guard)
        self.addCleanup(collect.checkpoint.reset, token)
        with patch.object(app.time, "monotonic", return_value=1.0) as now:
            self.guard()
            with self.assertRaisesRegex(app.Deferred, "planned maintenance"):
                with collect.database(path, steps=256, binding_scan=True) as reader:
                    cursor = reader.execute("SELECT n FROM t")
                    self.assertEqual(cursor.fetchone(), (0,))
                    writer.execute("INSERT INTO t VALUES (20001)")
                    writer.commit()
                    self.assertEqual(writer.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()[0], 1)
                    self.active()
                    now.return_value = 1.26
                    cursor.fetchall()
            self.assertEqual(writer.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone(), (0,0,0))

    def test_short_run_detects_start_during_temp_write_then_recovers(self):
        fx = Fixture(self.out / "state")
        self.addCleanup(fx.db.close)
        app.run(fx.root, self.out, now=60, incremental=True)
        baseline = {p:p.read_bytes() for p in (self.out / "snapshot.gz", self.out / "collect.json")}
        fx.emit("sid", 5, "assistant", {}, 1, ts=52, usage={"input":11})
        token = collect.checkpoint.set(self.guard)
        self.addCleanup(collect.checkpoint.reset, token)
        chmod = os.chmod

        def after_flush(path, mode):
            chmod(path, mode)
            if path.name == "snapshot.gz.tmp":
                self.active()

        with patch.object(app.time, "monotonic", return_value=10), patch.object(app.os, "chmod", after_flush):
            self.guard()
            with self.assertRaisesRegex(app.Deferred, "planned maintenance"):
                app.run(fx.root, self.out, now=65, incremental=True)
        self.assertEqual(baseline, {p:p.read_bytes() for p in baseline})
        self.assertFalse((self.out / "snapshot.gz.tmp").exists())
        self.events.write_text("populated 0")
        app.run(fx.root, self.out, now=67, incremental=True)
        self.assertEqual(json.loads((self.out / "collect.json").read_text())["last"]["end"], 67)

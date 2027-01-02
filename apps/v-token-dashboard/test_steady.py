import json
import os
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import collect
import local_snapshot as app


class Steady(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name)
        self.guard = app.Pressure(self.path, steady=True)
        self.dbfile = self.path / "a/agent/data.sqlite"
        self.dbfile.parent.mkdir(parents=True)
        self.writer = sqlite3.connect(self.dbfile, timeout=0)
        self.addCleanup(self.writer.close)
        self.writer.execute("CREATE TABLE session_nodes(current_session_id,entry_json)")
        self.writer.executemany("INSERT INTO session_nodes VALUES (?,?)",
            [(str(i), "{}") for i in range(1500)] + [("bound",json.dumps({"claudeCliSessionId":"cid"}))])
        self.writer.commit()
        self.signal(0, 0)

    def signal(self, io, mem):
        for kind, value in (("io",io),("memory",mem)):
            (self.path/kind).write_text(f"full avg10={value}")

    def scan(self):
        token = collect.checkpoint.set(self.guard)
        try:
            ledger = collect.Ledger(0,200)
            ledger.read_bindings(self.dbfile)
            return dict(ledger.claude_bindings)
        finally:
            collect.checkpoint.reset(token)

    def wal(self):
        self.assertEqual(self.writer.execute("pragma journal_mode=wal").fetchone()[0], "wal")

    def test_short_blip_with_concurrent_commit(self):
        self.wal()
        self.signal(11,0)
        def resume(_):
            self.writer.execute("UPDATE session_nodes SET current_session_id='changed' WHERE current_session_id='bound'")
            self.writer.commit()
            self.signal(8,0)
        with patch.object(app.time, "sleep", side_effect=resume) as sleep:
            self.assertEqual(self.scan(), {"cid":{"a/bound"}})
            sleep.assert_called_once_with(1)
        self.assertEqual(self.scan(), {"cid":{"a/changed"}})

    def test_persistent_and_total_budget(self):
        self.wal()
        self.signal(12,0)
        with patch.object(app.time,"sleep") as sleep:
            for _ in range(2):
                with self.assertRaises(app.Deferred):
                    self.scan()
            self.assertEqual(sleep.call_count,2)

    def test_no_pause_for_rollback_journal_memory_or_severe_io(self):
        with patch.object(app.time,"sleep") as sleep:
            self.signal(11,0)
            with self.assertRaises(app.Deferred):
                self.scan()
            self.wal()
            for io,mem in ((11,2),(15,0),(58.77,0)):
                self.signal(io,mem)
                with self.assertRaises(app.Deferred):
                    self.scan()
            sleep.assert_not_called()

    def test_no_large_read_or_cooldown_when_admission_fails(self):
        with patch.dict(os.environ, V_USAGE_GUARDED_SCAN="1"), patch.object(app, "Pressure", return_value=self.guard), \
                patch.object(sys,"argv",["collect","--out",str(self.path)]), patch.object(app,"run") as run, \
                patch.object(app.time,"sleep", side_effect=lambda _:self.signal(45,0)):
            self.assertEqual(app.main(),75)
            (self.path/"io").unlink()
            self.assertEqual(app.main(),75)
            self.assertFalse((self.path/"collect-retry.json").exists())
            run.assert_not_called()

    def test_backoff_after_mid_scan_abort(self):
        with patch.dict(os.environ,V_USAGE_GUARDED_SCAN="1"), patch.object(app,"Pressure",return_value=self.guard), \
                patch.object(sys,"argv",["collect","--out",str(self.path)]), patch.object(app.time,"sleep"), \
                patch.object(app.time,"time", side_effect=[10000,10300,10900]), \
                patch.object(app,"run",side_effect=[app.Deferred("io"),{}]) as run:
            self.assertEqual([app.main() for _ in range(3)], [75,75,0])
            self.assertEqual(run.call_count,2)
            self.assertFalse((self.path/"collect-retry.json").exists())

    def test_three_round_sequence_with_simulated_admission_signals(self):
        # Counterfactual pre-start signals, NOT observed pre-start production PSI.
        samples = [(58.77, 0), (45, 0), (0.07, 0)]
        with patch.dict(os.environ, V_USAGE_GUARDED_SCAN="1"), patch.object(app,"Pressure",return_value=self.guard), \
                patch.object(sys,"argv",["collect","--out",str(self.path)]), patch.object(app.time,"sleep"), \
                patch.object(app,"run", return_value={}) as run:
            rc = []
            for values in samples:
                self.signal(*values)
                rc.append(app.main())
            self.assertEqual(rc, [75,75,0])
            self.assertEqual(run.call_count, 1)

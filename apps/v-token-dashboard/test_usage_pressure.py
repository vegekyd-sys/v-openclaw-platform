import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import collect
import local_snapshot as app
from test_incremental import Fixture


class PressureTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.out = Path(tmp.name)
        self.root = self.out / "source"
        self.fx = Fixture(self.root)
        self.addCleanup(self.fx.db.close)
        self.guard = app.Pressure(self.out)

    def test_entry(self):
        (self.out / "io").write_text("some avg10=90\nfull avg10=45.40 avg60=5")
        with patch.dict(os.environ, V_USAGE_PSI_GUARD="1"), patch.object(app, "Pressure", return_value=self.guard), \
                patch.object(sys, "argv", ["collect", "--root", str(self.root), "--out", str(self.out)]), \
                patch.object(app, "run") as run:
            self.assertEqual(app.main(), 75)
            run.assert_not_called()
        self.assertIsNone(collect.checkpoint.get())

    def test_mid_scan_and_retry(self):
        app.run(self.root, self.out, now=60)
        before = {p: p.read_bytes() for p in self.out.glob("*") if p.is_file() and p.name != "full-attempt.json"}
        self.fx.emit("sid", 5, "assistant", {}, usage=dict(input=99))
        self.assertEqual(self.guard(), None)
        (self.out / "memory").write_text("full avg10=9.14")
        self.guard.next_check = 0
        token = collect.checkpoint.set(self.guard)
        try:
            with self.assertRaises(app.Deferred):
                app.run(self.root, self.out, now=60)
        finally:
            collect.checkpoint.reset(token)
        self.assertEqual(before, {p: p.read_bytes() for p in before})
        self.assertEqual(app.run(self.root, self.out, now=60)["mode"], "incremental")
        self.assertNotEqual(before[self.out / "snapshot.gz"], (self.out / "snapshot.gz").read_bytes())

    def test_sqlite_interrupt(self):
        (self.out / "io").write_text("full avg10=10")
        token = collect.checkpoint.set(self.guard)
        try:
            with self.assertRaises(app.Deferred), collect.database(next(self.root.rglob("*.sqlite"))) as db:
                db.execute("WITH RECURSIVE x(n) AS (VALUES(0) UNION ALL SELECT n+1 FROM x WHERE n<50000) SELECT sum(n) FROM x")
        finally:
            collect.checkpoint.reset(token)

    def test_unchanged_cache(self):
        for _ in range(2):
            app.run(self.root, self.out, now=60)
        path = self.out / "cache.pickle"
        with path.open("rb") as old:
            app.run(self.root, self.out, now=60)
            self.assertEqual(os.fstat(old.fileno()).st_ino, path.stat().st_ino)

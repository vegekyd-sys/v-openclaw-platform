import gzip
import io
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import freshness
import local_snapshot as app


class RetryClock(unittest.TestCase):
    @patch("freshness.fetch")
    def test_independent_probe_and_collection_clocks(self, fetch):
        # Seconds since 16:55:09. HTTP check uses its own clock, independent
        # of the collect timer. Advance only simulated time, never sleep.
        end = 10000
        def public(url, method):
            if method == "GET":
                return io.BytesIO(gzip.compress(json.dumps(dict(
                    end=end, version=f"{end}-1234567890abcdef")).encode()))
            head = io.BytesIO()
            head.status, head.headers = 200, {"Content-Length": "123"}
            return head
        fetch.side_effect = public
        with tempfile.TemporaryDirectory() as tmp:
            retry = Path(tmp) / "collect-retry.json"
            errors, attempts = [], []
            for minute in range(0, 136, 5):
                now = 10000 + 2691 + minute * 60
                try:
                    freshness.check("usage.example.com", 2700, now=now)
                except ValueError as exc:
                    self.assertIn("stale", str(exc))
                    errors.append(minute)
                self.assertEqual(fetch.call_args_list[-1].args[1], "HEAD" if minute == 0 else "GET")
                if minute % 15 == 0 and minute:
                    try:
                        app.reserve_attempt(retry, now)
                    except app.Deferred:
                        continue
                    attempts.append(minute)
            self.assertEqual(errors, list(range(5, 136, 5)))
            self.assertEqual(attempts, [15, 30, 60, 120])
            end = now
            self.assertEqual(freshness.check("usage.example.com", 2700, now=now+300)["age"], 300)

    def test_interruption_cooldown_success_and_clock_rollback(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, V_USAGE_RETRY_BACKOFF="1",
                V_USAGE_PSI_GUARD="0"), patch.object(sys, "argv", ["collect", "--out", tmp]), \
                patch.object(app, "run", side_effect=[RuntimeError(), {}, {}]) as run, \
                patch.object(app.time, "time", side_effect=[10000, 10899, 10900, 10901]):
            path = Path(tmp) / "collect-retry.json"
            with self.assertRaises(RuntimeError):
                app.main()
            self.assertEqual(app.main(), 75)
            self.assertEqual(run.call_count, 1)
            self.assertEqual(app.main(), 0)
            self.assertFalse(path.exists())
            app.reserve_attempt(path, 20000)
            self.assertEqual(app.main(), 0)
            self.assertFalse(path.exists())

    def test_only_committed_disk_deferrals_return_to_normal_timer(self):
        for progress, reason, expected in [(True, app.DiskPressure('io'), 1),
                                            (True, app.ProgressTimeout('time'), 1),
                                            (False, app.DiskPressure('io'), 3),
                                            (True, app.Deferred('memory'), 3)]:
            def interrupt(*args, **kw):
                app.checkpoint.get().saved_progress = progress
                raise reason
            with tempfile.TemporaryDirectory() as tmp, patch.object(app.Pressure, 'admit'), \
                    patch.object(app, 'run', interrupt), patch.object(app.time, 'time', return_value=10000), \
                    patch.object(sys, 'argv', ['collect', '--out', tmp, '--guarded-incremental']):
                retry = Path(tmp)/'collect-retry.json'
                retry.write_text(json.dumps(dict(at=5000, failures=3)))
                self.assertEqual(app.main(), 75)
                self.assertEqual(json.loads(retry.read_text()), dict(at=10000, failures=expected))

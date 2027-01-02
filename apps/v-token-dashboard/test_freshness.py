import gzip
import io
import json
import unittest
from unittest.mock import patch
from urllib.error import HTTPError

from freshness import check
from test_install import IDS, install, options


class FreshnessTest(unittest.TestCase):
    def home(self, version="10000-1234567890abcdef"):
        return io.BytesIO(gzip.compress(json.dumps(dict(end=10000, version=version)).encode()))

    @patch("freshness.fetch")
    def test_uses_public_cutoff_and_checks_versioned_detail(self, fetch):
        head = io.BytesIO()
        head.status, head.headers = 200, {"Content-Length": "123"}
        fetch.side_effect = [self.home(), head]
        self.assertEqual(check("usage.example.com", 2700, 12700)["age"], 2700)
        fetch.assert_called_with("https://usage.example.com/usage/datasets/10000-1234567890abcdef.gz", "HEAD")

    @patch("freshness.fetch")
    def test_rejects_stale_invalid_or_missing(self, fetch):
        fetch.side_effect = [self.home(), self.home("10000-../.."), self.home(), io.BytesIO(b"bad"),
                             self.home(), HTTPError("", 404, "", {}, None)]
        for now in [12701, 10001, 9000, 10001, 10001]:
            with self.assertRaises((ValueError, OSError)):
                check("usage.example.com", 2700, now)

    @patch("freshness.fetch")
    def test_first_stale_probe_after_165509(self, fetch):
        # 17:40:00, 17:40:09, 17:40:10, 17:45:01 relative to the last cutoff.
        for age in (2691, 2700, 2701, 2992):
            head = io.BytesIO()
            head.status, head.headers = 200, {"Content-Length": "123"}
            fetch.side_effect = [self.home(), head]
            if age <= 2700:
                self.assertEqual(check("usage.example.com", 2700, 10000 + age)["age"], age)
            else:
                with self.assertRaisesRegex(ValueError, "stale"):
                    check("usage.example.com", 2700, 10000 + age)
        # A transport error can fail the probe even before the age threshold.
        fetch.side_effect = TimeoutError()
        with self.assertRaises(TimeoutError):
            check("usage.example.com", 2700, 10001)

    def test_opt_in_is_unprivileged_and_uses_existing_scheduler(self):
        files = install.units(options(check_host="usage.example.com", no_deploy=True), IDS)
        probe = files["v-usage-freshness.service"]
        self.assertNotIn("OnFailure=", probe)
        self.assertNotIn("v-usage-publish.service", probe)
        self.assertNotIn("v-usage-collect.service", probe)
        self.assertIn("OnUnitInactiveSec=15min", files["v-usage.timer"])
        self.assertIn("Unit=v-usage-publish.service", files["v-usage.timer"])
        self.assertIn("Wants=v-usage-collect.service", files["v-usage-publish.service"])
        self.assertIn("Wants=v-usage.timer", probe)
        self.assertIn("DynamicUser=yes", probe)
        self.assertNotIn("Environment", probe)
        self.assertIn("usage.example.com 2700", probe)
        self.assertIn("OnCalendar=*:0/5", files["v-usage-freshness.timer"])
        with self.assertRaises(SystemExit):
            install.units(options(check_host="usage.example.com", access="access"), IDS)

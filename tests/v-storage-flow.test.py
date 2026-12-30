#!/usr/bin/env python3
"""The flow monitor must stay quiet while hot data keeps draining and cost is in budget,
and speak up when the system disk is filling, the data disk will hit its cap, a mover
stops, a category that should drain keeps growing, cost goes over budget, or autogrow
goes silent."""
import importlib.util
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "scripts", "v-storage"))
spec = importlib.util.spec_from_file_location("flow", os.path.join(HERE, "..", "scripts", "v-storage", "flow.py"))
f = importlib.util.module_from_spec(spec)
spec.loader.exec_module(f)

GB, DAY = f.GB, f.DAY
NOW = 1795800000
P = f.load_policy.__wrapped__() if hasattr(f.load_policy, "__wrapped__") else json.loads(json.dumps(f.DEFAULTS))


def rec(day, t0_used, t1_used=300 * GB, cats=None, t2=None):
    return {"at": NOW - day * DAY, "t0": {"size": 570 * GB, "used": t0_used, "free": 570 * GB - t0_used},
            "t1": {"size": 420 * GB, "used": t1_used, "free": 420 * GB - t1_used},
            "t2": t2, "cats": cats or {}}


AUTOGROW = {"at": NOW - 60, "sizeGiB": 600, "capGiB": 1200, "perGiBMonthCNY": 0.35}


class Flow(unittest.TestCase):
    def keys(self, history, current, autogrow=AUTOGROW, policy=P, movers=None):
        cost = f.monthly_cost(current, autogrow, policy)
        return [k for k, _ in f.problems(current, history, autogrow, policy, NOW, cost, movers or {})]

    def test_quiet_when_flat(self):
        hist = [rec(d, 400 * GB) for d in range(7, 0, -1)]
        self.assertEqual(self.keys(hist, rec(0, 400 * GB)), [])

    def test_system_disk_filling(self):
        hist = [rec(d, (400 + (7 - d) * 10) * GB, cats={"agents": (100 + (7 - d) * 8) * GB}) for d in range(7, 0, -1)]
        cur = rec(0, 470 * GB, cats={"agents": 156 * GB})
        found = dict(f.problems(cur, hist, AUTOGROW, P, NOW, f.monthly_cost(cur, AUTOGROW, P), {}))
        self.assertIn("t0-full", found)
        self.assertIn("agents", found["t0-full"])

    def test_data_disk_heading_for_cap(self):
        hist = [rec(d, 400 * GB, t1_used=(1000 + (7 - d) * 30) * GB) for d in range(7, 0, -1)]
        self.assertIn("t1-cap", self.keys(hist, rec(0, 400 * GB, t1_used=1210 * GB)))

    def test_autogrow_silent_or_broken(self):
        cur = rec(0, 400 * GB)
        self.assertIn("autogrow-silent", self.keys([], cur, autogrow=None))
        self.assertIn("autogrow-silent", self.keys([], cur, autogrow=dict(AUTOGROW, at=NOW - 3600)))
        self.assertIn("autogrow-broken", self.keys([], cur, autogrow=dict(AUTOGROW, paused=True)))

    def test_stale_mover_and_undrained_category(self):
        policy = dict(P, movers={"v-archive": {"unit": "v-archive.service"}}, drain={"output-alt": "v-archive"})
        hist = [rec(d, 400 * GB, cats={"output-alt": (50 + (14 - d) * 2) * GB}) for d in range(14, 0, -1)]
        cur = rec(0, 400 * GB, cats={"output-alt": 78 * GB})
        keys = self.keys(hist, cur, policy=policy, movers={"v-archive": NOW - 3 * DAY})
        self.assertIn("mover-v-archive", keys)
        self.assertIn("drain-output-alt", keys)
        self.assertNotIn("mover-v-archive", self.keys(hist, cur, policy=policy, movers={"v-archive": NOW - 3600}))

    def test_cost_and_budget(self):
        cur = rec(0, 400 * GB, t2={"ARCHIVE": 1000 * GB, "STANDARD": 100 * GB})
        cost = f.monthly_cost(cur, AUTOGROW, P, image_count=7)
        self.assertEqual(cost["disk"], 210.0)
        self.assertEqual(cost["cos"], 45.0)
        self.assertEqual(cost["images"], 14.4)
        self.assertNotIn("budget", self.keys([], cur))
        self.assertIn("budget", self.keys([], cur, autogrow=dict(AUTOGROW, sizeGiB=1200)))

    def test_work_archive_receipts_count_only_moved(self):
        with tempfile.TemporaryDirectory() as tmp:
            Path(tmp, "work-archive-20261127.tsv").write_text(
                "path\tbytes\tfiles\tnewest_mtime\tdest\tresult\n/a\t100\t1\t0\t/x\tmoved\n/b\t50\t1\t0\t/y\tskipped\n")
            Path(tmp, "work-archive-20261123.tsv").write_text("name\tbytes\tfiles\tnewest_mtime\tdest\nc\t7\t1\t0\t/z\n")
            with mock.patch.object(f, "WORK_ARCHIVE_RECEIPTS", Path(tmp)), \
                    mock.patch.object(f, "ARCHIVE_RECEIPTS", Path(tmp, "none")), \
                    mock.patch.object(f, "GOVERNANCE_DELETIONS", Path(tmp, "none")):
                self.assertEqual(f.receipts_since(0), {"T0->T1": 107})

    def test_summary_mentions_every_tier(self):
        cur = rec(0, 400 * GB)
        with mock.patch.object(f, "receipts_since", return_value={}):
            text = f.summary(cur, [rec(1, 395 * GB)], AUTOGROW, f.monthly_cost(cur, AUTOGROW, P), P, NOW)
        for word in ("T0", "T1", "T2", "月成本"):
            self.assertIn(word, text)


MOUNTINFO = """\
24 1 252:2 / / rw,relatime shared:1 - ext4 /dev/vda2 rw
50 24 252:16 / /srv/openclaw-data/disk1 rw,relatime shared:30 - ext4 /dev/vdb rw
51 24 252:16 /openclaw/nightshift-instances /home/openclaw/.openclaw/nightshift/instances rw,relatime shared:30 - ext4 /dev/vdb rw
52 24 252:16 /openclaw/t0/output-alt /srv/openclaw-data/output-alt rw,relatime shared:30 - ext4 /dev/vdb rw
53 24 252:16 /openclaw/t0/ws\\040tmp /home/openclaw/w\\040s/tmp rw,relatime shared:30 - ext4 /dev/vdb rw
60 24 0:55 / /lhcos-data rw - fuse.cosfs cosfs rw
"""


class BindOutlook(unittest.TestCase):
    def setUp(self):
        self.now = f.datetime.datetime(2026, 12, 30, 12, tzinfo=f.TZ).timestamp()
        self.root = str(f.CAT_PATHS["codex-rollout-yesterday"])
        self.cat = {"root": self.root, "action": "bind-t1", "group": "month-dir",
                    "min_age_days": 3, "min_bytes": GB}
        self.policy = dict(P, archive={"categories": [self.cat], "cool_hours": 24})
        self.rows = [
            {"at": self.now - age * DAY,
             "cats": {"codex-rollout-yesterday": 2 * f.GIB},
             "t0": {"used": (500 - age * 10) * f.GIB, "free": 18 * f.GIB},
             "t1": {"used": (950 - age * 35) * f.GIB, "free": 178 * f.GIB},
             "binds": [{"path": self.root + "/2026/11"}]}
            for age in range(29, -1, -1)]
        self.auto = dict(AUTOGROW, at=self.now, sizeGiB=1200, action="at cap")

    def outlook(self):
        return "\n".join(f.bind_outlook(self.rows, self.policy, self.now))

    def test_december_gap_with_retry_and_previous_month_bound(self):
        self.rows.insert(-1, self.rows[-1].copy())
        with mock.patch.object(f, "du_bytes", side_effect=AssertionError("extra scan")), \
                mock.patch.object(f, "receipts_since", return_value={}):
            text = f.summary(self.rows[-1], self.rows[:-1], self.auto, {"total": 0, "disk": 0, "cos": 0,
                             "images": 0, "backup": 0}, self.policy, self.now)
        self.assertIn("2027-01-04", text)
        self.assertIn("29 天历史样本合计 58.0 GiB", text)
        self.assertIn("还缺 37.0 GiB", text)  # T0: 5.5 days x 10 minus 18 free
        self.assertIn("还缺 95.5 GiB", text)  # T1: 4.5 x 35 + 2 x 58 minus 178
        self.assertIn("切换不腾空间", text)
        self.assertNotIn("Codex 2026-11", text)

    def test_missing_archive_does_not_break_disk_report(self):
        with mock.patch.dict(sys.modules, {"archive": None}), mock.patch.object(f, "receipts_since", return_value={}):
            text = f.summary(self.rows[-1], self.rows[:-1], self.auto, {"total": 0, "disk": 0, "cos": 0,
                             "images": 0, "backup": 0}, self.policy, self.now)
        self.assertIn("系统盘", text)
        self.assertIn("迁移估算不可用", text)

    def test_real_policy_loader_and_no_forecast_without_month_rule(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "policy.json"
            with mock.patch.object(f, "POLICY_PATH", path):
                path.write_text(json.dumps({"archive": self.policy["archive"]}))
                self.assertEqual(f.bind_outlook(self.rows, f.load_policy(), self.now)[0],
                                 self.outlook().splitlines()[0])
                path.write_text("{}")
                self.assertEqual(f.bind_outlook(self.rows, f.load_policy(), self.now), [])

    def test_partial_history_and_policy_changes(self):
        self.rows[-2]["cats"]["codex-rollout-yesterday"] = None
        self.cat["min_age_days"] = 1
        self.policy["archive"]["cool_hours"] = 48
        text = self.outlook()
        self.assertIn("28 天历史样本合计 56.0 GiB", text)
        self.assertIn("2027-01-02", text)
        self.assertIn("还缺 27.0 GiB", text)
        self.assertIn("48 小时", text)
        self.cat["min_bytes"] = 100 * f.GIB
        self.assertEqual(self.outlook(), "")

    def test_month_or_day_mount_and_missing_disk(self):
        cur = self.rows[-1]
        cur["binds"].append({"path": self.root + "/2026/12/01"})
        self.assertIn("整月迁移会被拒绝", self.outlook())
        cur["binds"][-1]["path"] = self.root + "/2026/12"
        self.assertEqual(self.outlook(), "")
        cur["binds"].pop()
        cur["mountInfoUnavailable"] = True
        self.assertEqual(self.outlook(), "")
        cur["mountInfoUnavailable"] = False
        cur["t1"] = None
        self.assertEqual(self.outlook(), "")

    def test_cap_uses_available_not_raw_device_minus_used(self):
        def alarm():
            return dict(f.problems(self.rows[-1], self.rows[:-1], self.auto, self.policy,
                                   self.now, {"total": 0}, {})).get("t1-cap", "")
        self.policy["t1_cap_days"] = 6
        self.assertIn("5.1 天", alarm())  # 178 / 35, not (1200 - 950) / 35
        self.assertIn("已到自动扩容上限", alarm())
        self.auto["sizeGiB"] = 1050
        for action in ("needs approval", "backing off", "order failed"):
            self.auto["action"] = action
            self.assertIn("只计当前可用量", alarm())
        self.auto["action"] = "ok"
        self.assertEqual(alarm(), "")
        self.auto["paused"] = True
        self.assertIn("只计当前可用量", alarm())
        self.auto["paused"] = False
        self.auto["at"] -= 3600
        self.assertIn("只计当前可用量", alarm())
        self.rows[-1]["t1"]["free"] = 0
        self.assertIn("0.0 天", alarm())


class ByDisk(unittest.TestCase):
    def test_binds_from_mountinfo(self):
        b = f.t1_binds(MOUNTINFO, "/srv/openclaw-data/disk1")
        self.assertEqual([x["path"] for x in b], ["/home/openclaw/.openclaw/nightshift/instances",
                                                   "/srv/openclaw-data/output-alt", "/home/openclaw/w s/tmp"])
        self.assertEqual(b[1]["src"], "/openclaw/t0/output-alt")

    def test_tier_of_path(self):
        with tempfile.TemporaryDirectory() as tmp:
            binds = [{"path": tmp + "/a/inner"}]
            os.makedirs(tmp + "/a/inner")
            os.makedirs(tmp + "/b")
            dev = os.stat(tmp).st_dev
            self.assertEqual(f.tier_of_path(tmp + "/a", binds, root_dev=dev), "T0+T1")
            self.assertEqual(f.tier_of_path(tmp + "/b", binds, root_dev=dev), "T0")
            self.assertEqual(f.tier_of_path(tmp + "/b", binds, root_dev=dev + 1), "T1")
            self.assertIsNone(f.tier_of_path(tmp + "/missing", binds, root_dev=dev))

    def test_summary_separates_the_disks(self):
        cur = rec(0, 400 * GB, cats={"makaron-db": 57 * GB, "work": 83 * GB, "output-alt": 27 * GB,
                                     "nightshift": 219 * GB, "codex-rollout-yesterday": 2 * GB})
        cur["catTier"] = {"makaron-db": "T0", "work": "T0", "output-alt": "T1", "nightshift": "T0+T1",
                          "codex-rollout-yesterday": "T0"}
        cur["binds"] = [{"path": "/srv/openclaw-data/output-alt", "src": "/openclaw/t0/output-alt", "bytes": 27 * GB},
                        {"path": "/home/openclaw/makaron-openclaw/.openclaw-local/workspace/tmp", "bytes": 30 * GB},
                        {"path": "/home/openclaw/.openclaw/nightshift/instances", "bytes": None}]
        with mock.patch.object(f, "receipts_since", return_value={}):
            text = f.summary(cur, [], AUTOGROW, f.monthly_cost(cur, AUTOGROW, P), P, NOW)
        self.assertIn("系统盘上：work 83 GB、makaron-db 57 GB", text)
        self.assertIn("数据盘上：output-alt 27 GB", text)
        self.assertIn("跨两块盘", text)
        self.assertIn("workspace/tmp 30 GB", text)
        self.assertIn("~/.openclaw/nightshift/instances ?", text)

    def test_system_disk_alert_names_only_system_disk_growers(self):
        hist = [rec(d, (400 + 10 * (7 - d)) * GB, cats={"work": (80 + 3 * (7 - d)) * GB,
                                                         "output-alt": (20 + 5 * (7 - d)) * GB}) for d in range(7, 0, -1)]
        cur = rec(0, 470 * GB, cats={"work": 101 * GB, "output-alt": 55 * GB})
        cur["catTier"] = {"work": "T0", "output-alt": "T1"}
        msg = dict(f.problems(cur, hist, AUTOGROW, P, NOW, f.monthly_cost(cur, AUTOGROW, P), {}))["t0-full"]
        self.assertIn("work", msg)
        self.assertNotIn("output-alt", msg)


if __name__ == "__main__":
    unittest.main()

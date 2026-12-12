#!/usr/bin/env python3
"""backup.py pure parts: the COS key reaches restic only through its environment, the
repository URL and excludes are what the plan says, retention never prunes outside the
weekly window, the restore probe only compares files that predate the snapshot, and a
bind-moved path (workspace/work) is found under the data-disk source.

The restic round trip itself (backup, dump, restore) is covered by
tests/v-data-backup.integration.sh against a local repository when restic is installed."""
import importlib.util
import json
import os
import random
import tempfile
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("backup", os.path.join(HERE, "..", "scripts", "v-storage", "backup.py"))
B = importlib.util.module_from_spec(spec)
spec.loader.exec_module(B)

with open(os.path.join(HERE, "..", "scripts", "v-storage", "policy.json")) as f:
    REPO_POLICY = json.load(f)


def policy(**kw):
    p = dict(B.DEFAULTS)
    p.update(REPO_POLICY["backup"])
    p["bucket"] = "v-archive-123"
    p.update(kw)
    return p


class Env(unittest.TestCase):
    def test_key_goes_to_env_only_and_nothing_else_leaks(self):
        environ = {"TENCENTCLOUD_SECRET_ID": "AKID-x", "TENCENTCLOUD_SECRET_KEY": "sk-y", "PATH": "/usr/bin",
                   "FEISHU_APP_SECRET": "z", "OPENAI_API_KEY": "w"}
        env = B.restic_env(policy(), environ)
        self.assertEqual(env["AWS_ACCESS_KEY_ID"], "AKID-x")
        self.assertEqual(env["AWS_SECRET_ACCESS_KEY"], "sk-y")
        self.assertNotIn("FEISHU_APP_SECRET", env)
        self.assertNotIn("OPENAI_API_KEY", env)
        argv = B.common_opts(policy()) + B.backup_args(policy(), "v-data") + B.forget_args(policy(), True)
        self.assertFalse([a for a in argv if "sk-y" in a or "AKID" in a], "no secret on a command line")

    def test_repository_is_the_archive_bucket_backup_prefix_on_the_internal_endpoint(self):
        p = policy()
        self.assertEqual(B.repo_url(p), "s3:https://cos.ap-singapore.myqcloud.com/v-archive-123/backup/v-data")
        self.assertFalse(B.repo_url(p).split("/", 4)[-1].startswith("archive/"),
                         "must stay outside the archive/ lifecycle rule (archive tiers are slow to read)")
        self.assertIn("s3.bucket-lookup=dns", B.common_opts(p))

    def test_no_bucket_is_an_error_not_a_default(self):
        with self.assertRaises(RuntimeError):
            B.repo_url(policy(bucket=""))


class Args(unittest.TestCase):
    def test_backup_skips_scratch_and_caches_and_stays_on_one_disk(self):
        args = B.backup_args(policy(), "v-data")
        self.assertIn("--one-file-system", args)
        ex = [args[i + 1] for i, a in enumerate(args) if a == "--exclude"]
        for must in ("/srv/openclaw-data/disk1/openclaw/t0/workspace-tmp", "/srv/openclaw-data/disk1/openclaw/t0/huggingface",
                     "/srv/openclaw-data/disk1/lost+found", policy()["cache_dir"]):
            self.assertIn(must, ex)
        self.assertNotIn("/srv/openclaw-data/disk1/openclaw/t0/work", ex)
        self.assertEqual(args[1], "/srv/openclaw-data/disk1")

    def test_forget_prunes_only_when_asked(self):
        self.assertNotIn("--prune", B.forget_args(policy(), False))
        a = B.forget_args(policy(), True)
        self.assertIn("--prune", a)
        self.assertEqual(a[a.index("--keep-daily") + 1], "7")
        self.assertEqual(a[a.index("--keep-weekly") + 1], "4")
        self.assertIn("v-data", a)  # only our snapshots

    def test_limits_are_in_kib(self):
        o = B.common_opts(policy(limit_upload_mb_s=40))
        self.assertEqual(o[o.index("--limit-upload") + 1], str(40 * 1024))

    def test_excluded_matches_whole_components(self):
        p = policy(exclude=["/d/tmp"], cache_dir="/d/.c")
        self.assertTrue(B.excluded("/d/tmp", p))
        self.assertTrue(B.excluded("/d/tmp/x", p))
        self.assertTrue(B.excluded("/d/.c/y", p))
        self.assertFalse(B.excluded("/d/tmpfoo", p))


class Summary(unittest.TestCase):
    def test_reads_the_final_summary_line(self):
        out = "\n".join([json.dumps({"message_type": "status", "percent_done": 0.5}),
                         "not json", json.dumps({"message_type": "summary", "snapshot_id": "abcd1234", "data_added": 5})])
        self.assertEqual(B.summary_of(out)["snapshot_id"], "abcd1234")
        self.assertIsNone(B.summary_of("garbage"))

    def test_snapshot_time_with_nanoseconds(self):
        t = B.snapshot_ts({"time": "2026-12-11T00:40:03.123456789+08:00"})
        self.assertAlmostEqual(t, 1796920803.123456, places=3)
        self.assertAlmostEqual(B.snapshot_ts({"time": "2026-12-10T16:40:03.5Z"}), 1796920803.5, places=3)


class SourcePath(unittest.TestCase):
    MI = "\n".join([
        "29 1 252:2 / / rw - ext4 /dev/vda2 rw",
        "40 29 253:16 / /srv/openclaw-data/disk1 rw - ext4 /dev/vdb rw",
        "41 29 253:16 /openclaw/t0/work /home/openclaw/ws/work rw - ext4 /dev/vdb rw",
        "42 29 253:16 /openclaw/t0/workspace-tmp /home/openclaw/ws/tmp rw - ext4 /dev/vdb rw",
        "43 29 252:2 /x /home/openclaw/other rw - ext4 /dev/vda2 rw",
    ])

    def test_bind_moved_path_maps_into_the_source(self):
        f = B.source_path("/home/openclaw/ws/work/proj/a.mp4", "/srv/openclaw-data/disk1", self.MI)
        self.assertEqual(f, "/srv/openclaw-data/disk1/openclaw/t0/work/proj/a.mp4")
        self.assertEqual(B.source_path("/home/openclaw/ws/work", "/srv/openclaw-data/disk1", self.MI),
                         "/srv/openclaw-data/disk1/openclaw/t0/work")

    def test_source_paths_pass_through_and_system_disk_paths_are_refused(self):
        self.assertEqual(B.source_path("/srv/openclaw-data/disk1/work-archive/x", "/srv/openclaw-data/disk1", self.MI),
                         "/srv/openclaw-data/disk1/work-archive/x")
        self.assertIsNone(B.source_path("/home/openclaw/other/y", "/srv/openclaw-data/disk1", self.MI))
        self.assertIsNone(B.source_path("/home/openclaw/ws/workfoo", "/srv/openclaw-data/disk1", self.MI))


class Probe(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp()
        self.old = time.time() - 7200
        for i in range(6):
            sub = os.path.join(self.d, "p%d" % i, "deep")
            os.makedirs(sub)
            for name in ("old.bin", "new.bin"):
                path = os.path.join(sub, name)
                with open(path, "wb") as f:
                    f.write(os.urandom(100))
            os.utime(os.path.join(sub, "old.bin"), (self.old, self.old))
        os.makedirs(os.path.join(self.d, "tmp"))
        with open(os.path.join(self.d, "tmp", "skip.bin"), "wb") as f:
            f.write(b"x")
        os.symlink("/etc/passwd", os.path.join(self.d, "p0", "link"))

    def test_picks_only_unchanged_files_from_before_the_snapshot(self):
        # ctime cannot be set back, so the snapshot is "now"; new.bin are touched after it.
        snap = time.time() + 120
        later = snap + 600
        for i in range(6):
            p = os.path.join(self.d, "p%d" % i, "deep", "new.bin")
            os.utime(p, (later, later))
        p = policy(exclude=[os.path.join(self.d, "tmp")], cache_dir=os.path.join(self.d, ".c"), probe_files=3)
        got = B.pick_probe_files([self.d], snap, p, random.Random(1))
        self.assertEqual(len(got), 3)
        for g in got:
            self.assertTrue(g.endswith("old.bin"), g)

    def test_nothing_comparable_returns_empty(self):
        p = policy(exclude=[], cache_dir=os.path.join(self.d, ".c"))
        self.assertEqual(B.pick_probe_files([self.d], 0, p, random.Random(1)), [])


if __name__ == "__main__":
    unittest.main()

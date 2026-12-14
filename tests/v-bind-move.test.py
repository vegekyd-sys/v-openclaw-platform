#!/usr/bin/env python3
"""bind_move.py pure parts: fstab entries are added once and removed exactly, rsync
itemize output is read the right way, mountinfo escapes are undone. The mount, rename and
rollback path itself is covered by tests/v-bind-move.integration.sh (needs root)."""
import importlib.util
import os
import sys
import json
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
POLICY = os.path.join(HERE, "..", "scripts", "v-storage", "policy.json")
spec = importlib.util.spec_from_file_location("bind_move", os.path.join(HERE, "..", "scripts", "v-storage", "bind_move.py"))
B = importlib.util.module_from_spec(spec)
spec.loader.exec_module(B)


class Fstab(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp()
        B.FSTAB = Path(self.d, "fstab")
        B.STATE_DIR = Path(self.d, "state")
        B.STATE_DIR.mkdir()
        self.orig = "UUID=a / ext4 defaults 0 1\n/swapfile none swap sw 0 0\n"
        B.FSTAB.write_text(self.orig)
        self.item = {"name": "output-alt", "path": "/srv/openclaw-data/output-alt",
                     "dest": "/srv/openclaw-data/disk1/openclaw/t0/output-alt"}

    def test_add_once_and_remove_exactly(self):
        B.fstab_add(self.item)
        B.fstab_add(self.item)
        lines = B.FSTAB.read_text().splitlines()
        self.assertEqual(lines.count(B.fstab_line(self.item)), 1)
        self.assertIn("# v-bind-move:output-alt", lines)
        self.assertEqual(lines[:2], self.orig.splitlines())
        self.assertTrue(list(B.STATE_DIR.glob("fstab.output-alt.*")), "backup of fstab before the change")
        B.fstab_remove(self.item)
        self.assertEqual(B.FSTAB.read_text(), self.orig)

    def test_entry_is_a_bind_that_waits_for_the_data_disk_and_never_blocks_boot(self):
        f = B.fstab_line(self.item).split()
        self.assertEqual(f[:3], [self.item["dest"], self.item["path"], "none"])
        opts = f[3].split(",")
        self.assertIn("bind", opts)
        self.assertIn("nofail", opts)
        self.assertIn("x-systemd.requires-mounts-for=/srv/openclaw-data/disk1", opts)
        self.assertEqual(len(f), 6, "no inline comment: fstab has none")

    def test_remove_leaves_other_items(self):
        other = dict(self.item, name="huggingface", path="/home/openclaw/.cache/huggingface",
                     dest="/srv/openclaw-data/disk1/openclaw/t0/huggingface")
        B.fstab_add(self.item)
        B.fstab_add(other)
        B.fstab_remove(self.item)
        text = B.FSTAB.read_text()
        self.assertIn(B.fstab_line(other), text)
        self.assertNotIn(B.fstab_line(self.item), text)


class Itemize(unittest.TestCase):
    def test_reads_rsync_itemize(self):
        lines = [
            ">f+++++++++ new-in-original",      # missing from the copy
            ">f.st...... changed",              # content differs
            ">f..t...... time-only",            # ignored
            ">f...p..... perms-only",           # ignored
            ".d..t...... dir/",                 # ignored
            "cd+++++++++ missing-dir/",
            "cL+++++++++ link -> x",
            "hf+++++++++ hard => a",
        ]
        self.assertEqual(B.significant_changes(lines),
                         [lines[0], lines[1], lines[5], lines[6], lines[7]])


class Mountinfo(unittest.TestCase):
    def test_unoctal(self):
        self.assertEqual(B.unoctal(r"/a\040b\011c\134d"), "/a b\tc\\d")
        self.assertEqual(B.unoctal("/中文/x"), "/中文/x")


# The ten bind entries the 2026-12-14 batch wrote by hand into V's /etc/fstab (read from V
# at 20:5x CST that night). adopt only marks entries; it refuses unless the policy produces
# these exact lines, so the policy items must reproduce them byte for byte.
V_FSTAB_20261214 = """\
/srv/openclaw-data/disk1/openclaw/t0/codex-sessions-2026-09 /home/openclaw/.openclaw/agents/makaron/agent/codex-home/sessions/2026/09 none bind,nofail,x-systemd.requires-mounts-for=/srv/openclaw-data/disk1 0 0
/srv/openclaw-data/disk1/openclaw/t0/codex-sessions-2026-10 /home/openclaw/.openclaw/agents/makaron/agent/codex-home/sessions/2026/10 none bind,nofail,x-systemd.requires-mounts-for=/srv/openclaw-data/disk1 0 0
/srv/openclaw-data/disk1/openclaw/t0/codex-sessions-2026-11 /home/openclaw/.openclaw/agents/makaron/agent/codex-home/sessions/2026/11 none bind,nofail,x-systemd.requires-mounts-for=/srv/openclaw-data/disk1 0 0
/srv/openclaw-data/disk1/openclaw/t0/rootmove/srv_openclaw-data_disk_openclaw-storage_media /srv/openclaw-data/disk/openclaw-storage/media none bind,nofail,x-systemd.requires-mounts-for=/srv/openclaw-data/disk1 0 0
/srv/openclaw-data/disk1/openclaw/t0/rootmove/srv_openclaw-data_disk_openclaw-storage_cold-migrated /srv/openclaw-data/disk/openclaw-storage/cold-migrated none bind,nofail,x-systemd.requires-mounts-for=/srv/openclaw-data/disk1 0 0
/srv/openclaw-data/disk1/openclaw/t0/rootmove/home_openclaw_.makaron-ad-creator /home/openclaw/.makaron-ad-creator none bind,nofail,x-systemd.requires-mounts-for=/srv/openclaw-data/disk1 0 0
/srv/openclaw-data/disk1/openclaw/t0/rootmove/home_openclaw_ppt-master /home/openclaw/ppt-master none bind,nofail,x-systemd.requires-mounts-for=/srv/openclaw-data/disk1 0 0
/srv/openclaw-data/disk1/openclaw/t0/rootmove/srv_vlab-gpt-live /srv/vlab-gpt-live none bind,nofail,x-systemd.requires-mounts-for=/srv/openclaw-data/disk1 0 0
/srv/openclaw-data/disk1/openclaw/t0/rootmove/home_openclaw_.openclaw_memory /home/openclaw/.openclaw/memory none bind,nofail,x-systemd.requires-mounts-for=/srv/openclaw-data/disk1 0 0
/srv/openclaw-data/disk1/openclaw/t0/rootmove/home_openclaw_.openclaw_worktrees /home/openclaw/.openclaw/worktrees none bind,nofail,x-systemd.requires-mounts-for=/srv/openclaw-data/disk1 0 0
"""
BATCH_20261214 = ["codex-sessions-2026-09", "codex-sessions-2026-10", "codex-sessions-2026-11", "storage-media",
                  "storage-cold-migrated", "makaron-ad-creator", "ppt-master", "vlab-gpt-live", "openclaw-memory",
                  "openclaw-worktrees"]


class Tmp(unittest.TestCase):
    def setUp(self):
        self.d = Path(tempfile.mkdtemp())
        self.enterContext(mock.patch.object(B, "FSTAB", self.d / "fstab"))
        self.enterContext(mock.patch.object(B, "STATE_DIR", self.d / "state"))
        self.enterContext(mock.patch.object(B, "POLICY_PATH", Path(POLICY)))


class ShippedPolicy(Tmp):
    def test_policy_reproduces_the_hand_written_fstab_lines(self):
        _, items = B.load_binds()
        self.assertEqual([B.fstab_line(items[n]) for n in BATCH_20261214], V_FSTAB_20261214.splitlines())

    def test_dest_defaults_to_the_name_and_can_be_overridden(self):
        _, items = B.load_binds()
        self.assertEqual(items["huggingface"]["dest"], "/srv/openclaw-data/disk1/openclaw/t0/huggingface")
        self.assertEqual(items["ppt-master"]["dest"], "/srv/openclaw-data/disk1/openclaw/t0/rootmove/home_openclaw_ppt-master")
        self.assertEqual(items["vlab-gpt-live"]["user"], "vlab-gpt-live", "probe as the directory's owner")
        for i in items.values():
            self.assertEqual(i["trash_root"], "/var/lib/v-t0-trash")

    def test_items_moved_by_v_archive_come_from_the_state_file(self):
        B.save_state({"codex-sessions-2026-12": {"state": "live", "category": "codex-sessions",
                                                 "path": "/x/sessions/2026/12", "dest": "/d/t0/codex-sessions-2026-12"},
                      "huggingface": {"state": "live", "path": "/elsewhere", "dest": "/elsewhere-d"}})
        _, items = B.load_binds()
        self.assertEqual(items["codex-sessions-2026-12"]["path"], "/x/sessions/2026/12")
        self.assertEqual(items["codex-sessions-2026-12"]["trash_root"], "/var/lib/v-t0-trash")
        self.assertEqual(items["huggingface"]["path"], "/home/openclaw/.cache/huggingface", "policy wins")


class Adopt(Tmp):
    def setUp(self):
        super().setUp()
        _, items = B.load_binds()
        self.items = items
        self.head = "UUID=a / ext4 defaults 0 1\n# v-bind-move:huggingface\n" + B.fstab_line(items["huggingface"]) + "\n"
        B.FSTAB.write_text(self.head + V_FSTAB_20261214)
        self.under = {"entries": 0, "immutable": False}
        self.fixed = []

        def under(path, fix=False):
            if fix:
                self.fixed.append(path)
                self.under["immutable"] = True
            return self.under["entries"], self.under["immutable"]
        self.enterContext(mock.patch.object(B, "under_mount", side_effect=under))
        self.enterContext(mock.patch.object(B, "verify_mount", return_value=[]))
        self.enterContext(mock.patch.object(B.os.path, "ismount", return_value=True))
        self.enterContext(mock.patch.object(B, "dev_of", side_effect=lambda p: 2 if "disk1" in p else 1))

    def test_marks_each_entry_in_place_once(self):
        for n in BATCH_20261214:
            B.cmd_adopt(self.items[n])
        once = B.FSTAB.read_text()
        for n in BATCH_20261214:
            B.cmd_adopt(self.items[n])
        self.assertEqual(B.FSTAB.read_text(), once, "repeatable")
        lines = once.splitlines()
        self.assertEqual(len(lines), 3 + 20)
        for n in BATCH_20261214:
            i = lines.index(B.fstab_line(self.items[n]))
            self.assertEqual(lines[i - 1], "# v-bind-move:" + n)
            self.assertEqual(lines.count("# v-bind-move:" + n), 1)
            self.assertEqual(B.fstab_problems(self.items[n]), [])
        # removal by rollback finds both lines
        B.fstab_remove(self.items["ppt-master"])
        self.assertNotIn("ppt-master", B.FSTAB.read_text())
        self.assertIn("# v-bind-move:openclaw-memory", B.FSTAB.read_text())

    def test_records_live_without_a_trash_and_makes_the_mount_point_immutable(self):
        B.cmd_adopt(self.items["ppt-master"])
        rec = B.load_state()["ppt-master"]
        self.assertEqual(rec["state"], "live")
        self.assertEqual(rec["dest"], "/srv/openclaw-data/disk1/openclaw/t0/rootmove/home_openclaw_ppt-master")
        self.assertNotIn("trash", rec, "nothing to roll back to: the original was removed on 12-14")
        self.assertEqual(self.fixed, ["/home/openclaw/ppt-master"])
        self.assertTrue(list(B.STATE_DIR.glob("fstab.ppt-master.*")), "fstab backed up before the change")

    def test_refuses_without_the_exact_fstab_entry(self):
        B.FSTAB.write_text(self.head)
        with self.assertRaises(B.Abort):
            B.cmd_adopt(self.items["ppt-master"])
        self.assertEqual(B.FSTAB.read_text(), self.head, "adopt never writes an entry")
        self.assertEqual(B.load_state(), {})

    def test_refuses_when_data_is_hidden_under_the_mount(self):
        self.under["entries"] = 3
        with self.assertRaises(B.Abort):
            B.cmd_adopt(self.items["openclaw-memory"])
        self.assertNotIn("# v-bind-move:openclaw-memory", B.FSTAB.read_text())

    def test_refuses_an_unhealthy_mount(self):
        with mock.patch.object(B, "verify_mount", return_value=["not bind-mounted"]):
            with self.assertRaises(B.Abort):
                B.cmd_adopt(self.items["storage-media"])
        self.assertEqual(B.load_state(), {})

    def test_verify_after_adopt_checks_the_mount_and_the_marker(self):
        B.cmd_adopt(self.items["storage-media"])
        B.cmd_verify(self.items["storage-media"])  # no trash: mount-only, does not raise
        B.FSTAB.write_text(self.head + V_FSTAB_20261214)  # marker lost
        with self.assertRaises(B.Abort):
            B.cmd_verify(self.items["storage-media"])


class PurgeTrash(Tmp):
    def setUp(self):
        super().setUp()
        self.trash = self.d / "trash/20261231/codex-sessions-2026-12"
        (self.trash / "01").mkdir(parents=True)
        (self.trash / "01/rollout.jsonl").write_text("x")
        self.item = {"name": "codex-sessions-2026-12", "path": "/p", "dest": "/d", "trash_root": str(self.d / "trash")}
        B.save_state({self.item["name"]: {"state": "live", "trash": str(self.trash), "cutoverAt": int(time.time()) - 2 * 86400,
                                          "path": "/p", "dest": "/d", "category": "codex-sessions"}})
        self.enterContext(mock.patch.object(B, "rsync", return_value=("", 0)))
        self.report = {"problems": [], "original": {"bytes": 1, "files": 1, "links": 0}}
        self.enterContext(mock.patch.object(B, "verify", side_effect=lambda item, trash: self.report))
        self.enterContext(mock.patch.object(B, "holders", return_value=[]))
        self.rm = self.enterContext(mock.patch.object(B.subprocess, "run"))

    def test_deletes_only_after_the_cool_off_and_a_clean_verify(self):
        self.assertIsNone(B.purge_trash(self.item, 3 * 86400), "not cooled yet")
        self.rm.assert_not_called()
        self.assertEqual(B.purge_trash(self.item, 86400), 1)
        self.assertEqual(self.rm.call_args[0][0], ["rm", "-rf", "--one-file-system", "--", str(self.trash)])
        self.assertIn("trashPurgedAt", B.load_state()[self.item["name"]])

    def test_keeps_the_original_when_verify_fails_or_it_is_held(self):
        self.report = {"problems": ["2 differences"], "original": {"bytes": 1}}
        with self.assertRaises(B.Abort):
            B.purge_trash(self.item, 86400)
        self.report = {"problems": [], "original": {"bytes": 1}}
        with mock.patch.object(B, "holders", return_value=[(1, "codex", "fd", "x")]):
            with self.assertRaises(B.Abort):
                B.purge_trash(self.item, 86400)
        self.rm.assert_not_called()
        self.assertNotIn("trashPurgedAt", B.load_state()[self.item["name"]])

    def test_never_purges_an_adopted_or_rolled_back_item(self):
        B.save_state({self.item["name"]: {"state": "copied", "trash": str(self.trash), "cutoverAt": 0}})
        self.assertIsNone(B.purge_trash(self.item, 0))
        B.save_state({self.item["name"]: {"state": "live", "adoptedAt": 0}})
        self.assertIsNone(B.purge_trash(self.item, 0))
        self.rm.assert_not_called()


if __name__ == "__main__":
    unittest.main()

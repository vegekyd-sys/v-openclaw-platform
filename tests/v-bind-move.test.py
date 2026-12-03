#!/usr/bin/env python3
"""bind_move.py pure parts: fstab entries are added once and removed exactly, rsync
itemize output is read the right way, mountinfo escapes are undone. The mount, rename and
rollback path itself is covered by tests/v-bind-move.integration.sh (needs root)."""
import importlib.util
import os
import sys
import tempfile
import unittest
from pathlib import Path

HERE = os.path.dirname(os.path.abspath(__file__))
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


if __name__ == "__main__":
    unittest.main()

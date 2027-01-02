"""Pair installation, with temporary paths and inert --check stubs only."""
import importlib.util
import os
from pathlib import Path
import tempfile
import unittest
from unittest import mock

SCRIPT = Path(__file__).resolve().parents[1] / "scripts/install-v-self-restart-pair.py"
spec = importlib.util.spec_from_file_location("restart_pair", SCRIPT)
pair = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pair)


class Installation(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        base = Path(tmp.name).resolve()
        self.root = base / "sentinel"
        self.cli = base / "bin/v-self-restart"
        self.stage = base / "stage"
        for directory in (self.root, self.cli.parent, self.stage):
            directory.mkdir(mode=0o755)
        (self.root / "sentinel.py").write_text("# fixture\n")
        self.py, self.js = pair.FILES
        self.old = self.write(self.root, "old")
        self.new = self.write(self.stage, "new")
        self.cli.symlink_to(self.root / self.py)

    def write(self, directory, version):
        # --check itself confirms both resolved files belong to the same version.
        stub = ("import sys\nfrom pathlib import Path\n"
                "assert sys.argv[1:3] == ['--check', '--reason']\n"
                "root = Path(__file__).resolve().parent\n"
                "assert (root / 'sentinel.py').is_file()\n"
                "assert (root / 'self-restart-gateway.mjs').read_text() == " + repr(version) + "\n")
        (directory / self.py).write_text(stub)
        (directory / self.js).write_text(version)
        for name, mode in pair.FILES.items():
            (directory / name).chmod(mode)
        return {name: pair.digest((directory / name).read_bytes()) for name in pair.FILES}

    def activate(self):
        return pair.install(self.root, self.cli, self.stage, self.new)

    def assert_pair(self, expected):
        self.assertEqual(self.cli.resolve(), (self.root / self.py).resolve())
        self.assertEqual(self.cli.resolve().parent, (self.root / self.js).resolve().parent)
        pair.verify(self.cli.resolve().parent, expected)
        pair.check(self.cli)

    def test_backup_legacy_and_activate_next_version_as_one_pair(self):
        new, old = self.activate()
        self.assert_pair(self.new)
        pair.verify(old, self.old)
        version = self.new
        self.new = self.write(self.stage, "next")
        active, backup = self.activate()
        self.assertEqual(backup, new)
        self.assertEqual(self.cli.resolve().parent, active)
        self.assert_pair(self.new)
        pair.verify(backup, version)
        pair.check(backup / self.py)

    def test_second_file_mismatch_keeps_both_originals(self):
        (self.stage / self.js).write_text("unexpected")
        with self.assertRaisesRegex(ValueError, "source digest mismatch"):
            self.activate()
        self.assert_pair(self.old)

    def test_second_alias_install_failure_restores_original_files(self):
        replace = pair.replace_link

        def fail_second(path, target):
            if path == self.root / self.js:
                self.assert_pair_at_first_alias()
                raise OSError("second file installation failed")
            replace(path, target)

        with mock.patch.object(pair, "replace_link", side_effect=fail_second):
            with self.assertRaisesRegex(OSError, "second file installation"):
                self.activate()
        self.assert_pair(self.old)
        self.assertFalse(os.path.lexists(self.root / pair.CURRENT))

    def assert_pair_at_first_alias(self):
        # The old helper and the first converted alias must still have old bytes.
        for n in pair.FILES:
            self.assertEqual(pair.digest((self.root / n).read_bytes()), self.old[n])

    def test_check_failure_reverts_first_migration_and_repeat_activation(self):
        check = pair.check
        for legacy in (True, False):
            before = self.old if legacy else self.new
            if not legacy:
                self.activate()
                self.new = self.write(self.stage, "next")
            previous = self.cli.resolve()

            def probe(path):
                check(path)
                if path == self.cli:
                    raise RuntimeError("after switch")

            with self.subTest(legacy=legacy), mock.patch.object(pair, "check", side_effect=probe):
                with self.assertRaisesRegex(RuntimeError, "after switch"):
                    self.activate()
            self.assertEqual(self.cli.resolve(), previous)
            self.assert_pair(before)

    def test_helper_drift_after_switch_is_detected_before_success(self):
        check = pair.check

        def damage(path):
            check(path)
            if path == self.cli:
                (self.root / self.js).write_text("drift")

        with mock.patch.object(pair, "check", side_effect=damage):
            with self.assertRaisesRegex(ValueError, "pair mismatch"):
                self.activate()
        self.assert_pair(self.old)

    def test_fresh_install_rolls_back_then_can_be_retried(self):
        self.cli.unlink()
        for name in pair.FILES:
            (self.root / name).unlink()
        with mock.patch.object(pair, "check", side_effect=[None, OSError("late check")]):
            with self.assertRaisesRegex(OSError, "late check"):
                self.activate()
        self.assertFalse(any(os.path.lexists(x) for x in [self.cli, self.root / pair.CURRENT,
                                                          *(self.root / n for n in pair.FILES)]))
        _, previous = self.activate()
        self.assertIsNone(previous)
        self.assert_pair(self.new)

    def test_preexisting_drift_and_unexpected_aliases_fail_closed(self):
        current, _ = self.activate()
        (current / self.js).write_text("drift")
        with self.assertRaisesRegex(ValueError, "pair mismatch"):
            self.activate()
        self.assertEqual(self.cli.resolve().parent, current)
        self.cli.unlink()
        self.cli.write_text("other owner")
        with self.assertRaisesRegex(ValueError, "unrecognized CLI"):
            self.activate()
        self.assertEqual(self.cli.read_text(), "other owner")

    def test_staged_symlink_is_not_followed(self):
        (self.stage / self.js).unlink()
        (self.stage / self.js).symlink_to(self.root / self.js)
        with self.assertRaises(OSError):
            self.activate()
        self.assert_pair(self.old)


if __name__ == "__main__":
    unittest.main()

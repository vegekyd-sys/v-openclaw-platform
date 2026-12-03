"""systemd/install.py: the units it writes for local mode."""
import argparse
import getpass
import grp
import importlib.util
import os
import pwd
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("usage_install", Path(__file__).with_name("systemd") / "install.py")
install = importlib.util.module_from_spec(spec)
spec.loader.exec_module(install)


def options(**changes):
    values = dict(name="v-usage", app="/opt/v-usage/app", python="/usr/bin/python3", dir="/var/lib/v-usage",
                  openclaw_root="/home/openclaw/.openclaw", full_hour=4, publisher="v-usage", interval=15,
                  feishu_env="/etc/v/lark.env", feishu_domain="lark", node="/opt/v/node/current/bin/node",
                  wrangler="/opt/v/tools/wrangler-4.163.0/node_modules/.bin/wrangler", bucket="agent-usage-private",
                  cloudflare_env="/etc/v/usage-cloudflare.env", no_publish=False, domain="usage.example.com",
                  worker="agent-usage", access="public", access_emails=None, brand_name="小顾", global_lock=None,
                  wrangler_login=None, account_id=None)
    values.update(changes)
    return argparse.Namespace(**values)


IDS = {"openclaw": "openclaw", "openclaw_group": "openclaw", "openclaw_home": "/home/openclaw"}


class UnitsTest(unittest.TestCase):
    def test_collector_reads_openclaw_read_only_and_publisher_alone_gets_the_token(self):
        files = install.units(options(), IDS)
        self.assertEqual(sorted(files), ["v-usage-collect.service", "v-usage-deploy.service",
                                         "v-usage-publish.service", "v-usage.timer"])
        collect = files["v-usage-collect.service"]
        for line in ("User=openclaw", "ProtectHome=read-only", "ReadOnlyPaths=/home/openclaw",
                     "ReadWritePaths=/var/lib/v-usage/stage", "ProtectSystem=strict", "NoNewPrivileges=yes",
                     "IOSchedulingClass=idle", "Nice=15", "TimeoutStartSec=40min",
                     "EnvironmentFile=-/etc/v/lark.env", "Environment=V_USAGE_FEISHU_DOMAIN=lark",
                     "--root /home/openclaw/.openclaw --out /var/lib/v-usage/stage --full-hour 4"):
            self.assertIn(line, collect)
        self.assertNotIn("cloudflare", collect.lower())
        publish = files["v-usage-publish.service"]
        for line in ("User=v-usage", "EnvironmentFile=/etc/v/usage-cloudflare.env", "ReadWritePaths=/var/lib/v-usage/state",
                     "Wants=v-usage-collect.service", "After=v-usage-collect.service",
                     "V_USAGE_BUCKET=agent-usage-private", "--data /var/lib/v-usage/state --stage /var/lib/v-usage/stage\n"):
            self.assertIn(line, publish)
        self.assertIn("OnUnitInactiveSec=15min", files["v-usage.timer"])
        self.assertIn("Unit=v-usage-publish.service", files["v-usage.timer"])
        self.assertIn("deploy.mjs /var/lib/v-usage/deploy.json", files["v-usage-deploy.service"])

    def test_shared_global_lock_needs_the_real_tmp(self):
        collect = install.units(options(global_lock="/tmp/v-dashboard-global.lock"), IDS)["v-usage-collect.service"]
        self.assertIn("--global-lock /tmp/v-dashboard-global.lock", collect)
        self.assertIn("PrivateTmp=no", collect)
        self.assertIn("PrivateTmp=yes", install.units(options(), IDS)["v-usage-collect.service"])

    def test_data_only_publisher_has_no_deploy_unit(self):
        files = install.units(options(no_deploy=True), IDS)
        self.assertNotIn("v-usage-deploy.service", files)
        self.assertIn("EnvironmentFile=/etc/v/usage-cloudflare.env", files["v-usage-publish.service"])

    def test_publisher_with_its_own_wrangler_login(self):
        args = options(no_deploy=True, publisher="openclaw", wrangler_login="/home/openclaw",
                       account_id="83bc48856cd8ab6d436b3ed49d825c6f")
        publish = install.units(args, IDS)["v-usage-publish.service"]
        self.assertIn("User=openclaw", publish)
        self.assertIn("HOME=/home/openclaw\n", publish)
        self.assertNotIn("XDG_CONFIG_HOME", publish)
        self.assertNotIn("EnvironmentFile", publish)
        self.assertIn("ReadWritePaths=/var/lib/v-usage/state /home/openclaw/.config/.wrangler", publish)
        self.assertIn("Environment=CLOUDFLARE_ACCOUNT_ID=83bc48856cd8ab6d436b3ed49d825c6f", publish)
        self.assertIn("not isolated", publish)

    def test_collect_only_has_no_cloudflare_at_all(self):
        files = install.units(options(no_publish=True, feishu_env=None, feishu_domain=None), IDS)
        self.assertNotIn("v-usage-deploy.service", files)
        self.assertNotIn("EnvironmentFile=", files["v-usage-publish.service"])
        self.assertIn("--no-publish", files["v-usage-publish.service"])
        self.assertIn("names come from the sessions only", files["v-usage-collect.service"])

    def test_deploy_config(self):
        config = install.deploy_config(options(access="access", access_emails="a@x.com, @corp.com"), "/var/lib/v-usage/brand.png")
        self.assertEqual(config["accessEmails"], ["a@x.com", "@corp.com"])
        self.assertEqual(config["brand"], {"name": "小顾", "image": "/var/lib/v-usage/brand.png"})
        self.assertEqual(config["state"], "/var/lib/v-usage/state")

    def test_token_file_takes_only_cloudflare_keys(self):
        self.assertEqual(install.parse_token("abc123\n"), {"CLOUDFLARE_API_TOKEN": "abc123"})
        self.assertEqual(install.parse_token("CLOUDFLARE_API_TOKEN=t\nexport CLOUDFLARE_ACCOUNT_ID='acc'\n"),
                         {"CLOUDFLARE_API_TOKEN": "t", "CLOUDFLARE_ACCOUNT_ID": "acc"})
        for bad in ("DEEPSEEK_API_KEY=x", "CLOUDFLARE_API_TOKEN=", "CLOUDFLARE_API_TOKEN=a b"):
            with self.assertRaises(ValueError):
                install.parse_token(bad)

    def test_pinned_wrangler_matches_the_lock(self):
        import json
        edge = Path(__file__).with_name("edge")
        lock = json.loads((edge / "package-lock.json").read_text())
        self.assertEqual(lock["packages"]["node_modules/wrangler"]["version"], install.pinned_wrangler())
        self.assertRegex(install.pinned_wrangler(), r"^\d+\.\d+\.\d+$")

    def test_dry_run_names_this_machine_user(self):
        user = getpass.getuser()
        args = ["install", "--app", str(Path(__file__).parent), "--openclaw-user", user, "--dry-run",
                "--no-publish", "--dir", "/var/lib/v-usage"]
        from contextlib import redirect_stdout
        from io import StringIO
        out = StringIO()
        with redirect_stdout(out):
            install.main(args)
        self.assertIn(f"User={user}", out.getvalue())
        self.assertIn(f"Group={grp.getgrgid(pwd.getpwnam(user).pw_gid).gr_name}", out.getvalue())


if __name__ == "__main__":
    unittest.main()

#!/usr/bin/env python3
"""Run the token-usage dashboard on the OpenClaw host itself (local mode), with systemd.

Shared by V and installed Mirror V (distro/install calls it). Run as root.

  install.py install --app DIR [options]   units, users, directories, pinned Wrangler; starts the timer
  install.py remove [--purge] [--name N]  stop and remove the units (--purge: also data and user)
  install.py put-token [--file F]         Cloudflare API token (+ account) from stdin into F, 0600
  install.py status [--name N]            last collection and publication (no names, no secrets)

Units (NAME defaults to v-usage):
  NAME-collect.service  as the OpenClaw user, its home read-only: local_snapshot.py -> DIR/stage
  NAME-publish.service  as the publisher user: sync.py takes DIR/stage, publishes to R2 (or keeps
                        it with --no-publish); Wants/After the collector
  NAME.timer            starts NAME-publish.service INTERVAL minutes after the last round ended
  NAME-deploy.service   by hand: edge/deploy.mjs (Worker, bucket, domain, optional Access)

DIR/stage is the collector's (OpenClaw user, group publisher, 2750); DIR/state the publisher's
(0700: snapshot.json.gz, public-ids.key, receipts). The Cloudflare token file is read by systemd
for the publisher only; the OpenClaw user and its agent never see it. Nothing here writes
OpenClaw's state or restarts its Gateway.
"""
import argparse
import grp
import hashlib
import json
import os
import pwd
import re
import shutil
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
APP = HERE.parent
SAFE = re.compile(r"^/[A-Za-z0-9._/+-]*$")
NAME = re.compile(r"^[a-z][a-z0-9-]{1,30}$")
TOKEN_KEYS = ("CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID")


def fail(message):
    print(f"install.py: {message}", file=sys.stderr)
    sys.exit(1)


def safe_path(value, what):
    value = str(value)
    if not SAFE.match(value):
        fail(f"{what} must be an absolute path of letters, digits and ._/+- ({value})")
    return value


def pinned_wrangler():
    return json.loads((APP / "edge/package.json").read_text())["dependencies"]["wrangler"]


def render(template, values):
    text = (HERE / template).read_text()
    for key, value in values.items():
        text = text.replace(f"@{key}@", value)
    left = re.findall(r"@[A-Z_]+@", text)
    if left:
        raise ValueError(f"unfilled {left} in {template}")
    return text


def units(args, ids):
    """The unit files for these options: {file name: text}."""
    state, stage = f"{args.dir}/state", f"{args.dir}/stage"
    publish = not args.no_publish
    login = getattr(args, "wrangler_login", None)  # the publisher's home, holding its `wrangler login`
    account = getattr(args, "account_id", None)
    values = {
        "NAME": args.name, "APP": args.app, "PYTHON": args.python, "STAGE": stage, "STATE": state,
        "OPENCLAW_USER": ids["openclaw"], "OPENCLAW_GROUP": ids["openclaw_group"],
        "OPENCLAW_HOME": ids["openclaw_home"], "OPENCLAW_ROOT": args.openclaw_root,
        "GUARDED": " --guarded-incremental" if getattr(args, "guarded_incremental", False) else "",
        "FULL_WINDOW": str(getattr(args, "full_window", 24)),
        "FULL_HOUR": str(args.full_hour), "PUBLISHER": args.publisher, "INTERVAL": str(args.interval),
        "FEISHU": "\n".join(line for line in (
            f"EnvironmentFile=-{args.feishu_env}" if args.feishu_env else "",
            f"Environment=V_USAGE_FEISHU_DOMAIN={args.feishu_domain}" if args.feishu_domain else "") if line)
            or "# no Feishu app given: names come from the sessions only",
        "NODE": args.node or "/usr/bin/node", "NODE_DIR": str(Path(args.node).parent) if args.node else "/usr/bin",
        "WRANGLER": args.wrangler or "/nonexistent", "BUCKET": args.bucket,
        "CLOUDFLARE_ENV": args.cloudflare_env,
        "CLOUDFLARE": ("# --no-publish: no Cloudflare" if not publish else
                       f"# Wrangler's own login in {login}/.config/.wrangler (--wrangler-login)" if login else
                       f"EnvironmentFile={args.cloudflare_env}")
                      + (f"\nEnvironment=CLOUDFLARE_ACCOUNT_ID={account}" if publish and account else ""),
        # Wrangler refreshes its OAuth login in place, so with --wrangler-login it runs in that home.
        "HOME_ENV": f"HOME={login}" if login else f"HOME={state} XDG_CONFIG_HOME={state}/.config",
        "PUBLISH_RW": f"{state} {login}/.config/.wrangler" if login else state,
        "CREDENTIAL_NOTE": (f"Uses {args.publisher}'s existing `wrangler login` (not isolated from that user or an agent "
                            "running as it)." if login else
                            f"Its own user, so the Cloudflare token ({args.cloudflare_env}, read by systemd) never "
                            "reaches the OpenClaw user or its agent."),
        "NO_PUBLISH": "" if publish else " --no-publish",
        "DEPLOY_CONFIG": f"{args.dir}/deploy.json",
        "GLOBAL_LOCK": f" --global-lock {args.global_lock}" if args.global_lock else "",
        # The shared lock lives in the real /tmp (read-only here: ProtectSystem=strict).
        "PRIVATE_TMP": "PrivateTmp=no" if args.global_lock else "PrivateTmp=yes",
    }
    files = {
        f"{args.name}-collect.service": render("collect.service", values),
        f"{args.name}-publish.service": render("publish.service", values),
        f"{args.name}.timer": render("timer", values),
    }
    if getattr(args, "check_host", None):
        if not publish or args.access != "public" or not re.fullmatch(r"[a-z0-9][a-z0-9.-]+[a-z0-9]", args.check_host):
            fail("--check-host requires a public dashboard hostname and publishing")
        values.update(CHECK_HOST=args.check_host, MAX_AGE=str(max(45, 3 * args.interval) * 60))
        for ext in ("timer", "service"):
            files[f"{args.name}-freshness.{ext}"] = render("freshness." + ext, values)
    if publish and not getattr(args, "no_deploy", False):
        files[f"{args.name}-deploy.service"] = render("deploy.service", values)
    return files


def deploy_config(args, brand_image):
    emails = [e.strip() for e in (args.access_emails or "").split(",") if e.strip()]
    return {
        "state": f"{args.dir}/state", "domain": args.domain, "worker": args.worker, "bucket": args.bucket,
        "access": args.access, "accessEmails": emails, "brand": {"name": args.brand_name, "image": brand_image},
    }


def run(*command, **kwargs):
    return subprocess.run(command, check=True, **kwargs)


def systemctl(args, *command):
    if not args.no_systemctl:
        run("systemctl", *command)


def check_app(app):
    """Code the publisher runs with the Cloudflare token must not be writable by anyone else."""
    for path in [app, *app.rglob("*")]:
        info = path.lstat()
        if info.st_uid != 0 or info.st_mode & 0o022:
            fail(f"{path} must be owned by root and not group/other writable (stage the app as root)")


def install_wrangler(args):
    """npm ci the pinned Wrangler (edge/package-lock.json) into TOOLS/wrangler-<version>."""
    version = pinned_wrangler()
    lock = APP / "edge/package-lock.json"
    digest = hashlib.sha256(lock.read_bytes()).hexdigest()
    target = Path(args.install_wrangler) / f"wrangler-{version}"
    marker = target / ".lock.sha256"
    if not (marker.exists() and marker.read_text().strip() == digest):
        shutil.rmtree(target, ignore_errors=True)
        target.mkdir(parents=True)
        for name in ("package.json", "package-lock.json"):
            shutil.copy2(APP / "edge" / name, target / name)
        npm = Path(args.node).parent / "npm"
        command = [str(npm), "ci", "--omit=dev", "--no-audit", "--no-fund", "--loglevel=error"]
        if args.registry:
            command.append(f"--registry={args.registry}")
        env = {**os.environ, "PATH": f"{Path(args.node).parent}:{os.environ.get('PATH', '')}",
               "npm_config_update_notifier": "false"}
        run(*command, cwd=target, env=env, stdout=sys.stderr)
        marker.write_text(digest + "\n")
        run("chmod", "-R", "go-w", str(target))
    return str(target / "node_modules/.bin/wrangler")


def check_wrangler(args):
    env = {**os.environ, "PATH": f"{Path(args.node).parent}:{os.environ.get('PATH', '')}",
           "WRANGLER_SEND_METRICS": "false", "HOME": "/tmp"}
    out = subprocess.run([args.wrangler, "--version"], capture_output=True, text=True, env=env, timeout=120)
    if pinned_wrangler() not in out.stdout:
        fail(f"{args.wrangler} is not Wrangler {pinned_wrangler()} (edge/package.json)")


def ensure_user(name, home):
    try:
        pwd.getpwnam(name)
    except KeyError:
        run("useradd", "--system", "--home-dir", home, "--no-create-home", "--shell", "/usr/sbin/nologin", name)


def directory(path, uid, gid, mode):
    """The directory and everything in it (a restored backup comes back root-owned)."""
    path.mkdir(parents=True, exist_ok=True)
    for item in [path, *path.rglob("*")]:
        if not item.is_symlink():
            os.chown(item, uid, gid)
    os.chmod(path, mode)


def cmd_install(args):
    if not NAME.match(args.name):
        fail("--name: lowercase letters, digits and -")
    if not 5 <= args.interval <= 1440 or not 0 <= args.full_hour <= 23:
        fail("--interval 5-1440 minutes, --full-hour 0-23")
    args.app = safe_path(Path(args.app).resolve(), "--app")
    if not 1 <= args.full_window <= 24:
        fail("--full-window 1-24 hours")
    if args.global_lock:
        args.global_lock = safe_path(args.global_lock, "--global-lock")
    for key in ("dir", "python", "cloudflare_env"):
        setattr(args, key, safe_path(getattr(args, key), "--" + key.replace("_", "-")))
    if not (Path(args.app) / "local_snapshot.py").is_file():
        fail(f"{args.app} is not the token-usage app (no local_snapshot.py)")
    if args.guarded_incremental and not (Path(args.app) / "delta.py").is_file():
        fail("--guarded-incremental needs delta.py in the app directory")
    try:
        user = pwd.getpwnam(args.openclaw_user)
    except KeyError:
        fail(f"no user {args.openclaw_user}")
    ids = {"openclaw": user.pw_name, "openclaw_group": grp.getgrgid(user.pw_gid).gr_name,
           "openclaw_home": safe_path(user.pw_dir, "OpenClaw home")}
    args.openclaw_root = safe_path(args.openclaw_root or f"{user.pw_dir}/.openclaw", "--openclaw-root")
    if args.feishu_env:
        args.feishu_env = safe_path(args.feishu_env, "--feishu-env")
    if args.feishu_domain not in (None, "feishu", "lark"):
        fail("--feishu-domain feishu|lark")
    publish = not args.no_publish
    brand_image = None
    if args.account_id and not re.fullmatch(r"[0-9a-f]{32}", args.account_id):
        fail("--account-id: 32 hex characters")
    if args.wrangler_login:
        if not publish:
            fail("--wrangler-login is for publishing")
        try:
            home = pwd.getpwnam(args.publisher).pw_dir
        except KeyError:
            fail(f"--wrangler-login: no user {args.publisher} (it must already be logged in with wrangler)")
        args.wrangler_login = safe_path(home, "publisher home")
        if not Path(home, ".config/.wrangler/config/default.toml").is_file():
            print(f"note: {home}/.config/.wrangler/config/default.toml is missing; run `wrangler login` as "
                  f"{args.publisher} first", file=sys.stderr)
    if publish and args.no_deploy and not args.bucket:
        fail("publishing needs --bucket")
    if publish and not args.no_deploy:
        if not args.domain or not args.bucket or not args.worker or not args.brand_name:
            fail("publishing needs --domain, --worker, --bucket and --brand-name (or --no-publish)")
        if not args.node:
            fail("publishing needs --node (Node 20+)")
        args.node = safe_path(args.node, "--node")
    args.bucket = args.bucket or "unused"
    if args.dry_run:
        args.wrangler = args.wrangler or "/WRANGLER"
        for name, text in units(args, ids).items():
            print(f"### {name}\n{text}")
        if publish and not args.no_deploy:
            print("### deploy.json\n" + json.dumps(deploy_config(args, args.brand_image), ensure_ascii=False, indent=1))
        return
    if os.geteuid() != 0:
        fail("run as root")
    check_app(Path(args.app))
    if publish:
        if args.install_wrangler:
            args.wrangler = install_wrangler(args)
        if not args.wrangler:
            fail("publishing needs --wrangler PATH or --install-wrangler DIR")
        args.wrangler = safe_path(args.wrangler, "--wrangler")
        check_wrangler(args)
    base = Path(args.dir)
    ensure_user(args.publisher, f"{args.dir}/state")
    publisher = pwd.getpwnam(args.publisher)
    directory(base, 0, 0, 0o755)
    directory(base / "stage", user.pw_uid, publisher.pw_gid, 0o2750)
    directory(base / "state", publisher.pw_uid, publisher.pw_gid, 0o700)
    if args.global_lock and not Path(args.global_lock).exists():
        # As flock(1) in the SSH collector would create it: the OpenClaw user's.
        Path(args.global_lock).touch(mode=0o644)
        os.chown(args.global_lock, user.pw_uid, user.pw_gid)
    if publish and not args.no_deploy:
        if args.brand_image:
            source = Path(args.brand_image)
            suffix = source.suffix.lower()
            if suffix not in (".webp", ".png", ".jpg", ".jpeg") or not source.is_file():
                fail("--brand-image: an existing webp, png or jpg file")
            brand_image = str(base / ("brand" + suffix))
            shutil.copyfile(source, brand_image)
            os.chown(brand_image, 0, publisher.pw_gid)
            os.chmod(brand_image, 0o640)
        config = base / "deploy.json"
        config.write_text(json.dumps(deploy_config(args, brand_image), ensure_ascii=False, indent=1) + "\n")
        os.chown(config, 0, publisher.pw_gid)
        os.chmod(config, 0o640)
        if not args.wrangler_login and not Path(args.cloudflare_env).is_file():
            print(f"note: {args.cloudflare_env} is missing; put the token there (install.py put-token) "
                  "before the first deploy and publication", file=sys.stderr)
    written = units(args, ids)
    old = [p.name for p in Path(args.units_dir).glob(f"{args.name}[-.]*") if p.name not in written]
    if f"{args.name}-freshness.timer" in old and not args.no_systemctl:
        systemctl(args, "disable", "--now", f"{args.name}-freshness.timer")
        systemctl(args, "stop", f"{args.name}-freshness.service")
    for name in old:
        (Path(args.units_dir) / name).unlink()
    for name, text in written.items():
        (Path(args.units_dir) / name).write_text(text)
    systemctl(args, "daemon-reload")
    if not args.no_start:
        systemctl(args, "enable", "--now", f"{args.name}.timer")
        if args.check_host:
            systemctl(args, "enable", "--now", f"{args.name}-freshness.timer")
    print(json.dumps({"installed": sorted(written), "removed": old, "publish": publish,
                      "interval": args.interval, "wrangler": args.wrangler if publish else None,
                      "url": f"https://{args.domain}/" if publish and args.domain else None}))


def cmd_remove(args):
    if os.geteuid() != 0 and not args.no_systemctl:
        fail("run as root")
    names = sorted(p.name for p in Path(args.units_dir).glob(f"{args.name}[-.]*"))
    if names and not args.no_systemctl:
        subprocess.run(["systemctl", "disable", "--now", *names], capture_output=True)
    for name in names:
        (Path(args.units_dir) / name).unlink()
    systemctl(args, "daemon-reload")
    purged = []
    if args.purge:
        shutil.rmtree(args.dir, ignore_errors=True)
        purged.append(args.dir)
        try:
            pwd.getpwnam(args.publisher)
            subprocess.run(["userdel", args.publisher], capture_output=True)
            purged.append("user " + args.publisher)
        except KeyError:
            pass
    print(json.dumps({"removed": names, "purged": purged,
                      "kept": [] if args.purge else [args.dir]}))


def parse_token(text):
    """KEY=VALUE lines (CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID), or the bare token alone."""
    lines = [line.strip() for line in text.splitlines() if line.strip() and not line.strip().startswith("#")]
    if len(lines) == 1 and "=" not in lines[0]:
        lines = ["CLOUDFLARE_API_TOKEN=" + lines[0]]
    values = {}
    for line in lines:
        key, _, value = line.partition("=")
        key, value = key.strip().removeprefix("export ").strip(), value.strip().strip("'\"")
        if key not in TOKEN_KEYS:
            raise ValueError(f"only {', '.join(TOKEN_KEYS)} belong in this file, not {key}")
        if not value or re.search(r"\s", value):
            raise ValueError(f"{key} is empty or contains spaces")
        values[key] = value
    return values


def cmd_put_token(args):
    try:
        values = parse_token(sys.stdin.read())
    except ValueError as exc:
        fail(str(exc))
    path = Path(args.file)
    current = {}
    if path.exists():
        current = parse_token(path.read_text())
    current.update(values)
    if "CLOUDFLARE_API_TOKEN" not in current:
        fail("no CLOUDFLARE_API_TOKEN given")
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as out:
        out.write("# Cloudflare token for the usage page's publisher (install.py put-token). Root only.\n")
        out.write("".join(f"{k}={current[k]}\n" for k in TOKEN_KEYS if k in current))
    os.chmod(temporary, 0o600)
    os.replace(temporary, path)
    print(json.dumps({"file": str(path), "keys": [k for k in TOKEN_KEYS if k in current]}))


def cmd_status(args):
    def read(path):
        try:
            return json.loads(Path(path).read_text())
        except (OSError, ValueError):
            return None
    collected = read(f"{args.dir}/stage/collect.json") or {}
    receipt = read(f"{args.dir}/state/published-public.json")
    timer = subprocess.run(["systemctl", "is-active", f"{args.name}.timer"], capture_output=True, text=True)
    print(json.dumps({"timer": timer.stdout.strip() or "unknown", "lastCollection": collected.get("last"),
                      "lastFull": collected.get("lastFull"), "published": receipt}, ensure_ascii=False))


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = parser.add_subparsers(dest="command", required=True)
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--name", default="v-usage")
    common.add_argument("--dir", default="/var/lib/v-usage")
    common.add_argument("--publisher", default="v-usage", help="system user that publishes")
    common.add_argument("--units-dir", default="/etc/systemd/system")
    common.add_argument("--no-systemctl", action="store_true", help=argparse.SUPPRESS)
    p = sub.add_parser("install", parents=[common])
    p.add_argument("--app", required=True, help="the staged apps/v-token-dashboard (root-owned)")
    p.add_argument("--openclaw-user", default="openclaw")
    p.add_argument("--openclaw-root", help="default: ~OPENCLAW_USER/.openclaw")
    p.add_argument("--python", default="/usr/bin/python3")
    p.add_argument("--interval", type=int, default=15, help="minutes between rounds")
    p.add_argument("--guarded-incremental", action="store_true",
                   help="use per-source aggregation and require host IO/memory PSI")
    p.add_argument("--full-hour", type=int, default=4, help="local hour of the daily full collection")
    p.add_argument("--full-window", type=int, default=24, help="hours after --full-hour for scheduled rebuilds")
    p.add_argument("--feishu-env", help="EnvironmentFile with the Feishu app for name lookups "
                   "(LARKSUITE_CLI_APP_ID/SECRET or V_USAGE_FEISHU_APP_ID/SECRET)")
    p.add_argument("--feishu-domain", help="feishu or lark (default: openclaw.json's, else feishu)")
    p.add_argument("--no-publish", action="store_true", help="collect only; no Cloudflare")
    p.add_argument("--node", help="node binary for publish/deploy (npm next to it for --install-wrangler)")
    p.add_argument("--wrangler", help="an installed Wrangler of the pinned version")
    p.add_argument("--install-wrangler", metavar="TOOLS_DIR", help="npm ci the pinned Wrangler into TOOLS_DIR")
    p.add_argument("--registry", help="npm registry for --install-wrangler")
    p.add_argument("--cloudflare-env", default="/etc/v-usage/cloudflare.env")
    p.add_argument("--check-host", help="public usage hostname to probe every 5 minutes, leaving retries to the main timer")
    p.add_argument("--domain", help="the page's host name, e.g. usage.example.com")
    p.add_argument("--worker", help="Worker name")
    p.add_argument("--bucket", help="private R2 bucket name")
    p.add_argument("--access", choices=("public", "access"), default="public",
                   help="public (noindex, like V) or behind Cloudflare Access")
    p.add_argument("--access-emails", help="comma-separated emails or @domains allowed with --access access")
    p.add_argument("--brand-name", help="the agent's name on the page")
    p.add_argument("--brand-image", help="the agent's picture (webp, png or jpg)")
    p.add_argument("--global-lock", help="also hold this lock file while collecting (V: /tmp/v-dashboard-global.lock, "
                   "shared with the SSH collector during a switch-over)")
    p.add_argument("--wrangler-login", action="store_true",
                   help="publish with the --publisher user's existing `wrangler login` (OAuth in its home) instead of "
                        "a token file. The login is used in place, never copied (its refresh token rotates). Not "
                        "isolated: anything running as that user, its agent included, already has it")
    p.add_argument("--account-id", help="CLOUDFLARE_ACCOUNT_ID for Wrangler (not secret)")
    p.add_argument("--no-deploy", action="store_true", help="publish data only: the page is deployed elsewhere "
                   "(V: from the collection Mac), so no deploy unit that could replace it")
    p.add_argument("--no-start", action="store_true")
    p.add_argument("--dry-run", action="store_true", help="print the units and deploy.json only")
    p.set_defaults(func=cmd_install)
    p = sub.add_parser("remove", parents=[common])
    p.add_argument("--purge", action="store_true", help="also delete DIR (data, public-ids.key) and the user")
    p.set_defaults(func=cmd_remove)
    p = sub.add_parser("put-token")
    p.add_argument("--file", default="/etc/v-usage/cloudflare.env")
    p.set_defaults(func=cmd_put_token)
    p = sub.add_parser("status", parents=[common])
    p.set_defaults(func=cmd_status)
    args = parser.parse_args(argv)
    args.func(args)


if __name__ == "__main__":
    main()

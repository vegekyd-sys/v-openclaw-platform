#!/usr/bin/env python3
"""Nightly incremental backup of V's data disk to COS with restic. Runs on V.

The system disk has a daily Lighthouse image (scripts/v-daily-image.py). Lighthouse
images never include data disks, and this data disk (a monthly-paid CLOUD_PREMIUM
disk) reports AutomaticBackupState=NOT_SUPPORTED; its backup-point quota is 0 and
costs about 132 CNY per point per month at 1200 GiB. So the data disk is backed up
file by file instead: restic, encrypted, deduplicated, into the existing archive
bucket under its own prefix (policy `backup.prefix`), over COS's internal endpoint
(free traffic, not through the public shaper). See docs/v-data-disk-backup.md.

One run:
  1. `restic unlock` (stale locks only), then `restic backup` of `backup.source`
     minus `backup.exclude`, with --one-file-system and an upload limit;
  2. `restic forget` with the keep-daily/keep-weekly policy; `--prune` only on
     `prune_weekday`, followed by `restic check --read-data-subset`;
  3. a restore probe: a few live files that have not changed since the snapshot
     are streamed back with `restic dump` and their sha256 compared with the
     live copy. A backup that cannot be read back is reported as a failure.

    backup.py                 run once (the timer); alert on failure
    backup.py --check         show the plan and the repository's snapshots; change nothing
    backup.py --init          create the repository (once) and the password file if missing
    backup.py --probe         run only the restore probe against the latest snapshot
    backup.py --snapshots     list snapshots
    backup.py --restore PATH [--at SNAPSHOT] [--to DIR]
                              restore PATH (a live path under the source) into DIR
                              (default /srv/openclaw-data/disk1/restore-<ts>); never in place

Credentials: TENCENTCLOUD_SECRET_ID/KEY from the environment (the unit loads the
Gateway's env file), handed to restic as AWS_* in its environment, never on a
command line. The repository password is /etc/v-storage/backup-restic.key (root
0600, created by --init, never in git). Without it the backup cannot be read: keep
a copy outside V (it is also in the system-disk image, since /etc is on vda).
"""
import datetime
import hashlib
import json
import os
import random
import secrets
import shutil
import subprocess
import sys
import time
from pathlib import Path

POLICY_PATH = Path(os.environ.get("V_STORAGE_POLICY", "/etc/v-storage/policy.json"))
BUCKET_FILE = Path(os.environ.get("V_ARCHIVE_BUCKET_FILE", "/etc/v-storage/archive-bucket"))
STATE_DIR = Path(os.environ.get("V_BACKUP_STATE_DIR", "/var/lib/v-data-backup"))
STATE = STATE_DIR / "state.json"
RECEIPTS = STATE_DIR / "receipts.jsonl"
SENTINEL = "/opt/v-sentinel"
RESTIC = os.environ.get("V_BACKUP_RESTIC", "/usr/bin/restic")
TZ = datetime.timezone(datetime.timedelta(hours=8))
MB = 1024 * 1024

DEFAULTS = {
    "bucket": "",
    "region": "ap-singapore",
    "prefix": "backup/v-data",
    "password_file": "/etc/v-storage/backup-restic.key",
    "cache_dir": "/srv/openclaw-data/disk1/.v-backup-cache",
    "source": "/srv/openclaw-data/disk1",
    "exclude": [],
    "limit_upload_mb_s": 40,
    "limit_download_mb_s": 40,
    "keep_daily": 7,
    "keep_weekly": 4,
    "prune_weekday": 6,          # Sunday (Monday is 0)
    "check_subset": "2%",
    "probe_files": 3,
    "probe_max_mb": 256,
    "probe_roots": [],           # directories to sample from; default: the source
    "max_seconds": 7 * 3600,
}


def load_policy():
    p = dict(DEFAULTS)
    if POLICY_PATH.exists():
        p.update(json.loads(POLICY_PATH.read_text()).get("backup", {}))
    if not p["bucket"] and BUCKET_FILE.exists():
        p["bucket"] = BUCKET_FILE.read_text().strip()  # carries the APPID, so it lives on V only
    return p


# ---------- pure parts (tested) ----------

def repo_url(policy):
    if not policy["bucket"]:
        raise RuntimeError("no bucket: write it to %s" % BUCKET_FILE)
    return "s3:https://cos.%s.myqcloud.com/%s/%s" % (policy["region"], policy["bucket"], policy["prefix"].strip("/"))


def restic_env(policy, environ):
    """restic's environment: the COS key as AWS_*, no secret on the command line."""
    env = {k: v for k, v in environ.items() if k in ("PATH", "HOME", "LANG", "TZ")}
    env.setdefault("PATH", "/usr/bin:/bin")
    env.setdefault("HOME", "/root")
    env["AWS_ACCESS_KEY_ID"] = environ["TENCENTCLOUD_SECRET_ID"]
    env["AWS_SECRET_ACCESS_KEY"] = environ["TENCENTCLOUD_SECRET_KEY"]
    if environ.get("TENCENTCLOUD_TOKEN"):
        env["AWS_SESSION_TOKEN"] = environ["TENCENTCLOUD_TOKEN"]
    env["RESTIC_REPOSITORY"] = repo_url(policy)
    env["RESTIC_PASSWORD_FILE"] = policy["password_file"]
    env["RESTIC_CACHE_DIR"] = policy["cache_dir"]
    return env


def common_opts(policy):
    return ["-o", "s3.bucket-lookup=dns", "-o", "s3.region=%s" % policy["region"],
            "--limit-upload", str(int(policy["limit_upload_mb_s"] * 1024)),
            "--limit-download", str(int(policy["limit_download_mb_s"] * 1024))]


def backup_args(policy, tag):
    args = ["backup", policy["source"], "--one-file-system", "--tag", tag, "--json",
            "--exclude", policy["cache_dir"]]
    for e in policy["exclude"]:
        args += ["--exclude", e]
    return args


def forget_args(policy, prune):
    args = ["forget", "--tag", "v-data", "--group-by", "host,paths",
            "--keep-daily", str(policy["keep_daily"]), "--keep-weekly", str(policy["keep_weekly"])]
    if prune:
        args += ["--prune", "--max-unused", "10%"]
    return args


def source_path(path, source, mountinfo_text):
    """Where a live path is stored inside the backup source.

    Directories moved with bind_move.py keep their old path (e.g. workspace/work)
    but live under the source (e.g. .../disk1/openclaw/t0/work). Returns None when
    the path is not on the data disk at all.
    """
    path = os.path.abspath(path)
    source = source.rstrip("/")
    if path == source or path.startswith(source + "/"):
        return path
    rows = []
    for line in mountinfo_text.splitlines():
        f = line.split()
        if len(f) >= 5:
            rows.append((f[2], f[3].replace("\\040", " "), f[4].replace("\\040", " ")))
    devs = {dev for dev, root, target in rows if target == source}
    best = None
    for dev, root, target in rows:
        if dev in devs and target != source and (path == target or path.startswith(target.rstrip("/") + "/")):
            if best is None or len(target) > len(best[1]):
                best = (root, target)
    if not best:
        return None
    root, target = best
    return source + root.rstrip("/") + path[len(target.rstrip("/")):]


def excluded(path, policy):
    path = os.path.abspath(path)
    for e in list(policy["exclude"]) + [policy["cache_dir"]]:
        e = os.path.abspath(e)
        if path == e or path.startswith(e.rstrip("/") + "/"):
            return True
    return False


def summary_of(stdout):
    """The final 'summary' message of `restic backup --json`."""
    for line in reversed(stdout.splitlines()):
        line = line.strip()
        if line.startswith("{"):
            try:
                m = json.loads(line)
            except ValueError:
                continue
            if m.get("message_type") == "summary":
                return m
    return None


def pick_probe_files(roots, snapshot_ts, policy, rng, max_tries=400):
    """Random walk to a few regular files that existed, unchanged, before the snapshot.

    Walks a handful of directory levels at random (never a full tree walk), skipping
    excluded paths, symlinks and anything modified after the snapshot started.
    """
    out = []
    roots = [r for r in roots if os.path.isdir(r)]
    limit = policy["probe_max_mb"] * MB
    tries = 0
    while roots and len(out) < policy["probe_files"] and tries < max_tries:
        tries += 1
        cur = rng.choice(roots)
        for _ in range(12):
            if excluded(cur, policy):
                cur = None
                break
            try:
                with os.scandir(cur) as it:
                    entries = [e for e in it if not e.is_symlink()]
            except OSError:
                cur = None
                break
            files = [e for e in entries if e.is_file(follow_symlinks=False)]
            dirs = [e for e in entries if e.is_dir(follow_symlinks=False)]
            if files and (not dirs or rng.random() < 0.5):
                e = rng.choice(files)
                try:
                    st = e.stat(follow_symlinks=False)
                except OSError:
                    cur = None
                    break
                cur = e.path if (0 < st.st_size <= limit and st.st_mtime < snapshot_ts - 60
                                 and st.st_ctime < snapshot_ts - 60 and not excluded(e.path, policy)) else None
                break
            if not dirs:
                cur = None
                break
            cur = rng.choice(dirs).path
        else:
            cur = None
        if cur and cur not in out and os.path.isfile(cur):
            out.append(cur)
    return out


# ---------- side effects ----------

def restic(policy, args, env, timeout=None, capture=True, stdout=None):
    cmd = [RESTIC] + common_opts(policy) + args
    if stdout is not None:
        return subprocess.run(cmd, env=env, stdout=stdout, stderr=subprocess.PIPE, timeout=timeout)
    return subprocess.run(cmd, env=env, capture_output=capture, text=True, timeout=timeout)


def must(r, what):
    if r.returncode != 0:
        err = r.stderr if isinstance(r.stderr, str) else (r.stderr or b"").decode(errors="replace")
        raise RuntimeError("%s 失败（退出码 %d）：%s" % (what, r.returncode, err.strip()[-400:]))
    return r


def snapshots(policy, env):
    r = must(restic(policy, ["snapshots", "--json", "--tag", "v-data"], env, timeout=600), "restic snapshots")
    return sorted(json.loads(r.stdout or "[]"), key=lambda s: s["time"])


def snapshot_ts(snap):
    t = snap["time"]
    # restic writes RFC3339 with nanoseconds; trim to microseconds for fromisoformat.
    head, _, tail = t.partition(".")
    frac, tz = "", tail
    for i, ch in enumerate(tail):
        if ch in "+-Z":
            frac, tz = tail[:i], tail[i:]
            break
    tz = "+00:00" if tz == "Z" else tz
    return datetime.datetime.fromisoformat("%s.%s%s" % (head, (frac + "000000")[:6], tz)).timestamp()


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(4 * MB), b""):
            h.update(chunk)
    return h.hexdigest()


def probe(policy, env, snap, rng=None):
    """Stream files back out of `snap` and compare with the live copies."""
    rng = rng or random.Random()
    roots = policy["probe_roots"] or [policy["source"]]
    files = pick_probe_files(roots, snapshot_ts(snap), policy, rng)
    if not files:
        raise RuntimeError("恢复抽查找不到可比对的文件")
    results = []
    for path in files:
        before = os.stat(path)
        h = hashlib.sha256()
        p = subprocess.Popen([RESTIC] + common_opts(policy) + ["dump", snap["id"], path], env=env,
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        n = 0
        for chunk in iter(lambda: p.stdout.read(4 * MB), b""):
            h.update(chunk)
            n += len(chunk)
        err = p.stderr.read().decode(errors="replace")
        p.wait()
        after = os.stat(path)
        if (after.st_mtime, after.st_size) != (before.st_mtime, before.st_size):
            continue  # changed under us: not a fair comparison
        live = sha256_file(path)
        ok = p.returncode == 0 and n == before.st_size and h.hexdigest() == live
        results.append({"path": path, "bytes": n, "sha256": live[:16], "ok": ok,
                        "err": None if ok else (err.strip()[-200:] or "sha256/size mismatch")})
    bad = [r for r in results if not r["ok"]]
    if not results or bad:
        raise RuntimeError("恢复抽查失败：%s" % json.dumps(bad or "no comparable file", ensure_ascii=False)[:400])
    return results


def save_state(s):
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    tmp = STATE.with_suffix(".tmp")
    tmp.write_text(json.dumps(s, ensure_ascii=False))
    os.replace(tmp, STATE)


def load_state():
    try:
        return json.loads(STATE.read_text())
    except Exception:
        return {}


def receipt(rec):
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    with RECEIPTS.open("a") as f:
        f.write(json.dumps(rec, ensure_ascii=False) + "\n")


def notify(text):
    sys.path.insert(0, SENTINEL)
    try:
        import sentinel
        return sentinel.feishu(text)
    except Exception as e:
        print("alert failed: %s" % e, file=sys.stderr)
        return False


def init(policy):
    pw = Path(policy["password_file"])
    if not pw.exists():
        pw.parent.mkdir(parents=True, exist_ok=True)
        fd = os.open(str(pw), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w") as f:
            f.write(secrets.token_urlsafe(48) + "\n")
        print("created %s (root 0600). Keep a copy outside V; it is not printed here." % pw)
    os.makedirs(policy["cache_dir"], mode=0o700, exist_ok=True)
    env = restic_env(policy, os.environ)
    r = restic(policy, ["cat", "config"], env, timeout=120)
    if r.returncode == 0:
        print("repository already exists: %s" % policy["prefix"])
        return 0
    must(restic(policy, ["init"], env, timeout=300), "restic init")
    print("repository created: %s" % policy["prefix"])
    return 0


def run(policy, now=None):
    now = now or time.time()
    env = restic_env(policy, os.environ)
    os.makedirs(policy["cache_dir"], mode=0o700, exist_ok=True)
    started = time.time()
    deadline = started + policy["max_seconds"]
    day = datetime.datetime.fromtimestamp(now, TZ)
    rec = {"at": int(now), "day": day.strftime("%Y-%m-%d")}

    restic(policy, ["unlock"], env, timeout=300)  # removes stale locks only
    r = restic(policy, backup_args(policy, "v-data"), env, timeout=max(60, deadline - time.time()))
    s = summary_of(r.stdout or "")
    # Exit 3: snapshot written but some files could not be read (vanished mid-run). Not fatal.
    if r.returncode not in (0, 3) or not s:
        must(r if r.returncode else subprocess.CompletedProcess(r.args, 1, r.stdout, "no summary"), "restic backup")
    rec.update({"snapshot": s.get("snapshot_id"), "files": s.get("total_files_processed"),
                "bytes": s.get("total_bytes_processed"), "added": s.get("data_added"),
                "addedPacked": s.get("data_added_packed"), "newFiles": s.get("files_new"),
                "changedFiles": s.get("files_changed"), "backupSeconds": round(time.time() - started),
                "partial": r.returncode == 3})
    if r.returncode == 3:
        rec["unreadable"] = (r.stderr or "").strip()[-300:]

    prune = day.weekday() == policy["prune_weekday"]
    must(restic(policy, forget_args(policy, prune), env, timeout=max(60, deadline - time.time())),
         "restic forget" + (" --prune" if prune else ""))
    if prune:
        must(restic(policy, ["check", "--read-data-subset", policy["check_subset"]], env,
                    timeout=max(60, deadline - time.time())), "restic check")
        rec["checked"] = policy["check_subset"]

    snaps = snapshots(policy, env)
    rec["snapshots"] = len(snaps)
    sid = s.get("snapshot_id") or ""
    ours = [x for x in snaps if sid and x.get("id", "").startswith(sid)]
    if not ours:
        raise RuntimeError("刚写的快照 %s 不在快照列表里" % sid)
    rec["probe"] = probe(policy, env, ours[-1])
    rec["seconds"] = round(time.time() - started)
    receipt(rec)
    print(json.dumps(rec, ensure_ascii=False))
    return rec


def check(policy):
    print("repository: %s (bucket from %s)" % (policy["prefix"], BUCKET_FILE))
    print("source: %s" % policy["source"])
    for e in policy["exclude"] + [policy["cache_dir"]]:
        print("  exclude %s" % e)
    print("keep: %d daily + %d weekly; prune and check %s on weekday %d; upload limit %s MB/s"
          % (policy["keep_daily"], policy["keep_weekly"], policy["check_subset"], policy["prune_weekday"],
             policy["limit_upload_mb_s"]))
    print("restic: %s" % (shutil.which(RESTIC) or RESTIC + " (missing)"))
    print("password file: %s" % ("present" if os.path.exists(policy["password_file"]) else "MISSING (run --init)"))
    if not (os.path.exists(RESTIC) and os.path.exists(policy["password_file"])):
        return 0
    env = restic_env(policy, os.environ)
    for x in snapshots(policy, env):
        print("  %s %s %s" % (x.get("short_id"), x["time"][:19], ",".join(x.get("tags") or [])))
    st = load_state()
    print("last ok: %s" % st.get("lastOk", "never"))
    return 0


def restore(policy, path, at="latest", to=None):
    src = policy["source"]
    with open("/proc/self/mountinfo") as f:
        real = source_path(path, src, f.read())
    if not real:
        raise SystemExit("%s is not on the data disk (%s), so it is not in this backup" % (path, src))
    to = to or os.path.join(src, "restore-%s" % datetime.datetime.now(TZ).strftime("%Y%m%dT%H%M%S"))
    if os.path.exists(to) and os.listdir(to):
        raise SystemExit("%s is not empty; restore never overwrites" % to)
    env = restic_env(policy, os.environ)
    must(restic(policy, ["restore", at, "--include", real, "--target", to], env, capture=False), "restic restore")
    print("restored %s from %s into %s%s" % (real, at, to, real))
    return 0


def main():
    args = sys.argv[1:]
    policy = load_policy()
    if "--check" in args:
        return check(policy)
    if "--init" in args:
        return init(policy)
    if "--snapshots" in args:
        for x in snapshots(policy, restic_env(policy, os.environ)):
            print(json.dumps(x, ensure_ascii=False))
        return 0
    if "--probe" in args:
        env = restic_env(policy, os.environ)
        print(json.dumps(probe(policy, env, snapshots(policy, env)[-1]), ensure_ascii=False, indent=1))
        return 0
    if "--restore" in args:
        i = args.index("--restore")
        at = args[args.index("--at") + 1] if "--at" in args else "latest"
        to = args[args.index("--to") + 1] if "--to" in args else None
        return restore(policy, args[i + 1], at, to)

    today = datetime.datetime.now(TZ).strftime("%Y-%m-%d")
    st = load_state()
    try:
        rec = run(policy)
        st.update({"lastOk": datetime.datetime.now(TZ).isoformat(), "last": rec})
        save_state(st)
        return 0
    except Exception as e:
        problem = str(e)[:500]
        print(problem, file=sys.stderr)
        receipt({"at": int(time.time()), "day": today, "error": problem})
        if st.get("alerted") != today:
            text = ("【V 数据盘备份失败】%s\n%s\n上次成功：%s\n"
                    "手动检查：sudo systemd-run --pipe --wait -p EnvironmentFile=/home/openclaw/.openclaw/gateway.systemd.env "
                    "/usr/bin/python3 /opt/v-storage/backup.py --check\n说明：docs/v-data-disk-backup.md"
                    % (today, problem, st.get("lastOk", "无记录")))
            if notify(text):
                st["alerted"] = today
        save_state(st)
        return 1


if __name__ == "__main__":
    sys.exit(main())

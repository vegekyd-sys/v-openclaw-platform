#!/usr/bin/env python3
"""Move a directory from V's system disk (T0) to the data disk (T1) without changing its path.

docs/v-root-to-data-disk-plan.md. The data goes to <dest_root>/<name> on the data disk and
is bind-mounted back at the original path, so every program, config, symlink and
attachment check keeps seeing the same path (OpenClaw's attachment reader rejects
symlinks; a bind mount is not one, and realpath() of a file under it is unchanged).

Items come from /etc/v-storage/policy.json "binds":

  {"dest_root": "/srv/openclaw-data/disk1/openclaw/t0", "trash_root": "/var/lib/v-t0-trash",
   "items": [{"name": "output-alt", "path": "/srv/openclaw-data/output-alt"},
             {"name": "ppt-master", "path": "/home/openclaw/ppt-master",
              "dest": "rootmove/home_openclaw_ppt-master"}, ...]}

"dest" (relative to dest_root, or absolute) is optional and defaults to the item's name.
Items that v-archive moved by itself (its "bind-t1" categories, archive.py) are not in
the policy; they are read from the state file, so every command below works on them too.

    bind_move.py plan <name>       facts only: size, who holds it open, room on the data disk
    bind_move.py copy <name>       live copy, two rsync passes (repeatable)
    bind_move.py cutover <name>    final pass, rename the original into the trash, bind the copy
                                   at the original path, fstab, verify; rolls back by itself
                                   if any step fails
    bind_move.py verify <name>     re-run the checks of a finished cutover
    bind_move.py rollback <name>   copy anything written since the cutover back, unmount,
                                   put the original back (the data-disk copy is kept)
    bind_move.py adopt <name>      register a bind mount that was set up by hand (2026-12-14):
                                   check it, mark its fstab entry, make the empty directory
                                   under it immutable, record it as live; changes no data
    bind_move.py status            every item's state

Never deletes the original: it stays in <trash_root>/<YYYYMMDD>/<name> on the system disk
(still covered by the daily system-disk image) until a person removes it. The empty
directory under the mount point is made immutable, so if the data disk is ever missing
at boot, writes to the path fail instead of silently filling the system disk.
"""
import datetime
import fcntl
import json
import os
import random
import hashlib
import struct
import subprocess
import sys
import time
from pathlib import Path

POLICY_PATH = Path(os.environ.get("V_STORAGE_POLICY", "/etc/v-storage/policy.json"))
STATE_DIR = Path(os.environ.get("V_BIND_STATE_DIR", "/var/lib/v-bind-move"))
FSTAB = Path(os.environ.get("V_BIND_FSTAB", "/etc/fstab"))
ARCHIVE_LOCK = Path(os.environ.get("V_ARCHIVE_LOCK", "/var/lib/v-archive/lock"))
RECEIPTS = Path(os.environ.get("V_ARCHIVE_RECEIPTS", "/var/lib/v-archive/receipts.jsonl"))
DISK_ROOT = os.environ.get("V_BIND_DISK_ROOT", "/srv/openclaw-data/disk1")
TZ = datetime.timezone(datetime.timedelta(hours=8))
FS_IOC_GETFLAGS = 0x80086601
FS_IOC_SETFLAGS = 0x40086602
IMMUTABLE = 0x10
PROTECTED = 0x10 | 0x20  # immutable, append-only
RSYNC = ["rsync", "-aHAX", "--numeric-ids"]
BWLIMIT = os.environ.get("V_BIND_BWLIMIT", "120000")  # KiB/s; ionice is a no-op (scheduler "none")
FSTAB_OPTS = "bind,nofail,x-systemd.requires-mounts-for=%s" % DISK_ROOT
MARK = "# v-bind-move:%s"


class Abort(Exception):
    pass


def log(msg):
    print("[%s] %s" % (datetime.datetime.now(TZ).strftime("%H:%M:%S"), msg), flush=True)


# ---------- policy and state ----------

def load_binds():
    pol = json.loads(POLICY_PATH.read_text()).get("binds") or {}
    items = {i["name"]: dict(i) for i in pol.get("items", [])}
    for i in items.values():
        i["dest"] = os.path.join(pol["dest_root"], i.get("dest") or i["name"])
        i.setdefault("trash_root", pol["trash_root"])
    # moved by v-archive (bind-t1): known from the state file only
    for name, rec in load_state().items():
        if name not in items and rec.get("path") and rec.get("dest"):
            items[name] = {"name": name, "path": rec["path"], "dest": rec["dest"],
                           "trash_root": rec.get("trash_root", pol.get("trash_root"))}
            if rec.get("user"):
                items[name]["user"] = rec["user"]
    return pol, items


def make_item(binds, name, path, user=None):
    """An item that is not in the policy (v-archive's bind-t1 months)."""
    item = {"name": name, "path": path, "dest": os.path.join(binds["dest_root"], name), "trash_root": binds["trash_root"]}
    if user:
        item["user"] = user
    return item


def load_state():
    p = STATE_DIR / "state.json"
    return json.loads(p.read_text()) if p.exists() else {}


def save_state(state):
    STATE_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
    tmp = STATE_DIR / "state.json.tmp"
    tmp.write_text(json.dumps(state, ensure_ascii=False, indent=1))
    os.replace(tmp, STATE_DIR / "state.json")


# ---------- facts ----------

def mountinfo():
    """[{target, fsroot, dev}] from /proc/self/mountinfo (mount points unescaped)."""
    out = []
    for line in Path("/proc/self/mountinfo").read_text().splitlines():
        f = line.split()
        out.append({"dev": f[2], "fsroot": unoctal(f[3]), "target": unoctal(f[4])})
    return out


def unoctal(s):
    """mountinfo escapes space, tab, newline and backslash as \\ooo; other bytes are raw UTF-8."""
    for code, ch in (("\\040", " "), ("\\011", "\t"), ("\\012", "\n"), ("\\134", "\\")):
        s = s.replace(code, ch)
    return s


def mount_at(path):
    hits = [m for m in mountinfo() if m["target"] == path]
    return hits[-1] if hits else None


def submounts(path):
    return [m["target"] for m in mountinfo() if m["target"].startswith(path.rstrip("/") + "/")]


def holders(path):
    """Processes with a cwd, an open file or a mapping under path: [(pid, comm, kind, target)]."""
    pre = path.rstrip("/") + "/"
    out = []
    for pid in os.listdir("/proc"):
        if not pid.isdigit() or int(pid) == os.getpid():
            continue
        base = "/proc/" + pid
        try:
            comm = Path(base + "/comm").read_text().strip()
        except OSError:
            continue
        seen = []
        try:
            seen.append(("cwd", os.readlink(base + "/cwd")))
        except OSError:
            pass
        try:
            for fd in os.listdir(base + "/fd"):
                try:
                    seen.append(("fd", os.readlink(base + "/fd/" + fd)))
                except OSError:
                    pass
        except OSError:
            pass
        try:
            for line in open(base + "/maps"):
                parts = line.split(None, 5)
                if len(parts) == 6:
                    seen.append(("map", parts[5].strip()))
        except OSError:
            pass
        for kind, t in seen:
            t = t.removesuffix(" (deleted)")
            if t == path or t.startswith(pre):
                out.append((int(pid), comm, kind, t))
                break
    return out


def tree_facts(path):
    """files, bytes, symlinks, dirs, protected (immutable/append-only) paths relative to path."""
    files = size = links = dirs = 0
    prot = []
    for dp, dn, fn in os.walk(path):
        for n in dn:
            q = os.path.join(dp, n)
            if os.path.islink(q):
                links += 1
            else:
                dirs += 1
                if flags_of(q) & PROTECTED:
                    prot.append(os.path.relpath(q, path))
        for n in fn:
            q = os.path.join(dp, n)
            st = os.lstat(q)
            if os.path.islink(q):
                links += 1
                continue
            files += 1
            size += st.st_size
            if (st.st_mode & 0o170000) == 0o100000 and flags_of(q) & PROTECTED:
                prot.append(os.path.relpath(q, path))
        dn[:] = [d for d in dn if not os.path.islink(os.path.join(dp, d))]
    return {"files": files, "bytes": size, "links": links, "dirs": dirs, "protected": sorted(prot)}


def flags_of(path):
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
    except OSError:
        return 0
    try:
        return struct.unpack("I", fcntl.ioctl(fd, FS_IOC_GETFLAGS, b"\0\0\0\0"))[0]
    except OSError:
        return 0
    finally:
        os.close(fd)


def set_flags(path, add=0, remove=0):
    fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
    try:
        cur = struct.unpack("I", fcntl.ioctl(fd, FS_IOC_GETFLAGS, b"\0\0\0\0"))[0]
        new = (cur | add) & ~remove
        if new != cur:
            fcntl.ioctl(fd, FS_IOC_SETFLAGS, struct.pack("I", new))
    finally:
        os.close(fd)


def dev_of(path):
    return os.stat(path).st_dev


def free_bytes(path):
    s = os.statvfs(path)
    return s.f_bavail * s.f_frsize


# ---------- steps ----------

def rsync(src, dest, delete=False, dry=False, extra=()):
    cmd = ["nice", "-n19"] + RSYNC + ["--bwlimit=" + BWLIMIT] + (["--delete"] if delete else []) \
        + (["-n", "--itemize-changes"] if dry else []) + list(extra) + [src.rstrip("/") + "/", dest.rstrip("/") + "/"]
    t = time.monotonic()
    r = subprocess.run(cmd, capture_output=True, text=True)
    # 24 = some files vanished while copying (a live tree); the next pass catches up.
    if r.returncode not in (0, 24):
        raise Abort("rsync %s -> %s failed (%d): %s" % (src, dest, r.returncode, r.stderr[-400:]))
    return r.stdout, time.monotonic() - t


def itemize(src, dest):
    """Differences that matter between the original and the copy (see significant_changes)."""
    out, _ = rsync(src, dest, dry=True, extra=["--update"] + (["--checksum"] if os.environ.get("V_BIND_CHECKSUM") else []))
    return significant_changes(out.splitlines())


def significant_changes(lines):
    """rsync --itemize-changes lines that mean lost or different data: a file, link or
    directory missing from the copy, or a file whose content or size differs. Changes of
    time, permissions or owner only, and directory attributes, are ignored."""
    diffs = []
    for line in lines:
        kind, flags = line[:2], line[2:11]
        if kind in ("cL", "cS", "cD", "hf", "hL") or line.startswith("cd+"):
            diffs.append(line)
        elif kind == ">f" and ("+" in flags or "c" in flags or "s" in flags):
            diffs.append(line)
    return diffs


def copy_protect_flags(src_root, dest_root, rels):
    for rel in rels:
        f = flags_of(os.path.join(src_root, rel)) & PROTECTED
        if f:
            set_flags(os.path.join(dest_root, rel), add=f)


def sample_hashes(a, b, n=40):
    """sha256 of up to n random regular files (at most 256 MiB each) in a, compared with b."""
    files = []
    for dp, dn, fn in os.walk(a):
        dn[:] = [d for d in dn if not os.path.islink(os.path.join(dp, d))]
        for x in fn:
            q = os.path.join(dp, x)
            try:
                st = os.lstat(q)
            except OSError:
                continue
            if (st.st_mode & 0o170000) == 0o100000 and st.st_size <= 256 << 20:
                files.append(os.path.relpath(q, a))
    random.shuffle(files)
    bad, checked = [], 0
    for rel in files:
        if checked >= n:
            break
        try:
            if os.stat(os.path.join(b, rel)).st_mtime_ns != os.stat(os.path.join(a, rel)).st_mtime_ns:
                continue  # rewritten since the cutover
        except FileNotFoundError:
            continue  # deleted since the cutover
        checked += 1
        if file_hash(os.path.join(a, rel)) != file_hash(os.path.join(b, rel)):
            bad.append(rel)
    return checked, bad


def file_hash(p):
    h = hashlib.sha256()
    try:
        with open(p, "rb") as f:
            for chunk in iter(lambda: f.read(1 << 20), b""):
                h.update(chunk)
    except OSError as e:
        return "error:%s" % e.errno
    return h.hexdigest()


def fstab_line(item):
    return "%s %s none %s 0 0" % (item["dest"], item["path"].replace(" ", "\\040"), FSTAB_OPTS)


def fstab_add(item):
    """Two lines: a marker comment naming the item, then the entry (fstab has no inline comments)."""
    text = FSTAB.read_text()
    if fstab_line(item) in text.splitlines():
        return
    backup = STATE_DIR / ("fstab.%s.%s" % (item["name"], time.strftime("%Y%m%dT%H%M%S")))
    backup.write_text(text)
    tmp = FSTAB.with_name(FSTAB.name + ".v-bind-move")
    tmp.write_text(text.rstrip("\n") + "\n" + (MARK % item["name"]) + "\n" + fstab_line(item) + "\n")
    os.chmod(tmp, 0o644)
    os.replace(tmp, FSTAB)


def fstab_remove(item):
    text = FSTAB.read_text()
    drop = {MARK % item["name"], fstab_line(item)}
    keep = [l for l in text.splitlines() if l.strip() not in drop]
    if len(keep) == len(text.splitlines()):
        return
    tmp = FSTAB.with_name(FSTAB.name + ".v-bind-move")
    tmp.write_text("\n".join(keep) + "\n")
    os.chmod(tmp, 0o644)
    os.replace(tmp, FSTAB)


def daemon_reload():
    if os.environ.get("V_BIND_NO_SYSTEMD"):
        return
    subprocess.run(["systemctl", "daemon-reload"], check=False)


def run_as(user, *cmd):
    if os.environ.get("V_BIND_NO_RUNAS"):
        return subprocess.run(list(cmd)).returncode
    return subprocess.run(["runuser", "-u", user, "--"] + list(cmd)).returncode


def archive_lock():
    """Hold v-archive's lock so its nightly run cannot walk a tree mid-move."""
    ARCHIVE_LOCK.parent.mkdir(parents=True, exist_ok=True)
    f = ARCHIVE_LOCK.open("a")
    try:
        fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        raise Abort("v-archive is running (lock held); try again after it finishes")
    return f


def receipt(rec):
    try:
        RECEIPTS.parent.mkdir(parents=True, exist_ok=True)
        with RECEIPTS.open("a") as f:
            f.write(json.dumps(rec, ensure_ascii=False) + "\n")
    except OSError as e:
        log("receipt not written: %s" % e)


# ---------- commands ----------

def preflight(item, for_cutover=False):
    src, dest = item["path"], item["dest"]
    if not os.path.isdir(src) or os.path.islink(src):
        raise Abort("%s is not a real directory" % src)
    m = mount_at(src)
    if m:
        raise Abort("%s is already a mount point (%s)" % (src, m["fsroot"]))
    if dev_of(src) != dev_of("/"):
        raise Abort("%s is not on the system disk" % src)
    if not os.path.ismount(DISK_ROOT) or dev_of(DISK_ROOT) == dev_of("/"):
        raise Abort("data disk is not mounted at %s" % DISK_ROOT)
    if submounts(src):
        raise Abort("%s has mounts inside it: %s" % (src, submounts(src)))
    trash_parent = os.path.join(item["trash_root"], "x")
    os.makedirs(os.path.dirname(trash_parent), exist_ok=True, mode=0o700)
    if dev_of(item["trash_root"]) != dev_of(src):
        raise Abort("trash %s is not on the same disk as %s" % (item["trash_root"], src))


def cmd_plan(item):
    preflight(item)
    facts = tree_facts(item["path"])
    h = holders(item["path"])
    room = free_bytes(DISK_ROOT)
    log("%s: %d files, %.2f GB, %d symlinks, %d protected" % (item["path"], facts["files"], facts["bytes"] / 1e9,
                                                               facts["links"], len(facts["protected"])))
    log("data disk free %.0f GB (need %.0f GB with 2x headroom)" % (room / 1e9, 2 * facts["bytes"] / 1e9))
    log("holders now: %s" % (["%d %s %s" % x[:3] for x in h] or "none"))
    log("would bind %s -> %s; trash %s; fstab: %s" % (item["dest"], item["path"], trash_path(item), fstab_line(item)))
    if room < 2 * facts["bytes"]:
        raise Abort("not enough room on the data disk")
    return facts


def trash_path(item, day=None):
    return os.path.join(item["trash_root"], day or datetime.datetime.now(TZ).strftime("%Y%m%d"), item["name"])


def cmd_copy(item):
    facts = cmd_plan(item)
    os.makedirs(os.path.dirname(item["dest"]), exist_ok=True, mode=0o700)
    for i in (1, 2):
        _, secs = rsync(item["path"], item["dest"], delete=(i == 2))
        log("pass %d done in %.0f s" % (i, secs))
    st = load_state()
    st.setdefault(item["name"], {}).update({"state": "copied", "copiedAt": int(time.time()), "path": item["path"],
                                            "dest": item["dest"], "bytes": facts["bytes"], "files": facts["files"]})
    save_state(st)


def wait_quiet(item, tries, interval):
    for n in range(tries):
        h = holders(item["path"])
        if not h:
            return
        log("busy (%d/%d): %s" % (n + 1, tries, ["%d %s %s %s" % x for x in h][:6]))
        time.sleep(interval)
    raise Abort("still held open after %d tries: %s" % (tries, ["%d %s" % x[:2] for x in holders(item["path"])]))


HOLD_TRIES = int(os.environ.get("V_BIND_HOLD_TRIES", "30"))
HOLD_INTERVAL = float(os.environ.get("V_BIND_HOLD_INTERVAL", "10"))


def cmd_cutover(item, tries=HOLD_TRIES, interval=HOLD_INTERVAL, lock=True):
    """lock=False: the caller (archive.py) already holds v-archive's lock."""
    preflight(item, for_cutover=True)
    st = load_state()
    if st.get(item["name"], {}).get("state") != "copied" or not os.path.isdir(item["dest"]):
        raise Abort("run copy first")
    lock = archive_lock() if lock else None
    src, dest = item["path"], item["dest"]
    trash = trash_path(item)
    if os.path.lexists(trash):
        raise Abort("%s already exists" % trash)
    os.makedirs(os.path.dirname(trash), exist_ok=True, mode=0o700)
    # converge: repeat until a final pass is short, then cut over right after one
    for i in range(4):
        _, secs = rsync(src, dest, delete=True)
        log("catch-up pass %d: %.1f s" % (i + 1, secs))
        if secs < 20:
            break
    wait_quiet(item, tries, interval)
    _, secs = rsync(src, dest, delete=True)
    log("final pass %.1f s" % secs)
    srcst = os.stat(src)
    done = []
    try:
        os.rename(src, trash)
        done.append("renamed")
        os.mkdir(src, srcst.st_mode & 0o7777)
        os.chown(src, srcst.st_uid, srcst.st_gid)
        os.chmod(src, srcst.st_mode & 0o7777)
        done.append("mkdir")
        set_flags(src, add=IMMUTABLE)  # empty mount point: writes fail if the disk is missing
        done.append("immutable")
        subprocess.run(["mount", "--bind", dest, src], check=True, capture_output=True, text=True)
        done.append("mounted")
        log("cut over: %s now on the data disk; original at %s" % (src, trash))
        # stragglers: anything written into the original between the final pass and the rename
        rsync(trash, dest, extra=["--update"])
        fstab_add(item)
        done.append("fstab")
        daemon_reload()
        st[item["name"]].update({"state": "cutover", "cutoverAt": int(time.time()), "trash": trash})
        save_state(st)
        report = verify(item, trash)
        if os.environ.get("V_BIND_TEST_FAIL_VERIFY"):  # tests: exercise the rollback path
            report["problems"].append("injected failure")
        if report["problems"]:
            raise Abort("verification failed: %s" % report["problems"])
        late = holders(trash)
        if late:
            log("still writing into the original (will be reconciled by verify later): %s" % late)
        st[item["name"]].update({"state": "live", "verify": report})
        save_state(st)
        receipt({"at": int(time.time()), "category": "bind:%s" % item["name"], "from": "T0", "to": "T1",
                 "bytes": report["dest"]["bytes"], "files": report["dest"]["files"], "src": src, "dest": dest})
        log("verified: %s" % json.dumps({k: v for k, v in report.items() if k != "trashFacts"}, ensure_ascii=False))
    except BaseException as e:
        log("cutover failed at %s: %s; rolling back" % (done[-1] if done else "start", e))
        undo(item, trash, done)
        raise
    finally:
        if lock:
            lock.close()


def undo(item, trash, done):
    src = item["path"]
    if "mounted" in done:
        if os.path.isdir(trash):
            rsync(src, trash, delete=True)  # keep anything written after the cutover
        subprocess.run(["umount", src], check=True)
    if "fstab" in done:
        fstab_remove(item)
        daemon_reload()
    if "immutable" in done:
        set_flags(src, remove=IMMUTABLE)
    if "mkdir" in done:
        os.rmdir(src)
    if "renamed" in done:
        os.rename(trash, src)
    st = load_state()
    if item["name"] in st:
        st[item["name"]].update({"state": "copied", "rolledBackAt": int(time.time())})
        save_state(st)


def verify_mount(item):
    """The path is the data-disk copy, bound from the right place, usable by its user."""
    src, dest = item["path"], item["dest"]
    problems = []
    m = mount_at(src)
    rel = "/" + os.path.relpath(dest, DISK_ROOT)
    if not m or m["fsroot"] != rel:
        problems.append("not bind-mounted from %s (%s)" % (rel, m))
    if dev_of(src) != dev_of(DISK_ROOT):
        problems.append("path is not on the data disk")
    if os.stat(src).st_ino != os.stat(dest).st_ino:
        problems.append("path and copy are different directories")
    user = item.get("user", "openclaw")
    if run_as(user, "test", "-r", src, "-a", "-x", src) != 0:
        problems.append("%s cannot read %s" % (user, src))
    if item.get("writable", True):
        probe = os.path.join(src, ".v-bind-move-probe")
        if run_as(user, "sh", "-c", "echo ok > '%s' && rm -f '%s'" % (probe, probe)) != 0:
            problems.append("%s cannot write %s" % (user, src))
    return problems


def verify(item, trash):
    src, dest = item["path"], item["dest"]
    problems = verify_mount(item)
    a = tree_facts(trash)
    b = tree_facts(dest)
    for k in ("files", "links"):
        if b[k] < a[k]:
            problems.append("%s: copy %d < original %d" % (k, b[k], a[k]))
    if b["protected"] != a["protected"]:
        copy_protect_flags(trash, dest, a["protected"])
        b = tree_facts(dest)
        if b["protected"] != a["protected"]:
            problems.append("protected flags differ")
    diffs = itemize(trash, dest)  # files newer in the copy are writes made after the cutover
    if diffs:
        problems.append("%d differences, e.g. %s" % (len(diffs), diffs[:5]))
    n, bad = sample_hashes(trash, src)
    if bad:
        problems.append("sha256 differs: %s" % bad[:5])
    owner = os.stat(src)
    return {"problems": problems, "trash": trash, "original": {k: a[k] for k in ("files", "bytes", "links")},
            "dest": {k: b[k] for k in ("files", "bytes", "links")}, "sampled": n, "uid": owner.st_uid,
            "fstab": fstab_line(item) in FSTAB.read_text().splitlines()}


def cmd_verify(item):
    st = load_state().get(item["name"]) or {}
    if st.get("state") not in ("live", "cutover"):
        raise Abort("%s has not been cut over" % item["name"])
    if not st.get("trash") or not os.path.isdir(st["trash"]):
        # adopted, or the original was removed: only the mount itself can be checked
        report = {"problems": verify_mount(item) + fstab_problems(item), "original": None}
        print(json.dumps(report, ensure_ascii=False, indent=1))
        if report["problems"]:
            raise Abort("problems found")
        return
    rsync(st["trash"], item["dest"], extra=["--update"])  # late writes into the original
    report = verify(item, st["trash"])
    print(json.dumps(report, ensure_ascii=False, indent=1))
    if report["problems"]:
        raise Abort("problems found")


def cmd_rollback(item, tries=HOLD_TRIES, interval=HOLD_INTERVAL):
    st = load_state()
    rec = st.get(item["name"]) or {}
    if rec.get("state") not in ("live", "cutover") or not os.path.isdir(rec.get("trash", "")):
        raise Abort("nothing to roll back for %s" % item["name"])
    lock = archive_lock()
    try:
        wait_quiet(item, tries, interval)
        undo(item, rec["trash"], ["renamed", "mkdir", "immutable", "mounted", "fstab"])
        log("rolled back: %s is the original directory again; copy kept at %s" % (item["path"], item["dest"]))
    finally:
        lock.close()


def fstab_problems(item):
    lines = [l.strip() for l in FSTAB.read_text().splitlines()]
    line = fstab_line(item)
    if line not in lines:
        return ["no fstab entry %s" % line]
    i = lines.index(line)
    if i == 0 or lines[i - 1] != MARK % item["name"]:
        return ["fstab entry is not marked %s" % (MARK % item["name"])]
    return []


def fstab_mark(item):
    """Put the marker line right above an existing, unmarked entry (written by hand)."""
    text = FSTAB.read_text()
    lines = text.splitlines()
    line = fstab_line(item)
    idx = [i for i, l in enumerate(lines) if l.strip() == line]
    if len(idx) != 1:
        raise Abort("expected exactly one fstab entry %s, found %d" % (line, len(idx)))
    i = idx[0]
    if i > 0 and lines[i - 1].strip() == MARK % item["name"]:
        return False
    backup = STATE_DIR / ("fstab.%s.%s" % (item["name"], time.strftime("%Y%m%dT%H%M%S")))
    STATE_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
    backup.write_text(text)
    lines.insert(i, MARK % item["name"])
    tmp = FSTAB.with_name(FSTAB.name + ".v-bind-move")
    tmp.write_text("\n".join(lines) + "\n")
    os.chmod(tmp, 0o644)
    os.replace(tmp, FSTAB)
    return True


# Looks at the directory a bind mount covers, in a private mount namespace, so the host's
# mounts are untouched. Prints "entries=<n> immutable=<0|1>"; with "fix", makes the empty
# directory immutable (the flag is on the inode, so it holds outside the namespace too).
UNDER_SCRIPT = r'''
umount -l -- "$1" || exit 3
n=$(find "$1" -mindepth 1 -maxdepth 1 | wc -l)
case "$(lsattr -d -- "$1" | cut -c1-22)" in *i*) imm=1;; *) imm=0;; esac
if [ "$2" = fix ] && [ "$n" = 0 ] && [ "$imm" = 0 ]; then chattr +i -- "$1" && imm=1; fi
echo "entries=$n immutable=$imm"
'''


def under_mount(path, fix=False):
    """(entries, immutable) of the directory under the mount at path."""
    if os.environ.get("V_BIND_NO_UNSHARE"):  # tests without root
        return 0, True
    r = subprocess.run(["unshare", "--mount", "--propagation", "private", "sh", "-c", UNDER_SCRIPT, "sh",
                        path, "fix" if fix else "check"], capture_output=True, text=True)
    if r.returncode:
        raise Abort("cannot look under %s: %s" % (path, r.stderr.strip()[-300:]))
    facts = dict(kv.split("=") for kv in r.stdout.split())
    return int(facts["entries"]), facts["immutable"] == "1"


def cmd_adopt(item):
    """A bind mount made by hand (the 2026-12-14 batch): same end state as cutover, minus the
    trash. Refuses unless the path is already bound from item["dest"] with the exact fstab
    entry cutover writes; then marks that entry, makes the empty directory under the mount
    immutable, and records the item as live. Data is not touched. Repeatable."""
    src = item["path"]
    if not os.path.ismount(DISK_ROOT) or dev_of(DISK_ROOT) == dev_of("/"):
        raise Abort("data disk is not mounted at %s" % DISK_ROOT)
    problems = verify_mount(item)
    if problems:
        raise Abort("not a healthy bind mount: %s" % problems)
    if fstab_line(item) not in [l.strip() for l in FSTAB.read_text().splitlines()]:
        raise Abort("no fstab entry %s; adopt only marks entries, it does not write them" % fstab_line(item))
    entries, immutable = under_mount(src)
    if entries:
        raise Abort("the directory under the mount is not empty (%d entries): data hidden on the system disk" % entries)
    marked = fstab_mark(item)
    if not immutable:
        under_mount(src, fix=True)
    st = load_state()
    rec = st.get(item["name"]) or {}
    if rec.get("state") != "live":
        rec = {"state": "live", "adoptedAt": int(time.time()), "path": src, "dest": item["dest"]}
    rec["verify"] = {"problems": [], "fstab": True, "mountPointImmutable": True}
    st[item["name"]] = rec
    save_state(st)
    log("adopted %s (fstab marker %s, mount point %s)" % (item["name"], "added" if marked else "already there",
                                                          "made immutable" if not immutable else "already immutable"))


def purge_trash(item, min_age_seconds):
    """Delete the original of a live item from the trash once it has cooled: re-run verify
    (which first copies anything written late into the original), and only if it is clean
    and nobody holds the original. Returns bytes freed, or None if it was not purged."""
    st = load_state()
    rec = st.get(item["name"]) or {}
    trash = rec.get("trash")
    if rec.get("state") != "live" or not trash or not os.path.isdir(trash) or rec.get("trashPurgedAt"):
        return None
    if time.time() - rec.get("cutoverAt", time.time()) < min_age_seconds:
        return None
    if holders(trash):
        raise Abort("the original %s is still held open" % trash)
    rsync(trash, item["dest"], extra=["--update"])
    report = verify(item, trash)
    if report["problems"]:
        raise Abort("verification failed, original kept: %s" % report["problems"])
    if tree_facts(trash)["protected"]:
        raise Abort("%s holds immutable or append-only files; a person removes those" % trash)
    freed = report["original"]["bytes"]
    subprocess.run(["rm", "-rf", "--one-file-system", "--", trash], check=True)
    rec.update({"trashPurgedAt": int(time.time()), "verify": report})
    st[item["name"]] = rec
    save_state(st)
    return freed


def cmd_status(items):
    st = load_state()
    for name, item in items.items():
        rec = st.get(name, {})
        m = mount_at(item["path"])
        print("%-16s %-8s %s%s" % (name, rec.get("state", "-"), item["path"],
                                   "  [bound from %s]" % m["fsroot"] if m and m["fsroot"] != "/" else ""))


def main():
    args = sys.argv[1:]
    if not args:
        raise SystemExit(__doc__)
    _, items = load_binds()
    if args[0] == "status":
        return cmd_status(items)
    if len(args) < 2 or args[1] not in items:
        raise SystemExit("unknown item; known: %s" % ", ".join(items))
    item = items[args[1]]
    fn = {"plan": cmd_plan, "copy": cmd_copy, "cutover": cmd_cutover, "verify": cmd_verify,
          "rollback": cmd_rollback, "adopt": cmd_adopt}.get(args[0])
    if not fn:
        raise SystemExit(__doc__)
    if os.geteuid() != 0 and not os.environ.get("V_BIND_TEST"):
        raise SystemExit("run as root")
    try:
        fn(item)
    except Abort as e:
        log("ABORT: %s" % e)
        sys.exit(2)


if __name__ == "__main__":
    main()

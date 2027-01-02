"""Collect usage on the OpenClaw host itself, without SSH (V and installed Mirror V).

Runs as the OpenClaw service user under systemd/v-usage-collect.service, which mounts the
OpenClaw home read-only: SQLite is opened with mode=ro, nothing under ~/.openclaw is written
and the Gateway is never restarted. Output goes to --out only:

  snapshot.gz   the enriched snapshot (0640, group = the publisher), replaced atomically
  cache.pickle  legacy cache, retained for rollback (0600)
  usage-v2.sqlite  resumable inputs and subtotals for --guarded-incremental (0600)
  collect.json  when the last full run was and what the last run did (no names)

With --guarded-incremental the collector verifies input marks, computes affected
groups and yields to host pressure. Completed inputs may survive an interruption.
Only a complete snapshot replaces the previous snapshot. An explicit --full or
OUT/full-requested forces a rebuild. Only the legacy path rebuilds daily.
"""
import argparse
import datetime as dt
import fcntl
import gzip
import json
import os
import pickle
import resource
import re
import sys
import time
from pathlib import Path

from collect import BEIJING, Cache, checkpoint, collect
from people import enrich

BUSY = 75


class Deferred(Exception):
    pass


class ProgressTimeout(Deferred):
    pass


class DiskPressure(Deferred):
    pass


RESTART_UNIT = re.compile(r"v-self-restart-[0-9]{8}-[0-9]{6}-[0-9a-f]{4}\.service")
SYSTEM_SLICE = Path("/sys/fs/cgroup/system.slice")


def maintenance_active(base):
    """Observe systemd-run's default slice without D-Bus or privileged access."""
    try:
        with os.scandir(base) as entries:
            for entry in entries:
                if not RESTART_UNIT.fullmatch(entry.name):
                    continue
                try:
                    lines = (base / entry.name / "cgroup.events").read_text().splitlines()
                except FileNotFoundError:
                    # A --collect transient unit can disappear after enumeration.
                    continue
                fields = [line.split() for line in lines]
                values = [parts[1:] for parts in fields if parts and parts[0] == "populated"]
                if values == [["1"]]:
                    return True
                if values != [["0"]]:
                    raise Deferred("restart cgroup state unavailable")
    except FileNotFoundError:
        # No system.slice on local/non-systemd hosts.
        return False
    except (OSError, UnicodeError) as error:
        raise Deferred("restart cgroup state unavailable") from error
    return False


class Pressure:
    """Linux PSI. The combined option requires both signals and a quiet admission period."""
    def __init__(self, root=Path("/proc/pressure"), *, steady=False):
        self.root = root
        self.next_check = 0
        self.next_maintenance = 0
        self.steady = steady
        self.pause_left = 2 if steady else 0
        self.park_io = False
        self.idle_left = 180
        self.idle_seconds = 0
        self.saved_progress = False

    def signal(self, kind, field="full"):
        try:
            for line in (self.root / kind).read_text().splitlines():
                if line.startswith(field + " "):
                    fields = dict(item.split("=") for item in line.split()[1:])
                    value = float(fields["avg10"])
                    if 0 <= value <= 100:
                        return value
        except (OSError, ValueError, KeyError):
            pass
        if self.steady and kind != "cpu":
            raise Deferred(f"{kind} PSI unavailable")
        return 0

    def admit(self):
        # Sample before loading the large cache. No agent database is open here.
        for i in range(4):
            if i:
                time.sleep(1)
            self.recheck()

    def recheck(self):
        # Admission and publication must not rely on the previous timed sample.
        self.next_maintenance = self.next_check = 0
        self()

    def enable_parking(self):
        # Internal budget below the 40 min systemd ceiling. Only the paced
        # collector after quiet admission can enter this mode.
        self.park_io = True
        self.idle_left = 900
        self.deadline = time.monotonic() + 37 * 60

    def between_reads(self, flush):
        # Only invoked after a SQL page is exhausted. Prefer sampling
        # here over the non-blocking progress hook inside the next query.
        if time.monotonic() + .15 >= self.next_check:
            self.next_check = 0
        try:
            self()
            return
        except DiskPressure:
            flush()
        quiet = 0
        for _ in range(min(180 if self.park_io else 45, self.idle_left)):
            self.idle_seconds += 1
            self.idle_left -= 1
            if self.park_io and self.steady:
                for _ in range(4):
                    time.sleep(.25)
                    if maintenance_active(SYSTEM_SLICE):
                        raise Deferred("planned maintenance active")
            else:
                time.sleep(1)
            try:
                self.recheck()
            except DiskPressure:
                quiet = 0
                continue
            quiet += 1
            if quiet == 3:
                return
        raise DiskPressure("I/O quiet period unavailable")

    def wal_step(self):
        self(allow_pause=True)

    def __call__(self, *, allow_pause=False):
        while True:
            now = time.monotonic()
            if self.steady and now >= self.next_maintenance:
                if maintenance_active(SYSTEM_SLICE):
                    raise Deferred("planned maintenance active")
                self.next_maintenance = now + 0.25
            if self.park_io and now >= self.deadline:
                raise ProgressTimeout("collection time budget exhausted")
            if now < self.next_check:
                return
            if self.steady and self.signal("cpu", "some") >= 50:
                raise Deferred("cpu some avg10>=50")
            memory = self.signal("memory")
            if memory >= 2:
                raise Deferred(f"memory full avg10={memory}")
            io = self.signal("io")
            if io < 10:
                self.next_check = time.monotonic() + 1
                return
            if not allow_pause or io >= 15 or not self.pause_left:
                # Severe pressure always stops reading. With parking enabled,
                # a safe boundary can wait. A SQLite callback still unwinds.
                if io >= 25 and not self.park_io:
                    raise Deferred(f"io full avg10={io}")
                raise DiskPressure(f"io full avg10={io}")
            # At most two one-second waits across ALL binding statements.
            # Keep this short: a WAL reader can delay checkpoint completion.
            self.pause_left -= 1
            time.sleep(1)
            self.next_maintenance = 0


def window(days, now):
    today = dt.datetime.fromtimestamp(now, BEIJING).date()
    first = today - dt.timedelta(days=days - 1)
    return int(dt.datetime.combine(first, dt.time(), BEIJING).timestamp()), int(now)


def full_due(last_full, now, hour):
    if now - last_full >= 86400:
        return True
    local = dt.datetime.fromtimestamp(now).astimezone()
    boundary = local.replace(hour=hour, minute=0, second=0, microsecond=0)
    if boundary > local:
        boundary -= dt.timedelta(days=1)
    return last_full < boundary.timestamp()


def write(path, data, mode, *, serialize=False, before_replace=None):
    temporary = path.with_name(path.name + ".tmp")
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, mode)
    with os.fdopen(fd, "wb") as out:
        if serialize:
            pickle.dump(data, out, protocol=pickle.HIGHEST_PROTOCOL)
        else:
            out.write(data)
    os.chmod(temporary, mode)
    if before_replace:
        try:
            before_replace()
        except Deferred:
            temporary.unlink(missing_ok=True)
            raise
    os.replace(temporary, path)


def read_json(path, default):
    try:
        return json.loads(path.read_text())
    except (OSError, ValueError):
        return default


def run(root, out, days=30, full=False, full_hour=4, now=None, full_window=24, *, incremental=False):
    now = time.time() if now is None else now
    meta = read_json(out / "collect.json", {})
    previous = None
    # An operator asks for a full run with `touch OUT/full-requested` (removed once done).
    requested = (out / "full-requested").exists()
    # Never let a failed / timed-out daily rebuild force every retry to be a rebuild.
    # Keep lastFull truthful. Catch up from the cache first after a long interruption.
    attempt = out / "full-attempt.json"
    last_attempt = read_json(attempt, {}).get("at", 0)
    last_end = meta.get("last", {}).get("end", 0)
    due = full_due(meta.get("lastFull", 0), now, full_hour)
    stale = last_end and now - last_end > 3600
    cooling = last_attempt and 0 <= now - last_attempt < 3 * 3600
    in_window = (dt.datetime.fromtimestamp(now).hour - full_hour) % 24 < full_window
    started = time.monotonic()
    start, end = window(days, now)
    cache_changed = False
    explicit = full or requested
    if incremental:
        from delta import DeltaCache, DeltaLedger, store

        # Use a separate cache, leaving the previous version available for rollback.
        # A partial bootstrap can resume from completed inputs without trusting
        # any legacy transcript generation or reopening a monolithic pickle.
        full = explicit
        with store(out / "usage-v2.sqlite") as db:
            first = not db.execute("SELECT 1 FROM source LIMIT 1").fetchone()
            if not full and os.environ.get("V_USAGE_PACED_READ") == "1" and checkpoint.get():
                from pacing import paced
                guard = checkpoint.get()
                if (os.environ.get("V_USAGE_RESUME_COLD") == "1" and
                        os.environ.get("V_USAGE_PARK_IO") == "1" and isinstance(guard, Pressure)):
                    guard.enable_parking()
                with paced(db, guard) as metrics:
                    cache = DeltaCache(db, now, full)
                    data = collect(root, start, end, cache, ledger=DeltaLedger(start, end))
                    cache.counts.update(metrics)
            else:
                cache = DeltaCache(db, now, full)
                data = collect(root, start, end, cache, ledger=DeltaLedger(start, end))
        full = full or first
    else:
        full = full or requested or (due and in_window and not stale and not cooling)
        if not full:
            try:
                with (out / "cache.pickle").open("rb") as source:
                    previous = pickle.load(source)
            except (OSError, EOFError, pickle.UnpicklingError, AttributeError, ValueError):
                full = True
        if full:
            write(attempt, json.dumps({"at": now}).encode(), 0o640)
        cache = Cache(previous, now)
        data = collect(root, start, end, cache)
        cache_changed = previous != cache.new
        del previous
        cache.old = {}
    counts = dict(cache.counts)
    cache_data = cache.new if cache_changed else None
    del cache
    check = checkpoint.get()
    if check:
        check()
    known = None
    if not full or (incremental and not explicit):
        try:
            with gzip.open(out / "snapshot.gz", "rt") as source:
                old = json.load(source)
            known = {row[2]: [old["names"].get(row[2]), old.get("nameSources", {}).get(row[2])]
                     for row in old["rows"]}
            del old
        except (OSError, EOFError, ValueError, KeyError):
            known = None
    data = enrich(data, root, known)
    if check:
        check()
    snapshot = gzip.compress(json.dumps(data, ensure_ascii=False).encode())
    if check:
        check()
    write(out / "snapshot.gz", snapshot, 0o640, before_replace=getattr(check, "recheck", check))
    if cache_changed:
        write(out / "cache.pickle", cache_data, 0o600, serialize=True)
    summary = {
        "mode": "full" if full else "incremental", "seconds": round(time.monotonic() - started, 1),
        "end": end, "rows": len(data["rows"]),
        "people": len({row[2] for row in data["rows"]} - {"未归属", "系统任务"}),
        "sessions": len({row[3] for row in data["rows"]}), "named": len(data["names"]),
        "sources": counts,
        "maxRssMb": round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / (1024**2 if sys.platform == "darwin" else 1024)),
    }
    if incremental:
        summary["cacheVersion"] = 2
    write(out / "collect.json", json.dumps({"lastFull": now if full else meta.get("lastFull", 0),
                                           "last": summary}).encode(), 0o640)
    if full and not incremental:
        attempt.unlink(missing_ok=True)
    if requested:
        (out / "full-requested").unlink(missing_ok=True)
    return summary


def reserve_attempt(path, now):
    """Under collect.lock, pre-arm the next retry even if this process is killed."""
    state = read_json(path, {})
    if not isinstance(state, dict):
        state = {}
    at, failures = state.get("at"), state.get("failures")
    if type(at) is not int or type(failures) is not int or not 1 <= failures <= 3 or at > now:
        failures = 0
    if failures:
        remaining = at + (900, 1800, 3600)[failures - 1] - now
        if remaining > 0:
            raise Deferred(f"retry in {remaining}s")
    write(path, json.dumps({"at": now, "failures": min(3, failures + 1)}).encode(), 0o600)


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--root", type=Path, default=Path.home() / ".openclaw", help="OpenClaw state directory")
    parser.add_argument("--out", type=Path, required=True, help="writable output directory")
    parser.add_argument("--guarded-incremental", action="store_true",
                        help="persist per-source subtotals and yield automatically to host pressure")
    parser.add_argument("--days", type=int, default=30)
    parser.add_argument("--full", action="store_true", help="read everything again (ignore the cache)")
    parser.add_argument("--full-hour", type=int, default=4, help="local hour of the daily full run")
    parser.add_argument("--full-window", type=int, choices=range(1, 25), default=24,
                        help="hours after --full-hour when scheduled rebuilds are allowed")
    parser.add_argument("--global-lock", type=Path, help="also hold this lock (V: the SSH collector's "
                        "/tmp/v-dashboard-global.lock), so the two never scan at the same time")
    args = parser.parse_args()
    if args.days < 1 or not 0 <= args.full_hour <= 23:
        parser.error("--days must be positive and --full-hour 0-23")
    os.umask(0o027)
    with (args.out / "collect.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print("another collection is still running; skipped", flush=True)
            return BUSY
        shared = None
        if args.global_lock:
            # Opened read-only: flock needs no write access, and the collector's /tmp is read-only.
            # flock(1) in the SSH collector recreates the file if /tmp was cleaned.
            try:
                shared = open(args.global_lock, "rb")
                fcntl.flock(shared, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except FileNotFoundError:
                print(f"{args.global_lock} is not there; collecting without it", flush=True)
                shared = None
            except BlockingIOError:
                shared.close()
                print("the SSH collector is scanning (global lock); skipped", flush=True)
                return BUSY
        steady = args.guarded_incremental or os.environ.get("V_USAGE_GUARDED_SCAN") == "1"
        check = Pressure(steady=True) if steady else (
            Pressure() if os.environ.get("V_USAGE_PSI_GUARD") == "1" else None)
        retry = args.out / "collect-retry.json" if steady or os.environ.get("V_USAGE_RETRY_BACKOFF") == "1" else None
        token = checkpoint.set(check)
        try:
            if steady:
                check.admit()
            if retry:
                reserve_attempt(retry, int(time.time()))
            if check and not steady:
                check()
            print(json.dumps(run(args.root.resolve(), args.out.resolve(), args.days, args.full, args.full_hour,
                                 full_window=args.full_window, incremental=args.guarded_incremental)),
                  flush=True)
            if retry:
                retry.unlink(missing_ok=True)
        except Deferred as exc:
            # A cold continuation made durable forward progress. Keep the
            # normal timer delay rather than escalating to an hour for a blip.
            if (retry and check and getattr(check, "saved_progress", False) and
                    isinstance(exc, (DiskPressure, ProgressTimeout))):
                record = read_json(retry, {})
                if isinstance(record.get("at"), int):
                    write(retry, json.dumps(dict(at=record["at"], failures=1)).encode(), 0o600)
            print(f"collection deferred: {exc}", flush=True)
            return BUSY
        finally:
            checkpoint.reset(token)
            if shared:
                shared.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())

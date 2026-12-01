"""Collect usage on the OpenClaw host itself, without SSH (V and installed Mirror V).

Runs as the OpenClaw service user under systemd/v-usage-collect.service, which mounts the
OpenClaw home read-only: SQLite is opened with mode=ro, nothing under ~/.openclaw is written
and the Gateway is never restarted. Output goes to --out only:

  snapshot.gz   the enriched snapshot (0640, group = the publisher), replaced atomically
  cache.pickle  what each source contributed last time (0600), for incremental runs
  collect.json  when the last full run was and what the last run did (no names)

A run is incremental: unchanged transcripts, archives and rollouts are replayed from the cache,
appended ones are read from where they stopped. Once a day (the first run after --full-hour,
local time, 24 h after the last full run, or when OUT/full-requested exists) everything is
read again from scratch. A run that fails or is stopped leaves the previous snapshot and
cache in place.
"""
import argparse
import datetime as dt
import fcntl
import gzip
import json
import os
import pickle
import resource
import sys
import time
from pathlib import Path

from collect import BEIJING, Cache, collect
from people import FEISHU_NAMES, enrich

BUSY = 75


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


def write(path, data, mode):
    temporary = path.with_name(path.name + ".tmp")
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, mode)
    with os.fdopen(fd, "wb") as out:
        out.write(data)
    os.chmod(temporary, mode)
    os.replace(temporary, path)


def read_json(path, default):
    try:
        return json.loads(path.read_text())
    except (OSError, ValueError):
        return default


def run(root, out, days=30, full=False, full_hour=4, now=None):
    now = time.time() if now is None else now
    meta = read_json(out / "collect.json", {})
    previous = None
    # An operator asks for a full run with `touch OUT/full-requested` (removed once done).
    requested = (out / "full-requested").exists()
    full = full or requested or full_due(meta.get("lastFull", 0), now, full_hour)
    if not full:
        try:
            with (out / "cache.pickle").open("rb") as source:
                previous = pickle.load(source)
        except (OSError, EOFError, pickle.UnpicklingError, AttributeError, ValueError):
            full = True
    cache = Cache(previous, now)
    started = time.monotonic()
    start, end = window(days, now)
    data = collect(root, start, end, cache)
    known = None
    if not full:
        try:
            with gzip.open(out / "snapshot.gz", "rt") as source:
                old = json.load(source)
            known = {key: [old["names"][key], origin] for key, origin in old.get("nameSources", {}).items()
                     if origin in FEISHU_NAMES and key in old.get("names", {})}
        except (OSError, EOFError, ValueError, KeyError):
            known = None
    data = enrich(data, root, known)
    write(out / "snapshot.gz", gzip.compress(json.dumps(data, ensure_ascii=False).encode()), 0o640)
    write(out / "cache.pickle", pickle.dumps(cache.new, protocol=pickle.HIGHEST_PROTOCOL), 0o600)
    summary = {
        "mode": "full" if full else "incremental", "seconds": round(time.monotonic() - started, 1),
        "end": end, "rows": len(data["rows"]),
        "people": len({row[2] for row in data["rows"]} - {"未归属", "系统任务"}),
        "sessions": len({row[3] for row in data["rows"]}), "named": len(data["names"]),
        "sources": dict(cache.counts),
        "maxRssMb": round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024),
    }
    write(out / "collect.json", json.dumps({"lastFull": now if full else meta.get("lastFull", 0),
                                           "last": summary}).encode(), 0o640)
    if requested:
        (out / "full-requested").unlink(missing_ok=True)
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--root", type=Path, default=Path.home() / ".openclaw", help="OpenClaw state directory")
    parser.add_argument("--out", type=Path, required=True, help="writable output directory")
    parser.add_argument("--days", type=int, default=30)
    parser.add_argument("--full", action="store_true", help="read everything again (ignore the cache)")
    parser.add_argument("--full-hour", type=int, default=4, help="local hour of the daily full run")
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
                print("the SSH collector is scanning (global lock); skipped", flush=True)
                return BUSY
        try:
            print(json.dumps(run(args.root.resolve(), args.out.resolve(), args.days, args.full, args.full_hour)),
                  flush=True)
        finally:
            if shared:
                shared.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())

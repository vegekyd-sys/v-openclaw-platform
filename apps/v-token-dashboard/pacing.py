"""Optional physical read pacing for the guarded, local-only delta cache."""
from collections import Counter
from contextlib import contextmanager
from pathlib import Path
import json
import os
import time

from collect import pacing


def physical_bytes():
    for line in Path("/proc/self/io").read_text().splitlines():
        if line.startswith("read_bytes:"):
            value = int(line.split()[1])
            if value >= 0:
                return value
    raise ValueError("read_bytes unavailable")


class ReadPacer:
    """Wait only at explicit boundaries outside source cursors. Never credit idle time."""
    RATE = 20 * 1024**2

    def __init__(self, db, guard):
        self.db = db
        self.recover = os.environ.get("V_USAGE_RESUME_COLD") == "1"
        self.counts = Counter()
        self.guard = guard
        self.last = physical_bytes()
        self.stage = "cache"
        self.stage_start = self.last
        self.pending_new = 0
        self.stages = Counter()
        self.due = self.next_sample = time.monotonic()

    def phase(self, name):
        value = physical_bytes()
        self.stages[self.stage] += value - self.stage_start
        self.stage_start = value
        self.stage = name

    def committed(self):
        if self.pending_new:
            self.guard.saved_progress = True
            self.counts["newInputsSaved"] += self.pending_new
            self.pending_new = 0

    def flush(self):
        if self.db.in_transaction:
            self.db.commit()
            self.counts["pacedCommits"] += 1
        if self.recover:
            self.committed()

    def progress(self):
        self.guard.saved_progress = True
        self.counts["partialCheckpoints"] += 1

    def check(self):
        if self.recover and hasattr(self.guard, "between_reads"):
            self.guard.between_reads(self.flush)
        else:
            self.guard()

    def __call__(self):
        now = time.monotonic()
        if now < self.next_sample:
            return
        self.check()
        self.next_sample = now + .001
        value = physical_bytes()
        if value < self.last:
            raise RuntimeError("read_bytes moved backwards")
        delta = value - self.last
        self.last = value
        counts = self.counts
        counts["pacedReadBytes"] += delta
        self.due = max(now, self.due + delta / self.RATE)
        # Coalesce small reads. Any excess below this threshold carries over.
        if self.due - now < .030:
            return
        # No uncommitted input or subtotal while waiting. sqlite3 starts
        # another transaction on the next DML statement under collect.lock.
        self.flush()
        while True:
            self.check()
            remaining = self.due - time.monotonic()
            if remaining <= 0:
                break
            delay = min(.05, remaining)
            time.sleep(delay)
            counts["pacedWaitMs"] += round(1000 * delay)


@contextmanager
def paced(db, guard):
    pace = ReadPacer(db, guard)
    token = pacing.set(pace)
    try:
        yield pace.counts
    finally:
        pacing.reset(token)
        if pace.recover:
            pace.phase("done")
            print("usage phases " + json.dumps({"readBytes": pace.stages, "stats": pace.counts,
                  "idleSeconds": 180 - getattr(guard, "idle_left", 180)}), flush=True)

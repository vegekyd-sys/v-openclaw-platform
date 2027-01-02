"""Optional physical read pacing for the guarded, local-only delta cache."""
from collections import Counter
from contextlib import contextmanager
from pathlib import Path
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
        self.counts = Counter()
        self.guard = guard
        self.last = physical_bytes()
        self.due = self.next_sample = time.monotonic()

    def __call__(self):
        now = time.monotonic()
        if now < self.next_sample:
            return
        self.guard()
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
        if self.db.in_transaction:
            self.db.commit()
            counts["pacedCommits"] += 1
        while True:
            self.guard()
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

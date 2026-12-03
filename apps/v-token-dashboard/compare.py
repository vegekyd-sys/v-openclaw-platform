"""Compare two snapshots by day, user and session (prints counts and totals only, no names).

  python3 compare.py OLD.json.gz NEW.json.gz

For the switch from SSH collection to local collection: both should agree on every complete
day both cover. The newer snapshot's last day is partial and later events can still arrive,
so the last shared day is reported but not counted as a difference.
"""
import collections
import gzip
import hashlib
import json
import sys


def load(path):
    with gzip.open(path, "rt") as source:
        return json.load(source)


def totals(data):
    days = collections.defaultdict(lambda: [0, set(), set()])
    for row in data["rows"]:
        day = days[row[0]]
        day[0] += row[10]
        day[1].add(row[2])
        day[2].add(row[3])
    return days


def main(old_path, new_path):
    old, new = totals(load(old_path)), totals(load(new_path))
    shared = sorted(set(old) & set(new))
    differ = 0
    for day in shared:
        a, b = old[day], new[day]
        same = a[0] == b[0] and a[1] == b[1] and len(a[2]) == len(b[2])
        partial = day == shared[-1]
        if not same and not partial:
            differ += 1
        users = hashlib.sha256(json.dumps(sorted(b[1] ^ a[1])).encode()).hexdigest()[:8] if a[1] != b[1] else "-"
        print(f"{day}  tokens {a[0]:>14,} -> {b[0]:>14,}  users {len(a[1]):>4} -> {len(b[1]):>4} (diff {users})"
              f"  sessions {len(a[2]):>6} -> {len(b[2]):>6}  {'same' if same else 'partial day' if partial else 'DIFFERENT'}")
    print(f"{len(shared)} shared days, {differ} complete days differ")
    return 1 if differ else 0


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    sys.exit(main(*sys.argv[1:]))

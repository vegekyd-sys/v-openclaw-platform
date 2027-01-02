"""Local-only, transactional source cache and incremental usage aggregation.

Keep scan order (first response wins). A changed response can invalidate another
file via a mirror, launch or CLI binding. Only add a cached subtotal when ALL
its contributors and their order are unchanged and no event crossed the window.
"""
from collections import defaultdict
from contextlib import closing, contextmanager
import json
import os
import sqlite3

from collect import (PROGRESS_BYTES, Cache, Ledger, Recorder, boundary, claude_logs,
                     guarded, pacing, pack, phase, unpack)


SCHEMA = """
CREATE TABLE IF NOT EXISTS source(
 id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, ident TEXT NOT NULL,
 header BLOB NOT NULL, verified INTEGER, UNIQUE(kind,ident));
CREATE INDEX IF NOT EXISTS source_audit ON source(verified,id) WHERE verified IS NOT NULL;
CREATE TABLE IF NOT EXISTS payload(
 id INTEGER PRIMARY KEY REFERENCES source(id) ON DELETE CASCADE, data BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS subtotal(
 id INTEGER PRIMARY KEY, members BLOB NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL,
 oldest REAL, pending REAL, data BLOB NOT NULL);
PRAGMA user_version=1;
"""
CLI = ("claude",)
REUSED = object()


def describe(ops):
    """Record every key consulted by Ledger.report and the Claude matcher.
    Names alone do not affect counts; preserve their global replay order separately.
    """
    links = set()
    names = {}
    for op, args in guarded(ops):
        if op == "name":
            user, name, actor = args
            if name or user not in names:
                names[user] = (name, actor)
        elif op == "describe":
            sid, key, _ = args
            links.add(("sid", sid))
            if (key.split(":") + ["", ""])[2] == "subagent":
                links.add(("child", key))
        elif op == "default_route":
            links.add(("sid", args[0]))
        elif op == "launch":
            links.add(("child", args[0]))
        elif op == "turn_route":
            links.add(("turn", args[0]))
            links.add(("sid", args[1][2]))
        elif op == "usage":
            _, identity, route, provider, _, turn, _, _ = args
            links.add(("response", identity))
            links.add(("sid", route[2]))
            if turn:
                links.add(("turn", turn))
            if provider == "claude-cli":
                links.add(CLI)
        elif op == "rollout":
            _, identity, _, session, _, _, _, turn = args
            links.update((("response", identity), ("sid", session), ("turn", turn)))
        elif op != "zero":
            raise ValueError("unknown usage operation")
    return links, names


class Components:
    def __init__(self):
        self.parents = {}
        self.owner = {}

    def root(self, n):
        while self.parents[n] != n:
            self.parents[n] = self.parents[self.parents[n]]
            n = self.parents[n]
        return n

    def add(self, n, links):
        self.parents[n] = n
        for link in links:
            other = self.owner.setdefault(link, n)
            self.parents[self.root(other)] = self.root(n)

    def groups(self):
        self.owner.clear()
        groups = defaultdict(list)
        for n in guarded(self.parents):
            groups[self.root(n)].append(n)
        return groups.values()


class Partition(Ledger):
    def __init__(self, start, end):
        super().__init__(start, end)
        self.oldest = self.pending = None

    def observe(self, ts):
        if ts >= self.end:
            self.pending = ts if self.pending is None else min(ts, self.pending)
        elif ts >= self.start:
            self.oldest = ts if self.oldest is None else min(ts, self.oldest)

    def add_claude_responses(self, responses, route, child=False):
        for ts, *_ in responses.values():
            self.observe(ts)
        super().add_claude_responses(responses, route, child)


def generation_events(db, sid, after, last, save=None):
    # The caller rechecks generation after the final page. Appends beyond
    # the original frontier are intentionally left for the next round.
    query = """SELECT seq,event_json FROM transcript_events
               WHERE session_id=? AND seq>? AND seq<=? ORDER BY seq"""
    if not pacing.get():
        yield from db.execute(query, (sid, after, last))
        return
    size = 0
    while last is not None and after < last:
        rows = db.execute(query + " LIMIT 16", (sid, after, last)).fetchall()
        if not rows:
            raise RuntimeError("transcript frontier disappeared")
        after = rows[-1][0]
        boundary()
        yield from rows
        if save and after < last:
            size += sum(len(raw) for _, raw in rows)
            if size >= PROGRESS_BYTES:
                save(after)
                size = 0


def existing_ids(db, table):
    if not pacing.get():
        return {i for i, in guarded(db.execute(f"SELECT id FROM {table}"))}
    ids = set()
    after = None
    while True:
        where, params = ("", ()) if after is None else ("WHERE id>?", (after,))
        page = db.execute(f"SELECT id FROM {table} {where} ORDER BY id LIMIT 256", params).fetchall()
        if not page:
            return ids
        after = page[-1][0]
        ids.update(i for i, in page)
        boundary()


class DeltaCache(Cache):
    def __init__(self, db, now, full=False):
        super().__init__(now=now)
        self.db = db
        self.full = full
        self.buffered = 0
        self.counts.update(dict(payloadBytesRead=0, payloadBytesWritten=0,
                                sourcesWritten=0, groupsComputed=0, groupsReused=0))
        self.components = Components()
        self.names = Ledger(0, 0)
        self.unseen = existing_ids(db, "source")
        self.expired = existing_ids(db, "subtotal")
        # Spread verification of old marks over separate rounds. Never start
        # a scheduled all-source rebuild just because midnight passed.
        self.audit = set() if full else {i for i, in db.execute(
            "SELECT id FROM source WHERE kind!='claude' AND verified<=? ORDER BY verified,id LIMIT 128",
            (int(now)-86400,))}

    def prepare_agent(self, db):
        self.has_archive_hash = any(r[1] == "archive_sha256" for r in db.execute(
            "PRAGMA table_info(session_transcript_archives)"))
        self.watermarks = bool(db.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='transcript_rewrite_watermarks'").fetchone())

    def session(self, db, path, agent, window, marks):
        # OpenClaw rotates generation inside destructive replacement transactions
        # and preserves it on append. Read generation and frontier in one statement.
        sid = window[0]
        marker = db.execute("""
            SELECT generation, (SELECT seq FROM transcript_events WHERE session_id=?
                                ORDER BY seq DESC LIMIT 1)
            FROM transcript_rewrite_watermarks WHERE session_id=?""", (sid, sid)).fetchone() if self.watermarks else None
        if not marker or not marker[0]:
            return super().session(db, path, agent, window, marks)
        generation, last = marker
        key = (str(path), sid, generation)
        mark = (window, last)
        entry = self.lookup("session", key, mark)
        if entry and entry["mark"] == mark:
            self.counts["sessionsReused"] += 1
            return REUSED
        resume = entry and entry["mark"][0] == window and entry["resume"]
        if resume and last is not None and resume[0] < last:
            recorder = Recorder(unpack(entry["ops"]))
            after, state = resume[0], unpack(resume[1])
            self.counts["sessionsResumed"] += 1
        else:
            recorder = Recorder()
            after, state = -2**63, None
            self.counts["sessionsRead"] += 1
        def save(seq):
            if db.execute("SELECT generation FROM transcript_rewrite_watermarks WHERE session_id=?",
                          (sid,)).fetchone() != (generation,):
                raise RuntimeError("transcript generation changed during collection")
            self.put("session", key, dict(mark=(window, seq, "incomplete"), ops=pack(recorder.ops),
                                          resume=(seq, pack(state))), unfinished=True)

        if state is None:
            state = ({}, {})
        events = generation_events(db, sid, after, last,
                                   save if getattr(pacing.get(), "recover", False) else None)
        meter = pacing.get()
        profile = getattr(getattr(meter, "guard", None), "park_io", False)
        if profile:
            phase("generationTail" if after > -2**63 else "generationBuild")
            meter.counts["generationTails" if after > -2**63 else "generationBuilds"] += 1
        state = recorder.read_events(agent, window, events, state)
        if profile:
            phase("sessions")
        if db.execute("SELECT generation FROM transcript_rewrite_watermarks WHERE session_id=?",
                      (sid,)).fetchone() != (generation,):
            raise RuntimeError("transcript generation changed during collection")
        # Store continuation even for old windows: a late append must not reread all history.
        self.put("session", key, dict(mark=mark, ops=pack(recorder.ops),
                                      resume=(last, pack(state)) if last is not None else None))
        return REUSED

    def load(self, i):
        data, = self.db.execute("SELECT data FROM payload WHERE id=?", (i,)).fetchone()
        self.counts["payloadBytesRead"] += len(data)
        return unpack(data)

    def find(self, kind, key):
        return self.db.execute("SELECT id,header FROM source WHERE kind=? AND ident=?",
                               (kind, json.dumps(key, ensure_ascii=False))).fetchone()

    def lookup(self, kind, key, mark):
        row = self.find(kind, key)
        if self.full:
            return None
        if not row:
            return None
        i, header = row
        if i in self.audit:
            self.counts["sourcesAudited"] += 1
            return None
        info = unpack(header)
        if info["mark"] != mark:
            return self.load(i)
        self.register(i, info)
        return dict(mark=mark, ops=REUSED, partial=info["partial"], malformed=info["malformed"])

    def get(self, kind, key):
        row = self.find(kind, key)
        if self.full:
            return None
        if not row:
            return None
        i, header = row
        if i in self.audit:
            self.counts["sourcesAudited"] += 1
            return None
        if kind == "archive":
            self.register(i, unpack(header))
            return REUSED
        return self.load(i)

    def register(self, i, header):
        self.unseen.discard(i)
        if i in self.components.parents:
            raise ValueError("duplicate usage source")
        self.components.add(i, header["links"])
        for user, (name, actor) in header["names"].items():
            self.names.name(user, name, actor)

    def put(self, kind, key, value, *, unfinished=False):
        if value is REUSED or isinstance(value, dict) and value["ops"] is REUSED:
            return
        old = self.find(kind, key)
        if kind == "claude":
            if old and not self.full and old[0] not in self.audit and unpack(old[1]) == value[0]:
                self.unseen.discard(old[0])
                return
            header = value[0]
        else:
            archive = kind == "archive"
            links, names = ([], {}) if unfinished else describe(unpack(value if archive else value["ops"]))
            header = dict(links=links, names=names, archive=archive,
                          mark=None if archive else value["mark"],
                          partial=False if archive else value.get("partial", False),
                          malformed=0 if archive else value.get("malformed", 0))
        if old:
            self.unseen.discard(old[0])
        # A native generation or archive checksum supersedes age-based verification.
        trusted = (kind == "session" and len(key) == 3) or (kind == "archive" and len(key) == 8)
        verified = None if trusted else int(self.now)
        i = self.db.execute("INSERT OR REPLACE INTO source(kind,ident,header,verified) VALUES(?,?,?,?)",
                            (kind, json.dumps(key, ensure_ascii=False), pack(header), verified)).lastrowid
        data = pack(value)
        self.db.execute("INSERT INTO payload VALUES(?,?)", (i, data))
        self.counts["payloadBytesWritten"] += len(data)
        if unfinished:
            # A longer mark can never be mistaken for a complete source by
            # either reader. No group membership or subtotal until completion.
            self.db.commit()
            self.buffered = 0
            pacing.get().committed()
            pacing.get().progress()
            return
        if not old and getattr(pacing.get(), "recover", False):
            pacing.get().pending_new += 1
        self.counts["sourcesWritten"] += 1
        # Only complete input records are checkpointed. Every replacement
        # gets a fresh id, so older subtotal signatures can never accept it.
        self.buffered += len(data)
        if not self.full and (self.buffered >= 8*1024*1024 or self.counts["sourcesWritten"] % 128 == 0):
            self.db.commit()
            if getattr(pacing.get(), "recover", False):
                pacing.get().committed()
            self.db.execute("BEGIN IMMEDIATE")
            self.buffered = 0
            self.counts["inputCheckpoints"] += 1
        if kind != "claude":
            self.register(i, header)

    def prune(self):
        self.counts["sourcesRemoved"] += len(self.unseen)
        self.db.executemany("DELETE FROM source WHERE id=?", ((i,) for i in guarded(self.unseen)))
        self.db.executemany("DELETE FROM subtotal WHERE id=?", ((i,) for i in guarded(self.expired)))


class DeltaLedger(Ledger):
    def replay(self, ops):
        # DeltaCache.put has registered the source. Resolve all cross-file
        # dependencies before choosing which ops to replay.
        pass

    def read_claude(self, projects):
        self.projects = projects
        self.logs = list(claude_logs(projects, self.start))
        if not self.logs:
            return
        for path in guarded(self.binding_sources):
            self.read_bindings(path)
        phase("claude")
        links = {CLI}
        self.log_marks = []
        for path, children in guarded(self.logs):
            cid = path.stem
            bindings = sorted(self.claude_bindings.get(cid, ()))
            links.update(("sid", sid) for sid in bindings)
            links.add(("sid", "claude-cli/" + cid))
            self.log_marks.append((str(path), bindings))
            for p in [path, *children]:
                st = p.stat()
                self.log_marks.append((str(p), st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns))
                if p != path:
                    meta = p.with_suffix(".meta.json")
                    if meta.is_file():
                        info = meta.stat()
                        self.log_marks.append((info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns))
                    else:
                        self.log_marks.append(None)
        self.cache.components.add(0, links)

    def subtotal(self, ids):
        cache = self.cache
        key = ids[0]
        cache.expired.discard(key)
        cli = 0 in ids
        signature = (ids, self.log_marks if cli else None)
        row = cache.db.execute("SELECT members,start,end,oldest,pending,data FROM subtotal WHERE id=?",
                               (key,)).fetchone()
        if row and not cache.full:
            members, start, end, oldest, pending, data = row
            if (start <= self.start and end <= self.end and
                    (oldest is None or oldest >= self.start) and
                    (pending is None or pending >= self.end) and unpack(members) == signature):
                cache.counts["groupsReused"] += 1
                if cli:
                    for i, in cache.db.execute("SELECT id FROM source WHERE kind='claude'"):
                        cache.unseen.discard(i)
                return unpack(data)
        part = Partition(self.start, self.end)
        for i in guarded(ids):
            if not i:
                continue
            boundary()
            value = cache.load(i)
            ops = unpack(value if isinstance(value, bytes) else value["ops"])
            for op, args in guarded(ops):
                if op in ("usage", "zero"):
                    part.observe(args[0])
                elif op == "rollout":
                    part.observe(args[2])
                getattr(part, op)(*args)
        if cli:
            part.cache = cache
            part.claude_bindings = self.claude_bindings
            part.read_claude(self.projects, self.logs)
        report = part.report()
        del report["names"], report["start"], report["end"]
        cache.db.execute("INSERT OR REPLACE INTO subtotal VALUES(?,?,?,?,?,?,?)",
                         (key, pack(signature), self.start, self.end, part.oldest, part.pending, pack(report)))
        cache.counts["groupsComputed"] += 1
        return report

    def report(self):
        rows, reasons, workloads = [], [], {}
        self.stats["claudeReplacedSummaries"] = self.stats["attributedChildren"] = 0
        for ids in guarded(self.cache.components.groups()):
            boundary()
            group = self.subtotal(ids)
            self.stats.update(group["stats"])
            rows.extend(group["rows"])
            reasons.extend(group["unknownReasons"])
            workloads.update(group["workloads"])
        self.cache.prune()
        return dict(start=self.start, end=self.end, stats=self.stats, names=self.cache.names.names,
                    workloads=workloads, rows=sorted(rows), unknownReasons=sorted(reasons))


@contextmanager
def store(path):
    # Stage is shared with the publisher, but the cache contains private
    # attribution state. Set restrictive permissions before SQLite opens it.
    fd = os.open(path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    os.close(fd)
    with closing(sqlite3.connect(path, timeout=1)) as db:
        if db.execute("PRAGMA user_version").fetchone()[0] not in (0, 1):
            raise ValueError("unknown usage cache format")
        db.execute("PRAGMA foreign_keys=ON")
        db.execute("PRAGMA cache_size=-16384")
        if not db.execute("PRAGMA user_version").fetchone()[0]:
            db.executescript(SCHEMA)
        with db:
            db.execute("BEGIN IMMEDIATE")
            yield db

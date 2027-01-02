"""Read V's usage on the source host. Stdout contains only compressed usage metadata."""
import argparse
import bisect
import collections
import datetime as dt
import gzip
import hashlib
import json
import pickle
import sqlite3
import subprocess
import sys
import time
from contextlib import closing, contextmanager
from contextvars import ContextVar
from pathlib import Path

BEIJING = dt.timezone(dt.timedelta(hours=8))
UNKNOWN = "未归属"
SYSTEM = "系统任务"


def timestamp(value):
    if isinstance(value, (int, float)):
        return value / 1000 if value > 1e11 else value
    return dt.datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()


checkpoint = ContextVar("usage_checkpoint", default=None)
pacing = ContextVar("usage_pacing", default=None)


PROGRESS_BYTES = 32 * 1024**2


def phase(name):
    meter = pacing.get()
    if getattr(meter, "recover", False):
        meter.phase(name)


def boundary():
    # Only call when all source SQL statements have completed, never from
    # guarded(), a SQLite progress handler, or an open cursor iterator.
    pace = pacing.get()
    if pace:
        pace()


def file_lines(stream):
    if not pacing.get():
        yield from stream
        return
    while True:
        parts = []
        while True:
            chunk = stream.readline(256 * 1024)
            if not chunk:
                if parts:
                    yield b"".join(parts)
                return
            parts.append(chunk)
            boundary()
            if chunk.endswith(b"\n"):
                yield b"".join(parts)
                break


@contextmanager
def database(path, *, timeout=3, steps=10000, binding_scan=False):
    check = checkpoint.get()
    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=timeout)) as db:
        if not check:
            yield db
            return
        # Never pause inside a rollback-journal read or outside the wide scan.
        if binding_scan and not pacing.get() and getattr(check, "pause_left", 0):
            if db.execute("PRAGMA journal_mode").fetchone()[0].lower() == "wal":
                check = check.wal_step
        # SQLite translates callback exceptions into "interrupted". Preserve the reason.
        stopped = []

        def progress():
            try:
                check()
            except Exception as exc:
                stopped.append(exc)
                return 1
            return 0

        db.set_progress_handler(progress, steps)
        try:
            yield db
        except sqlite3.Error:
            if stopped:
                raise stopped[0] from None
            raise


def guarded(rows):
    check = checkpoint.get()
    if check is None:
        yield from rows
        return
    for row in rows:
        check()
        yield row


def token_counts(usage, native=False):
    def number(key):
        value = usage.get(key, 0)
        if value is None:
            return 0
        if type(value) is not int or value < 0:
            raise ValueError("invalid token counter")
        return value
    if native:
        read, write = number("cached_input_tokens"), number("cache_write_input_tokens")
        plain = number("input_tokens") - read - write
        output, key = number("output_tokens"), "total_tokens"
    else:
        plain, read, write, output = (number(k) for k in ("input", "cacheRead", "cacheWrite", "output"))
        key = "totalTokens"
    parts = (max(0, plain), read, write, output)
    total = number(key) if usage.get(key) is not None else sum(parts)
    return (*parts, total)


def checked_counts(usage, native=False):
    """token_counts, or None for an invalid counter: that only fails a run whose window has it."""
    try:
        return token_counts(usage, native)
    except ValueError:
        return None


def text_hashes(message):
    content = message.get("content") or []
    blocks = [content] if isinstance(content, str) else [
        block["text"] for block in content if isinstance(block, dict) and block.get("type") == "text" and block.get("text")]
    return {(len(text.strip()), hashlib.sha256(text.strip().encode()).digest()) for text in blocks if text.strip()}


def claude_turns(path, cli_id):
    # Keep usage and fingerprints only. Each streamed content block can repeat
    # the same API message and its usage counters.
    turns = []
    current = {}
    tools = set()
    with path.open("rb") as stream:
        for line in guarded(file_lines(stream)):
            if not line.endswith(b"\n"):
                break
            event = json.loads(line)
            if event.get("sessionId") != cli_id:
                continue
            message = event.get("message") or {}
            content = message.get("content") or []
            if event.get("type") == "user":
                if current and not event.get("isMeta") and (isinstance(content, str) or
                        not any(b.get("type") == "tool_result" for b in content)):
                    turns.append((current, tools))
                    current, tools = {}, set()
                continue
            usage = message.get("usage")
            mid = message.get("id")
            if event.get("type") != "assistant" or not mid or not usage or not message.get("model"):
                continue
            counts = token_counts(dict(input=usage.get("input_tokens"), output=usage.get("output_tokens"),
                                       cacheRead=usage.get("cache_read_input_tokens"),
                                       cacheWrite=usage.get("cache_creation_input_tokens")))
            if not counts[-1]:
                continue
            ts = timestamp(event["timestamp"])
            old = current.get(mid)
            hashes = text_hashes(message)
            if old:
                ts = min(ts, old[0])
                parts = tuple(map(max, zip(old[2][:4], counts[:4])))
                counts = (*parts, sum(parts))
                hashes.update(old[3])
            current[mid] = (ts, message["model"], counts, hashes, timestamp(event["timestamp"]))
            tools.update(b["id"] for b in content if isinstance(b, dict) and b.get("type") == "tool_use" and b.get("id"))
    if current:
        turns.append((current, tools))
    return turns


def claude_logs(projects, start):
    for path in guarded(sorted(projects.glob("*/*.jsonl"))):
        children = sorted((path.with_suffix("") / "subagents").rglob("*.jsonl"))
        if max(p.stat().st_mtime for p in [path, *children]) >= start:
            yield path, children


def paged_scan(db, table, fields, source, *, size, select, args=()):
    # All-or-nothing on ONE connection. Do not persist data_version, or
    # assume that a per-row timestamp records deletion, rebinding or rewrite.
    if db.in_transaction:
        return None
    info = db.execute(f"PRAGMA table_list({table})").fetchone()
    if not info or info[2] != "table" or info[4] or any(
            r[1].lower() == "rowid" for r in db.execute(f"PRAGMA table_xinfo({table})")):
        return None
    version = db.execute("PRAGMA data_version").fetchone()
    found = []
    after = None
    while True:
        where, params = ("", args) if after is None else ("WHERE w.rowid>?", (*args, after))
        page = db.execute(f"""SELECT w.rowid,{fields} FROM {source}
                              {where} ORDER BY w.rowid LIMIT {size}""", params).fetchall()
        if not page:
            break
        after = page[-1][0]
        found.extend(select(page))
        boundary()
    if version == db.execute("PRAGMA data_version").fetchone():
        return found
    # Concurrent commits: discard ALL partial results. Use the original
    # single statement on warmed pages, with no sleep and no retry loop.
    return None


def window_rows(db, start):
    fields = """w.session_id,w.channel,w.account_id,w.session_key,c.channel,c.account_id,
                c.kind,c.native_direct_user_id,w.transcript_updated_at,w.updated_at"""
    source = """session_windows w LEFT JOIN conversations c
                ON c.conversation_id=w.primary_conversation_id"""
    match = "coalesce(w.transcript_updated_at,w.updated_at)>=?"
    query = f"SELECT {fields} FROM {source} WHERE {match}"
    if pacing.get():
        # The original traversal order selects first-wins duplicates. Only
        # split a rowid scan with a unique or primary-key lookup on the right.
        plan = list(db.execute("EXPLAIN QUERY PLAN " + query, (start,)))
        primary = [r[1] for r in db.execute("PRAGMA table_info(conversations)") if r[5]]
        if plan and plan[0][3] == "SCAN w" and primary == ["conversation_id"]:
            rows = paged_scan(db, "session_windows", f"{match},{fields}", source, size=64,
                              args=(start,), select=lambda page: (row[2:] for row in page if row[1]))
            if rows is not None:
                return rows
    return db.execute(query, (start,)).fetchall()


def binding_id(entry):
    node = json.loads(entry)
    return ((node.get("cliSessionIds") or {}).get("claude-cli") or node.get("claudeCliSessionId")
            or ((node.get("cliSessionBindings") or {}).get("claude-cli") or {}).get("sessionId"))


def binding_rows(db):
    match = "entry_json LIKE '%claude-cli%' OR entry_json LIKE '%claudeCliSessionId%'"
    query = f"SELECT current_session_id,entry_json FROM session_nodes WHERE {match}"
    # CASE over every row defeats an existing partial index on the exact
    # predicate. Leave the SQL planner in charge when it can use that index.
    indexed = getattr(pacing.get(), "recover", False) and any(
        r[3].startswith("SCAN session_nodes USING INDEX ") for r in db.execute("EXPLAIN QUERY PLAN " + query))
    if pacing.get() and not indexed:
        fields = f"current_session_id,CASE WHEN {match} THEN entry_json END"
        rows = paged_scan(db, "session_nodes", fields, "session_nodes w", size=8,
                          select=lambda page: ((sid, binding_id(raw)) for _, sid, raw in page if raw is not None))
        if rows is not None:
            yield from rows
            return
    for sid, raw in db.execute(query):
        yield sid, binding_id(raw)


class Ledger:
    def __init__(self, start, end):
        self.start, self.end = start, end
        self.openclaw, self.native, self.legacy = {}, {}, {}
        self.routes = collections.defaultdict(set)
        self.binding_sources = []
        self.claude_bindings = collections.defaultdict(set)
        self.claude_defaults = {}
        self.claude_summaries = {}
        self.claude_responses = {}
        self.claude_replaced = set()
        self.names = {}
        self.session_keys = {}
        self.session_kinds = {}
        self.launches = collections.defaultdict(set)
        self.stats = collections.Counter()
        self.cache = Cache()

    def route(self, channel, account, actor, name, session):
        if actor:
            user = json.dumps([channel, account or "", actor], ensure_ascii=False, separators=(",", ":"))
            self.name(user, name, actor)
        else:
            user = SYSTEM if channel == "cron" else UNKNOWN
        return channel or UNKNOWN, user, session

    # Every change a source reader makes to the ledger goes through one of these methods
    # (Recorder.OPS), so a source's effect can be kept and replayed in the same order.
    def name(self, user, name, actor):
        self.names[user] = (name or self.names.get(user) or actor)

    def describe(self, session, key, kind):
        self.session_keys[session] = key
        if kind:
            self.session_kinds[session] = kind

    def default_route(self, session, route):
        self.claude_defaults.setdefault(session, route)

    def launch(self, child, launch):
        self.launches[child].add(launch)

    def turn_route(self, turn, route):
        self.routes[turn].add(route)

    def zero(self, ts):
        if self.start <= ts < self.end:
            self.stats["zeroOrMissing"] += 1

    def usage(self, ts, identity, route, provider, model, turn, counts, summary):
        if not self.start <= ts < self.end:
            return
        if counts is None:
            raise ValueError("invalid token counter")
        if provider == "claude-cli":
            self.claude_summaries[identity] = summary
        self.openclaw.setdefault(identity, (ts, route, provider, model, counts, turn))

    def rollout(self, kind, key, ts, session, provider, model, counts, turn):
        if not self.start <= ts < self.end:
            return
        if counts is None:
            raise ValueError("invalid token counter")
        (self.native if kind == "native" else self.legacy).setdefault(
            key, (ts, session, provider, model, counts, turn))

    def replay(self, ops):
        if isinstance(ops, bytes):
            ops = unpack(ops)
        for op, args in guarded(ops):
            getattr(Ledger, op)(self, *args)

    def read_bindings(self, path):
        phase("bindings")
        agent = path.parent.parent.name
        with database(path, steps=256, binding_scan=True) as db:
            if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='session_nodes'").fetchone():
                for sid, cid in binding_rows(db):
                    if sid and cid:
                        self.claude_bindings[cid].add(agent + "/" + sid)

    def read_agent(self, path):
        agent = path.parent.parent.name
        cache = self.cache
        with database(path) as db:
            self.stats["agentDatabases"] += 1
            self.binding_sources.append(path)
            phase("windows")
            cache.prepare_agent(db)
            rows = window_rows(db, self.start * 1000)
            windows = [row[:8] for row in rows]
            metadata = {row[0]: row for row in windows}
            phase("sessions")
            for window, row in guarded(zip(windows, rows)):
                boundary()
                self.replay(cache.session(db, path, agent, window, row[8:]))
            phase("archives")
            archive_hash = "archive_sha256" if cache.has_archive_hash else "NULL"
            for rowid, sid, key, encoding, created, size, checksum in db.execute(f"""
                    SELECT rowid,session_id,session_key,encoding,created_at,length(archive_blob),{archive_hash}
                    FROM session_transcript_archives WHERE created_at>=? ORDER BY created_at DESC
                    """, (self.start * 1000,)).fetchall():
                check = checkpoint.get()
                if check:
                    check()
                boundary()
                window = metadata.get(sid, (sid, None, None, key, None, None, None, None))
                ident = (str(path), rowid, sid, created, size, encoding, window)
                if checksum is not None:
                    ident += (checksum,)
                ops = cache.get("archive", ident)
                if ops is None:
                    blob, = db.execute("SELECT archive_blob FROM session_transcript_archives WHERE rowid=?",
                                       (rowid,)).fetchone()
                    if encoding == "zstd":
                        raw = subprocess.run(["zstd", "-qd", "--stdout"], input=blob, stdout=subprocess.PIPE,
                                             check=True).stdout
                    elif encoding == "identity":
                        raw = blob
                    elif encoding == "gzip":
                        raw = gzip.decompress(blob)
                    else:
                        raise ValueError("unsupported transcript archive encoding")
                    recorder = Recorder()
                    recorder.read_events(agent, window, enumerate(raw.splitlines()))
                    ops = pack(recorder.ops)
                    cache.counts["archivesRead"] += 1
                cache.put("archive", ident, ops)
                self.replay(ops)
                self.stats["archiveVersions"] += 1

    def read_events(self, agent, window, events, state=None):
        """Read one transcript in order. state (returned) continues it with later events."""
        sid, ch, account, key, cch, caccount, kind, peer = window
        kind_key = (key.split(":") + ["", "", ""])[2]
        known_routes = ("cron", "subagent", "dashboard", "feishu", "wecom", "msteams", "telegram", "dingtalk-connector")
        base = ch or cch or (kind_key if kind_key in known_routes else UNKNOWN)
        session = agent + "/" + sid
        self.describe(session, key, kind)
        default = self.route(base, account or caccount, peer if kind == "direct" else None, None, session)
        self.default_route(session, default)
        parents, runs = state if state is not None else ({}, {})
        for seq, raw in guarded(events):
            event = json.loads(raw)
            m = event.get("message") or {}
            meta = m.get("__openclaw") or {}
            parent = event.get("parentId")
            route = parents.get(parent, default)
            role = m.get("role")
            mirror = meta.get("mirrorOrigin") == "codex-app-server"
            turn = (meta.get("mirrorIdentity") or "").partition(":")[0] if mirror else ""
            run = meta.get("runId")
            if role == "user":
                ident = meta.get("senderIdentity") or {}
                transport = meta.get("transport") or {}
                actor = meta.get("senderId") if ident.get("senderKind") in (None, "human") else None
                if actor:
                    route = self.route(transport.get("channel") or ident.get("pluginId") or base,
                                       ident.get("accountId") or account or caccount,
                                       actor, meta.get("senderName"), session)
                else:
                    route = default
                if run:
                    runs[run] = route if runs.get(run, route) == route else (base, UNKNOWN, session)
            elif run:
                route = runs.get(run, route)
            if role == "assistant" and m.get("openclawAutomation"):
                route = (base, SYSTEM, session)
            if role == "toolResult" and m.get("toolName") == "sessions_spawn" and not m.get("isError"):
                details = m.get("details") or {}
                child = details.get("childSessionKey")
                if child and details.get("status") == "accepted" and details.get("mode") == "run":
                    self.launch(child, (details.get("runId"), route))
            if event.get("id"):
                parents[event["id"]] = route
            if turn:
                self.turn_route(turn, route)
            if role != "assistant" or m.get("api") == "openclaw-transcript":
                continue
            ts = timestamp(event.get("timestamp") or m["timestamp"])
            counts = checked_counts(m.get("usage") or {})
            if counts is not None and not any(counts):
                self.zero(ts)
                continue
            provider = sys.intern(m.get("provider") or "未知")
            model = sys.intern(m.get("responseModel") or m.get("model") or "未知")
            response = m.get("responseId")
            identity = (provider, response) if response else (("mirror", meta["mirrorIdentity"], provider)
                       if turn else (agent, event.get("id") or (sid, seq), ts))
            self.usage(ts, identity, route, provider, model, turn, counts,
                       text_hashes(m) if provider == "claude-cli" else None)
        return parents, runs


    def match_claude_summary(self, near, ts, hashes, counts, bindings):
        corroborated, timely, direct, metered = set(), set(), set(), set()
        for summary_ts, key in near:
            _, route, _, _, summary_counts, _ = self.openclaw[key]
            common = hashes & self.claude_summaries[key]
            bound = route[2] in bindings
            close = abs(summary_ts - ts) <= 5
            same_input = summary_counts[:3] == counts[:3] and any(counts[:3])
            if common and close and same_input:
                corroborated.add(key)
            elif common and close and (bound or any(length >= 16 for length, _ in common)):
                timely.add(key)
            elif common and bound:
                direct.add(key)
            elif close and bound and same_input:
                metered.add(key)
        candidates = corroborated or timely or metered or direct
        return candidates if len(candidates) == 1 else set()

    def read_claude(self, projects, logs=None):
        # Index transcript summaries by time and model. A fingerprint match also
        # recovers an older CLI binding after OpenClaw has rotated the session.
        by_model = collections.defaultdict(list)
        for key in self.claude_summaries:
            ts, route, _, model, _, _ = self.openclaw[key]
            by_model[model].append((ts, key))
        for entries in by_model.values():
            entries.sort(key=lambda item: item[0])
        times = {model: [ts for ts, _ in entries] for model, entries in by_model.items()}

        for path, children in (claude_logs(projects, self.start) if logs is None else logs):
            cid = path.stem
            # Bindings are consumed only here. Defer all wide JSON scans until
            # the existing parent-or-child mtime gate admits the first log.
            # Old nodes can still own a new response, so never filter by updated_at.
            if self.binding_sources:
                for source in self.binding_sources:
                    self.read_bindings(source)
                self.binding_sources.clear()
            turns = self.cache.turns(path, cid)
            bindings = self.claude_bindings.get(cid, set())
            matches = []
            owners = set()
            for responses, _ in turns:
                matched = set()
                # The gateway CLI summary describes the final model response.
                for _, model, counts, hashes, ts in responses.values():
                    clock = times.get(model, [])
                    near = by_model[model][bisect.bisect_left(clock, ts-120):bisect.bisect_right(clock, ts+120)]
                    matched.update(self.match_claude_summary(near, ts, hashes, counts, bindings))
                matches.append(matched)
                owners.update(self.openclaw[key][1][2] for key in matched)
            sessions = owners | bindings
            if not sessions:
                continue  # Standalone Claude Code runs on the host are outside V.
            session = next(iter(sessions)) if len(sessions) == 1 else None
            default = self.claude_defaults.get(session, (UNKNOWN, UNKNOWN, session or "claude-cli/"+cid))
            tool_routes = {}
            for (responses, tools), matched in zip(turns, matches):
                routes = {self.openclaw[key][1] for key in matched}
                route = next(iter(routes)) if len(routes) == 1 else default
                self.claude_replaced.update(matched)
                self.add_claude_responses(responses, route)
                for tool in tools:
                    tool_routes[tool] = route
            for child in children:
                meta = child.with_suffix(".meta.json")
                tool = json.loads(meta.read_bytes()).get("toolUseId") if meta.is_file() else None
                route = tool_routes.get(tool, default)
                for responses, _ in self.cache.turns(child, cid):
                    self.add_claude_responses(responses, route, child=True)

    def add_claude_responses(self, responses, route, child=False):
        for mid, (ts, model, counts, _, _) in responses.items():
            if self.start <= ts < self.end:
                self.claude_responses.setdefault(mid, (ts, route, model, counts, child))

    def read_rollout(self, path, agent, resume=None, *, prefix, save=None):
        """Read a Codex rollout from resume's offset. Returns where to continue and whether
        the file ended in a partial line."""
        offset, state, previous = resume or (0, {}, None)
        keys = ("input_tokens", "cached_input_tokens", "cache_write_input_tokens", "output_tokens")
        partial = False
        # Skip large tool/output lines before JSON decoding. Only top-level type headers qualify.
        with path.open("rb") as stream:
            stream.seek(offset)
            saved = offset
            for line in guarded(file_lines(stream)):
                if save and offset - saved >= PROGRESS_BYTES:
                    # The next line has been fetched but not processed. Save
                    # only the complete lines preceding it.
                    save((offset, state, previous))
                    saved = offset
                if not line.endswith(b"\n"):
                    partial = True
                    break
                prefix.update(line)
                offset += len(line)
                if not any(tag in line[:160] for tag in (b'"session_meta"', b'"turn_context"',
                                                        b'"event_msg"', b'"token_usage_record"')):
                    continue
                if b'"event_msg"' in line[:160] and not any(tag in line[:240] for tag in
                        (b'"task_started"', b'"token_count"')):
                    continue
                try:
                    d = json.loads(line)
                except (ValueError, RecursionError):
                    # A newline commits even a damaged record. Never log private content.
                    # An unterminated tail above is different: retry it on the next append.
                    self.stats["malformedRolloutLines"] += 1
                    if b'"turn_context"' in line[:160] or b'"task_started"' in line[:240]:
                        state.pop("turn", None)
                        state.pop("model", None)
                        state.pop("started", None)
                    if b'"token_count"' in line[:240]:
                        previous = None
                    continue
                p = d["payload"]
                kind = d["type"]
                ts = timestamp(d["timestamp"])
                if kind == "session_meta":
                    state.update(session=p["id"], born=timestamp(p.get("timestamp") or d["timestamp"]),
                                 fork=bool(p.get("forked_from_id")), provider=p.get("model_provider") or "未知")
                elif kind == "turn_context":
                    state.update(turn=p.get("turn_id"), model=p.get("model") or "未知")
                elif kind == "event_msg" and p.get("type") == "task_started":
                    state.update(turn=p.get("turn_id"), started=timestamp(p.get("started_at") or d["timestamp"]))
                elif kind == "token_usage_record" or (kind == "event_msg" and p.get("type") == "token_count"):
                    turn = p.get("turn_id") or state.get("turn")
                    session = state.get("session")
                    if not turn or not session:
                        continue
                    if kind == "token_usage_record":
                        usage = p.get("usage") or {}
                        dest, rid = "native", p.get("response_id")
                        if not rid:
                            continue
                    else:
                        info = p.get("info") or {}
                        total = info.get("total_token_usage")
                        if not total:
                            continue
                        reset = not previous or any(total.get(k, 0) < previous.get(k, 0) for k in ("input_tokens", "output_tokens"))
                        usage = (info.get("last_token_usage") or {}) if reset else {
                            k: max(0, total.get(k, 0) - previous.get(k, 0)) for k in keys}
                        previous = total
                        dest, rid = "legacy", (turn, total.get("input_tokens"), total.get("output_tokens"))
                    if state.get("fork") and state.get("started", 0) < state["born"]:
                        continue
                    counts = checked_counts(usage, native=True)
                    # A zero total is never counted, in any window.
                    if counts is None or counts[-1]:
                        provider = sys.intern(state["provider"])
                        self.rollout(dest, (provider, rid), ts, sys.intern(agent + "/" + session), provider,
                                     sys.intern(state.get("model", "未知")), counts, sys.intern(turn))
        return (offset, state, previous), partial

    def read_home(self, home, agent):
        dbpath = home / "state_5.sqlite"
        if dbpath.is_file():
            with database(dbpath) as conn:
                paths = {Path(r[0]) for r in conn.execute(
                    "SELECT rollout_path FROM threads WHERE updated_at>=?", (self.start,))}
        else:
            paths = {p for folder in ("sessions", "archived_sessions") for p in (home / folder).rglob("*.jsonl")
                     if p.stat().st_mtime >= self.start}
        for path in sorted(paths):
            boundary()
            if not path.is_file():
                self.stats["missingRollouts"] += 1
                continue
            ops, partial = self.cache.rollout(path, agent)
            self.replay(ops)
            if partial:
                self.stats["partialLines"] += 1
            self.stats["rollouts"] += 1

    def report(self):
        groups = collections.defaultdict(lambda: [0] * 6)
        workloads = {}
        inherited = set()
        why = collections.defaultdict(int)

        def add(ts, route, provider, model, counts, reason=None):
            channel, user, session = route
            key = self.session_keys.get(session, "")
            kind = (key.split(":") + ["", "", ""])[2]
            if kind == "subagent" and user == UNKNOWN:
                launches = self.launches.get(key, set())
                if len(launches) == 1:
                    _, (parent_channel, parent_user, _) = next(iter(launches))
                    if parent_user != UNKNOWN and parent_channel != "subagent":
                        channel, user = parent_channel, parent_user
                        inherited.add(session)
            workloads[session] = {"subagent": "子代理", "cron": "定时任务"}.get(kind, "普通会话" if key else "原生会话")
            if channel in ("cron", "subagent"):
                channel = "内部任务"
            route = channel, user, session
            day = dt.datetime.fromtimestamp(ts, BEIJING).date().isoformat()
            if user == UNKNOWN:
                if kind == "subagent":
                    reason = "子代理缺少唯一可追溯的发起人"
                elif self.session_kinds.get(session) in ("group","channel"):
                    reason = "群聊回合缺少唯一发送人"
                reason = reason or "会话缺少可核实的发送人"
                why[(day, channel, session, provider, model, reason)] += counts[-1]
            group = groups[(day, *route, provider, model)]
            for i, value in enumerate((*counts, 1)):
                group[i] += value
            if sum(counts[:4]) != counts[4]:
                self.stats["componentMismatch"] += 1

        exact = {r[-1] for r in self.native.values()}
        covered = set()
        for rows, legacy in ((self.native, False), (self.legacy, True)):
            for ts, session, provider, model, counts, turn in rows.values():
                if legacy and turn in exact:
                    continue
                routes = self.routes.get(turn, set())
                concrete = {r for r in routes if r[1] not in (UNKNOWN, SYSTEM)}
                # A mirrored user/assistant pair can have unequal attribution. Only use
                # a known sender when all copies belong to the same OpenClaw session.
                if len({r[2] for r in routes}) == 1 and len(concrete) == 1:
                    route = next(iter(concrete))
                elif len(routes) == 1:
                    route = next(iter(routes))
                else:
                    route = (UNKNOWN, UNKNOWN, session)
                reason = None
                if not routes:
                    reason = "原生回合找不到对应的 V 会话"
                elif len(routes) > 1 and route[1] == UNKNOWN:
                    reason = "同一原生回合有多个来源"
                add(ts, route, provider, model, counts, reason)
                self.stats["nativeLegacy" if legacy else "nativeResponses"] += 1
                covered.add(turn)
        for ts, route, model, counts, child in self.claude_responses.values():
            add(ts, route, "claude-cli", model, counts)
            self.stats["claudeChildResponses" if child else "claudeMainResponses"] += 1
        self.stats["claudeReplacedSummaries"] = len(self.claude_replaced)
        for identity, (ts, route, provider, model, counts, turn) in self.openclaw.items():
            if identity in self.claude_replaced:
                continue
            if provider == "claude-cli":
                self.stats["claudeFallbackSummaries"] += 1
            if (turn and turn in covered) or identity in self.native:
                self.stats["replacedMirrors"] += 1
                continue
            add(ts, route, provider, model, counts)
            self.stats["transcriptResponses"] += 1
        self.stats["attributedChildren"] = len(inherited)
        return dict(start=self.start, end=self.end, stats=self.stats, names=self.names, workloads=workloads,
                    unknownReasons=[[*key, total] for key, total in sorted(why.items())],
                    rows=[[*key, *values] for key, values in sorted(groups.items())])


class Recorder(Ledger):
    """Runs a reader with no window and keeps its ledger changes as replayable ops.
    The window applies on replay (usage and rollout check it), so one recording serves
    every later window that still covers the source."""
    OPS = ("name", "describe", "default_route", "launch", "turn_route", "zero", "usage", "rollout")

    def __init__(self, ops=None):
        super().__init__(float("-inf"), float("inf"))
        self.ops = [] if ops is None else ops


for _op in Recorder.OPS:
    setattr(Recorder, _op, lambda self, *args, _op=_op: self.ops.append((_op, args)))


def pack(ops):
    """Ops are kept pickled: a cache entry costs its bytes, not Python objects, until replayed."""
    return pickle.dumps(ops, protocol=pickle.HIGHEST_PROTOCOL)


unpack = pickle.loads


def hashed_events(rows, prefix):
    """Frame seq and payload, including non-billable events that affect routing."""
    for seq, raw in guarded(rows):
        data = raw.encode() if isinstance(raw, str) else raw
        prefix.update(seq.to_bytes(8, "big", signed=True))
        prefix.update(len(data).to_bytes(8, "big"))
        prefix.update(data)
        yield seq, raw


class Cache:
    """What each source contributed in the previous run (incremental collection).

    Unchanged transcripts, archives, rollouts and Claude logs are replayed from their ops.
    A transcript or rollout that only grew is read from where the previous run stopped; any
    other change rereads that source in full. A run without a previous cache (or with
    full=True) reads everything and gives the same report as before caching existed."""
    VERSION = 1
    RESUME = 2 * 86400  # keep reader state for sessions active this recently

    def __init__(self, previous=None, now=None):
        self.old = previous if isinstance(previous, dict) and previous.get("version") == self.VERSION else {}
        self.new = {"version": self.VERSION}
        self.now = time.time() if now is None else now
        self.counts = collections.Counter()

    def prepare_agent(self, db):
        self.has_archive_hash = False

    def get(self, kind, key):
        return self.old.get(kind, {}).get(key)

    def lookup(self, kind, key, mark):
        return self.get(kind, key)

    def put(self, kind, key, value):
        self.new.setdefault(kind, {})[key] = value

    def session(self, db, path, agent, window, marks):
        sid = window[0]
        ident = (str(path), sid)
        last, count = db.execute("SELECT max(seq),count(*) FROM transcript_events WHERE session_id=?",
                                 (sid,)).fetchone()
        mark = (window, last, count, marks)
        entry = self.lookup("session", ident, mark)
        query = "SELECT seq,event_json FROM transcript_events WHERE session_id=? AND seq>? ORDER BY seq"
        if entry and entry["mark"] == mark:
            self.counts["sessionsReused"] += 1
        else:
            # No trusted generation in this path. A new last seq does not
            # exclude a rewrite of an earlier event, even with the same tail.
            resume = entry and entry["mark"][0] == window and entry["resume"]
            prefix = hashlib.sha256()
            if resume and last is not None and last > resume[0]:
                rows = db.execute("""SELECT seq,event_json FROM transcript_events
                                     WHERE session_id=? AND seq<=? ORDER BY seq""", (sid, resume[0]))
                for _ in hashed_events(rows, prefix):
                    pass
                self.counts["sessionPrefixesChecked"] += 1
                if prefix.digest() != resume[2]:
                    resume = None
            else:
                resume = None
            if resume:
                recorder = Recorder(unpack(entry["ops"]))
                after, state = resume[0], unpack(resume[3])
                self.counts["sessionsResumed"] += 1
            else:
                prefix = hashlib.sha256()
                recorder = Recorder()
                after, state = -2**63, None
                self.counts["sessionsRead"] += 1
            events = hashed_events(db.execute(query, (sid, after)), prefix)
            state = recorder.read_events(agent, window, events, state)
            updated = max((value or 0) for value in marks) / 1000
            resume = None
            if last is not None and updated >= self.now - self.RESUME:
                resume = (last, count, prefix.digest(), pack(state))
            entry = {"mark": mark, "ops": pack(recorder.ops), "resume": resume}
        self.put("session", ident, entry)
        return entry["ops"]

    def rollout(self, path, agent):
        info = path.stat()
        ident = (str(path), agent)
        mark = (info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)
        entry = self.lookup("rollout", ident, mark)
        if entry and entry["mark"] in (mark, mark[:3]):
            self.counts["rolloutsReused"] += 1
        else:
            recorder = Recorder()
            resume = None
            prefix = None
            resumable = getattr(pacing.get(), "recover", False)
            partial_hit = resumable and entry and entry["mark"] == mark + ("incomplete",)
            if entry and entry.get("prefix") and entry["mark"][0] == info.st_ino and info.st_size > entry["mark"][1]:
                prefix = self.prefix(path, entry["resume"][0])
            if partial_hit:
                recorder.ops, resume = unpack(entry["ops"]), entry["resume"]
                # A hash object cannot be resumed from its digest. A future
                # growth must re-read the source before accepting any prefix.
                prefix = hashlib.sha256()
                self.counts["rolloutCheckpointsResumed"] += 1
            elif prefix is not None and prefix.digest() == entry["prefix"]:
                recorder.ops, resume = unpack(entry["ops"]), entry["resume"]
                self.counts["rolloutsResumed"] += 1
            else:
                prefix = hashlib.sha256()
                self.counts["rolloutsRead"] += 1
            if resume:
                recorder.stats["malformedRolloutLines"] = entry.get("malformed", 0)
            def save(position):
                current = path.stat()
                if mark != (current.st_ino, current.st_size, current.st_mtime_ns, current.st_ctime_ns):
                    return
                self.put("rollout", ident, dict(mark=mark + ("incomplete",), ops=pack(recorder.ops),
                         resume=position, partial=False, malformed=recorder.stats["malformedRolloutLines"],
                         prefix=None), unfinished=True)

            resume, partial = recorder.read_rollout(path, agent, resume, prefix=prefix,
                                                   save=save if resumable else None)
            entry = {"mark": mark, "ops": pack(recorder.ops), "resume": resume, "partial": partial,
                     "malformed": recorder.stats["malformedRolloutLines"],
                     "prefix": None if partial_hit else prefix.digest()}
        if entry.get("malformed"):
            self.counts["malformedRolloutLines"] += entry["malformed"]
        self.put("rollout", ident, entry)
        return entry["ops"], entry["partial"]

    def prefix(self, path, offset):
        """Only a growing file needs a second look at its committed prefix."""
        result = hashlib.sha256()
        check = checkpoint.get()
        with path.open("rb") as stream:
            while offset:
                if check:
                    check()
                block = stream.read(min(offset, 1024 * 1024))
                if not block:
                    return None
                boundary()
                result.update(block)
                self.counts["rolloutPrefixBytesChecked"] += len(block)
                offset -= len(block)
        return result

    def turns(self, path, cid):
        info = path.stat()
        ident = (str(path), cid)
        mark = (info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)
        entry = self.get("claude", ident)
        if not entry or entry[0] != mark:
            entry = (mark, claude_turns(path, cid))
            self.counts["claudeLogsRead"] += 1
        self.put("claude", ident, entry)
        return entry[1]


def collect(root, start, end, cache=None, *, ledger=None):
    if ledger is None:
        ledger = Ledger(start, end)
    if cache is not None:
        ledger.cache = cache
    sources = sorted((root / "agents").glob("*/agent/openclaw-agent.sqlite"))
    if not sources:
        raise RuntimeError("no OpenClaw agent databases")
    for p in sources:
        ledger.read_agent(p)
    phase("rollouts")
    for home in sorted((root / "agents").glob("*/agent/codex-home")):
        ledger.read_home(home, home.parent.parent.name)
    if ledger.cache.counts["malformedRolloutLines"]:
        ledger.stats["malformedRolloutLines"] = ledger.cache.counts["malformedRolloutLines"]
    phase("claude")
    ledger.read_claude(root.parent / ".claude" / "projects")
    phase("aggregate")
    return ledger.report()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("start", type=int)
    parser.add_argument("end", type=int)
    parser.add_argument("--root", type=Path, default=Path.home() / ".openclaw")
    args = parser.parse_args()
    snapshot = collect(args.root, args.start, args.end)
    sys.stdout.buffer.write(gzip.compress(json.dumps(snapshot, ensure_ascii=False).encode()))

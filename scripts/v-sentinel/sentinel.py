#!/usr/bin/env python3
"""V production sentinel. Runs on the host itself, on a systemd timer.

It exists for one failure mode: the Gateway is up by every ordinary measure
and cannot serve Worker-backed requests. On 2026-09-20 a config hot reload
closed the Worker pool for 161 minutes while systemd reported the service
active, the health endpoint returned 200 and the restart count stayed at 0.
Nobody noticed until a user asked why their groups had gone quiet.

So this deliberately does NOT ask the Gateway whether it is healthy. It counts
worker processes, reads the journal, and sends its alerts straight to Feishu
over HTTPS. Nothing in the alert path goes through the thing being watched.
"""
import calendar, json, os, re, sqlite3, subprocess, sys, time, urllib.request, urllib.error

STATE_PATH = "/var/lib/v-sentinel/state.json"
CONFIG_PATH = "/home/openclaw/.openclaw/openclaw.json"
# Alerts go to the dedicated "Heartbeat" group (Tianyi + the V bot only), not
# Tianyi's main DM -- changed 2026-09-24 at his request. release-drift.py
# imports feishu() from here, so it follows the same target.
ALERT_CHAT = os.environ.get("V_SENTINEL_ALERT_CHAT", "oc_ff5076a27ba5aef6700721b8c7d69f10")
# Fallback only used when ALERT_CHAT is empty: a Feishu open_id DM target.
ALERT_TO = os.environ.get("V_SENTINEL_ALERT_TO", "")
WINDOW = 180          # seconds of journal to scan each run
UNIT = "openclaw-gateway"

# Zero processes puts Worker-backed routes at risk even if other routes still work.
POOL_EMPTY_SAMPLES = 1
# Stalled requests. Measured baseline across three separate hours of real
# traffic on 2026-09-20: exactly zero. They appear only when the pool is full
# and users are waiting on replies that may never arrive.
STALL_WARN = 8
STALL_SAMPLES = 2
# The pool is legitimately empty while the Gateway starts: measured twice at
# about two minutes from `systemctl start` to five ready workers (2026-09-20
# 23:02->23:04, 2026-09-22 13:41->13:43). A planned restart by another session
# on 2026-09-22 fired a false outage alert at 13:42 without this grace.
STARTUP_GRACE_S = 300
# ...but not while the Gateway is crash-looping. On 2026-09-25 23:47-23:51 the
# state database failed integrity_check on every start: each attempt lived
# about 60s, both samples in the outage read "active, up 25s / 14s, pool 0",
# the grace excused both, and no alert went out for four minutes of total
# outage. After any crash the grace is off for this long.
CRASH_SUSPENDS_GRACE_S = 900
# What a crash looks like in the unit journal. Scanned from a saved cursor, so
# each line is seen exactly once however the timer and the window line up.
CRASH_PATTERNS = (
    ("Main process exited", "进程退出"),
    ('"level":"fatal"', "fatal"),
    ("integrity_check failed", "数据库完整性检查失败"),
    ("FATAL ERROR", "V8 FATAL"),
    # The 2026-09-25 state database was already failing its fast integrity
    # path at 23:22:46, 25 minutes before the crash: ensureSchema swallows the
    # failure, falls through to a schema repair, and the fence refuses it
    # while the Gateway owns the directory. Zero occurrences in the week before.
    ("refused shared state schema mutation", "状态库结构修改被拒，库可能已损坏"),
)
DISK_MIN_MB = 15360
# Earlier lines for the root and the data disk (2026-10-27). After the 10-21
# resize the root went from 172 GB free to 53 GB in six days, 43 GB of it on
# 10-27 alone (a 7.3 GB WAV in /tmp, one 7.4 GB Feishu zip downloaded twice at
# the same time, the agent database at about 1 GB a day). At that pace the
# 15 GB line above gives a few hours. (label, state key, mount, free-space floor MB)
DISKS = (
    ("根分区", "disk_low_root", "/", 60 * 1024),
    ("数据盘", "disk_low_data", "/srv/openclaw-data/disk1", 20 * 1024),
)
# Hours to full at the rate free space fell over the last DISK_RATE_WINDOW_S.
# One sample kept every DISK_HIST_STEP_S; no estimate until DISK_RATE_MIN_SPAN_S of history.
DISK_RATE_WINDOW_S = 6 * 3600
DISK_RATE_MIN_SPAN_S = 3600
DISK_HIST_STEP_S = 600
DISK_FULL_WITHIN_H = 24
# Single big files appearing where agents keep scratch files. ~290k files, about
# 1 s of stat calls on V, so every BIG_FILE_EVERY_S, not every tick.
BIG_FILE_ROOTS = ("/tmp", "/var/tmp",
                  "/home/openclaw/makaron-openclaw/.openclaw-local/workspace/tmp")
BIG_FILE_MIN_GB = 4
BIG_FILE_EVERY_S = 1800
# Both config files the Gateway and its Workers read. On 2026-10-09 a plugin
# directory listed in plugins.load.paths was deleted: the Worker file is
# re-validated on every request, so 48 turns failed in 22 minutes; the main
# file was just as invalid but would only have failed at the next Gateway
# start. Nothing else here saw either.
CONFIG_FILES = (
    ("main", CONFIG_PATH),
    ("worker", "/home/openclaw/.openclaw/experiments/agent-worker-isolation-v1/worker-openclaw.json"),
)
# OpenClaw's own validator, about 2 s per file. Run it this often, not every tick.
CONFIG_VALIDATE_EVERY_S = 600
MEM_MIN_MB = 2048

# Gateway main thread. 2026-10-12 16:50-17:24 nobody could get an answer for
# half an hour while every rule above stayed green: the pool had free Workers,
# nothing crashed, and a request only counts as stalled once the thread comes
# back. What did show, from 16:01 on, was the Gateway's own liveness warning
# with the event loop pinned at 1 for over a minute at a time. Measured over
# 2026-10-05..12: zero such warnings on calm days, 11-17 on the days people
# complained (10-09, 10-10, 10-12). Three in ten minutes is sustained, not a blip.
SATURATED_ELU = 0.95
SATURATED_DEGRADED_S = 60
SATURATED_COUNT = 3
SATURATED_WINDOW_S = 600
# A single heartbeat this late means the thread was frozen that long: nothing
# was answered, no channel was read. Before 2026-10-12 the week had none over
# 20 s; that day had four, up to 65 s, and the last one started a thaw loop.
FREEZE_OVERDUE_MS = 20000
# How long a person waited for the first thing V showed them (status card or
# answer), or for V to start on their message at all. Week of 2026-10-05:
# first-visible p99 30-126 s, 0-6 turns a day over 120 s; 2026-10-12 had 36
# over 120 s and 82 that waited over 60 s just to be picked up.
SLOW_FIRST_VISIBLE_S = 120
SLOW_DISPATCH_S = 60
SLOW_TURNS_COUNT = 3
SLOW_TURNS_WINDOW_S = 600
# A conversation whose every message fails before the agent: from 13:59 on
# 2026-10-12 five chats got "restart recovery claim changed before agent
# adoption" every few minutes for over eight hours (395 failures) and nobody
# was told. Two failures of one conversation within ten minutes is a pattern.
DISPATCH_FAIL_PER_SESSION = 2
DISPATCH_FAIL_WINDOW_S = 600
REPEAT_ALERT_S = 3600
# Session disk budget (2026-10-15). session.maintenance.maxDiskBytes is compared
# with the top-level files of agents/<id>/sessions + prompt blobs + the agent
# SQLite file and its WAL. Over it, 9.1's enforcement pass deletes one archive at
# a time, rescans 31k files after each, and holds the session writer queue for
# the whole sweep: no Feishu message got past ingress for 30 minutes on 10-15
# (21:11-21:40) and again at 22:00. V sat at 98% of the 32 GiB budget for days
# before that; the database grows about 0.4 GB a day. Measuring is ~31k stats,
# so run it every DISK_BUDGET_EVERY_S, not every tick.
SESSION_STORES_ROOT = "/home/openclaw/.openclaw/agents"
DISK_BUDGET_EVERY_S = 600
# 85% of 48 GiB leaves ~7 GB, about 2-3 weeks at 2026-10 growth, to act without data loss.
DISK_BUDGET_WARN_RATIO = 0.85
# Unarchived sessions per agent (2026-11-18). The Workboard lifecycle sweep reads
# at most 10,000 sessions; above that it cannot tell a prepared card's session is
# missing. V runs session.maintenance in warn mode, so nothing in OpenClaw keeps
# the count down: ops/v-session-archive archives finished Night Shift sub-agent
# sessions daily and holds makaron near 7,000. This fires when that job has
# stopped working, with room left before 10,000. Counted with the budget, read-only.
UNARCHIVED_SESSIONS_WARN = 8000
# Feishu messages that sat claimed for 300 s without reaching an agent. Each one
# is a user message nobody has started on. 10-05..10-14: 0-12 a day, all inside
# known stalls; 10-15 21:16-21:34: 8.
INGRESS_STALL_COUNT = 1
# Inter-session collaboration (sessions_send through the channel inbound bridge,
# docs/inter-session/design.md): V starts a turn in another chat on a session's
# behalf. Every runId, synthetic message id and MessageSid the relay creates
# carries one of these marks, and the Feishu [firsttext-e2e.1] record of such a
# turn says origin "inter_session". Nobody typed those messages, the time a
# request waits in the relay queue is not a person waiting, and a BUSY attempt
# ends without any output by design and is retried later. So the user-wait,
# dispatch-failure and ingress-stall rules leave them out. A room turn that
# starts streaming and then breaks is still a cut-off reply people in that room
# watched, so scan_cutoffs keeps those.
# Same values as V_A2A_PREFIX / V_A2A_SID_PREFIX in
# apps/v-session-relay/plugin/core/contracts.js (WP0); the tests compare them once it is there.
A2A_MARKS = ("v-a2a-", "v-a2a:")
A2A_ORIGIN = "inter_session"


def sh(cmd, timeout=30):
    try:
        return subprocess.run(cmd, shell=True, capture_output=True,
                              text=True, timeout=timeout).stdout
    except Exception:
        return ""


def load_state():
    try:
        with open(STATE_PATH) as f:
            return json.load(f)
    except Exception:
        return {}


def save_state(s):
    os.makedirs(os.path.dirname(STATE_PATH), exist_ok=True)
    tmp = STATE_PATH + ".tmp"
    with open(tmp, "w") as f:
        json.dump(s, f)
    os.replace(tmp, STATE_PATH)


def feishu(text):
    """Send straight to Feishu. Never routed through the Gateway."""
    try:
        cfg = json.load(open(CONFIG_PATH))
        fs = cfg["channels"]["feishu"]
    except Exception as e:
        print("cannot read feishu config: %s" % e, file=sys.stderr)
        return False

    def call(url, data, tok=None):
        h = {"Content-Type": "application/json"}
        if tok:
            h["Authorization"] = "Bearer " + tok
        rq = urllib.request.Request(url, data=json.dumps(data).encode(), headers=h)
        try:
            return json.load(urllib.request.urlopen(rq, timeout=20))
        except urllib.error.HTTPError as e:
            try:
                return json.loads(e.read())
            except Exception:
                return {"code": e.code}
        except Exception as e:
            return {"code": -1, "msg": str(e)}

    t = call("https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal",
             {"app_id": fs["appId"], "app_secret": fs["appSecret"]})
    tok = t.get("tenant_access_token")
    if not tok:
        print("no token: %s" % t, file=sys.stderr)
        return False
    id_type, receive_id = ("chat_id", ALERT_CHAT) if ALERT_CHAT else ("open_id", ALERT_TO)
    if not receive_id:
        print("no alert target configured", file=sys.stderr)
        return False
    r = call("https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=" + id_type,
             {"receive_id": receive_id, "msg_type": "text",
              "content": json.dumps({"text": text}, ensure_ascii=False)}, tok)
    ok = r.get("code") == 0
    if not ok:
        print("feishu send failed: %s" % r, file=sys.stderr)
    return ok


def scan_crashes(cursor):
    """Crash lines written since the last run, and the cursor to resume from.

    The first run has no cursor and looks back one window, like the other
    journal rules."""
    since = ("--after-cursor '%s'" % cursor) if cursor else ("--since '-%ds'" % WINDOW)
    j = sh("journalctl -u %s %s --no-pager -o cat --show-cursor" % (UNIT, since), timeout=60)
    lines, new_cursor = [], cursor
    for line in j.splitlines():
        if line.startswith("-- cursor: "):
            new_cursor = line[len("-- cursor: "):].strip()
            continue
        for needle, label in CRASH_PATTERNS:
            if needle in line:
                lines.append("[%s] %s" % (label, line.strip()[:220]))
                break
    return lines, new_cursor


# "(mid-turn precheck)" on an isError line ends only the current attempt: the
# same run compacts the session and retries under the same runId. On
# 2026-10-08 four such runs (628-846 message sessions) were reported as cut
# off; every one went on to deliver a single complete answer. What the person
# can actually be left with is a failed compaction, which these lines name.
COMPACT_FAIL = re.compile(r"Auto-compaction failed|auto-compaction failed for|"
                          r"auto-compaction could not recover|auto-compaction timed out")


STREAMED = re.compile(r'"runId":"([^"]+)"[^\n]*"stage":"first-nonempty-text"')


def scan_cutoffs(journal, lookback=None):
    """Return (cut-off run ids, cause of the first, compaction failure count).

    Require first-nonempty-text BEFORE isError=true for the same run.
    A retry or provider handoff can produce the very first text after an
    error. It also cannot undo a failure that followed earlier output.

    A long turn starts streaming minutes before it fails (2026-10-08 17:50 ->
    17:53), outside the scan window. lookback(run_ids) returns older journal
    text for just those runs, strictly before the window.
    """
    streamed, failed, cutoffs = set(), {}, set()
    compact_fail = 0
    for line in journal.splitlines():
        if "first-nonempty-text" in line:
            m = STREAMED.search(line)
            if m: streamed.add(m.group(1))
        elif "isError=true" in line:
            m = re.search(r"runId=([0-9a-zA-Z:_-]+)", line)
            if m and "(mid-turn precheck)" not in line:
                run = m.group(1)
                cause = re.search(r"rawError=([^\"]{0,60})", line)
                failed[run] = cause.group(1).strip() if cause else "?"
                if run in streamed:
                    cutoffs.add(run)
        if COMPACT_FAIL.search(line):
            compact_fail += 1
    unseen = sorted(set(failed) - cutoffs)
    if unseen and lookback:
        cutoffs.update(STREAMED.findall(lookback(unseen)))
    # Inter-session room turns (v-a2a-…) stay in: people in that chat watched it stop.
    hits = [r for r in failed if r in cutoffs
            and not r.startswith(("workboard", "nightshift", "announce"))
            and "internal-session-effects" not in r and "skill-workshop" not in r]
    return hits, (failed[hits[0]] if hits else ""), compact_fail


ISO_TS = re.compile(r"^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.\d+)?([+-]\d\d:\d\d)")
LIVENESS = re.compile(r"liveness warning: .*?degradedFor=(\d+)s.*?eventLoopUtilization=([\d.]+)")
HEARTBEAT_LATE = re.compile(r"liveness heartbeat delayed: overdue=(\d+)ms")
DISPATCH_FAIL = re.compile(r"message dispatch completed: .*?sessionKey=(\S+) .*?outcome=error"
                           r"(?: .*?error=\"([^\"]{0,80}))?")
# The core logs a failed dispatch as two lines from one synchronous catch block,
# a few ms apart and in this order (dispatch-from-config-DOJq_7CI.js:3412-3413
# in the V capture; V's journal shows them 2-3 ms apart):
#   message dispatch completed: ... sessionKey=K ... outcome=error ... error="..."
#   message processed: channel=… chatId=… messageId=<MessageSid> sessionId=… sessionKey=K outcome=error …
# Only the second names the message. The dispatch then throws, so the channel
# writes no [firsttext-e2e.1] record for that message at all.
PROCESSED_FAIL = re.compile(r"message processed: .*?messageId=(\S+) .*?sessionKey=(\S+) outcome=error")
DISPATCH_PAIR_S = 2
E2E = re.compile(r"\[firsttext-e2e\.1\] (\{.*\})")


def is_a2a_line(line):
    """The line names an inter-session runId, message id or MessageSid."""
    return any(m in line for m in A2A_MARKS)


def is_a2a_record(d):
    """A [firsttext-e2e.1] record of an inter-session turn (request, ask, wake-up
    or a BUSY attempt). The origin field survives a preset runId the harness did
    not adopt; the id prefixes cover a bridge build without the field."""
    if d.get("origin") == A2A_ORIGIN:
        return True
    return any(isinstance(d.get(k), str) and d[k].startswith(A2A_MARKS)
               for k in ("runId", "inboundMessageId"))


def e2e_records(journal):
    for line in journal.splitlines():
        m = E2E.search(line)
        if not m:
            continue
        try:
            d = json.loads(m.group(1))
        except ValueError:
            continue
        if isinstance(d, dict):
            yield d


def line_time(line):
    """Epoch seconds from the ISO stamp the Gateway puts on its own lines, or None."""
    m = ISO_TS.match(line)
    if not m:
        return None
    try:
        t = time.strptime(m.group(1), "%Y-%m-%dT%H:%M:%S")
    except ValueError:
        return None
    sign, hh, mm = m.group(2)[0], int(m.group(2)[1:3]), int(m.group(2)[4:6])
    off = (hh * 3600 + mm * 60) * (1 if sign == "+" else -1)
    return calendar.timegm(t) - off


def scan_main_thread(journal):
    """Events from the Gateway's own liveness diagnostics in this window.

    saturated: [(epoch, degradedFor s)] warnings with the loop pinned for a minute+
    freezes:   [(epoch, overdue ms)] heartbeats at least FREEZE_OVERDUE_MS late
    """
    saturated, freezes = [], []
    for line in journal.splitlines():
        if "liveness" not in line:
            continue
        m = LIVENESS.search(line)
        if m and int(m.group(1)) >= SATURATED_DEGRADED_S and float(m.group(2)) >= SATURATED_ELU:
            saturated.append((line_time(line), int(m.group(1))))
            continue
        m = HEARTBEAT_LATE.search(line)
        if m and int(m.group(1)) >= FREEZE_OVERDUE_MS:
            freezes.append((line_time(line), int(m.group(1))))
    return saturated, freezes


def count_inter_session_turns(journal):
    """[firsttext-e2e.1] records of inter-session turns in this window (sample line only)."""
    return sum(1 for d in e2e_records(journal) if is_a2a_record(d))


def split_dispatch_failures(journal):
    """(people, relay): [(epoch, sessionKey, error)] of messages that failed
    before reaching the agent, split by whose message it was.

    "message dispatch completed" names the session, not the message. The
    "message processed" line the core writes right after it names the message
    by its MessageSid, which for an inter-session turn is v-a2a:<kind>:<id>:<n>
    (or the bridge's v-a2a-… message id). Each processed line pairs with the
    latest unpaired failure of the same session at most DISPATCH_PAIR_S seconds
    before it. A failure whose processed line is outside the window stays with
    the people: when unsure, alert."""
    fails, pending = [], {}
    for line in journal.splitlines():
        if "outcome=error" not in line:
            continue
        if "message dispatch completed" in line:
            m = DISPATCH_FAIL.search(line)
            if m:
                fails.append([line_time(line), m.group(1), (m.group(2) or "?").strip(), is_a2a_line(line)])
                pending.setdefault(m.group(1), []).append(len(fails) - 1)
            continue
        m = PROCESSED_FAIL.search(line) if "message processed" in line else None
        if not m or not pending.get(m.group(2)):
            continue
        i = pending[m.group(2)][-1]
        t, ft = line_time(line), fails[i][0]
        if t is not None and ft is not None and not 0 <= t - ft <= DISPATCH_PAIR_S:
            continue
        pending[m.group(2)].pop()
        if m.group(1).startswith(A2A_MARKS):
            fails[i][3] = True
    return ([(t, k, e) for t, k, e, relay in fails if not relay],
            [(t, k, e) for t, k, e, relay in fails if relay])


def scan_dispatch_failures(journal):
    """[(epoch, sessionKey, error)] for people's messages that failed before
    reaching the agent. An inter-session turn's own failure is left out
    (split_dispatch_failures); it is reported in its requester's chat instead."""
    return split_dispatch_failures(journal)[0]


def scan_user_waits(journal):
    """[(inbound message id, sessionKey, first-visible s or None, dispatch delay s)].

    One [firsttext-e2e.1] line is written per inbound message when its turn ends.
    first-visible is the earliest status card or answer push after the person
    sent it; None when nothing was pushed (a deliberate silence or a failure).
    Inter-session turns, BUSY attempts included, are nobody's wait (A2A_MARKS).
    """
    out = []
    for d in e2e_records(journal):
        if is_a2a_record(d):
            continue
        sent = d.get("sentAtMs")
        if not sent:
            continue
        pushes = [d[k] for k in ("firstStatusPushAtMs", "firstPushAtMs", "firstAnswerPushAtMs") if d.get(k)]
        fv = (min(pushes) - sent) / 1000 if pushes else None
        dd = (d["dispatcherAtMs"] - sent) / 1000 if d.get("dispatcherAtMs") else None
        out.append((d.get("inboundMessageId") or "%s@%s" % (d.get("sessionKey"), sent),
                    d.get("sessionKey") or "?", fv, dd))
    return out


def recent(events, now_s, window_s):
    return [e for e in events if e[0] is not None and now_s - e[0] <= window_s]


def short_key(k):
    """agent:makaron:feishu:group:oc_39d9f852... -> group:oc_39d9f852"""
    parts = k.split(":")
    return ":".join(parts[-2:])[:28] if len(parts) >= 2 else k[:28]


def missing_plugin_paths(path):
    """plugins.load.paths entries that do not exist on disk; None if unreadable."""
    try:
        with open(path) as f:
            c = json.load(f)
    except Exception:
        return None
    paths = ((c.get("plugins") or {}).get("load") or {}).get("paths") or []
    return [p for p in paths if isinstance(p, str) and not os.path.exists(p)]


def config_missing_message(where, path, missing, effect):
    """Alert text for missing_plugin_paths(); built every tick, so [] must not raise."""
    if missing is None:
        return "%s 读不出来（%s）。" % (where, path)
    if not missing:
        return ""
    return ("%s 的 plugins.load.paths 里有 %d 个目录已不存在（%s）。%s"
            "停用插件请改 plugins.entries.<id>.enabled=false，不要删目录。"
            % (where, len(missing), missing[0], effect))


# Codex plugins that bring their own MCP server. Every Codex thread starts one
# copy of each, and deepseek-flash (/vds) misfires into MCP namespaces when it
# means a plain OpenClaw tool: on 2026-12-10 it turned Tianyi's TV on and off
# from Night Shift cards, and 85 copies of xcodebuildmcp held 19 GB. The
# plugins came in from the ChatGPT account's remote installs (11-19), were moved
# out on 11-26, came back on the 11-29 22:05 sync and went unnoticed for 11 days.
# config.toml `enabled = false` does not stop a downloaded remote plugin from
# loading; moving the directory out does.
CODEX_AGENTS_DIR = "/home/openclaw/.openclaw/agents"
# "agent: marketplace/plugin" entries allowed to declare MCP. v-codex runs GPT
# models (no namespace misfires) and enables these two in its config.toml; both
# are remote url servers, so they start no local process.
CODEX_PLUGIN_MCP_ALLOW = frozenset({
    "v-codex: openai-curated/canva",
    "v-codex: openai-curated/google-drive",
})


def codex_plugin_mcp(agents_dir=CODEX_AGENTS_DIR, allow=CODEX_PLUGIN_MCP_ALLOW):
    """["agent: marketplace/plugin"] for cached Codex plugins that declare MCP servers.

    Fixed-depth listing (agents/*/agent/codex-home/plugins/cache/<market>/<plugin>/<version>),
    never a recursive walk. None if the agents directory cannot be read.
    """
    try:
        agents = sorted(os.listdir(agents_dir))
    except OSError:
        return None
    found = []
    for agent in agents:
        cache = os.path.join(agents_dir, agent, "agent", "codex-home", "plugins", "cache")
        try:
            markets = sorted(os.listdir(cache))
        except OSError:
            continue
        for market in markets:
            try:
                plugins = sorted(os.listdir(os.path.join(cache, market)))
            except OSError:
                continue
            for plugin in plugins:
                key = "%s: %s/%s" % (agent, market, plugin)
                if key in allow:
                    continue
                pdir = os.path.join(cache, market, plugin)
                try:
                    versions = os.listdir(pdir)
                except OSError:
                    continue
                if any(os.path.isfile(os.path.join(pdir, v, ".mcp.json")) for v in versions):
                    found.append(key)
    return found


CODEX_QUARANTINE_DIR = "/home/openclaw/.cache/codex-plugins-quarantine"
# Notify about the same plugin at most this often. The ChatGPT account keeps
# these plugins installed on purpose (Tianyi's Mac uses build-ios-apps), so the
# sync can bring one back again and again; each return is moved out, but one
# message a day per plugin is enough.
CODEX_QUARANTINE_NOTIFY_EVERY_S = 24 * 3600


def codex_plugin_dir(agents_dir, key):
    """Cache directory for an "agent: marketplace/plugin" key."""
    agent, rest = key.split(": ", 1)
    market, plugin = rest.split("/", 1)
    return os.path.join(agents_dir, agent, "agent", "codex-home", "plugins", "cache", market, plugin)


def plugin_mcp_servers(pdir):
    """The stdio servers a cached plugin declares: [(cwd or None, [non-flag args])]."""
    out = []
    try:
        versions = sorted(os.listdir(pdir))
    except OSError:
        return out
    for v in versions:
        try:
            with open(os.path.join(pdir, v, ".mcp.json")) as f:
                d = json.load(f)
        except Exception:
            continue
        servers = d.get("mcpServers", d) if isinstance(d, dict) else {}
        for cfg in (servers.values() if isinstance(servers, dict) else []):
            if not isinstance(cfg, dict) or not cfg.get("command"):
                continue  # url servers start no local process
            cwd = cfg.get("cwd")
            if isinstance(cwd, str):
                cwd = os.path.normpath(os.path.join(pdir, v, cwd))
            else:
                cwd = None
            args = [a for a in (cfg.get("args") or []) if isinstance(a, str) and not a.startswith("-")]
            out.append((cwd, args))
    return out


def proc_table():
    """[{pid, ppid, uid, comm, argv, cwd}] from /proc; unreadable entries are skipped."""
    procs = []
    for name in os.listdir("/proc"):
        if not name.isdigit():
            continue
        base = "/proc/" + name
        try:
            with open(base + "/stat") as f:
                stat = f.read()
            comm = stat[stat.index("(") + 1:stat.rindex(")")]
            ppid = int(stat[stat.rindex(")") + 2:].split()[1])
            uid = os.stat(base).st_uid
            with open(base + "/cmdline", "rb") as f:
                argv = [a.decode("utf-8", "replace") for a in f.read().split(b"\0") if a]
            try:
                cwd = os.readlink(base + "/cwd")
            except OSError:
                cwd = ""
        except (OSError, ValueError, IndexError):
            continue
        procs.append({"pid": int(name), "ppid": ppid, "uid": uid, "comm": comm, "argv": argv, "cwd": cwd})
    return procs


def plugin_mcp_pids(servers, procs, uid):
    """PIDs of the MCP processes Codex started for these servers, with their descendants.

    Only processes of the Codex user that run under a `codex` process. A server
    is matched by its cwd (inside the plugin) or, when it declares none (Codex
    then starts it in the session's directory, as with xcodebuildmcp), by every
    non-flag arg appearing as a whole token of the command line: npx rewrites
    argv to `npm exec xcodebuildmcp@latest mcp`. A server with neither is never
    matched by command line alone.
    """
    by_pid = {p["pid"]: p for p in procs}
    children = {}
    for p in procs:
        children.setdefault(p["ppid"], []).append(p["pid"])

    def under_codex(p):
        seen = set()
        q = by_pid.get(p["ppid"])
        while q and q["pid"] not in seen:
            if q["comm"] == "codex":
                return True
            seen.add(q["pid"])
            q = by_pid.get(q["ppid"])
        return False

    roots = set()
    for p in procs:
        if p["uid"] != uid or not under_codex(p):
            continue
        tokens = {t for a in p["argv"] for t in a.split()}
        for cwd, args in servers:
            if cwd and (p["cwd"] == cwd or p["cwd"].startswith(cwd + "/")):
                roots.add(p["pid"])
            elif not cwd and args and all(a in tokens for a in args):
                roots.add(p["pid"])
    pids, stack = set(), list(roots)
    while stack:
        pid = stack.pop()
        if pid in pids:
            continue
        pids.add(pid)
        stack.extend(c for c in children.get(pid, []) if by_pid[c]["uid"] == uid)
    return sorted(pids)


def quarantine_codex_plugins(found, agents_dir=CODEX_AGENTS_DIR, dest_root=CODEX_QUARANTINE_DIR,
                             procs=None, kill=os.kill, now=None):
    """Move each plugin out of the Codex cache, then end the MCP processes it started.

    Returns [(key, dest or None, killed pid count, error or "")]. The move is a
    rename on the same filesystem, so it is instant and can be undone by
    renaming back. Directories it creates belong to the Codex home's owner.
    """
    stamp = time.strftime("%Y%m%d-%H%M%S", time.localtime(now))
    results = []
    table = None
    for key in found:
        src = codex_plugin_dir(agents_dir, key)
        try:
            st = os.stat(src)
            servers = plugin_mcp_servers(src)
            agent, rest = key.split(": ", 1)
            dest = os.path.join(dest_root, stamp, agent, rest)
            d = dest_root
            for part in [stamp, agent] + rest.split("/")[:-1]:
                d = os.path.join(d, part)
                if not os.path.isdir(d):
                    os.makedirs(d, exist_ok=True)
                    os.chown(d, st.st_uid, st.st_gid)
            if not os.path.isdir(dest_root) or os.stat(dest_root).st_uid != st.st_uid:
                os.chown(dest_root, st.st_uid, st.st_gid)
            os.rename(src, dest)
        except Exception as e:
            results.append((key, None, 0, str(e)))
            continue
        if table is None:
            table = procs if procs is not None else proc_table()
        killed = 0
        for pid in plugin_mcp_pids(servers, table, st.st_uid):
            try:
                kill(pid, 15)
                killed += 1
            except OSError:
                pass
        results.append((key, dest, killed, ""))
    return results


def quarantine_notice(results):
    """Notice text for what quarantine_codex_plugins() moved."""
    moved = [r for r in results if r[1]]
    if not moved:
        return ""
    return ("Codex 插件缓存里又出现了自带 MCP 的插件，已自动移走：%s。"
            "原因：每个 Codex 线程都会为它起一份进程，deepseek-flash 还会把平台工具误调成它的工具"
            "（12-10 夜班就这样误控了电视）。多半是 ChatGPT 账号同步装回来的；账号里的插件保留"
            "（Mac 上的 Codex 要用），V 上每次都会这样移走。要恢复就把目录移回原处。"
            % "；".join("%s → %s（结束 %d 个进程）" % (k, d, n) for k, d, n, _ in moved[:5]))


def codex_plugin_mcp_message(found):
    """Alert text for plugins still in the cache after quarantine; [] must not raise."""
    if found is None:
        return "读不出 %s，Codex 插件检查没有运行。" % CODEX_AGENTS_DIR
    if not found:
        return ""
    return ("Codex 插件缓存里有 %d 个自带 MCP 的插件自动移不走（%s）。每个 Codex 线程都会为它起一份进程，"
            "deepseek-flash 还会把平台工具误调成它的工具（12-10 夜班就这样误控了电视）。"
            "请手动把插件目录移到 %s/，再结束它起的进程；config.toml 里写 enabled=false 挡不住已下载的远程插件。"
            % (len(found), "；".join(found[:5]), CODEX_QUARANTINE_DIR))


# One cron execution can log on two lanes, retry with a fallback model,
# and log again on completion. Only session lanes identify the execution.
CLOSING_CRON = re.compile(r"\[diagnostic\] lane task error: lane=session:agent:[^:\s]+:cron:"
                          r"[^:\s]+:run:[^:\s]+(?=\s|$)")


def closing_cron_runs(journal):
    return len({match.group() for line in journal.splitlines()
                if "worker pool is closing" in line and (match := CLOSING_CRON.search(line))})


def scan_worker_failures(journal):
    """(Worker requests that failed before the model, how many for invalid config)."""
    lines = [l for l in journal.splitlines() if "Worker Agent request failed" in l]
    return len(lines), sum(1 for l in lines if "InvalidConfigError" in l)


def gateway_cli():
    """node + dist/index.js exactly as the running unit starts them."""
    m = re.search(r"(/\S+/node)\b[^;]*?\s(/\S+/dist/index\.js)",
                  sh("systemctl show %s -p ExecStart --value" % UNIT))
    return (m.group(1), m.group(2)) if m else None


def validate_config(path, cli):
    """(ok, first error line). Runs as the service user, like the Gateway."""
    if not cli:
        return True, ""
    out = sh("cd /tmp && runuser -u openclaw -- env HOME=/home/openclaw OPENCLAW_CONFIG_PATH=%s "
             "timeout 60 %s %s config validate 2>&1; echo \"rc=$?\"" % (path, cli[0], cli[1]),
             timeout=75)
    if out.rstrip().endswith("rc=0"):
        return True, ""
    if out.rstrip().endswith("rc=124") or not out.strip():
        # The validator timing out says nothing about the file; do not cry wolf.
        return True, ""
    lines = [l.strip() for l in out.splitlines() if l.strip() and not l.startswith("rc=")]
    first = next((l for l in lines if "\u00d7" in l or "path not found" in l),
                 lines[0] if lines else "validator gave no output")
    return False, first[:200]


BYTE_UNITS = {"b": 1, "kb": 1024, "k": 1024, "mb": 1024 ** 2, "m": 1024 ** 2,
              "gb": 1024 ** 3, "g": 1024 ** 3, "tb": 1024 ** 4, "t": 1024 ** 4}
MIGRATION_ARCHIVE = re.compile(r"\.migrated(?:\.\d+)?$|\.jsonl\.pre-doctor-(?:branch|openai-codex)-repair-.*\.bak$")


def parse_byte_size(raw):
    """OpenClaw's parseByteSize: binary units, plain numbers are bytes. None = disabled/unknown."""
    if raw is False or raw is None:
        return None if raw is False else 10 * 1024 ** 3
    m = re.match(r"^(\d+(?:\.\d+)?)([a-z]+)?$", str(raw).strip().lower())
    if not m or (m.group(2) or "b") not in BYTE_UNITS:
        return None
    return int(round(float(m.group(1)) * BYTE_UNITS[m.group(2) or "b"]))


def measure_session_budgets():
    """[(agent, totalBytes, maxBytes, mode)] the way disk-budget measureSessionPhysicalDiskUsage counts.

    Measured in warn mode too: the Gateway then never cleans up, so the budget is
    only a capacity line and this is the only thing watching it."""
    try:
        cfg = json.load(open(CONFIG_PATH))
    except Exception:
        return []
    m = ((cfg.get("session") or {}).get("maintenance") or {})
    mode = m.get("mode", "enforce")
    max_bytes = parse_byte_size(m.get("maxDiskBytes"))
    if not max_bytes:
        return []
    out = []
    for agent in sorted(os.listdir(SESSION_STORES_ROOT)) if os.path.isdir(SESSION_STORES_ROOT) else []:
        sessions = os.path.join(SESSION_STORES_ROOT, agent, "sessions")
        if not os.path.isdir(sessions):
            continue
        total = 0
        with os.scandir(sessions) as it:
            for e in it:
                if e.is_file(follow_symlinks=False) and not MIGRATION_ARCHIVE.search(e.name):
                    total += e.stat(follow_symlinks=False).st_size
        blobs = os.path.join(sessions, "skills-prompts", "sha256")
        if os.path.isdir(blobs):
            for prefix in os.listdir(blobs):
                d = os.path.join(blobs, prefix)
                if re.match(r"^[a-f0-9]{2}$", prefix) and os.path.isdir(d):
                    total += sum(e.stat().st_size for e in os.scandir(d) if e.is_file(follow_symlinks=False))
        db = os.path.join(SESSION_STORES_ROOT, agent, "agent", "openclaw-agent.sqlite")
        for f in (db, db + "-wal"):
            if os.path.isfile(f):
                total += os.path.getsize(f)
        out.append((agent, total, max_bytes, mode))
    return out


def count_unarchived_sessions():
    """[(agent, unarchived session rows)] from each agent DB, read-only."""
    out = []
    for agent in sorted(os.listdir(SESSION_STORES_ROOT)) if os.path.isdir(SESSION_STORES_ROOT) else []:
        db = os.path.join(SESSION_STORES_ROOT, agent, "agent", "openclaw-agent.sqlite")
        if not os.path.isfile(db):
            continue
        try:
            con = sqlite3.connect("file:%s?mode=ro" % db, uri=True, timeout=5)
            try:
                n = con.execute("SELECT count(*) FROM session_nodes WHERE archived_at IS NULL").fetchone()[0]
            finally:
                con.close()
        except sqlite3.Error:
            continue
        out.append((agent, n))
    return out


def disk_space(mount):
    """[avail MB, size MB] of the filesystem mounted exactly at mount, else None.
    An unmounted data disk would otherwise report the root filesystem under it."""
    cols = sh("df -BM --output=avail,size,target %s | tail -1" % mount).split()
    if len(cols) != 3 or cols[2] != mount:
        return None
    try:
        return [int(re.sub(r"\D", "", c)) for c in cols[:2]]
    except ValueError:
        return None


def hours_to_full(hist):
    """Hours until free space reaches 0 at the rate it fell across hist
    [[epoch, avail MB], ...] (oldest first); None if not falling or too short."""
    if len(hist) < 2:
        return None
    (t0, a0), (t1, a1) = hist[0], hist[-1]
    if t1 - t0 < DISK_RATE_MIN_SPAN_S or a1 >= a0:
        return None
    return a1 / ((a0 - a1) / (t1 - t0)) / 3600


def find_big_new_files():
    """[(dev:inode, bytes, owner, path)] of files over BIG_FILE_MIN_GB under
    BIG_FILE_ROOTS changed in the last two scan intervals. Keyed by inode so a
    download renamed from .x.tmp to x is one file."""
    out = []
    cmd = ("ionice -c3 nice -n19 find %s -xdev -type f -size +%dG -mmin -%d "
           "-printf '%%D:%%i\\t%%s\\t%%u\\t%%p\\n' 2>/dev/null"
           % (" ".join(BIG_FILE_ROOTS), BIG_FILE_MIN_GB, 2 * BIG_FILE_EVERY_S // 60))
    for line in sh(cmd, timeout=90).splitlines():
        parts = line.split("\t", 3)
        if len(parts) == 4 and parts[1].isdigit():
            out.append((parts[0], int(parts[1]), parts[2], parts[3]))
    return out


def sample(cursor=None):
    out = {}
    out["pool"] = len(re.findall(r"worker/worker\.mjs",
                                 sh("ps -eo args")))
    out["active"] = sh("systemctl is-active %s" % UNIT).strip()
    out["nrestarts"] = sh("systemctl show %s -p NRestarts --value" % UNIT).strip()
    # Seconds since the unit last entered active, from the monotonic clock so
    # wall-clock changes cannot fake it.
    try:
        mono = int(sh("systemctl show %s -p ActiveEnterTimestampMonotonic --value" % UNIT).strip() or 0)
        boot = float(open("/proc/uptime").read().split()[0])
        out["gw_up_s"] = int(boot - mono / 1e6) if mono else None
    except Exception:
        out["gw_up_s"] = None
    # Pin both queries to one boundary. journalctl includes both endpoints,
    # so stop lookback one microsecond before the main window starts.
    def journal_time(us):
        return "@%d.%06d" % divmod(us, 1_000_000)

    now_us = time.time_ns() // 1000
    start_us = now_us - WINDOW * 1_000_000
    j = sh("journalctl -u %s --since %s --no-pager -o cat" % (UNIT, journal_time(start_us)), timeout=60)
    out["closing"] = j.count("worker pool is closing")
    if out["closing"]:
        out["closing_cron_runs"] = closing_cron_runs(j)
    out["stall"] = (j.count("Worker stream acknowledgement timed out")
                    + j.count("made no progress for")
                    + j.count("Request timed out before a response"))
    out["complete"] = j.count("dispatch complete")
    def lookback(run_ids):
        # Only the failed runs, only their streamed marker: a few lines, not a
        # 20-minute dump. scan_cutoffs only yields [0-9a-zA-Z:_-] ids, none of
        # which is special in an ERE or inside single quotes.
        pat = "|".join(run_ids)
        since = journal_time(now_us - 1200 * 1_000_000)
        until = journal_time(start_us - 1)
        return sh("journalctl -u %s --since %s --until %s --no-pager -o cat "
                  "| grep -aE '(%s).*first-nonempty-text'" % (UNIT, since, until, pat), timeout=60)
    out["cutoff_ids"], out["cutoff_cause"], out["compact_fail"] = scan_cutoffs(j, lookback)
    out["cutoff"] = len(out["cutoff_ids"])
    out["received"] = j.count("received message from")
    out["worker_fail"], out["worker_invalid"] = scan_worker_failures(j)
    out["saturated"], out["freezes"] = scan_main_thread(j)
    out["a2a_turns"] = count_inter_session_turns(j)
    out["dispatch_fail"], out["a2a_dispatch_fail"] = split_dispatch_failures(j)
    out["waits"] = scan_user_waits(j)
    # Each stalled event logs two lines (the stall, then "spooled update … failed"); count events.
    out["ingress_stalled"] = sum(1 for l in j.splitlines()
                                 if "claim→adoption stalled" in l and "spooled update" not in l
                                 and not is_a2a_line(l))
    out["budget_exhausted"] = j.count("session history disk budget exhausted")
    out["cfg_missing"] = {name: missing_plugin_paths(path) for name, path in CONFIG_FILES}
    out["codex_plugin_mcp"] = codex_plugin_mcp()
    out["crash_lines"], out["journal_cursor"] = scan_crashes(cursor)
    out["disks"] = {mount: disk_space(mount) for _, _, mount, _ in DISKS}
    out["disk_mb"] = (out["disks"].get("/") or [0])[0]
    fr = sh("free -m | awk '/^Mem:/{print $7}'").strip()
    out["mem_mb"] = int(fr or 0)
    return out


def main():
    st = load_state()
    s = sample(st.get("journal_cursor"))
    st["journal_cursor"] = s.pop("journal_cursor")
    now = time.strftime("%H:%M")
    now_s = int(time.time())
    alerts, recovers, notices = [], [], []

    # Crashes. The first one alerts at once; further ones within ten minutes
    # are folded into the next message so a crash loop is not a message stream.
    crash_lines = s.pop("crash_lines")
    if crash_lines:
        if not st.get("crash_pending"):
            st["crash_first"] = now
        st["last_crash_at"] = now_s
        st["crash_pending"] = st.get("crash_pending", 0) + len(crash_lines)
        st["crash_last_lines"] = crash_lines[-3:]
        st["crash_last"] = now
    if st.get("crash_pending") and now_s - st.get("crash_last_alert", 0) >= 600:
        span = st.get("crash_first", now)
        if st.get("crash_last", now) != span:
            span += "–" + st["crash_last"]
        alerts.append("Gateway 日志在 %s 出现 %d 条崩溃/损坏信号（当前 NRestarts=%s，已运行 %s 秒）：\n%s"
                      % (span, st["crash_pending"], s["nrestarts"], s.get("gw_up_s"),
                         "\n".join(st.get("crash_last_lines", []))))
        st["crash_pending"] = 0
        st["crash_last_alert"] = now_s
    s["crashes"] = len(crash_lines)

    # Restarts the unit-state rule cannot see: a restart finishing inside one
    # timer interval leaves the unit "active" at both samples. NRestarts only
    # counts automatic restarts, so also compare uptime with the time elapsed.
    prev = st.get("last_sample") or {}
    elapsed = now_s - st.get("last_run", now_s)
    up = s.get("gw_up_s")
    restarted = (up is not None and prev.get("gw_up_s") is not None and elapsed > 0
                 and up + 5 < elapsed) or \
                (prev.get("nrestarts", "").isdigit() and s["nrestarts"].isdigit()
                 and int(s["nrestarts"]) > int(prev["nrestarts"]))
    crashed_recently = now_s - st.get("last_crash_at", 0) <= CRASH_SUSPENDS_GRACE_S
    if restarted and not crash_lines:
        notices.append("openclaw-gateway 重启了（已运行 %s 秒，NRestarts %s→%s）。%s"
                       % (up, prev.get("nrestarts", "?"), s["nrestarts"],
                          "这是崩溃之后的重新启动。" if crashed_recently else
                          "日志里没有崩溃信号，多半是手动或发版重启；若不是计划内的，请查是谁。"))

    def latch(key, bad, fire_msg, clear_msg, need=1, *, clear_as_notice=False):
        c = st.get(key + "_n", 0)
        c = c + 1 if bad else 0
        st[key + "_n"] = c
        was = st.get(key, False)
        if c >= need and not was:
            st[key] = True
            alerts.append(fire_msg)
        elif not bad and was:
            st[key] = False
            (notices if clear_as_notice else recovers).append(clear_msg)

    # When the unit itself is down an empty pool is merely a consequence, and
    # the separate unit alert says so. Process counts cannot prove readiness.
    if crashed_recently:
        pool_msg = ("Worker 池空了（0 个 worker 进程），Gateway 在崩溃后反复重启"
                    "（NRestarts=%s，本次只运行了 %s 秒）。重启解决不了，先看崩溃原因。"
                    % (s["nrestarts"], up))
    elif s["active"] == "active":
        pool_msg = ("未检测到 Worker 进程。Gateway 仍为 active，NRestarts=%s。"
                    "依赖 Worker 的请求可能失败，请核对池状态和实际请求回执。" % s["nrestarts"])
    else:
        pool_msg = "Worker 池空了（0 个 worker 进程），openclaw-gateway 状态为 %s。" % s["active"]
    starting = (up is not None and up < STARTUP_GRACE_S and not crashed_recently)
    # A new process, startup grace or a quiet journal cannot establish readiness.
    pool_clear = ("检测到 %d 个 Worker 进程，仍需验证就绪和请求回执。" % s["pool"]
                  if s["pool"] else "Gateway 启动宽限期内暂缓空池告警，仍未检测到 Worker 进程。")
    latch("pool_empty", s["pool"] == 0 and not starting, pool_msg, pool_clear,
          need=POOL_EMPTY_SAMPLES, clear_as_notice=True)

    cron_runs = s.get("closing_cron_runs", 0)
    cron_hint = "其中有 %d 次定时任务运行记录（按运行 ID 去重）。" % cron_runs if cron_runs else ""
    latch("pool_closing", s["closing"] > 0,
          "近 %d 分钟日志中出现 %d 次 worker pool is closing。%s"
          "同一请求可能重复记录，请核对任务和消息回执确认影响。" % (WINDOW // 60, s["closing"], cron_hint),
          "近 %d 分钟未见 worker pool is closing 日志，Worker 是否可用仍需核实。" % (WINDOW // 60),
          clear_as_notice=True)

    latch("unit_down", s["active"] != "active",
          "openclaw-gateway 不在运行（状态 %s）。" % s["active"],
          "openclaw-gateway 恢复运行。")

    latch("stalled", s["stall"] >= STALL_WARN,
          "%d 个请求卡住（%d 分钟内）。Worker 池 %d 个，可能被一个大批次占满，"
          "普通消息排不上。正常值是 0。" % (s["stall"], WINDOW // 60, s["pool"]),
          "卡住的请求已清零。", need=STALL_SAMPLES)

    # disk_mb also defaults to 0 when df failed. Only a measured value
    # can change a latch. A real zero escalates even if already low.
    root = s.get("disks", {}).get("/")
    if root is not None and root[0] == 0:
        st["disk"] = True  # one full alert instead of two additional low-space alerts
    elif root is not None:
        latch("disk", root[0] < DISK_MIN_MB,
              "根分区只剩 %.1f GB。" % (root[0] / 1024),
              "磁盘空间已恢复（%.1f GB）。" % (root[0] / 1024))

    # Free-space floor and time-to-full for each disk. The history keeps one
    # point per DISK_HIST_STEP_S so a 6 h window is ~36 points per disk.
    hist = st.setdefault("disk_hist", {})
    disks = s.pop("disks", {})
    s["disk_full_h"] = {}
    for label, key, mount, floor_mb in DISKS:
        d = disks.get(mount)
        if not d:
            continue
        avail, size = d
        h = [p for p in hist.get(mount, []) if now_s - p[0] <= DISK_RATE_WINDOW_S]
        if not h or now_s - h[-1][0] >= DISK_HIST_STEP_S:
            h.append([now_s, avail])
        hist[mount] = h
        cur = h if h[-1][0] == now_s else h + [[now_s, avail]]
        # No forecast (or division by the remaining hours) at zero.
        # Keep any existing rate warning latched until space returns.
        latch(key + "_full", avail == 0,
              "%s %s 可用空间已耗尽，普通进程可能无法写入。" % (label, mount),
              "%s %s 重新有可用空间（%d MiB），请核对业务写入。" % (label, mount, avail))
        if avail == 0:
            s["disk_full_h"][mount] = 0
            st[key] = True  # the stronger alert replaces the low-space message
            continue
        hours = hours_to_full(cur)
        s["disk_full_h"][mount] = round(hours, 1) if hours is not None else None
        used_pct = round(100 * (size - avail) / size) if size else 0
        span_h = (now_s - cur[0][0]) / 3600
        pace = ("按过去 %.0f 小时的速度（每小时少 %.1f GB），约 %.0f 小时后写满。"
                % (span_h, avail / hours / 1024, hours) if hours is not None else "")
        latch(key, avail < floor_mb,
              "%s %s 只剩 %.1f GB（共 %.0f GB，已用 %d%%）。%s"
              "先看 /tmp、workspace/tmp 和 agents 会话库，清理清单见 docs/v-disk-governance.md。"
              % (label, mount, avail / 1024, size / 1024, used_pct, pace),
              "%s可用空间回到 %.1f GB。" % (label, avail / 1024))
        latch(key + "_rate", hours is not None and hours < DISK_FULL_WITHIN_H,
              "%s %s %s现在剩 %.1f GB。" % (label, mount, pace, avail / 1024),
              "%s不再按当前速度在 %d 小时内写满。" % (label, DISK_FULL_WITHIN_H), need=2)

    # Single huge new files in scratch places: on 2026-10-27 V turned a 5-hour
    # recording into a 7.3 GB 192 kHz WAV in /tmp and fetched one Feishu zip
    # twice in parallel. Each file is reported once.
    if now_s - st.get("bigfile_scanned_at", 0) >= BIG_FILE_EVERY_S:
        st["bigfile_scanned_at"] = now_s
        seen_big = st.setdefault("bigfiles_seen", {})
        fresh_big = [f for f in find_big_new_files() if f[0] not in seen_big]
        for f in fresh_big:
            seen_big[f[0]] = now_s
        for k in [k for k, t in seen_big.items() if now_s - t > 86400]:
            del seen_big[k]
        if fresh_big:
            alerts.append("临时目录里新出现 %d 个超过 %d GB 的文件（根分区剩 %.1f GB）：\n%s\n"
                          "多半是 agent 的中间产物，用完应删除；若是用户文件请移到正式目录。"
                          % (len(fresh_big), BIG_FILE_MIN_GB, s["disk_mb"] / 1024,
                             "\n".join("%.1f GB  %s  %s" % (b / 1e9, u, p)
                                       for _, b, u, p in fresh_big[:10])))

    latch("mem", s["mem_mb"] and s["mem_mb"] < MEM_MIN_MB,
          "主机可用内存只剩 %.1f GB。" % (s["mem_mb"] / 1024),
          "内存已恢复（%.1f GB）。" % (s["mem_mb"] / 1024))

    # Config files. A missing plugin directory is checked every tick (cheap);
    # OpenClaw's validator every CONFIG_VALIDATE_EVERY_S, its verdict kept in
    # state so the latch sees a steady signal in between.
    for name, path in CONFIG_FILES:
        missing = s["cfg_missing"].get(name)
        where = "worker 配置" if name == "worker" else "主配置 openclaw.json"
        effect = ("worker 每个请求都会重新校验它，所以现在每个 worker 回合都会失败。"
                  if name == "worker" else
                  "正在运行的 Gateway 暂时不受影响，但下次重启时会起不来，在修好之前不要重启。")
        latch("cfg_missing_" + name, missing is None or bool(missing),
              config_missing_message(where, path, missing, effect),
              "%s 里的插件目录都已存在。" % where)
    if now_s - st.get("cfg_validated_at", 0) >= CONFIG_VALIDATE_EVERY_S:
        cli = gateway_cli()
        st["cfg_valid"] = {name: validate_config(path, cli) for name, path in CONFIG_FILES}
        st["cfg_validated_at"] = now_s
    for name, verdict in (st.get("cfg_valid") or {}).items():
        ok, why = verdict
        where = "worker 配置" if name == "worker" else "主配置 openclaw.json"
        latch("cfg_invalid_" + name, not ok,
              "%s 通不过 openclaw config validate：%s" % (where, why),
              "%s 重新通过校验。" % where)
    s["cfg_valid"] = st.get("cfg_valid")

    if "codex_plugin_mcp" in s:
        if s["codex_plugin_mcp"]:
            results = quarantine_codex_plugins(s["codex_plugin_mcp"])
            notified = st.setdefault("codex_plugin_notified", {})
            fresh = [r for r in results if r[1] and now_s - notified.get(r[0], 0) >= CODEX_QUARANTINE_NOTIFY_EVERY_S]
            for r in fresh:
                notified[r[0]] = now_s
            if fresh:
                notices.append(quarantine_notice(fresh))
            s["codex_plugin_quarantined"] = [list(r) for r in results]
            s["codex_plugin_mcp"] = codex_plugin_mcp()
        plugin_mcp = s["codex_plugin_mcp"]
        latch("codex_plugin_mcp", plugin_mcp is None or bool(plugin_mcp),
              codex_plugin_mcp_message(plugin_mcp),
              "Codex 插件缓存里已没有自带 MCP 的插件。")

    latch("worker_invalid", s["worker_invalid"] > 0,
          "%d 分钟内有 %d 个 worker 请求因为配置无效直接失败（InvalidConfigError），"
          "用户看到的是「Agent couldn't generate a response」。" % (WINDOW // 60, s["worker_invalid"]),
          "worker 请求不再因为配置无效失败。")

    # --- Session disk budget and the ingress it starves (2026-10-15) ---
    if now_s - st.get("budget_measured_at", 0) >= DISK_BUDGET_EVERY_S:
        try:
            st["budgets"] = [list(row) for row in measure_session_budgets()]
        except Exception as e:
            st["budgets"] = []
            print("session budget measurement failed: %s" % e, file=sys.stderr)
        try:
            st["unarchived"] = [list(row) for row in count_unarchived_sessions()]
        except Exception as e:
            st["unarchived"] = []
            print("unarchived session count failed: %s" % e, file=sys.stderr)
        st["budget_measured_at"] = now_s
    budgets = [tuple(b[:3]) for b in st.get("budgets") or []]
    enforcing = any((b[3] if len(b) > 3 else "enforce") == "enforce" for b in st.get("budgets") or [])
    s["budget_max_ratio"] = round(max([t / m for _, t, m in budgets] or [0]), 3)
    near = [(a, t, m) for a, t, m in budgets if t >= DISK_BUDGET_WARN_RATIO * m]
    over = [(a, t, m) for a, t, m in budgets if t > m]
    fmt = lambda rows: "、".join("%s %.1f/%.1f GB（%d%%）" % (a, t / 1e9, m / 1e9, round(100 * t / m)) for a, t, m in rows)
    consequence = ("超过后 Gateway 会自动清理（enforce），未打补丁时会长时间占住 session 写队列，飞书消息进不来（10-15 21:11 起的事故）。"
                   if enforcing else
                   "当前是 warn 模式，超过也不会自动清理；这条线是容量线，需要人处理（扩上限、冷存储或源头减量）。")
    latch("budget_near", bool(near),
          "session 磁盘用量到了预算的 %d%% 以上：%s。%s" % (round(DISK_BUDGET_WARN_RATIO * 100), fmt(near), consequence),
          "session 磁盘预算余量已恢复。")
    latch("budget_over", bool(over),
          "session 磁盘用量已超预算：%s。%s" % (fmt(over), consequence),
          "session 磁盘用量已回到预算以内。")
    many = [(a, n) for a, n in st.get("unarchived") or [] if n > UNARCHIVED_SESSIONS_WARN]
    latch("unarchived_sessions", bool(many),
          "未归档会话超过 %d：%s。Workboard 巡检最多读 1 万个会话，超过后它发现不了已准备卡片的会话丢失。"
          "每天的自动归档（v-session-archive.timer）可能没在跑：看 journalctl -u v-session-archive 和 "
          "/var/lib/v-session-archive/last-run.json。"
          % (UNARCHIVED_SESSIONS_WARN, "、".join("%s %d" % row for row in many)),
          "未归档会话已回到 %d 以下。" % UNARCHIVED_SESSIONS_WARN)
    latch("budget_exhausted", s.pop("budget_exhausted", 0) > 0,
          "Gateway 报告 session 磁盘预算已耗尽（能删的都删了仍超预算），自动维护退避 30 分钟。"
          "调高 session.maintenance.maxDiskBytes 或导出删除旧会话。",
          "session 磁盘预算耗尽告警已不再出现。")
    latch("ingress_stalled", s.get("ingress_stalled", 0) >= INGRESS_STALL_COUNT,
          "%d 分钟内 %d 条飞书消息被认领 5 分钟仍没进入 agent（claim→adoption stalled）。"
          "用户发的消息 V 没开始处理；常见原因是 Gateway 主线程或 session 写队列被占住。"
          % (WINDOW // 60, s.get("ingress_stalled", 0)),
          "飞书入站已不再卡在认领阶段。")

    # --- What the people talking to V actually experience (2026-10-12) ---
    # Each window overlaps the previous one, so events are kept by identity
    # and judged over a rolling window rather than per sample.
    sat = st.setdefault("sat_events", {})
    for t, deg in s.pop("saturated"):
        if t is not None:
            sat[str(t)] = deg
    frz = st.setdefault("freeze_events", {})
    new_freezes = []
    for t, ms in s.pop("freezes"):
        if t is not None and str(t) not in frz:
            frz[str(t)] = ms
            new_freezes.append(ms)
    df = st.setdefault("dispatch_fail_events", {})
    people_now = set()
    for t, key, err in s.pop("dispatch_fail"):
        if t is not None:
            df["%d|%s" % (t, key)] = err
            people_now.add("%d|%s" % (t, key))
    # An inter-session turn's failure the previous window kept as a person's:
    # its window ended between the failure line and the "message processed"
    # line that names the turn. Windows overlap, so this one has both. (A
    # person's failure in the same session and second shares the key; keep it.)
    a2a_fail = s.pop("a2a_dispatch_fail", [])
    s["a2a_dispatch_fail"] = len(a2a_fail)
    for t, key, _ in a2a_fail:
        if t is not None and "%d|%s" % (t, key) not in people_now:
            df.pop("%d|%s" % (t, key), None)
    waits = st.setdefault("wait_events", {})
    for mid, key, fv, dd in s.pop("waits"):
        if mid not in waits:
            waits[mid] = [now_s, key, fv, dd]
    for d, horizon in ((sat, 1800), (frz, 1800), (waits, 1800)):
        for k in [k for k, v in d.items() if now_s - (int(k) if d is not waits else v[0]) > horizon]:
            del d[k]
    for k in [k for k in df if now_s - int(k.split("|", 1)[0]) > 7200]:
        del df[k]

    sat_recent = [int(k) for k in sat if now_s - int(k) <= SATURATED_WINDOW_S]
    s["saturated_10m"] = len(sat_recent)
    latch("saturated", len(sat_recent) >= SATURATED_COUNT,
          "Gateway 主线程持续满负荷：10 分钟内 %d 次「事件循环占满超过 1 分钟」（最长连续 %d 秒）。"
          "所有消息都在排队，用户会等很久甚至收不到回复；worker 有空位也没用。"
          "常见原因是大会话被整段同步读取。" % (len(sat_recent), max([sat[str(t)] for t in sat_recent] or [0])),
          "Gateway 主线程已不再持续满负荷。")

    if new_freezes and now_s - st.get("freeze_last_alert", 0) >= 600:
        alerts.append("Gateway 主线程刚刚整个卡住了 %d 秒（%d 次超过 %d 秒）。卡住期间没有任何消息被处理；"
                      "超过 75 秒会进入每 30 秒关一次入口的循环，只有重启能清。"
                      % (max(new_freezes) // 1000, len(new_freezes), FREEZE_OVERDUE_MS // 1000))
        st["freeze_last_alert"] = now_s

    slow = [(v[2], v[3], v[1]) for v in waits.values()
            if now_s - v[0] <= SLOW_TURNS_WINDOW_S
            and ((v[2] or 0) > SLOW_FIRST_VISIBLE_S or (v[3] or 0) > SLOW_DISPATCH_S)]
    s["slow_turns_10m"] = len(slow)
    worst = max([max(fv or 0, dd or 0) for fv, dd, _ in slow] or [0])
    latch("slow_turns", len(slow) >= SLOW_TURNS_COUNT,
          "用户在等：10 分钟内 %d 条消息要等 %d 秒以上才看到 V 的第一个反应（最长 %d 秒，涉及 %d 个会话）。"
          "平时一天不超过几条。" % (len(slow), SLOW_DISPATCH_S, worst, len({k for _, _, k in slow})),
          "用户等待时间已恢复正常。")

    per = {}
    for k, err in df.items():
        t, key = k.split("|", 1)
        if now_s - int(t) <= DISPATCH_FAIL_WINDOW_S:
            n, _ = per.get(key, (0, err))
            per[key] = (n + 1, err)
    bad = {k: v for k, v in per.items() if v[0] >= DISPATCH_FAIL_PER_SESSION}
    told = st.setdefault("dispatch_fail_told", {})
    fresh_bad = {k: v for k, v in bad.items() if now_s - told.get(k, 0) >= REPEAT_ALERT_S}
    if fresh_bad:
        for k in fresh_bad:
            told[k] = now_s
        total = {k: sum(1 for x in df if x.split("|", 1)[1] == k) for k in fresh_bad}
        alerts.append("%d 个会话发给 V 的消息在进入 agent 之前就失败了，对方收不到任何回复：\n%s"
                      % (len(fresh_bad), "\n".join("  · %s：近 2 小时 %d 次，%s" % (short_key(k), total[k], v[1][:60])
                                                   for k, v in sorted(fresh_bad.items()))))
    for k in [k for k in told if k not in per and now_s - told[k] >= 1800]:
        del told[k]
        recovers.append("会话 %s 30 分钟内没有再出现分发失败。" % short_key(k))
    s["dispatch_fail_sessions"] = len(bad)

    # Discrete events, not a state, so no latch. Measured 2026-09-23: about
    # five a day. Say it at most once an hour, carrying the count, so a bad
    # evening is one message rather than a stream of them.
    # The journal window (180s) overlaps the 120s timer, so the same run can
    # appear in two consecutive samples. Count each run once.
    seen = st.setdefault("cutoff_seen", {})
    fresh = [r for r in s.get("cutoff_ids", []) if r not in seen]
    for r in fresh:
        seen[r] = now_s
    for r in [r for r, t in seen.items() if now_s - t > 900]:
        del seen[r]
    st["cutoff_pending"] = st.get("cutoff_pending", 0) + len(fresh)
    if fresh:
        st["cutoff_last_cause"] = s.get("cutoff_cause", "")
    if st["cutoff_pending"] and now_s - st.get("cutoff_last_alert", 0) >= 3600:
        alerts.append("%d 次回复说到一半断掉（用户看到了开头，没收到结尾）。最近一次原因：%s。"
                      "这不是 V 选择不回复，那种情况不会开始输出。"
                      % (st["cutoff_pending"], st.get("cutoff_last_cause") or "未知"))
        st["cutoff_pending"] = 0
        st["cutoff_last_alert"] = now_s

    # The person asked in a session too large for the model and compaction
    # could not shrink it, so they got the "context too large" error instead
    # of an answer. Rare; same once-an-hour cap as above.
    if s.get("compact_fail") and now_s - st.get("compact_fail_last_alert", 0) >= 3600:
        alerts.append("%d 次会话超出模型上下文后自动压缩失败，用户收到的是报错而不是回答。"
                      "可以让对方 /new 开新会话。" % s["compact_fail"])
        st["compact_fail_last_alert"] = now_s

    st["last_run"] = now_s
    st["last_sample"] = s
    save_state(st)

    for m in alerts:
        feishu("V 线上告警 %s\n\n%s" % (now, m))
    for m in recovers:
        feishu("V 恢复 %s\n\n%s" % (now, m))
    for m in notices:
        feishu("V 通知 %s\n\n%s" % (now, m))

    print(json.dumps({"at": now, **s, "alerts": len(alerts),
                      "recovers": len(recovers), "notices": len(notices)},
                     ensure_ascii=False))


if __name__ == "__main__":
    main()

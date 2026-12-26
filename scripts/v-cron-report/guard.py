"""Read-only condition for the isolated Shanghai daily distribution report."""
import argparse
import datetime as dt
import json
import re
import sqlite3
import time
from pathlib import Path

SHANGHAI = dt.timezone(dt.timedelta(hours=8))
INSTALL = "/opt/v-cron-report/guard.py"
MAX_SESSIONS = 12
MAX_EVENTS = 160


def validate(job, chat):
    if not re.fullmatch(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", job):
        raise ValueError("invalid job id")
    if not re.fullmatch(r"oc_[0-9a-f]{32}", chat):
        raise ValueError("invalid Feishu group")


def trigger(job, chat):
    validate(job, chat)
    # IDs are provided at installation and strictly validated before shell use.
    cmd = f"python3 -I -B {INSTALL} {job} {chat}"
    return f"""const r = await exec({{command: {json.dumps(cmd)}, timeoutSeconds: 8}});
const decision = String(r?.aggregated ?? '').trim();
if (r?.exitCode !== 0 || !['fire', 'confirmed'].includes(decision)) {{
  throw new Error('Daily report delivery needs review. Check receipt and material reminder.');
}}
return {{fire: decision === 'fire'}};"""


def material_state(msg):
    if msg.get("toolName") not in ("exec", "process") or msg.get("isError"):
        return None
    details = msg.get("details") or {}
    if details.get("exitCode") != 0 or details.get("status") != "completed":
        return None
    for part in msg.get("content") or []:
        if not isinstance(part, dict) or part.get("type") != "text":
            continue
        try:
            data, _ = json.JSONDecoder().raw_decode(part["text"].lstrip())
        except (KeyError, ValueError):
            continue
        if isinstance(data, dict) and {"companies", "total", "published", "pending", "material_updates"} <= data.keys():
            return "empty" if data["material_updates"] == [] else "review"
    return None


def inspect_session(db, sid, chat, day, start, end):
    # Bound both event count and bytes. A truncated transcript cannot prove absence.
    rows = db.execute("""
        SELECT CASE WHEN length(event_json) <= 262144 THEN event_json END
        FROM transcript_events WHERE session_id=? ORDER BY seq LIMIT ?
    """, (sid, MAX_EVENTS + 1))
    heading = day.strftime("📊 成片分发日报 · %m月%d日")
    pending = {}
    updates = None
    for i, (raw,) in enumerate(rows):
        if i >= MAX_EVENTS or raw is None:
            return "review"
        msg = json.loads(raw).get("message") or {}
        if msg.get("role") == "assistant":
            for call in msg.get("content") or []:
                if not isinstance(call, dict) or call.get("name") != "message":
                    continue
                args = call.get("arguments") or {}
                if (args.get("action") == "send" and args.get("target") in (chat, "chat:" + chat)
                        and args.get("channel", "feishu") == "feishu"
                        and "成片分发日报" in str(args.get("message", ""))):
                    if str(args.get("message", "")).split("\n")[0].strip() != heading:
                        return "review"
                    if not call.get("id"):
                        return "review"
                    pending[call["id"]] = (updates, not args.get("channel"))
        elif msg.get("role") == "toolResult":
            state = material_state(msg)
            if state:
                updates = state
            call_id = msg.get("toolCallId")
            if msg.get("toolName") != "message" or call_id not in pending:
                continue
            details = msg.get("details") or {}
            if (msg.get("isError") is True and details.get("status") == "error"
                    and pending[call_id][1] and "channel" in str(details.get("error", "")).lower()):
                # The channel picker can reject a call before the explicit Feishu send.
                pending.pop(call_id)
                continue
            receipt = details.get("receipt") or {}
            mid = details.get("messageId")
            if (not msg.get("isError") and details.get("ok") is True
                    and details.get("action") == "send" and details.get("channel") == "feishu"
                    and details.get("chatId") == chat and mid
                    and receipt.get("primaryPlatformMessageId") == mid
                    and mid in (receipt.get("platformMessageIds") or [])
                    and start <= receipt.get("sentAt", 0) < end):
                return "confirmed" if pending[call_id][0] == "empty" else "review"
            return "review"
    return "review" if pending else "fire"


def check(path, job, chat, now):
    validate(job, chat)
    day = now.astimezone(SHANGHAI).replace(hour=0, minute=0, second=0, microsecond=0)
    start = int(day.timestamp() * 1000)
    end = start + 86400000
    db = sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=1)
    try:
        deadline = time.monotonic() + 4
        db.set_progress_handler(lambda: int(time.monotonic() > deadline), 10000)
        db.execute("PRAGMA query_only=ON")
        db.execute("BEGIN")
        sessions = db.execute("""
            SELECT session_id FROM session_windows
            WHERE session_key=? AND created_at>=? AND created_at<?
            ORDER BY updated_at DESC, session_id LIMIT ?
        """, ("agent:makaron:cron:" + job, start, end, MAX_SESSIONS + 1)).fetchall()
        if len(sessions) > MAX_SESSIONS:
            return "review"
        for (sid,) in sessions:
            decision = inspect_session(db, sid, chat, day, start, end)
            if decision != "fire":
                return decision
        return "fire"
    finally:
        db.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("job")
    parser.add_argument("chat")
    parser.add_argument("--render", action="store_true")
    args = parser.parse_args()
    store = Path.home() / ".openclaw/agents/makaron/agent/openclaw-agent.sqlite"
    if args.render:
        print(trigger(args.job, args.chat))
    else:
        print(check(store, args.job, args.chat, dt.datetime.now(SHANGHAI)))

import datetime as dt
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

from guard import check, trigger, SHANGHAI

JOB = "aaaaaaaa-1111-1111-1111-111111111111"
CHAT = "oc_" + "a" * 32
NOW = dt.datetime(2026, 12, 25, 8, 47, tzinfo=SHANGHAI)
TS = int(NOW.timestamp() * 1000)
KEY = "agent:makaron:cron:" + JOB


class ReportGuard(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / "fixture.sqlite"
        self.db = sqlite3.connect(self.path)
        self.addCleanup(self.db.close)
        self.db.executescript("""
          CREATE TABLE session_windows(session_id TEXT, session_key TEXT,
            created_at INTEGER, updated_at INTEGER);
          CREATE INDEX windows_key ON session_windows(session_key,updated_at DESC,session_id);
          CREATE TABLE transcript_events(session_id TEXT,seq INTEGER,event_json TEXT,
            PRIMARY KEY(session_id,seq));
        """)
        self.db.execute("INSERT INTO session_windows VALUES (?,?,?,?)", ("one", KEY, TS, TS))
        self.sync = dict(role="toolResult", toolName="exec", details=dict(status="completed", exitCode=0),
                         content=[dict(type="text", text=json.dumps(dict(
                             material_updates=[], companies=[], total=2, pending=1, published=1)))])
        self.call = dict(role="assistant", content=[dict(type="toolCall", name="message", id="m",
                         arguments=dict(action="send", channel="feishu", target=CHAT,
                                        message="📊 成片分发日报 · 12月25日\nfirst draft"))])
        self.ack = dict(role="toolResult", toolName="message", toolCallId="m", isError=False,
                        details=dict(ok=True, channel="feishu", action="send", chatId=CHAT, messageId="om_mock",
                                     receipt=dict(primaryPlatformMessageId="om_mock",
                                                  platformMessageIds=["om_mock"], sentAt=TS)))

    def decide(self, *events, now=NOW):
        self.db.executemany("INSERT INTO transcript_events VALUES ('one',?,?)",
                            [(i, json.dumps({"message": m})) for i, m in enumerate(events)])
        self.db.commit()
        return check(self.path, JOB, CHAT, now)

    def test_first(self):
        self.assertEqual(self.decide(), "fire")

    def test_ack_before_worker_timeout(self):
        self.assertEqual(self.decide(self.sync, self.call, self.ack, dict(role="error")), "confirmed")

    def test_process_wrapper(self):
        self.sync["toolName"] = "process"
        self.sync["content"][0]["text"] += "\nProcess exited with code 0."
        self.assertEqual(self.decide(self.sync, self.call, self.ack), "confirmed")

    def test_missing_channel_then_explicit(self):
        bad = dict(role="assistant", content=[dict(self.call["content"][0], id="bad")])
        bad["content"][0]["arguments"] = dict(bad["content"][0]["arguments"])
        del bad["content"][0]["arguments"]["channel"]
        rejected = dict(role="toolResult", toolName="message", toolCallId="bad", isError=True,
                        details=dict(status="error", error="channel required"))
        self.assertEqual(self.decide(self.sync, bad, rejected, self.call, self.ack), "confirmed")

    def test_no_ack(self):
        self.assertEqual(self.decide(self.sync, self.call), "review")

    def test_ambiguous_timeout(self):
        failed = dict(self.ack, isError=True, details=dict(status="error", error="timeout"))
        self.assertEqual(self.decide(self.sync, self.call, failed), "review")

    def test_changed_heading(self):
        self.call["content"][0]["arguments"]["message"] = "成片分发日报 (reformatted)"
        self.assertEqual(self.decide(self.sync, self.call, self.ack), "review")

    def test_wrong_group(self):
        self.call["content"][0]["arguments"]["target"] = "oc_other"
        self.assertEqual(self.decide(self.sync, self.call, self.ack), "fire")

    def test_other_job(self):
        self.db.execute("UPDATE session_windows SET session_key='other'")
        self.assertEqual(self.decide(self.sync, self.call, self.ack), "fire")

    def test_next_day(self):
        self.assertEqual(self.decide(self.sync, self.call, self.ack, now=NOW+dt.timedelta(days=1)), "fire")

    def test_unmatched_receipt(self):
        self.ack["details"]["messageId"] = "other"
        self.assertEqual(self.decide(self.sync, self.call, self.ack), "review")

    def test_unknown_updates(self):
        self.assertEqual(self.decide(self.call, self.ack), "review")

    def test_material_pending(self):
        self.sync["content"][0]["text"] = self.sync["content"][0]["text"].replace("[]", "[1]")
        self.assertEqual(self.decide(self.sync, self.call, self.ack), "review")

    def test_closed_db(self):
        with self.assertRaises(sqlite3.OperationalError):
            check(self.path.parent / "missing", JOB, CHAT, NOW)

    def test_invalid_install(self):
        with self.assertRaises(ValueError):
            trigger(JOB, CHAT + " bad")


def candidate_fixture(home, outcome):
    # Share the synthetic event shape with the native trigger integration case.
    case = ReportGuard()
    case.setUp()
    try:
        now = dt.datetime.now(SHANGHAI)
        stamp = int(now.timestamp() * 1000)
        case.db.execute("UPDATE session_windows SET created_at=?, updated_at=?", (stamp, stamp))
        case.ack["details"]["receipt"]["sentAt"] = stamp
        case.call["content"][0]["arguments"]["message"] = now.strftime("📊 成片分发日报 · %m月%d日")
        if outcome == "confirmed":
            case.decide(case.sync, case.call, case.ack, now=now)
        elif outcome == "review":
            case.decide(case.call, case.ack, now=now)
        else:
            case.decide(now=now)
        path = Path(home) / ".openclaw/agents/makaron/agent/openclaw-agent.sqlite"
        path.parent.mkdir(parents=True)
        path.write_bytes(case.path.read_bytes())
    finally:
        case.doCleanups()


if __name__ == "__main__":
    unittest.main()

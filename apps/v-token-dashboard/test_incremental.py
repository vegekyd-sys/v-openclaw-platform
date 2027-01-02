"""Incremental collection must give exactly the report a full scan gives."""
import gzip
import json
import pickle
import sqlite3
import tempfile
import unittest
from pathlib import Path

from collect import Cache, collect


def line(kind, **payload):
    return json.dumps(dict(type=kind, timestamp=50, payload=payload), separators=(",", ":")) + "\n"


class Fixture:
    def __init__(self, root):
        self.root = root
        agent = root / "agents/a/agent"
        self.logs = agent / "codex-home/sessions"
        self.logs.mkdir(parents=True)
        self.db = sqlite3.connect(agent / "openclaw-agent.sqlite")
        self.db.executescript("""
            CREATE TABLE session_windows(session_id,channel,account_id,session_key,primary_conversation_id,
                                         transcript_updated_at,updated_at,chat_type,display_name);
            CREATE TABLE conversations(conversation_id,channel,account_id,kind,native_direct_user_id,label,peer_id);
            CREATE TABLE transcript_events(session_id,seq,event_json,PRIMARY KEY(session_id,seq));
            CREATE TABLE session_transcript_archives(created_at,session_id,session_key,encoding,archive_blob);
            INSERT INTO session_windows VALUES('sid','feishu','tenant','agent:a:group',NULL,50000,50000,'group','项目群');
            INSERT INTO session_windows VALUES('dm','feishu','tenant','agent:a:direct','c1',50000,50000,NULL,NULL);
            INSERT INTO conversations VALUES('c1','feishu','tenant','direct','u9','私聊',NULL);
        """)
        self.emit("sid", 1, "user", dict(senderId="u1", senderName="A"))
        self.emit("sid", 2, "assistant", dict(mirrorOrigin="codex-app-server", mirrorIdentity="turn1:assistant"), 1,
                  usage=dict(input=900))
        self.emit("sid", 3, "user", dict(senderId="u2", senderName="B"), 2)
        self.emit("sid", 4, "assistant", {}, 3, usage=dict(input=20, output=5), responseId="unique")
        self.emit("dm", 1, "user", {})
        self.emit("dm", 2, "assistant", {}, 1, usage=dict(input=8))
        self.archive(51000, [dict(id="archived", timestamp=50, message=dict(role="assistant", provider="p",
                                                                         model="m", usage=dict(input=9)))])
        content = line("session_meta", id="native", timestamp=20, model_provider="provider")
        content += line("turn_context", turn_id="turn1", model="deepseek")
        content += line("event_msg", type="task_started", turn_id="turn1", started_at=30)
        content += line("token_usage_record", turn_id="turn1", response_id="r1",
                        usage=dict(input_tokens=70, cached_input_tokens=50, output_tokens=3))
        (self.logs / "a.jsonl").write_text(content)
        self.db.commit()

    def emit(self, sid, seq, role, meta, parent=None, ts=50, **kwargs):
        msg = dict(role=role, provider="provider", model="alias", __openclaw=meta, **kwargs)
        ev = dict(id=f"{sid}{seq}", parentId=f"{sid}{parent}" if parent else None, timestamp=ts, message=msg)
        self.db.execute("INSERT OR REPLACE INTO transcript_events VALUES (?,?,?)", (sid, seq, json.dumps(ev)))
        self.db.commit()

    def archive(self, created, events):
        raw = "\n".join(map(json.dumps, events)).encode()
        self.db.execute("INSERT INTO session_transcript_archives VALUES(?,'old','agent:a:group','gzip',?)",
                        (created, gzip.compress(raw)))
        self.db.commit()


class IncrementalTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.fx = Fixture(self.root)

    def tearDown(self):
        self.fx.db.close()
        self.tmp.cleanup()

    def same(self, cache, start=30, end=60):
        """Collect with the cache (through a pickle, as the collector stores it) and from scratch."""
        cache = Cache(pickle.loads(pickle.dumps(cache.new)), now=100)
        got = collect(self.root, start, end, cache)
        self.assertEqual(json.dumps(got, sort_keys=True), json.dumps(collect(self.root, start, end), sort_keys=True))
        return cache

    def test_damaged_complete_lines_do_not_block_current_or_later_usage(self):
        path = self.fx.logs / "a.jsonl"
        cache = Cache(now=100)
        before = collect(self.root, 30, 60, cache)
        with path.open("ab") as out:
            out.write(b'{"type":"token_usage_record","payload":{\n{"type":"event_msg","type":"token_count","x":"\xff"}\n')
            out.write(line("token_usage_record", turn_id="turn1", response_id="r2", usage=dict(input_tokens=7)).encode())
            out.write(b'{"type":"token_usage_record"')
        again = self.same(cache)
        self.assertEqual(again.counts["malformedRolloutLines"], 2)
        reused = self.same(again)
        self.assertEqual(reused.counts["malformedRolloutLines"], 2)
        report = collect(self.root, 30, 60)
        self.assertEqual(report["stats"]["malformedRolloutLines"], 2)
        self.assertEqual(report["stats"]["partialLines"], 1)
        self.assertEqual(sum(r[-2] for r in report["rows"]), sum(r[-2] for r in before["rows"]) + 7)
        with path.open("a") as out:
            out.write(',"timestamp":50,"payload":{"turn_id":"turn1","response_id":"r3","usage":{"input_tokens":3}}}\n')
        self.assertEqual(self.same(reused).counts["malformedRolloutLines"], 2)

    def test_unchanged_sources_are_replayed(self):
        first = Cache(now=100)
        full = collect(self.root, 30, 60, first)
        self.assertEqual(full, collect(self.root, 30, 60))
        self.assertEqual(first.counts["sessionsRead"], 2)
        again = self.same(first)
        self.assertEqual(again.counts["sessionsReused"], 2)
        self.assertEqual(again.counts["rolloutsReused"], 1)
        self.assertEqual(again.counts["sessionsRead"] + again.counts["archivesRead"] + again.counts["rolloutsRead"], 0)

    def test_appended_events_rollout_lines_and_archives_are_read_from_where_they_stopped(self):
        first = Cache(now=100)
        collect(self.root, 30, 60, first)
        # A new turn in the group: its sender and a reply that is a child of that turn.
        self.fx.emit("sid", 5, "user", dict(senderId="u3", senderName="C"), 4)
        self.fx.emit("sid", 6, "assistant", {}, 5, usage=dict(input=11, output=2), responseId="later")
        # A reply to an earlier event still finds that event's sender (resumed reader state).
        self.fx.emit("sid", 7, "assistant", {}, 1, usage=dict(input=3))
        self.fx.db.execute("UPDATE session_windows SET transcript_updated_at=50100 WHERE session_id='sid'")
        self.fx.db.commit()
        with (self.fx.logs / "a.jsonl").open("a") as out:
            out.write(line("turn_context", turn_id="turn2", model="deepseek"))
            out.write(line("token_usage_record", turn_id="turn2", response_id="r2", usage=dict(input_tokens=5)))
            out.write('{"type":"event_msg"')  # a line still being written
        self.fx.archive(52000, [dict(id="second", timestamp=55, message=dict(role="assistant", provider="p",
                                                                          model="m", usage=dict(input=4)))])
        second = self.same(first)
        self.assertEqual(second.counts["sessionsResumed"], 1)
        self.assertEqual(second.counts["sessionsReused"], 1)
        self.assertEqual(second.counts["rolloutsResumed"], 1)
        self.assertEqual(second.counts["archivesRead"], 1)
        report = collect(self.root, 30, 60)
        self.assertEqual(report["stats"]["partialLines"], 1)
        by_user = {}
        for row in report["rows"]:
            by_user[row[2]] = by_user.get(row[2], 0) + row[-2]
        self.assertEqual(by_user['["feishu","tenant","u3"]'], 13)
        self.assertEqual(by_user['["feishu","tenant","u1"]'], 73 + 3)  # native turn1 + the late reply
        # The partial line is finished later: read from the start of that line.
        with (self.fx.logs / "a.jsonl").open("a") as out:
            out.write(',"timestamp":50,"payload":{"type":"agent_message"}}\n')
        third = self.same(second)
        self.assertEqual(third.counts["rolloutsResumed"], 1)

    def test_rewritten_history_and_a_later_window_are_read_again(self):
        first = Cache(now=100)
        collect(self.root, 30, 60, first)
        self.fx.emit("sid", 4, "assistant", {}, 3, usage=dict(input=21, output=5), responseId="unique")
        self.fx.emit("sid", 8, "assistant", {}, 3, usage=dict(input=1))
        second = self.same(first)
        self.assertEqual(second.counts["sessionsRead"], 1)
        (self.fx.logs / "a.jsonl").write_text(line("session_meta", id="native", timestamp=20, model_provider="x"))
        third = self.same(second)
        self.assertEqual(third.counts["rolloutsRead"], 1)
        self.same(third, start=51, end=60)

    def test_old_sessions_keep_no_reader_state_and_are_reread_when_they_change(self):
        stale = Cache(now=10**9)
        collect(self.root, 30, 60, stale)
        self.assertTrue(all(entry["resume"] is None for entry in stale.new["session"].values()))
        self.fx.emit("dm", 3, "assistant", {}, 1, usage=dict(input=2))
        later = Cache(pickle.loads(pickle.dumps(stale.new)), now=10**9)
        self.assertEqual(collect(self.root, 30, 60, later), collect(self.root, 30, 60))
        self.assertEqual(later.counts["sessionsRead"], 1)

    def test_an_invalid_counter_fails_only_windows_that_contain_it(self):
        self.fx.emit("dm", 3, "assistant", {}, 1, ts=20, usage=dict(input=-1))
        cache = Cache(now=100)
        collect(self.root, 30, 60, cache)
        with self.assertRaises(ValueError):
            collect(self.root, 10, 60, Cache(pickle.loads(pickle.dumps(cache.new)), now=100))
        with self.assertRaises(ValueError):
            collect(self.root, 10, 60)


if __name__ == "__main__":
    unittest.main()

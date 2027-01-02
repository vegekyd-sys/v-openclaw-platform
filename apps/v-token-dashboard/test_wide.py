import json
import os
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import collect
import people
from local_snapshot import Deferred
from test_incremental import Fixture


class WideReads(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        self.root = self.base / "root"
        self.fx = Fixture(self.root)
        self.db = self.fx.db
        self.addCleanup(self.db.close)
        self.db.execute("CREATE TABLE session_nodes(current_session_id,entry_json,updated_at)")
        self.db.execute("INSERT INTO session_nodes VALUES('sid',?,1)",
                        (json.dumps({"cliSessionIds":{"claude-cli":"cid"}}),))
        self.db.commit()
        self.log = self.base / ".claude/projects/x/cid.jsonl"

    def log_at(self, path, mtime, mid):
        path.parent.mkdir(exist_ok=True, parents=True)
        path.write_text(json.dumps(dict(type="assistant", sessionId=path.stem if mid=="parent" else "cid",
            timestamp=150, message=dict(id=mid, model="opus", content=[], usage=dict(input_tokens=5))))+"\n")
        os.utime(path, (mtime, mtime))

    def test_no_scan_until_parent_or_child_at_boundary(self):
        original = collect.Ledger.read_bindings
        with patch.object(collect.Ledger, "read_bindings", autospec=True, side_effect=original) as scan:
            collect.collect(self.root, 100, 200)
            self.log_at(self.log, 99, "parent")
            collect.collect(self.root, 100, 200)
            scan.assert_not_called()
            self.log_at(self.log.with_suffix("")/"subagents/a.jsonl", 100, "child")
            self.log_at(self.log.with_name("other.jsonl"), 101, "parent")
            data = collect.collect(self.root, 100, 200)
            self.assertEqual(scan.call_count, 1)
            self.assertEqual({row[3] for row in data["rows"]}, {"a/sid"})
            self.assertEqual(data["stats"]["claudeChildResponses"], 1)

    def test_old_binding_edit_without_updated_at(self):
        self.log_at(self.log, 100, "parent")
        cache = collect.Cache(now=200)
        self.assertEqual(collect.collect(self.root, 100, 200, cache)["rows"][0][3], "a/sid")
        self.db.execute("UPDATE session_nodes SET current_session_id='dm',entry_json=?",
                        (json.dumps({"claudeCliSessionId":"cid"}),))
        self.db.commit()
        again = collect.collect(self.root, 100, 200, collect.Cache(cache.new, now=200))
        self.assertEqual(again["rows"][0][3], "a/dm")
        self.assertEqual(again, collect.collect(self.root, 100, 200))

    def test_duplicate_generations_and_dense_fallback(self):
        self.db.executemany("INSERT INTO session_transcript_archives(session_id,session_key) VALUES(?,?)",
                            [('z','a:subagent:x'),('z','a:subagent:y'),('ignored','a:subagent:y')])
        for ids in ({"z"}, {str(i) for i in range(300)} | {"z"}):
            self.assertEqual({row for row in people.subagent_sessions(self.db, ids) if row[0] in ids},
                         {('z','a:subagent:x'),('z','a:subagent:y')})

    def test_label_sql_interrupt_escapes_without_retry(self):
        path = self.root/"nightshift/nightshift.sqlite"
        path.parent.mkdir()
        db = sqlite3.connect(path)
        db.executescript("""CREATE TABLE stage_runs(card_id); CREATE TABLE content_item_runs(card_id);
            CREATE TABLE audit_events(type,payload_json);
            WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<30000)
              INSERT INTO stage_runs SELECT i FROM n;""")
        db.close()
        calls = []
        def check():
            calls.append(1)
            if len(calls)>1:
                raise Deferred("io")
        token = collect.checkpoint.set(check)
        try:
            with patch.object(people, "nightshift_sessions", wraps=people.nightshift_sessions) as lookup:
                with self.assertRaises(Deferred):
                    people.nightshift_or_none({"rows":[]}, self.root)
                self.assertEqual(lookup.call_count, 1)
        finally:
            collect.checkpoint.reset(token)

    @unittest.skipUnless(hasattr(sqlite3, "SQLITE_ERROR"), "requires SQLite error codes")
    def test_schema_error_not_retried(self):
        error = sqlite3.OperationalError("missing table")
        error.sqlite_errorcode = sqlite3.SQLITE_ERROR
        with patch.object(people, "nightshift_sessions", side_effect=error) as lookup:
            self.assertIsNone(people.nightshift_or_none({}, self.root))
            self.assertEqual(lookup.call_count, 1)

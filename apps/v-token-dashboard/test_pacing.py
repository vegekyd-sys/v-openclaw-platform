from contextlib import closing
import gzip
import io
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

import collect
import delta
import local_snapshot as app
import pacing
from test_incremental import Fixture


class ColdReads(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        self.root = self.base / 'state'
        self.out = self.base / 'out'
        self.out.mkdir()
        self.fx = Fixture(self.root)
        self.db = self.fx.db
        self.addCleanup(self.db.close)
        self.db.executescript("""
            PRAGMA journal_mode=WAL;
            PRAGMA busy_timeout=0;
            CREATE TABLE transcript_rewrite_watermarks(session_id PRIMARY KEY, generation);
            INSERT INTO transcript_rewrite_watermarks VALUES ('sid','g1');
            CREATE TABLE session_nodes(current_session_id,entry_json);
        """)
        self.path = self.root / 'agents/a/agent/openclaw-agent.sqlite'

    def pace(self, cb):
        self.addCleanup(collect.pacing.reset, collect.pacing.set(cb))

    def test_no_wait_inside_binding_cursor_and_no_mixed_view(self):
        entry = json.dumps({'claudeCliSessionId': 'cid'})
        self.db.executemany('INSERT INTO session_nodes VALUES (?,?)',
                            [('old',entry)] + [('none','{}')]*18)
        self.db.commit()
        pages = []
        def tick():
            if not pages:
                self.db.execute("UPDATE session_nodes SET current_session_id='changed' WHERE rowid=1")
                self.db.commit()
                self.assertEqual(self.db.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone(), (0,0,0))
            pages.append(1)
        self.pace(tick)
        ledger = collect.Ledger(0,100)
        ledger.read_bindings(self.path)
        self.assertEqual(ledger.claude_bindings, {'cid':{'a/changed'}})
        self.assertEqual(len(pages),3)

    def test_window_paging_revalidates_complete_metadata(self):
        self.db.executescript("""
            DROP TABLE conversations;
            CREATE TABLE conversations(conversation_id PRIMARY KEY,channel,account_id,kind,native_direct_user_id);
            INSERT INTO session_windows(rowid,session_id,updated_at) VALUES(-5,'early',51000);
        """)
        self.db.executemany('INSERT INTO session_windows(session_id,updated_at) VALUES (?,?)',
                            [(str(i),51000 if i%2 else 1) for i in range(160)])
        self.db.commit()
        pages = []
        def tick():
            if not pages:
                self.db.execute("DELETE FROM session_windows WHERE rowid=-5")
                self.db.commit()
                self.assertEqual(self.db.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone(), (0,0,0))
            pages.append(1)
        with collect.database(self.path) as reader:
            token = collect.pacing.set(tick)
            try:
                rows = collect.window_rows(reader, 20000)
            finally:
                collect.pacing.reset(token)
            self.assertEqual(rows, collect.window_rows(reader, 20000))
        self.assertEqual(len(pages),3)

    def test_generation_change_between_pages_never_commits_spliced_session(self):
        for i in range(5,42):
            self.fx.emit("sid", i, "assistant", {}, 1, usage=dict(input=i))
        def change():
            self.db.execute("UPDATE transcript_rewrite_watermarks SET generation='g2'")
            self.db.commit()
            self.assertEqual(self.db.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone(), (0,0,0))
        self.pace(change)
        with delta.store(self.out/'cache') as db, collect.database(self.path) as src:
            cache = delta.DeltaCache(db, 100)
            cache.prepare_agent(src)
            window = collect.window_rows(src, 0)[0][:8]
            with self.assertRaisesRegex(RuntimeError, 'generation changed'):
                cache.session(src, self.path, 'a', window, ())
            self.assertFalse(db.execute("SELECT 1 FROM source").fetchone())

    def test_paced_abort_commit_and_exact_recovery(self):
        clock = [0.]
        reads = [0]
        def physical():
            reads[0] += 1024**2
            return reads[0]
        def now():
            clock[0] += .002
            return clock[0]
        path = self.out/'usage-v2.sqlite'
        wait = []
        def sleep(delay):
            self.assertLessEqual(delay, .05)
            clock[0] += delay
            with closing(sqlite3.connect(path,timeout=0)) as other:
                other.execute("BEGIN IMMEDIATE")
                done = other.execute("SELECT count(*) FROM source").fetchone()[0]
            wait.append(done)
            if done:
                raise app.Deferred('pressure')
        token = collect.checkpoint.set(lambda: None)
        self.addCleanup(collect.checkpoint.reset, token)
        with patch.dict(os.environ, V_USAGE_PACED_READ='1'), patch.object(pacing, 'physical_bytes', physical), \
                patch.object(pacing.time, 'monotonic', now), patch.object(pacing.time, 'sleep', sleep):
            with self.assertRaises(app.Deferred):
                app.run(self.root,self.out,now=60,incremental=True)
        self.assertTrue(wait[-1])
        self.assertFalse((self.out/'snapshot.gz').exists())
        self.assertIsNone(collect.pacing.get())
        with patch.dict(os.environ, V_USAGE_PACED_READ='1'), patch.object(pacing, 'physical_bytes',return_value=0):
            result = app.run(self.root,self.out,now=61,incremental=True)
        self.assertTrue(result['sources']['sessionsReused'])
        full = self.base/'full'
        full.mkdir()
        app.run(self.root,full,now=61,full=True)
        def read(d):
            return json.loads(gzip.decompress((d/'snapshot.gz').read_bytes()))
        self.assertEqual(read(self.out), read(full))

    def test_file_lines_preserve_partial_and_boundary_newlines(self):
        ticks = []
        self.pace(lambda: ticks.append(1))
        raw = b'a'*(256*1024-1)+b'\n'+b'b'*(512*1024)+b'\npartial'
        self.assertEqual(list(collect.file_lines(io.BytesIO(raw))), list(io.BytesIO(raw)))
        self.assertEqual(len(ticks),5)

    def test_generation_append_after_first_page_is_deferred(self):
        for i in range(5, 37):
            self.fx.emit("sid", i, "assistant", {}, 1, usage=dict(input=i))
        added = []
        def tick():
            if not added:
                self.fx.emit("sid", 37, "assistant", {}, 1, usage=dict(input=37))
                added.append(True)
        self.pace(tick)
        with collect.database(self.path) as reader:
            rows = list(delta.generation_events(reader, 'sid', 0, 36))
            self.assertEqual([n for n,_ in rows], list(range(1,37)))
            self.assertEqual(len(list(delta.generation_events(reader, 'sid', 36, 37))), 1)

    def test_missing_counter_fails_closed_and_keeps_snapshot(self):
        token = collect.checkpoint.set(lambda: None)
        self.addCleanup(collect.checkpoint.reset, token)
        snapshot = self.out/'snapshot.gz'
        snapshot.write_bytes(b'previous')
        with patch.dict(os.environ, V_USAGE_PACED_READ='1'), \
                patch.object(pacing, 'physical_bytes', side_effect=OSError('io inaccessible')):
            with self.assertRaises(OSError):
                app.run(self.root, self.out, now=60, incremental=True)
        self.assertEqual(snapshot.read_bytes(), b'previous')
        self.assertIsNone(collect.pacing.get())

    def test_unsupported_rowid_and_lowest_rowid(self):
        text = '{"claudeCliSessionId":"cid"}'
        self.pace(lambda: None)
        self.db.execute("INSERT INTO session_nodes(rowid,current_session_id,entry_json) VALUES(?,?,?)",
                        (-2**63,'lowest',text))
        self.db.commit()
        self.assertEqual(list(collect.binding_rows(self.db)), [('lowest','cid')])
        self.db.executescript("""
            DROP TABLE session_nodes;
            CREATE TABLE session_nodes(current_session_id PRIMARY KEY,entry_json) WITHOUT ROWID;
        """)
        self.db.execute("INSERT INTO session_nodes VALUES('no-rowid',?)", (text,))
        self.db.commit()
        self.assertEqual(list(collect.binding_rows(self.db)), [('no-rowid','cid')])

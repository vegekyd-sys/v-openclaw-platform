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

    def interrupted(self, kind):
        env = patch.dict(os.environ, V_USAGE_PACED_READ='1', V_USAGE_RESUME_COLD='1')
        env.start()
        self.addCleanup(env.stop)
        signal = app.Pressure()
        signal.signal = lambda *args: 0
        token = collect.checkpoint.set(signal)
        self.addCleanup(collect.checkpoint.reset, token)
        counter = patch.object(pacing, 'physical_bytes', return_value=0)
        counter.start()
        self.addCleanup(counter.stop)
        snap = self.out/'snapshot.gz'
        snap.write_bytes(b'prior')
        original = pacing.ReadPacer.progress

        def stop(meter):
            original(meter)
            self.assertFalse(meter.db.in_transaction)
            self.assertTrue(signal.saved_progress)
            self.assertEqual(meter.counts["partialCheckpoints"], 1)
            raise app.DiskPressure('interrupted')

        with patch.object(delta if kind == 'session' else collect, 'PROGRESS_BYTES', 1), \
                patch.object(pacing.ReadPacer, 'progress', stop):
            with self.assertRaises(app.DiskPressure):
                app.run(self.root, self.out, now=60, incremental=True)
        self.assertEqual(snap.read_bytes(), b'prior')
        with closing(sqlite3.connect(self.out/'usage-v2.sqlite')) as cache:
            self.assertTrue(any(collect.unpack(h)['mark'][-1] == 'incomplete'
                                for h, in cache.execute('SELECT header FROM source WHERE kind=?', (kind,))))
            self.assertFalse(cache.execute('SELECT 1 FROM subtotal').fetchone())

    def compare_full(self):
        full = self.base/'full'
        full.mkdir(exist_ok=True)
        result = app.run(self.root, self.out, now=61, incremental=True)
        app.run(self.root, full, now=61, full=True)
        def read(d):
            return json.loads(gzip.decompress((d/'snapshot.gz').read_bytes()))
        self.assertEqual(read(self.out), read(full))
        return result['sources']

    def make_session(self):
        for i in range(5, 42):
            self.fx.emit('sid', i, 'assistant', {}, 1, usage=dict(input=i))
        self.interrupted('session')

    def test_resume_incomplete_generation_with_new_append(self):
        self.make_session()
        self.fx.emit('sid', 42, 'assistant', {}, 1, usage=dict(input=42))
        self.assertEqual(self.compare_full()['sessionsResumed'], 1)
        self.assertEqual(self.compare_full()['sessionsReused'], 2)

    def test_generation_replacement_rejects_partial(self):
        self.make_session()
        self.db.execute("UPDATE transcript_rewrite_watermarks SET generation='g2'")
        self.fx.emit('sid', 6, 'assistant', {}, 1, usage=dict(input=666))
        self.assertNotIn('sessionsResumed', self.compare_full())

    def test_rollout_partial_then_growth_cannot_trust_tail_digest(self):
        self.interrupted('rollout')
        self.assertEqual(self.compare_full()['rolloutCheckpointsResumed'], 1)
        self.rewrite_rollout()
        self.assertEqual(self.compare_full()['rolloutsRead'], 1)

    def rewrite_rollout(self):
        path = self.fx.logs/'a.jsonl'
        text = path.read_text()
        changed = text.replace('70', '92') + '{}\n'
        self.assertNotEqual(changed, text + '{}\n')
        path.write_text(changed)

    def test_rollout_changed_during_deferral_rejects_partial(self):
        self.interrupted('rollout')
        self.rewrite_rollout()
        self.assertEqual(self.compare_full()['rolloutsRead'], 1)

    def test_disk_blip_parks_only_after_commit_then_requires_three_quiet_samples(self):
        signal = app.Pressure()
        io = iter([11.33, 0, 0, 13, 0, 0, 0])
        signal.signal = lambda kind: next(io) if kind == 'io' else 0
        with closing(sqlite3.connect(':memory:')) as cache, \
                patch.object(pacing, 'physical_bytes', return_value=0), \
                patch.dict(os.environ, V_USAGE_RESUME_COLD='1'):
            cache.execute('BEGIN')
            meter = pacing.ReadPacer(cache, signal)
            meter.pending_new = 1
            with patch.object(app.time, 'sleep', lambda _: self.assertFalse(cache.in_transaction)):
                meter()
            self.assertTrue(signal.saved_progress)
            self.assertEqual(signal.idle_left, 174)

    def test_hard_stop_and_budget_exhaustion(self):
        for kind, value, idle in [('memory', 2, 0), ('io', 25, 0), ('io', 11, 45)]:
            signal = app.Pressure()
            signal.signal = lambda name: value if name == kind else 0
            with patch.object(app.time, 'sleep') as sleep, self.assertRaises(app.Deferred):
                signal.between_reads(lambda: None)
            self.assertEqual(sleep.call_count, idle)
        with patch.object(app.time, 'sleep') as sleep, self.assertRaises(app.DiskPressure):
            signal()
        sleep.assert_not_called()

    def test_binding_predicate_index_when_available(self):
        self.db.executescript("""
            CREATE INDEX bindings ON session_nodes(current_session_id)
                 WHERE entry_json LIKE '%claude-cli%' OR entry_json LIKE '%claudeCliSessionId%';
            INSERT INTO session_nodes VALUES('a','{"claudeCliSessionId":"a"}');
            INSERT INTO session_nodes VALUES('b','{"cliSessionIds":{"claude-cli":"b"}}');
            INSERT INTO session_nodes VALUES('c','{}');
        """)
        self.pace(type('Meter', (), {'recover': True})())
        with patch.object(collect, 'paged_scan', side_effect=AssertionError):
            self.assertEqual(sorted(collect.binding_rows(self.db)), [('a','a'), ('b','b')])

    def test_revert_can_use_partial_generation(self):
        self.make_session()
        with patch.dict(os.environ, V_USAGE_RESUME_COLD='0'):
            self.assertEqual(self.compare_full()['sessionsResumed'], 1)

    def test_revert_without_checkpoint_support_rereads_partial_file(self):
        self.interrupted('rollout')
        with patch.dict(os.environ, V_USAGE_RESUME_COLD='0'):
            self.assertEqual(self.compare_full()['rolloutsRead'], 1)

    def test_phase_counters_exclude_identifiers_and_sum_exactly_on_abort(self):
        from contextlib import redirect_stdout
        output = io.StringIO()
        with closing(sqlite3.connect(':memory:')) as db, \
                patch.dict(os.environ, V_USAGE_RESUME_COLD='1'), \
                patch.object(pacing, 'physical_bytes', side_effect=[10, 20, 24, 30]), \
                redirect_stdout(output), self.assertRaises(app.Deferred):
            with pacing.paced(db, app.Pressure()):
                collect.phase('sessions')
                collect.phase('archives')
                raise app.Deferred('fixture')
        self.assertEqual(json.loads(output.getvalue().split(' ', 2)[2])['readBytes'],
                         dict(cache=10, sessions=4, archives=6))

    def test_severe_io_waits_only_outside_sql_and_preserves_limits(self):
        signal = app.Pressure()
        signal.enable_parking()
        io = iter([14, 17.99, 20.79, 25.36, 31.34, 48.7, 8, 11, 3.7, 1.4, 0])
        signal.signal = lambda kind: next(io) if kind == 'io' else 0
        elapsed = []
        with patch.object(app.time, 'sleep', lambda n: elapsed.append(n)):
            signal.between_reads(lambda: elapsed.append("commit"))
        self.assertEqual(elapsed, ["commit"] + [1]*10)
        self.assertEqual(signal.idle_seconds, 10)
        signal.signal = lambda kind: 58.77 if kind == 'io' else 0
        with patch.object(app.time, 'sleep') as sleep, self.assertRaises(app.DiskPressure):
            signal.recheck()
        sleep.assert_not_called()

    def test_parking_releases_wal_and_private_write_before_sleep(self):
        for i in range(5, 50):
            self.fx.emit("sid", i, "assistant", {}, 1, usage=dict(input=i))
        signal = app.Pressure()
        levels = iter([11, 26, 32, 8, 5, 0])
        signal.signal = lambda kind: next(levels, 0) if kind == 'io' else 0
        signal.enable_parking()
        token = collect.checkpoint.set(signal)
        self.addCleanup(collect.checkpoint.reset, token)
        cache = self.out/'cache'
        with delta.store(cache) as db, collect.database(self.path) as reader, \
                patch.dict(os.environ, V_USAGE_RESUME_COLD='1'), \
                patch.object(pacing, 'physical_bytes', return_value=0), pacing.paced(db, signal):
            def idle(_):
                self.assertFalse(db.in_transaction)
                with closing(sqlite3.connect(cache, timeout=0)) as other:
                    other.execute('BEGIN IMMEDIATE')
                self.assertEqual(self.db.execute('PRAGMA wal_checkpoint(TRUNCATE)').fetchone(), (0, 0, 0))
            with patch.object(app.time, 'sleep', idle):
                rows = list(delta.generation_events(reader, 'sid', 0, 49))
        self.assertEqual(len(rows), 49)
        self.assertEqual(signal.idle_seconds, 5)

    def test_maintenance_memory_and_cpu_cancel_parking(self):
        for kind in ['restart', 'memory', 'cpu']:
            guard = app.Pressure(steady=True)
            guard.enable_parking()
            readings = iter([0, 60])
            guard.signal = lambda name, *args: (next(readings) if name == kind else
                                               45 if name == 'io' else 0)
            with patch.object(app, 'maintenance_active', side_effect=[False, True] if kind == 'restart'
                              else lambda path: False), patch.object(app.time, 'sleep') as sleep, \
                    self.assertRaisesRegex(app.Deferred, 'maintenance' if kind == 'restart' else kind):
                guard.between_reads(lambda: None)
            self.assertEqual(sleep.call_count, 1 if kind == 'restart' else 4)

    def test_parking_bounded_no_reads_admitted_after_timeout(self):
        guard = app.Pressure()
        guard.enable_parking()
        guard.signal = lambda kind: 58 if kind == 'io' else 0
        with patch.object(app.time, 'sleep') as sleep:
            for _ in range(6):
                with self.assertRaisesRegex(app.DiskPressure, 'quiet period'):
                    guard.between_reads(lambda: None)
            self.assertEqual(sleep.call_count, 900)
        guard.deadline = 0
        with patch.object(app.time, 'sleep') as sleep, self.assertRaisesRegex(app.ProgressTimeout, 'time budget'):
            guard.between_reads(lambda: self.fail('deadline caught as I/O'))
        sleep.assert_not_called()

    def test_paced_parking_mode_requires_all_options(self):
        for paced, resume, park in [('0','1','1'), ('1','0','1'), ('1','1','0'), ('1','1','1')]:
            guard = app.Pressure()
            guard.signal = lambda *args: 0
            token = collect.checkpoint.set(guard)
            try:
                with patch.dict(os.environ, V_USAGE_PACED_READ=paced, V_USAGE_RESUME_COLD=resume,
                                V_USAGE_PARK_IO=park), patch.object(pacing, 'physical_bytes', return_value=0):
                    self.compare_full()
                self.assertEqual(guard.park_io, '0' not in (paced, resume, park))
            finally:
                collect.checkpoint.reset(token)

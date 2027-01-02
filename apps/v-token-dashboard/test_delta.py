import gzip
import json
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch

import collect
import delta
import local_snapshot as app
from test_incremental import Fixture, line
from test_install import IDS, install, options


class DeltaTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name)
        self.root, self.out = self.base / "state", self.base / "stage"
        self.out.mkdir()
        self.path = self.out / "usage-v2.sqlite"
        self.fx = Fixture(self.root)
        self.db = self.fx.db
        self.addCleanup(self.db.close)
        self.db.executescript("""
            CREATE TABLE transcript_rewrite_watermarks(session_id PRIMARY KEY, generation, updated_at);
            INSERT INTO transcript_rewrite_watermarks VALUES('sid','g1',1),('dm','g2',1);
            CREATE TABLE session_nodes(current_session_id,entry_json,updated_at);
            ALTER TABLE session_transcript_archives ADD COLUMN archive_sha256;
            UPDATE session_transcript_archives SET archive_sha256='original';
        """)

    def compare(self, start=30, end=60, **kw):
        with delta.store(self.path) as db:
            cache = delta.DeltaCache(db, end, **kw)
            result = collect.collect(self.root, start, end, cache, ledger=delta.DeltaLedger(start,end))
        self.assertEqual(result, collect.collect(self.root, start, end))
        return cache.counts

    def test_no_work_then_append_then_rewrite_at_same_sequence(self):
        self.compare()
        stable = self.compare(end=61)
        self.assertEqual(stable['groupsReused'], 3)
        for key in ['groupsComputed','payloadBytesRead','payloadBytesWritten','sourcesWritten']:
            self.assertEqual(stable[key], 0)
        self.fx.emit("sid",5,"assistant",{},1,ts=55,usage=dict(input=12))
        change = self.compare()
        self.assertEqual(change['sessionsResumed'], 1)
        self.assertEqual(change['sourcesWritten'], 1)
        self.fx.emit("sid",4,"assistant",{},3,ts=50,usage=dict(input=320))
        self.db.execute("UPDATE transcript_rewrite_watermarks SET generation='changed' WHERE session_id='sid'")
        self.db.commit()
        change = self.compare()
        self.assertEqual(change['sessionsRead'], 1)
        self.assertEqual(change['groupsComputed'],1)
        self.assertEqual(change['groupsReused'],2)
        self.assertEqual(change['sourcesRemoved'],1)

    def test_metadata_rebind_and_native_duplicate_removed(self):
        self.compare()
        self.db.execute("UPDATE conversations SET native_direct_user_id='other'")
        self.db.commit()
        self.assertEqual(self.compare()['sourcesWritten'],1)
        with (self.fx.logs/'a.jsonl').open('a') as out:
            out.write(line('token_usage_record', turn_id='turn1',response_id='unique',usage={'input_tokens':7}))
        self.assertEqual(self.compare()['rolloutsResumed'],1)
        (self.fx.logs/'a.jsonl').unlink()
        self.assertEqual(self.compare()['sourcesRemoved'],1)
        self.db.execute("DELETE FROM session_windows WHERE session_id='sid'")
        self.db.commit()
        self.assertEqual(self.compare()['sourcesRemoved'],1)

    def test_cross_session_identity_merge_then_split(self):
        self.compare()
        self.fx.emit("dm",3,"assistant",{},1,usage=dict(input=31),responseId="unique")
        self.assertEqual(self.compare()['groupsComputed'],1)
        self.db.execute("DELETE FROM transcript_events WHERE session_id='dm' AND seq=3")
        self.db.execute("UPDATE transcript_rewrite_watermarks SET generation='g3' WHERE session_id='dm'")
        self.db.commit()
        self.assertEqual(self.compare()['groupsComputed'],2)

    def test_window_expiration_and_future_events(self):
        self.fx.emit("sid",5,"assistant",{},3,ts=61,usage=dict(input=110))
        self.compare()
        self.assertEqual(self.compare(end=61)['groupsComputed'],0)
        self.assertEqual(self.compare(end=62)['groupsComputed'],1)
        self.compare(start=51,end=64)
        self.compare(start=20,end=57)
        self.compare(start=51,end=71)

    def test_archive_checksum_and_fallback_clock(self):
        self.compare()
        self.db.execute("UPDATE session_transcript_archives SET archive_sha256='replaced',archive_blob=?",
                        (gzip.compress(b'{"id":"archived","timestamp":50,"message":{"role":"assistant","usage":{"input":1}}}'),))
        self.db.commit()
        self.assertEqual(self.compare()['archivesRead'],1)
        self.db.execute("DROP TABLE transcript_rewrite_watermarks")
        self.db.commit()
        self.compare()
        change=self.compare(end=90000)
        self.assertGreater(change['sourcesAudited'],0)
        self.assertEqual(change['archivesRead'],0)

    def test_old_cli_binding_changes_child_metadata_and_no_more_logs(self):
        self.db.execute("INSERT INTO session_nodes VALUES('sid',?,1)",(json.dumps({'claudeCliSessionId':'cid'}),))
        self.db.commit()
        log=self.base/'.claude/projects/work/cid.jsonl'
        child=log.with_suffix('')/'subagents/child.jsonl'
        child.parent.mkdir(parents=True)
        for path,mid in [(log,'p'),(child,'c')]:
            path.write_text(json.dumps(dict(type='assistant',sessionId='cid',timestamp=50,
                message=dict(id=mid,model='opus',content=[],usage=dict(input_tokens=5))))+'\n')
        self.compare()
        self.assertEqual(self.compare()['payloadBytesRead'],0)
        self.db.execute("UPDATE session_nodes SET current_session_id='dm'")
        self.db.commit()
        self.compare()
        child.with_suffix('.meta.json').write_text('{"toolUseId":"x"}')
        self.compare()
        log.unlink()
        self.compare()

    def test_abort_after_checkpoint_only_reuses_validated_inputs(self):
        app.run(self.root,self.out,now=60,incremental=True)
        before = [(self.out/f).read_bytes() for f in ('collect.json','snapshot.gz')]
        self.db.executemany("INSERT INTO session_windows(session_id,session_key,updated_at) VALUES(?,?,50000)",
                            [(str(i),f'agent:a:{i}') for i in range(150)])
        self.db.commit()
        original=delta.DeltaCache.put
        def interrupt(cache,*args):
            original(cache,*args)
            if cache.counts['sourcesWritten']==131:
                raise app.Deferred("pressure")
        with patch.object(delta.DeltaCache, "put", interrupt), self.assertRaises(app.Deferred):
            app.run(self.root,self.out,now=65,incremental=True)
        self.assertEqual(before,[(self.out/f).read_bytes() for f in ('collect.json','snapshot.gz')])
        change=self.compare(start=app.window(30,65)[0],end=65)
        self.assertEqual(change['sourcesWritten'],22)

    def test_guarded_unit_and_no_legacy_pickle(self):
        files=install.units(options(guarded_incremental=True),IDS)
        self.assertIn("--guarded-incremental",files['v-usage-collect.service'])
        self.assertNotIn('OnFailure=',files.get("v-usage-freshness.service",""))
        for kind in ("memory","io"):
            (self.out/kind).write_text('full avg10=0.0')
        (self.out/'cpu').write_text('some avg10=51.0')
        args=['collect','--out',str(self.out),'--root',str(self.root),'--guarded-incremental']
        guard=app.Pressure(self.out,steady=True)
        with patch.object(app,'Pressure',return_value=guard), patch.object(sys,'argv',args),patch.object(app.time,'sleep'):
            self.assertEqual(app.main(),75)
            self.assertFalse(self.path.exists())
            (self.out/'cpu').write_text('some avg10=1.0')
            self.assertEqual(app.main(),0)
        self.assertEqual(self.path.stat().st_mode & 0o777,0o600)
        self.assertFalse((self.out/'cache.pickle').exists())
        self.assertEqual(json.loads((self.out/'collect.json').read_text())['last']['cacheVersion'],2)

    def test_conflicting_subagent_launch_revokes_inheritance(self):
        self.db.execute("""INSERT INTO session_windows(session_id,session_key,channel,updated_at)
                         VALUES ('kid','agent:a:subagent:kid','subagent',50000)""")
        self.fx.emit("kid",1,"assistant",{},usage=dict(input=29))
        self.compare()
        for sid,seq in (("sid",5),("dm",3)):
            self.fx.emit(sid,seq,"toolResult",{},1,toolName="sessions_spawn",
                         details=dict(childSessionKey="agent:a:subagent:kid",runId=sid,
                                      mode="run",status="accepted"))
            self.compare()
            self.assertEqual(self.compare()['payloadBytesRead'],0)

    def test_same_size_rollout_rewrite_preserving_mtime(self):
        self.compare()
        path=self.fx.logs/"a.jsonl"
        before=path.stat()
        path.write_bytes(path.read_bytes().replace(b'"input_tokens":70', b'"input_tokens":90'))
        os.utime(path,ns=(before.st_atime_ns,before.st_mtime_ns))
        self.assertEqual(self.compare()['rolloutsRead'],1)

    def test_mixed_updates_match_full_oracle(self):
        import random
        rng=random.Random(20270102)
        for i in range(48):
            sid=rng.choice(["sid","dm"])
            seq=self.db.execute("SELECT max(seq) FROM transcript_events WHERE session_id=?",(sid,)).fetchone()[0]+1
            if i%7==0:
                self.db.execute("UPDATE transcript_rewrite_watermarks SET generation=? WHERE session_id=?",
                                ("replace"+str(i),sid))
                seq=2
            self.fx.emit(sid,seq,"assistant",{},1,ts=rng.randrange(45,85),
                         usage=dict(input=rng.randrange(1,100)),responseId="r"+str(rng.randrange(9)))
            if i%5==0:
                with (self.fx.logs/"a.jsonl").open("a") as f:
                    f.write(line("token_usage_record",turn_id="turn1",response_id="r"+str(i),
                                 usage={"input_tokens":5}))
            self.compare(start=30+i//2,end=55+i)

    def test_abort_if_generation_changes_inside_read(self):
        orig=collect.Recorder.read_events
        self.db.execute("PRAGMA journal_mode=WAL")
        def switch(recorder, *args):
            state=orig(recorder,*args)
            self.db.execute("UPDATE transcript_rewrite_watermarks SET generation='new'")
            self.db.commit()
            return state
        with patch.object(collect.Recorder,"read_events",switch), self.assertRaisesRegex(RuntimeError,"generation"):
            self.compare()
        self.compare()

    def test_guarded_mode_does_not_run_daily_rebuild(self):
        app.run(self.root,self.out,now=60,incremental=True)
        old=app.run(self.root,self.out,now=95000,incremental=True)
        self.assertEqual(old["mode"],"incremental")
        self.assertEqual(old["sources"]["sessionsReused"],2)
        self.assertNotIn("archivesRead",old["sources"])
        (self.out/"full-requested").touch()
        rebuilt=app.run(self.root,self.out,now=95001,incremental=True)
        self.assertEqual(rebuilt["mode"],"full")
        self.assertEqual(rebuilt["sources"]["sessionsRead"],2)
        self.assertEqual(rebuilt["sources"]["archivesRead"],1)

    def test_cli_high_io_keeps_public_cutoff_then_recovery(self):
        args=["collect","--out",str(self.out),"--root",str(self.root),"--guarded-incremental"]
        for kind in ("io","memory"):
            (self.out/kind).write_text("full avg10=0.0")
        guard=app.Pressure(self.out,steady=True)
        with patch.object(app,"Pressure",return_value=guard), patch.object(sys,"argv",args), \
                patch.object(app.time,"sleep"),patch.object(app.time,"time",return_value=60):
            self.assertEqual(app.main(),0)
            saved={p:p.read_bytes() for p in [self.path,self.out/"collect.json",self.out/"snapshot.gz"]}
            self.fx.emit("sid",5,"assistant",{},1,ts=52,usage=dict(input=17))
            (self.out/"io").write_text("full avg10=58.77")
            self.assertEqual(app.main(),75)
            self.assertEqual(saved,{p:p.read_bytes() for p in saved})
            (self.out/"io").write_text("full avg10=0.07")
            self.assertEqual(app.main(),0)
            got=json.loads(gzip.decompress((self.out/"snapshot.gz").read_bytes()))
            expected=collect.collect(self.root,got["start"],got["end"])
            self.assertEqual(got["rows"],expected["rows"])
            self.assertEqual(got["stats"],expected["stats"])

    def test_cache_corruption_does_not_replace_snapshot_or_switch_to_full(self):
        app.run(self.root,self.out,now=60,incremental=True)
        before=(self.out/"snapshot.gz").read_bytes()
        self.path.write_bytes(b"broken sqlite cache")
        with patch.object(app,"collect") as mock_collect, self.assertRaises(sqlite3.DatabaseError):
            app.run(self.root,self.out,now=65,incremental=True)
        mock_collect.assert_not_called()
        self.assertEqual((self.out/"snapshot.gz").read_bytes(),before)

    def test_growing_rollout_with_rewritten_head_and_same_last_4k(self):
        path = self.fx.logs / "a.jsonl"
        with path.open("a") as f:
            f.write(line("note", details="a"*6000))
        self.compare()
        before = path.read_bytes()
        changed = before.replace(b'"input_tokens":70', b'"input_tokens":90')
        self.assertNotEqual(before, changed)
        self.assertEqual(before[-4096:], changed[-4096:])
        path.write_bytes(changed + line("token_usage_record", turn_id="turn1", response_id="new",
                                         usage={"input_tokens":5}).encode())
        counts = self.compare()
        self.assertEqual(counts["rolloutsRead"], 1)
        self.assertEqual(counts["rolloutPrefixBytesChecked"],len(before))
        self.assertEqual(self.compare()["rolloutPrefixBytesChecked"],0)
        with path.open("a") as f:
            f.write(line("token_usage_record",turn_id="turn1",response_id="another",usage={"input_tokens":3}))
        self.assertEqual(self.compare()["rolloutsResumed"],1)

    def test_legacy_rewrites_detected_with_and_without_growth(self):
        self.db.execute("DROP TABLE transcript_rewrite_watermarks")
        self.db.commit()
        self.compare()
        for growing in (False,True):
            self.fx.emit("sid",2,"assistant",{},1,usage=dict(input=14 if growing else 12),responseId="replaced")
            self.db.execute("UPDATE session_windows SET updated_at=updated_at+1 WHERE session_id='sid'")
            self.db.commit()
            if growing:
                self.fx.emit("sid",5,"assistant",{},1,usage=dict(input=7))
            counts = self.compare()
            self.assertEqual(counts["sessionsRead"],1)
            self.assertEqual(counts["sessionsReused"],1)
            self.assertEqual(counts["sessionPrefixesChecked"],int(growing))
            self.assertEqual(self.compare()["sessionPrefixesChecked"],0)

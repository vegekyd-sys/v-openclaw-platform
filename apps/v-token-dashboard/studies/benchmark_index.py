"""Measure the extra foreground work of the optional index, only in disposable synthetic databases."""
import json
from pathlib import Path
import sqlite3
import statistics
import tempfile
import time

schema_file = Path(__file__).resolve().parents[3] / "lab/release-files/restart-reads/openclaw-agent-db-maintenance-DYSkzMMg.js"
schema = json.loads(next(s for s in schema_file.read_text().splitlines()
                         if s.startswith("const OPENCLAW_AGENT_SCHEMA_SQL = ")).split(" = ",1)[1].rstrip(";"))
ddl=Path(__file__).with_name("claude-index.sql").read_text()
for size in (2048,32768):
    with tempfile.TemporaryDirectory() as temp:
        db = sqlite3.connect(Path(temp)/"demo.sqlite")
        db.executescript("PRAGMA journal_mode=WAL;PRAGMA trusted_schema=OFF;"+schema)
        values=[(json.dumps({"pad":"z"*size,"counter":i}),str(i)) for i in range(256)]
        db.executemany("INSERT INTO session_nodes(entry_json,session_key,current_session_id,updated_at) VALUES(?,?, 's',1)",values)
        db.commit()
        samples={False:[],True:[]}
        for trial in range(6):
            for enabled in (trial%2==0,trial%2!=0):
                db.executescript("DROP INDEX IF EXISTS idx_agent_usage_claude_candidates;"+(ddl if enabled else ""))
                db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
                values=[(json.dumps({"pad":"z"*size,"counter":i,"phase":str(trial)+str(int(enabled))}),str(i))
                        for i in range(256)]
                start=time.perf_counter()
                db.executemany("UPDATE session_nodes SET entry_json=?,updated_at=updated_at+1 WHERE session_key=?",values)
                db.commit()
                samples[enabled].append((time.perf_counter()-start)*1000/len(values))
        print(size, "median ms/update", {k:round(statistics.median(v),4) for k,v in samples.items()})
        db.close()

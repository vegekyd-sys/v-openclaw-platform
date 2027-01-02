"""Synthetic, offline benchmark. No user home, database or credentials needed.
Run once per mode from the dashboard folder. Pass --index only for the optional
partial-index experiment. All DDL applies to a disposable fixture only.
"""
import argparse
import gzip
import hashlib
import json
from pathlib import Path
import resource
import re
import sqlite3
import subprocess
import sys
import tempfile
import time

app = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(app))
import collect
import local_snapshot

parser = argparse.ArgumentParser()
parser.add_argument("--index", action="store_true")
parser.add_argument("--delta", action="store_true")
parser.add_argument("--sessions", type=int, default=4096)
parser.add_argument("--width", type=int, default=32768)
parser.add_argument("--events", type=int, default=30)
args = parser.parse_args()
schema_file = app.parents[1] / "lab/release-files/restart-reads/openclaw-agent-db-maintenance-DYSkzMMg.js"
schema = json.loads(next(s for s in schema_file.read_text().splitlines()
                         if s.startswith("const OPENCLAW_AGENT_SCHEMA_SQL = ")).split(" = ",1)[1].rstrip(";"))


def records(n):
    for i in range(n):
        node = {"pad": "x" * args.width}
        if i == 0:
            node["claudeCliSessionId"] = "cid"
        yield f"k{i}", f"s{i}", json.dumps(node), 1


def events(n, start, stop):
    for i in range(n):
        for j in range(start, stop):
            yield f"s{i}", j, json.dumps(dict(id=f"id{i}-{j}",timestamp=100, message=dict(
                role="assistant", model="m", provider="p", usage=dict(input=j,output=3)))), 100000


def query_cost(path):
    sql = """SELECT current_session_id,entry_json FROM session_nodes
             WHERE entry_json LIKE '%claude-cli%' OR entry_json LIKE '%claudeCliSessionId%'"""
    raw = subprocess.run(["sqlite3", "-readonly", "-batch",str(path)], check=True,
                        input=f'PRAGMA mmap_size=0; PRAGMA cache_size=-2048;\nEXPLAIN QUERY PLAN {sql};\n.stats on\n{sql};',
                        capture_output=True,text=True).stdout
    return [x for x in raw.splitlines() if x.startswith(("Page cache misses","Fullscan Steps","\x60--","QUERY PLAN"))]


with tempfile.TemporaryDirectory() as tmp:
    out = Path(tmp)
    root = out/"source"
    path = root/"agents/a/agent/openclaw-agent.sqlite"
    path.parent.mkdir(parents=True)
    db = sqlite3.connect(path)
    db.executescript("PRAGMA page_size=4096;"+schema)
    db.executemany("INSERT INTO session_nodes(session_key,current_session_id,entry_json,updated_at) VALUES(?,?,?,?)",
                   records(args.sessions))
    db.executemany("INSERT INTO session_windows(session_id,session_key,updated_at,created_at) VALUES(?,?,100000,1)",
                   ((f"s{i}",f"k{i}") for i in range(args.sessions)))
    db.executemany("INSERT INTO transcript_rewrite_watermarks VALUES(?,'g',1)", ((f"s{i}",) for i in range(args.sessions)))
    insert = "INSERT INTO transcript_events(session_id,seq,event_json,created_at) VALUES(?,?,?,?)"
    db.executemany(insert,events(args.sessions,1,args.events+1))
    db.commit()
    if args.index:
        db.executescript(Path(__file__).with_name("claude-index.sql").read_text())
    print("binding",query_cost(path))
    log = out/".claude/projects/w/cid.jsonl"
    log.parent.mkdir(parents=True)
    log.write_text(json.dumps(dict(type="assistant",sessionId="cid",timestamp=100,message=dict(
        id="m",model="opus",content=[],usage=dict(input_tokens=5))))+"\n")
    local_snapshot.enrich=lambda data,*a:data
    for phase,now in (("initial",110),("steady",120),("append",130),("rebind",140)):
        if phase=="append":
            db.executemany(insert,events(2,args.events+1,args.events+2))
            db.commit()
        if phase=="rebind":
            db.execute("UPDATE session_nodes SET entry_json='{}' WHERE session_key='k0'")
            db.execute("UPDATE session_nodes SET entry_json=? WHERE session_key='k2'",
                       (json.dumps({"cliSessionIds":{"claude-cli":"cid"}}),))
            db.commit()
        t=time.monotonic()
        result=local_snapshot.run(root,out,now=now,incremental=args.delta)
        elapsed=round(time.monotonic()-t,3)
        data=json.loads(gzip.decompress((out/"snapshot.gz").read_bytes()))
        assert len(data["rows"])==args.sessions+1
        assert next(r[3] for r in data["rows"] if r[4]=="claude-cli")==("a/s2" if phase=="rebind" else "a/s0")
        total=sum(row[-2] for row in data["rows"])
        signature=hashlib.sha256(json.dumps(data,sort_keys=True).encode()).hexdigest()[:16]
        print(phase,elapsed,signature,total,result["sources"],"cacheBytes",
              (out/("usage-v2.sqlite" if args.delta else "cache.pickle")).stat().st_size)
    print("peakMiB",round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss /
                          (1024**2 if sys.platform == "darwin" else 1024),1))
    db.close()

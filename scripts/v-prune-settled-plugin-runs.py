#!/usr/bin/env python3
"""One-time cleanup of settled plugin-launched subagent runs and their Codex thread bindings.

V 2026-11-29: subagent_runs holds 33,729 rows (404 MB). 33,478 are plugin-launched (Workboard
cards, v-meeting-bridge) keep runs that settled; the core never removes them, every Gateway start
restores all of them, and 13,927 Codex app-server thread bindings (427 MB of plugin_state_entries,
all "active") belong to their child sessions. Night Shift cards and meeting-bridge records have no
retention requirement (Tianyi, 2026-11-29). From plugin-run-retention-v1 on, the sweeper forgets
new ones 24 h after they settle; this script clears the backlog once.

Selection mirrors isRetainedPluginRunExpired (lab/patch-plugin-run-retention.mjs), limited by --labels
(default Workboard and meeting bridge, the two Tianyi named): label plugin:*,
cleanup keep, spawnMode != session, execution ended, cleanupCompletedAt older than --hours, no
requester wake, no kill intent/reconciliation, no restart recovery, not interrupted-recovery owned,
delivery not pending/in_progress. A binding is selected only when its child is a dedicated subagent
session (agent:<id>:subagent:*; meeting-bridge runs point at the user's own chat, whose binding stays)
and every run row of that child is selected (a retried card with a live run keeps its binding). Child sessions,
transcripts and attachments are not touched.

The Gateway keeps the registry and the binding store in memory and writes them back, so --apply
refuses to run while the unit is active: run it through `v-self-restart --while-stopped`.
Run as the database owner (openclaw), never root (root-owned -wal/-shm files lock the Gateway out).

  sudo -n -u openclaw python3 v-prune-settled-plugin-runs.py                 # dry run, counts only
  sudo -n -u openclaw python3 v-prune-settled-plugin-runs.py --apply \\
      --export-dir /srv/openclaw-data/disk1/openclaw/backups/plugin-run-retention-YYYYMMDD-HHMM

--apply writes runs.jsonl.gz and bindings.jsonl.gz (every column of every deleted row) plus
manifest.json with counts and sha256, re-reads the export to check it, then deletes by primary key
in one transaction and checks the counts again. Restore: --restore DIR re-inserts the rows.
"""
import argparse, base64, gzip, hashlib, json, os, subprocess, sqlite3, sys, time

STATE_DB = "/home/openclaw/.openclaw/state/openclaw.sqlite"
UNIT = "openclaw-gateway.service"
BINDING_NS = ("codex", "app-server-thread-bindings")


def binding_key(agent_id, session_key):
    digest = base64.urlsafe_b64encode(hashlib.sha256(session_key.encode()).digest()).rstrip(b"=").decode()
    return f"session-key:{agent_id}:{digest}"


DEFAULT_LABELS = "plugin:workboard,plugin:v-meeting-bridge"


def expired(p, now_ms, retention_ms, labels=None):
    ex = p.get("execution") or {}
    d = (p.get("delivery") or {}).get("status")
    return (
        isinstance(p.get("label"), str) and p["label"].startswith("plugin:")
        and (labels is None or p["label"] in labels)
        and p.get("cleanup") == "keep" and p.get("spawnMode") != "session"
        and isinstance(ex.get("endedAt"), (int, float))
        and isinstance(p.get("cleanupCompletedAt"), (int, float))
        and now_ms - p["cleanupCompletedAt"] > retention_ms
        and not p.get("requesterSettleWake") and not p.get("killIntent") and not p.get("killReconciliation")
        and not ex.get("restartRecovery") and p.get("terminalOwner") != "interrupted-recovery"
        and d not in ("pending", "in_progress")
    )


def select(db, now_ms, retention_ms, labels=None):
    cols = [r[1] for r in db.execute("PRAGMA table_info(subagent_runs)")]
    runs, by_child = [], {}
    for row in db.execute(f"SELECT {','.join(cols)} FROM subagent_runs"):
        rec = dict(zip(cols, row))
        try:
            payload = json.loads(rec["payload_json"])
        except Exception:
            payload = None
        ok = payload is not None and expired(payload, now_ms, retention_ms, labels)
        by_child.setdefault(rec["child_session_key"], []).append(ok)
        if ok:
            runs.append(rec)
    keys = {}
    for child, flags in by_child.items():
        if all(flags):
            parts = child.split(":")
            # Only dedicated subagent children (Workboard cards). A meeting-bridge run's child is the
            # user's own chat session; its Codex binding is that live chat's thread and stays.
            if len(parts) > 3 and parts[0] == "agent" and parts[2] == "subagent":
                keys[binding_key(parts[1], child)] = child
    bcols = [r[1] for r in db.execute("PRAGMA table_info(plugin_state_entries)")]
    bindings = [dict(zip(bcols, r)) for r in db.execute(
        f"SELECT {','.join(bcols)} FROM plugin_state_entries WHERE plugin_id=? AND namespace=?", BINDING_NS)
        if r[bcols.index("entry_key")] in keys]
    return cols, runs, bcols, bindings


def gateway_active():
    r = subprocess.run(["systemctl", "is-active", UNIT], capture_output=True, text=True)
    return r.stdout.strip() not in ("inactive", "failed", "unknown")


def write_jsonl(path, rows):
    h = hashlib.sha256()
    with gzip.open(path, "wt", encoding="utf-8") as f:
        for r in rows:
            line = json.dumps(r, ensure_ascii=False, separators=(",", ":")) + "\n"
            h.update(line.encode()); f.write(line)
    with open(path, "rb") as f:
        os.fsync(f.fileno())
    return h.hexdigest()


def read_jsonl(path):
    with gzip.open(path, "rt", encoding="utf-8") as f:
        return [json.loads(l) for l in f]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--state-db", default=STATE_DB)
    ap.add_argument("--hours", type=float, default=24)
    ap.add_argument("--apply", action="store_true")
    ap.add_argument("--labels", default=DEFAULT_LABELS, help="comma-separated run labels to clear; 'plugin:*' for every plugin")
    ap.add_argument("--export-dir")
    ap.add_argument("--restore")
    ap.add_argument("--allow-running-gateway", action="store_true", help="tests only")
    a = ap.parse_args()
    if os.geteuid() == 0:
        sys.exit("refusing to run as root: run as the database owner (sudo -n -u openclaw)")
    if (a.apply or a.restore) and not a.allow_running_gateway and gateway_active():
        sys.exit(f"{UNIT} is active; run this through v-self-restart --while-stopped")
    writing = bool(a.apply or a.restore)
    db = sqlite3.connect(a.state_db if writing else f"file:{a.state_db}?mode=ro", timeout=60, uri=not writing)
    db.execute("PRAGMA busy_timeout = 60000")
    if a.restore:
        m = json.load(open(os.path.join(a.restore, "manifest.json")))
        runs, bindings = read_jsonl(os.path.join(a.restore, "runs.jsonl.gz")), read_jsonl(os.path.join(a.restore, "bindings.jsonl.gz"))
        with db:
            for r in runs:
                db.execute(f"INSERT OR IGNORE INTO subagent_runs ({','.join(m['runColumns'])}) VALUES ({','.join('?'*len(m['runColumns']))})", [r[c] for c in m["runColumns"]])
            for r in bindings:
                db.execute(f"INSERT OR IGNORE INTO plugin_state_entries ({','.join(m['bindingColumns'])}) VALUES ({','.join('?'*len(m['bindingColumns']))})", [r[c] for c in m["bindingColumns"]])
        print(json.dumps({"restored": {"runs": len(runs), "bindings": len(bindings)}}))
        return
    now_ms = int(time.time() * 1000)
    labels = None if a.labels.strip() == "plugin:*" else {x.strip() for x in a.labels.split(",") if x.strip()}
    cols, runs, bcols, bindings = select(db, now_ms, a.hours * 3600e3, labels)
    total_runs = db.execute("SELECT count(*) FROM subagent_runs").fetchone()[0]
    total_bindings = db.execute("SELECT count(*) FROM plugin_state_entries WHERE plugin_id=? AND namespace=?", BINDING_NS).fetchone()[0]
    by_label, by_month = {}, {}
    for r in runs:
        p = json.loads(r["payload_json"])
        lab = p.get("label")
        by_label[lab] = by_label.get(lab, 0) + 1
        month = time.strftime("%Y-%m", time.localtime(p["execution"]["endedAt"] / 1000))
        by_month.setdefault(lab, {})[month] = by_month.setdefault(lab, {}).get(month, 0) + 1
    report = {
        "stateDb": a.state_db, "hours": a.hours, "at": time.strftime("%Y-%m-%d %H:%M:%S %Z"),
        "subagentRuns": {"total": total_runs, "selected": len(runs), "selectedMb": round(sum(len(r["payload_json"]) for r in runs) / 1048576), "byLabel": by_label, "byLabelEndedMonth": {k: dict(sorted(v.items())) for k, v in by_month.items()}, "labels": sorted(labels) if labels else "plugin:*"},
        "codexBindings": {"total": total_bindings, "selected": len(bindings), "selectedMb": round(sum(len(r["value_json"]) for r in bindings) / 1048576)},
        "applied": False,
    }
    if not a.apply:
        print(json.dumps(report, ensure_ascii=False, indent=1))
        return
    if not a.export_dir:
        sys.exit("--apply needs --export-dir")
    os.makedirs(a.export_dir, mode=0o700, exist_ok=False)
    rh = write_jsonl(os.path.join(a.export_dir, "runs.jsonl.gz"), runs)
    bh = write_jsonl(os.path.join(a.export_dir, "bindings.jsonl.gz"), bindings)
    assert len(read_jsonl(os.path.join(a.export_dir, "runs.jsonl.gz"))) == len(runs)
    assert len(read_jsonl(os.path.join(a.export_dir, "bindings.jsonl.gz"))) == len(bindings)
    manifest = {**report, "runColumns": cols, "bindingColumns": bcols, "runsSha256": rh, "bindingsSha256": bh}
    with open(os.path.join(a.export_dir, "manifest.json"), "w") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=1); f.flush(); os.fsync(f.fileno())
    with db:
        db.executemany("DELETE FROM subagent_runs WHERE run_id = ?", [(r["run_id"],) for r in runs])
        db.executemany("DELETE FROM plugin_state_entries WHERE plugin_id = ? AND namespace = ? AND entry_key = ?", [(*BINDING_NS, r["entry_key"]) for r in bindings])
    after_runs = db.execute("SELECT count(*) FROM subagent_runs").fetchone()[0]
    after_bindings = db.execute("SELECT count(*) FROM plugin_state_entries WHERE plugin_id=? AND namespace=?", BINDING_NS).fetchone()[0]
    assert after_runs == total_runs - len(runs), (after_runs, total_runs, len(runs))
    assert after_bindings == total_bindings - len(bindings), (after_bindings, total_bindings, len(bindings))
    report.update(applied=True, exportDir=a.export_dir, after={"subagentRuns": after_runs, "codexBindings": after_bindings})
    with open(os.path.join(a.export_dir, "result.json"), "w") as f:
        json.dump(report, f, ensure_ascii=False, indent=1)
    print(json.dumps(report, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()

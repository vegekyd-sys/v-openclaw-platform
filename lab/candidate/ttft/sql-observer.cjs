// Only loaded by the throwaway candidate. No SQL, identifiers, values or payloads are logged.
if (process.env.VLAB_CANDIDATE_ID && process.argv.includes("gateway")) {
  const { DatabaseSync } = require("node:sqlite");
  const prepare = DatabaseSync.prototype.prepare;
  const plans = new Set();
  DatabaseSync.prototype.prepare = function (sql, ...args) {
    const s = prepare.call(this, sql, ...args);
    if (!/(?:transcript_event|session_transcript_active_events)/iu.test(sql)) return s;
    const kind = sql.includes("boundary_count")
      ? "boundary"
      : sql.includes("serialized_bytes") && sql.includes("event_seq")
        ? "metadata"
        : sql.includes("event_count") && sql.includes("size_bytes")
          ? "aggregate"
          : sql.includes("event_json") && sql.includes(" in (")
            ? "payload"
            : sql.includes("event_json") && sql.includes("context_eligible")
              ? "tail"
              : sql.includes("json_extract")
                ? "extract"
                : "other";
    const db = this;
    const iter = s.iterate;
    s.iterate = function* (...params) {
      if (!plans.has(kind) && ["metadata", "boundary", "aggregate", "tail"].includes(kind)) {
        plans.add(kind);
        const plan = prepare
          .call(db, "EXPLAIN QUERY PLAN " + sql)
          .all(...params)
          .map((r) => r.detail.replace(/[^a-zA-Z0-9_()=?<> .-]/gu, "").slice(0, 120));
        console.error("[ttft-sql] " + JSON.stringify({ kind, plan }));
      }
      const at = performance.now();
      let rows = 0;
      try {
        for (const row of iter.apply(this, params)) {
          rows++;
          yield row;
        }
      } finally {
        const ms = Math.round((performance.now() - at) * 10) / 10;
        if (ms >= 5 || kind === "metadata")
          console.error("[ttft-sql] " + JSON.stringify({ kind, ms, rows }));
      }
    };
    return s;
  };
}

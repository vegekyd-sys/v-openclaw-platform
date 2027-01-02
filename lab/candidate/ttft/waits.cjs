// Diagnostic-only, low volume. An event loop stall alone does not reveal its cause.
// No SQL, directories, call arguments, input, secrets, or exception messages in output.
if (
  /^candidate-[a-f0-9-]{36}$/u.test(process.env.VLAB_CANDIDATE_ID ?? "") &&
  process.env.TTFT_WAITS === "1" &&
  process.argv.includes("gateway")
) {
  const { DatabaseSync, StatementSync } = require("node:sqlite");
  const { channel } = require("node:diagnostics_channel");
  let remaining = 0;
  const report = (data) => {
    if (remaining <= 0) return;
    remaining--;
    console.error("[ttft-wait] " + JSON.stringify(data));
  };
  channel("http.server.request.start").subscribe(({ request }) => {
    if (request?.url === "/candidate/inter-session") remaining = 70;
  });
  const observe = (obj, key) => {
    const fn = obj[key];
    if (typeof fn !== "function") return;
    obj[key] = function (...args) {
      if (remaining <= 0) return Reflect.apply(fn, this, args);
      const at = Date.now();
      let reason;
      try {
        return Reflect.apply(fn, this, args);
      } catch (e) {
        reason = e.errcode;
        throw e;
      } finally {
        const ms = Date.now() - at;
        if (ms > 18) {
          const stack = new Error().stack
            ?.split("\n")
            .slice(2, 9)
            .map((line) => line.match(/at ([a-zA-Z0-9_.$]+) /u)?.[1])
            .filter(Boolean);
          const sql =
            key === "exec" || key === "prepare" ? args[0] : key === "wait" ? "" : this.sourceSQL;
          const group = String(sql ?? "").match(
            /\b(BEGIN|COMMIT|ROLLBACK|PRAGMA|transcript_events|session_nodes|session_transcript_active_events|transcript_event_identities|transcript_fts|transcript_index_state)\b/iu,
          )?.[1];
          report({ key, at, ms, reason, stack, group });
        }
      }
    };
  };
  for (const key of ["exec", "prepare"]) observe(DatabaseSync.prototype, key);
  for (const key of ["all", "get", "run"]) observe(StatementSync.prototype, key);
  observe(Atomics, "wait");
  let last = Date.now();
  setInterval(() => {
    const now = Date.now();
    if (now - last > 90) report({ key: "lag", at: last, ms: now - last - 40 });
    last = now;
  }, 40).unref();
}

// Test-only. Select the already authorized, live VLab OAuth access grant.
// No refresh credentials or account history enter this private run.
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
export async function authorize(c) {
  const { stateDir: dst, config: cfg, dist } = c,
    dir = cfg.agents.entries.makaron.agentDir;
  const src = process.env.VLAB_SHARED_STATE_DIR;
  const idRun = process.env.VLAB_CANDIDATE_ID;
  assert(
    process.getuid() !== 0 && c.platformMode === "mock" && process.env.ISC_FEISHU_MODE === "mock",
  );
  assert.equal(src, "/srv/vlab-production-mirror/labs/instances/db91-parity/state");
  assert(idRun && /^[a-zA-Z0-9_-]+$/.test(idRun));
  const root = "/srv/vlab-production-mirror/labs/candidate-tests/runs/" + idRun;
  assert.equal(dst, root + "/data/state");
  assert.equal(fs.realpathSync(dst), dst);
  assert.equal(path.resolve(dir), dst + "/agents/makaron/agent");
  assert(
    process.env.OPENCLAW_STATE_DIR === dst &&
      dir.startsWith(dst + "/") &&
      !dst.startsWith(src + "/"),
  );
  const names = Object.keys(cfg.auth?.profiles ?? {}).filter(
    (id) => cfg.auth.profiles[id].provider === "openai" && cfg.auth.profiles[id].mode === "oauth",
  );
  assert.equal(names.length, 1);
  const id = names[0];
  const { saveAuthProfileStore } = await import(path.join(dist, "plugin-sdk/agent-runtime.js"));
  assert.equal(typeof saveAuthProfileStore, "function");
  const db = new DatabaseSync(path.join(src, "state/openclaw.sqlite"), { readOnly: true });
  let valid;
  try {
    db.exec("PRAGMA query_only=1; PRAGMA busy_timeout=220");
    assert.equal(
      db
        .prepare(
          "SELECT json_extract(value_json,'$.location') AS t FROM config_machine_state WHERE state_key='auth.sharedStore'",
        )
        .get()?.t,
      "state-db",
    );
    valid = db
      .prepare(
        `SELECT json_extract(i.value,'$.access') AS access, json_extract(i.value,'$.accountId') AS accountId, json_extract(i.value,'$.expires') AS expires FROM config_machine_state s, json_each(s.value_json,'$.profiles') i WHERE s.state_key='authProfiles.store' AND i.key=? AND json_extract(i.value,'$.type')='oauth' AND json_extract(i.value,'$.provider')='openai'`,
      )
      .get(id);
  } finally {
    db.close();
  }
  assert(
    valid?.access && valid.accountId && valid.expires > Date.now() + 3600_000,
    "No current subscription access",
  );
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  assert(fs.realpathSync(dir).startsWith(fs.realpathSync(dst) + "/"));
  const store = {
    version: 1,
    profiles: { [id]: { type: "oauth", provider: "openai", ...valid, refresh: "" } },
    order: { openai: [id] },
  };
  saveAuthProfileStore(store, dir);
  return { active: true, refresh: false };
}

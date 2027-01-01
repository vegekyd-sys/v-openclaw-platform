import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
const { VLAB_CANDIDATE_RUNTIME: rt, VLAB_CANDIDATE_DATA: data } = process.env;
assert(rt && data && data !== process.env.VLAB_SHARED_STATE_DIR);
const dist = join(rt, "openclaw/dist");
const home = mkdtempSync(join(data, "task-fixture-"));
Object.assign(process.env, {
  HOME: home,
  OPENCLAW_STATE_DIR: home,
  OPENCLAW_CONFIG_PATH: join(home, "openclaw.json"),
});
writeFileSync(process.env.OPENCLAW_CONFIG_PATH, "{}");
const registry = "task-registry-B4-CJZk7.js";
const sha = (buf) => createHash("sha256").update(buf).digest("hex");
for (const f of [registry, "tasks-DNVtnKlS.js", "task-registry-activity-DSlVVJwD.js"])
  console.log(f, sha(readFileSync(join(dist, f))));
// Only the synthetic in-process store below is used. No Gateway or live data.
const { r: store } = await import(join(dist, "task-registry.store-DX2X5fCs.js"));
const { et: tasks, x: bump } = await import(join(dist, "task-registry-activity-DSlVVJwD.js"));
const { tasksHandlers } = await import(join(dist, "tasks-DNVtnKlS.js"));
const count = 32768;
const rows = new Map();
for (let i = 0; i < count; i++) {
  const key = "agent:main:case-" + (i % 2048),
    taskId = "task-" + i;
  rows.set(taskId, {
    taskId,
    ownerKey: key,
    requesterSessionKey: key,
    requesterAgentId: "main",
    runtime: "cli",
    scopeKind: "session",
    runId: "run-" + i,
    task: "synthetic",
    status: "succeeded",
    deliveryStatus: "not_applicable",
    notifyPolicy: "done_only",
    createdAt: i + 1,
    endedAt: i + 2,
  });
}
store().loadSnapshot = () => ({ tasks: rows, deliveryStates: new Map() });
const client = { connect: { scopes: ["operator.admin"] } },
  context = { getRuntimeConfig: () => ({ agents: { list: [{ id: "main" }] } }) };
async function page(i) {
  let result;
  await tasksHandlers["tasks.list"]({
    params: { sessionKey: "agent:main:case-" + i, limit: 20 },
    client,
    context,
    respond: (ok, body, err) => {
      result = ok ? body : err.message;
    },
  });
  return result;
}
const sample = await page(0);
assert.equal(tasks.size, count);
assert.equal(sample.tasks?.length, 16, typeof sample === "string" ? sample : "length");
const serial = [];
for (let i = 0; i < 6; i++) serial.push(await page(i));
const patched = process.argv[2] === "fixed";
for (const schedule of ["stable", "intermittent", "constant"]) {
  let turns = 0,
    changes = 0,
    finish = false;
  function step() {
    if (finish) return;
    ++turns;
    if (schedule === "constant" || (schedule === "intermittent" && turns % 128 === 10)) {
      const t = tasks.get("task-100");
      tasks.set(t.taskId, { ...t, lastEventAt: ++changes });
      bump();
    }
    setImmediate(step);
  }
  setImmediate(step);
  const start = performance.now();
  const actual = await Promise.all(Array.from({ length: 6 }, (_, i) => page(i)));
  finish = true;
  const errors = actual.filter((x) => typeof x === "string");
  console.log(
    JSON.stringify({
      schedule,
      turns,
      changes,
      ms: Math.round(performance.now() - start),
      failures: errors.length,
      reason: errors[0],
      equivalent: JSON.stringify(serial) === JSON.stringify(actual),
    }),
  );
  const shouldFail = schedule === "constant" || (!patched && schedule === "intermittent");
  assert.equal(errors.length, shouldFail ? 6 : 0);
  if (schedule !== "stable") assert.ok(changes > 0);
  if (errors.length)
    assert(errors.every((e) => e === "task registry changed during tasks.list; retry"));
  else assert.deepEqual(actual, serial);
}

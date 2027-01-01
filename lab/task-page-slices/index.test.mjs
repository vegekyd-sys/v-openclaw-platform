import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

const read = (path) => readFileSync(new URL("../../" + path, import.meta.url), "utf8");
const manifest = JSON.parse(read("lab/task-page-slices/release.json"));
const [{ source, target, before, after }] = manifest.files;
const prior = read(source.replace("task-page-slices", "registry-lazy-first-turn"));
const updated = read(source);
test("DB91 candidate pins the baseline, release and source mapping", () => {
  const hash = (code) => createHash("sha256").update(code).digest("hex");
  assert.equal(hash(prior), before);
  assert.equal(hash(updated), after);
  assert.deepEqual(JSON.parse(read("lab/task-page-slices/candidate.json")).files, manifest.files);
  assert(
    JSON.parse(read("release/source-map.json")).entries.some(
      (e) =>
        e.layer === "core" &&
        e.path === target.split("/").at(-1) &&
        e.sha256 === after &&
        /^versa:[a-f0-9]{40}$/.test(e.source),
    ),
  );
  const outside = (code) =>
    code.replace(/async function listTaskRecordPage\(params\) \{[^]*?\n\}/, "");
  assert.equal(outside(prior), outside(updated));
});

function run(code, tasks, params) {
  const body = code.slice(
    code.indexOf("function taskMatchesRelatedSession("),
    code.indexOf("function listTaskRecords(filter)"),
  );
  assert(body.includes("async function listTaskRecordPage("));
  let turns = 0;
  const page = new Function(
    "tasks",
    "normalizeOptionalString",
    "resolveTaskSessionAgentId",
    "ensureTaskRegistryReady",
    "readTaskRegistryRevision",
    "setImmediate",
    "cloneTaskRecord",
    "ok",
    "err",
    body + "\nreturn listTaskRecordPage;",
  )(
    tasks,
    (s) => s?.trim(),
    (_, agent) => agent,
    () => {},
    () => 0,
    async () => {
      turns++;
    },
    structuredClone,
    (value) => ({ value }),
    (error) => ({ error }),
  );
  return page(params).then((result) => ({ result, turns }));
}

test("existing agent, session, status, access and page selection agree before and after", async () => {
  const tasks = new Map();
  for (let i = 0; i < 4096; i++) {
    const key = i % 257 === 0 ? "selected" : "other";
    tasks.set(i, {
      taskId: String(i),
      ownerKey: i % 3 === 0 ? key : "other",
      requesterSessionKey: i % 3 === 1 ? key : "other",
      childSessionKey: i % 3 === 2 ? key : "other",
      agentId: "a",
      requesterAgentId: "b",
      createdAt: i % 27,
      status: i % 2 ? "running" : "succeeded",
    });
  }
  for (const sessionKey of [undefined, "selected", "absent", "other"]) {
    for (const sessionAgentId of [undefined, "a", "b"]) {
      for (const statuses of [undefined, ["running"]]) {
        const params = {
          sessionKey,
          sessionAgentId,
          statuses,
          offset: 1,
          limit: 3,
          filter: (t) => Number(t.taskId) % 5 !== 0,
        };
        const a = await run(prior, tasks, params),
          b = await run(updated, tasks, params);
        assert.deepEqual(b.result, a.result);
        if (sessionKey === "selected" || sessionKey === "absent") assert(b.turns < a.turns);
        else assert.equal(b.turns, a.turns);
      }
    }
  }
});

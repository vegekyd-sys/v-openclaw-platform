import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { baseSha, patchFeishuFileLane } from "./patch-feishu-file-lane.mjs";

const read = (name) => fs.readFileSync(new URL(name, import.meta.url), "utf8");
const plan = JSON.parse(read("./feishu-file-lane.plan.json"));
const base = read("./release-files/feishu-phone-control/monitor.account-WFdlCDhR.js");
const file = new URL("../" + plan.files[0].source, import.meta.url);
const after = fs.readFileSync(file, "utf8");

test("ships a single reproducible delta from the phone-control release", () => {
  assert.equal(plan.files.length, 1);
  assert.equal(plan.files[0].before, baseSha);
  assert.equal(patchFeishuFileLane(base), after);
  assert.throws(() => patchFeishuFileLane(after));
  assert.equal(spawnSync(process.execPath, ["--check", fileURLToPath(file)]).status, 0);
  assert.equal(
    createHash("sha256").update(after).digest("hex"),
    "3e382f9cf7c2fe15bcbc4a3e60183f980bdf7598a743019ebd518f4fae8c0731",
  );
});

test("keeps delivery, deferred heartbeat, handoff, dedupe and receipts intact", () => {
  for (const [start, end] of [
    ["deliver: async (rawEnvelope, lifecycle, claim) => {", "function normalizeFeishuChatType$1"],
    [
      "function createFeishuMessageReceiveHandler(",
      "function normalizeFeishuWebhookRateLimitClient(",
    ],
    ["const unavailableMediaCount = mediaList.filter", "function buildFeishuCardButton("],
  ]) {
    const between = (source) => {
      const i = source.indexOf(start),
        j = source.indexOf(end, i);
      assert(i > 0 && j > i);
      return source.slice(i, j);
    };
    assert.equal(between(after), between(base));
  }
});

test("candidate uses only a private DB and loopback model under a clean environment", () => {
  for (const phase of ["files", "files-base"]) {
    const spec = JSON.parse(read("./candidate/feishu-" + phase + ".plan.json"));
    assert.deepEqual(spec.databases, []);
    assert.match(spec.command.at(-1), /exec \/usr\/bin\/env -i /);
    assert(spec.command.at(-1).includes("FT_PHASE=" + phase + " "));
    assert.equal(spec.support.includes(plan.files[0].source), phase === "files");
  }
});

test("maps the exact candidate bytes to the companion source", () => {
  const sha = createHash("sha256").update(after).digest("hex");
  const rows = JSON.parse(read("../release/source-map.json")).entries.filter(
    (entry) =>
      entry.layer === "feishu" &&
      entry.path === "dist/monitor.account-WFdlCDhR.js" &&
      entry.sha256 === sha,
  );
  assert.equal(rows.length, 1);
  assert.match(rows[0].source, /^versa:[0-9a-f]{40}$/);
});

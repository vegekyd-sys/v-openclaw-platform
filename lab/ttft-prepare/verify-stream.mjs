// Exercise the exact card-drain closure in the pinned candidate, including
// its V-specific first-answer telemetry. No network, authorization or CLI.
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import assert from "node:assert/strict";
import { test } from "node:test";
import { part, sha } from "./build.mjs";
import { selectFiles } from "./plan.mjs";

const manifest = JSON.parse(readFileSync("tmp/prepare/C/files.json", "utf8"));
const monitor = selectFiles("C", manifest).find((f) =>
  f.target.endsWith("/monitor.account-WFdlCDhR.js"),
);
const source = readFileSync(monitor.source, "utf8");
assert.equal(sha(source), monitor.after);
const flush = part(source, "const flushStreamingCardUpdate =", "let vModelCardShownCount =");
function harness({ gate, start = null } = {}) {
  const written = [],
    marks = [];
  const state = {
    vCompletion: false,
    streamText: "",
    latestStreamingUpdate: null,
    streamingFlushScheduled: false,
    activeStreamingGeneration: 1,
    streamingStartPromise: start,
    partialUpdateQueue: Promise.resolve(),
    vFirsttextMark: (k) => marks.push(k),
    streaming: {
      isActive: () => true,
      update: async (text) => {
        written.push(text);
        if (written.length === 1) await gate;
      },
    },
  };
  const send = runInNewContext(flush + "\nflushStreamingCardUpdate", state);
  return { written, marks, state, send };
}

test("revocation cannot erase progress queued during an in-flight write", async () => {
  const gate = Promise.withResolvers();
  const h = harness({ gate: gate.promise });
  h.send("first");
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(h.written, ["first"]);
  let active = true;
  h.send("checking");
  h.send("tool in progress");
  h.send("draft", () => active);
  active = false;
  gate.resolve();
  await h.state.partialUpdateQueue;
  assert.deepEqual(h.written, ["first", "tool in progress"]);
  assert(!h.marks.includes("firstAnswerPushAtMs"));
});
test("a draft revoked during creation never reaches the card", async () => {
  const gate = Promise.withResolvers();
  const h = harness({ start: gate.promise });
  let active = true;
  h.send("draft", () => active);
  await Promise.resolve();
  active = false;
  gate.resolve();
  await h.state.partialUpdateQueue;
  assert.deepEqual(h.written, []);
  assert.deepEqual(h.marks, []);
});
test("a draft cannot mark an answer or displace it, ordinary snapshots coalesce", async () => {
  const h = harness();
  h.state.streamText = "retained";
  h.send("ephemeral", () => true);
  await h.state.partialUpdateQueue;
  assert.deepEqual(h.marks, ["firstPushAtMs"]);
  h.send("first part");
  h.send("final");
  h.send("late draft", () => true);
  await h.state.partialUpdateQueue;
  assert.deepEqual(h.written, ["ephemeral", "final"]);
  assert.deepEqual(h.marks, ["firstPushAtMs", "firstPushAtMs", "firstAnswerPushAtMs"]);
});

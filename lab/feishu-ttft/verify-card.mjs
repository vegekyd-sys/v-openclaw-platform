// Exercise the pinned adapter's actual closeWithResult and error contract.
// There is no token source, real client or network in this test.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { test } from "node:test";
import { select } from "./plan.mjs";
import { digest, monitor } from "./build.mjs";
import { applyCardBatch } from "./wire.mjs";

const pinned = select("vds", "B").inputs.find((f) => f.target === monitor);
const code = readFileSync(pinned.source, "utf8");
assert.equal(digest(code), pinned.after);
const block = (start, end) => {
  const i = code.indexOf(start),
    j = code.indexOf(end, i + start.length);
  assert(i >= 0 && j > i);
  return code.slice(i, j);
};
const source = [
  block("var FeishuStreamingFinalizationError =", "// v-feishu-card-precreate-v1"),
  block("function cancelUnreadResponseBody(", "async function getToken("),
  block("function truncateSummary(", "function shouldPushStreamingUpdate("),
  block("function ocCardPhaseStart(", "// v-feishu-card-open-v1"),
  block("var FeishuStreamingSession = class", "//#endregion"),
  "FeishuStreamingSession",
].join("\n");

function fixture({ failure, failBody = false } = {}) {
  const calls = [],
    released = [],
    card = {};
  const Session = runInNewContext(source, {
    clearTimeout,
    performance,
    card,
    Response,
    resolveApiBase: () => "https://mock.invalid",
    resolveAllowedHostnames: () => ["mock.invalid"],
    getFeishuUserAgent: () => "mock",
    getToken: async () => "synthetic",
    readFeishuJsonResponse: (r) => r.json(),
    async fetchWithSsrFGuard({ url, init, timeoutMs }) {
      const op = url.split("/cards/one/").at(-1),
        body = JSON.parse(init.body);
      calls.push({ op, method: init.method, body, timeoutMs });
      const batch = op === "batch_update";
      if (batch && failure === "timeout") throw new Error("mock timeout");
      const rejected = (batch && failure === "rejected") || (failBody && op === "elements/content");
      if (batch && !failure) applyCardBatch(card, body);
      const response = Response.json(
        { code: rejected ? 901 : 0 },
        { status: batch && failure === "http" ? 503 : 200 },
      );
      return {
        response,
        release: async () => {
          released.push(op);
        },
      };
    },
  });
  const session = new Session({}, { domain: "feishu", httpTimeoutMs: 10000 });
  session.state = {
    messageId: "visible",
    cardId: "one",
    sequence: 3,
    hasNote: true,
    currentText: "part",
    sentText: "part",
  };
  return { calls, session, released, card };
}
const opts = { note: "footer", batchFinal: true };
test("replaces the body with a safe image link and finishes the existing card", async () => {
  const { session, calls, released, card } = fixture();
  const result = await session.closeWithResult("![图](https://mock.invalid/a)", opts);
  assert.equal(result.messageId, "visible");
  assert(result.visibleReplySent);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].timeoutMs, 2000);
  assert.deepEqual(released, ["batch_update"]);
  assert.equal(card.updates["/elements/content"].content, "[图](https://mock.invalid/a)");
  assert.equal(card.updates["/elements/content"].content, result.content);
  assert.equal(card.updates["/settings"].config.summary.content, result.content);
  assert.equal(session.state, null);
  assert.equal((await session.closeWithResult("again", opts)).visibleReplySent, false);
  assert.equal(calls.length, 1);
});
test("does not rewrite an identical, already visible answer", async () => {
  const { session, calls, card } = fixture();
  const out = await session.closeWithResult("part", opts);
  assert.equal(out.content, "part");
  assert.equal(calls.length, 1);
  assert(!card.updates["/elements/content"]);
  assert(card.updates["/elements/note"]);
});
for (const failure of ["http", "rejected", "timeout"])
  test("serial fallback on " + failure, async () => {
    const { session, calls, released } = fixture({ failure });
    const result = await session.closeWithResult("complete", opts);
    assert.equal(result.content, "complete");
    assert.equal(result.messageId, "visible");
    assert.deepEqual(
      calls.map((x) => x.op),
      ["batch_update", "elements/content", "elements/note/content", "settings"],
    );
    assert.deepEqual(
      calls.map((x) => x.body.sequence),
      [4, 5, 6, 7],
    );
    assert.equal(new Set(calls.map((x) => x.body.uuid)).size, 4);
    assert.equal(released.length, failure === "timeout" ? 3 : 4);
    assert.equal(JSON.parse(calls[3].body.settings).config.summary.content, "complete");
  });
test("failed final body keeps the accepted partial content in the error receipt and summary", async () => {
  const { session, calls } = fixture({ failure: "rejected", failBody: true });
  await assert.rejects(
    session.closeWithResult("complete", opts),
    (e) =>
      e.name === "FeishuStreamingFinalizationError" &&
      e.result.messageId === "visible" &&
      e.result.content === "part" &&
      e.result.visibleReplySent,
  );
  assert.equal(JSON.parse(calls.at(-1).body.settings).config.summary.content, "part");
});
test("batch shortcut is opt-in for V and requires an existing nonblank visible body", async () => {
  for (const [options, sentText, hasNote, messageId] of [
    [{ note: "footer" }, "part", true, "visible"],
    [opts, "", true, "visible"],
    [opts, "part", false, "visible"],
    [opts, "part", true, undefined],
    [{ batchFinal: true }, "part", true, "visible"],
  ]) {
    const { session, calls } = fixture();
    Object.assign(session.state, { hasNote, sentText, messageId });
    await session.closeWithResult("complete", options);
    assert(!calls.find((x) => x.op === "batch_update"));
    assert.equal(calls.at(-1).op, "settings");
  }
});
test("waits for the last pending body before reserving a sequence", async () => {
  const { session, calls } = fixture();
  let open;
  session.queue = new Promise((resolve) => {
    open = resolve;
  }).then(() => {
    session.state.sequence++;
  });
  const done = session.closeWithResult("complete", opts);
  assert.equal(calls.length, 0);
  open();
  await done;
  assert.equal(calls[0].body.sequence, 5);
});

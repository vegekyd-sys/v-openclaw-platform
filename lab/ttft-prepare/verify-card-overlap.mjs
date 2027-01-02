import { createServer } from "node:http";
import { installCardDelays } from "./card-overlap-fixture.mjs";
// Offline replay of V-specific code. The pinned bundle is local to the worktree.
// The small VM includes the actual card session, queue, send and both callbacks.
// Only the HTTP requests, surrounding dispatch configuration and data are stubs.
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import assert from "node:assert/strict";
import { part } from "./build.mjs";
import { buildCardOverlap } from "./card-overlap.mjs";

const base = readFileSync("tmp/prepare/C/monitor.account-WFdlCDhR.js", "utf8");
const patched = buildCardOverlap(base);
const tick = () => new Promise((resolve) => setImmediate(resolve));

function setup({
  before = false,
  runtime = "antigravity-cli",
  task,
  enabled = true,
  holdPut = false,
  failPut = false,
  precreated = true,
  failSend = false,
  block = false,
  previews = true,
} = {}) {
  const bundle = before ? base : patched;
  const session = part(bundle, "var FeishuStreamingSession = class {", "\n};\n") + "\n};";
  const start = part(
    bundle,
    before ? "const startStreaming = () => {" : "const vAnswerSlots =",
    "const vAskUnregister =",
  );
  const flush = part(bundle, "const flushStreamingCardUpdate =", "let vModelCardShownCount");
  const queue = part(bundle, "const queueStreamingUpdate =", "const queueReasoningUpdate");
  const hooks = part(
    bundle,
    "onPendingTextPreview: previewStreamingEnabled",
    "onReasoningStream: reasoningPreviewEnabled",
  );
  const send = Promise.withResolvers(),
    put = Promise.withResolvers();
  let commentaryClosed = false,
    attempts = 0;
  const calls = [],
    marks = [],
    errors = [];
  const post = async () => {
    calls.push("send");
    await send.promise;
    calls.push("ack");
    return failSend ? { code: 42, msg: "injected" } : { code: 0, data: { message_id: "reply" } };
  };
  const values = {
    performance,
    setTimeout,
    clearTimeout,
    VFEISHU_CARD_PRECREATE_ENABLED: enabled,
    STREAMING_UPDATE_THROTTLE_MS: 0,
    STREAMING_START_FAILURE_BACKOFF_MS: 1000,
    account: { appId: "mock", appSecret: "test", accountId: "mock" },
    agentId: "test",
    identity: {},
    params: { runtime: { error: (s) => errors.push(s) }, boundTaskPresentation: task },
    streaming: null,
    streamingEnabled: true,
    streamingGeneration: 0,
    streamingStartPromise: null,
    activeStreamingGeneration: undefined,
    streamingFlushScheduled: false,
    unavailableStreamingReply: null,
    idleRequestedForReply: false,
    previewStreamingEnabled: previews,
    coreBlockStreamingEnabled: block,
    vCompletion: false,
    vDue: () => false,
    vModelCardShownCount: 0,
    streamText: "",
    lastPartial: "",
    reasoningText: "",
    snapshotBaseText: "",
    lastSnapshotTextLength: 0,
    latestStreamingUpdate: null,
    partialUpdateQueue: Promise.resolve(),
    sendTarget: "mock",
    sendReplyToMessageId: null,
    rootId: undefined,
    effectiveReplyInThread: false,
    streamingStartBackoffUntilByAccount: new Map(),
    rememberStreamingStartFailure: () => {},
    isStreamingStartBackedOff: () => false,
    resolveConfiguredHttpTimeoutMs: () => 3000,
    responsePrefixContextProvider: () => ({ agentRuntime: runtime }),
    vlab91CommentaryRetiresOnFinal: () => true,
    vlab91Commentary: {
      isClosed: () => commentaryClosed,
      close: () => {
        commentaryClosed = true;
      },
    },
    createFeishuClient: () => ({ im: { message: { create: post, reply: post } } }),
    vTaskStatusAttach: () => {},
    resolveCardHeader: () => "",
    resolveCardNote: () => "",
    vTakePrecreatedCard: async () =>
      precreated ? { cardId: "private", sequence: 2, note: "" } : null,
    resolveReceiveIdType: () => "chat_id",
    resolveStreamingCardSendMode: () => "create",
    vFirsttextMark: (k) => marks.push(k),
    cardImageLinks: (x) => x,
    vStreamModelCard: () => {},
    buildCombinedStreamText: (reason, answer) => reason + answer,
    stripReasoningTagsFromText: (x) => x.trim(),
    mergeStreamingText: (_, text) => text,
    resolveApiBase: () => "https://card.invalid",
    getToken: async () => "fake",
    getFeishuUserAgent: () => "test",
    resolveAllowedHostnames: () => [],
    shouldPushStreamingUpdate: () => true,
    requestFeishuApi: async (fn) => fn(),
    fetchWithSsrFGuard: async ({ init }) => {
      const body = JSON.parse(init.body);
      const { content } = JSON.parse(body.element);
      calls.push("put-" + body.sequence + "-" + content);
      const n = ++attempts;
      if (holdPut && n === 1) await put.promise;
      if (failPut && n === 1) throw new Error("injected");
      return { response: {}, release: async () => {} };
    },
    assertSuccessfulCardKitResponse: async () => {},
  };
  const api = runInNewContext(
    [
      session,
      'FeishuStreamingSession.prototype.createCard=async()=>"plain";',
      start,
      flush,
      queue,
      "({" + hooks + "})",
    ].join("\n"),
    values,
  );
  const pending = (text = "pending", valid = () => true) =>
    api.onPendingTextPreview?.({ text, isCurrent: valid });
  const answer = (text = "classified") => api.onPartialReply?.({ text });
  async function finish() {
    send.resolve();
    put.resolve();
    await values.streamingStartPromise;
    await values.partialUpdateQueue;
    await tick();
  }
  return { values, pending, answer, finish, marks, calls, errors, send, put };
}

test("only the confirmed answer is eligible while send is in flight", async () => {
  for (const before of [true, false]) {
    const h = setup({ before });
    let active = true;
    h.pending("draft", () => active);
    await tick();
    assert.deepEqual(h.calls, ["send"]);
    active = false;
    h.answer();
    await tick();
    assert.deepEqual(h.calls, before ? ["send"] : ["send", "put-3-classified"]);
    assert(!h.marks.includes("firstAnswerPushAtMs"));
    await h.finish();
    assert.deepEqual(
      h.calls,
      before ? ["send", "ack", "put-3-classified"] : ["send", "put-3-classified", "ack"],
    );
    assert.equal(h.marks.filter((k) => k === "firstAnswerPushAtMs").length, 1);
    assert.equal(h.values.streaming.state.sentText, "classified");
  }
});

test("the first PUT can outlive send, newer text still drains in order", async () => {
  const h = setup({ holdPut: true });
  h.pending();
  await tick();
  h.answer("one");
  h.answer("one plus two");
  await tick();
  assert.deepEqual(h.calls, ["send", "put-3-one"]);
  h.send.resolve();
  await tick();
  assert.deepEqual(h.calls, ["send", "put-3-one", "ack"]);
  assert(!h.marks.includes("cardCreatedAtMs"));
  await h.finish();
  assert.deepEqual(h.calls, ["send", "put-3-one", "ack", "put-4-one plus two"]);
  assert.equal(h.values.streaming.state.sentText, "one plus two");
});

test("send can resolve during token acquisition without dropping the pending PUT", async () => {
  const h = setup({ holdPut: true });
  h.pending();
  await tick();
  h.answer("one");
  h.send.resolve();
  await tick();
  assert(!h.marks.includes("cardCreatedAtMs"));
  assert.deepEqual(h.calls, ["send", "ack", "put-3-one"]);
  await h.finish();
  assert.deepEqual(h.calls, ["send", "ack", "put-3-one"]);
  assert.equal(h.values.streaming.state.sentText, "one");
});

test("first PUT failure leaves the real queue free to retry once", async () => {
  const h = setup({ failPut: true });
  h.pending();
  await tick();
  h.answer();
  await tick();
  assert.equal(h.values.streaming.state.sentText, "");
  await h.finish();
  assert.deepEqual(h.calls, ["send", "put-3-classified", "ack", "put-4-classified"]);
  assert.equal(h.values.streaming.state.sentText, "classified");
});

test("send rejection discards state even when the early PUT outlives it", async () => {
  const h = setup({ failSend: true, holdPut: true });
  h.pending();
  await tick();
  const session = h.values.streaming;
  h.answer();
  await tick();
  h.send.resolve();
  await tick();
  assert.equal(h.values.streaming, null);
  assert.equal(session.state, null);
  await h.finish();
  assert.equal(h.errors.length, 1);
  assert(!h.marks.includes("firstAnswerPushAtMs"));
  assert.equal(session.state, null);
});

test("a revoked preview cannot fill the card before or after send", async () => {
  const h = setup();
  let valid = true;
  h.pending("ephemeral", () => valid);
  await tick();
  valid = false;
  await h.finish();
  assert.deepEqual(h.calls, ["send", "ack"]);
  assert(!h.marks.includes("firstPushAtMs"));
});

test("normal answer without speculative startup retains the existing parallel first write", async () => {
  const h = setup();
  h.answer();
  await tick();
  assert.deepEqual(h.calls, ["send", "put-3-classified"]);
  await h.finish();
  assert.deepEqual(h.calls, ["send", "put-3-classified", "ack"]);
});

test("classification after acknowledgement uses the existing queue", async () => {
  const h = setup();
  let valid = true;
  h.pending("draft", () => valid);
  await tick();
  valid = false;
  await h.finish();
  h.answer();
  await h.finish();
  assert.deepEqual(h.calls, ["send", "ack", "put-3-classified"]);
});

test("disabled preview, block mode and modifying hooks never initiate speculative send", async () => {
  for (const mode of [{ block: true }, { previews: false }]) {
    const h = setup(mode);
    h.pending();
    await h.finish();
    assert.deepEqual(h.calls, []);
  }
});

for (const [label, config, change = () => {}, text] of [
  ["other runtime", { runtime: "codex" }],
  ["task-owned", { task: { uuid: "task" } }],
  ["precreation disabled", { enabled: false }],
  ["new entity", { precreated: false }],
  [
    "closing generation",
    {},
    (v) => {
      v.activeStreamingGeneration = undefined;
    },
  ],
  [
    "idle",
    {},
    (v) => {
      v.idleRequestedForReply = true;
    },
  ],
  [
    "question",
    {},
    (v) => {
      v.streaming.vAskAttached = true;
    },
  ],
  [
    "reasoning",
    {},
    (v) => {
      v.reasoningText = "thinking";
    },
  ],
  [
    "model card",
    {},
    (v) => {
      v.vModelCardShownCount = 1;
    },
  ],
  [
    "completion",
    {},
    (v) => {
      v.vCompletion = true;
    },
  ],
  [
    "closed",
    {},
    (v) => {
      v.streaming.closed = true;
    },
  ],
  [
    "existing text",
    {},
    (v) => {
      v.streaming.state.sentText = "earlier";
    },
  ],
  ["control message", {}, undefined, "NO_REPLY"],
  ["json", {}, undefined, "{}"],
]) {
  test("no in-flight PUT for " + label, async () => {
    const h = setup(config);
    let valid = true;
    h.pending("provisional", () => valid);
    await tick();
    change(h.values);
    valid = false;
    h.answer(text);
    await tick();
    assert.deepEqual(h.calls, ["send"]);
    await h.finish();
    assert(!h.calls.some((s) => s.includes("provisional")));
  });
}

// Drive the local handler over a real loopback socket to check that card
// materialization and the POST acknowledgement have distinct timestamps.
test("delay fixture tracks application separately from HTTP completion", async (t) => {
  const server = createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("ok");
  });
  const old = process.env.ISC_FEISHU_MODE;
  process.env.ISC_FEISHU_MODE = "mock";
  t.after(() => {
    server.close();
    if (old === undefined) delete process.env.ISC_FEISHU_MODE;
    else process.env.ISC_FEISHU_MODE = old;
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const monitor = installCardDelays({ fake: { server }, platformMode: "mock" }, "early");
  const start = Date.now();
  const call = (method, p) =>
    fetch("http://127.0.0.1:" + server.address().port + "/open-apis/" + p, { method });
  const mark = monitor.mark();
  const replies = await Promise.all([
    call("POST", "im/v1/messages"),
    call("PUT", "cardkit/v1/cards/local/elements/content"),
    call("PUT", "cardkit/v1/cards/local/elements/note"),
  ]);
  assert.deepEqual(await Promise.all(replies.map((r) => r.text())), ["ok", "ok", "ok"]);
  const rows = monitor.timings(mark, start);
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.equal(row.status, 200);
    assert(row.apply - row.start >= (row.op === "post" ? 485 : 205));
    assert(row.ack - row.start >= (row.op === "post" ? 605 : 325));
    assert(row.ack >= row.apply);
  }
});

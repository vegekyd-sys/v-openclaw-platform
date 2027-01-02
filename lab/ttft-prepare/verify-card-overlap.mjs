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
    before ? "const draftStarts =" : "const vAnswerSlots =",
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
    wireBodies = [],
    wireWrites = [],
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
    ocCardPhaseAwait: async (_log, _card, _tag, fn) => fn(),
    ocCardPhaseStart: () => () => {},
    truncateSummary: (s) => s,
    FeishuStreamingFinalizationError: class extends Error {
      constructor(error, result) {
        super(String(error));
        this.result = result;
      }
    },
    fetchWithSsrFGuard: async ({ url, init }) => {
      const body = JSON.parse(init.body);
      wireWrites.push({ url, method: init.method, body });
      if (body.settings) {
        const summary = JSON.parse(body.settings).config.summary?.content;
        calls.push("summary-" + (summary ?? "absent"));
        return { response: {}, release: async () => {} };
      }
      const { content } = JSON.parse(body.element);
      const write = { content, sequence: body.sequence };
      wireBodies.push(write);
      calls.push("put-" + body.sequence + "-" + content);
      const n = ++attempts;
      if (holdPut && n === 1) await put.promise;
      if (failPut && n === 1) throw new Error("injected");
      return { response: { write }, release: async () => {} };
    },
    assertSuccessfulCardKitResponse: async () => {},
  };
  const api = runInNewContext(
    [
      part(bundle, "class CardKitRejection extends Error", "async function assertSuccessfulCardKitResponse("),
      "globalThis.Rejection = CardKitRejection;",
      part(bundle, "function installFeishuAskStream(", "// v-feishu-progress-stream-v2"),
      part(bundle, "function markUnacknowledgedReplacement(", "var FeishuStreamingSession = class {"),
      session,
      "installFeishuAskStream(FeishuStreamingSession);",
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
  return { values, pending, answer, finish, marks, calls, wireBodies, wireWrites, errors, send, put };
}

// Every replay below starts from pre-created card "private", sequence 2.
// Failed attempts consume their sequence too. Check outside the mocked
// request so the session's normal network error handling cannot mask a failure.
function assertFinalSequence(h) {
  const writes = h.wireWrites;
  assert.equal(writes.length, h.wireBodies.length + 1);
  for (const [index, { url, method, body: request }] of writes.entries()) {
    const last = index === writes.length - 1;
    const sequence = 3 + index;
    assert.equal(request.sequence, sequence);
    assert.equal(request.uuid, (last ? "c" : "r") + "_private_" + sequence);
    assert.equal(method, last ? "PATCH" : "PUT");
    assert.equal(url, "https://card.invalid/cardkit/v1/cards/private/" + (last ? "settings" : "elements/content"));
    if (last) {
      assert.equal(JSON.parse(request.settings).config.streaming_mode, false);
    } else {
      assert.deepEqual(JSON.parse(request.element), {
        tag: "markdown", content: h.wireBodies[index].content, element_id: "content",
      });
    }
  }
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

for (const failure of ["auth", "write"]) {
  test("an abandoned first PUT handles a late " + failure + " failure after send rejection", async () => {
    const h = setup({ failSend: true, holdPut: true });
    const token = Promise.withResolvers();
    if (failure === "auth") h.values.getToken = () => token.promise;
    h.values.assertSuccessfulCardKitResponse = async (_response, context) => {
      if (context === "feishu.streaming-card.replace") throw new h.values.Rejection("rejected");
    };
    h.pending();
    await tick();
    const session = h.values.streaming;
    h.answer();
    await tick();
    h.send.resolve();
    await tick();
    assert.equal(session.state, null);
    if (failure === "auth") token.reject(new h.values.Rejection("auth failed"));
    await h.finish();
    assert.equal(h.errors.length, 1);
    assert.equal(session.state, null);
    assert(!h.marks.includes("firstAnswerPushAtMs"));
  });
}

for (const before of [true, false]) {
  test("revocation during the card throttle leaves the accepted body unchanged, before=" + before, async () => {
    const h = setup({ before });
    h.values.STREAMING_UPDATE_THROTTLE_MS = 160;
    h.values.shouldPushStreamingUpdate = runInNewContext(
      part(patched, "function shouldPushStreamingUpdate(", "/** Merges cumulative") + "\nshouldPushStreamingUpdate",
      { STREAMING_SIGNIFICANT_DELTA_CHARS: 18 },
    );
    h.pending("A");
    await h.finish();
    let valid = true;
    h.pending("AB", () => valid);
    await h.values.partialUpdateQueue;
    assert(h.values.streaming.flushTimer);
    valid = false;
    await new Promise((resolve) => setTimeout(resolve, 190));
    await h.values.streaming.queue;
    assert.deepEqual(h.calls, ["send", "ack", "put-3-A"]);
    assert.equal(h.values.streaming.state.sentText, "A");
    assert.equal(h.values.streaming.state.currentText, "");
  });

  test("revocation while waiting for a token prevents dispatch, before=" + before, async () => {
    const h = setup({ before });
    const token = Promise.withResolvers();
    const started = Promise.withResolvers();
    h.values.getToken = () => { started.resolve(); return token.promise; };
    let valid = true;
    h.pending("draft", () => valid);
    h.send.resolve();
    await started.promise;
    valid = false;
    token.resolve("test");
    await h.finish();
    assert.deepEqual(h.calls, ["send", "ack"]);
    assert.equal(h.values.streaming.state.currentText, "");
    assert.equal(h.values.streaming.state.sequence, 2);
  });
}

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

for (const [label, transfer] of [
  ["question", (v) => { v.streaming.vAskAttached = true; }],
  ["model card", (v) => { v.vModelCardShownCount = 1; }],
  ["completion", (v) => { v.vCompletion = true; }],
  ["generation", (v) => { v.activeStreamingGeneration++; }],
  ["commentary", (v) => { v.vlab91Commentary.close(); }],
  ["completion due", (v) => { v.vDue = () => true; }],
]) {
  test("a waiting draft loses ownership to " + label + " before its PUT", async () => {
    const h = setup({});
    const token = Promise.withResolvers();
    const started = Promise.withResolvers();
    h.values.getToken = () => { started.resolve(); return token.promise; };
    h.pending("draft");
    h.send.resolve();
    await started.promise;
    transfer(h.values);
    token.resolve("test");
    await h.finish();
    assert.deepEqual(h.calls, ["send", "ack"]);
  });
}

for (const failPut of [false, true]) {
  test("implicit close clears the draft and its summary, lost ack=" + failPut, async () => {
    const h = setup({ failPut });
    let active = true;
    h.pending("draft", () => active);
    await h.finish();
    active = false;
    const receipt = await h.values.streaming.closeWithResult();
    assert.equal(receipt.visibleReplySent, false);
    assert.equal(receipt.content, undefined);
    assertFinalSequence(h);
    assert.deepEqual(h.calls, ["send", "ack", "put-3-draft", "put-4-", "summary-"]);
  });
}

for (const mode of ["rejected-draft", "rejected-final", "lost-final", "rejected-clear"]) {
  test("the shipped close preserves only acknowledged content on " + mode, async () => {
    const h = setup({});
    let writes = 0;
    h.values.assertSuccessfulCardKitResponse = async (_response, context) => {
      if (context !== "feishu.streaming-card.replace") return;
      writes++;
      if (mode === "lost-final" && writes === 2) throw new Error("lost ack");
      if ((mode === "rejected-draft" && writes === 1) ||
          (mode === "rejected-final" && writes === 2) ||
          (mode === "rejected-clear" && writes >= 2)) throw new h.values.Rejection("rejected");
    };
    h.pending("draft");
    await h.finish();
    const session = h.values.streaming;
    if (mode === "rejected-draft") {
      const receipt = await session.closeWithResult();
      assert.equal(receipt.visibleReplySent, false);
      assert.equal(writes, 1);
      assert.equal(h.calls.at(-1), "summary-");
    } else {
      await assert.rejects(session.closeWithResult("final"),
        (error) => error.result?.visibleReplySent === false && error.result.content === undefined);
      assert.equal(writes, mode === "lost-final" ? 2 : 3);
      assert.equal(h.calls.at(-1), mode === "rejected-final" ? "summary-" : "summary-absent");
    }
    assertFinalSequence(h);
  });
}

for (const next of ["revoked", "answer", "new draft"]) {
  test("the send guard handles " + next + " while taking a precreated card", async () => {
    const h = setup({});
    const open = Promise.withResolvers();
    h.values.vTakePrecreatedCard = () => open.promise;
    let current = true;
    h.pending("old", () => current);
    current = false;
    if (next === "answer") h.answer("confirmed");
    if (next === "new draft") h.pending("replacement");
    open.resolve({ cardId: "private", sequence: 2, note: "" });
    await h.finish();
    if (next === "revoked") {
      assert.deepEqual(h.calls, []);
      assert.equal(h.values.streaming, null);
      h.answer("confirmed");
      await h.finish();
    }
    assert.equal(h.calls.filter(x => x === "send").length, 1);
    assert(!h.calls.some(x => x.endsWith("-old")));
    assert(h.calls.some(x => x.endsWith(next === "new draft" ? "-replacement" : "-confirmed")));
  });
}

for (const first of ["rejected", "lost"]) {
  test("a rejected answer and a lost preview differ from two lost acknowledgements, first=" + first, async () => {
    const h = setup({});
    h.values.assertSuccessfulCardKitResponse = async () => { throw new h.values.Rejection("rejected"); };
    h.pending("start");
    await h.finish();
    const session = h.values.streaming;
    assert.equal(session.state.sentText, "");
    let writes = 0;
    h.values.assertSuccessfulCardKitResponse = async (_response, context) => {
      if (context !== "feishu.streaming-card.replace") return;
      writes++;
      if (writes === 2 || (writes === 1 && first === "lost")) throw new Error("lost ack");
      if (writes <= 3) throw new h.values.Rejection("rejected");
    };
    await session.update("answer!");
    await session.update("draft!", () => true);
    await assert.rejects(session.closeWithResult(),
      (error) => error.result?.visibleReplySent === false && error.result.content === undefined);
    assertFinalSequence(h);
    const expected = ["start", "answer!", "draft!", "answer!", ...(first === "rejected" ? [""] : [])];
    assert.deepEqual(h.wireBodies, expected.map((content, i) => ({ content, sequence: 3 + i })));
    assert.equal(writes, first === "rejected" ? 4 : 3);
    assert.equal(h.calls.at(-1), first === "rejected" ? "summary-" : "summary-absent");
  });
}

for (const lost of ["initial", "with-answer", "confirmed-write"]) {
  test("lost " + lost + " acknowledgement only permits cleanup for a draft-only card", async () => {
    const h = setup({});
    let writes = 0;
    if (lost === "with-answer") {
      h.pending("previous");
      await h.finish();
      await h.values.streaming.update("previous");
      assert.equal(h.values.streaming.state.sentText, "previous");
    }
    const lossAt = lost === "confirmed-write" ? 2 : 1;
    h.values.assertSuccessfulCardKitResponse = async (_response, context) => {
      if (context !== "feishu.streaming-card.replace") return;
      writes++;
      if (writes === lossAt) throw new Error("lost ack");
      if (writes === lossAt + 1) throw new h.values.Rejection("rejected");
    };
    h.pending("draft");
    await h.finish();
    const session = h.values.streaming;
    if (lost === "confirmed-write") await session.update("answer");
    await assert.rejects(session.closeWithResult("final"),
      (error) => error.result?.visibleReplySent === false && error.result.content === undefined);
    assertFinalSequence(h);
    assert.equal(writes, lossAt + (lost === "initial" ? 2 : 1));
    assert.equal(h.calls.at(-1), lost === "initial" ? "summary-" : "summary-absent");
  });
}

test("the shipped receipt agrees with the possible visible replies after 1,728 three-write histories", async () => {
  const steps = ["a","b"].flatMap(text => [false, true].flatMap(draft =>
    ["ok", "rejected", "lost"].map(outcome => ({ text, draft, outcome }))));
  for (const first of steps) for (const second of steps) for (const third of steps) {
    const h = setup({});
    h.pending("a");
    await h.finish();
    const session = h.values.streaming;
    let current = "";
    let lastAcknowledgedAnswer;
    let possibilities = [{ text: "a", answer: false }];
    assert.deepEqual(h.wireBodies, [{ content: "a", sequence: 3 }]);
    for (const { text, draft, outcome } of [first, second, third]) {
      if (!draft) {
        current = text;
        for (const p of possibilities) if (p.text === text) p.answer = true;
        if (possibilities[0].text === text) lastAcknowledgedAnswer = text;
      }
      const prior = h.wireBodies.length;
      const duplicate = possibilities.length === 1 && possibilities[0].text === text;
      const restoresAnswer = text === current || text === lastAcknowledgedAnswer;
      const blocked = draft && !restoresAnswer && possibilities.slice(1).some(p => !p.answer);
      const responses = [];
      h.values.assertSuccessfulCardKitResponse = async (response, context) => {
        responses.push({ ...response.write, context });
        if (outcome === "rejected") throw new h.values.Rejection("rejected");
        const wire = response.write.content;
        const applied = { text: wire, answer: wire === current || wire === lastAcknowledgedAnswer };
        if (outcome === "lost") {
          possibilities.push(applied);
          throw new Error("lost acknowledgement");
        }
        if (applied.answer) lastAcknowledgedAnswer = wire;
        possibilities = [applied];
      };
      await session.update(text, draft ? () => true : undefined);
      const expected = duplicate || blocked ? [] : [{ content: text, sequence: 3 + prior }];
      const trace = JSON.stringify([first, second, third, text, outcome]);
      assert.deepEqual(h.wireBodies.slice(prior), expected, trace);
      assert.deepEqual(responses, expected.map(w => ({ ...w, context: "feishu.streaming-card.replace" })), trace);
    }
    let writes = 0;
    h.values.assertSuccessfulCardKitResponse = async (_response, context) => {
      if (context === "feishu.streaming-card.replace" && ++writes === 1) {
        throw new h.values.Rejection("rejected");
      }
    };
    const message = JSON.stringify([first, second, third, possibilities]);
    const prior = h.wireBodies.length;
    const error = await session.closeWithResult("final!").catch(e => e);
    assertFinalSequence(h);
    assert.equal(error.result?.visibleReplySent, possibilities.every(p => p.answer), message);
    const final = possibilities.some(p => p.answer) ? ["final!"] : ["final!", ""];
    assert.equal(writes, final.length, message);
    assert.deepEqual(h.wireBodies.slice(prior), final.map((content, i) => ({ content, sequence: 3 + prior + i })), message);
    const exact = possibilities.length === 1 && possibilities[0].answer ? possibilities[0].text : undefined;
    assert.equal(error.result.content, exact, message);
    const summary = final.length === 2 ? "" : exact;
    const settings = JSON.parse(h.wireWrites.at(-1).body.settings);
    assert.deepEqual(settings.config, {
      streaming_mode: false,
      ...(summary === undefined ? {} : { summary: { content: summary } }),
    }, message);
  }
});

test("matching confirmation wins before a throttled flush and rejected final", async () => {
  const h = setup({});
  h.pending("answer");
  await h.finish();
  const session = h.values.streaming;
  h.values.shouldPushStreamingUpdate = () => false;
  session.updateThrottleMs = 10000;
  session.lastUpdateTime = Date.now();
  await session.update("answer");
  assert(session.flushTimer);
  h.values.assertSuccessfulCardKitResponse = async (_response, context) => {
    if (context === "feishu.streaming-card.replace") throw new h.values.Rejection("rejected");
  };
  await assert.rejects(session.closeWithResult("longer!"),
    error => error.result?.visibleReplySent === true && error.result.content === "answer");
  assertFinalSequence(h);
  assert.deepEqual(h.calls, ["send", "ack", "put-3-answer", "put-4-longer!", "summary-answer"]);
});


for (const how of ["rejected", "lost"]) {
  test("a restored answer retains delivery but reports exact text only after a definite rejection, final=" + how, async () => {
    const h = setup({});
    h.pending("a");
    await h.finish();
    const session = h.values.streaming;
    await session.update("a");
    let writes = 0;
    h.values.assertSuccessfulCardKitResponse = async (_response, context) => {
      if (context !== "feishu.streaming-card.replace") return;
      writes++;
      if (writes === 1 || (writes === 4 && how === "lost")) throw new Error("lost ack");
      if (writes === 4) throw new h.values.Rejection("rejected");
    };
    await session.update("b");
    await session.update("candidate", () => true);
    await session.update("a", () => true);
    const error = await session.closeWithResult("final").catch(e => e);
    assertFinalSequence(h);
    assert.equal(writes, 4);
    assert.equal(error.result.visibleReplySent, true);
    assert.equal(error.result.content, how === "lost" ? undefined : "a");
    assert.equal(h.calls.at(-1), how === "lost" ? "summary-absent" : "summary-a");
  });
}

for (const how of ["rejected", "lost"]) {
  test("an unacknowledged final clear cannot prove a visible reply, clear=" + how, async () => {
    const h = setup({});
    h.pending("visible");
    await h.finish();
    const session = h.values.streaming;
    await session.update("visible");
    h.values.assertSuccessfulCardKitResponse = async (_response, context) => {
      if (context !== "feishu.streaming-card.replace") return;
      if (how === "lost") throw new Error("lost ack");
      throw new h.values.Rejection("rejected");
    };
    const error = await session.closeWithResult("").catch(e => e);
    assertFinalSequence(h);
    assert.equal(error.result.visibleReplySent, how !== "lost");
    assert.equal(error.result.content, how === "lost" ? undefined : "visible");
    assert.equal(h.calls.at(-1), how === "lost" ? "summary-absent" : "summary-visible");
  });
}

test("a valid restoration can replace a revoked draft after its acknowledgement was lost", async () => {
  const h = setup({});
  h.pending("answer");
  await h.finish();
  const session = h.values.streaming;
  await session.update("answer");
  let writes = 0;
  h.values.assertSuccessfulCardKitResponse = async (_response, context) => {
    if (context !== "feishu.streaming-card.replace") return;
    if (++writes === 1) throw new Error("lost acknowledgement");
    if (writes === 3) throw new h.values.Rejection("rejected");
  };
  await session.update("provisional", () => true);
  await session.update("answer", () => false);
  assert.equal(writes, 1);
  h.values.shouldPushStreamingUpdate = () => false;
  session.updateThrottleMs = 10000;
  session.lastUpdateTime = Date.now();
  await session.update("answer", () => true);
  assert.equal(writes, 2);
  const failure = await session.closeWithResult("final").catch(e => e);
  assert.equal(failure.result?.content, "answer");
  assert.equal(failure.result?.visibleReplySent, true);
  assert.deepEqual(h.wireBodies.map(w => w.content), ["answer", "provisional", "answer", "final"]);
  assertFinalSequence(h);
});

test("confirmation of the previous draft during a later PUT survives rejected corrections", async () => {
  const h = setup({});
  h.pending("answer!");
  await h.finish();
  const session = h.values.streaming;
  const queued = [];
  let writes = 0;
  h.values.assertSuccessfulCardKitResponse = async (_response, context) => {
    if (context !== "feishu.streaming-card.replace") return;
    writes++;
    if (writes === 1) {
      queued.push(session.update("answer!"), session.update("correction!"));
    }
    if (writes === 2 || writes === 4) throw new h.values.Rejection("rejected");
  };
  await session.update("next!", () => true);
  await Promise.all(queued);
  await session.update("answer!", () => true);
  const failure = await session.closeWithResult("final!").catch(e => e);
  assert.equal(failure.result?.content, "answer!");
  assert.equal(failure.result?.visibleReplySent, true);
  assert.deepEqual(h.wireBodies.map(w => w.content), ["answer!", "next!", "correction!", "answer!", "final!"]);
  assert.equal(h.calls.at(-1), "summary-answer!");
  assertFinalSequence(h);
});

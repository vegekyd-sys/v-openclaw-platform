import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { patchCompletion } from "./patch-feishu-completion.mjs";
const read = (path) => readFileSync(path, "utf8");
const [file] = JSON.parse(read("lab/feishu-completion.plan.json")).files;
const overlay = JSON.parse(read("lab/feishu-completion.overlay.json"));
const before = read(
  process.env.VLAB_CANDIDATE_RUNTIME
    ? join(process.env.VLAB_CANDIDATE_RUNTIME, file.target)
    : file.source.replace("/feishu-completion/", "/feishu-iphone-reply/"),
);
const src = patchCompletion(before, overlay.policy);
function section(a, b) {
  const i = src.indexOf(a),
    j = src.indexOf(b, i + a.length);
  assert(i >= 0 && j > i, a);
  return src.slice(i, j);
}
test("baseline, overlay and owned-task protections", () => {
  assert.equal(createHash("sha256").update(before).digest("hex"), file.before);
  assert.equal(createHash("sha256").update(src).digest("hex"), overlay.sha256);
  if (!process.env.VLAB_CANDIDATE_RUNTIME) assert.equal(read(file.source), src);
  assert.throws(() => patchCompletion(src, ""));
  assert(src.includes("!interSession && !ctx.suppressReplyTarget && defaultReplyTargetMessageId"));
  assert(src.includes("Owned task card is awaiting retry"));
  assert(src.includes("v-feishu-iphone-reply-v1"));
});
function harness({ reply, foldFailure, closeFailure } = {}) {
  let clock = 10000,
    progress;
  const calls = [];
  const noop = () => {};
  const client = {
    im: {
      message: {
        reply: async (req) => {
          calls.push(["reply", req]);
          return reply ? reply(req) : { code: 0, data: { message_id: "om_report" } };
        },
      },
    },
    cardkit: {
      v1: {
        card: {
          update: async (req) => {
            calls.push(["panel", req]);
            if (foldFailure) throw Error("offline");
            return { code: 0 };
          },
        },
      },
    },
  };
  class Stream {
    constructor() {
      this.client = client;
      this.log = noop;
    }
    async start() {
      this.state = { messageId: "om_preview", sequence: 4, cardId: "card_1" };
    }
    async update(t) {
      calls.push(["stream", t]);
    }
    isActive() {
      return !!this.state && !this.closed;
    }
    async vCloseWithModelCard(c) {
      return this.closeWithResult(c);
    }
    async closeWithResult(content) {
      calls.push(["close", content]);
      this.closed = true;
      this.state.sequence += 2;
      if (closeFailure) throw Error("close");
      return { content, messageId: "om_preview", visibleReplySent: true };
    }
  }
  const deps = {
    createHash,
    Stream,
    resolveHumanDelayConfig: noop,
    Date: { now: () => clock },
    requestFeishuApi: (f) => f(),
    getFeishuRuntime: () => ({
      channel: {
        text: {
          resolveTextChunkLimit: () => 4000,
          resolveChunkMode: noop,
          resolveMarkdownTableMode: noop,
        },
      },
    }),
    resolveFeishuRuntimeAccount: () => ({
      accountId: "account",
      appId: "fixture",
      appSecret: "fixture",
      config: { renderMode: "card" },
    }),
    normalizeEpochMs: noop,
    createChannelMessageReplyPipeline: () => ({ responsePrefixContextProvider: () => ({}) }),
    resolveChannelPreviewStreamMode: () => "partial",
    getGlobalHookRunner: noop,
    resolveChannelStreamingBlockEnabled: noop,
    resolveVisibleProgressRuntimes: () => [],
    createPublicCommentaryState: () => ({ close: noop, isClosed: () => false }),
    vFeishuAsk: { payload: noop, bindStream: () => noop },
    vProgressSubscribe: (_, cb) => {
      progress = cb;
      return noop;
    },
    renderFeishuProgressMarkdown: (c) => c,
    resolveConfiguredHttpTimeoutMs: noop,
    createFeishuClient: () => client,
    resolveCardHeader: noop,
    resolveCardNote: noop,
    resolveReceiveIdType: noop,
    isStreamingStartBackedOff: () => false,
    streamingStartBackoffUntilByAccount: new Map(),
    vTaskStatusAttach: noop,
    vTaskStatusClosing: noop,
    readSecretEntryRequest: noop,
    vReadNativeFeishuCardJson: (v) => v.startsWith('{"schema"'),
    vBuildFeishuPayloadCard: ({ text }) => JSON.parse(text),
    renderFeishuReplyPayload: (payload) => ({ payload }),
    consumeFeishuPresentationFallbackMarker: (payload) => ({ payload }),
    resolveSendableOutboundReplyParts: (p) => ({ ...p, hasText: true, hasMedia: false }),
    getReplyPayloadTtsSupplement: noop,
    cardImageLinks: (t) => t,
    noVisibleFeishuReplyDelivery: { visibleReplySent: false },
    createFeishuReplyDeliveryResult: ({ results, ...rest }) => ({
      ...rest,
      messageId: results?.[0]?.messageId,
    }),
    mergeFeishuReplyDeliveryResults: (results, content) => ({
      ...results.find((r) => r?.visibleReplySent),
      content,
    }),
    ocCardPhaseAwait: (_log, _id, _stage, fn) => fn(),
    isChannelPartialDeliveryError: () => false,
    FeishuStreamingFinalizationError: class extends Error {},
    toStringifiedError: (e) => e,
    createFeishuPartialReplyDeliveryError: (e) => e,
  };
  const make = new Function(
    ...Object.keys(deps),
    [
      "let vProgressDispatcherSeq=0; class FeishuStreamingSession extends Stream {",
      section(
        "async deliverCompletion(delivery,answer)",
        "async closeWithResult(finalText, options)",
      ),
      "}",
      section("function mergeStreamingText(", "/** Streaming card session manager"),
      section("function mergeStreamingFinalText(", "/** Maximum age"),
      section("const latestRequest =", "//#endregion"),
      "return createFeishuReplyDispatcher;",
    ].join("\n"),
  )(...Object.values(deps));
  const start = async (extra = {}) => {
    const d = make({
      runtime: {
        error: (e) => {
          throw Error(e);
        },
      },
      sendTarget: "oc_chat",
      chatId: "oc_chat",
      sessionKey: "chat",
      completionRequest: { inbound: "om_request", text: "请分析" },
      ...extra,
    });
    await d.dispatcherOptions.onReplyStart();
    await d.flushTaskPresentation();
    return async (text = "分析完成，留存上升。", kind = "final", payload = {}) => {
      const sent = await d.delivery.deliver({ text, ...payload }, { kind });
      await d.dispatcherOptions.onIdle();
      d.dispatcherOptions.onCleanup();
      return (await sent?.finalization) ?? sent;
    };
  };
  return { start, calls, advance: (ms) => (clock += ms), progress: (t) => progress(t) };
}
test("90s, reply once in original thread, wait for ack then fold last checklist", async () => {
  const h = harness();
  const finish = await h.start({
    replyInThread: true,
    completionRequest: { inbound: "om_actual", sender: "ou_owner", text: "分析" },
  });
  h.progress("✓ 获取数据");
  h.progress("");
  h.advance(90000);
  const receipt = await finish();
  assert.equal(receipt.messageId, "om_report");
  const [, send, close, panel] = [null, ...h.calls.filter(([k]) => k !== "stream")];
  assert.equal(send[0], "reply");
  assert.equal(send[1].path.message_id, "om_actual");
  const data = send[1].data,
    card = JSON.parse(data.content);
  assert.equal(data.reply_in_thread, true);
  assert(data.uuid.length <= 50);
  assert.match(card.body.elements[0].content, /ou_owner/);
  assert.equal(card.config.summary.content, "分析完成，留存上升。");
  assert.deepEqual(close, ["close", "已回复 · 1 分 30 秒"]);
  assert.equal(panel[1].data.sequence, 7);
  const folded = JSON.parse(panel[1].data.card.data).body.elements[0];
  assert.equal(folded.expanded, false);
  assert.equal(folded.elements[0].content, "✓ 获取数据");
  assert(!JSON.stringify(folded).includes("留存"));
});
for (const [label, ms, kind, params] of [
  ["short", 89999, "final", {}],
  ["block", 91000, "block", {}],
  ["durable", 92000, "final", { boundTaskPresentation: { state: {} } }],
  ["silent", 92000, "final", {}],
]) {
  test(label + " does not send a new reply", async () => {
    const h = harness(),
      finish = await h.start(params);
    h.advance(ms);
    await finish(label === "silent" ? "NO_REPLY" : "answer", kind);
    assert(!h.calls.some(([k]) => k === "reply"));
  });
}
for (const reply of [
  () => ({ code: 230011 }),
  () => ({ code: 0, data: {} }),
  () => {
    throw Error("timeout");
  },
]) {
  test("unconfirmed reply retains full original report", async () => {
    const h = harness({ reply }),
      finish = await h.start();
    h.advance(900000);
    const receipt = await finish("完整报告");
    assert.equal(receipt.messageId, "om_preview");
    assert.deepEqual(h.calls.at(-1), ["close", "完整报告"]);
  });
}
test("explicit DM reminder, stable retry UUID, no mention, no duplicate on fold failure", async () => {
  const ids = [];
  for (const options of [{ foldFailure: true }, { closeFailure: true }]) {
    const h = harness(options),
      finish = await h.start({
        skipReplyToInMessages: true,
        completionRequest: { inbound: "om_user", text: "做完后通知我" },
      });
    h.progress("汇总");
    assert.equal((await finish()).messageId, "om_report");
    const sends = h.calls.filter(([k]) => k === "reply");
    assert.equal(sends.length, 1);
    assert(!sends[0][1].data.content.includes("<at"));
    ids.push(sends[0][1].data.uuid);
  }
  assert.equal(ids[0], ids[1]);
});
test("a subsequent request only affects the same session", async () => {
  for (const same of [true, false]) {
    const h = harness(),
      finish = await h.start();
    await h.start({
      sessionKey: same ? "chat" : "elsewhere",
      completionRequest: { inbound: "om_next", text: "new" },
    });
    await finish();
    assert.equal(
      h.calls.some(([k]) => k === "reply"),
      same,
    );
  }
});
test("native card buttons survive final delivery", async () => {
  const h = harness(),
    finish = await h.start();
  h.advance(92000);
  const card = { schema: "2.0", body: { elements: [{ tag: "button" }] } };
  await finish(JSON.stringify(card));
  assert.deepEqual(JSON.parse(h.calls.find(([k]) => k === "reply")[1].data.content), card);
});
test("only the initiating user gets a mention, including on failure", async () => {
  const h = harness(),
    finish = await h.start({
      completionRequest: { inbound: "om_user", sender: "ou_owner", text: "分析" },
    });
  h.advance(180000);
  await finish('<at id="all"></at>结果失败', "final", { isError: true });
  const reply = h.calls.find(([k]) => k === "reply")[1].data;
  const body = JSON.parse(reply.content).body.elements[0].content;
  assert.equal(body.match(/<at /g)?.length, 1);
  assert.match(body, /ou_owner/);
  assert.match(h.calls.at(-1)[1], /遇到问题/);
});
test("duplicate final after idle does not issue a second task reply", async () => {
  const h = harness(),
    finish = await h.start();
  h.advance(90000);
  await finish();
  await finish();
  assert.equal(h.calls.filter(([k]) => k === "reply").length, 1);
});

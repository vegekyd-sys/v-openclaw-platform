import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { buildBaseline, patchCompletion } from "./patch-feishu-completion.mjs";
const read = (path) => readFileSync(path, "utf8");
const [file] = JSON.parse(read("lab/feishu-completion.plan.json")).files;
const overlay = JSON.parse(read("lab/feishu-completion.overlay.json"));
const runtime = process.env.VLAB_CANDIDATE_RUNTIME;
const src = read(runtime ? join(runtime, file.target) : file.source);
function section(a, b) {
  const i = src.indexOf(a),
    j = src.indexOf(b, i + a.length);
  assert(i >= 0 && j > i, a);
  return src.slice(i, j);
}
test("baseline, overlay and owned-task protections", () => {
  assert.equal(createHash("sha256").update(src).digest("hex"), overlay.sha256);
  if (!runtime) {
    const before = read(file.source.replace("/feishu-completion/", "/feishu-iphone-reply/"));
    assert.equal(createHash("sha256").update(before).digest("hex"), buildBaseline);
    assert.equal(patchCompletion(before, overlay.policy), src);
    const candidate = JSON.parse(read("lab/feishu-completion.candidate.json"));
    assert.deepEqual(candidate.files, [file]);
    assert.equal(
      candidate.baseRelease,
      JSON.parse(read("lab/feishu-completion.plan.json")).baseRelease,
    );
  }
  assert.throws(() => patchCompletion(src, ""));
  assert(src.includes("!interSession && !ctx.suppressReplyTarget && defaultReplyTargetMessageId"));
  assert(src.includes("Owned task card is awaiting retry"));
  assert(src.includes("recoverFeishuCompletion(data,accountId)"));
  assert(src.includes("initiator: ctx.senderOpenId"));
  assert.equal(src.split("completionRequest: vCompletionRequest,").length, 3);
  assert(src.includes("v-feishu-iphone-reply-v1"));
});
function harness({ reply, history, foldFailure, closeFailure, agentRuntime = "codex" } = {}) {
  let clock = 10000,
    progress;
  const calls = [];
  let active;
  const noop = () => {};
  const client = {
    im: {
      message: {
        ...history,
        reply: async (req) => {
          calls.push(["reply", req]);
          return reply ? reply(req) : { code: 0, data: { message_id: "om_report" } };
        },
      },
    },
    cardkit: {
      v1: {
        cardElement: {
          create: async (req) => {
            calls.push(["insert", req]);
            return { code: 0 };
          },
        },
        card: {
          update: async (req) => {
            calls.push(["panel", req]);
            if (foldFailure === "conflict" && req.data.sequence === 7) return { code: 230002 };
            if (foldFailure === true || (foldFailure === "first" && req.data.sequence === 7))
              throw Error("offline");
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
    createChannelMessageReplyPipeline: () => ({
      responsePrefixContextProvider: () => ({
        agentRuntime,
        model: "fixture-model",
        provider: "fixture-provider",
      }),
    }),
    resolveChannelPreviewStreamMode: () => "partial",
    getGlobalHookRunner: noop,
    resolveChannelStreamingBlockEnabled: noop,
    resolveVisibleProgressRuntimes: () => ["codex", "vlab-worker", "claude-cli", "antigravity-cli"],
    stripReasoningTagsFromText: (s) => s,

    vFeishuAsk: { payload: noop, bindStream: () => noop },
    LEGACY_VISIBLE_PROGRESS_RUNTIMES: ["codex", "vlab-worker"],
    vProgressSubscribe: (_, cb) => {
      progress = cb;
      return noop;
    },
    renderFeishuProgressMarkdown: (c) => (c?.steps ? "window" : c),
    resolveConfiguredHttpTimeoutMs: noop,
    createFeishuClient: () => client,
    resolveCardHeader: noop,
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
      section("function resolveCardNote(", "\n}") + "\n}",
      section("function mergeStreamingText(", "/** Streaming card session manager"),
      section("function mergeStreamingFinalText(", "/** Maximum age"),
      section("function createPublicCommentaryState(", "const latestRequest ="),
      section("const V_PROGRESS_MAX_VISIBLE_STEPS", "function renderFeishuProgressMarkdown("),
      section("const latestRequest =", "//#endregion"),
      "return Object.assign(createFeishuReplyDispatcher,{recoverFeishuCompletion});",
    ].join("\n"),
  )(...Object.values(deps));
  const start = async (extra = {}) => {
    const d = make({
      runtime: {
        error: (e) => {
          throw Error(e);
        },
      },
      agentId: "test",
      sendTarget: "oc_chat",
      chatId: "oc_chat",
      sessionKey: "chat",
      completionRequest: { inbound: "om_request", text: "请分析" },
      ...extra,
    });
    active = d;
    await d.dispatcherOptions.onReplyStart();
    await d.flushTaskPresentation();
    return async (text = "分析完成，留存上升。", kind = "final", payload = {}, afterFinal) => {
      const sent = await d.delivery.deliver({ text, ...payload }, { kind });
      if (afterFinal) await afterFinal();
      await d.dispatcherOptions.onIdle();
      d.dispatcherOptions.onCleanup();
      return (await sent?.finalization) ?? sent;
    };
  };
  return {
    start,
    recover: make.recoverFeishuCompletion,
    calls,
    say: async (itemId, progressText) => {
      active.replyOptions.onItemEvent({ kind: "preamble", progressText, itemId });
      await active.flushTaskPresentation();
    },
    partial: async (text) => {
      active.replyOptions.onPartialReply({ text });
      await active.flushTaskPresentation();
    },
    advance: (ms) => (clock += ms),
    progress: (t) => progress(t),
  };
}
test("90s, compact working card before sending a single new thread reply", async () => {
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
  const [, close, panel, send] = [null, ...h.calls.filter(([k]) => k !== "stream")];
  assert.equal(send[0], "reply");
  assert.equal(send[1].path.message_id, "om_actual");
  const data = send[1].data,
    card = JSON.parse(data.content);
  assert.equal(data.reply_in_thread, true);
  assert(data.uuid.length <= 50);
  assert.match(card.body.elements[0].content, /ou_owner/);
  assert.equal(card.config.summary.content, "分析完成，留存上升。");
  assert.deepEqual(close, ["close", "✓ 获取数据"]);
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
  test("only a confirmed rejection restores the report in place", async () => {
    const h = harness({ reply }),
      finish = await h.start();
    h.advance(900000);
    const receipt = await finish("完整报告");
    assert.equal(receipt.messageId, "om_preview");
    const fallback = JSON.parse(h.calls.at(-1)[1].data.card.data).body.elements[0];
    const attempts = h.calls.filter(([k]) => k === "reply");
    if (attempts.length === 1) assert.equal(fallback.content, "完整报告");
    else {
      assert.equal(attempts.length, 2);
      assert.deepEqual(attempts[0], attempts[1]);
      assert.match(fallback.content, /未能确认送达/);
      assert(!JSON.stringify(fallback).includes("完整报告"));
      // Logical payloads retain their own content in the dispatcher. Inspect
      // actual writes to the preview card, including every intermediate frame.
      assert(!JSON.stringify(h.calls.filter(([kind]) => kind !== "reply")).includes("完整报告"));
    }
  });
}
test("an uncertain restore can only add a recovery action, never replace the answer with status", async () => {
  const h = harness({ reply: () => ({ code: 230011 }), foldFailure: true });
  const finish = await h.start({
    completionRequest: {
      inbound: "om_first",
      sender: "ou_owner",
      initiator: "ou_owner",
      text: "提交报告",
    },
  });
  h.advance(90000);
  await finish("报告已生成");
  assert.equal(h.calls.filter(([kind]) => kind === "reply").length, 1);
  const writes = h.calls.filter(([kind]) => kind === "panel");
  assert.equal(writes.length, 3);
  assert(writes.every(([, req]) => req.data.card.data.includes("报告已生成")));
  const [kind, { data }] = h.calls.at(-1);
  assert.equal(kind, "insert");
  assert.equal(data.type, "insert_after");
  assert.equal(data.target_element_id, "content");
  assert.equal(JSON.parse(data.elements)[0].tag, "button");
  assert(!data.elements.includes("报告已生成"));
});
test("a lost response can be recovered in place only by the initiating user", async () => {
  const h = harness({
    reply: () => {
      throw Error("timeout");
    },
  });
  const finish = await h.start({
    completionRequest: {
      inbound: "om_input",
      text: "做好",
      sender: "ou_alex",
      initiator: "ou_alex",
    },
  });
  h.advance(120000);
  await h.say("one", "工作记录");
  await finish("核验报告");
  const frames = h.calls.filter(([kind]) => kind !== "reply");
  assert(!JSON.stringify(frames).includes("核验报告"));
  const card = JSON.parse(frames.at(-1)[1].data.card.data);
  assert(JSON.stringify(card).includes("工作记录"));
  const button = card.body.elements.at(-1);
  const event = {
    action: { value: button.behaviors[0].value },
    operator: { open_id: "ou_alex" },
    context: { open_message_id: "om_preview" },
  };
  assert.equal(h.recover({ ...event, operator: { open_id: "ou_bob" } }, "account").card, undefined);
  assert.equal(h.recover(event, "account").card.data.body.elements[0].content, "核验报告");
  assert.equal(h.calls.filter(([kind]) => kind === "reply").length, 2);
});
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
  assert.match(h.calls.find(([k]) => k === "close")[1], /遇到问题/);
});
test("duplicate final after idle does not issue a second task reply", async () => {
  const h = harness(),
    finish = await h.start();
  h.advance(90000);
  await finish();
  await finish();
  assert.equal(h.calls.filter(([k]) => k === "reply").length, 1);
});

test("B+ folds every visible preamble and the unabridged plan; never renders the answer twice", async () => {
  const h = harness(),
    finish = await h.start();
  await h.say("one", "梳理邮件");
  await h.say("two", "核对");
  await h.say("two", "核对账期");
  h.progress({
    steps: Array.from({ length: 10 }, (_, i) => ({ step: "步骤" + (i + 1), status: "completed" })),
  });
  h.progress("");
  h.advance(136000);
  await h.partial("预计周五");
  await finish("预计周五到账");
  assert(!JSON.stringify(h.calls.filter(([kind]) => kind !== "reply")).includes("预计周五"));
  const events = h.calls.filter(([k]) => k !== "stream");
  assert.deepEqual(
    events.map(([k]) => k),
    ["close", "panel", "reply"],
  );
  const p = JSON.parse(events[1][1].data.card.data).body.elements[0];
  assert.equal(p.expanded, false);
  assert.match(p.header.title.content, /2 分 16 秒/);
  const body = p.elements[0].content;
  assert.match(body, /梳理邮件\n\n核对账期/);
  assert.equal(body.match(/核对/g).length, 1);
  assert.match(body, /步骤1~~/);
  assert.match(body, /步骤10~~/);
});
test("public text without a checklist remains expandable; short answers still stream", async () => {
  for (const split of [true, false]) {
    const h = harness(),
      finish = await h.start();
    await h.say("a", "我在看合同");
    h.advance(split ? 92000 : 5000);
    await h.partial("正文");
    await finish("正文");
    assert.equal(
      h.calls.some(([k, t]) => k === "stream" && t.includes("正文")),
      !split,
    );
    assert.equal(h.calls.filter(([k]) => k === "panel").length, split ? 1 : 0);
  }
});
test("a progress or preamble update during idle finalization cannot reveal or replace the separate answer", async () => {
  const h = harness(),
    finish = await h.start();
  await h.say("first", "规划");
  h.advance(94000);
  await finish("完成报告", "final", {}, async () => {
    h.progress("✓ 最新进度");
    await h.say("late", "过迟的说明");
    await h.partial("过迟的片段");
  });
  assert(!/完成报告|过迟/.test(JSON.stringify(h.calls.filter(([k]) => k !== "reply"))));
  assert.match(h.calls.at(-1)[1].data.content, /完成报告/);
});
test("an early preview cannot disable a later long-task notification", async () => {
  const h = harness(),
    finish = await h.start();
  h.advance(85000);
  await h.partial("摘要初稿");
  assert(JSON.stringify(h.calls).includes("摘要初稿"));
  h.advance(8000);
  await h.partial("摘要初稿与后续细节");
  await finish("摘要初稿与后续细节");
  const writes = h.calls.filter(([k]) => k !== "reply");
  assert(!JSON.stringify(writes).includes("后续细节"));
  assert(!JSON.stringify(writes.at(-1)).includes("摘要初稿"));
  assert.match(h.calls.at(-1)[1].data.content, /摘要初稿与后续细节/);
});
for (const text of [
  "不要在任务完成后通知我",
  "任务完成后通知我；算了，不要通知我🙏",
  "结束后通知我。不要通知我呀！",
])
  test("opt-out stays inline: " + text, async () => {
    const h = harness();
    const finish = await h.start({
      completionRequest: {
        inbound: "om_negative",
        text,
        initiator: "ou_owner",
      },
    });
    await finish("已完成");
    assert(!h.calls.some(([k]) => k === "reply"));
  });
test("direct cancellations with stacked particles and unrelated objects are distinct for every reminder verb", async () => {
  for (const verb of ["通知", "提醒", "告诉", "推给"]) {
    for (const [ending, expects] of [
      ["了吧🙏", false],
      ["了哈", false],
      ["好吗", false],
      ["呀！", false],
      ["结果", false],
      ["广告", true],
      ["怎么做", true],
      ["喝水", true],
    ]) {
      const text = "任务完成后通知我；不要" + verb + "我" + ending;
      const h = harness();
      const finish = await h.start({
        completionRequest: { inbound: "om_request", text, initiator: "ou_owner" },
      });
      await finish("已完成");
      assert.equal(h.calls.filter(([kind]) => kind === "reply").length, expects ? 1 : 0, text);
    }
  }
});
test("do not mistake a reminder to remember for a cancellation", async () => {
  const h = harness();
  const finish = await h.start({
    completionRequest: {
      inbound: "om_please",
      text: "任务完成后告诉我；不要忘记告诉我结果",
      initiator: "ou_owner",
    },
  });
  await finish("已完成");
  assert.equal(h.calls.filter(([kind]) => kind === "reply").length, 1);
});
test("an unrelated negation preserves opt-in and a sequence conflict cannot bypass restore", async () => {
  const h = harness({ foldFailure: "conflict", reply: () => ({ code: 230011 }) });
  const finish = await h.start({
    completionRequest: {
      inbound: "om_input",
      text: "不用着急，做完后通知我",
      initiator: "ou_owner",
    },
  });
  assert.equal((await finish("恢复报告")).messageId, "om_preview");
  assert.equal(h.calls.filter(([k]) => k === "reply").length, 1);
  const cards = h.calls.filter(([k]) => k === "panel").map(([, req]) => req.data);
  assert.deepEqual(
    cards.map((c) => c.sequence),
    [7, 8],
  );
  assert(cards.every((c) => c.card.data.includes("恢复报告")));
});
test("a failed fresh reply restores the full report over the collapsed panel", async () => {
  const h = harness({ reply: () => ({ code: 230011 }) }),
    finish = await h.start();
  await h.say("one", "检查");
  h.advance(91000);
  assert.equal((await finish("恢复报告")).messageId, "om_preview");
  assert.deepEqual(
    h.calls.filter(([k]) => k !== "stream").map(([k]) => k),
    ["close", "panel", "reply", "panel"],
  );
  assert.equal(JSON.parse(h.calls.at(-1)[1].data.card.data).body.elements[0].content, "恢复报告");
});

test("an accepted reply to a non-root topic message is not offered for recovery", async () => {
  const preview = {
    chat_id: "oc_chat",
    thread_id: "omt_current",
    message_id: "om_preview",
    root_id: "om_root",
    sender: { id: "cli_mine", sender_type: "app" },
  };
  let sent, queried;
  const h = harness({
    reply(req) {
      sent = req.data.content;
      throw Error("lost");
    },
    history: {
      get: async () => ({ code: 0, data: { items: [preview] } }),
      list: async ({ params }) => {
        queried = params.container_id;
        const actual = {
          ...preview,
          parent_id: "om_root",
          message_id: "om_found",
          msg_type: "interactive",
          body: { content: sent },
          create_time: "103000",
        };
        return {
          code: 0,
          data: { items: [{ ...actual, message_id: "om_stale", create_time: "2000" }, actual] },
        };
      },
    },
  });
  const finish = await h.start({ replyInThread: true });
  h.advance(93000);
  assert.equal((await finish()).messageId, "om_found");
  assert.equal(queried, "omt_current");
  assert.deepEqual(
    h.calls.filter(([k]) => k !== "stream").map(([k]) => k),
    ["close", "reply", "reply"],
  );
});
test("a lost reply receipt reuses its UUID before touching the preview", async () => {
  let accepted;
  const h = harness({
    reply: (req) => {
      if (!accepted) {
        accepted = req;
        throw Error("response lost");
      }
      assert.deepEqual(req, accepted);
      return { code: 0, data: { message_id: "om_first" } };
    },
  });
  const finish = await h.start();
  h.advance(93000);
  assert.equal((await finish()).messageId, "om_first");
  assert.deepEqual(
    h.calls.filter(([k]) => k !== "stream").map(([k]) => k),
    ["close", "reply", "reply"],
  );
});
test("repair of an unclosed preview without a plan precedes a separate reply", async () => {
  const h = harness({ closeFailure: true }),
    finish = await h.start();
  h.advance(93000);
  await h.partial("答案预览");
  await h.partial("答案预览及");
  assert(!JSON.stringify(h.calls).includes("答案预览"));
  assert.equal(h.calls.filter(([k, t]) => k === "stream" && t.includes("正在整理结果")).length, 1);
  await finish("答案预览及正文");
  const events = h.calls.filter(([k]) => k !== "stream");
  assert.deepEqual(
    events.map(([k]) => k),
    ["close", "panel", "reply"],
  );
  assert.match(JSON.parse(events[1][1].data.card.data).body.elements[0].content, /已工作/);
});
test("a preview that cannot close or fold keeps the answer in place", async () => {
  const h = harness({ closeFailure: true, foldFailure: "first" }),
    finish = await h.start();
  h.advance(93000);
  assert.equal((await finish("报告")).messageId, "om_preview");
  assert.equal(h.calls.filter(([k]) => k === "reply").length, 0);
  assert.equal(JSON.parse(h.calls.at(-1)[1].data.card.data).body.elements[0].content, "报告");
});
for (const agentRuntime of ["claude-cli", "codex", "antigravity-cli", "vlab-worker"]) {
  test(
    agentRuntime + " keeps short results inline and archives public text only on long completions",
    async () => {
      for (const split of [false, true]) {
        const h = harness({ agentRuntime }),
          finish = await h.start();
        await h.say("one", "核对可用窗口");
        h.progress({ steps: [{ step: "核验", status: "completed" }] });
        h.advance(split ? 90000 : 8000);
        await h.partial("独立答案");
        await finish("独立答案");
        const ops = h.calls.filter(([k]) => k !== "stream");
        assert.deepEqual(
          ops.map(([k]) => k),
          split ? ["close", "panel", "reply"] : ["close"],
        );
        if (split) {
          const panel = JSON.parse(ops[1][1].data.card.data).body.elements[0];
          assert.equal(panel.expanded, false);
          assert.match(panel.elements[0].content, /核对可用窗口/);
          assert.match(panel.elements[0].content, /核验/);
          const result = JSON.parse(ops[2][1].data.content);
          const note = `Agent: test | Model: fixture-model | Provider: fixture-provider | Runtime: ${agentRuntime}`;
          assert.equal(result.config.summary.content, "独立答案");
          assert.deepEqual(result.body.elements.slice(1), [
            { tag: "hr" },
            { tag: "markdown", element_id: "note", content: `<font color='grey'>${note}</font>` },
          ]);
          assert(!ops[1][1].data.card.data.includes("Agent: "));
          assert(!JSON.stringify(h.calls.filter(([k]) => k !== "reply")).includes("独立答案"));
        }
      }
    },
  );
}

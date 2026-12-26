// Contract tests for the exact connector builds installed in VLab. Exercise
// their dispatch code with in-process transports. No channel network or tokens.
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { patchChannelCompletion as patch } from "../../apps/v-experience/patch-completion.mjs";
import { createCompletionTracker } from "../../apps/v-experience/completion-policy.mjs";

const frozen = {
  dingtalk: {
    installed: true,
    file: "@dingtalk-real-ai/dingtalk-connector/dist/message-handler-BUoLSylZ.mjs",
    sha256: "5cd4d5d761641f8dd2809163ab5a00e55817f47e7b8c125f5533147e1db0ee23",
  },
  wecom: {
    file: "extensions/wecom-openclaw-plugin/dist/src/monitor.js",
    sha256: "f015717ebe8bd9371d37a252341c4e8a8089a32285997182d82e9886e6bd075c",
  },
  telegram: {
    file: "openclaw/dist/bot-message-DC6p8sB3.js",
    sha256: "f37781c45189f3fbff5c18bddd80f6a4d3b816a46e0865530f9d7545894d8c5e",
  },
  msteams: {
    installed: true,
    file: "@openclaw/msteams/dist/src-DZFs5XtZ.js",
    sha256: "652091b200d250dbc3287d715e31c8277928ce5700b02aa50c9f028cf2da17db",
  },
};
const runtime = process.env.VLAB_CANDIDATE_RUNTIME;
const source = {};
for (const [name, { file, sha256, installed }] of Object.entries(frozen)) {
  const projects = path.join(runtime, "npm", "projects");
  const candidates = installed
    ? fs
        .readdirSync(projects)
        .map((project) => path.join(projects, project, "node_modules", file))
        .filter((location) => fs.existsSync(location))
    : [path.join(runtime, file)];
  assert.equal(candidates.length, 1, name + " needs one unambiguous connector build");
  const bytes = fs.readFileSync(candidates[0]);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), sha256, name + " build changed");
  source[name] = patch(name, bytes.toString("utf8"));
  const result = spawnSync(process.execPath, ["--input-type=module", "--check"], {
    input: source[name],
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.throws(() => patch(name, source[name]), /already applied/);
}
function slice(str, from, to) {
  const i = str.indexOf(from);
  const j = str.indexOf(to, i + from.length);
  assert(i >= 0 && j > i, "connector boundary changed: " + from + ".." + to);
  return str.slice(i, j);
}
function adapt(code, deps, expression) {
  return new Function(
    ...Object.keys(deps),
    '"use strict";\n' + code + "\nreturn " + expression + ";",
  )(...Object.values(deps));
}
const noop = () => {};
const silent = { info: noop, debug: noop, log: noop, error: noop, warn: noop };
const final = { text: "发布会 14:00 开始。" };
const req = { account: "one", session: "demo", inbound: "id", text: "帮我整理" };
const work = "核对会议时间\n🗸 日历确认";
function tracker() {
  let time = 0;
  return {
    begin: createCompletionTracker(() => time),
    long: (ms = 90_000) => {
      time = ms;
    },
  };
}

async function ding({
  isLong = true,
  dm = false,
  expired = false,
  response = { errcode: 0 },
  throwReply = false,
  backgroundError = false,
  sends = [],
  alreadySent = false,
  body = final,
} = {}) {
  const t = tracker(),
    events = [];
  const vDone = t.begin(req);
  if (isLong) t.long();
  const deps = {
    clearCardWatchdog: noop,
    cardCreationPromise: null,
    currentCardTarget: { cardInstanceId: "card" },
    log: silent,
    params: { vWebhookExpires: expired ? 1 : undefined, runtime: silent },
    isDirect: dm,
    senderId: "staff",
    conversationId: "thread",
    sessionWebhook: "local",
    account: { config: {} },
    getOapiAccessToken: noop,
    detectedDwsProducts: new Set(),
    vWork: { finalText: (x) => x },
    vStartBackground: () => {
      if (backgroundError) throw Error("watch unavailable");
    },
    vDone,
    vFinalPayload: undefined,
    accumulatedText: "",
    vSentSeparately: () => alreadySent,
    vEmptyReplyText: () => (alreadySent ? "✅ 已发送" : "无回复"),
    asyncMode: false,
    streamingEnabled: true,
    startStreaming: noop,
    deliveredFinalTexts: new Set(),
    outboundUserVisibleThisTurn: false,
    finishCardOnce: async (card, text) => events.push(["close", text]),
    finishAICard: async (card, text) => events.push(["replace", text]),
    sendTextMessage: async (cfg, url, text, options) => {
      sends.push(["text"]);
      events.push(["reply", text, options.atUserId]);
      if (throwReply) throw Error("timeout");
      return response;
    },
    sendMarkdownMessage: async (cfg, url, title, text, options) => {
      sends.push(["markdown", title]);
      events.push(["reply", text, options.atUserId]);
      if (throwReply) throw Error("timeout");
      return response;
    },
  };
  // Exercise the installed dispatcher's final selection too. Seeding the
  // closer with a preselected final hid the real failure after a message tool.
  const closeCode = slice(
    source.dingtalk,
    "const closeStreaming = async () => {",
    "const maybeSendGroupVisibleRepliesIdleNudge",
  );
  const deliverCode = slice(
    source.dingtalk,
    "deliver: async (payload, info) => {",
    "onError: async (error, info) => {",
  );
  const { deliver, closeStreaming } = adapt(
    closeCode,
    deps,
    "{closeStreaming, " + deliverCode + "}",
  );
  await deliver(body, { kind: "final" });
  if (body.text) await deliver(body, { kind: "final" });
  await Promise.all([closeStreaming(), closeStreaming()]);
  return events;
}
test("DingTalk closes once and mentions just the group requester, never in a DM", async () => {
  for (const dm of [true, false])
    assert.deepEqual(await ding({ dm, backgroundError: true }), [
      ["close", "✓ 已工作 1 分 30 秒"],
      ["reply", final.text, dm ? undefined : "staff"],
    ]);
});
test("DingTalk sends a distinct final after a tool update, but never repeats a tool-only send", async () => {
  assert.deepEqual(await ding({ alreadySent: true, dm: true }), [
    ["close", "✓ 已工作 1 分 30 秒"],
    ["reply", final.text, undefined],
  ]);
  assert.deepEqual(await ding({ alreadySent: true, body: {} }), [["close", "✅ 已发送"]]);
  assert.deepEqual(await ding({ alreadySent: true, isLong: false }), [["close", final.text]]);
});
test("DingTalk uses native text for a simple DM and a clean list preview for Markdown", async () => {
  const sends = [];
  for (const [dm, text] of [
    [true, "校验通过 601"],
    [false, "校验通过 601"],
    [true, "**复核结果**\n510 + 19 = 529"],
    [true, "## **报告**\n[查看正文](https://example.com)"],
    [true, "## " + "测".repeat(31) + "🐳文"],
    [true, "文".repeat(1334)],
  ]) {
    const events = await ding({ dm, body: { text }, sends });
    assert.deepEqual(events.at(-1), ["reply", text, dm ? undefined : "staff"]);
  }
  assert.deepEqual(sends, [
    ["text"],
    ["markdown", "校验通过 601"],
    ["markdown", "复核结果 510 + 19 = 529"],
    ["markdown", "报告 查看正文"],
    ["markdown", "测".repeat(31) + "🐳"],
    ["markdown", "文".repeat(32)],
  ]);
});
test("DingTalk keeps short/expired/attachment/oversize requests on their existing route", async () => {
  for (const opts of [
    { isLong: false },
    { expired: true },
    { body: { ...final, mediaUrls: ["media"] } },
    { body: { text: "中".repeat(6050) } },
  ])
    assert.deepEqual(await ding(opts), [["close", opts.body?.text ?? final.text]]);
});
test("DingTalk restores on confirmed rejection and never duplicates a POST after lost response", async () => {
  const denied = await ding({ response: { errcode: 40001 } });
  assert.deepEqual(denied.at(-1), ["replace", final.text]);
  for (const dm of [true, false]) {
    const lost = await ding({ dm, throwReply: true });
    assert.equal(lost.filter(([k]) => k === "reply").length, 1);
    assert.match(lost.at(-1)[1], /未确认送达/);
    assert(!lost.at(-1)[1].includes(final.text));
  }
});

async function wecom({
  isLong = true,
  expired = false,
  fault = false,
  closeFault = false,
  crossWindow = false,
  noPreview = false,
  awaitingInput = false,
  hasMedia = false,
  card = false,
  alreadySent = false,
  ask = false,
  explicit = false,
  body = final,
  event = false,
} = {}) {
  const t = tracker(),
    events = [],
    logs = [];
  class StreamExpiredError extends Error {}
  const timers = new Set();
  let clock = 0;
  // Advance only the adapter clock. Flush one real queued work frame and
  // race a late partial plus the final against the preview shutdown.
  const advance = (ms) => {
    clock = ms;
    t.long(ms);
    for (const timer of timers) {
      if (timer.at > ms) continue;
      timers.delete(timer);
      timer.fn();
    }
  };
  const state = {
    streamId: "draft",
    accumulatedText: "",
    hasMedia,
    hasTemplateCard: card,
    streamExpired: expired,
    vTurnStartedAt: 123,
  };
  const wsClient = {
    async sendMessage(id, body) {
      events.push(["reply", id, body.markdown.content]);
      if (fault === "rejected") throw Object.assign(Error("rejected"), { errcode: 40058 });
      if (fault === "response") return { errcode: 40058 };
      if (fault === "http") throw { response: { data: { errcode: 40058 } } };
      if (fault) throw Error("response lost");
      return { errcode: 0 };
    },
  };
  const vExperience = {
    channelSentSince: () => alreadySent,
    SENT_SEPARATELY_TEXT: "✅ 已发送",
    currentBackgroundLine: noop,
    onQuestionRequested: () => noop,
    createWorkView: () => ({
      compose: (x) => x || work,
      finalText: (x) => x,
      waitingForAnswer: () => awaitingInput,
      dispose: noop,
    }),
  };
  const dispatch = async ({ dispatcherOptions: { deliver }, replyOptions }) => {
    if (isLong) t.long();
    await deliver({ isReasoning: true, text: "PRIVATE" }, { kind: "block" });
    if (ask) await deliver({ text: "?" }, { kind: "tool" });
    if (!noPreview) replyOptions.onPartialReply({ text: "发布会" });
    if (crossWindow) {
      advance(300_000);
      await Promise.resolve();
      assert(!events.some(([k]) => k === "close"));
      advance(330_000);
      if (!noPreview) replyOptions.onPartialReply({ text: "发布会 14:00" });
      advance(900_000);
    }
    await deliver(body, { kind: "final" });
  };
  const run = adapt(
    slice(
      source.wecom,
      "async function finishThinkingStream(ctx) {",
      "async function prepareWeComMessage(params)",
    ),
    {
      vBeginCompletion: t.begin,
      StreamExpiredError,
      Date: { now: () => 123 + clock },
      setTimeout: (fn, delay) => {
        const timer = { fn, at: clock + delay, unref: noop };
        timers.add(timer);
        return timer;
      },
      clearTimeout: (timer) => timers.delete(timer),
      CHANNEL_ID: "wecom",
      vExperience,
      maskTemplateCardBlocks: (s) => s,
      getWeComRuntime: () => ({
        channel: {
          session: { recordInboundSession: noop },
          reply: { dispatchReplyWithBufferedBlockDispatcher: dispatch },
        },
      }),
      sendWeComReply: async ({ finish, text }) => {
        if (finish && closeFault)
          throw closeFault === "expiry" ? new StreamExpiredError() : Error("stream finish failed");
        events.push([finish ? "close" : "frame", text]);
      },
      processTemplateCardsIfNeeded: noop,
    },
    "routeAndDispatchMessage",
  );
  await run({
    route: { sessionKey: "session" },
    account: { accountId: "one" },
    ctxPayload: { RawBody: explicit ? "做完后提醒我" : req.text, MessageSid: "id" },
    config: {},
    frame: { body: { chatid: "room", msgtype: event ? "event" : "text", from: { userid: "u" } } },
    wsClient,
    runtime: { error: (s) => logs.push(s) },
    chatId: "room",
    chatType: "group",
    state,
    onCleanup: noop,
  });
  assert.equal(timers.size, 0, "no preview timers may outlive a turn");
  if (!fault && !closeFault) assert.deepEqual(logs, []);
  return events;
}
test("WeCom ends a live preview before six minutes without declaring success, then sends one result", async () => {
  const record = "已工作超过 5 分钟，结果另发";
  assert.deepEqual(await wecom({ crossWindow: true }), [
    ["frame", work],
    ["close", record],
    ["reply", "room", final.text],
  ]);
  for (const options of [
    { fault: true },
    { closeFault: "expiry" },
    { closeFault: true },
  ]) {
    const events = await wecom({ crossWindow: true, ...options });
    assert.deepEqual(events.filter(([type]) => type === "reply"), [["reply", "room", final.text]]);
    assert(!events.some(([type, text]) => type !== "reply" && text === final.text));
  }
  assert.deepEqual(await wecom({ crossWindow: true, alreadySent: true, body: {} }), [
    ["frame", work],
    ["close", record],
  ]);
});
test("WeCom skips advance closure for silent, event, interactive and media turns", async () => {
  for (const options of [
    { noPreview: true },
    { awaitingInput: true },
    { card: true },
    { hasMedia: true },
    { event: true },
    { expired: true },
  ]) {
    const events = await wecom({ crossWindow: true, ...options });
    assert(!events.some(([, text]) => text === "已工作超过 5 分钟，结果另发"));
  }
});
test("WeCom shows status, delivers one answer and closes only after its receipt", async () => {
  for (const args of [{}, { isLong: false, explicit: true }]) {
    assert.deepEqual(await wecom(args), [
      ["frame", "✓ 已工作 " + (args.explicit ? "0 秒" : "1 分 30 秒")],
      ["reply", "room", final.text],
      ["close", "✓ 已工作 " + (args.explicit ? "0 秒" : "1 分 30 秒")],
    ]);
  }
});
test("WeCom sends a distinct final after a tool update, but never repeats a tool-only send", async () => {
  assert.deepEqual(await wecom({ alreadySent: true }), [
    ["frame", "✓ 已工作 1 分 30 秒"],
    ["reply", "room", final.text],
    ["close", "✓ 已工作 1 分 30 秒"],
  ]);
  assert.deepEqual(await wecom({ alreadySent: true, body: {} }), [["close", "✅ 已发送"]]);
});
test("WeCom leaves short, attachment, template and event routes intact", async () => {
  for (const opts of [
    { isLong: false },
    { hasMedia: true },
    { card: true },
    { alreadySent: true, isLong: false },
    { event: true },
  ]) {
    const events = await wecom(opts);
    assert.deepEqual(events.at(-1), ["close", final.text]);
    assert(!events.some(([kind]) => kind === "reply"));
  }
});
test("WeCom keeps the result in the open stream on a confirmed rejection", async () => {
  for (const fault of ["rejected", "response", "http"]) {
    assert.deepEqual(await wecom({ fault }), [
      ["frame", "✓ 已工作 1 分 30 秒"],
      ["reply", "room", final.text],
      ["close", final.text],
    ]);
  }
  const uncertain = await wecom({ fault: true });
  assert.equal(uncertain.filter(([k]) => k === "reply").length, 1);
  assert.match(uncertain.at(-1)[1], /未确认送达/);
  assert(!uncertain.at(-1)[1].includes(final.text));
});
test("WeCom checks the entire UTF-8 result before switching from a live stream", async () => {
  const text = "雪".repeat(6826) + "12";
  const fit = await wecom({ body: { text } });
  assert.equal(fit.filter(([k]) => k === "reply").length, 1);
  assert.deepEqual(await wecom({ body: { text: text + "3" } }), [["close", text + "3"]]);
});
test("WeCom handles expiry and failed closes, avoids duplicate proactive messages on uncertain replies", async () => {
  for (const opts of [
    { expired: true },
    { closeFault: "expiry" },
    { closeFault: true },
    { fault: true },
    { expired: true, fault: true },
  ]) {
    const events = await wecom(opts);
    assert.deepEqual(
      events.filter(([k]) => k === "reply"),
      [["reply", "room", final.text]],
    );
    assert.equal(events.filter(([k]) => k === "close").length, opts.fault && !opts.expired ? 1 : 0);
  }
});

async function telegram({
  mode = "partial",
  isLong = true,
  hasDraft = true,
  fault = false,
  noWork = false,
  payload = final,
} = {}) {
  const t = tracker(),
    events = [];
  const stream = {
    messageId: () => (hasDraft ? 12 : undefined),
    hasConsumedReplyTarget: () => true,
    waitForInFlight: async () => {},
    updatePreview: (content) => events.push(["archive", content]),
    flush: async () => {
      if (fault) throw Error("expired");
    },
    stop: async () => events.push(["stop"]),
    clear: async () => events.push(["clear"]),
  };
  const turn = {
    answerLane: { stream, hasStreamedMessage: hasDraft },
    vWork: { compose: () => (noWork ? "" : work + "<b>&") },
    streamMode: mode,
    progressCompositor: { suppress: noop },
    vDone: t.begin(req),
    resolveCurrentTurnTranscriptFinal: noop,
    deliverLaneText: async (args) => {
      events.push(["inline", args.text]);
      return { kind: "sent" };
    },
  };
  const run = adapt(
    slice(
      source.telegram,
      "async function teardownProgressWindow(turn)",
      "async function handleToolStart(turn, payload)",
    ) +
      slice(
        source.telegram,
        "async function vArchiveTelegramWork",
        "async function finalizePendingAnswerBlockDraft",
      ),
    {
      resolveTranscriptBackedChannelFinalText: ({ finalText }) => finalText,
      resolvePromptContextSource: noop,
      createPromptContextSequence: noop,
      rotateAnswerLaneAfterToolProgress: noop,
      rotateAnswerLaneAfterQueuedBlocksSettle: noop,
      usesNativeTelegramQuote: () => false,
      handlePreviewFinalizedResult: noop,
      applyTextToPayload: (a, text) => ({ ...a, text }),
      resetLaneState: noop,
      markFinalDelivered: (t) => {
        t.finalAnswerDelivered = true;
      },
      sendPayload: async (t, p, options) => {
        events.push(["reply", p.text, options.afterAcceptedDraft, options.durable]);
        return true;
      },
    },
    "deliverFinalAnswerText",
  );
  if (isLong) t.long();
  const result = await run(turn, payload, payload.text);
  assert.equal(result.kind, "sent");
  assert(turn.finalAnswerDelivered);
  return events;
}
test("Telegram replaces just work, escapes expandable quotes and issues the native durable reply with its target", async () => {
  for (const mode of ["partial", "progress"]) {
    const frames = await telegram({ mode });
    assert.deepEqual(frames, [
      [
        "archive",
        {
          text:
            "✓ 已工作 1 分 30 秒\n<blockquote expandable>" + work + "&lt;b&gt;&amp;</blockquote>",
          parseMode: "HTML",
        },
      ],
      ["stop"],
      ["reply", final.text, false, true],
    ]);
  }
});
test("Telegram avoids a second short answer and cleans up stale previews before the durable send", async () => {
  assert.deepEqual(await telegram({ isLong: false }), [["inline", final.text]]);
  assert.deepEqual(await telegram({ hasDraft: false }), [["reply", final.text, false, true]]);
  assert.deepEqual((await telegram({ fault: true })).slice(-2), [
    ["clear"],
    ["reply", final.text, false, true],
  ]);
  assert.deepEqual(await telegram({ payload: { ...final, mediaUrl: "file" } }), [
    ["inline", final.text],
  ]);
});

function teams({ type = "personal", mode = "partial", fault } = {}) {
  const { begin, long } = tracker();
  const events = [];
  const stream = {
    update(text) {
      events.push(["progress", text]);
    },
    emit(value) {
      if (typeof value === "string") events.push(["emit", value]);
    },
    async close() {
      events.push(["close"]);
      if (fault) throw Error("not ready");
      return { id: "preview" };
    },
  };
  const create = adapt(
    slice(source.msteams, "function createTeamsReplyStreamController(params) {", "//#endregion"),
    {
      normalizeOptionalLowercaseString: (s) => s,
      resolveChannelPreviewStreamMode: () => mode,
      resolveChannelStreamingPreviewToolProgress: () => false,
      isStreamCancelledError: () => false,
      formatChannelProgressDraftText: () => work,
      createChannelProgressDraftGate: () => ({ hasStarted: true, noteWork: async () => true }),
      vBeginCompletion: begin,
    },
    "createTeamsReplyStreamController",
  );
  const ctl = create({ conversationType: type, context: { stream }, vSource: req });
  return { ctl, stream, events, long };
}
test("Teams personal partial preserves the original short answer without another send", async () => {
  const { ctl, events } = teams();
  ctl.onPartialReply(final);
  assert(!ctl.preparePayload(final, "final"));
  assert(!(await ctl.finalize()));
  assert.deepEqual(events, [["emit", final.text], ["close"]]);
});
for (const mode of ["partial", "progress"])
  for (const fault of [false, true])
    test(
      "Teams " +
        mode +
        " queues one reply after closing an informative stream, close error " +
        fault,
      async () => {
        const { ctl, events, long } = teams({ mode, fault });
        ctl.vPreamble({ kind: "analysis", progressText: "NOT_PUBLIC" });
        ctl.vPreamble({ kind: "preamble", progressText: "NOT_PUBLIC", isReasoning: true });
        if (mode === "progress") await ctl.noteProgressWork({});
        else ctl.vPreamble({ kind: "preamble", progressText: work });
        long();
        ctl.onPartialReply(final);
        assert(!ctl.preparePayload(final, "final"));
        assert.deepEqual(await ctl.finalize(), final);
        assert(!(await ctl.finalize()));
        assert.deepEqual(events, [["progress", work], ["emit", "✓ 已工作 1 分 30 秒"], ["close"]]);
      },
    );
test("Teams keeps existing append-only answers inline, leaves groups native, respects cancel", async () => {
  const { ctl, long, events } = teams();
  ctl.onPartialReply({ text: "发布会" });
  long();
  ctl.onPartialReply(final);
  ctl.preparePayload(final, "final");
  assert(!(await ctl.finalize()));
  assert.equal(
    events
      .filter(([k]) => k === "emit")
      .map(([, t]) => t)
      .join(""),
    final.text,
  );
  const group = teams({ type: "channel" });
  group.long();
  assert.deepEqual(group.ctl.preparePayload(final, "final"), final);
  assert.deepEqual(group.events, []);
  const t = teams();
  t.long();
  t.stream.canceled = true;
  assert(!t.ctl.preparePayload(final, "final"));
  assert(!(await t.ctl.finalize()));
  assert.deepEqual(t.events, []);
});

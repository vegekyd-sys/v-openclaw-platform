// Requests that come in through an entry other than a chat (relay-cron-requester-v1):
//   - an isolated cron run (the X @ mention watcher) sends on behalf of its job's owner chat: the target
//     chat shows the request with 「来自 X」, and the result wakes the owner chat, never the ended run;
//   - a cron job without a reachable chat, sub-agents, run-scoped and hook sessions stay on v2;
//   - a voice call's run shows 「来自语音」 and is handed back to its own session as before.
import assert from "node:assert/strict";
import { test } from "node:test";

import { anchorHeadLines, requestContext, wakeContext, wakePrompt } from "../core/copy.js";
import { cronJobChatKey, cronOriginTag, isVoiceRequester, parseCronRunKey } from "../core/labels.js";
import { DM, ROOM, groupKey, createWorld, sendParams, sleep, waitFor } from "./fixtures/harness.mjs";

const OWNER_CHAT = groupKey(0xb0);
const JOB_ID = "0bff995a-19f7-4ad7-bbdc-164d456989f6";
const RUN_ID = "99dd0450-3c20-4281-8543-e2d657113661";
const CRON_RUN = `agent:makaron:cron:${JOB_ID}:run:${RUN_ID}`;
const X_JOB = Object.freeze({
  id: JOB_ID,
  agentId: "makaron",
  name: "X @ 回复｜@v_inprogress 监听",
  owner: { agentId: "makaron", sessionKey: OWNER_CHAT, accountId: "default" },
  schedule: { kind: "stream", command: ["python3", "/home/openclaw/workspace/scripts/x-mention-bridge/x_bridge.py", "watch"] },
  sessionTarget: "isolated",
  delivery: { mode: "announce", channel: "feishu", to: OWNER_CHAT.split(":").at(-1) },
});
const ENTRIES = {
  [OWNER_CHAT]: { sessionId: "owner", updatedAt: 0, subject: "V｜X @回复｜1109" },
  [ROOM(1)]: { sessionId: "room1", updatedAt: 0, subject: "V｜调研｜1210" },
};

/** vrelay.send params of a cron run as the core builds them (no sender, no route; worker runs carry no runId). */
function cronParams(to, message, { runId = RUN_ID, toolCallId } = {}) {
  const p = sendParams(CRON_RUN, to, message, { runId, toolCallId, senderId: null, senderIsOwner: null, channel: null });
  return { ...p, requester: { ...p.requester, channel: null, accountId: null, to: null, threadId: null } };
}

function cronWorld({ job = X_JOB, calls = [] } = {}) {
  return createWorld({
    entries: ENTRIES,
    getCronJob: async (id) => { calls.push(id); return id === JOB_ID ? job : null; },
  });
}

test("origin: cron run keys, owner chats and tags", () => {
  assert.deepEqual(parseCronRunKey(CRON_RUN), { agentId: "makaron", jobId: JOB_ID, runId: RUN_ID });
  assert.equal(parseCronRunKey(`agent:makaron:cron:${JOB_ID}`), null, "a cron job's own session is not a run");
  assert.equal(parseCronRunKey(`agent:makaron:subagent:x:run:y`), null);
  assert.equal(cronJobChatKey(X_JOB, "makaron"), OWNER_CHAT);
  assert.equal(cronJobChatKey({ ...X_JOB, owner: { sessionKey: "agent:makaron:main" } }, "makaron"), null, "an owner that is not a chat");
  assert.equal(cronJobChatKey({ ...X_JOB, owner: { sessionKey: OWNER_CHAT.replace("makaron", "codex") } }, "makaron"), null, "another agent's chat");
  assert.equal(cronJobChatKey({ ...X_JOB, owner: undefined }, "makaron"), OWNER_CHAT, "the Feishu delivery target when there is no owner");
  assert.equal(cronJobChatKey({ ...X_JOB, owner: undefined, delivery: { channel: "telegram", to: "123" } }, "makaron"), null);
  assert.equal(cronOriginTag(X_JOB), "来自 X");
  assert.equal(cronOriginTag({ name: "每日新闻｜08:00", schedule: { kind: "cron" } }), "来自定时任务「每日新闻」");
  assert.equal(isVoiceRequester({ sessionKey: "agent:makaron:feishu:group:oc_adda", runId: "voice-product-task:1796722325669:fcef0f5f" }), true);
  assert.equal(isVoiceRequester({ sessionKey: "agent:makaron:explicit:gpt-live-h5-visitor-0b0c", runId: null }), true);
  assert.equal(isVoiceRequester({ sessionKey: DM, runId: "run-1" }), false);
});

test("origin: a cron run's task room shows 「来自 X」 and its result wakes the job's owner chat", async () => {
  const calls = [];
  const w = await cronWorld({ calls });
  try {
    const r = await w.engine.send(cronParams(ROOM(1), "调研 ChatGPT Business Hub，结果写成三条要点"));
    assert.equal(r.status, "accepted", JSON.stringify(r));
    assert.deepEqual(calls, [JOB_ID]);
    const rec = w.rec(r.sendId);
    assert.equal(rec.requester.sessionKey, OWNER_CHAT);
    assert.equal(rec.requester.replySessionKey, OWNER_CHAT);
    assert.equal(rec.requester.runId, RUN_ID);
    assert.equal(rec.requester.label, "V｜X @回复｜1109");
    assert.deepEqual(rec.requester.origin, { kind: "cron", sessionKey: CRON_RUN, jobId: JOB_ID, runId: RUN_ID, jobName: "X @ 回复｜@v_inprogress 监听", tag: "来自 X" });
    // The request is posted in the task room, under the owner chat's name and tagged 「来自 X」.
    const posts = w.posts();
    assert.equal(posts[0].to, `chat:${ROOM(1).split(":").at(-1)}`);
    assert.equal(posts[0].text, `📨 来自「V｜X @回复｜1109」的请求 #${r.code}\n来自 X\n—\n调研 ChatGPT Business Hub，结果写成三条要点`);
    const req = (await waitFor(() => w.starts("request")[0], { what: "request start" })).args;
    assert.equal(req.sender.name, "「V｜X @回复｜1109」的 V（会话协作）");
    assert.match(req.channelPromptContext, /定时任务「X @ 回复｜@v_inprogress 监听」的一次运行（来自 X）替「V｜X @回复｜1109」交出的/u);
    assert.match(req.channelPromptContext, new RegExp(`sessions_send\\(sessionKey="${OWNER_CHAT}"`, "u"));
    assert.equal(req.provenance.sourceSessionKey, OWNER_CHAT);
    // The batch waits for the cron run to end, then wakes the owner chat (never the cron run).
    await waitFor(() => w.rec(r.sendId).phase === "result_ready", { what: "result_ready" });
    await sleep(60);
    assert.equal(w.starts("wake").length, 0);
    w.endRun(RUN_ID, CRON_RUN);
    await waitFor(() => w.batchOf(r.sendId).wake.endedAt, { what: "wake end" });
    const wake = w.starts("wake")[0].args;
    assert.equal(wake.sessionKey, OWNER_CHAT);
    assert.equal(wake.route.to, `chat:${OWNER_CHAT.split(":").at(-1)}`);
    assert.match(wake.promptText, /^\[会话协作结果\] 定时任务「X @ 回复｜@v_inprogress 监听」（来自 X）\d\d:\d\d 替本聊天交出的 1 件事都有了结果：/u);
    assert.match(wake.channelPromptContext, /这几件不是本聊天里交出的/u);
    assert.equal(w.posts().at(-1).to, `chat:${OWNER_CHAT.split(":").at(-1)}`);
    assert.equal(w.posts().at(-1).text, `↩️「V｜调研｜1210」交回了 #${r.code} 的结果`);
    assert.equal(w.starts().filter((c) => c.args.sessionKey === CRON_RUN).length, 0, "nothing ever starts in the cron run");
  } finally { await w.close(); }
});

test("origin: a cron run's batch seals on the run session's end even when the lifecycle runId differs", async () => {
  const w = await cronWorld();
  try {
    const r = await w.engine.send(cronParams(ROOM(1), "开个 task room"));
    await waitFor(() => w.rec(r.sendId).phase === "result_ready", { what: "result_ready" });
    w.endRun("lifecycle-run-other-id", CRON_RUN);
    await waitFor(() => w.batchOf(r.sendId).wake.endedAt, { what: "wake end" });
    assert.equal(w.starts("wake")[0].args.sessionKey, OWNER_CHAT);
  } finally { await w.close(); }
});

test("origin: a cron run without a runId gets its own sealed batch and never borrows a turn running in the owner chat", async () => {
  const w = await cronWorld();
  try {
    w.engine.activeTurnBySession.set(OWNER_CHAT, "v-a2a-wake-b_other-0");
    const r = await w.engine.send(cronParams(ROOM(1), "开个 task room", { runId: null }));
    assert.equal(r.status, "accepted");
    assert.equal(w.rec(r.sendId).requester.runId, null);
    await waitFor(() => w.batchOf(r.sendId).wake.endedAt, { what: "wake end" });
    assert.equal(w.starts("wake")[0].args.sessionKey, OWNER_CHAT);
  } finally { await w.close(); }
});

test("origin: a batch a cron run left open is sealed by the sweep after originBatchMaxOpenMs", async () => {
  const w = await createWorld({ entries: ENTRIES, getCronJob: async () => X_JOB, timing: { originBatchMaxOpenMs: 100 } });
  try {
    const r = await w.engine.send(cronParams(ROOM(1), "开个 task room"));
    await waitFor(() => w.batchOf(r.sendId).wake.endedAt, { what: "wake end" });
    assert.equal(w.starts("wake")[0].args.sessionKey, OWNER_CHAT);
  } finally { await w.close(); }
});

test("origin: cron jobs without a reachable chat stay on v2 (fallback), nothing is posted", async () => {
  for (const [why, job] of [
    ["unknown job", null],
    ["owner is the main session", { ...X_JOB, owner: { sessionKey: "agent:makaron:main" }, delivery: { mode: "none" } }],
    ["owner of another agent", { ...X_JOB, owner: { sessionKey: OWNER_CHAT.replace("makaron", "codex") } }],
  ]) {
    const w = await createWorld({ entries: ENTRIES, getCronJob: async () => job });
    try {
      const r = await w.engine.send(cronParams(ROOM(1), "开个 task room"));
      assert.deepEqual(r, { status: "fallback", reason: "unsupported_requester" }, why);
      assert.equal(w.posts().length, 0, why);
      assert.equal(w.ledger.sends.size, 0, why);
    } finally { await w.close(); }
  }
  // cron.get failing (Gateway busy, scope) is a fallback too, never an error.
  const w = await createWorld({ entries: ENTRIES, getCronJob: async () => { throw new Error("timeout"); } });
  try {
    assert.deepEqual(await w.engine.send(cronParams(ROOM(1), "x")), { status: "fallback", reason: "unsupported_requester" });
  } finally { await w.close(); }
  // No cron.get at all (an engine built without it).
  const w2 = await createWorld({ entries: ENTRIES });
  try {
    assert.deepEqual(await w2.engine.send(cronParams(ROOM(1), "x")), { status: "fallback", reason: "unsupported_requester" });
  } finally { await w2.close(); }
});

test("origin: a cron run sending to its own owner chat stays on v2", async () => {
  const w = await cronWorld();
  try {
    assert.deepEqual(await w.engine.send(cronParams(OWNER_CHAT, "x")), { status: "fallback", reason: "unsupported_target" });
  } finally { await w.close(); }
});

test("origin: sub-agent, run-scoped and hook requesters are unchanged (fallback, no cron.get)", async () => {
  const calls = [];
  const w = await cronWorld({ calls });
  try {
    for (const key of ["agent:makaron:subagent:abc", "agent:makaron:feishu:group:oc_1:run:r1", "agent:makaron:hook:gmail:1", `agent:makaron:cron:${JOB_ID}`]) {
      const r = await w.engine.send(sendParams(key, ROOM(1), "x"));
      assert.deepEqual(r, { status: "fallback", reason: "unsupported_requester" }, key);
    }
    assert.deepEqual(calls, []);
    assert.equal(w.posts().length, 0);
  } finally { await w.close(); }
});

test("origin: a Feishu chat's send has no origin line and wakes the chat itself (unchanged)", async () => {
  const calls = [];
  const w = await cronWorld({ calls });
  try {
    const r = await w.send(DM, ROOM(1), "请整理", { runId: "rA" });
    assert.equal(w.posts()[0].text, `📨 来自「Tianyi 私聊」的请求 #${r.code}\n—\n请整理`);
    assert.equal(w.rec(r.sendId).requester.origin, undefined);
    w.endRun("rA", DM);
    await waitFor(() => w.batchOf(r.sendId).wake.endedAt, { what: "wake end" });
    const wake = w.starts("wake")[0].args;
    assert.equal(wake.sessionKey, DM);
    assert.match(wake.promptText, /^\[会话协作结果\] 你 \d\d:\d\d 交出的 1 件事都有了结果：/u);
    assert.doesNotMatch(wake.channelPromptContext, /不是本聊天里交出的/u);
    assert.deepEqual(calls, []);
  } finally { await w.close(); }
});

test("origin: a voice call's run is tagged 「来自语音」 and handed back to its own session", async () => {
  const VOICE_ROOM = groupKey(0xadd);
  const w = await createWorld({ entries: { ...ENTRIES, [VOICE_ROOM]: { sessionId: "voice", updatedAt: 0, subject: "V｜接电话｜1005" } } });
  try {
    const runId = "voice-product-task:1796722325669:fcef0f5f-3355-4026-bfa5-ccac86955966";
    const r = await w.engine.send(sendParams(VOICE_ROOM, ROOM(1), "调研 HappyWan 的 X 反馈", { runId, senderId: null, senderIsOwner: null }));
    assert.equal(r.status, "accepted");
    assert.equal(w.posts()[0].text, `📨 来自「V｜接电话｜1005」的请求 #${r.code}\n来自语音\n—\n调研 HappyWan 的 X 反馈`);
    assert.deepEqual(w.rec(r.sendId).requester.origin, { kind: "voice", tag: "来自语音" });
    w.endRun(runId, VOICE_ROOM);
    await waitFor(() => w.batchOf(r.sendId).wake.endedAt, { what: "wake end" });
    const wake = w.starts("wake")[0].args;
    assert.equal(wake.sessionKey, VOICE_ROOM);
    assert.match(wake.promptText, /^\[会话协作结果\] 你 \d\d:\d\d 交出的 1 件事/u);
  } finally { await w.close(); }
});

test("origin: copy without an origin is byte-identical to before", () => {
  assert.deepEqual(anchorHeadLines({ edge: "request", from: "A", code: "AB12" }), ["📨 来自「A」的请求 #AB12", "—"]);
  assert.deepEqual(anchorHeadLines({ edge: "ask", from: "A", code: "AB12" }), ["❓「A」问 #AB12", "—"]);
  assert.deepEqual(anchorHeadLines({ edge: "ask", from: "A", code: "AB12", originTag: "来自 X" }), ["❓「A」问 #AB12", "来自 X", "—"]);
  const ctx = requestContext({ code: "AB12", from: "A", fromKey: "k", rootName: "Tianyi", depth: 1 });
  assert.equal(ctx.split("\n").length, 6);
  assert.equal(wakePrompt({ at: 0, items: [] }), `[会话协作结果] 你 08:00 交出的 0 件事都有了结果：`);
  assert.equal(wakeContext({ rootName: "Tianyi" }).split("\n").length, 1);
});

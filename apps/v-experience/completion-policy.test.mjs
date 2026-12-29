import test from "node:test";
import assert from "node:assert/strict";
import { createCompletionTracker } from "./completion-policy.mjs";
import { patchChannelCompletion as patch } from "./patch-completion.mjs";
const final = { text: "明天 10 点发布。" };
const request = { account: "a", session: "room", inbound: "1", text: "核对排期" };
test("short streams stay open, later work only and exactly one final after 90 seconds", () => {
  let clock = 4000;
  const begin = createCompletionTracker(() => clock);
  const t = begin(request);
  clock += 89999;
  t.remember("核对时区");
  assert.equal(t.hideAnswer(), false);
  assert.equal(t.eligible(final, "final"), false);
  clock++;
  assert(t.hideAnswer());
  assert(t.eligible(final, "final"));
  assert.deepEqual(t.seal(final), { title: "✓ 已工作 1 分 30 秒", work: "核对时区" });
  assert(!t.eligible(final, "final"));
  assert.equal(t.seal(final), undefined);
});
test("only an authorized later turn in this account and conversation supersedes a short stream", () => {
  const begin = createCompletionTracker(() => 0);
  const t = begin(request);
  for (const diff of [
    { account: "b" },
    { session: "other" },
    { enabled: false },
    { inbound: undefined },
  ]) {
    begin({ ...request, inbound: "2", ...diff });
    assert(!t.due());
  }
  begin({ ...request, inbound: "2" });
  assert(t.due());
  t.disable();
  assert(!t.due());
  assert(!t.eligible(final, "final"));
});
test("explicit opt-in, no implicit split for silent, tool, reasoning, media, or native UI", () => {
  const begin = createCompletionTracker(() => 0);
  assert(!begin({ ...request, text: "做完后不用通知我" }).due());
  const t = begin({ ...request, text: "完成后请通知我" });
  assert(t.due());
  for (const kind of ["block", "tool", undefined]) assert(!t.eligible(final, kind));
  for (const extra of [
    { text: "" },
    { text: "NO_REPLY" },
    { text: "HEARTBEAT_OK" },
    { text: "Turn yielded." },
    { isCommentary: true },
    { isReasoning: true },
    { mediaUrl: "x" },
    { mediaUrls: ["x"] },
    { channelData: { askUser: {} } },
    { presentation: { type: "ui" } },
  ])
    assert(!t.eligible({ ...final, ...extra }, "final"));
  t.remember(final.text);
  assert.deepEqual(t.seal({ ...final, isError: true }), { title: "任务遇到问题 0 秒", work: "" });
});
test("scope completion reminders to their instruction, including explicit opt-outs", () => {
  const begin = createCompletionTracker(() => 0);
  for (const [text, expected] of [
    ["不要在任务完成后通知我", false],
    ["不用等任务完成再通知我", false],
    ["不必在这份文件导出完成后，提醒我", false],
    ["任务完成后告诉我；不要忘记告诉我结果", true],
    ["做完后通知我，不要忘了提醒我", true],
    ["完成后提醒我，还是不要提醒我", false],
    ["不要在导出任务完成后提醒我", false],
    ["不用着急，做完后通知我", true],
    ["完成以后，请通知我", true],
    ["做完后通知我，不需要另行通知我", false],
    ["不用通知我，结束之后请告诉我", true],
    ["不要在任务完成后告诉我。", false],
    ["不用着急，完成后，记得告诉我。", true],
    ["完成后告诉我；算了，不要告诉我了吧🙏", false],
    ["任务完成后通知我；不要提醒我喝水", true],
    ["任务结束后通知我；不要推给我广告", true],
    ["完成后提醒我；不要通知我别的事", true],
    ["做完后通知我，不要再告诉我任务的结果了。", false],
    ["完成后告诉我，不要通知我了呀", false],
    ["不用在任务完成后通知我🙏", false],
    ["完成后通知我，还是不要告诉我了哈", false],
    ["做完后通知我，不要告诉我好吗", false],
    ["请不要再提醒我", false],
    ["不用完成后通知我，任务结束后告诉我", true],
    ["做完后通知我，不用告诉我怎么做", true],
    ["做完后通知我，算了不用再提醒我了。", false],
  ])
    assert.equal(begin({ ...request, text }).due(), expected, text);
});
test("a changed or already patched connector cannot be shipped accidentally", () => {
  for (const ch of ["dingtalk", "wecom", "telegram", "msteams"]) {
    assert.throws(() => patch(ch, ""), /build drift/);
    assert.throws(() => patch(ch, "// v-completion-delivery-v1"), /already applied/);
  }
  assert.throws(() => patch("sms", ""), /Unsupported/);
});

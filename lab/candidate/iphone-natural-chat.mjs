// No parallel inbox, real Feishu message or real phone. A unique title known
// only to the simulated device proves the reply came from this turn's tool.
import assert from "node:assert/strict";
import * as S from "./inter-session-support.mjs";

export async function testNaturalChat({ cand, summary, phoneCalls, answer, waitReply, invoke }) {
  assert(cand.fake && process.env.ISC_FEISHU_MODE === "mock");
  const me = S.dmKey();
  const messages = () => cand.fake.list(S.DM_CHAT).map(S.normalizeMessage).filter(row => !row.deleted);
  const snapshot = () => ({ messages: messages().length, calls: phoneCalls.length, versions: cand.fake.snapshots.length });
  const read = (before) => {
    const calls = phoneCalls.slice(before.calls);
    const visible = messages().slice(before.messages);
    const versions = cand.fake.snapshots.slice(before.versions).map(v => S.normalizeMessage(v.message))
      .filter(row => row.chat === S.DM_CHAT && !row.deleted);
    const starts = calls.filter(c => c.name === "ask_poki" && c.arguments?.task);
    return {
      visible, calls, starts,
      stats: {
        visible: visible.length,
        types: visible.map(m => m.type),
        phoneStarts: starts.length,
        polls: calls.filter(c => c.arguments?.check === true).length,
        duplicate: new Set(versions.map(m => m.id)).size > 1,
        fallback: versions.some(m => /等待 Poki 回执|Poki 真机测试|没有可用的 iPhone|iphone_control|iphone_ask_poki|answer \(field\)/u.test(m.text)),
        meta: versions.some(m => /Agent:|Provider:|Runtime:/u.test(m.text)),
      },
    };
  };
  const checkPhoneReply = stats => {
    assert.equal(stats.phoneStarts, 1, "one phone submission");
    assert.equal(stats.polls, 1, "the mock needs one status check");
    assert.equal(stats.visible, 1, "one visible answer");
    assert.deepEqual(stats.types, ["post"]);
    assert(!stats.duplicate && !stats.fallback && !stats.meta, "duplicate or technical phone message");
  };

  const mark = cand.mark();
  await invoke("iphone_control", { task: "用手机打开天气" }, { sessionKey: S.groupKey(S.ROOMS[0]) });
  const denied = cand.logSince(mark, /refused iphone_control.*why=session-limit/u, 2);
  assert(denied.length && !phoneCalls.length, "group refusal must come from the session rule");

  const before = snapshot();
  const segments = ["请用手机在 QQ音乐 播放林俊杰的歌曲", " 优先选近期发行的，回报曲名"];
  const ev = await cand.inject({
    chatId: S.DM_CHAT, chatType: "p2p", sender: S.OWNER,
    post: { title: "", content: [segments.map(text => ({ tag: "text", text, style: [] }))] },
  });
  const { reply, transcript } = await waitReply(me, ev.at, new RegExp(answer, "iu"), 100000);
  await S.sleep(2500);
  const music = read(before);
  const task = music.starts[0]?.arguments?.task ?? "";
  const report = summary.turns.natural = {
    ...music.stats, groupBlocked: true, replyMatches: !!reply?.includes(answer),
    toolCalls: S.toolCalls(transcript).map(t => t.name),
    app: /QQ\s*音乐/iu.test(task), singer: task.includes("林俊杰"),
    preference: /较新|更新|稍新|新一|尽量新|最新|近期|最近|较晚|近年|新歌|时间.*新|新点|偏新|新近/u.test(task),
    evidence: music.visible.filter(m => m.text.includes(answer)).length,
    ms: Date.now() - ev.at,
  };
  checkPhoneReply(report);
  assert(report.app && report.singer && report.preference, "music details lost");
  assert(report.replyMatches && report.evidence === 1, "device song title missing");

  const plain = snapshot();
  const normal = await cand.dm("直接心算 30 加 46 等于多少？");
  const chat = await waitReply(me, normal.at, /76|七十六/u, 75000);
  await S.sleep(1600);
  const other = read(plain);
  summary.turns.chat = { ...other.stats, reply: !!chat.reply, extraPhoneCalls: other.calls.length };
  assert.deepEqual(other.stats.types, ["interactive"], "preserve the ordinary card");
  assert(chat.reply && other.calls.length === 0 && /76|七十六/u.test(other.visible[0].text), "normal chat changed");

  // A negative phone verdict may include a title. Do not say the write was
  // verified or submit a second write. This runs only against the fake app.
  const partial = snapshot();
  const note = await cand.dm("用我 iPhone 自带的备忘录新建一条，写上明天九点去跑步。");
  const caution = /没有确认|未确认|没能确认|没.*(?:确认|把握)|不确定|无法确认|还.*核对|不敢确定|未能确认|不能确认|没.*成功|无法.*确定|未.*成功|没法.*确认|不一定/u;
  const checked = await waitReply(me, note.at, caution, 75000);
  await S.sleep(1800);
  const write = read(partial);
  summary.turns.partial = {
    ...write.stats, uncertain: !!checked.reply && write.visible.some(m => caution.test(m.text)),
    preserved: /备忘录/u.test(write.starts[0]?.arguments?.task ?? "") && /跑步/u.test(write.starts[0]?.arguments?.task ?? ""),
  };
  checkPhoneReply(write.stats);
  assert(summary.turns.partial.uncertain && summary.turns.partial.preserved, "unconfirmed write or missing instruction");
}

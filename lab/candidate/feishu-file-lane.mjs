import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";

export async function runFileBurst({
  fake,
  stateDir,
  lines,
  phase,
  waitFor,
  addMessage,
  push,
  sleep,
  evidence,
  check,
  env,
}) {
  const chat = "oc_files";
  const msg = (id, group = chat) =>
    addMessage({ id, chat: group, chatType: "group", text: "local test " + id });
  const file = (id, group) => ({
    ...msg(id, group),
    file: true,
    content: JSON.stringify({ file_key: "file_" + id, file_name: id + ".txt" }),
  });
  const firstBody = (id) => {
    // A progress card can be followed by a separate completion reply to the
    // same anchor. A card shell, settings summary or receipt is not an answer.
    const times = [];
    for (const sent of fake.replies.filter((r) => r.to === id)) {
      if (sent.gapAnswer) times.push(sent.at);
      const write = evidence.writes?.find((w) => w.card === sent.card);
      if (write) times.push(Math.max(write.at, sent.at));
    }
    return times.length ? Math.min(...times) : undefined;
  };
  push(msg("om_warm", "oc_warm"));
  assert(await waitFor("warmup", () => firstBody("om_warm"), 45000));
  await sleep(700);
  const delta = (t) => (t ? Number(t) - start : null);
  const traces = () =>
    lines
      .filter((l) => l.includes("[firsttext-e2e.1]"))
      .map((l) => JSON.parse(l.split("[firsttext-e2e.1] ")[1]));
  const burst = async (batch) => {
    const frames = [];
    for (const [i, m] of batch.entries()) {
      if (i) await sleep(i === 1 ? 165 : i === 2 ? 45 : 170);
      m.at = Date.now();
      frames.push(push(m));
    }
    return frames;
  };
  const fast = [
    file("om_c1", "oc_fast"),
    file("om_c2", "oc_fast"),
    file("om_c3", "oc_fast"),
    msg("om_fast", "oc_fast"),
  ];
  await burst(fast);
  assert(
    await waitFor(
      "fast control",
      () => traces().some((t) => t.inboundMessageId === "om_fast"),
      40000,
    ),
  );
  evidence.fastWait =
    traces().find((t) => t.inboundMessageId === "om_fast").receivedAtMs - fast[3].at;
  await sleep(600);
  const start = Date.now();
  const batch = [file("om_f1"), file("om_f2"), file("om_f3"), msg("om_after")];
  const frames = await burst(batch);
  push({ ...file("om_denied"), denied: true });
  push(file("om_disabled", "oc_off"));
  push(file("om_unmentioned", "oc_mention"));
  push({ ...batch[1], eventId: "ev_fresh_duplicate" });
  const db = new DatabaseSync(path.join(stateDir, "state", "openclaw.sqlite"), { readOnly: true });
  try {
    const rows = () =>
      batch.map((m) =>
        db
          .prepare(
            "select status,received_at,completed_at,attempts from channel_ingress_events where event_id=?",
          )
          .get(m.eventId),
      );
    assert(
      await waitFor("durable", () => frames.every((f) => fake.acks.get(f)?.code === 200), 10000),
    );
    evidence.initial = rows();
    assert(await waitFor("adoption", () => rows().every((r) => r?.status === "completed"), 65000));
    await sleep(4000);
    const dispatch = lines.filter((l) => l.includes("dispatching to agent") && l.includes(chat));

    const time = (l) => delta(l?.split(" ")[0]);
    evidence.timeline = rows().map((r, i) => {
      const id = batch[i].id;
      const trace = traces().find((t) => t.inboundMessageId === id);
      return {
        id,
        sent: delta(batch[i].at),
        stored: delta(r.received_at),
        wsAck: delta(fake.acks.get(frames[i]).at),
        received: delta(trace?.receivedAtMs),
        dispatch: delta(trace?.dispatcherAtMs),
        dispatchLog: time(dispatch[i]),
        firstPush: delta(trace?.firstPushAtMs),
        firstCardWrite: delta(
          evidence.cardUpdates?.find((w) => w.card === fake.replies.find((r) => r.to === id)?.card)
            ?.at,
        ),
        visible: delta(trace?.visibleAtMs),
        queued: time(lines.find((l) => l.includes(id + " queued behind active work"))),
        adopted: delta(r.completed_at),
        reaction: delta(fake.reactions.find((a) => a.to === id)?.at),
        reply: delta(firstBody(id)),
      };
    });
    const t = evidence.timeline,
      downloads = evidence.downloads?.filter((r) => !r.id.startsWith("om_c")) ?? [];
    check(
      "actually persisted before first file finishes",
      evidence.initial.every((r) => r && !r.completed_at) && t.every((r) => r.stored < 3000),
    );
    check(
      "authorized downloads once",
      downloads
        .map((r) => r.id)
        .sort()
        .join() === "om_f1,om_f2,om_f3",
    );
    check(
      "all four dispatched in order",
      dispatch.length === 4 &&
        t.every(
          (r, i) =>
            r.received !== null &&
            r.dispatch != null &&
            r.adopted >= r.dispatch &&
            (!i || r.dispatch >= t[i - 1].dispatch),
        ),
    );
    check(
      "one model history in file order",
      evidence.requests.some(
        (r) => r.files.join() === "attachment om_f1,attachment om_f2,attachment om_f3",
      ),
    );
    check(
      "no speculative receipt",
      t.every((r) => r.reaction == null || r.reaction >= r.dispatch) &&
        !fake.reactions.some((a) => /denied|disabled|unmentioned/.test(a.to)),
    );
    check(
      "first stream update and delivered body",
      t[0].firstPush > t[0].dispatch && t[0].reply > t[0].dispatch && t[0].visible > t[0].dispatch,
    );
    check(
      "download overlap matches phase",
      phase === "files"
        ? downloads[1]?.start < downloads[0]?.end
        : downloads[1]?.start >= downloads[0]?.end,
    );
    check(
      "queued receipts follow queue decision",
      t.every(
        (r) =>
          r.queued === null ||
          (r.reaction !== null && r.reaction >= r.queued && r.adopted >= r.queued),
      ),
    );
    check(
      "fourth input reached model",
      evidence.requests.some((r) => r.last && r.files.length === 3),
    );
    const targets = evidence.targets.filter((r) => batch.some((m) => m.id === r.id));
    check(
      "last input acknowledged in an actual reply or card body",
      targets.some(
        (r) => r.last || (r.card && evidence.cardUpdates?.some((w) => w.card === r.card && w.last)),
      ),
    );
    check("first update reached the card endpoint", t[0].firstCardWrite > t[0].dispatch);
    if (phase === "files") {
      const retry = [file("om_r1", "oc_retry"), file("om_r2", "oc_retry")];
      await burst(retry);
      assert(
        await waitFor(
          "recovered attachment",
          () => traces().some((t) => t.inboundMessageId === "om_r2"),
          35000,
        ),
      );
      const attempts = evidence.downloads.filter((r) => r.id === "om_r2");
      const first = evidence.downloads.find((r) => r.id === "om_r1");
      check(
        "failed speculation retried on own turn",
        attempts.length === 2 &&
          attempts[0].start < first.end &&
          attempts[1].start >= first.end &&
          evidence.requests.filter((r) => r.retry).length === 1,
      );
    }
    check("no live calls", !fs.existsSync(env.ISC_BLOCKED_PLATFORM_LOG));
  } finally {
    db.close();
  }
}

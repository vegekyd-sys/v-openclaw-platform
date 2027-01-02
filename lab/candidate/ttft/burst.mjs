import * as S from "../inter-session-support.mjs";
import {
  questionLane,
  matchedCard,
  checkHistory,
  shortTurn,
  answer,
  qualityTurns,
} from "./checks.mjs";
import { addHistory } from "./history.mjs";
import assert from "node:assert/strict";

export function record(lines, tag) {
  return lines.flatMap(({ line }) => {
    const i = line.indexOf("[" + tag + "] ");
    if (i === -1) return [];
    try {
      return [JSON.parse(line.slice(line.indexOf("{", i), line.lastIndexOf("}") + 1))];
    } catch {
      return [];
    }
  });
}

export async function runBurst({ c, proxy, native, completions, onRequest, choose, emit, pair }) {
  const lanes = Number(process.env.LANES ?? 3);
  const count = Number(process.env.COUNT ?? 9);
  const rows = Number(process.env.SEED_EVENTS ?? 0);
  assert(Number.isInteger(lanes) && lanes >= 1 && lanes <= 3);
  assert(Number.isInteger(count) && count >= 2 && count <= 40);
  assert(Number.isInteger(rows) && rows >= 0 && rows <= 100000);
  const rooms = Array.from({ length: lanes }, (_, n) =>
    n === 0
      ? { key: S.dmKey(), chat: S.DM_CHAT }
      : { key: S.groupKey(S.ROOMS[n - 1]), chat: S.ROOMS[n - 1] },
  );
  const follower = process.env.TTFT_FOLLOWER;
  const three = lanes === 3 && process.env.TTFT_FIXTURE_MEMORY === "1";
  let verifyThreeDeferrals;
  if (three) {
    assert(c.fake && c.platformMode === "mock" && c.harness === "vds");
    assert(!native && !choose && !pair && !proxy.direct && !follower);
    assert(rows === 87500 && count === 9 && process.env.COLD_HINT === "1");
    assert(["marked", "unmarked"].includes(process.env.FLUSH_STATE));
    ({ verifyThreeDeferrals } = await import("./fixture-memory.mjs"));
  }
  if (follower) {
    assert(["vds", "worker"].includes(follower));
    assert(!native && !choose && !pair && !proxy.direct && c.fake && c.platformMode === "mock");
    assert.equal(c.harness, "vds");
    assert.equal(process.env.FLUSH_STATE, "marked");
    assert.equal(process.env.TTFT_FIXTURE_MEMORY, "1");
    assert.equal(process.env.COLD_HINT, "1");
    assert(rows === 87500 && lanes === 2 && count === 9);
    rooms[1].follower = follower;
    await c.botInfo(); // keep the timer in the external test process, independent of Gateway stalls
  }
  for (const room of rooms) {
    const model = room.follower ? S.HARNESS_MODELS[room.follower] : c.model;
    assert((await c.ensureSession(room.key, { model })).ok);
  }
  let passed = 0;
  const requested = process.env.TEST_MODEL;
  const sequence = process.env.ORDER === "BAAB" ? "BAABABBA" : "ABBABAAB";
  const suite = process.env.TTFT_REGRESSION === "1";
  let tests, idle, compare, cycle;
  if (process.env.TTFT_OWNER_TRIAL === "1") {
    const { workerCycle } = await import("./worker-cycle.mjs");
    cycle = workerCycle({ c, emit, lanes, rows, count });
  }
  if (process.env.TTFT_IDLE === "1") {
    assert(!native && !choose && !suite && !pair);
    const { idleCheck } = await import("./idle.mjs");
    idle = idleCheck({ c, proxy, emit, record, count, lanes, rows, cycle });
    tests = idle.tests;
  }
  if (suite) {
    assert(
      lanes === 1 &&
        rows === 24000 &&
        !choose &&
        !proxy.direct &&
        c.fake &&
        c.platformMode === "mock",
    );
    assert.equal(process.env.TTFT_FIXTURE_MEMORY, "1");
    tests = [
      shortTurn(0),
      ...qualityTurns(c.config.agents.entries.makaron.workspace, c.harness, pair),
    ];
    if (pair) {
      const { pairedTrial } = await import("./paired-inputs.mjs");
      const sessionId = native ? undefined : (await c.sessionEntry(rooms[0].key))?.sessionId;
      compare = pairedTrial(c, native, tests, { lanes, rows, emit, sessionId });
    }
    assert.equal(tests.length, count);
  }
  const total = count + (native ? 2 : 0);
  for (let i = 0; i < total; i++) {
    if (i === 1 && rows) {
      for (const [lane, room] of rooms.entries()) {
        if (room.follower) continue;
        emit({ lane, seed: addHistory(c, room.key, rows) });
        await S.sleep(700);
      }
      await S.sleep(2500);
    }
    if (i > 0 && process.env.COLD_HINT === "1") {
      assert(rows >= 12000 && rows * lanes <= 270000);
      const { evictSyntheticPages } = await import("./cold.mjs");
      emit({ beforeRound: i, residency: evictSyntheticPages(c) });
    }
    const arm = i === 0 ? "B" : sequence[(i - 1) % sequence.length];
    choose?.(arm);
    const cases = rooms.map((room, lane) => ({
      ...room,
      lane,
      test: i < count ? (tests?.[i] ?? shortTurn(i, lane)) : native.query(i - count),
      batch: [],
    }));
    const mark = c.mark(),
      start = proxy.calls.length,
      snap = c.fake.snapshots.length;
    // Register before delivery. A full question is unique to a single session in this batch.
    onRequest((body, t) => {
      // A single lane has its own Gateway, a single inbound message, no cron or
      // heartbeat. Accept exactly one upstream request and check the full answer.
      compare?.(body, i, cases[0].batch.length, t);
      if (native) t.completeArchive = native.check(body);
      if (lanes === 1) {
        cases[0].batch.push(t);
        return;
      }
      const lane = questionLane(
        body.input ?? body.messages ?? [],
        cases.map((x) => x.test.text),
      );
      if (lane === undefined) return;
      if (
        follower &&
        t.route !== (cases[lane].follower === "worker" ? "/v1/chat/completions" : "/v1/responses")
      )
        return;
      cases[lane].batch.push(t);
    });
    const refs = await Promise.all(
      cases.map(async (x) => (x.lane === 0 ? undefined : await c.seedMessage(x.chat, "测算"))),
    );
    // Inbound offset reflects the lower quartile / median of preceding starts.
    // Do not wait for the first webhook to acknowledge before starting the second.
    const offset = follower && i > 0 ? [2501, 7420, 7420, 2501, 7420, 2501, 2501, 7420][i - 1] : 0;
    const injections = await Promise.all(
      cases.map(async (x, n) => {
        if (x.follower && offset) await S.sleep(offset);
        if (follower && x.lane === 0) {
          return c.inject({
            chatId: S.DM_CHAT,
            chatType: "p2p",
            sender: S.OWNER,
            text: x.test.text,
            freshConnection: true,
          });
        }
        return x.lane === 0
          ? c.dm(x.test.text)
          : c.inject({
              chatId: x.chat,
              chatType: "group",
              text: x.test.text,
              freshConnection: Boolean(follower),
              mentionBot: true,
              messageId: refs[n].messageId,
            });
      }),
    );
    if (follower && i > 0) {
      const sentGapMs = injections[1].at - injections[0].at;
      emit({ stagger: { i, offset, sentGapMs, follower, freshWebhook: true } });
      assert(
        Math.abs(sentGapMs - offset) <= 500,
        "staggered inbound injection missed its schedule",
      );
    }
    const get = (tag) => record(c.lines.slice(mark), tag);
    try {
      await S.until(
        () =>
          injections.every((m) =>
            get("firsttext-e2e.1").some((x) => x.inboundMessageId === m.messageId),
          ),
        { timeoutMs: 150000, intervalMs: 100, label: "batch" },
      );
    } catch (e) {
      emit({
        received: get("firsttext-e2e.1").length,
        calls: proxy.calls.length - start,
        mapped: cases.map((x) => x.batch.length),
        arms: get("ttft-arm"),
      });
      throw e;
    }
    await S.sleep(100);
    const receipts = get("ttft-arm"),
      timings = get("firsttext-e2e.1");
    const decisions = get("memory-flush-deferred.1").filter((x) => x.phase === "deferred");
    const sizeDeferred = decisions.filter((x) => x.trigger === "transcript_bytes").length;
    const [pending] = decisions;
    const served = new Set(cases.flatMap((x) => x.batch));
    const firstInjection = Math.min(...injections.map((x) => x.at));
    const spread = Math.max(...injections.map((x) => x.at)) - firstInjection;
    const perSession = verifyThreeDeferrals?.(
      rooms,
      decisions,
      i > 0 && process.env.FLUSH_STATE === "unmarked",
    );
    if (three) {
      assert.equal(served.size, lanes);
      assert(cases.every((x) => x.batch.length === 1));
      assert(spread >= 0 && spread <= 250, "three requests were not injected together");
    }
    const waits = get("ttft-wait").map((x) => ({ ...x, at: x.at - injections[0].at }));
    emit({
      round: i,
      waits,
      variant: choose ? arm : undefined,
      spread,
      perSession,
      sizeDeferred,
      memoryPolicy: pending && {
        threshold: pending.threshold,
        tokens: pending.tokens,
        idleMs: pending.idleMs,
      },
      receipts,
      history: get("codex-bounded-history.1"),
    });
    if (native) assert.equal(get("ttft-injection").length, i === 0 ? 1 : 0);
    if (process.env.TTFT_FIXTURE_MEMORY === "1" && !process.env.FLUSH_STATE) {
      assert.equal(rows, 0);
      assert.equal(decisions.length, 0);
    }
    if (i > 0 && process.env.FLUSH_STATE) {
      assert.equal(process.env.TTFT_FIXTURE_MEMORY, "1");
      assert.equal(decisions.length, sizeDeferred, "unexpected deferral reason");
      if (pending)
        assert(pending.tokens > 0 && pending.threshold > pending.tokens && pending.idleMs > 0);
      assert(["marked", "unmarked"].includes(process.env.FLUSH_STATE));
      assert.equal(lanes, three ? 3 : follower ? 2 : 1);
      assert.equal(
        sizeDeferred,
        cycle
          ? cycle.deferred(i)
          : process.env.FLUSH_STATE === "unmarked" && !(idle && i === 2)
            ? lanes
            : 0,
        "verify the byte-triggered deferral on every measured turn",
      );
    }
    if (choose) {
      assert(
        receipts.length >= lanes && receipts.every((x) => x.arm === arm),
        "unexpected crossover arm",
      );
      if (rows)
        assert(
          receipts.filter((x) => x.kind === "history").length >= lanes,
          "missing history read",
        );
    }
    for (const x of cases) {
      const { at, messageId } = injections[x.lane];
      const r = timings.find((t) => t.inboundMessageId === messageId);
      const h = get("run-start-phases.1").find((t) => t.runId === r.runId);
      const timeline = Object.fromEntries(
        Object.entries(r)
          .filter(([k, v]) => k.endsWith("AtMs") && typeof v === "number")
          .map(([k, v]) => [k, v - at]),
      );
      const match = matchedCard(c.fake.snapshots.slice(snap), x.chat, x.test.want, messageId);
      const { messages } = await c.rpc("chat.history", { sessionKey: x.key, limit: 8 });
      const proof = checkHistory(messages, { ...x.test, messageId, at });
      const streamOk = proxy.direct
        ? undefined
        : answer(completions.get(x.batch.at(-1))) === x.test.want;
      const calls = x.batch.map((t) =>
        Object.fromEntries(
          Object.entries(t).map(([k, v]) => [k, k.endsWith("At") || k === "at" ? v - at : v]),
        ),
      );
      const sourceOk = proxy.direct
        ? x.batch.length === 0
        : streamOk &&
          x.batch.length === (x.test.tool ? 2 : 1) &&
          (!x.test.tool || x.batch[0]?.toolAt > at) &&
          x.batch.at(-1)?.textAt > at &&
          x.batch.every(
            (call) =>
              call.status === 200 &&
              call.effort === "high" &&
              call.model === (requested ?? "deepseek-flash"),
          );
      const archiveOk =
        !native ||
        (x.batch.length > 0 &&
          x.batch.every((call) => call.completeArchive === true && call.input > native.rows * 15));
      const expectedHarness = x.follower ?? process.env.ARM;
      const expectedModel = x.follower ? S.HARNESS_MODELS[x.follower] : c.model;
      const good =
        archiveOk &&
        Boolean(match) &&
        proof.right &&
        proof.toolOk &&
        sourceOk &&
        r.model === expectedModel.split("/")[1] &&
        r.agentRuntime === (expectedHarness === "worker" ? "vlab-worker" : "codex") &&
        Number.isFinite(r.receivedAtMs) &&
        r.firstAnswerTokenAtMs >= r.receivedAtMs;
      // An answer visible in another session counts as failure even if the intended answer is correct.
      const leaked = cases.some(
        (y) => y !== x && matchedCard(c.fake.snapshots.slice(snap), y.chat, x.test.want),
      );
      emit({
        i,
        lane: x.lane,
        lanes,
        injectionOffsetMs: at - firstInjection,
        variant: choose ? arm : undefined,
        task: x.test.task,
        model: r.model,
        runtime: r.agentRuntime,
        good: good && !leaked,
        archiveOk,
        streamOk,
        leaked,
        ...proof,
        visible: match?.at - at,
        timeline,
        calls,
        headAt: h?.startedAtMs - at,
        head: h?.steps,
        lag: h?.lagOver50Ms,
      });
      if (good && !leaked) passed++;
    }
    if (native)
      assert(cases[0].batch[0]?.completeArchive, "native archive must reach the actual request");
    assert.equal(
      served.size,
      proxy.calls.length - start,
      "cannot assign every upstream request to a unique question",
    );
    await S.sleep(600);
    cycle?.inspect(i);
    await idle?.inspect(i);
  }
  if (compare?.confirm) await compare.confirm();
  emit({ passed, total: lanes * total });
  assert.equal(passed, lanes * total);
}

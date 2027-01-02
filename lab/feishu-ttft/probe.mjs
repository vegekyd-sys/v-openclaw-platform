// Real models, isolated Gateway and loopback Feishu only. Never open a live channel.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import * as S from "../candidate/inter-session-support.mjs";
import { watchCards, firstNumericBody } from "./wire.mjs";
import { verifyArtifacts, deliveryEvidence, crossoverCoverage } from "./evidence.mjs";
const arm = process.env.ARM;
const count = Number(process.env.N ?? 7);
assert(["vds", "worker", "pro", "neon"].includes(arm));
assert.equal(process.env.ISC_FEISHU_MODE, "mock");
assert(!process.env.ISC_ALLOW_LIVE_FEISHU);
assert(Number.isInteger(count) && count > 0 && count <= 100);
const helper = verifyArtifacts(process.env.VLAB_CANDIDATE_RUNTIME, process.env.TTFT_INPUTS);
const { answer, displayParts, checkHistory, matchedCard, qualityTurns, shortTurn } = await import(
  helper
);
assert(["0", "1"].includes(process.env.TTFT_REQUIRE_BATCH));
const requireBatch = process.env.TTFT_REQUIRE_BATCH === "1";
let batchedAnswers = 0;
const loaded = process.env.TTFT_LOAD === "1";
if (loaded) assert(arm === "vds" && process.env.QUALITY === "0" && count >= 2 && count <= 5);
const harness = arm === "vds" ? "vds" : "worker";
const order = process.env.TTFT_ORDER;
const crossover = order ? crossoverCoverage() : undefined;
let state;
if (order !== undefined) {
  assert(!loaded && (arm === "worker" || arm === "vds") && process.env.QUALITY === "0");
  assert(order.length === count && /^[AB]+$/.test(order));
  const data = process.env.VLAB_CANDIDATE_DATA;
  const id = process.env.VLAB_CANDIDATE_ID;
  assert(id && /^[a-zA-Z0-9_-]+$/.test(id));
  assert.equal(data, "/srv/vlab-production-mirror/labs/candidate-tests/runs/" + id + "/data");
  assert.equal(fs.realpathSync(data), data);
  state = path.join(data, "provider-turn");
  fs.writeFileSync(state, "A-boot", { flag: "wx" });
}
function setTurnTag(tag) {
  const tmp = state + ".staging";
  fs.writeFileSync(tmp, tag, { flag: "wx" });
  fs.renameSync(tmp, state);
}
const c = await S.prepareCandidate({ harness, plugin: "absent", workspace: false, maxWorkers: 1 });
const emit = (x) => console.log(JSON.stringify(x));
c.patchedBridge = false;
const countBatches = watchCards(c.fake);
let passed = 0;
const model =
  arm === "pro"
    ? "deepseek/deepseek-v4-pro"
    : arm === "neon"
      ? (await import("../../scripts/gemini-neon-alias.mjs")).REF
      : c.model;
const root = c.data;
const pluginDir = path.join(c.stateDir, "extensions/v-antigravity");
let phase = "prepare";
async function configure(cfg) {
  if (loaded) {
    cfg.session ??= {};
    cfg.session.maintenance = {
      ...cfg.session.maintenance,
      mode: "enforce",
      maxEntries: 6000,
      pruneAfter: "14d",
    };
  }
  cfg.browser = { enabled: false };
  cfg.cron = { enabled: false };
  cfg.agents.defaults.heartbeat = { every: "0m" };
  if (arm === "neon") {
    const { plan } = await import("../../scripts/gemini-neon-alias.mjs");
    cfg.plugins.load.paths = cfg.plugins.load.paths.filter(
      (p) => path.basename(p) !== "v-antigravity" && fs.existsSync(path.resolve(c.stateDir, p)),
    );
    for (const s of plan(cfg, {
      pluginDir,
      agyBin: "/opt/agy-lab/bin/agy",
      agyHome: "/var/lib/agy-lab/home",
    }).sets) {
      const keys = s.path.split("."),
        last = keys.pop();
      const obj = keys.reduce((o, k) => (o[k] ??= {}), cfg);
      obj[last] = last === "models" ? { ...obj[last], ...s.value } : s.value;
    }
    cfg.plugins.entries["v-antigravity"].config.runRoot = path.join(root, "neon-runs");
    if (cfg.plugins.entries.codex) cfg.plugins.entries.codex.enabled = false;
  }
  const a = cfg.agents.entries?.makaron;
  if (arm === "pro") {
    const models = cfg.models.providers.deepseek.models,
      pro = model.split("/")[1];
    if (!models.some((m) => m.id === pro)) {
      const flash = models.find((m) => m.id === "deepseek-flash");
      assert(flash);
      models.push({ ...structuredClone(flash), id: pro, name: pro });
    }
    if (a) {
      a.models ??= {};
      const selected = structuredClone(
        a.models[model] ?? cfg.agents.defaults.models?.[model] ?? {},
      );
      a.models[model] = { ...selected, agentRuntime: { id: S.RUNTIME_OF.worker } };
    }
  }
  const allow = cfg.agents.defaults.modelPolicy?.allow;
  if (Array.isArray(allow) && !allow.includes(model)) allow.push(model);
  if (a) a.model = { primary: model, fallbacks: [] };
}
try {
  assert.equal(c.platformMode, "mock");
  assert(c.fake.url.startsWith("https://127.0.0.1:"));
  assert(c.feishu.connectionMode === "webhook" && c.feishu.webhookHost === "127.0.0.1");
  const worker = c.config.plugins.entries["vlab-agent-worker-isolation"].config.workerConfigPath;
  const a = c.config.agents.entries.makaron;
  assert(a.workspace.startsWith(root + "/") && worker.startsWith(root + "/"));
  if (arm === "neon")
    fs.cpSync(path.resolve("apps/v-antigravity/plugin"), pluginDir, { recursive: true });
  for (const [out, cfg] of [
    [c.configPath, c.config],
    [worker, JSON.parse(fs.readFileSync(worker))],
  ]) {
    await configure(cfg);
    fs.writeFileSync(out, JSON.stringify(cfg), { mode: 0o600 });
  }
  fs.mkdirSync(a.workspace, { recursive: true });
  fs.writeFileSync(path.join(a.workspace, "IDENTITY.md"), "Name: V\n");
  fs.writeFileSync(
    path.join(a.workspace, "BOOTSTRAP.md"),
    "本测试环境已完成初始化。请直接回答，不询问身份。\n",
  );
  phase = "start";
  const ready = await c.start({
    timeoutMs: 260000,
    ...(loaded ? { extraEnv: { OPENCLAW_DB91_MAINTENANCE_ENABLE: "1" } } : {}),
  });
  phase = "route";
  assert((await c.ensureSession(S.dmKey(), { model })).ok);
  const mathTasks = Array.from({ length: count }, (_, i) => shortTurn(i));
  const code = randomBytes(5).toString("hex").toUpperCase();
  const suite = process.env.QUALITY === "1";
  const tasks = !suite
    ? mathTasks
    : arm === "neon"
      ? [
          ...mathTasks,
          {
            task: "remember",
            text:
              "本轮批次代号是" + code + "，限本次会话使用。只回复“记住了”，不用工具，不写文件。",
            want: "记住了",
          },
          { task: "recall", text: "批次代号是什么？只回复代号，不用工具。", want: code },
        ]
      : [...mathTasks, ...qualityTurns(a.workspace, harness)];
  emit({ arm, phase: "ready", readyMs: ready.readyMs, count: tasks.length });
  for (const [i, item] of tasks.entries()) {
    if (loaded && i > 0) {
      phase = "seed";
      const { seed, cool } = await import("./fixture.mjs");
      const till = Date.now() + 65000;
      if (i === 1) {
        await S.sleep(2500);
        emit({ phase: "seed", ...(await seed(c)) });
      }
      // The real permit expires after 60s. Do not bypass or shorten it.
      await S.sleep(Math.max(0, till - Date.now()));
      cool(c);
    }
    const tag = order && order[i] + i;
    if (state) setTurnTag(tag);
    const mark = c.mark(),
      before = c.fake.snapshots.length,
      prior = countBatches();
    phase = "turn-" + i;
    const { at, messageId } = await c.dm(item.text);
    const tagged = (name) =>
      c.lines.slice(mark).flatMap(({ line }) => {
        const j = line.indexOf("[" + name + "] ");
        if (j < 0) return [];
        try {
          return [JSON.parse(line.slice(line.indexOf("{", j), line.lastIndexOf("}") + 1))];
        } catch {
          return [];
        }
      });
    const receipt = () => tagged("firsttext-e2e.1").find((x) => x.inboundMessageId === messageId);
    const r = await S.until(receipt, { timeoutMs: 160000, intervalMs: 65, label: "answer" });
    // Keep the chosen implementation active, but stop profiling before any
    // verification RPC can dispatch additional work on the same Gateway.
    if (state) setTurnTag(tag[0] + "-idle");
    const head = tagged("run-start-phases.1").find((z) => z.runId === r.runId),
      steps = Object.fromEntries(head?.steps ?? []);
    const t = Object.fromEntries(
      Object.entries(r)
        .filter(([k, v]) => k.endsWith("AtMs") && typeof v === "number")
        .map(([k, v]) => [k.slice(0, -4), v - at]),
    );
    const end = c.fake.snapshots.length;
    const snaps = c.fake.snapshots.slice(before, end);
    const batches = countBatches() - prior;
    const card = matchedCard(snaps, S.DM_CHAT, item.want);
    const finalCards = c.fake
      .list(S.DM_CHAT)
      .filter((m) => snaps.some((s) => s.message.message_id === m.message_id));
    const final = matchedCard(
      finalCards.map((message) => ({ message })),
      S.DM_CHAT,
      item.want,
    );
    const answerBatches = final ? countBatches(final.message.message_id, before, end) : 0;
    let metrics;
    if (state) {
      // The driver buffers results for 100 ms. Its original call timestamps
      // determine membership, even for logs flushed after the receipt.
      await S.sleep(140);
      metrics = crossover.record(tag, tagged("ttft-cross.1"), at, r.endAtMs);
    }
    const { messages } = await c.rpc("chat.history", { sessionKey: S.dmKey(), limit: 24 });
    const h = checkHistory(messages, { ...item, messageId, at });
    const expected = arm === "neon" ? "antigravity-cli" : S.RUNTIME_OF[harness];
    const correctModel = r.model === model.split("/").at(-1) && r.agentRuntime === expected;
    const numeric = item.task === "arithmetic";
    const body = numeric
      ? firstNumericBody(snaps, final?.message, item.want, (message) =>
          displayParts(message).map(answer),
        )
      : undefined;
    const bodyAt = Number.isFinite(body) ? body - at : undefined;
    const { timing, delivered } = deliveryEvidence({
      card,
      final,
      cards: finalCards.length,
      numeric,
      t,
      bodyAt,
    });
    const ok = Boolean(correctModel && delivered && h.hasUser && h.right && h.toolOk);
    if (numeric && ok && answerBatches > 0) batchedAnswers++;
    if (loaded) {
      await S.sleep(1500);
      const plans = tagged("feishu-load-probe.1").map(({ start, ms, mode, plans }) => ({
        start: start - at,
        ms,
        mode,
        plans,
      }));
      emit({ phase: "load", turn: i, plans });
      if (i > 0) {
        assert.equal(plans.length, 1, "expected a single natural maintenance pass");
        const [plan] = plans;
        assert(
          plan.start >= 0 && plan.ms >= 0 && plan.start + plan.ms <= t.runStart,
          "maintenance did not precede model execution",
        );
        assert.equal(plan.plans, 0, "unexpected archive in protected fixture");
      }
      assert(
        !c.lines
          .slice(mark)
          .some(({ line }) => line.includes("automatic session maintenance failed")),
      );
    }
    emit({
      i,
      arm,
      tag,
      metrics,
      task: item.task,
      t,
      ok,
      route: correctModel,
      runtime: r.agentRuntime,
      card: Boolean(card),
      durable: h.right,
      tool: h.toolOk,
      final: Boolean(final),
      cards: finalCards.length,
      timing,
      bodyAt,
      shownAt: card?.at - at,
      mismatch: h.mismatch,
      batches,
      answerBatches,
      harnessTools: steps["codex-tools"],
      history: steps["codex-context"],
      ws: steps["reply.ensure_workspace"],
    });
    if (ok) passed++;
    if (!correctModel || (!r.firstAnswerPushAtMs && (!final || item.task === "arithmetic"))) {
      process.exitCode = 1;
      break;
    }
    await S.sleep(280);
  }
  const comparison = crossover?.summary();
  const exercised = (!requireBatch || batchedAnswers > 0) && comparison?.complete !== false;
  emit({
    phase: "done",
    batches: countBatches(),
    requireBatch,
    batchedAnswers,
    comparison,
    exercised,
    unimplemented: c.fake.unimplemented.length,
    passed,
    total: tasks.length,
  });
  if (!exercised || passed !== tasks.length || c.fake.unimplemented.length) process.exitCode = 1;
} catch (e) {
  emit({
    phase,
    error: e.name,
    code: e.code,
    loc: e.stack
      ?.split("\n")
      .slice(1, 4)
      .map((l) => l.match(/[\w.-]+\.mjs:\d+:\d+/)?.[0] ?? "local"),
  });
  process.exitCode = 1;
} finally {
  await c.stop();
  await c.cleanup();
}

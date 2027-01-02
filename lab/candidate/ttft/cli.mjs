// Additional real CLI transports. Only the local Feishu endpoint receives messages.
// Do not import or copy an OAuth store. Run under VLab's existing CLI account.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import * as S from "../inter-session-support.mjs";
import { plan, REF } from "../../../scripts/gemini-neon-alias.mjs";
import { checkHistory, matchedCard, shortTurn } from "./checks.mjs";
import { record } from "./burst.mjs";
import { addHistory } from "./history.mjs";

assert.equal(process.env.ISC_FEISHU_MODE, "mock");
const arm = process.env.ARM;
assert(["vcc", "neon"].includes(arm));
const model = arm === "vcc" ? S.HARNESS_MODELS.vcc : REF;
const emit = (t) => console.log(JSON.stringify(t));
const c = await S.prepareCandidate({
  harness: arm === "vcc" ? "vcc" : "worker",
  plugin: "absent",
  workspace: false,
  maxWorkers: 1,
});
c.patchedBridge = false;
const pluginDir = path.join(c.stateDir, "extensions/v-antigravity");
const ref = path.join(c.data, "neon-runs");
function configure(cfg) {
  if (arm === "neon") {
    cfg.plugins.load.paths = cfg.plugins.load.paths.filter(
      (p) => path.basename(p) !== "v-antigravity" && fs.existsSync(path.resolve(c.stateDir, p)),
    );
    for (const s of plan(cfg, {
      pluginDir,
      agyBin: "/opt/agy-lab/bin/agy",
      agyHome: "/var/lib/agy-lab/home",
    }).sets) {
      const keys = s.path.split(".");
      const last = keys.pop();
      const o = keys.reduce((x, k) => (x[k] ??= {}), cfg);
      o[last] = last === "models" ? { ...o[last], ...s.value } : s.value;
    }
    cfg.plugins.entries["v-antigravity"].config.runRoot = ref;
  }
  if (cfg.plugins.entries.codex) cfg.plugins.entries.codex.enabled = false;
  cfg.cron = { enabled: false };
  cfg.browser = { enabled: false };
  cfg.agents.defaults.heartbeat = { every: "0m" };
  const a = cfg.agents.entries.makaron;
  a.model = { primary: model, fallbacks: [] };
  if (arm === "vcc")
    a.models[model] = {
      ...a.models[model],
      agentRuntime: { id: "claude-cli" },
      params: { ...a.models[model]?.params, thinking: "high" },
    };
  const allow = cfg.agents.defaults.modelPolicy?.allow;
  if (Array.isArray(allow) && !allow.includes(model)) allow.push(model);
}
try {
  if (arm === "vcc") {
    const status = spawnSync("claude", ["auth", "status", "--json"], {
      env: c.env,
      encoding: "utf8",
      timeout: 5000,
    });
    assert(
      status.status === 0 && JSON.parse(status.stdout).loggedIn === true,
      "VLab CLI session unavailable",
    );
  }
  const choose =
    process.env.CROSSOVER === "1" ? (await import("./paired-history.mjs")).crossover(c) : null;
  const cold = process.env.TTFT_CLI_MEMORY === "1";
  if (cold) {
    assert(
      arm === "neon" &&
        !choose &&
        process.env.SEED_EVENTS === "24000" &&
        process.env.COLD_HINT === "1",
    );
    assert.equal(process.env.FLUSH_STATE, "unmarked");
    const { enableFixtureMemory } = await import("./fixture-memory.mjs");
    enableFixtureMemory(c);
  }
  if (arm === "neon")
    fs.cpSync(path.resolve("apps/v-antigravity/plugin"), pluginDir, { recursive: true });
  const w = c.config.plugins.entries["vlab-agent-worker-isolation"].config.workerConfigPath;
  const wc = JSON.parse(fs.readFileSync(w, "utf8"));
  for (const [cfg, file] of [
    [wc, w],
    [c.config, c.configPath],
  ]) {
    configure(cfg);
    fs.writeFileSync(file, JSON.stringify(cfg), { mode: 0o600 });
  }
  const agent = c.config.agents.entries.makaron;
  assert(agent.workspace.startsWith(c.data + "/"));
  fs.mkdirSync(agent.workspace, { recursive: true });
  fs.writeFileSync(path.join(agent.workspace, "IDENTITY.md"), "Name: V\n");
  fs.writeFileSync(
    path.join(agent.workspace, "BOOTSTRAP.md"),
    "本测试环境已完成初始化。请直接回答，不询问身份。\n",
  );
  const ready = await c.start({ timeoutMs: 180000 });
  emit({
    arm,
    model,
    configuredEffort: agent.models[model]?.params?.thinking,
    readyMs: ready.readyMs,
  });
  const setup = await c.ensureSession(S.dmKey(), { model });
  if (!setup.ok)
    emit({
      phase: "session",
      issue: ["not allowed", "unknown model", "unavailable", "invalid", "failed", "timeout"].filter(
        (k) => setup.error?.toLowerCase().includes(k),
      ),
    });
  assert(setup.ok);
  const code = randomBytes(5).toString("hex").toUpperCase();
  const tasks =
    choose || cold
      ? Array.from({ length: cold ? 9 : 17 }, (_, i) => shortTurn(i))
      : [
          shortTurn(0),
          {
            task: "remember",
            text:
              "临时批次代号是 " +
              code +
              "。限本次对话使用，不写文件、不调用工具，只回复“记住了”这三个字。",
            want: "记住了",
          },
          shortTurn(1),
          shortTurn(2),
          {
            task: "recall",
            text: "刚才的临时批次代号是什么？原样回复代号，不调用工具。",
            want: code,
          },
          shortTurn(3),
        ];
  let passed = 0;
  for (const [i, test] of tasks.entries()) {
    if (i === 1 && process.env.SEED_EVENTS) {
      assert(arm === "neon" && (choose || cold));
      emit({ seed: addHistory(c, S.dmKey(), Number(process.env.SEED_EVENTS)) });
      await S.sleep(3500);
    }
    if (cold && i > 0) {
      const { evictSyntheticPages } = await import("./cold.mjs");
      emit({ beforeRound: i, residency: evictSyntheticPages(c) });
    }
    const sequence = process.env.ORDER === "BAAB" ? "BAABABBA" : "ABBABAAB";
    const variant = choose ? (i ? sequence[(i - 1) % 8] : "B") : undefined;
    choose?.(variant);
    const snap = c.fake.snapshots.length,
      mark = c.mark();
    const { at, messageId } = await c.dm(test.text);
    const get = (tag) => record(c.lines.slice(mark), tag);
    const find = () => get("firsttext-e2e.1").find((x) => x.inboundMessageId === messageId);
    await S.until(find, { timeoutMs: 150000, intervalMs: 100, label: "reply" });
    await S.sleep(150);
    const r = find(),
      h = get("run-start-phases.1").find((t) => t.runId === r.runId);
    const timeline = Object.fromEntries(
      Object.entries(r)
        .filter(([k, v]) => k.endsWith("AtMs") && typeof v === "number")
        .map(([k, v]) => [k, v - at]),
    );
    const match = matchedCard(c.fake.snapshots.slice(snap), S.DM_CHAT, test.want);
    const { messages } = await c.rpc("chat.history", { sessionKey: S.dmKey(), limit: 12 });
    const proof = checkHistory(messages, { ...test, messageId, at });
    const good =
      Boolean(match) &&
      proof.right &&
      proof.toolOk &&
      r.model === model.split("/")[1] &&
      r.agentRuntime === (arm === "neon" ? "antigravity-cli" : "claude-cli") &&
      r.firstAnswerTokenAtMs >= r.receivedAtMs;
    if (cold) {
      const decisions = get("memory-flush-deferred.1").filter((x) => x.phase === "deferred");
      const [first] = decisions;
      emit({
        round: i,
        sizeDeferred: decisions.length,
        memoryPolicy: first && {
          tokens: first.tokens,
          threshold: first.threshold,
          idleMs: first.idleMs,
        },
        history: get("codex-bounded-history.1"),
      });
      assert(
        decisions.length <= 1 &&
          decisions.every((x) => x.trigger === "transcript_bytes" && x.idleMs === 120000),
      );
    }
    const receipts = get("ttft-arm");
    if (choose) assert(receipts.length > 0 && receipts.every((x) => x.arm === variant));
    const detail = c.lines
      .slice(mark)
      .find((x) => x.line.includes("[v-antigravity] turn timing:"))?.line;
    const cli = detail
      ? Object.fromEntries(
          Array.from(detail.matchAll(/([a-zA-Z>-]+)=(\d+)\b/gu), (m) => [m[1], Number(m[2])]),
        )
      : undefined;
    emit({
      i,
      variant,
      receipts,
      cli,
      task: test.task,
      good,
      model: r.model,
      runtime: r.agentRuntime,
      ...proof,
      visible: match?.at - at,
      timeline,
      head: h?.steps,
      lag: h?.lagOver50Ms,
    });
    if (good) passed++;
    if (!match && !proof.right && i === 0) break;
    await S.sleep(600);
  }
  emit({ passed, total: tasks.length });
  assert.equal(passed, tasks.length);
} catch (e) {
  const lines = c.lines.map((x) => x.line).join("\n");
  const issues = [
    "permission denied",
    "not authenticated",
    "login required",
    "invalid config",
    "invalid grant",
    "not logged in",
    "quota",
    "not found",
    "not supported",
    "ENOENT",
    "expired",
    "refused",
    "failed to load",
    "missing api key",
    "rate limit",
    "unknown model",
  ].filter((k) => lines.toLowerCase().includes(k.toLowerCase()));
  emit({ error: e.name, code: e.code, at: e.stack?.match(/cli[.]mjs:[0-9:]+/u)?.[0], issues });
  process.exitCode = 1;
} finally {
  await c.stop();
  await c.cleanup();
}

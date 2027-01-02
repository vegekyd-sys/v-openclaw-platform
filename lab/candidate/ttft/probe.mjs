import * as S from "../inter-session-support.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { observeDeepSeek } from "./timing.mjs";
import {
  matchedCard,
  checkHistory,
  qualityTurns,
  shortTurn,
  answer,
  displayParts,
} from "./checks.mjs";
const quality = process.env.SCENARIO === "quality";
const { ARM = "vds", COUNT = "5" } = process.env;
assert(["vds", "worker"].includes(ARM));
assert(Number.isInteger(+COUNT) && +COUNT > 0 && +COUNT <= 100);
assert(!process.env.PROMPT_REPS || (+process.env.PROMPT_REPS <= 40 && !quality));
assert.equal(process.env.ISC_FEISHU_MODE, "mock");
const emit = (x) => console.log(JSON.stringify(x));
const c = await S.prepareCandidate({
  harness: ARM,
  plugin: "absent",
  workspace: false,
  maxWorkers: 1,
});
c.patchedBridge = false;
const a = c.config.agents.entries.makaron;
const profile = process.env.TTFT_CPU === "1";
const marker = path.join(process.env.VLAB_CANDIDATE_DATA, "ttft-cpu-stop");
let captured, assignRequest, choose;
const completions = new WeakMap();
const direct = process.env.DIRECT === "1";
const pro = process.env.TEST_MODEL;
if (pro) {
  assert.equal(pro, "deepseek-v4-pro");
  assert.equal(ARM, "worker");
  assert.equal(process.env.SCENARIO, "burst");
  assert(!direct && (process.env.CROSSOVER === "1" || process.env.TTFT_FIXTURE_MEMORY === "1"));
  c.model = "deepseek/" + pro;
}
if (direct) {
  assert.equal(process.env.SCENARIO, "burst");
  for (const item of [
    "PROMPT_REPS",
    "CROSSOVER",
    "TTFT_CPU",
    "PAIR_HISTORY",
    "SQL_TIMING",
    "TTFT_WAITS",
    "NATIVE_ROWS",
  ])
    assert(!process.env[item]);
}
const proxy = direct
  ? { calls: [], direct: true, close() {} }
  : await observeDeepSeek({
      onText(text, t) {
        completions.set(t, (completions.get(t) ?? "") + text);
      },
      onRequest(body, t) {
        assignRequest?.(body, t);
        if (profile) fs.writeFileSync(marker, "");
        if (
          process.env.PROMPT_REPS ||
          ["length", "prefix", "scale", "catalog"].includes(process.env.SCENARIO)
        )
          captured = { body, route: t.route };
      },
    });
const write = (file, j) => fs.writeFileSync(file, JSON.stringify(j), { mode: 0o600 });
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
try {
  let native, pair;
  if (process.env.TTFT_PAIR) {
    assert(process.env.TTFT_REGRESSION === "1" && !direct && process.env.SCENARIO === "burst");
    const { matchedInputs } = await import("./paired-inputs.mjs");
    pair = matchedInputs(process.env.TTFT_PAIR);
  }
  if (process.env.NATIVE_ROWS) {
    assert(!direct);
    const { installNativeHistory } = await import("./native-history.mjs");
    native = installNativeHistory(c, Number(process.env.NATIVE_ROWS), pair);
  }
  if (process.env.CROSSOVER === "1") {
    assert.equal(process.env.SCENARIO, "burst");
    const { crossover } = await import("./paired-history.mjs");
    choose = crossover(c);
  }
  if (process.env.PAIR_HISTORY === "1") {
    const { pairHistory } = await import("./paired-history.mjs");
    pairHistory(c);
  }
  if (process.env.TTFT_IMPORT_PROBE) {
    assert(["noop", "module"].includes(process.env.TTFT_IMPORT_PROBE));
    assert(
      ARM === "vds" &&
        !direct &&
        !profile &&
        !quality &&
        !choose &&
        !native &&
        c.fake &&
        c.platformMode === "mock",
    );
    c.env.NODE_OPTIONS +=
      " --require=" +
      (await import("node:url")).fileURLToPath(new URL("./import-probe.cjs", import.meta.url));
  }
  if (process.env.TTFT_WAITS === "1")
    c.env.NODE_OPTIONS +=
      " --require=" +
      (await import("node:url")).fileURLToPath(new URL("./waits.cjs", import.meta.url));
  if (profile)
    c.env.NODE_OPTIONS +=
      " --require=" +
      (await import("node:url")).fileURLToPath(new URL("./profile.cjs", import.meta.url));
  if (process.env.SQL_TIMING === "1") {
    const { fileURLToPath } = await import("node:url");
    c.env.NODE_OPTIONS +=
      " --require=" + fileURLToPath(new URL("./sql-observer.cjs", import.meta.url));
  }
  const w = c.config.plugins.entries["vlab-agent-worker-isolation"].config.workerConfigPath;
  const wc = read(w);
  const workspace = a.workspace;
  fs.mkdirSync(workspace, { recursive: true });
  fs.writeFileSync(path.join(workspace, "IDENTITY.md"), "Name: V\n");
  fs.writeFileSync(
    path.join(workspace, "BOOTSTRAP.md"),
    "本测试环境已完成初始化。请直接回答，不询问身份。\n",
  );
  if (process.env.TTFT_FIXTURE_MEMORY === "1") {
    assert.equal(process.env.SCENARIO, "burst");
    assert(!choose && !quality && !profile);
    if (process.env.TTFT_REGRESSION === "1") assert(!direct);
    const { enableFixtureMemory } = await import("./fixture-memory.mjs");
    enableFixtureMemory(c);
  }
  const hs = path.join(a.agentDir, "codex-home/config.toml");
  if (ARM === "vds") {
    const text = fs.readFileSync(hs, "utf8");
    assert(text.includes("https://api.deepseek.com/v1"));
    if (!direct) fs.writeFileSync(hs, text.replace("https://api.deepseek.com/v1", proxy.url));
  }
  for (const cfg of [c.config, wc]) {
    if (process.env.TTFT_FOLLOWER === "worker") {
      assert(ARM === "vds" && c.fake && c.platformMode === "mock" && !pro && !direct);
      const model = S.HARNESS_MODELS.worker;
      const allow = cfg.agents.defaults.modelPolicy?.allow;
      if (Array.isArray(allow) && !allow.includes(model)) allow.push(model);
      const agent = cfg.agents.entries.makaron;
      agent.models ??= {};
      const base = agent.models[model] ?? cfg.agents.defaults.models?.[model] ?? {};
      agent.models[model] = { ...structuredClone(base), agentRuntime: { id: S.RUNTIME_OF.worker } };
    }
    if (pro) {
      const models = cfg.models.providers.deepseek.models;
      if (!models.some((m) => m.id === pro)) {
        const flash = models.find((m) => m.id === "deepseek-flash");
        assert(flash);
        models.push({ ...structuredClone(flash), id: pro, name: pro });
      }
      const allow = cfg.agents.defaults.modelPolicy?.allow;
      if (Array.isArray(allow) && !allow.includes(c.model)) allow.push(c.model);
      const agent = cfg.agents.entries?.makaron;
      if (agent) {
        agent.model = { primary: c.model, fallbacks: [] };
        agent.models ??= {};
        const selected = structuredClone(
          agent.models[c.model] ?? cfg.agents.defaults.models?.[c.model] ?? {},
        );
        agent.models[c.model] = { ...selected, agentRuntime: { id: "vlab-worker" } };
      }
    }
    if (!direct) cfg.models.providers.deepseek.baseUrl = proxy.url;
    else if (ARM === "worker")
      assert.match(
        cfg.models.providers.deepseek.baseUrl,
        /^https:\/\/api[.]deepseek[.]com(\/v1)?\/?$/u,
      );
    cfg.browser = { enabled: false };
    cfg.cron = { enabled: false };
    cfg.agents.defaults.heartbeat = { every: "0m" };
  }
  write(c.configPath, c.config);
  write(w, wc);
  emit({
    arm: ARM,
    direct,
    effort: a.models[c.model].params?.thinking,
    default: c.config.agents.defaults.thinkingDefault,
    ready: await c.start({ timeoutMs: 240000 }),
  });
  if (process.env.TTFT_IMPORT_PROBE) {
    const data = process.env.VLAB_CANDIDATE_DATA;
    const start = Date.now();
    fs.writeFileSync(path.join(data, "ttft-import-start"), "1", { flag: "wx" });
    await S.sleep(5000);
    const { finished, ...info } = JSON.parse(
      fs.readFileSync(path.join(data, "ttft-import-finished"), "utf8"),
    );
    emit({
      phase: "preload",
      ...info,
      settledMs: finished - start,
      elapsedMs: Date.now() - start,
      callsBeforeMessage: proxy.calls.length,
    });
    assert.equal(info.mode, process.env.TTFT_IMPORT_PROBE);
    assert(info.ok && finished - start >= 0 && finished - start <= 5000);
    assert.equal(proxy.calls.length, 0);
  }
  if (process.env.SCENARIO === "burst") {
    const { runBurst } = await import("./burst.mjs");
    await runBurst({
      c,
      proxy,
      native,
      pair,
      completions,
      emit,
      choose,
      onRequest: (f) => {
        assignRequest = f;
      },
    });
  } else {
    assert.ok((await c.ensureSession(S.dmKey(), {})).ok);
    const tests = quality
      ? qualityTurns(workspace, ARM)
      : Array.from({ length: Number(COUNT) }, (_, i) => shortTurn(i));
    let passed = 0;
    for (const [i, test] of tests.entries()) {
      if (i === 1 && process.env.SEED_EVENTS) {
        const { addHistory } = await import("./history.mjs");
        emit({ seed: addHistory(c, S.dmKey(), Number(process.env.SEED_EVENTS)) });
      }
      if (profile) fs.rmSync(marker, { force: true });
      const mark = c.mark(),
        offset = proxy.calls.length,
        snap = c.fake.snapshots.length;
      const { want } = test;
      const { at, messageId } = await c.dm(test.text);
      const get = (tag) =>
        c.lines.slice(mark).flatMap(({ line }) => {
          const k = line.indexOf("[" + tag + "] ");
          if (k === -1) return [];
          try {
            return [JSON.parse(line.slice(line.indexOf("{", k), line.lastIndexOf("}") + 1))];
          } catch {
            return [];
          }
        });
      const rec = () => get("firsttext-e2e.1").find((r) => r.inboundMessageId === messageId);
      await S.until(rec, { timeoutMs: 90000, intervalMs: 50, label: "reply" });
      await S.sleep(100);
      const r = rec(),
        h = get("run-start-phases.1").find((x) => x.runId === r.runId);
      const timeline = Object.fromEntries(
        Object.entries(r)
          .filter(([k, v]) => k.endsWith("AtMs") && typeof v === "number")
          .map(([k, v]) => [k, v - at]),
      );
      const snaps = c.fake.snapshots.slice(snap);
      const match = matchedCard(snaps, S.DM_CHAT, want);
      const { messages } = await c.rpc("chat.history", { sessionKey: S.dmKey(), limit: 16 });
      const proof = checkHistory(messages, { ...test, messageId, at });
      const batch = proxy.calls.slice(offset);
      const calls = batch.map((x) =>
        Object.fromEntries(
          Object.entries(x).map(([k, v]) => [k, k.endsWith("At") || k === "at" ? v - at : v]),
        ),
      );
      const streamOk = answer(completions.get(batch.at(-1))) === want;
      const good =
        Boolean(match) &&
        r.model === c.model.split("/")[1] &&
        proof.right &&
        proof.toolOk &&
        batch.length > 0 &&
        batch.every(
          (x) => x.status === 200 && x.model === "deepseek-flash" && x.effort === "high",
        ) &&
        batch.at(-1)?.textAt > at &&
        (!test.tool || batch.some((x) => x.toolAt)) &&
        streamOk;
      const miss = good
        ? undefined
        : {
            display: snaps
              .map((t) => displayParts(t.message).map((y) => [y.length, answer(y) === want]))
              .slice(-4),
            streamLength: completions.get(batch.at(-1))?.length,
          };
      const pairs = get("ttft-pair");
      if (
        process.env.PAIR_HISTORY === "1" &&
        i > 0 &&
        (!pairs.length || pairs.some((p) => !p.equal))
      )
        throw Error("paired comparison required");
      emit({
        i,
        pairs,
        task: test.task,
        model: r.model,
        runtime: r.agentRuntime,
        good,
        streamOk,
        ...proof,
        visible: match?.at - at,
        miss,
        timeline,
        calls,
        head: h?.steps,
        lag: h?.lagOver50Ms,
        bounded: get("codex-bounded-history.1"),
        sql: get("ttft-sql"),
        cpu: get("ttft-cpu"),
      });
      if (good) passed++;
      await S.sleep(300);
    }
    emit({ passed, total: tests.length });
    if (passed !== tests.length) process.exitCode = 1;
    if (process.env.SCENARIO === "full") {
      assert.equal(tests.length, 1);
      await c.stop();
      const { fullProfile } =
        process.env.FLUSH_FIXTURE === "1"
          ? await import("./preflight-state.mjs")
          : await import("./full.mjs");
      await fullProfile(c, S.dmKey(), Number(process.env.SEED_EVENTS), emit);
    }
    if (process.env.SCENARIO === "catalog") {
      await c.stop();
      const { compareCatalog } = await import("./catalog.mjs");
      await compareCatalog({ ...captured, key: c.env.DEEPSEEK_API_KEY, emit });
    }
    if (process.env.SCENARIO === "prefix") {
      await c.stop();
      const { comparePrefix } = await import("./prefix.mjs");
      await comparePrefix({ ...captured, key: c.env.DEEPSEEK_API_KEY, emit });
    }
    if (["scale", "length"].includes(process.env.SCENARIO)) {
      assert.equal(ARM, "vds");
      await c.stop();
      const { compareLength } = await import("./length.mjs");
      await compareLength({ ...captured, key: c.env.DEEPSEEK_API_KEY, emit });
    }
    if (process.env.PROMPT_REPS) {
      await c.stop();
      const { comparePrompt } = await import("./prompt.mjs");
      await comparePrompt({
        ...captured,
        key: c.env.DEEPSEEK_API_KEY,
        repetitions: Number(process.env.PROMPT_REPS),
        emit,
      });
    }
  }
} catch (e) {
  emit({
    error: e.name,
    code: e.code,
    sqliteCode: e.errcode,
    category: [
      "locked",
      "busy",
      "database or disk is full",
      "constraint failed",
      "readonly",
      "no such table",
      "timed out",
    ].find((k) => e.message?.includes(k)),
    at: e.stack
      ?.split("\n")
      .find((x) =>
        /(idle|paired-inputs|burst|probe|history|paired-history|full|length|prompt|prefix|control|cold|catalog|native-history)[.]mjs:/u.test(
          x,
        ),
      )
      ?.match(
        /(?:idle|paired-inputs|burst|probe|history|paired-history|full|length|prompt|prefix|control|cold|catalog|native-history)[.]mjs:[0-9:]+/u,
      )?.[0],
    calls: proxy.calls.slice(-2),
  });
  process.exitCode = 1;
} finally {
  await c.stop();
  proxy.close();
  await c.cleanup();
}

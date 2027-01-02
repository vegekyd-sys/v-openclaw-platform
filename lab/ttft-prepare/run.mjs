// Real models, isolated Gateway and loopback Feishu only. Never open a live channel.
import { authorize } from "./authorized.mjs";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import * as S from "../candidate/inter-session-support.mjs";
import {
  answer,
  displayParts,
  checkHistory,
  matchedCard,
  qualityTurns,
  shortTurn,
} from "../../tmp/prepare/base/checks.mjs";
import { watchCards, classifyTiming, corroboratePush } from "../../tmp/prepare/base/wire.mjs";
import { NEW_REF as astraModel } from "../../scripts/gpt63-astra-alias.mjs";
import { firstVisibleBody, scenarioTurns, verifiedViewFile } from "./evidence.mjs";
import { contextTurns, delayCardDelivery } from "./context-fixture.mjs";
const arm = process.env.ARM;
const variant = process.env.TTFT_VARIANT;
const cross = process.env.CROSS_TEST === "1";
assert(!cross || arm === "astra");
assert(["A", "B", "C", "prep"].includes(variant));
const count = Number(process.env.N ?? 7);
assert(["vds", "worker", "pro", "neon", "astra"].includes(arm));
assert(
  !process.env.PRIORITY_SESSION || (arm === "astra" && /^[01]$/.test(process.env.PRIORITY_SESSION)),
);
assert.equal(process.env.ISC_FEISHU_MODE, "mock");
assert(!process.env.ISC_ALLOW_LIVE_FEISHU);
assert(Number.isInteger(count) && count > 0 && count <= 32);
const harness = arm === "vds" || arm === "astra" ? "vds" : "worker";
const c = await S.prepareCandidate({
  productionAsyncContext: true,
  harness,
  plugin: "absent",
  workspace: false,
  maxWorkers: 1,
});
const emit = (x) => console.log(JSON.stringify(x));
c.patchedBridge = false;
const countBatches = watchCards(c.fake);
let passed = 0;
const model =
  arm === "astra"
    ? astraModel
    : arm === "pro"
      ? "deepseek/deepseek-v4-pro"
      : arm === "neon"
        ? (await import("../../scripts/gemini-neon-alias.mjs")).REF
        : c.model;
const root = c.data;
const pluginDir = path.join(c.stateDir, "extensions/v-antigravity");
let phase = "prepare";
async function configure(cfg) {
  cfg.browser = { enabled: false };
  cfg.cron = { enabled: false };
  cfg.agents.defaults.heartbeat = { every: "0m" };
  if (arm === "neon" || cross) {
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
    if (!cross && cfg.plugins.entries.codex) cfg.plugins.entries.codex.enabled = false;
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
  if (arm === "astra") {
    const entry = a?.models?.[model] ?? cfg.agents.defaults.models?.[model];
    if (a) {
      a.models ??= {};
      a.models[model] = {
        ...entry,
        agentRuntime: { id: "codex" },
        params: { ...entry?.params, thinking: "high" },
      };
    }
    if (cfg.plugins.entries.codex) cfg.plugins.entries.codex.enabled = true;
  }
  if (arm === "neon" || arm === "astra") {
    cfg.agents.defaults.thinkingDefault = "high";
    if (a) a.thinkingDefault = "high";
  }
}
try {
  assert.equal(c.platformMode, "mock");
  if (arm === "astra" || arm === "vds") {
    const targets = process.env.ISC_CODEX_RUNTIME_FILES?.split(",") ?? [];
    const digests = process.env.TTFT_OVERLAY_CHECKS?.split(",") ?? [];
    assert.equal(targets.length, digests.length);
    for (const [i, target] of targets.entries()) {
      const prefix = "managed Codex overlay: " + path.basename(target) + " ";
      const lines = c.notes.filter((x) => x.startsWith(prefix));
      assert(lines.length);
      assert(/^[a-f0-9]{64}:[a-f0-9]{64}$/.test(digests[i]));
      for (const line of lines) assert.equal(line, prefix + digests[i].replace(":", " -> "));
    }
    emit({ phase: "overlay", count: targets.length });
  }
  assert(c.fake.url.startsWith("https://127.0.0.1:"));
  assert(c.feishu.connectionMode === "webhook" && c.feishu.webhookHost === "127.0.0.1");
  const worker = c.config.plugins.entries["vlab-agent-worker-isolation"].config.workerConfigPath;
  const a = c.config.agents.entries.makaron;
  assert(a.workspace.startsWith(root + "/") && worker.startsWith(root + "/"));
  if (arm === "neon" || cross) {
    fs.cpSync(path.resolve("apps/v-antigravity/plugin"), pluginDir, { recursive: true });
    if (variant !== "C") {
      for (const file of ["backend.js", "runtime.js"]) {
        fs.copyFileSync(path.resolve("tmp/prepare/base", file), path.join(pluginDir, file));
      }
    }
  }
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
  const context = process.env.CONTEXT_TEST === "1" ? contextTurns(a.workspace, root) : undefined;
  const delayed = process.env.SLOW_CARD === "1" ? delayCardDelivery(c) : undefined;
  const overlap = process.env.CARD_OVERLAP;
  let transport;
  if (overlap) {
    assert(arm === "neon" && variant === "C" && !delayed && !context && !cross);
    assert(overlap === "F" || overlap === "G");
    const { installCardDelays } = await import("./card-overlap-fixture.mjs");
    transport = installCardDelays(c, process.env.CARD_APPLY);
  }
  if (arm === "astra") {
    phase = "authorize";
    emit({ phase, grant: await authorize(c) });
  }
  phase = "start";
  const d = path.join(c.data, "turn-markers");
  fs.mkdirSync(d, { mode: 0o700 });
  if (context && arm === "neon") {
    fs.writeFileSync(
      path.join(d, "context-check"),
      JSON.stringify({
        initial: context[0].want,
        revised: context[3].want,
      }),
      { mode: 0o600, flag: "wx" },
    );
  }
  c.env.NODE_OPTIONS += " --require=" + path.resolve("lab/ttft-prepare/observe.cjs");
  const events = () =>
    fs.existsSync(d + "/events")
      ? fs
          .readFileSync(d + "/events", "utf8")
          .split("\n")
          .filter((l) => l.startsWith("{"))
          .flatMap((s) => {
            try {
              return [JSON.parse(s)];
            } catch {
              return [];
            }
          })
      : [];
  const rss = () => {
    try {
      return Number(
        fs.readFileSync("/proc/" + c.gateway.pid + "/status", "utf8").match(/VmRSS:\s+(\d+)/)?.[1],
      );
    } catch {
      return null;
    }
  };
  const ready = await c.start({
    timeoutMs: 260000,
  });
  phase = "route";
  assert((await c.ensureSession(S.dmKey(), { model })).ok);
  if (arm === "astra" && process.env.PRIORITY_SESSION)
    await c.rpc("sessions.patch", {
      key: S.dmKey(),
      agentId: S.AGENT,
      fastMode: process.env.PRIORITY_SESSION === "1",
    });
  const probe = cross ? await (await import("./peer.mjs")).peerProbe(c, events) : undefined;
  const obs = events().find((x) => x.event === "observer-ready");
  assert(obs && obs.frame, "no production frame");
  const rich =
    process.env.RICH_TEST === "1"
      ? (await import("./rich-fixture.mjs")).installRichFixture(c)
      : null;
  const mathTasks = Array.from({ length: count }, (_, i) =>
    shortTurn(i, Number(process.env.MATH_SET ?? 0)),
  );
  const code = randomBytes(5).toString("hex").toUpperCase();
  const standard =
    process.env.LITE === "1"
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
      : [
          ...mathTasks,
          ...qualityTurns(a.workspace, harness).map((q) =>
            arm === "neon" && q.tool
              ? {
                  ...q,
                  tool: "view_file",
                  text:
                    "只调用一次 view_file 工具读取此文件 " +
                    path.join(a.workspace, "ticket.txt") +
                    "。只回复文件里的仓单校验码，不加标点、说明或前缀。禁止调用其他工具。",
                }
              : q,
          ),
        ];
  if (rich)
    for (let j = 1; j < count; j++)
      standard[j] = {
        task: "rich",
        want: String(100000 + (randomBytes(4).readUInt32LE() % 900000)),
      };
  if (process.env.LONG_TEXT === "1") {
    const story =
      "清晨，雨停了，窗台上还挂着一排水珠。林师傅把一张旧纸铺在桌上，照着上面的尺寸，替街角的书店做一个新的木牌。第一刀落下去时，屋里只有小收音机的声音。隔壁卖馄饨的阿姨来借凳子，看了几眼，说这个字的右边好像窄了。他退后两步，拿铅笔又画了一遍。到了中午，店主推着自行车过来，车筐里放着一本教孩子认树的小书。他们坐在门口吃面，聊起路口那棵去年冬天倒下的梧桐。收拾完碗筷，师傅把木牌搬到院子里，在字的凹处刷上深绿色的漆。风把几片小叶子吹进院里，他用手指轻轻捡出来。傍晚，书店重新打开大门，两个小学生站在门外念新牌子上的字。店主把那本小书放在靠窗的桌上，翻到有梧桐树叶的那一页。";
    for (let j = 1; j < count; j++) {
      const want = j % 2 ? story : story.split("。").reverse().filter(Boolean).join("。") + "。";
      standard[j] = {
        task: "long",
        want,
        text: "逐字抄录下一行文字，只输出原文，不要前后缀，不用工具。\n" + want,
      };
    }
  }
  const tasks = scenarioTurns(standard, context, count);
  emit({
    arm,
    phase: "ready",
    readyMs: ready.readyMs,
    count: tasks.length,
    rssKb: rss(),
    observed: obs.frame,
    version: obs.node,
  });

  for (const [i, item] of tasks.entries()) {
    item.refresh?.();
    const delaysBefore = delayed?.length;
    const networkMark = transport?.mark();
    if (i === 1 && process.env.SEED_EVENTS) {
      phase = "seed";
      const { addHistory } = await import("../../tmp/prepare/base/history.mjs");
      const seed = addHistory(c, S.dmKey(), Number(process.env.SEED_EVENTS));
      emit({ phase, ...seed });
      await S.sleep(3500);
    }
    let residency;
    if (
      item.task === "arithmetic" &&
      i > 0 &&
      process.env.SEED_EVENTS &&
      process.env.COLD_HINT === "1"
    ) {
      const { evictSyntheticPages } = await import("../../tmp/prepare/base/cold.mjs");
      residency = evictSyntheticPages(c);
    }
    const proofPath = path.join(a.workspace, "ticket.txt");
    if (item.tool)
      fs.writeFileSync(
        d + "/verify",
        JSON.stringify({
          secretHash: createHash("sha256").update(item.secret).digest("hex"),
          pathHash: createHash("sha256").update(proofPath).digest("hex"),
        }),
        { flag: "wx" },
      );
    if (item.tool && arm === "neon") fs.utimesSync(proofPath, new Date(0), new Date());
    // The quoted input is an ordinary mock message with a snapshot.
    // Create it before counting replies, keeping the one-card check strict.
    const quotedInput = item.task === "rich" ? rich.prepare(S.DM_CHAT, item.want) : undefined;
    const initial = events().length;
    const mark = c.mark(),
      before = c.fake.snapshots.length,
      prior = countBatches();
    phase = "turn-" + i;
    const [{ at, messageId }, companion] = await Promise.all([
      quotedInput ? c.inject(quotedInput) : c.dm(item.text),
      item.task === "arithmetic" ? probe?.(i) : undefined,
    ]);
    const peer = companion && { ...companion, at: companion.at - at };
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
    const head = tagged("run-start-phases.1").find((z) => z.runId === r.runId),
      steps = Object.fromEntries(head?.steps ?? []);
    const t = Object.fromEntries(
      Object.entries(r)
        .filter(([k, v]) => k.endsWith("AtMs") && typeof v === "number")
        .map(([k, v]) => [k.slice(0, -4), v - at]),
    );
    const snaps = c.fake.snapshots.slice(before);
    const card = matchedCard(snaps, S.DM_CHAT, item.want);
    const finalCards = c.fake
      .list(S.DM_CHAT)
      .filter((m) => snaps.some((s) => s.message.message_id === m.message_id));
    const final = matchedCard(
      finalCards.map((message) => ({ message })),
      S.DM_CHAT,
      item.want,
    );
    const { messages } = await c.rpc("chat.history", { sessionKey: S.dmKey(), limit: 24 });
    const turn = {
      ...item,
      messageId,
      at,
      text: item.text ?? quotedInput?.post.content[0][0].text,
    };
    const h = checkHistory(messages, turn);
    const expected = arm === "neon" ? "antigravity-cli" : S.RUNTIME_OF[harness];
    const correctModel = r.model === model.split("/").at(-1) && r.agentRuntime === expected;
    const logs = c.lines
      .slice(mark)
      .map((k) => k.line)
      .filter((l) => l.includes("[v-antigravity] turn timing:"));
    const validFields = new Set([
      "spawn->init",
      "write->firstThought",
      "write->firstTool",
      "prep",
      "spawn",
      "open",
      "init",
      "connect",
      "start->write",
      "write->input",
      "write->firstText",
      "write->firstStepDone",
      "write->result",
      "prompts",
      "in",
      "cache",
      "out",
      "think",
    ]);
    const cli = logs.map((l) =>
      Object.fromEntries(
        Array.from(l.matchAll(/([a-zA-Z>-]+)=(\d+)\b/gu))
          .filter((m) => validFields.has(m[1]))
          .map((m) => [m[1], Number(m[2])]),
      ),
    );
    const numeric = ["rich", "arithmetic"].includes(item.task);
    const timed = numeric || item.task === "long" || !!context;
    // Wrong answers are still visible. The expected value is a quality check only.
    const body = timed
      ? firstVisibleBody(snaps, finalCards, S.DM_CHAT, (message) =>
          displayParts(message).map(answer),
        )
      : undefined;
    const nativeText = events()
      .slice(initial)
      .find((x) => x.event === "agy-text" || x.event === "codex-text");
    const lowerBound = arm === "neon" ? nativeText?.t - at : t.firstAnswerToken;
    const album = item.task === "rich" ? rich.metrics(at) : undefined;
    const bodyAt = Number.isFinite(body) ? body - at : undefined;
    const timing = timed ? corroboratePush(t, bodyAt, lowerBound) : classifyTiming(t);
    const clockOk = !timed || timing === "ordered";
    const accessed =
      arm === "neon" && item.tool ? fs.statSync(proofPath).atimeMs >= at - 1000 : undefined;
    const proof = events()
      .slice(initial)
      .filter((x) => x.event === "native-tool");
    const verified =
      arm === "neon"
        ? item.tool
          ? verifiedViewFile(proof, h, accessed)
          : proof.length === 0 && h.toolOk
        : h.toolOk;
    const wire = events()
      .slice(initial)
      .map(({ t, begin: _begin, ...e }) => ({ ...e, at: t - at }));
    const starts = wire.filter((w) => w.event === "turn/start");
    const high =
      arm === "astra"
        ? starts.length > 0 &&
          starts.every(
            (w) =>
              w.high &&
              w.model &&
              (!process.env.PRIORITY_SESSION ||
                w.tier === (process.env.PRIORITY_SESSION === "1" ? "priority" : "unset")),
          )
        : arm === "neon"
          ? wire
              .filter((w) =>
                ["session/new-ack", "session/resume-ack", "session/set_model"].includes(w.event),
              )
              .every((w) => w.high) &&
            (i > 0 || wire.some((w) => w.high))
          : true;
    const cardRequests = transport?.timings(networkMark, at);
    const ok = Boolean(
      high &&
      (!cardRequests ||
        (cardRequests.filter((q) => q.op === "post").length === 1 &&
          cardRequests.every((q) => q.status === 200 && q.ack >= q.apply && q.apply >= q.start))) &&
      (!delayed || delayed.length === delaysBefore + 1) &&
      (!peer || peer.ok) &&
      finalCards.length === 1 &&
      correctModel &&
      (!album || album.valid) &&
      card &&
      final &&
      h.hasUser &&
      h.right &&
      verified &&
      clockOk,
    );
    emit({
      i,
      arm,
      variant: overlap ?? variant,
      cardRequests,
      task: item.task,
      t,
      ok,
      route: correctModel,
      runtime: r.agentRuntime,
      card: Boolean(card),
      durable: h.right,
      tool: verified,
      final: Boolean(final),
      cards: finalCards.length,
      timing,
      residency,
      accessed,
      album,
      proof: item.tool
        ? {
            tools: h.tools.map((x) => (/^[a-zA-Z_]{1,35}$/.test(x) ? x : "other")),
            results: h.toolResults,
          }
        : undefined,
      flush: tagged("memory-flush-deferred.1").filter((x) => x.phase === "deferred").length,
      bodyAt,
      cardDelay: delayed?.at(-1),
      peer,
      earlyBody: timed && bodyAt < t.firstAnswerToken,
      cli,
      shownAt: card?.at - at,
      mismatch: h.mismatch,
      contextAnswer:
        context && !h.right
          ? checkHistory(messages, { ...turn, want: context[0].want }).right
            ? "initial"
            : checkHistory(messages, { ...turn, want: "未知" }).right
              ? "unknown"
              : "other"
          : undefined,
      batches: countBatches() - prior,
      rssKb: rss(),
      lag: head?.lagMaxMs,
      wire,
      high,
      steps: Object.fromEntries(
        Object.entries(steps).filter(
          ([k, v]) => !k.startsWith(">") && Number.isFinite(v) && /^[\w.-]+$/.test(k),
        ),
      ),
      harnessTools: steps["codex-tools"],
      history: steps["codex-context"],
      ws: steps["reply.ensure_workspace"],
    });
    if (!ok)
      emit({
        phase: "why",
        // Substrings matched in the gateway log are diagnostic hints only.
        logHints: [
          "unauthorized",
          "auth profile",
          "access token",
          "oauth",
          "unauthenticated",
          "401",
          "403",
          "usage limit",
          "fallback",
          "rate_limit",
          "timed out",
          "expired",
          "thinking",
          "profile not found",
          "not found",
          "missing",
          "provider",
          "Error:",
        ].filter((x) =>
          c.lines.slice(mark).some((k) => k.line.toLowerCase().includes(x.toLowerCase())),
        ),
      });
    if (ok) passed++;
    if (!correctModel || (!r.firstAnswerPushAtMs && (!final || item.task === "arithmetic"))) {
      process.exitCode = 1;
      break;
    }
    await S.sleep(280);
  }
  emit({
    phase: "done",
    batches: countBatches(),
    unimplemented: c.fake.unimplemented.length,
    passed,
    total: tasks.length,
  });
  if (passed !== tasks.length || c.fake.unimplemented.length) process.exitCode = 1;
} catch (e) {
  emit({
    phase,
    error: e.name,
    summary: (e.message || "")
      .match(
        /expected|unavailable|module|model|thinkingDefault|access|missing|assertion|timeout|timed out|not a function|undefined|route|tool|read only|expired|unauthorized|oauth/gi,
      )
      ?.slice(0, 9),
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

import {
  buildOwner,
  vGatewayMemoryOwner,
  vForwardMemoryOwner,
  vWorkerFlushOptions,
} from "./worker-ownership.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { matchedInputs, policyHash, historyCheck } from "../candidate/ttft/paired-inputs.mjs";
import { applyPatch, artifact, patches, sha } from "./build.mjs";
import { memory, thresholdMemory, run, compareRoutes } from "./preflight.mjs";
import { thresholdPatches } from "./threshold.mjs";
import { plan as candidatePlan, presets } from "./plan.mjs";
import { summary, distribution } from "./stats.mjs";
import { prefixTrial } from "../candidate/ttft/prefix.mjs";
import { extendSyntheticCatalog, systemChars } from "../candidate/ttft/catalog.mjs";
import { evictSyntheticPages } from "../candidate/ttft/cold.mjs";
import { installNativeHistory } from "../candidate/ttft/native-history.mjs";
import {
  displayParts,
  questionLane,
  matchedCard,
  checkHistory,
  qualityTurns,
  shortTurn,
} from "../candidate/ttft/checks.mjs";
import { describe, watchSse } from "../candidate/ttft/timing.mjs";

// Plans keep repository-relative paths, but tests must never overwrite a staged plan's files.
const outputRoot = mkdtempSync(join(tmpdir(), "ttft-plans-"));
after(() => rmSync(outputRoot, { force: true, recursive: true }));
const plan = (name, side, order) => candidatePlan(name, side, order, outputRoot);

test("both generated overlay sets resolve entirely inside the caller's output directory", () => {
  const dir = mkdtempSync(join(outputRoot, "isolated-"));
  const owner = candidatePlan("owner-worker", "candidate", undefined, dir);
  const threshold = candidatePlan("size-memory", "candidate", undefined, dir);
  for (const file of [...owner.files, ...threshold.files]) {
    assert.match(file.source, /^tmp\/ttft\/(?:owner|threshold)-build\/[^/]+$/u);
    assert(existsSync(join(dir, file.source)), file.source);
  }
});

test("the two overlays are reproducible, reject drift and cannot be applied twice", () => {
  for (const spec of patches) {
    const { input, output } = artifact(spec);
    assert.equal(sha(input), spec.before);
    assert.notEqual(input, output);
    assert.equal(
      readFileSync(new URL("../release-files/ttft/" + spec.file, import.meta.url), "utf8"),
      output,
    );
    assert.throws(() => applyPatch(spec, input + " "), /Unexpected source hash/);
    assert.throws(() => applyPatch(spec, output), /Unexpected source hash/);
  }
});
const network = { message: { role: "toolResult", __openclaw: { resultContentSource: "network" } } };
const user = { message: { role: "user" } };
const safe = { message: { role: "assistant" } };
test("untriggered fresh checks skip only irrelevant transcript tails", async () => {
  for (const session of [
    {},
    { compactionCount: 4, memoryFlush: { kind: "succeeded", compactionCount: 4 } },
  ]) {
    const a = await run(memory.input, { session });
    const b = await run(memory.output, { session });
    assert.deepEqual(a.proof, b.proof);
    assert.equal(a.proof.result.outcome, "skipped");
    assert.equal(a.counts.tail, 1);
    assert.equal(b.counts.tail, 0);
    assert.equal(a.counts.stats, b.counts.stats);
  }
});
test("thresholds, native compaction cycles, deferred checks, stale usage and read errors match the original runtime", async () => {
  const routes = [
    ["deepseek/vds-deepseek-flash", null, "codex", "high"],
    ["deepseek/deepseek-flash", null, "vlab-worker", "high"],
    ["anthropic/claude-opus-5-5", null, "claude-cli", "high"],
    ["antigravity/gemini-4-neon", null, "antigravity-cli", "high"],
    ["openai/*"],
  ];
  const stats = await compareRoutes(routes);
  assert.equal(stats.comparisons, 360);
  assert.equal(stats.fastComparisons, 360);
  assert(stats.thresholdChecks > 0);
  assert.equal(stats.wildcards, 1);
  assert(stats.tailsAvoided > 0);
});
test("owner, active user boundary, network metadata, capped scans and errors still control the actual flush", async () => {
  for (const [events, owner, expected] of [
    [[user, safe], true, false],
    [[network, user, safe], true, false],
    [[user, network], true, true],
    [[user, safe], false, true],
    [Array(512).fill(safe), true, true],
    ["fail", true, true],
    [[user, { message: { role: "assistant", __openclaw: { turnTainted: true } } }], true, true],
  ]) {
    const p = { size: 3000000, owner, events, defer: false };
    const a = await run(memory.input, p),
      b = await run(memory.output, p);
    assert.deepEqual(b, a);
    assert.equal(b.proof.result.outcome, "run");
    assert.equal(b.proof.result.taint, expected);
    assert.deepEqual(b.counts, { tail: 1, stats: 1, threshold: 0 });
    const optimized = await run(thresholdMemory.output, { ...p, hookNeedsBytes: false });
    assert.equal(optimized.proof.result.taint, expected);
    assert.equal(optimized.counts.threshold, 1);
  }
});
test("only first nonempty text counts across UTF-8 splits, reasoning, SSE comments and tool events", () => {
  for (const api of ["chat", "responses"]) {
    const t = {};
    let output = "";
    const observer = watchSse(t, (part) => {
      output += part;
    });
    const push = (d) => {
      for (const v of Buffer.from("data: " + JSON.stringify(d) + "\r\n\r\n"))
        observer.data(Buffer.from([v]));
    };
    observer.data(Buffer.from(": heartbeat\n"));
    push({ choices: [{ delta: { reasoning_content: "reason", tool_calls: [{}], content: " " } }] });
    assert(t.reasonAt && t.toolAt && !t.textAt);
    push(
      api === "chat"
        ? { choices: [{ delta: { content: "您" } }] }
        : { type: "response.output_text.delta", delta: "您" },
    );
    const first = t.textAt;
    push({ type: "response.output_text.delta", delta: "好" });
    push({
      response: {
        usage: {
          input_tokens: 31415,
          input_tokens_details: { cached_tokens: 31000 },
          output_tokens: 2,
        },
      },
    });
    observer.data(Buffer.from("data: [DONE]"));
    observer.end();
    assert.equal(output.trim(), "您好");
    assert(first && t.textAt === first && first <= t.doneAt);
    assert.equal(t.cached, 31000);
    assert.equal(t.input, 31415);
  }
});
test("request summaries never carry user or schema content", () => {
  const x = describe({
    input: [{ role: "user", content: "private-a" }],
    tools: [{ name: "private-b" }],
    instructions: "private-c",
  });
  assert(!JSON.stringify(x).includes("private"));
  assert.equal(x.tools, 1);
});
test("card evidence excludes unrelated chats, metadata and status text", () => {
  const snap = (content) => ({
    message: { chat_id: "a", body: { content: JSON.stringify(content) } },
  });
  const fail = snap({
    config: { summary: { content: "842" } },
    timestamp: "842",
    header: { title: "842" },
    body: { elements: [{ content: "正在运行 842" }] },
  });
  const good = snap({ updates: { "/elements/response/content": 842 } });
  assert.deepEqual(displayParts(fail.message), ["正在运行 842"]);
  assert(!matchedCard([fail], "a", "842"));
  assert(!matchedCard([good], "b", "842"));
  assert.equal(matchedCard([fail, good], "a", "842"), good);
});
test("a correct answer cannot hide a missing or stale injected user turn", () => {
  const opts = { ...shortTurn(1), messageId: "om_current", at: 500 };
  const reply = { role: "assistant", content: opts.want };
  const current = { role: "user", content: opts.text, timestamp: 500 };
  for (const row of [
    current,
    { ...current, content: "sender: " + opts.text + "\n\n[System: mention]" },
    { role: "user", content: [{ type: "text", text: opts.text }] },
    { role: "user", content: "[message_id: om_current]\nsender: " + opts.text },
  ]) {
    const proof = checkHistory([row, reply], opts);
    assert(proof.hasUser && proof.right && proof.toolOk);
  }
  for (const row of [
    { role: "user", content: shortTurn(0).text },
    { ...current, timestamp: 499 },
    { ...current, inboundMessageId: "om_other" },
    { ...current, content: "[message_id: om_current2]\n" + opts.text },
    { ...current, content: "prefix" + opts.text },
    { ...current, content: opts.text + "suffix" },
    { ...current, content: [{ type: "metadata", text: opts.text }] },
  ]) {
    const proof = checkHistory([current, reply, row, reply], opts);
    assert(!proof.hasUser && !proof.right && !proof.toolOk);
  }
  assert(!checkHistory([reply], opts).right);
  assert(!checkHistory([current, reply], { want: opts.want }).right);
});
test("a guessed secret or stale tool answer cannot pass the readback test", () => {
  const want = "private";
  const opts = { text: "read the ticket", tool: "read", secret: want, want };
  const msgs = [
    { role: "user", content: opts.text },
    { role: "assistant", content: [{ type: "toolCall", id: "abc", name: "read" }] },
    { role: "toolResult", toolCallId: "abc", content: [{ type: "text", text: want }] },
    { role: "assistant", content: want },
  ];
  assert(checkHistory(msgs, opts).toolOk);
  assert(!checkHistory(msgs, { ...opts, text: "another ticket" }).toolOk);
  for (const patch of [{ toolCallId: "mismatch" }, { isError: true }, { content: [] }]) {
    const copy = structuredClone(msgs);
    Object.assign(copy[2], patch);
    assert.equal(checkHistory(copy, opts).toolOk, false);
  }
  assert.equal(checkHistory([...msgs, { role: "user" }, msgs.at(-1)], opts).toolOk, false);
});

test("all plans declare their local files and preserve the private delivery boundary", () => {
  const root = new URL("../../", import.meta.url);
  for (const name of Object.keys(presets)) {
    const p = plan(name);
    assert.equal(p.user, "lab-db91-parity");
    assert(p.support.includes(p.command.at(-1)));
    for (const path of p.support) assert(existsSync(new URL(path, root)), path);
    if (!["snapshot", "size-snapshot", "encoding"].includes(name))
      assert.equal(p.env.ISC_FEISHU_MODE, "mock");
    if (["snapshot", "size-snapshot"].includes(name))
      assert.deepEqual(p.databases, ["agents/makaron/agent/openclaw-agent.sqlite"]);
    else assert(!p.databases?.length);
    if (p.env.ARM === "neon") assert(p.support.includes("apps/v-antigravity/plugin/mcp-proxy.js"));
    if (p.env.DIRECT)
      for (const k of [
        "CROSSOVER",
        "SQL_TIMING",
        "TTFT_WAITS",
        "NATIVE_ROWS",
        "PAIR_HISTORY",
        "TTFT_CPU",
      ])
        assert(!p.env[k]);
    assert(!Object.keys(p.env).some((x) => /KEY|SECRET|TOKEN|LIVE/u.test(x)));
    const kind = presets[name][1];
    if (kind === "control") assert(!p.files?.length);
    else
      assert.deepEqual(
        p.files.map((f) => f.before),
        [
          ...(kind === "threshold" ? thresholdPatches : patches).map((x) => x.before),
          ...(name.startsWith("owner-")
            ? [
                "a7811ac05c817e98de881195e18407af3e485b2b8b242ed3465064ba72c680d1",
                "02457ef22d9849a619797390733b8c8a015bc2c52045251eb442636603013bf3",
              ]
            : []),
        ],
      );
    if (kind === "separate") assert(!plan(name, "baseline").files?.length);
  }
  assert.equal(plan("long-pro").env.ARM, "worker");
  assert.equal(plan("long-pro").env.TEST_MODEL, "deepseek-v4-pro");
  assert.equal(plan("cold-native").env.NATIVE_ROWS, "41250");
  assert.equal(plan("direct-cold", "baseline").files, undefined);
  assert.throws(() => plan("snapshot", "baseline"));
  assert.throws(() => plan("prefix", "candidate"));
  assert.throws(() => plan("quality", "candidate", "BAAB"));
  assert.throws(() => plan("__proto__"));
  assert.equal(plan("long", "candidate", "BAAB").env.ORDER, "BAAB");
  assert.throws(() => evictSyntheticPages({ platformMode: "live" }));
  assert.throws(() => installNativeHistory({ platformMode: "live" }, 21250));
});
test("stream timestamps ignore blank deltas without joining separate words in the answer", () => {
  let output = "";
  const t = {},
    s = watchSse(t, (x) => (output += x));
  const send = (text) =>
    s.data(
      Buffer.from(
        "data: " + JSON.stringify({ type: "response.output_text.delta", delta: text }) + "\n\n",
      ),
    );
  send(" ");
  assert(!t.textAt);
  for (const v of ["a", " ", "b"]) send(v);
  s.end();
  assert(t.textAt);
  assert.equal(output, " a b");
});
test("control trials change the intended prefix while preserving the schema and original request", () => {
  for (const responses of [false, true]) {
    const k = responses ? "input" : "messages";
    const item = {
      role: responses ? "developer" : "system",
      content: responses ? [{ type: "input_text", text: "ORIGINAL" }] : "ORIGINAL",
    };
    const body = { tools: [{ name: "lookup" }], [k]: [item, { role: "user", content: "old" }] };
    const saved = structuredClone(body);
    for (const kind of ["stable", "front", "tail"]) {
      const req = prefixTrial(body, kind, "ID", "question");
      assert.deepEqual(req.tools, body.tools);
      const text = responses ? req.input[0].content[0].text : req.messages[0].content;
      assert.equal(text, { stable: "ORIGINAL", front: "ID\nORIGINAL", tail: "ORIGINAL\nID" }[kind]);
      extendSyntheticCatalog(req[k]);
      assert.equal(systemChars(req[k]), 81200);
      assert.deepEqual(body, saved);
    }
    assert.throws(() => prefixTrial(body, "unrecognized", "ID", "question"));
  }
});
test("message metadata, note updates and status elements cannot substitute for an answer", () => {
  const display = {
    body: {
      content: JSON.stringify({
        body: {
          elements: [
            { element_id: "note", content: "123" },
            { tag: "status", text: "123" },
          ],
        },
        updates: { "/elements/note/content": "123", "/elements/status/content": "123" },
        metadata: { text: "123" },
      }),
    },
  };
  assert.deepEqual(displayParts(display), []);
});
test("statistics use receive rather than send, keep warm-up separate and retain failures", () => {
  const rows = [0, 1, 2].map((i) => ({
    timeline: {
      receivedAtMs: 15,
      runStartAtMs: 65,
      firstAnswerTokenAtMs: i ? 100 * i + 15 : 8015,
      firstStatusPushAtMs: 25,
    },
    calls: [{ at: 75, textAt: 105 }],
    i,
    variant: "B",
    task: "arithmetic",
    runtime: "codex",
    good: i !== 1,
  }));
  const stats = summary({
    id: "candidate-test",
    outcome: { stdout: rows.map((x) => JSON.stringify(x)).join("\n") },
  });
  assert.equal(stats.failedChecks, 1);
  assert.deepEqual(stats.groups["codex/arithmetic/warm/B"].acceptedToFirstTextMs, {
    n: 2,
    p50: 150,
    p95: 200,
  });
  assert.equal(stats.groups["codex/arithmetic/cold/B"].acceptedToFirstTextMs.p50, 8000);
  assert.equal(distribution([undefined, NaN, Infinity]), undefined);
});

function burstStats(rows) {
  return summary({
    id: "candidate-burst",
    outcome: { stdout: rows.map((row) => JSON.stringify(row)).join("\n") },
  });
}
function burstTurn(i, lane, wait, injectionOffsetMs) {
  return {
    i,
    lane,
    injectionOffsetMs,
    runtime: "codex",
    task: "arithmetic",
    timeline: { receivedAtMs: 10, firstAnswerTokenAtMs: 10 + wait },
    visible: wait + 30,
    good: true,
  };
}
test("staggered receipts separate the short follower, both delays and the measured send gap", () => {
  const { groups } = burstStats([
    { stagger: { i: 1, offset: 2501, sentGapMs: 2515 } },
    burstTurn(1, 0, 5200),
    burstTurn(1, 1, 400),
    { stagger: { i: 2, offset: 7420, sentGapMs: 7430 } },
    burstTurn(2, 0, 8000),
    burstTurn(2, 1, 530),
  ]);
  const base = "codex/arithmetic/warm/A";
  assert.equal(groups[base], undefined);
  assert.equal(groups[base + "/lane-0/stagger-2501ms"].acceptedToFirstTextMs.p50, 5200);
  const follower = groups[base + "/lane-1/stagger-2501ms"];
  assert.deepEqual(follower.acceptedToFirstTextMs, { n: 1, p50: 400, p95: 400 });
  assert.equal(follower.injectToAcceptedMs.p50, 10);
  assert.equal(follower.injectionOffsetMs.p50, 2515);
  assert.equal(groups[base + "/lane-1/stagger-7420ms"].acceptedToFirstTextMs.p50, 530);
});
test("a three-way batch counts once and uses the actual earliest injection as its clock", () => {
  const turns = [
    burstTurn(1, 0, 100, 0),
    burstTurn(1, 1, 170, 50),
    burstTurn(1, 2, 200, 10),
    burstTurn(2, 0, 300, 0),
    burstTurn(2, 1, 120, 5),
    burstTurn(2, 2, 140, 10),
  ];
  const { groups, incompleteBatches } = burstStats([
    ...turns,
    ...turns.slice(0, 2).map((x) => ({ ...x, i: 3 })),
    ...turns.slice(0, 3).map((x) => ({ ...x, i: 4, lane: 1 })),
  ]);
  const key = "codex/arithmetic/warm/A/batch-3";
  const batch = groups[key];
  assert.equal(incompleteBatches, 2);
  assert.deepEqual(batch.maxAcceptedToFirstTextMs, { n: 2, p50: 250, p95: 300 });
  assert.deepEqual(batch.maxInjectToMockDisplayMs, { n: 2, p50: 280, p95: 330 });
  assert.deepEqual(batch.batchStartToLastFirstTextMs, { n: 2, p50: 270, p95: 310 });
  assert.deepEqual(batch.batchStartToLastMockDisplayMs, { n: 2, p50: 290, p95: 330 });
  const old = burstStats(turns.map((x) => ({ ...x, injectionOffsetMs: undefined }))).groups[key];
  assert.deepEqual(old.maxAcceptedToFirstTextMs, batch.maxAcceptedToFirstTextMs);
  assert.equal(old.batchStartToLastFirstTextMs, undefined);
  assert.equal(old.batchStartToLastMockDisplayMs, undefined);
  const missing = structuredClone(turns);
  missing[0].timeline.firstAnswerTokenAtMs = null;
  missing[0].visible = null;
  const partial = burstStats(missing).groups[key];
  assert.equal(partial.maxAcceptedToFirstTextMs.n, 1);
  assert.equal(partial.batchStartToLastMockDisplayMs.n, 1);
});
test("arithmetic mismatches are classified without saving model output", () => {
  const check = (content, want = "842") =>
    checkHistory(
      [
        { role: "user", content: "x" },
        { role: "assistant", content },
      ],
      {
        want,
        text: "x",
      },
    );
  assert.equal(check("").mismatch, "no-text");
  assert.equal(check("842。").mismatch, "expected-number-plus-other-content");
  assert.equal(check("1842").mismatch, "expected-number-absent");
  assert.equal(check("842").mismatch, undefined);
  assert.equal(check("other", "non-numeric").mismatch, undefined);
  assert.equal(check("842。").right, false);
});
test("threshold build keeps the history patch and pins all four exact artifacts", () => {
  const expected = [
    "5056cf1a4494df75aa1ed62b53f0f2b021a14e5d7e0a2d85721a856997875354",
    "8c3bb7399cd626f94758d776909e5982c4e2199af5ffe5bbbb537d271f447e12",
    "06cfb021c7845224607ee21acc4c2ebbc92ded684de74b2e33385ac3d5a512bb",
    "b418e6bdc6a5f042b07d884b0cfcf22cc097953aa13f92456191f56d65e5702f",
  ];
  const run = plan("size-memory");
  assert.equal(run.files.length, 4);
  for (const [i, spec] of thresholdPatches.entries()) {
    const { input, output } = artifact(spec);
    assert.equal(sha(output), expected[i]);
    assert.throws(() => applyPatch(spec, input + " "), /Unexpected source hash/);
    assert.throws(() => applyPatch(spec, output), /Unexpected source hash/);
    assert.equal(readFileSync(join(outputRoot, run.files[i].source), "utf8"), output);
  }
  assert.equal(plan("size-unmarked", "baseline").files, undefined);
  assert.throws(() => plan("size-snapshot", "baseline"));
  assert.throws(() => plan("size-memory", "baseline"));
  assert.throws(() => plan("size-quality", "candidate", "BAAB"));
});
test("custom callbacks, verbose diagnostics and fallback failures retain their original decisions", async () => {
  for (const verbose of [false, true])
    for (const hookNeedsBytes of [false, true])
      for (const size of [0, 2097151, 2097152, 3000000, "fail"])
        for (const defer of [true, false]) {
          const cfg = { size, verbose, defer, hookNeedsBytes };
          const base = await run(memory.input, cfg);
          const candidate = await run(thresholdMemory.output, cfg);
          assert.deepEqual(candidate.proof, base.proof);
          assert.equal(candidate.counts.threshold, Number(!verbose && !hookNeedsBytes));
          assert.equal(candidate.counts.stats, Number(verbose || hookNeedsBytes));
          if (hookNeedsBytes && typeof size === "number" && size >= 2097152)
            assert.equal(candidate.proof.hooks[0].transcriptBytes, size);
          if (size === "fail")
            assert.equal(candidate.proof.result.skipReason, "transcript-stats-unavailable");
          if (size === 2097151) assert.equal(candidate.proof.result.skipReason, "below-trigger");
        }
  const cfg = {
    session: { totalTokens: 990000 },
    size: "fail",
    defer: false,
    hookNeedsBytes: false,
  };
  const base = await run(memory.input, cfg);
  const candidate = await run(thresholdMemory.output, cfg);
  assert.deepEqual(candidate.proof, base.proof);
  assert.equal(candidate.proof.result.taint, true);
});
test("memory distributions omit warmup and keep state, arm, and operation separate", () => {
  const stdout = [0, 1, 2, 3]
    .map((i) =>
      JSON.stringify({
        phase: "memory",
        mode: "unmarked",
        arm: "AB"[i % 2],
        i,
        equal: true,
        elapsed: i + 1,
        counts: { statsMs: i, tailMs: 1 },
      }),
    )
    .join("\n");
  const result = summary({ id: "candidate-0", outcome: { stdout } });
  assert.equal(result.groups["memory/unmarked/A"].gateMs.p50, 3);
  assert.equal(result.groups["memory/unmarked/B"].gateMs.p50, 4);
  assert.equal(result.failedChecks, 0);
});

test("memory-enabled comparisons use the same isolated fixture and enforce its trigger in both arms", async () => {
  const { enableFixtureMemory } = await import("../candidate/ttft/fixture-memory.mjs");
  assert.throws(() => enableFixtureMemory({ platformMode: "live", fake: {}, harness: "vds" }));
  assert.throws(() => enableFixtureMemory({ platformMode: "mock", fake: {}, harness: "unknown" }));
  for (const preset of [
    "size-context",
    "size-context-long",
    "size-context-marked",
    "size-context-long-marked",
    "size-cold",
    "size-unmarked",
    "size-unmarked-long",
  ]) {
    const base = plan(preset, "baseline"),
      candidate = plan(preset, "candidate");
    assert.deepEqual(base.env, candidate.env);
    assert.deepEqual(base.support, candidate.support);
    assert(base.support.includes("lab/candidate/ttft/fixture-memory.mjs"));
    assert.equal(base.env.TTFT_FIXTURE_MEMORY, "1");
    assert.equal(
      base.env.FLUSH_STATE,
      preset.endsWith("-marked") || preset === "size-cold" ? "marked" : "unmarked",
    );
    assert(!base.files);
    assert.equal(candidate.files.length, 4);
    if (preset.startsWith("size-context")) {
      assert(!base.env.DIRECT);
      assert.equal(base.env.NATIVE_ROWS, preset.includes("long") ? "41000" : "21250");
    } else assert.equal(base.env.DIRECT, "1");
  }
  assert.equal(plan("direct-cold").env.TTFT_FIXTURE_MEMORY, undefined);
});

test("real memory trials also cover warm pages, Worker, Pro and long-context tool reads", () => {
  for (const preset of [
    "size-fresh",
    "size-warm",
    "size-warm-marked",
    "size-worker",
    "size-pro",
    "size-recall",
    "size-recall-worker",
    "size-recall-pro",
  ]) {
    const a = plan(preset, "baseline"),
      b = plan(preset, "candidate");
    assert.deepEqual(a.env, b.env);
    assert.deepEqual(a.support, b.support);
    assert(a.support.includes("lab/candidate/ttft/fixture-memory.mjs"));
    assert.equal(a.env.TTFT_FIXTURE_MEMORY, "1");
    const worker = /-(?:worker|pro)$/u.test(preset);
    assert.equal(a.env.ARM, worker ? "worker" : "vds");
    assert.equal(a.env.ISC_FEISHU_MODE, "mock");
    assert.equal(a.env.TEST_MODEL, preset.endsWith("-pro") ? "deepseek-v4-pro" : undefined);
    assert.equal(a.env.TTFT_REGRESSION, preset.startsWith("size-recall") ? "1" : undefined);
    assert.equal(
      a.env.COLD_HINT,
      preset.startsWith("size-warm") || preset === "size-fresh" ? "0" : "1",
    );
    assert.equal(a.env.SEED_EVENTS, preset === "size-fresh" ? "0" : "24000");
    assert.equal(a.env.NATIVE_ROWS, worker || preset === "size-fresh" ? undefined : "21250");
    assert(!a.env.DIRECT && !a.env.CROSSOVER);
    assert(!a.files);
    assert.equal(b.files.length, 4);
  }
});

test("paired runs fix all synthetic questions, ticket values and archive lookups", () => {
  const dir = mkdtempSync(join(tmpdir(), "ttft-pair-"));
  try {
    const first = matchedInputs("one"),
      second = matchedInputs("two");
    assert.deepEqual(first, matchedInputs("one"));
    assert.notEqual(first.code, second.code);
    assert.notEqual(first.secret, second.secret);
    assert.equal(new Set([...first.archive, ...second.archive]).size, 4);
    assert.throws(() => matchedInputs("not-a-dataset"));
    for (const [i, arm] of ["vds", "worker"].entries()) {
      const paths = [join(dir, "a" + i), join(dir, "b" + i)];
      for (const path of paths) mkdirSync(path);
      const [a, b] = paths.map((path) => qualityTurns(path, arm, first));
      assert.deepEqual(a, b);
      assert.deepEqual(
        readFileSync(join(paths[0], "ticket.txt")),
        readFileSync(join(paths[1], "ticket.txt")),
      );
      assert.equal(a[3].want, first.code);
      assert.equal(a[4].want, first.secret);
      assert.equal(a[7].want, first.code.slice(-4));
    }
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("paired instruction and parameter hashes ignore only test paths and timestamps", () => {
  const first = "candidate-00000000-0000-0000-0000-000000000001",
    second = "candidate-00000000-0000-0000-0000-000000000002";
  const body = {
    model: "model-1",
    stream: true,
    input: [{ role: "developer", content: "/a/" + first + "/work 2027-01-01T12:00:00Z" }],
    tools: [{ name: "read" }],
    reasoning: { effort: "high" },
  };
  const seed = policyHash(body, first);
  const other = policyHash(
    {
      ...body,
      input: [{ role: "developer", content: "/a/" + second + "/work 2027-01-01T16:30:10Z" }],
    },
    second,
  );
  assert.notEqual(seed.literal, other.literal);
  assert.equal(seed.normalized, other.normalized);
  assert.notEqual(
    seed.normalized,
    policyHash({ ...body, instructions: "new rules" }, first).normalized,
  );
  assert.notEqual(seed.tools, policyHash({ ...body, tools: [] }, first).tools);
  assert.notEqual(
    seed.parameters,
    policyHash({ ...body, reasoning: { effort: "low" } }, first).parameters,
  );
  assert.throws(() => policyHash({ messages: [{ role: "user", content: "ignored" }] }, first));
});

test("scoped hashes keep clocks, nested fields, message linkage, roles, and non-path IDs", () => {
  const a = "candidate-00000000-0000-0000-0000-000000000001",
    b = "candidate-00000000-0000-0000-0000-000000000002",
    m1 = "msg_00112233-4455-6677-8899-aabbccddeeff",
    m2 = "msg_99990000-4455-6677-8899-aabbccddeeff";
  const block = (dir, id, extra = {}) => ({
    type: "message",
    id,
    role: "developer",
    content: [{ text: "/x/" + dir + "/root folder 2027-01-01T00:00:00Z" }],
    ...extra,
  });
  const hash = (r, ...items) => policyHash({ input: items }, r);
  const first = Object.freeze(block(a, m1));
  const x = hash(a, first),
    y = hash(b, block(b, m2));
  assert.equal(x.messageIds, 1);
  assert.equal(x.workspaceRefs, 1);
  assert.equal(x.scoped, y.scoped);
  assert.notEqual(x.envelope, y.envelope);
  assert.notEqual(x.normalized, y.normalized);
  assert.equal(x.envelope, hash(a, block(a, m2)).envelope);
  assert.equal(first.id, m1);
  for (const override of [
    { role: "system" },
    { id: "item1" },
    { id: "msg_00112233-4455-6677-8899-aabbccddeefz" },
    { type: "other" },
    { content: [{ text: "/x/" + a + "/root folder 2027-01-01T00:00:01Z" }] },
    { nested: { id: m1 } },
  ])
    assert.notEqual(hash(a, block(a, m1, override)).scoped, x.scoped);
  assert.notEqual(hash(a, first, first).scoped, hash(a, first, block(a, m2)).scoped);
  assert.notEqual(
    hash(a, block(a, m1, { nested: { id: m1 } })).scoped,
    hash(a, block(a, m2, { nested: { id: m2 } })).scoped,
  );
  assert.notEqual(
    hash(a, { ...first, content: a }).scoped,
    hash(b, { ...first, content: b }).scoped,
  );
  assert.equal(hash(a, { role: "system", content: "text" }).messageIds, 0);
});

test("runtime digest recognizes only this session in the generated system runtime field", () => {
  const run = "candidate-00000000-0000-0000-0000-000000000001";
  const a = "00000000-0000-0000-0000-000000000001",
    b = "00000000-0000-0000-0000-000000000002";
  const hash = (s, expected = s, line = "Runtime: agent=test", role = "system", host = "here") => {
    const content = "intent stays\n" + line + " | sessionId=" + s + " | host=" + host;
    return policyHash({ messages: [{ role, content }] }, run, expected);
  };
  assert.notEqual(hash(a).scoped, hash(b).scoped);
  assert.equal(hash(a).runtimeRefs, 1);
  assert.equal(hash(a).runtimeScoped, hash(b).runtimeScoped);
  assert.notEqual(hash(a).runtimeScoped, hash(b, a).runtimeScoped);
  assert.notEqual(
    hash(a).runtimeScoped,
    hash(b, b, undefined, undefined, "elsewhere").runtimeScoped,
  );
  assert.equal(hash(a, b).runtimeRefs, 0);
  assert.equal(hash(a, a, "text Runtime: agent=test").runtimeRefs, 0);
  assert.equal(hash(a, a, undefined, "developer").runtimeRefs, 0);
  assert.equal(hash("bad").runtimeRefs, 0);
});

test("matched quality and two-minute flush tests are private, independent A/B runs", () => {
  for (const name of [
    "size-idle",
    "size-idle-worker",
    ...["one", "two"].flatMap((k) => ["", "-worker", "-pro"].map((t) => "size-pair-" + k + t)),
  ]) {
    const a = plan(name, "baseline"),
      b = plan(name, "candidate");
    assert.deepEqual(a.env, b.env);
    assert.deepEqual(a.support, b.support);
    assert.equal(a.env.ISC_FEISHU_MODE, "mock");
    assert.equal(a.env.TTFT_FIXTURE_MEMORY, "1");
    assert.equal(a.env.FLUSH_STATE, "unmarked");
    assert.equal(a.env.SEED_EVENTS, "24000");
    assert(!a.env.CROSSOVER && !a.env.DIRECT && !a.databases?.length && !a.files);
    assert.equal(b.files.length, 4);
    if (name.startsWith("size-idle")) {
      assert(a.support.includes("lab/candidate/ttft/idle.mjs"));
      assert.equal(a.env.TTFT_IDLE, "1");
      assert.equal(a.env.COUNT, "3");
      assert.equal(a.env.COLD_HINT, "0");
      assert(!a.env.NATIVE_ROWS && !a.env.TTFT_PAIR);
      assert(a.timeoutSeconds >= 480);
    } else {
      assert(a.support.includes("lab/candidate/ttft/paired-inputs.mjs"));
      assert.equal(a.env.TTFT_PAIR, name.split("-")[2]);
      assert.equal(a.env.TTFT_REGRESSION, "1");
      assert.equal(a.env.COLD_HINT, "1");
      assert.equal(a.env.ARM, /-(?:pro|worker)$/u.test(name) ? "worker" : "vds");
      assert.equal(a.env.NATIVE_ROWS, a.env.ARM === "vds" ? "21250" : undefined);
    }
  }
});

test("Gemini cold runs keep the same model and enable real memory checks in separate gateways", () => {
  const a = plan("size-neon-cold", "baseline"),
    b = plan("size-neon-cold", "candidate");
  assert.deepEqual(a.env, b.env);
  assert.deepEqual(a.support, b.support);
  assert.equal(a.env.ARM, "neon");
  assert.equal(a.env.TTFT_CLI_MEMORY, "1");
  assert.equal(a.env.SEED_EVENTS, "24000");
  assert.equal(a.env.FLUSH_STATE, "unmarked");
  assert.equal(a.env.COLD_HINT, "1");
  assert(!a.env.CROSSOVER && !a.databases?.length && !a.files);
  assert.equal(b.files.length, 4);
  assert(a.support.includes("lab/candidate/ttft/fixture-memory.mjs"));
});

function ownershipFixture() {
  const params = { sessionId: "s", sessionKey: "k", agentId: "agent", trigger: "user", runId: "r" };
  const state = {
    sessionEntry: { sessionId: "s", compactionCount: 2 },
    tokenTriggered: false,
    flushThreshold: 200000,
    forceFlushTranscriptBytes: 2000000,
    tokenCount: 149999,
  };
  const op = { abortSignal: { aborted: false }, sessionId: "s" };
  const job = {
    key: "k",
    state: "waiting-reply",
    ctx: {
      sessionKey: "k",
      replyOperation: op,
      flushState: state,
      followupRun: { run: { sessionId: "s", agentId: "agent" } },
    },
  };
  const owner = vGatewayMemoryOwner(params, job, op, "r");
  const opts = { ...params, vGatewayMemoryOwner: owner, abortSignal: { aborted: false } };
  const bridge = {
    assertPrepared(id) {
      assert.equal(id, "r");
    },
  };
  return { params, state, op, job, owner, opts, bridge };
}

test("Gateway stamps a deferred user turn only for a matching live reply operation and run", () => {
  const { params, job, op, owner } = ownershipFixture();
  assert.deepEqual(owner, { ...params, cycle: 2, threshold: 200000, byteLimit: 2000000 });
  const check = (p = params, j = job, o = op, r = "r") => vGatewayMemoryOwner(p, j, o, r);
  for (const patch of [
    { sessionKey: "other" },
    { sessionId: "new" },
    { agentId: "another" },
    { runId: "other" },
    { trigger: "heartbeat" },
    { trigger: "memory" },
    { abortSignal: { aborted: true } },
  ])
    assert.equal(check({ ...params, ...patch }), undefined);
  for (const replacement of [
    null,
    { ...job, state: "running" },
    { ...job, key: "other" },
    { ...job, ctx: null },
    { ...job, ctx: { ...job.ctx, isHeartbeat: true } },
  ])
    assert.equal(check(params, replacement), undefined);
  assert.equal(check(params, job, { ...op }), undefined);
  assert.equal(check(params, job, op, "previous"), undefined);
  op.sessionId = "changed";
  assert.equal(check(), undefined);
  op.sessionId = "s";
  op.abortSignal.aborted = true;
  assert.equal(check(), undefined);
  op.abortSignal.aborted = false;
  op.result = { kind: "aborted" };
  assert.equal(check(), undefined);
  delete op.result;
  job.ctx.flushState.tokenTriggered = true;
  assert.equal(check(), undefined);
  job.ctx.flushState.tokenTriggered = false;
  job.ctx.flushState.forceFlushTranscriptBytes = NaN;
  assert.equal(check(), undefined);
});

test("An idle memory run needs the actual active job and registered deferred run", () => {
  const { params, job, owner } = ownershipFixture();
  const memory = { ...params, trigger: "memory", runId: "flush" };
  const check = (pending) => vGatewayMemoryOwner(memory, job, undefined, undefined, pending);
  const pending = { sessionKey: "k" };
  assert.equal(check(pending), undefined);
  job.state = "running";
  assert.equal(check(pending), undefined);
  job.controller = new AbortController();
  assert.equal(check(), undefined);
  assert.equal(check({ sessionKey: "alien" }), undefined);
  assert.deepEqual(check(pending), { ...owner, trigger: "memory", runId: "flush" });
  job.controller.abort();
  assert.equal(check(pending), undefined);
});

test("Harness does not accept a caller-provided memory owner or widen its forwarding allowlist", async () => {
  const { params, owner } = ownershipFixture();
  const input = { ...params, vGatewayMemoryOwner: { runId: "forged" } };
  assert.deepEqual(vForwardMemoryOwner(input), {});
  assert.deepEqual(vForwardMemoryOwner(input, { v: 2, ownerForWorker: () => owner }), {});
  assert.deepEqual(
    vForwardMemoryOwner(input, {
      v: 1,
      ownerForWorker() {
        throw Error("bad");
      },
    }),
    {},
  );
  assert.deepEqual(vForwardMemoryOwner(input, { v: 1, ownerForWorker: () => owner }), {
    vGatewayMemoryOwner: owner,
  });
  const file = buildOwner(outputRoot).find((x) => x.target.endsWith("/harness-event-contract.mjs"));
  const { buildForwardedHarnessOptions } = await import(
    pathToFileURL(join(outputRoot, file.source))
  );
  const base = await import("../release-files/model-switch-thinking/harness-event-contract.mjs");
  assert.deepEqual(buildForwardedHarnessOptions(input), base.buildForwardedHarnessOptions(input));
  assert(!("vGatewayMemoryOwner" in buildForwardedHarnessOptions(input)));
});

test("Worker makes no change without a live native admission matching the active session, agent and cycle", () => {
  const { opts, bridge, state } = ownershipFixture();
  const run = (o = opts, e = state.sessionEntry, k = "k", a = "agent", h = false, b = bridge) =>
    vWorkerFlushOptions(o, e, k, a, h, b);
  for (const patch of [
    { sessionKey: "other" },
    { sessionId: "another" },
    { agentId: "other" },
    { runId: "x" },
    { trigger: "memory" },
    { vGatewayMemoryOwner: undefined },
    { abortSignal: { aborted: true } },
  ])
    assert.deepEqual(run({ ...opts, ...patch }), {});
  for (const entry of [
    null,
    { ...state.sessionEntry, compactionCount: 3 },
    { ...state.sessionEntry, sessionId: "other" },
  ])
    assert.deepEqual(run(opts, entry), {});
  assert.deepEqual(run(opts, undefined, "other"), {});
  assert.deepEqual(run(opts, undefined, "k", "other"), {});
  assert.deepEqual(run(opts, undefined, "k", "agent", true), {});
  assert.deepEqual(run(opts, undefined, "k", "agent", false, null), {});
  bridge.assertPrepared = () => {
    throw Error("not active");
  };
  assert.deepEqual(run(), {});
});

test("Worker coalesces only an unchanged housekeeping decision and checks admission again after the read", () => {
  const { opts, bridge, state } = ownershipFixture();
  const hook = vWorkerFlushOptions(opts, state.sessionEntry, "k", "agent", false, bridge);
  assert.equal(hook.deferPreReplyFlushNeedsByteCount, false);
  assert.equal(hook.deferPreReplyFlush(state), true);
  assert.equal(hook.deferPreReplyFlush({ ...state, tokenCount: 150000 }), true);
  for (const patch of [
    { sessionEntry: null },
    { sessionEntry: { sessionId: "s", compactionCount: 3 } },
    { sessionEntry: { sessionId: "other", compactionCount: 2 } },
    { tokenTriggered: true },
    { tokenTriggered: undefined },
    { forceFlushTranscriptBytes: 100 },
    { flushThreshold: 210000 },
    { tokenCount: 0 },
    { tokenCount: NaN },
    { tokenCount: 150001 },
  ])
    assert.equal(hook.deferPreReplyFlush({ ...state, ...patch }), false);
  const small = vWorkerFlushOptions(
    { ...opts, vGatewayMemoryOwner: { ...opts.vGatewayMemoryOwner, threshold: 100000 } },
    state.sessionEntry,
    "k",
    "agent",
    false,
    bridge,
  );
  for (const [n, want] of [
    [67232, true],
    [67233, false],
  ])
    assert.equal(
      small.deferPreReplyFlush({ ...state, flushThreshold: 100000, tokenCount: n }),
      want,
    );
  opts.abortSignal.aborted = true;
  assert.equal(hook.deferPreReplyFlush(state), false);
  opts.abortSignal.aborted = false;
  bridge.assertPrepared = () => {
    throw Error("retired");
  };
  assert.equal(hook.deferPreReplyFlush(state), false);
});

test("Worker ownership trials are private, strict and independent from the other builds", () => {
  for (const suffix of ["worker", "pro"]) {
    for (const kind of ["", "-marked", "-recall", "-pair-one", "-pair-two", "-idle"]) {
      const name = "owner" + kind + "-" + suffix;
      const a = plan(name, "baseline"),
        b = plan(name, "candidate");
      assert.deepEqual(a.env, b.env);
      assert.deepEqual(a.support, b.support);
      assert(!a.files && b.files.length === 6);
      assert.deepEqual(b.files.slice(0, 3), plan("size-" + suffix).files.slice(0, 3));
      assert(b.support.includes("lab/candidate/ttft/worker-cycle.mjs"));
      assert(b.files.every((f) => !f.target.includes("native-attempt-bridge")));
      assert.equal(b.env.ISC_FEISHU_MODE, "mock");
      assert.equal(b.env.COUNT, kind === "-idle" ? "6" : "9");
      assert.equal(b.env.FLUSH_STATE, kind === "-marked" ? "marked" : "unmarked");
      assert.equal(b.env.TTFT_FIXTURE_MEMORY, "1");
      assert.equal(b.env.TTFT_OWNER_TRIAL, "1");
      assert.equal(b.env.ARM, "worker");
      assert.equal(b.env.TEST_MODEL, suffix === "pro" ? "deepseek-v4-pro" : undefined);
    }
  }
});

test("staggered trials cover a short concurrent caller on both the original and a second runtime", () => {
  for (const route of ["worker", "vds"]) {
    const a = plan("stagger-" + route, "baseline"),
      b = plan("stagger-" + route, "candidate");
    assert.deepEqual(a.env, b.env);
    assert.deepEqual(a.support, b.support);
    assert.equal(a.env.ARM, "vds");
    assert.equal(a.env.TTFT_FOLLOWER, route);
    assert.equal(a.env.SEED_EVENTS, "87500");
    assert.equal(a.env.LANES, "2");
    assert.equal(a.env.COUNT, "9");
    assert.equal(a.env.COLD_HINT, "1");
    assert.equal(a.env.TTFT_FIXTURE_MEMORY, "1");
    assert.equal(a.env.FLUSH_STATE, "marked");
    assert(
      !a.files &&
        !b.env.NATIVE_ROWS &&
        !b.env.DIRECT &&
        !b.env.CROSSOVER &&
        !b.env.TTFT_OWNER_TRIAL,
    );
    assert.deepEqual(b.files, plan("size-unmarked").files);
  }
});

test("history observation checks original user and tool roles, in order, without exporting their text", () => {
  const pair = { code: "FRESH-BATCH", secret: "TICKET-VALUE" };
  const tests = [
    {},
    { text: "remember " + pair.code },
    { text: 'read "the record"' },
    { text: "last task" },
  ];
  const input = [
    { role: "user", content: [{ text: tests[1].text }] },
    { role: "user", content: JSON.stringify(tests[2].text) },
    { type: "function_call_output", output: [{ text: pair.secret }] },
    { role: "user", content: tests[3].text },
  ];
  const record = historyCheck({ input }, tests, pair, 8);
  assert.deepEqual(record, {
    expected: 3,
    covered: 3,
    ordered: true,
    mask: "111",
    codeInUser: true,
    codeInTool: true,
  });
  assert.equal(historyCheck({ input }, tests, pair, 2).expected, 2);
  assert.equal(historyCheck({ input: input.toReversed() }, tests, pair, 3).ordered, false);
  const counterfeit = input.map((x) => ({ ...x, role: "assistant", type: "message" }));
  const absent = historyCheck({ input: counterfeit }, tests, pair, 3);
  assert.equal(absent.covered, 0);
  assert.equal(absent.codeInUser, false);
  assert.equal(absent.codeInTool, false);
  assert.equal(absent.ordered, false);
  assert.equal(historyCheck({ input: [input[0], input[3]] }, tests, pair, 3).mask, "101");
  assert(
    !JSON.stringify(record).includes(pair.code) && !JSON.stringify(record).includes(pair.secret),
  );
});
test("same-input readback checks are opt-in and only run after the private VDS suite", () => {
  for (const sample of ["one", "two"]) {
    for (const side of ["baseline", "candidate"]) {
      const p = plan("recall-check-" + sample, side);
      assert.equal(p.env.TTFT_VERIFY_INPUT, "1");
      assert.equal(p.env.TTFT_PAIR, sample);
      assert.equal(p.env.ARM, "vds");
      assert.equal(p.env.TTFT_REGRESSION, "1");
      assert.equal(p.env.ISC_FEISHU_MODE, "mock");
      assert(p.support.includes("lab/candidate/ttft/control.mjs"));
      assert(p.support.includes("lab/candidate/ttft/paired-inputs.mjs"));
      assert(!plan("size-pair-" + sample, side).env.TTFT_VERIFY_INPUT);
    }
  }
});

test("the unique user question can precede later user context, but not come from a tool, reply or metadata", () => {
  const questions = ["first turn", "second turn"];
  const lane = (...items) => questionLane(items, questions);
  const user = (content) => ({ role: "user", content });
  const one = user("prefix first turn"),
    two = user([{ type: "input_text", text: "second turn" }]);
  const extra = user([{ type: "text", text: "extra context" }]);
  assert.equal(lane(one, extra), 0);
  assert.equal(lane(extra, two, extra), 1);
  assert.equal(lane(user([{ text: "sec" }, { text: "ond turn" }])), 1);
  assert.equal(lane(one, two), undefined);
  for (const role of ["system", "assistant", "tool", "developer"])
    assert.equal(lane({ role, content: "second turn" }, extra), undefined);
  assert.equal(lane({ ...extra, note: "first turn" }), undefined);
  assert.equal(lane(user("first"), user(" turn")), undefined);
  assert.equal(lane(user("first turn / second turn")), undefined);
});
test("a staggered mock webhook sends once per fresh connection and rejects non-mock use", async () => {
  const { Candidate } = await import("../candidate/inter-session-support.mjs");
  const { createServer } = await import("node:http");
  const sockets = new Set();
  let count = 0;
  const server = createServer((req, res) => {
    sockets.add(req.socket);
    req.resume();
    count++;
    res.end("ok");
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  try {
    const client = new Candidate({
      fake: {},
      platformMode: "mock",
      webhook: { port: server.address().port, path: "/private", token: "inert", key: "unit" },
      feishu: { appId: "unit" },
    });
    const post = () =>
      client.inject({
        chatId: "local",
        chatType: "p2p",
        sender: "local",
        text: "synthetic",
        freshConnection: true,
      });
    await post();
    await post();
    assert.equal(sockets.size, 2);
    client.fake = null;
    await assert.rejects(post, /private mock/u);
    assert.equal(count, 2);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("three cold sessions keep the same memory settings and upstream checks in separate gateways", () => {
  for (const state of ["marked", "unmarked"]) {
    const preset = "size-three-" + state;
    const a = plan(preset, "baseline"),
      b = plan(preset, "candidate");
    assert.deepEqual(a.env, b.env);
    assert.deepEqual(a.support, b.support);
    assert(a.support.includes("lab/candidate/ttft/fixture-memory.mjs"));
    assert(
      !a.files && !b.env.DIRECT && !b.env.NATIVE_ROWS && !b.env.CROSSOVER && !b.env.TTFT_FOLLOWER,
    );
    assert.equal(a.env.ARM, "vds");
    assert.equal(a.env.FLUSH_STATE, state);
    assert.equal(a.env.LANES, "3");
    assert.equal(a.env.SEED_EVENTS, "87500");
    assert.equal(a.env.COUNT, "9");
    assert.equal(a.env.COLD_HINT, "1");
    assert.equal(a.env.TTFT_FIXTURE_MEMORY, "1");
    assert.deepEqual(b.files, plan("size-unmarked").files);
    assert.throws(() => plan(preset, "candidate", "ABBA"));
  }
});

test("simultaneous memory checks require each distinct session and its actual byte trigger", async () => {
  const { verifyThreeDeferrals } = await import("../candidate/ttft/fixture-memory.mjs");
  const { createHash } = await import("node:crypto");
  const rooms = ["direct", "group1", "group2"].map((key) => ({ key }));
  const ds = rooms.map(({ key }, n) => ({
    phase: "deferred",
    trigger: "transcript_bytes",
    session: createHash("sha256").update(key).digest("hex").slice(0, 12),
    tokens: 500 + n,
    threshold: 20000,
    idleMs: 120000,
  }));
  const ok = verifyThreeDeferrals(rooms, [ds[2], ds[0], ds[1]], true);
  assert.deepEqual(
    ok.map((r) => r.memoryPolicy.tokens),
    [500, 501, 502],
  );
  assert(ok.every((r) => r.sizeDeferred === 1 && !Object.hasOwn(r, "session")));
  assert.deepEqual(
    verifyThreeDeferrals(rooms, [], false),
    rooms.map(() => ({ sizeDeferred: 0 })),
  );
  assert.throws(() => verifyThreeDeferrals(rooms, ds, false));
  assert.throws(() => verifyThreeDeferrals(rooms, [], true));
  assert.throws(() => verifyThreeDeferrals(rooms, [ds[0], ds[2], ds[0]], true));
  assert.throws(() => verifyThreeDeferrals([rooms[0], rooms[0], rooms[2]], ds, true));
  for (const patch of [
    { trigger: "tokens" },
    { session: "different" },
    { phase: "ran" },
    { tokens: 0 },
    { tokens: 20000 },
    { threshold: null },
    { idleMs: 1 },
  ]) {
    assert.throws(() => verifyThreeDeferrals(rooms, [ds[0], { ...ds[1], ...patch }, ds[2]], true));
  }
});

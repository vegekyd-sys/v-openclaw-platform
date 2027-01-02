// Matched synthetic long-history regressions. Never retain prompt, model output or a file value.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
const digest = (value) => createHash("sha256").update(value).digest("hex");

export function matchedInputs(sample) {
  assert(["one", "two"].includes(sample));
  const code = (purpose, size) =>
    digest("ttft-v1/" + sample + "/" + purpose)
      .slice(0, size)
      .toUpperCase();
  return {
    code: code("batch", 10),
    secret: code("file", 12),
    archive: [code("before", 8), code("after", 8)],
  };
}

export function policyHash(body, id, sessionId) {
  assert.match(id, /^candidate-[a-f0-9-]{36}$/u);
  const input = body.input ?? body.messages ?? [];
  const control = input.filter((x) => x.role === "system" || x.role === "developer");
  assert(body.instructions || control.length > 0);
  const policy = JSON.stringify({ instructions: body.instructions, control });
  // Preserve every block. Record exact hashes too. Only replace this run ID and ISO-style clocks.
  const normalized = policy
    .replaceAll(id, "@trial@")
    .replace(
      /\b\d{4}-\d{2}-\d{2}[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)?/gu,
      "@clock@",
    );
  // Compare the entire ordered instruction envelope with only isolated workspace
  // names and typed transport message IDs substituted. Keep clocks, roles, nested
  // IDs, formatting, and every byte of text. Never mutate the outbound payload.
  const ids = new Map();
  const scoped = control.map((x) => {
    if (
      x.type !== "message" ||
      typeof x.id !== "string" ||
      !/^msg_[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u.test(x.id)
    ) {
      return x;
    }
    if (!ids.has(x.id)) ids.set(x.id, ids.size);
    return { ...x, id: "@input-message-" + ids.get(x.id) + "@" };
  });
  const envelope = JSON.stringify({ instructions: body.instructions, control: scoped });
  const pathBound = new RegExp("/" + id + "(?=/)", "gu");
  const pathScoped = envelope.replace(pathBound, "/@trial@");
  let runtimeRefs = 0;
  let runtimeScoped = pathScoped;
  if (
    typeof sessionId === "string" &&
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u.test(sessionId)
  ) {
    const adjusted = scoped.map((block) => {
      if (block.role !== "system" || typeof block.content !== "string") return block;
      const content = block.content.replace(
        /^(Runtime: [^\r\n]*? \| sessionId=)([0-9a-f-]{36})(?= \| )/gmu,
        (match, prefix, observed) => {
          if (observed !== sessionId) return match;
          runtimeRefs++;
          return prefix + "@registered-session@";
        },
      );
      return { ...block, content };
    });
    runtimeScoped = JSON.stringify({ instructions: body.instructions, control: adjusted }).replace(
      pathBound,
      "/@trial@",
    );
  }
  return {
    runtimeRefs,
    runtimeScoped: digest(runtimeScoped),
    workspaceRefs: (policy.match(pathBound) ?? []).length,
    messageIds: ids.size,
    envelope: digest(envelope),
    scoped: digest(pathScoped),
    controlBytes: Buffer.byteLength(policy),
    literal: digest(policy),
    normalized: digest(normalized),
    controlBlocks: control.length,
    tools: digest(JSON.stringify(body.tools ?? [])),
    parameters: digest(
      JSON.stringify({
        model: body.model,
        stream: body.stream,
        reasoning: body.reasoning,
        effort: body.reasoning_effort,
        mode: body.thinking,
        temperature: body.temperature,
        parallel: body.parallel_tool_calls,
        choice: body.tool_choice,
        top: body.top_p,
        max: body.max_tokens,
        maxOutput: body.max_output_tokens,
      }),
    ),
  };
}

export function pairedTrial(c, native, tests, params) {
  assert(c.fake && c.platformMode === "mock" && params.lanes === 1 && params.rows === 24000);
  assert.equal(process.env.TTFT_REGRESSION, "1");
  assert.equal(process.env.TTFT_FIXTURE_MEMORY, "1");
  assert.equal(process.env.FLUSH_STATE, "unmarked");
  assert.equal(process.env.COLD_HINT, "1");
  assert.equal(Boolean(native), c.harness === "vds");
  if (native) assert.match(native.archiveDigest, /^[a-f0-9]{64}$/u);
  const fixture = {
    sample: process.env.TTFT_PAIR,
    questions: digest(JSON.stringify(tests)),
    archive: native?.archiveDigest,
  };
  params.emit({ fixtureMatch: fixture });
  const audit =
    process.env.TTFT_VERIFY_INPUT === "1"
      ? repeatedReadback(c, tests, fixture, params.emit)
      : undefined;
  const record = (body, round, call, wire) => {
    audit?.sample(body, round, call, wire);
    params.emit({
      policy: { round, call, ...policyHash(body, process.env.VLAB_CANDIDATE_ID, params.sessionId) },
    });
  };
  if (audit) record.confirm = audit.run;
  return record;
}

// We never extract a real user session. Only the explicitly selected private fixture
// has a deterministic batch, tool file and known set of synthetic user messages.
export function historyCheck(body, tests, pair, round) {
  const items = body.input ?? body.messages ?? [];
  const count = Math.min(tests.length - 1, round);
  const content = (x) =>
    typeof x === "string" ? x : Array.isArray(x) ? x.map(content).join("") : (x?.text ?? "");
  const users = items.filter((x) => x.role === "user").map((x) => content(x.content));
  const outputs = items
    .filter(
      (x) =>
        x.role === "tool" || ["function_call_output", "custom_tool_call_output"].includes(x.type),
    )
    .map((x) => content(x.output ?? x.content));
  let covered = 0,
    last = -1,
    ordered = true;
  const mask = [];
  for (const test of tests.slice(1, count + 1)) {
    const plain = test.text;
    const encoded = JSON.stringify(plain).slice(1, -1);
    const index = users.findIndex((s) => s.includes(plain) || s.includes(encoded));
    mask.push(index >= 0 ? "1" : "0");
    if (index >= 0) covered++;
    if (index <= last) ordered = false;
    last = index;
  }
  return {
    expected: count,
    covered,
    ordered,
    mask: mask.join(""),
    codeInUser: users.some((s) => s.includes(pair.code)),
    codeInTool: outputs.some((s) => s.includes(pair.secret)),
  };
}

// Re-evaluate the exact captured synthetic JSON in memory. Only the response text
// is scored. No follow-up, tool execution, channel delivery or history write.
export function repeatedReadback(c, tests, fixture, emit) {
  assert.equal(process.env.TTFT_VERIFY_INPUT, "1");
  assert.equal(process.env.ISC_FEISHU_MODE, "mock");
  assert.equal(process.env.SCENARIO, "burst");
  assert.equal(c.harness, "vds");
  assert(c.fake && c.platformMode === "mock" && fixture.archive);
  const pair = matchedInputs(fixture.sample);
  assert(
    tests.length === 9 && tests[1].text.includes(pair.code) && tests[5].secret === pair.secret,
  );
  const cases = [];
  let seen = 0;
  return {
    sample(body, round, call, wire) {
      assert.equal(wire.route, "/v1/responses");
      assert.equal(body.model, "deepseek-flash");
      assert.equal(body.stream, true);
      assert.equal(wire.effort, "high");
      assert.match(wire.originalDigest, /^[a-f0-9]{64}$/u);
      const text = JSON.stringify(body);
      const payload = digest(text);
      const row = {
        round,
        call,
        original: wire.originalDigest,
        payload,
        ...historyCheck(body, tests, pair, round),
      };
      seen++;
      emit({ delivery: row });
      if (call === 0 && ["constraints", "after-distraction"].includes(tests[round]?.task)) {
        cases.push({ round, text, wire, payload });
      }
    },
    async run() {
      assert.equal(cases.length, 2);
      assert.equal(seen, 12);
      const { measureControl } = await import("./control.mjs");
      for (const { round, text, wire, payload } of cases) {
        assert.equal(wire.status, 200);
        assert(wire.completeArchive && wire.textAt);
        const req = JSON.parse(text);
        for (let replicate = 1; replicate <= 3; replicate++) {
          assert(digest(JSON.stringify(req)) === payload);
          await measureControl({
            req,
            route: wire.route,
            key: c.env.DEEPSEEK_API_KEY,
            want: tests[round].want,
            fields: { round, replicate, payload },
            emit: (t) => emit({ repeated: t }),
          });
        }
      }
    },
  };
}

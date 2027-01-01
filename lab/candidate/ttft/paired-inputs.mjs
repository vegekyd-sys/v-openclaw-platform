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
  return (body, round, call) => {
    params.emit({
      policy: { round, call, ...policyHash(body, process.env.VLAB_CANDIDATE_ID, params.sessionId) },
    });
  };
}

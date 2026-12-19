// Run both artifacts on separate synthetic SQLite sessions in the disposable Candidate.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const runtime = process.env.VLAB_CANDIDATE_RUNTIME;
assert(runtime);
// This test needs only private SQLite state, never the mirror's plugins or credentials.
process.env.OPENCLAW_CONFIG_PATH = join(process.cwd(), "mirror-tail-config.json");
writeFileSync(process.env.OPENCLAW_CONFIG_PATH, "{}", { flag: "wx" });
const dist = join(runtime, "openclaw/dist");
const worker = join(runtime, "production-worker");
const read = (path, hash) => {
  const source = readFileSync(path, "utf8");
  assert.equal(createHash("sha256").update(source).digest("hex"), hash, path);
  return source;
};
const [file] = JSON.parse(readFileSync("lab/mirror-tail.plan.json")).files;
const original = read(join(runtime, file.target), file.before);
const candidate = read(file.source, file.after);
const { _: replaceSessionEntry } = await import(
  join(dist, "session-accessor.sqlite-entry-BlklNPKQ.js")
);
const storePath = join(process.env.OPENCLAW_STATE_DIR, "agents/test/sessions/sessions.json");
const marker = "old-payload-unique-to-this-test-";

async function exercise(source, arm) {
  const path = join(dist, "mirror-tail-" + arm + ".js");
  writeFileSync(path, source, { flag: "wx" });
  const { t: append } = await import(path);
  const scope = { sessionKey: "agent:test:mirror-" + arm, storePath };
  await replaceSessionEntry(scope, { sessionId: arm, updatedAt: Date.now() });
  const add = async (text) => {
    const result = await append({ ...scope, text });
    assert.equal(result.ok, true, result.reason);
    assert.ok(result.messageId);
    return result.messageId;
  };
  await add(marker + "x".repeat(512 * 1024));
  const latest = await add("delivered");
  const parse = JSON.parse;
  let oldPayloadParses = 0;
  try {
    JSON.parse = (raw, reviver) => {
      if (typeof raw === "string" && raw.includes(marker)) oldPayloadParses++;
      return parse(raw, reviver);
    };
    assert.equal(await add("delivered"), latest);
  } finally {
    JSON.parse = parse;
  }
  assert.notEqual(await add("different"), latest);
  console.log(JSON.stringify({ arm, oldPayloadParses }));
  return oldPayloadParses;
}

assert.ok((await exercise(original, "before")) > 0);
assert.equal(await exercise(candidate, "after"), 0);

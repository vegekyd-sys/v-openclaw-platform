// Seed a private Codex thread through its native history interface *once*, on the discarded
// warm-up turn. The turn/start payload and all subsequent requests are built by Codex itself.
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import { archive } from "./length.mjs";

export function installNativeHistory(c, rows, pair) {
  assert(c.fake && c.platformMode === "mock");
  assert.equal(c.harness, "vds");
  assert.equal(process.env.SCENARIO, "burst");
  assert.equal(process.env.LANES, "1");
  assert([21250, 41000, 41250].includes(rows));
  const id = process.env.VLAB_CANDIDATE_ID;
  assert.match(id, /^candidate-[a-f0-9-]{36}$/u);
  const root = "/srv/vlab-production-mirror/labs/candidate-tests/runs/" + id + "/data";
  assert.equal(realpathSync(c.stateDir), join(root, "state"));
  const projects = join(c.stateDir, "npm/projects");
  const choices = readdirSync(projects).filter((s) => s.startsWith("openclaw-codex-"));
  assert.equal(choices.length, 1);
  const file = join(
    projects,
    choices[0],
    "node_modules/@openclaw/codex/dist/run-attempt-D1hJO4fX.js",
  );
  assert.equal(realpathSync(file), file);
  assert.equal(statSync(file).nlink, 1);
  const original = readFileSync(file, "utf8");
  assert.equal(
    createHash("sha256").update(original).digest("hex"),
    "afa303d5897515ee65c8a42c3c5c12bf547b95eba7c305ef9863e41443eaeb72",
  );
  const tags = ["青桐", "蓝鹊"].map((name, i) => ({
    name,
    value: pair?.archive[i] ?? randomBytes(4).toString("hex").toUpperCase(),
  }));
  const lines = archive(rows).split("\n");
  for (const [i, tag] of tags.entries())
    lines.splice(
      Math.floor(lines.length * (i ? 0.68 : 0.33)),
      0,
      "独立核验记录，" + tag.name + "批次校验码为 " + tag.value + "。",
    );
  const text = "这是一份合成发运档案，供之后查询。只按最新问题回答。\n" + lines.join("\n");
  const items = [
    { type: "message", role: "user", content: [{ type: "input_text", text }] },
    { type: "message", role: "assistant", content: [{ type: "output_text", text: "已收到。" }] },
  ];
  const source = join(root, "ttft-synthetic-native.json");
  writeFileSync(source, JSON.stringify(items), { flag: "wx", mode: 0o600 });
  const anchor =
    'const startedTurn = assertCodexTurnStartResponse(await resourceState.client.request("turn/start", turnStartParams, {';
  assert.equal(original.split(anchor).length, 2);
  const replacement = `
    if(!ttftPreloaded){
      ttftPreloaded=true;
      const seeded=JSON.parse((await import('node:fs')).readFileSync(${JSON.stringify(source)},'utf8'));
      await resourceState.client.request("thread/inject_items",{threadId:resourceState.thread.threadId,items:seeded},{timeoutMs:90000});
      console.error('[ttft-injection] '+JSON.stringify({items:seeded.length}));
    }
    ${anchor}`;
  writeFileSync(file, "let ttftPreloaded=false;\n" + original.replace(anchor, () => replacement));
  return {
    rows,
    archiveDigest: pair && createHash("sha256").update(text).digest("hex"),
    check(body) {
      const messages = body.input ?? [];
      const present = messages.some(
        (m) =>
          m.role === "user" &&
          Array.isArray(m.content) &&
          m.content.some((x) => typeof x.text === "string" && x.text.includes(text)),
      );
      return present;
    },
    query(index) {
      const tag = tags[index];
      return {
        task: "long-recall",
        text: "档案中" + tag.name + "批次校验码是什么？请原样只回复校验码，不用工具。",
        want: tag.value,
      };
    },
  };
}

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const sha = (value) => createHash("sha256").update(value).digest("hex");

test("cron executor differs from the captured runtime only at the recorder input and crypto import", () => {
  const [file] = JSON.parse(read("lab/cron-turn.plan.json")).files;
  const candidate = read(file.source);
  assert.equal(sha(candidate), file.after);
  const original = candidate
    .replace(
      'import { createHash, randomUUID } from "node:crypto";',
      'import { createHash } from "node:crypto";',
    )
    .replace(
      "input: { text: promptText, idempotencyKey: randomUUID() },",
      "input: { text: promptText },",
    );
  assert.equal(sha(original), "ccee935666973bfc37368a4cd7c2977a8f4f74309a06418f6aceaedc512e7467");
  assert.equal(sha(original), file.before);
  assert.notEqual(file.after, file.before);
  const { entries } = JSON.parse(read("release/source-map.json"));
  const row = entries.find((x) => x.layer === "core" && x.sha256 === file.after);
  assert.equal(row?.path, file.target.slice("openclaw/dist/".length));
  assert.match(row.source, /^versa:[0-9a-f]{40}$/);
});

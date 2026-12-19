import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const sha = (value) => createHash("sha256").update(value).digest("hex");

test("only the active-tail lookup differs from the captured transcript module", () => {
  const { files } = JSON.parse(read("lab/mirror-tail.plan.json"));
  assert.equal(files.length, 1);
  const [file] = files;
  assert.equal(file.target, "openclaw/dist/transcript-DhHr8x2-.js");
  const candidate = read(file.source);
  assert.equal(sha(candidate), file.after);
  const start = candidate.indexOf("\tlet visibleEvents;", candidate.indexOf("async function readLatestVisibleTranscriptMessage(scope)"));
  const fallback = candidate.indexOf("\t\tconst events = await loadTranscriptEvents(scope)", start);
  const end = candidate.indexOf("\t}\n\tfor (const event of visibleEvents.toReversed())", fallback);
  assert.ok(start > 0 && fallback > start && end > fallback);
  const lookup = candidate.slice(start, fallback);
  assert.match(lookup, /readSessionTranscriptMessageEventPage\(scope, \{\s*maxMessages: 1,\s*offset: 0\s*\}/);
  assert.match(lookup, /if \(!isSessionTranscriptProjectionUnavailableError\(error\)\) throw error;/);
  const oldLookup = candidate.slice(fallback, end)
    .replace(/^\t/gm, "")
    .replace("\tvisibleEvents =", "\tconst visibleEvents =");
  const original = candidate.slice(0, start) + oldLookup + candidate.slice(end + 3);
  assert.equal(sha(original), "7bc5f10715e649052a5a06637910a1fd950c4322b58329161ac9f19b7b76bf6e");
  assert.equal(sha(original), file.before);
  assert.notEqual(file.after, file.before);
  const { entries } = JSON.parse(read("release/source-map.json"));
  const row = entries.find((x) => x.layer === "core" && x.sha256 === file.after);
  assert.equal(row?.path, file.target.slice("openclaw/dist/".length));
  assert.match(row.source, /^versa:[0-9a-f]{40}$/);
});

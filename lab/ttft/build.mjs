import { modelContext } from "./model-context.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

export const sha = (data) => createHash("sha256").update(data).digest("hex");
function replace(src, from, to) {
  assert.equal(src.split(from).length, 2, "unexpected anchor: " + from.slice(0, 76));
  return src.replace(from, () => to);
}

function context(src) {
  src = replace(
    src,
    'const metadata = executeSqliteQuerySync(projection.database.db, db.selectFrom("session_transcript_active_events as active")',
    'const metadata = iterateSqliteQuerySync(projection.database.db, db.selectFrom("session_transcript_active_events as active")',
  );
  src = replace(
    src,
    '.where("active.context_eligible", "=", 1).orderBy("active.active_position", "desc").limit(maxEvents + 1)).rows;',
    '.where("active.active_position", ">=", 0).where("active.context_eligible", "=", 1).orderBy("active.active_position", "desc").limit(maxEvents + 1));\n\t\tlet truncated = false;',
  );
  src = replace(
    src,
    "if (selectedSequences.length >= maxEvents || serializedBytes + row.serialized_bytes > maxBytes) break;",
    "if (selectedSequences.length >= maxEvents || serializedBytes + row.serialized_bytes > maxBytes) {\n\t\t\t\ttruncated = true;\n\t\t\t\tbreak;\n\t\t\t}",
  );
  src = replace(
    src,
    'db.selectFrom("transcript_event_identities as identity").innerJoin("session_transcript_active_events as active", (join) => join.onRef("active.session_id", "=", "identity.session_id").onRef("active.event_seq", "=", "identity.seq")).select((eb) => ["identity.seq",',
    'db.selectFrom("transcript_event_identities as identity").crossJoin("session_transcript_active_events as active").whereRef("active.session_id", "=", "identity.session_id").whereRef("active.event_seq", "=", "identity.seq").select((eb) => ["identity.seq",',
  );
  src = replace(
    src,
    "truncated: boundaryOmitted || metadata.length > selectedSequences.length",
    "truncated: boundaryOmitted || truncated",
  );
  // Both snapshot providers pass their original fenced query and open SQLite handle.
  // Keep V's window fast path, fallback, admission validation and transaction boundaries intact.
  const begin = src.indexOf("/** Read a transient context without opening");
  const end = src.indexOf("//#region V context-window-read-v1:", begin);
  assert(begin > 0 && end > begin);
  src = replace(src, src.slice(begin, end), modelContext);
  for (const level of [3, 2]) {
    const ws = "\t".repeat(level);
    const first = src.indexOf(
      "\n" + ws + "const readPayload = prepareSqliteQuerySync(database.db,",
    );
    const last = src.indexOf("\n" + ws + "});", first);
    assert(first > 0 && last > first);
    const prior = src.slice(first, last);
    assert(
      prior.includes("projectModelContextEventSql(") &&
        prior.includes("readEntry: (entry, omitCheckpoint = false)"),
    );
    assert.equal(prior.includes("reading = true;"), level === 3);
    const lines = [
      ...(level === 3 ? ["reading = true;"] : []),
      "return read({",
      "\theader: header ? JSON.parse(header.event_json) : void 0,",
      "\tentries,",
      "\tdb: database.db,",
      "\tbase",
    ];
    src = replace(src, prior, lines.map((x) => "\n" + ws + x).join(""));
  }
  return src;
}

function memory(src) {
  const start = "\tconst shouldReadTurnTaint = Boolean(entry);";
  const end = "\tconst transcriptByteSize = sessionLogSnapshot?.byteSize;";
  assert(src.indexOf(start) > 0 && src.indexOf(end, src.indexOf(start)) > 0);
  const input = src.slice(src.indexOf(start), src.indexOf(end, src.indexOf(start)));
  src = replace(
    src,
    input,
    `\tconst logScope = {
\t\tagentId: params.followupRun.run.agentId,
\t\tsessionId: params.followupRun.run.sessionId,
\t\tsessionKey: params.sessionKey ?? params.followupRun.run.sessionKey,
\t\tstorePath: params.storePath
\t};
\tconst sessionLogSnapshot = shouldReadTranscript || shouldCheckTranscriptSizeForForcedFlush ? readSessionLogSnapshot({
\t\t...logScope,
\t\tincludeByteSize: shouldCheckTranscriptSizeForForcedFlush,
\t\tincludeTurnTaint: shouldReadTranscript,
\t\tincludeUsage: shouldReadTranscript
\t}) : void 0;
`,
  );
  const anchor = "\tlogVerbose(`memoryFlush triggered:";
  src = replace(
    src,
    anchor,
    `\tconst turnTainted = sessionLogSnapshot?.turnTainted ?? (shouldCheckTranscriptSizeForForcedFlush && transcriptByteSize === void 0 || readSessionLogSnapshot({
\t\t...logScope,
\t\tincludeByteSize: false,
\t\tincludeTurnTaint: true,
\t\tincludeUsage: false
\t}).turnTainted !== false);
` + anchor,
  );
  return replace(
    src,
    "!params.followupRun.run.senderIsOwner || sessionLogSnapshot?.turnTainted === true",
    "!params.followupRun.run.senderIsOwner || turnTainted",
  );
}

export const patches = [
  {
    file: "session-manager-CNTG_BAJ.js",
    source: "context-window-read",
    before: "84317e326ad0f19575f7d6cfc5482f2a6f8c5b9f29004411a51ede68e4935edf",
    patch: context,
  },
  {
    file: "agent-runner-memory-7VF-zwNt.js",
    source: "flush-stats",
    before: "b1b929b080325d6dd36e196b0249da0333942ebdad996ec65333bcfdd09abe10",
    patch: memory,
  },
];
export function applyPatch(spec, input) {
  assert.equal(sha(input), spec.before, "Unexpected source hash for " + spec.file);
  return spec.patch(input);
}
export function artifact(spec) {
  const url = new URL("../release-files/" + spec.source + "/" + spec.file, import.meta.url);
  const input = readFileSync(url, "utf8");
  return { input, output: applyPatch(spec, input) };
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const dir = "lab/release-files/ttft";
  mkdirSync(join(root, dir), { recursive: true });
  const files = patches.map((spec) => {
    const { output } = artifact(spec);
    const source = dir + "/" + spec.file;
    writeFileSync(join(root, source), output);
    return {
      source,
      target: "openclaw/dist/" + spec.file,
      before: spec.before,
      after: sha(output),
    };
  });
  console.log(JSON.stringify({ files }, null, 2));
}

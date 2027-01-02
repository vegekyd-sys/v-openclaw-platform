// Independently selectable second optimization. Leave the history-only build reproducible.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { artifact, patches, sha } from "./build.mjs";

function replace(src, from, to) {
  assert.equal(src.split(from).length, 2, "unexpected threshold anchor: " + from.slice(0, 60));
  return src.replace(from, () => to);
}
function accessor(src) {
  const start = src.indexOf("function readVisibleTranscriptStats(projection) {");
  const end = src.indexOf("\n\treturn {", start);
  assert(start > 0 && end > start);
  const pre = src.slice(start, end);
  const selection = pre.slice(
    pre.indexOf(".select((eb)"),
    pre.indexOf('.where("active.session_id"'),
  );
  assert(selection.includes("OCTET_LENGTH(event.event_json)"));
  const base = replace(pre.slice(0, pre.indexOf("\n\tconst row = ")), selection, "");
  const rows = replace(base, "readVisibleTranscriptStats", "visibleTranscriptRows");
  src = replace(
    src,
    pre,
    [
      rows,
      '\treturn { window, rows: window ? base.where("active.active_position", ">", window.boundaryActivePosition) : base };',
      "}",
      "function visibleTranscriptBytesAtLeast(projection, threshold) {",
      "\tconst { window, rows } = visibleTranscriptRows(projection);",
      "\tlet bytes = window?.contextPrefixSizeBytes ?? 0;",
      "\tif (bytes >= threshold) return true;",
      "\tconst first = (window?.boundaryActivePosition ?? -1) + 1;",
      "\tlet end = projection.state.activeEventCount;",
      "\tlet span = 32;",
      "\twhile (end > first) {",
      "\t\tconst start = Math.max(first, end - span);",
      '\t\tconst row = executeSqliteQueryTakeFirstSync(projection.database.db, rows.select(sql`SUM(OCTET_LENGTH(event.event_json) + 1)`.as("size_bytes")).where("active.active_position", ">=", start).where("active.active_position", "<", end));',
      "\t\tbytes += row?.size_bytes ?? 0;",
      "\t\tif (bytes >= threshold) return true;",
      "\t\tend = start;",
      "\t\tspan = Math.min(span * 2, 2048);",
      "\t}",
      "\treturn false;",
      "}",
      "function readVisibleTranscriptStats(projection) {",
      "\tconst { window, rows } = visibleTranscriptRows(projection);",
      "\tconst row = executeSqliteQueryTakeFirstSync(projection.database.db, rows" +
        selection +
        ");",
    ].join("\n"),
  );
  const anchor = "function readSessionTranscriptActiveStats(scope) {";
  return replace(
    src,
    anchor,
    [
      "export function sessionTranscriptActiveBytesAtLeast(scope, threshold) {",
      "\treturn withCurrentProjectionSnapshot(scope, (projection) => visibleTranscriptBytesAtLeast(projection, threshold));",
      "}",
      anchor,
    ].join("\n"),
  );
}
function memory(src) {
  src = replace(
    src,
    'import { r as logVerbose } from "./globals-Dl0PaL2u.js";',
    'import { r as logVerbose, i as shouldLogVerbose } from "./globals-Dl0PaL2u.js";',
  );
  src = replace(
    src,
    "s as readSessionTranscriptActiveStats }",
    "s as readSessionTranscriptActiveStats, sessionTranscriptActiveBytesAtLeast }",
  );
  src = replace(
    src,
    "if (options.includeByteSize) {",
    "if (options.byteThreshold !== void 0) snapshot.thresholdReached = sessionTranscriptActiveBytesAtLeast(scope, options.byteThreshold);\n\t\telse if (options.includeByteSize) {",
  );
  const inclusion = "includeByteSize: shouldCheckTranscriptSizeForForcedFlush,";
  src = replace(
    src,
    inclusion,
    inclusion +
      '\n\t\tbyteThreshold: shouldCheckTranscriptSizeForForcedFlush && !shouldLogVerbose() && (typeof params.deferPreReplyFlush !== "function" || params.deferPreReplyFlushNeedsByteCount === false) ? forceFlushTranscriptBytes : void 0,',
  );
  src = replace(
    src,
    'const shouldForceFlushByTranscriptSize = typeof transcriptByteSize === "number" && transcriptByteSize >= forceFlushTranscriptBytes;',
    'const shouldForceFlushByTranscriptSize = sessionLogSnapshot?.thresholdReached ?? (typeof transcriptByteSize === "number" && transcriptByteSize >= forceFlushTranscriptBytes);',
  );
  src = replace(
    src,
    'typeof transcriptByteSize !== "number" ? "transcript-stats-unavailable"',
    'typeof transcriptByteSize !== "number" && sessionLogSnapshot?.thresholdReached === void 0 ? "transcript-stats-unavailable"',
  );
  return replace(
    src,
    "transcriptByteSize === void 0 || readSessionLogSnapshot({",
    "transcriptByteSize === void 0 && sessionLogSnapshot?.thresholdReached === void 0 || readSessionLogSnapshot({",
  );
}
function runner(src) {
  const body = src.slice(src.indexOf("async function deferPreReplyMemoryFlush(ctx) {"));
  const hook = body.slice(0, body.indexOf("\n}"));
  assert.equal(hook.match(/\bflushState\b/gu)?.length, 8);
  assert.deepEqual(
    Array.from(hook.matchAll(/\bflushState\.(\w+)/gu), (x) => x[1]),
    [
      "tokenCount",
      "flushThreshold",
      "sessionEntry",
      "tokenCount",
      "flushThreshold",
      "tokenTriggered",
    ],
  );
  const anchor = "deferPreReplyFlush: (flushState) => deferPreReplyMemoryFlush({";
  return replace(src, anchor, "deferPreReplyFlushNeedsByteCount: false,\n\t\t" + anchor);
}
export const thresholdPatches = [
  patches[0],
  { ...patches[1], patch: (src) => memory(patches[1].patch(src)) },
  {
    file: "session-accessor-K0XuW6ln.js",
    source: "recovery-alias-narrow",
    before: "1e8c641dea0e3df52b5f340131ca86e9c96c3abab88af2154e2787ee604f5d87",
    patch: accessor,
  },
  {
    file: "agent-runner.runtime-CAdsMsQt.js",
    source: "run-start-phases",
    before: "94b1522e19098deddd841ce1816b8ce63e45e50c38cddf5b40615aa976d2f0ab",
    patch: runner,
  },
];
export function buildThreshold(outputRoot = fileURLToPath(new URL("../../", import.meta.url))) {
  const dir = "tmp/ttft/threshold-build";
  mkdirSync(join(outputRoot, dir), { recursive: true });
  return thresholdPatches.map((spec) => {
    const { output } = artifact(spec);
    const source = dir + "/" + spec.file;
    writeFileSync(join(outputRoot, source), output);
    return {
      source,
      target: "openclaw/dist/" + spec.file,
      before: spec.before,
      after: sha(output),
    };
  });
}
if (process.argv[1] === fileURLToPath(import.meta.url))
  console.log(JSON.stringify({ files: buildThreshold() }, null, 2));

// Diagnostic plan only. Compare both read implementations at the very same admission, before building
// the context. This extra work invalidates end-to-end timings. Use uninstrumented plans for those.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

export function pairHistory(c) {
  assert(c.fake && c.platformMode === "mock");
  const id = process.env.VLAB_CANDIDATE_ID;
  assert.match(id, /^candidate-[a-f0-9-]{36}$/u);
  const name = "session-manager-CNTG_BAJ.js";
  const file = path.join(c.dist, name);
  assert.equal(
    realpathSync(file),
    "/srv/vlab-production-mirror/labs/candidate-tests/runs/" +
      id +
      "/runtime/openclaw/dist/" +
      name,
  );
  const old = readFileSync(
    new URL("../../release-files/context-window-read/" + name, import.meta.url),
    "utf8",
  );
  assert.equal(
    createHash("sha256").update(old).digest("hex"),
    "84317e326ad0f19575f7d6cfc5482f2a6f8c5b9f29004411a51ede68e4935edf",
  );
  const active = readFileSync(file, "utf8");
  const fn = "readSessionTranscriptBoundedActiveContextCore";
  const anchor = "function " + fn + "(scope, options) {";
  const reference = old.slice(
    old.indexOf(anchor),
    old.indexOf("\n//#endregion", old.indexOf(anchor)),
  );
  assert(reference.includes("metadata.length > selectedSequences.length"));
  assert.equal(active.split(anchor).length, 2);
  assert(active.includes("truncated: boundaryOmitted || truncated"));
  const code = `
import { isDeepStrictEqual as ttftEqual } from 'node:util';
${reference.replace(fn, "ttftReference")}
let ttftCounter=0;
function ${fn}(scope,options){
  if (!options.maxBytes || options.maxBytes<500000 || ttftCounter>=20) return ttftCandidate(scope,options);
  const i=ttftCounter++;
  let ref,current;
  const trial={i,order:i%2?'AB':'BA'};
  for(const arm of trial.order){
    const start=performance.now();
    const data=arm==='A'?ttftReference(scope,options):ttftCandidate(scope,options);
    trial[arm]=Math.round(10*(performance.now()-start))/10;
    if(arm==='A')ref=data;else current=data;
  }
  trial.equal=ttftEqual(ref,current);
  trial.count=current.events.length;
  trial.bytes=current.serializedBytes;
  trial.total=current.totalEvents;
  trial.truncated=current.truncated;
  trial.boundaries=current.boundaryCount;
  console.error('[ttft-pair] '+JSON.stringify(trial));
  if(!trial.equal) throw Error('history read mismatch');
  return current;
}
${anchor.replace(fn, "ttftCandidate")}`;
  writeFileSync(
    file,
    active.replace(anchor, () => code),
  );
}

// A middle-of-run crossover removes boot, host and network drift from the A/B comparison.
// Both arms pay the same marker read. Never install this code outside an isolated candidate.
export function crossover(c) {
  assert(c.fake && c.platformMode === "mock");
  const id = process.env.VLAB_CANDIDATE_ID;
  assert.match(id, /^candidate-[a-f0-9-]{36}$/u);
  const root = "/srv/vlab-production-mirror/labs/candidate-tests/runs/" + id;
  const marker = path.join(root, "data", "ttft-arm");
  assert.equal(realpathSync(process.env.VLAB_CANDIDATE_DATA), path.dirname(marker));
  const sources = [
    [
      "context-window-read",
      "session-manager-CNTG_BAJ.js",
      "function readSessionTranscriptBoundedActiveContextCore(scope, options) {",
      "\n//#region src/agents/sessions/session-manager-core.ts",
      [
        ["readSessionTranscriptBoundedActiveContextCore", "history"],
        ["readSessionTranscriptModelContext", "full"],
        ["readSessionTranscriptContextMessages", "native"],
      ],
    ],
    [
      "flush-stats",
      "agent-runner-memory-7VF-zwNt.js",
      "async function runMemoryFlushIfNeeded(params) {",
      "\nasync function recordMemoryFlushFailure(",
      [["runMemoryFlushIfNeeded", "flush"]],
    ],
  ];
  for (const [folder, file, anchor, end, functions] of sources) {
    const target = path.join(c.dist, file);
    assert.equal(realpathSync(target), path.join(root, "runtime/openclaw/dist", file));
    const prior = readFileSync(
      new URL("../../release-files/" + folder + "/" + file, import.meta.url),
      "utf8",
    );
    const active = readFileSync(target, "utf8");
    const slice = (s) => {
      assert.equal(s.split(anchor).length, 2);
      const from = s.indexOf(anchor),
        to = s.indexOf(end, from);
      assert(to > from);
      return s.slice(from, to);
    };
    const a = slice(prior),
      b = slice(active);
    assert.notEqual(a, b);
    assert.equal(
      prior.replace(a, () => b),
      active,
      "only compared functions may change",
    );
    const methods = functions.map(([name]) => name).join(",");
    const dispatch = functions
      .map(
        ([name, kind]) =>
          `function ${name}(...args){return ttftSelect('${kind}').${name}(...args);}`,
      )
      .join("\n");
    const replacement = `
import {readFileSync as ttftRead} from 'node:fs';
const ttftArmA=(()=>{${a}
return {${methods}};})();
const ttftArmB=(()=>{${b}
return {${methods}};})();
function ttftSelect(kind){
 const arm=ttftRead(${JSON.stringify(marker)},'utf8');
 if(arm!=='A'&&arm!=='B') throw Error('missing crossover arm');
 console.error('[ttft-arm] '+JSON.stringify({arm,kind}));
 return arm==='A'?ttftArmA:ttftArmB;
}
${dispatch}
`;
    writeFileSync(
      target,
      active.replace(b, () => replacement),
    );
  }
  const choose = (arm) => {
    assert(["A", "B"].includes(arm));
    writeFileSync(marker, arm, { mode: 0o600 });
  };
  choose("A");
  return choose;
}

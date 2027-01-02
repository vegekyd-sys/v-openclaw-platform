// Test-only crossover driver. All code outside the two profiled functions
// stays on B. The two measurements nest, so never add their elapsed times.
// The driver refuses to run outside a disposable candidate.
//
// Each function reads the same atomic turn marker before the timing starts.
// Keep the invocation window separate from the delayed log emission.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { digest } from "./build.mjs";
import { select } from "./plan.mjs";
import assert from "node:assert/strict";
const slice = (x, a, b) => {
  let i = x.indexOf(a),
    j = x.indexOf(b, i + a.length);
  assert(i > 0 && j > i && x.lastIndexOf(a) === i);
  return x.slice(i, j);
};
const pick = (src, pre, stop) => {
  const anchor = "function " + pre + "(";
  const i = src.indexOf(anchor);
  assert(i >= 0);
  return slice(src, anchor, stop);
};
const defs = [
  ["isPluginProvidersLoadInFlight", "function resolvePluginProvidersCore("],
  ["materializePluginAutoEnableCandidatesInternal", "//#endregion"],
];
mkdirSync("tmp/e2e/cross", { recursive: true });
const tests = select("vds", "B")
  .inputs.filter((x) => x.source.includes("/pl/"))
  .slice(1);
assert.equal(tests.length, 2);
for (const [i, v] of tests.entries()) {
  const A = readFileSync("tmp/live/" + v.target, "utf8"),
    B = readFileSync(v.source, "utf8");
  assert.equal(digest(A), v.before);
  assert.equal(digest(B), v.after);
  const [name, stop] = defs[i];
  let a = pick(A, name, stop),
    b = pick(B, name, stop);
  if (i === 1) {
    const orig = pick(A, "isPluginExplicitlyDisabled", "function isPluginDenied(");
    a =
      orig.replace("function isPluginExplicitlyDisabled(", "function controlPluginDisabled(") +
      a
        .replaceAll("isPluginExplicitlyDisabled(next,", "controlPluginDisabled(next,")
        .replace(
          "isPluginExplicitlyDisabled,",
          "isPluginExplicitlyDisabled: controlPluginDisabled,",
        );
    assert(
      !a.includes("isPluginExplicitlyDisabled,") &&
        a.includes("isPluginExplicitlyDisabled: controlPluginDisabled,"),
    );
  }
  const driver = `
import {readFileSync as ttftReadMode} from 'node:fs';
const ttftFile=new URL('../../../data/provider-turn',import.meta.url);
if(!ttftFile.pathname.includes('/candidate-tests/runs/'))throw Error('private only');
let lastTrial;
function ${name}(params){
 const tag=ttftReadMode(ttftFile,'utf8');
 const f=tag.startsWith('B')?trialB:trialA;
 if(!/^[AB][0-9]+$/.test(tag))return f(params);
 const at=Date.now();
 const start=performance.now();
 try{return f(params)}finally{
  const elapsed=performance.now()-start;
  const end=Date.now();
  if(lastTrial?.tag!==tag){
   const entry=lastTrial={tag,site:${i},calls:[]};
   const timer=setTimeout(()=>{
    if(entry===lastTrial)lastTrial=null;
    process.stderr.write('[ttft-cross.1] '+JSON.stringify(entry)+'\\n');
   },100);
   timer.unref();
  }
  lastTrial.calls.push([at,end,+elapsed.toFixed(4)]);
 }
}
`;
  const out = B.replace(
    b,
    () =>
      driver +
      a.replace("function " + name + "(", "function trialA(") +
      "\n" +
      b.replace("function " + name + "(", "function trialB("),
  );
  writeFileSync(v.source.replace("/pl/", "/cross/"), out);
}

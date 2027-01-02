// Run the exact checked-in release on a disposable VLab Gateway. Only
// release packaging needs the shared baseline id. The isolated run uses
// each file's pre-image hash and a private plugin directory for Neon.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { sha } from "./build.mjs";
import { candidate, environment } from "./plan.mjs";

const release = new URL("../gateway-ttft-0102.plan.json", import.meta.url);
const digest = "e07b82144b17bc1b02bf00bce6690ef81ed2a70368a8e0700bf14fe179f7046f";
const prefix = "extensions/v-antigravity/";

export function verifiedRelease() {
  const raw = readFileSync(release);
  assert.equal(sha(raw), digest, "release manifest changed");
  const manifest = JSON.parse(raw);
  const { files } = manifest;
  assert.equal(files.length, 26);
  assert.equal(new Set(files.map((f) => f.target)).size, files.length);
  assert.equal(new Set(files.map((f) => f.source)).size, files.length);
  for (const f of files) {
    assert.equal(f.source, "lab/release-files/gateway-ttft-0102/" + basename(f.target));
    assert.match(f.before, /^[a-f0-9]{64}$/);
    assert.notEqual(f.before, f.after);
    assert.equal(sha(readFileSync(new URL("../../" + f.source, import.meta.url))), f.after, f.target);
  }
  return manifest;
}

export function releaseCandidate(arm, scenario, count, lane) {
  const { files } = verifiedRelease();
  const neon = files.filter((f) => f.target.startsWith(prefix));
  assert.deepEqual(neon.map((f) => basename(f.target)).sort(), ["backend.js", "runtime.js"]);
  // run.mjs installs these same two files via support, even before the
  // one-time VLab plugin move. Fail if this checkout has already moved on.
  for (const f of neon) {
    const path = "apps/v-antigravity/plugin/" + basename(f.target);
    assert.equal(sha(readFileSync(path)), f.after, path);
  }
  return candidate(
    environment(arm, "C", scenario, count, lane),
    files.filter((f) => !f.target.startsWith(prefix)),
  );
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [arm, scenario = "qa", n = "5", lane = "0"] = process.argv.slice(2);
  const receipt = arm
    ? releaseCandidate(arm, scenario, Number(n), Number(lane))
    : verifiedRelease();
  console.log(JSON.stringify(receipt, null, 2));
}

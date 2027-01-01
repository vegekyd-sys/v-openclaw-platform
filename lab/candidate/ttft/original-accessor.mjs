// Test-only. Import the exact pre-patch accessor from the same private runtime.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { realpathSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
export async function originalAccessor(dist) {
  const id = process.env.VLAB_CANDIDATE_ID;
  assert.match(id, /^candidate-[a-f0-9-]{36}$/u);
  assert.equal(
    realpathSync(dist),
    "/srv/vlab-production-mirror/labs/candidate-tests/runs/" + id + "/runtime/openclaw/dist",
  );
  const old = readFileSync(
    new URL(
      "../../release-files/recovery-alias-narrow/session-accessor-K0XuW6ln.js",
      import.meta.url,
    ),
  );
  assert.equal(
    createHash("sha256").update(old).digest("hex"),
    "1e8c641dea0e3df52b5f340131ca86e9c96c3abab88af2154e2787ee604f5d87",
  );
  const file = join(dist, "ttft-original-accessor.js");
  writeFileSync(file, old, { flag: "wx" });
  const { s: aggregate, i: tail } = await import(file);
  assert.equal(typeof aggregate, "function");
  assert.equal(typeof tail, "function");
  return { aggregate, tail };
}

import { test } from "node:test";
import assert from "node:assert/strict";
import { verifiedRelease } from "./release.mjs";

test("the immutable 26-file TTFT release covers Gateway, Codex, Feishu and Neon", () => {
  const { baseRelease, files, source } = verifiedRelease();
  assert.equal(baseRelease, "neon-in-runtime-0102-v1");
  assert.equal(source.coreAndOfficialPlugins, "versa:67ec9db9911f11d14d6fb6e207e0703ea0d448a6");
  assert.equal(source["extensions/v-antigravity"], "platform:apps/v-antigravity/plugin");
  const targets = files.map((f) => f.target);
  assert.equal(targets.filter((f) => f.startsWith("openclaw/dist/")).length, 21);
  assert.equal(targets.filter((f) => f.includes("/@openclaw/feishu/dist/")).length, 1);
  assert.equal(targets.filter((f) => f.includes("/@openclaw/codex/dist/")).length, 2);
  assert.equal(targets.filter((f) => f.startsWith("extensions/v-antigravity/")).length, 2);
});

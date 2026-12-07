// V's own release path (mcp/release.mjs + server.mjs with V_MAP_ROOT): stage → check → switch takes
// effect on the next call with nothing restarted; a release that fails to load or keeps failing
// inside goes back to last-good on its own; a release that leaks the caller's position is refused.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createMapMcp, FAILURES_BEFORE_ROLLBACK, releaseLayout } from "../mcp/server.mjs";
import { stage } from "../mcp/release.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.join(here, "..");
const CLI = path.join(appDir, "mcp", "release.mjs");
const cli = (...a) => { const r = spawnSync(process.execPath, [CLI, ...a], { encoding: "utf8" }); return { code: r.status, out: JSON.parse(r.stdout) }; };

/** A copy of apps/v-map whose impl.mjs is edited by `edit` (a different rev). */
function variant(edit) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vmap-src-"));
  fs.cpSync(path.join(appDir, "impl"), path.join(dir, "impl"), { recursive: true });
  fs.mkdirSync(path.join(dir, "plugin"));
  for (const f of ["surface.json", "package.json"]) fs.copyFileSync(path.join(appDir, "plugin", f), path.join(dir, "plugin", f));
  const f = path.join(dir, "impl", "impl.mjs");
  fs.writeFileSync(f, edit(fs.readFileSync(f, "utf8")));
  return dir;
}
const KEY_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "vmap-key-")), "key");
fs.writeFileSync(KEY_FILE, "test-key\n", { mode: 0o600 });
const fakeLookup = () => ({
  find: async (q) => ({ found: { ok: true, source: "amap", datum: "gcj02", from: q.here ? "here" : "named", places: [{ id: "0123456789ab", name: "测试咖啡", lat: 31.2, lng: 121.4, metres: 120 }] }, via: "relay" }),
  locate: async () => ({ found: { ok: true, source: "amap", datum: "gcj02", from: "named", places: [] }, via: "relay" }),
  route: async () => ({ found: { ok: true, source: "amap", datum: "gcj02", route: null }, via: "relay" }),
});

test("stage → check → switch: the next call runs the new release, nothing restarts", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vmap-root-"));
  const a = stage(appDir, root).rev;
  assert.equal(cli("switch", a, "--root", root, "--no-live").code, 0);
  const mcp = await createMapMcp({ env: { V_MAP_ROOT: root, V_MAP_KEY_FILE: KEY_FILE }, lookupFactory: fakeLookup });
  const first = await mcp.call({ action: "find", query: "咖啡", near: "上海外滩" });
  assert.match(first.content[0].text, /测试咖啡/u);
  assert.equal((await mcp.active()).rev, a);
  // a new wording, same surface
  const srcB = variant((s) => s.replace("家，距离从", "处，距离从"));
  const staged = cli("stage", srcB, "--root", root);
  assert.equal(staged.code, 0, JSON.stringify(staged.out));
  const b = staged.out.rev;
  assert.notEqual(b, a);
  const sw = cli("switch", b, "--root", root, "--no-live");
  assert.equal(sw.out.needsNodeRestart, false);
  const second = await mcp.call({ action: "find", query: "咖啡", near: "上海外滩" });
  assert.match(second.content[0].text, /1 处，距离从/u, "the same process answers with the new release");
  assert.equal(releaseLayout(root).lastGood(), b, "the first good answer makes it last-good");
  // manual rollback
  assert.equal(cli("rollback", a, "--root", root).out.current, a);
  assert.match((await mcp.call({ action: "find", query: "咖啡", near: "上海外滩" })).content[0].text, /1 家，距离从/u);
});

test("a release that fails to load, or fails inside again and again, goes back to last-good", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vmap-root-"));
  const good = stage(appDir, root).rev;
  cli("switch", good, "--root", root, "--no-live");
  const mcp = await createMapMcp({ env: { V_MAP_ROOT: root, V_MAP_KEY_FILE: KEY_FILE }, lookupFactory: fakeLookup });
  await mcp.call({ action: "locate", name: "甲" });
  const layout = releaseLayout(root);

  // does not load: switched in by hand (skipping the checks), replaced on the next call
  const broken = stage(variant((s) => `${s}\nthis is not javascript(\n`), root).rev;
  layout.setCurrent(broken);
  const r1 = await mcp.call({ action: "find", query: "咖啡", near: "上海外滩" });
  assert.match(r1.content[0].text, /测试咖啡/u);
  assert.equal(layout.current(), good);

  // loads, then throws inside on every call
  const throwing = stage(variant((s) => s.replace("const action = ACTIONS.has(params.action) ? params.action : null;", "const action = ACTIONS.has(params.action) ? params.action : null; if (action) throw new TypeError(\"boom\");")), root).rev;
  layout.setCurrent(throwing);
  for (let i = 1; i < FAILURES_BEFORE_ROLLBACK; i++) {
    const r = await mcp.call({ action: "find", query: "咖啡", near: "上海外滩" });
    assert.equal((await mcp.active()).rev, throwing, `still on it after ${i}`);
    assert.ok(r.content[0].text);
  }
  const last = await mcp.call({ action: "find", query: "咖啡", near: "上海外滩" });
  assert.match(last.content[0].text, /测试咖啡/u, "the call that tipped it over is answered by last-good");
  assert.equal(layout.current(), good);
  const history = fs.readFileSync(path.join(root, "history.log"), "utf8");
  assert.match(history, /rollback \S+ load-failed/u);
  assert.match(history, /rollback \S+ internal-failures/u);
  assert.doesNotMatch(history, /咖啡|上海/u, "history has no request data");
});

test("the checks refuse a release that shows the caller's position, renames the tool, or puts `at` in the schema", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vmap-root-"));
  // puts the search center (the caller, for "near me") into the model's data
  const leak = variant((s) => s.replace('if (d.center && d.from !== "here") out.center', "if (d.center) out.center"));
  const r = cli("stage", leak, "--root", root);
  assert.equal(r.code, 1);
  assert.ok(r.out.check.problems.some((p) => /caller's position/u.test(p)), JSON.stringify(r.out.check.problems));
  assert.equal(cli("switch", r.out.rev, "--root", root, "--no-live").code, 1, "switch re-checks and refuses");
  assert.equal(releaseLayout(root).current(), "");

  // logs
  const noisy = cli("stage", variant((s) => s.replace("const started = now();", "const started = now(); console.log(JSON.stringify(params));")), "--root", root);
  assert.ok(noisy.out.check.problems.some((p) => /stdout\/stderr\/console/u.test(p)));

  // surface: renamed tool, `at` exposed
  const surfaceVariant = (edit) => { const d = variant((s) => s); const f = path.join(d, "plugin", "surface.json"); const j = JSON.parse(fs.readFileSync(f, "utf8")); edit(j.tools[0]); fs.writeFileSync(f, JSON.stringify(j)); return d; };
  const renamed = cli("stage", surfaceVariant((t) => { t.name = "map2"; }), "--root", root);
  assert.ok(renamed.out.check.problems.some((p) => /must stay map/u.test(p)));
  const exposed = cli("stage", surfaceVariant((t) => { t.parameters.properties.at = { type: "object" }; }), "--root", root);
  assert.ok(exposed.out.check.problems.some((p) => /`at` is in the model's schema/u.test(p)));
});

test("a changed description is allowed but switch says the node needs a restart", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vmap-root-"));
  cli("switch", stage(appDir, root).rev, "--root", root, "--no-live");
  const d = variant((s) => s);
  const f = path.join(d, "plugin", "surface.json");
  const j = JSON.parse(fs.readFileSync(f, "utf8"));
  j.tools[0].description = j.tools[0].description.replace("高德地图", "高德");
  fs.writeFileSync(f, JSON.stringify(j));
  const rev = cli("stage", d, "--root", root).out.rev;
  const sw = cli("switch", rev, "--root", root, "--no-live");
  assert.equal(sw.code, 0);
  assert.equal(sw.out.needsNodeRestart, true);
});

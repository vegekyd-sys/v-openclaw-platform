import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { createToolHost, hostLayout } from "../lib/host.mjs";
import { claimRender, readImage, readRender, resolveImages, writeRender } from "../lib/spool.mjs";
import { createServer } from "../server.mjs";
import { main as vtool, revOf } from "../vtool.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const app = path.join(here, "..");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "vtool-test-"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A module source dir: tools {name: reply}, plus optional raw source. */
function moduleSrc(dir, { tools = { ping: "pong" }, version = "1.0.0", body } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "module.json"), JSON.stringify({ version }));
  fs.writeFileSync(path.join(dir, "module.mjs"), body ?? `
const replies = ${JSON.stringify(tools)};
export async function createModule() {
  return {
    tools: Object.keys(replies).map((name) => ({ name, description: "test tool " + name, inputSchema: { type: "object", additionalProperties: false, properties: { ms: { type: "number" } } } })),
    async call(name, args) {
      if (args.ms) await new Promise((r) => setTimeout(r, args.ms));
      if (replies[name] === "THROW") throw new Error("boom");
      return { content: [{ type: "text", text: replies[name] }] };
    },
  };
}
`);
  return dir;
}

test("add, update, remove: the catalog follows and list_changed fires each time", async () => {
  const root = tmp();
  const changes = [];
  const host = createToolHost({ root, onListChanged: (c) => changes.push(c.map((t) => t.name)), pollMs: 20 });
  await host.start();
  assert.deepEqual(host.tools(), []);

  const a = await vtool(["add", "alpha", moduleSrc(path.join(root, "src-a"), { tools: { ping: "pong-1" } }), "--root", root]);
  assert.equal(a.ok, true, JSON.stringify(a));
  await host.sync();
  assert.deepEqual(host.tools().map((t) => t.name), ["ping"]);
  assert.equal((await host.call("ping", {})).content[0].text, "pong-1");

  const b = await vtool(["add", "alpha", moduleSrc(path.join(root, "src-b"), { tools: { ping: "pong-2", extra: "x" } }), "--root", root]);
  assert.equal(b.ok, true);
  assert.notEqual(b.rev, a.rev);
  await host.sync();
  assert.deepEqual(host.tools().map((t) => t.name), ["ping", "extra"]);
  assert.equal((await host.call("ping", {})).content[0].text, "pong-2");

  assert.equal((await vtool(["remove", "alpha", "--root", root])).ok, true);
  await host.sync();
  assert.deepEqual(host.tools(), []);
  assert.equal((await host.call("ping", {})).isError, true);
  assert.deepEqual(changes, [["ping"], ["ping", "extra"], []]);
  host.stop();
});

test("the poller picks up a change without any request", async () => {
  const root = tmp();
  const changes = [];
  const host = createToolHost({ root, onListChanged: (c) => changes.push(c.length), pollMs: 20 });
  await host.start();
  await vtool(["add", "alpha", moduleSrc(path.join(root, "src")), "--root", root]);
  for (let i = 0; i < 100 && !changes.length; i++) await sleep(20);
  assert.deepEqual(changes, [1]);
  host.stop();
});

test("a release that fails its check is refused; one forced in by hand falls back to last-good", async () => {
  const root = tmp();
  const L = hostLayout(root);
  const host = createToolHost({ root, pollMs: 20 });
  await host.start();
  const good = await vtool(["add", "alpha", moduleSrc(path.join(root, "good"), { tools: { ping: "good" } }), "--root", root]);
  await host.sync();
  assert.equal((await host.call("ping", {})).content[0].text, "good"); // proves it: last-good
  assert.equal(L.lastGood("alpha"), good.rev);

  const broken = await vtool(["stage", "alpha", moduleSrc(path.join(root, "bad"), { body: "export const x = ;" }), "--root", root]);
  assert.equal(broken.ok, false);
  assert.match(broken.check.error, /SyntaxError|Unexpected/u);
  assert.equal((await vtool(["switch", "alpha", broken.rev, "--root", root])).ok, false, "switch refuses a refused release");

  const noSchema = await vtool(["stage", "alpha", moduleSrc(path.join(root, "loose"), { body: `export async function createModule(){return{tools:[{name:"ping",description:"d",inputSchema:{type:"object",properties:{}}}],call:async()=>({content:[]})}}` }), "--root", root]);
  assert.equal(noSchema.ok, false);
  assert.match(noSchema.check.error, /additionalProperties/u);

  L.setCurrent("alpha", broken.rev); // skipping the check
  L.bump();
  await host.sync();
  assert.equal(L.current("alpha"), good.rev, "current goes back to last-good");
  assert.equal((await host.call("ping", {})).content[0].text, "good");
  assert.match(fs.readFileSync(path.join(root, "history.log"), "utf8"), /alpha rollback .*load-failed/u);
  host.stop();
});

test("a fresh release that keeps throwing goes back to last-good; a proven one does not", async () => {
  const root = tmp();
  const L = hostLayout(root);
  const host = createToolHost({ root, pollMs: 20 });
  await host.start();
  const good = await vtool(["add", "alpha", moduleSrc(path.join(root, "good"), { tools: { ping: "good" } }), "--root", root]);
  await host.sync();
  await host.call("ping", {});
  await vtool(["add", "alpha", moduleSrc(path.join(root, "thrower"), { tools: { ping: "THROW" } }), "--root", root]);
  await host.sync();
  for (let i = 0; i < 3; i++) assert.equal((await host.call("ping", {})).isError, true);
  assert.equal(L.current("alpha"), good.rev);
  assert.equal((await host.call("ping", {})).content[0].text, "good");
  host.stop();
});

test("a call in flight finishes on the instance it started on", async () => {
  const root = tmp();
  const host = createToolHost({ root, pollMs: 20 });
  await host.start();
  await vtool(["add", "alpha", moduleSrc(path.join(root, "v1"), { tools: { ping: "one" } }), "--root", root]);
  await host.sync();
  const slow = host.call("ping", { ms: 300 });
  await sleep(50);
  await vtool(["add", "alpha", moduleSrc(path.join(root, "v2"), { tools: { ping: "two" } }), "--root", root]);
  await host.sync();
  assert.equal((await host.call("ping", {})).content[0].text, "two");
  assert.equal((await slow).content[0].text, "one");
  host.stop();
});

test("two modules cannot serve the same tool name; the first keeps it", async () => {
  const root = tmp();
  const host = createToolHost({ root, pollMs: 20 });
  await host.start();
  await vtool(["add", "alpha", moduleSrc(path.join(root, "a"), { tools: { ping: "alpha" } }), "--root", root]);
  await vtool(["add", "beta", moduleSrc(path.join(root, "b"), { tools: { ping: "beta", pong: "beta" } }), "--root", root]);
  await host.sync();
  assert.deepEqual(host.tools().map((t) => t.name), ["ping", "pong"]);
  assert.equal((await host.call("ping", {})).content[0].text, "alpha");
  host.stop();
});

test("the MCP server: initialize, tools/list, tools/call, and list_changed after initialized", async () => {
  const root = tmp();
  const frames = [];
  const server = createServer({ env: { V_TOOL_ROOT: root, V_TOOL_ENV_KEY: "k" }, write: (f) => frames.push(f), log: () => {}, pollMs: 20 });
  const init = await server.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
  assert.equal(init.result.capabilities.tools.listChanged, true);
  await server.handle({ jsonrpc: "2.0", method: "notifications/initialized" });
  await vtool(["add", "alpha", moduleSrc(path.join(root, "a")), "--root", root]);
  const list = await server.handle({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  assert.deepEqual(list.result.tools.map((t) => t.name), ["ping"]);
  assert.ok(frames.some((f) => f.method === "notifications/tools/list_changed"));
  const call = await server.handle({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "ping", arguments: {} } });
  assert.equal(call.result.content[0].text, "pong");
  server.host.stop();
});

test("rev is stable for the same files and changes with them", () => {
  const dir = moduleSrc(path.join(tmp(), "m"));
  const a = revOf(dir);
  assert.equal(revOf(dir), a);
  fs.appendFileSync(path.join(dir, "module.mjs"), "\n// x\n");
  assert.notEqual(revOf(dir), a);
  assert.match(a, /^1\.0\.0-[0-9a-f]{8}$/u);
});

test("the example modules pass their check", async () => {
  for (const ex of ["hello", "card-demo"]) {
    const root = tmp();
    const r = await vtool(["stage", ex, path.join(app, "examples", ex), "--root", root]);
    assert.equal(r.ok, true, `${ex}: ${JSON.stringify(r)}`);
  }
});

test("render: a module's render request carries the Gateway tool name and its picture", async () => {
  const root = tmp();
  const spool = path.join(root, "spool");
  const host = createToolHost({ root, spoolDir: spool, serverName: "v", pollMs: 20 });
  await host.start();
  await vtool(["add", "card-demo", path.join(app, "examples", "card-demo"), "--root", root]);
  await host.sync();
  const out = await host.call("demo_card", { title: "午饭", choices: ["面", "饭"] });
  const ref = /ref=([0-9a-f]{32})/u.exec(out.content[0].text)[1];
  const { request } = readRender(spool, ref);
  assert.equal(request.tool, "v_demo_card");
  assert.deepEqual(request.images, ["picture"]);
  for (let i = 0; i < 50 && !readImage(spool, ref, "picture"); i++) await sleep(20);
  assert.equal(readImage(spool, ref, "picture").type, "image/png");
  host.stop();
});

test("spool: single use, expiry, unknown refs, picture placeholders", () => {
  const spool = tmp();
  let t = 1_000;
  const ref = writeRender(spool, { tool: "v_x", text: "t", feishu: { body: { elements: [] } }, ttlMs: 100 }, { now: () => t });
  assert.equal(readRender(spool, ref, { now: () => t + 50 }).request.ref, ref);
  assert.equal(readRender(spool, ref, { now: () => t + 150 }).error, "expired");
  assert.equal(readRender(spool, "f".repeat(32)).error, "unknown-ref");
  assert.equal(readRender(spool, "../etc/passwd").error, "bad-ref");
  assert.equal(claimRender(spool, ref), true);
  assert.equal(claimRender(spool, ref), false);
  const card = { schema: "2.0", body: { elements: [
    { tag: "interactive_container", elements: [{ tag: "img", img_key: "@v-image:map" }] },
    { tag: "img", img_key: "@v-image:other" },
    { tag: "img", img_key: "img_real" },
    { tag: "markdown", content: "x" },
  ] } };
  assert.deepEqual(resolveImages(card, {}).body.elements.map((e) => e.tag), ["img", "markdown"]);
  assert.equal(resolveImages(card, { map: "k1" }).body.elements[0].elements[0].img_key, "k1");
});

test("the spool module is vendored byte for byte into v-render", () => {
  assert.equal(fs.readFileSync(path.join(app, "lib", "spool.mjs"), "utf8"), fs.readFileSync(path.join(app, "..", "v-render", "impl", "spool.mjs"), "utf8"));
});

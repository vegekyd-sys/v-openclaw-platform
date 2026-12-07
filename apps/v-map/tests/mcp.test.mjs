// The node MCP form: same tool, protocol frames on stdout only, nothing on stderr; `at` taken from
// the arguments (the Gateway's guard keeps it direct-only); the model gets the facts as data
// (structuredContent) without the caller's position; details:true (direct only) gets everything.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createMapMcp } from "../mcp/server.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const fakeFound = (from) => ({ ok: true, source: "amap", datum: "gcj02", from, city: "上海市", places: [{ id: "0123456789ab", name: "测试咖啡", lat: 31.2, lng: 121.4, metres: 120 }] });

function fakeLookup(seen) {
  return () => ({
    find: async (q) => { seen.push(q); return { found: fakeFound(q.here ? "here" : "named"), via: "relay" }; },
    locate: async () => ({ found: fakeFound("named"), via: "relay" }),
    route: async () => ({ found: { ok: true, source: "amap", datum: "gcj02", route: null }, via: "relay" }),
  });
}

test("tools/list: one tool `map`, the plugin's description and schema", async () => {
  const mcp = await createMapMcp({ env: {} });
  const init = await mcp.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
  assert.equal(init.result.protocolVersion, "2025-06-18");
  assert.equal(await mcp.handle({ jsonrpc: "2.0", method: "notifications/initialized" }), null);
  const list = await mcp.handle({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  const surface = JSON.parse(fs.readFileSync(path.join(here, "..", "plugin", "surface.json"), "utf8")).tools[0];
  assert.deepEqual(list.result.tools, [{ name: "map", description: surface.description, inputSchema: surface.parameters }]);
  assert.equal(list.result.tools[0].inputSchema.properties.at, undefined, "the model must not see `at`");
  assert.equal((await mcp.handle({ jsonrpc: "2.0", id: 3, method: "nope" })).error.code, -32601);
});

test("`at` from the arguments; data for the model without the caller's position; details:true gets all; never thrown", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vmap-mcp-"));
  const key = path.join(dir, "key");
  fs.writeFileSync(key, "test-key\n", { mode: 0o600 });
  const seen = [];
  const mcp = await createMapMcp({ env: { V_MAP_KEY_FILE: key, V_MAP_STATE_DIR: dir }, lookupFactory: fakeLookup(seen) });
  const call = (args) => mcp.handle({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "map", arguments: args } }).then((r) => r.result);
  const withAt = await call({ action: "find", query: "咖啡", at: { lat: 31.2304, lng: 121.4737 }, details: true });
  assert.equal(withAt.structuredContent.from, "here");
  assert.deepEqual(seen[0].here, { lat: 31.2304, lng: 121.4737 }, "WGS84 handed to the lookup (amap.mjs converts)");
  assert.match(withAt.content[0].text, /用户附近/u);
  assert.doesNotMatch(withAt.content[0].text, /31\.23|121\.47/u, "no coordinates for the model");
  const plain = await call({ action: "find", query: "咖啡", near: "上海外滩" });
  assert.equal(plain.structuredContent.places[0].name, "测试咖啡");
  assert.equal(plain.structuredContent.places[0].lat, 31.2, "a place's own coordinates are data");
  assert.match(plain.structuredContent.places[0].navigate, /^https:\/\/uri\.amap\.com\/navigation\?to=121\.400000,31\.200000,/u);
  const modelHere = await call({ action: "find", query: "咖啡", at: { lat: 31.2304, lng: 121.4737 } });
  assert.equal(modelHere.structuredContent.from, "here");
  assert.equal(modelHere.structuredContent.center, undefined, "no search center when it is the caller");
  assert.doesNotMatch(JSON.stringify(modelHere), /31\.23|121\.47/u);
  const missing = await call({ action: "find", query: "咖啡", details: true });
  assert.equal(missing.structuredContent.missing, "location");
  const bad = await call({ action: "nope", details: true });
  assert.equal(bad.structuredContent.ok, false);
  assert.equal(bad.structuredContent.error, "bad-action");
  // the place id is kept for a later route (the file is the cross-process cache)
  assert.ok(fs.readFileSync(path.join(dir, "places.json"), "utf8").includes("0123456789ab"));
});

test("as a process: stdout carries only JSON-RPC frames, stderr stays empty", async () => {
  const child = spawn(process.execPath, [path.join(here, "..", "mcp", "server.mjs")], { env: { PATH: process.env.PATH }, stdio: ["pipe", "pipe", "pipe"] });
  let out = "", err = "";
  child.stdout.on("data", (c) => (out += c));
  child.stderr.on("data", (c) => (err += c));
  child.stdin.end([
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "map", arguments: { action: "find", query: "咖啡", at: { lat: 31.2345671, lng: 121.4567891 } } } },
  ].map((m) => JSON.stringify(m)).join("\n") + "\nnot json\n");
  const code = await new Promise((r) => child.on("exit", r));
  assert.equal(code, 0);
  assert.equal(err, "");
  const frames = out.trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(frames.map((f) => f.id).sort(), [1, 2, null].sort());
  assert.match(frames.find((f) => f.id === 2).result.content[0].text, /not-configured/u);
  assert.doesNotMatch(out, /31\.234|121\.456/u);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { createIphoneClient } from "../core/client.js";
import { TOOL_DEFINITIONS, TOOL_NAMES, formatAnswer, operationFor } from "../core/tools.js";

test("operations: do needs an intent; ask needs a task or check", () => {
  assert.throws(() => operationFor("iphone_do", { actions: [{ tap: 1 }] }), /intent/u);
  assert.throws(() => operationFor("iphone_do", { actions: [], intent: "x" }), /actions/u);
  assert.deepEqual(operationFor("iphone_do", { actions: [], intent: "x", finish: true }), ["iphone.do", { actions: [], intent: "x", finish: true }]);
  assert.throws(() => operationFor("iphone_skills", { action: "export" }), /list, show/u);
  assert.throws(() => operationFor("iphone_skills", { action: "remember", text: "x" }), /list, show/u);
  assert.throws(() => operationFor("iphone_skills", { action: "save" }), /name/u);
  assert.deepEqual(operationFor("iphone_skills", { action: "list" }), ["iphone.skills", { action: "list" }]);
  assert.throws(() => operationFor("iphone_do", { actions: ["tap 1"], intent: "x" }), /object/u);
  assert.throws(() => operationFor("iphone_control", {}), /task/u);
  assert.deepEqual(operationFor("iphone_control", { check: true, task: "ignored" }), ["iphone.ask", { check: true }]);
  assert.deepEqual(operationFor("iphone_look", {}), ["iphone.look", {}]);
  // A live call (direct tools.invoke from the voice service) waits for the result in one call.
  assert.deepEqual(operationFor("iphone_control", { task: " 放一首歌 ", holder: "voice" }), ["iphone.task", { task: "放一首歌" }]);
  assert.deepEqual(operationFor("iphone_control", { check: true, taskId: "t1", holder: "voice" }), ["iphone.taskStatus", { taskId: "t1" }]);
  assert.deepEqual(operationFor("iphone_control", { cancel: true, taskId: "t1", holder: "voice" }), ["iphone.taskCancel", { taskId: "t1" }]);
  assert.deepEqual(operationFor("iphone_control", { task: "放一首歌", holder: "backend" }), ["iphone.ask", { task: "放一首歌" }]);
});

test("descriptions stay short (/neon shares one tool budget) and state the owner rule", () => {
  const total = Object.values(TOOL_DEFINITIONS).reduce((n, d) => n + d.description.length + JSON.stringify(d.parameters).length, 0);
  assert(total < 2000, `four tools take ${total} characters`);
  for (const d of Object.values(TOOL_DEFINITIONS)) assert.match(d.description, /本人/u);
  // Poki's order: save while the task is still recorded, then finish.
  assert.match(TOOL_DEFINITIONS.iphone_control.description, /iphone_look\/iphone_do.*iphone_skills save.*finish:true.*iphone_control/u);
  assert.deepEqual(TOOL_DEFINITIONS.iphone_skills.parameters.properties.action.enum, ["list", "show", "save", "edit", "forget"]);
  assert.deepEqual(TOOL_DEFINITIONS.iphone_do.parameters.required, ["actions", "intent"]);
  // Codex's strict-compat pass keeps an explicit true; without it {"tap":2} was refused on /vds (VLab 12-06).
  assert.equal(TOOL_DEFINITIONS.iphone_do.parameters.properties.actions.items.additionalProperties, true);
});

test("answers: Poki's text with a status line; trouble states carry what to do", () => {
  assert.match(formatAnswer({ status: "offline", result: { status: "offline", message: "" } }), /手机操控未连接/u);
  assert.match(formatAnswer({ status: "unknown", result: { message: "" } }), /先 iphone_look/u);
  assert.match(formatAnswer({ status: "busy", result: { message: "手机正在做通话里交代的事，稍后再试。" } }), /^status: busy\n手机正在做通话里交代的事/u);
  // A voice task's answer comes back in result.result.
  assert.match(formatAnswer({ status: "ok", result: { status: "done", result: "亮度 40%", ms: 12 } }), /^status: ok {2}ms: 12\n亮度 40%$/u);
});

test("client: loopback only, private token, Bearer header, entry errors become states", async (t) => {
  assert.throws(() => createIphoneClient({ endpoint: "https://voice.example.com/internal/iphone-request", tokenFile: "/x" }), /loopback/u);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "v-iphone-"));
  const tokenFile = path.join(dir, "token");
  const token = "t".repeat(64);
  fs.writeFileSync(tokenFile, token, { mode: 0o600 });
  const seen = [];
  const server = http.createServer(async (req, res) => {
    let raw = ""; for await (const c of req) raw += c;
    seen.push({ auth: req.headers.authorization, body: JSON.parse(raw) });
    const body = JSON.parse(raw);
    if (body.operation === "iphone.do") { res.writeHead(400, { "content-type": "application/json" }); res.end(JSON.stringify({ error: "iphone.do takes actions (at most 20) and an intent" })); return; }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ version: 1, operation: body.operation, status: "offline", result: { status: "offline", message: "手机上的 Poki 没有连到 V" } }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const client = createIphoneClient({ endpoint: `http://127.0.0.1:${server.address().port}/internal/iphone-request`, tokenFile });
  const body = await client.request("iphone.look", {});
  assert.equal(body.status, "offline");
  assert.equal(seen[0].auth, `Bearer ${token}`);
  assert.deepEqual(seen[0].body, { operation: "iphone.look", args: {} });
  await client.request("iphone.look", {}, { holder: "voice" });
  assert.deepEqual(seen[1].body, { operation: "iphone.look", args: {}, holder: "voice" });
  await assert.rejects(client.request("iphone.do", { actions: [] }), (e) => e.code === "invalid");
  fs.chmodSync(tokenFile, 0o644);
  await assert.rejects(client.request("iphone.look", {}), (e) => e.code === "not_configured");
  // The token is never sent when the file is not private.
  assert.equal(seen.length, 3);
});

test("only raw handoff headers change, never successful screen text or a quoted app name", () => {
  const answer = (operation, text) => formatAnswer({operation, status:"ok", result:{text}});
  assert.match(answer("iphone.ask", "working: Poki is still on the task. Call ask_poki"), /working: 手机正在执行/u);
  assert.match(answer("iphone.ask", "result: done: finished\nPoki said: 原文是 Poki"), /手机返回: 原文是 Poki/u);
  assert.match(answer("iphone.look", "result: done: shown\nPoki said: 原文是 Poki"), /Poki said: 原文是 Poki/u);
});

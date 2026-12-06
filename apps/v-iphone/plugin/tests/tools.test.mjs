import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { isPhoneOwner, resolveActor } from "../core/identity.js";
import { createIphoneClient } from "../core/client.js";
import { TOOL_DEFINITIONS, TOOL_NAMES, formatAnswer, operationFor, registerIphoneTools } from "../core/tools.js";

const OWNER = "feishu:ou_owner";
const ownerCfg = { commands: { ownerAllowFrom: [OWNER] } };

function fakeApi() {
  const tools = new Map();
  const logs = [];
  return {
    tools, logs,
    logger: { warn: (m) => logs.push(["warn", m]), info: (m) => logs.push(["info", m]) },
    registerTool(factory, { name }) { tools.set(name, factory); },
  };
}
function fakeClient() {
  const calls = [];
  return { calls, async request(operation, args) { calls.push({ operation, args }); return { version: 1, operation, status: "ok", result: { status: "observed", front: "设置", text: "app: 设置   read: x (1 ms)\n  1 Button \"无线局域网\"", ms: 12 } }; } };
}
async function call(api, name, context, params) {
  return api.tools.get(name)(context).execute("call-1", params, undefined);
}

test("identity: the channel sender decides; owner fallback only via senderIsOwner", () => {
  assert.equal(resolveActor({ requesterSenderId: "ou_owner", messageChannel: "feishu" }), OWNER);
  assert.equal(resolveActor({ requesterSenderId: "ou_bob", messageChannel: "feishu", senderIsOwner: true, config: ownerCfg }), "feishu:ou_bob", "an explicit sender wins over senderIsOwner");
  // claude-cli loopback without requesterSenderId: the Gateway's owner flag and ownerAllowFrom.
  assert.equal(resolveActor({ senderIsOwner: true, messageChannel: "feishu", config: ownerCfg, deliveryContext: { to: "user:ou_owner" } }), OWNER);
  assert.equal(resolveActor({ senderIsOwner: true, messageChannel: "feishu", config: ownerCfg, deliveryContext: { to: "chat:oc_group" } }), OWNER, "the channel's only owner");
  assert.equal(resolveActor({ senderIsOwner: false, messageChannel: "feishu", config: ownerCfg }), null);
  assert.equal(resolveActor({ senderIsOwner: true, messageChannel: "feishu", config: { commands: { ownerAllowFrom: [OWNER, "feishu:ou_two"] } }, deliveryContext: { to: "chat:oc_g" } }), null, "two owners and no peer: no guess");
  // CLI runs, cron, session keys: nothing.
  assert.equal(resolveActor({ oneShotCliRun: true, sessionKey: "agent:makaron:feishu:direct:ou_owner" }), null);
  assert.equal(resolveActor({ requesterSenderId: "ou_owner" }), null, "a sender without a channel is not canonical");
  assert.equal(isPhoneOwner(OWNER, [OWNER]), true);
  assert.equal(isPhoneOwner("FEISHU:OU_OWNER", [OWNER]), true);
  assert.equal(isPhoneOwner("feishu:ou_bob", [OWNER]), false);
  assert.equal(isPhoneOwner(null, [OWNER]), false);
});

test("tools: non-owners and turns without a sender are refused before the phone", async () => {
  const api = fakeApi(), client = fakeClient();
  registerIphoneTools(api, { owners: [OWNER] }, { client });
  assert.deepEqual([...api.tools.keys()], TOOL_NAMES);
  const groupStranger = { requesterSenderId: "ou_bob", messageChannel: "feishu", sessionKey: "agent:makaron:feishu:group:oc_g", senderIsOwner: false, config: ownerCfg };
  for (const name of TOOL_NAMES) {
    const params = { iphone_do: { actions: [{ tap: 1 }], intent: "x" }, iphone_skills: { action: "list" } }[name] ?? { task: "x" };
    await assert.rejects(call(api, name, groupStranger, params), /only the owner/u);
  }
  await assert.rejects(call(api, "iphone_look", { messageChannel: "feishu", senderIsOwner: false, config: ownerCfg }, {}), /only the owner/u);
  await assert.rejects(call(api, "iphone_look", { oneShotCliRun: true }, {}), /only the owner/u);
  assert.equal(client.calls.length, 0);
  assert(api.logs.some(([level, m]) => level === "warn" && /non-owner/u.test(m)));
});

test("tools: the owner's calls go out with explicit arguments, in a DM and in a group", async () => {
  const api = fakeApi(), client = fakeClient();
  registerIphoneTools(api, { owners: [OWNER] }, { client });
  const dm = { requesterSenderId: "ou_owner", messageChannel: "feishu", sessionKey: "agent:makaron:feishu:direct:ou_owner" };
  const out = await call(api, "iphone_look", dm, { full: true });
  assert.match(out.content[0].text, /^status: ok {2}front: 设置/u);
  assert.match(out.content[0].text, /无线局域网/u);
  await call(api, "iphone_do", { ...dm, sessionKey: "agent:makaron:feishu:group:oc_g" }, { actions: [{ tap: 1 }], intent: " 打开无线局域网 ", finish: true });
  await call(api, "iphone_ask_poki", { senderIsOwner: true, messageChannel: "feishu", config: ownerCfg }, { task: "把亮度调到 40%" });
  await call(api, "iphone_ask_poki", dm, { check: true });
  await call(api, "iphone_skills", dm, { action: "save", name: " 开无线局域网 ", description: "设置里打开", expect: ["无线局域网"] });
  await call(api, "iphone_do", dm, { actions: [], intent: "收尾", finish: true });
  assert.deepEqual(client.calls, [
    { operation: "iphone.look", args: { full: true } },
    { operation: "iphone.do", args: { actions: [{ tap: 1 }], intent: "打开无线局域网", finish: true } },
    { operation: "iphone.ask", args: { task: "把亮度调到 40%" } },
    { operation: "iphone.ask", args: { check: true } },
    { operation: "iphone.skills", args: { action: "save", name: "开无线局域网", description: "设置里打开", expect: ["无线局域网"] } },
    { operation: "iphone.do", args: { actions: [], intent: "收尾", finish: true } },
  ]);
});

test("operations: do needs an intent; ask needs a task or check", () => {
  assert.throws(() => operationFor("iphone_do", { actions: [{ tap: 1 }] }), /intent/u);
  assert.throws(() => operationFor("iphone_do", { actions: [], intent: "x" }), /actions/u);
  assert.deepEqual(operationFor("iphone_do", { actions: [], intent: "x", finish: true }), ["iphone.do", { actions: [], intent: "x", finish: true }]);
  assert.throws(() => operationFor("iphone_skills", { action: "export" }), /list, show/u);
  assert.throws(() => operationFor("iphone_skills", { action: "remember", text: "x" }), /list, show/u);
  assert.throws(() => operationFor("iphone_skills", { action: "save" }), /name/u);
  assert.deepEqual(operationFor("iphone_skills", { action: "list" }), ["iphone.skills", { action: "list" }]);
  assert.throws(() => operationFor("iphone_do", { actions: ["tap 1"], intent: "x" }), /object/u);
  assert.throws(() => operationFor("iphone_ask_poki", {}), /task/u);
  assert.deepEqual(operationFor("iphone_ask_poki", { check: true, task: "ignored" }), ["iphone.ask", { check: true }]);
  assert.deepEqual(operationFor("iphone_look", {}), ["iphone.look", {}]);
});

test("descriptions stay short (/neon shares one tool budget) and state the owner rule", () => {
  const total = Object.values(TOOL_DEFINITIONS).reduce((n, d) => n + d.description.length + JSON.stringify(d.parameters).length, 0);
  assert(total < 2000, `four tools take ${total} characters`);
  for (const d of Object.values(TOOL_DEFINITIONS)) assert.match(d.description, /本人/u);
  // Poki's order: save while the task is still recorded, then finish.
  assert.match(TOOL_DEFINITIONS.iphone_ask_poki.description, /iphone_look\/iphone_do.*iphone_skills save.*finish:true.*iphone_ask_poki/u);
  assert.deepEqual(TOOL_DEFINITIONS.iphone_skills.parameters.properties.action.enum, ["list", "show", "save", "edit", "forget"]);
  assert.deepEqual(TOOL_DEFINITIONS.iphone_do.parameters.required, ["actions", "intent"]);
  // Codex's strict-compat pass keeps an explicit true; without it {"tap":2} was refused on /vds (VLab 12-06).
  assert.equal(TOOL_DEFINITIONS.iphone_do.parameters.properties.actions.items.additionalProperties, true);
});

test("answers: Poki's text with a status line; trouble states carry what to do", () => {
  assert.match(formatAnswer({ status: "offline", result: { status: "offline", message: "" } }), /没有连到 V/u);
  assert.match(formatAnswer({ status: "unknown", result: { message: "" } }), /先 iphone_look/u);
  assert.match(formatAnswer({ status: "busy", result: { message: "手机正在做通话里交代的事，稍后再试。" } }), /^status: busy\n手机正在做通话里交代的事/u);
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
  await assert.rejects(client.request("iphone.do", { actions: [] }), (e) => e.code === "invalid");
  fs.chmodSync(tokenFile, 0o644);
  await assert.rejects(client.request("iphone.look", {}), (e) => e.code === "not_configured");
  // The token is never sent when the file is not private.
  assert.equal(seen.length, 2);
});

test("tools: an unreachable entry is a state for the model, not a crash", async () => {
  const api = fakeApi();
  registerIphoneTools(api, { owners: [OWNER], endpoint: "http://127.0.0.1:9/internal/iphone-request", tokenFile: "/nonexistent" });
  const out = await call(api, "iphone_look", { requesterSenderId: "ou_owner", messageChannel: "feishu" }, {});
  assert.match(out.content[0].text, /^status: not_configured/u);
});

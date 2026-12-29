// The node MCP server (mcp/server.mjs) against a stand-in control entry: what the node and the
// Gateway see (names, schemas, list_changed), what reaches the service (operation, args, holder), and a
// hot update of the tool definitions without a restart.
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const APP = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

async function entry(t, answer = (b) => ({ version: 1, operation: b.operation, status: "ok", result: { status: "observed", front: "设置", text: "app: 设置\n  1 Button \"无线局域网\"", ms: 9 } })) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "v-iphone-mcp-"));
  const tokenFile = path.join(dir, "token");
  fs.writeFileSync(tokenFile, "t".repeat(64), { mode: 0o600 });
  const seen = [];
  const server = http.createServer(async (req, res) => {
    let raw = ""; for await (const c of req) raw += c;
    const body = JSON.parse(raw);
    seen.push(body);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(answer(body)));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { seen, env: { V_IPHONE_ENDPOINT: `http://127.0.0.1:${server.address().port}/internal/iphone-request`, V_IPHONE_TOKEN_FILE: tokenFile } };
}

async function mcpFrom(root, opts) {
  const { createIphoneMcp } = await import(pathToFileURL(path.join(root, "mcp", "server.mjs")).href + `?t=${Date.now()}${Math.random()}`);
  return createIphoneMcp({ watchMs: 0, ...opts });
}

test("the node sees four tools named for server \"iphone\", and may be told when they change", async (t) => {
  const e = await entry(t);
  const mcp = await mcpFrom(APP, { env: e.env });
  t.after(() => mcp.close());
  const init = await mcp.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
  assert.equal(init.result.capabilities.tools.listChanged, true);
  const list = await mcp.handle({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  assert.deepEqual(list.result.tools.map((x) => x.name), ["look", "do", "skills", "control"]);
  assert.equal(list.result.tools.at(-1).title, "手机操控");
  assert.doesNotMatch(JSON.stringify(list.result.tools), /poki/iu);
  // Codex's strict-compat keeps an explicit additionalProperties: true on action objects.
  assert.equal(list.result.tools[1].inputSchema.properties.actions.items.additionalProperties, true);
  for (const tool of list.result.tools) assert.match(tool.description, /本人/u);
  assert.equal(await mcp.handle({ jsonrpc: "2.0", method: "notifications/initialized" }), null);
});

test("a model's call goes out as text V's; direct-only arguments never reach the service", async (t) => {
  const e = await entry(t);
  const mcp = await mcpFrom(APP, { env: e.env });
  t.after(() => mcp.close());
  const out = await mcp.call("look", { full: true });
  assert.match(out.content[0].text, /^status: ok {2}front: 设置/u);
  assert.equal(out.structuredContent, undefined);
  await mcp.call("do", { actions: [{ tap: 1 }], intent: "打开无线局域网" });
  // holder other than "voice" is dropped (the guard refuses it on model calls anyway).
  await mcp.call("control", { task: "放一首歌", holder: "backend" });
  assert.deepEqual(e.seen, [
    { operation: "iphone.look", args: { full: true } },
    { operation: "iphone.do", args: { actions: [{ tap: 1 }], intent: "打开无线局域网" } },
    { operation: "iphone.ask", args: { task: "放一首歌" } },
  ]);
  const bad = await mcp.call("do", { actions: [{ tap: 1 }] });
  assert.equal(bad.isError, true);
  assert.match(bad.content[0].text, /intent/u);
  assert.equal(e.seen.length, 3, "an invalid call never reaches the service");
});

test("the voice service's direct calls: start a task, poll it by taskId, cancel; holder voice; structured fields", async (t) => {
  const answers = {
    "iphone.task": { status: "working", result: { status: "working", taskId: "tab1", state: "working", approvalWaiting: false, approvalId: null, steps: 0, ms: 3, text: "" } },
    "iphone.taskStatus": { status: "ok", result: { taskId: "tab1", state: "working", approvalWaiting: true, approvalId: "ap-7", steps: 2, ms: 9000, text: "" } },
    "iphone.taskCancel": { status: "ok", result: { taskId: "tab1", state: "working", approvalWaiting: false, approvalId: null, steps: 2, ms: 9100, text: "" } },
  };
  const e = await entry(t, (b) => ({ version: 1, operation: b.operation, ...answers[b.operation] }));
  const mcp = await mcpFrom(APP, { env: e.env });
  t.after(() => mcp.close());
  const started = await mcp.call("control", { task: "给妈妈发微信", holder: "voice", details: true });
  assert.deepEqual(started.structuredContent, { status: "working", taskId: "tab1", state: "working", approvalWaiting: false, approvalId: null, steps: 0, ms: 3, text: "" });
  const polled = await mcp.call("control", { check: true, taskId: "tab1", holder: "voice", details: true });
  assert.deepEqual(polled.structuredContent, { status: "ok", taskId: "tab1", state: "working", approvalWaiting: true, approvalId: "ap-7", steps: 2, ms: 9000, text: "" });
  await mcp.call("control", { cancel: true, taskId: "tab1", holder: "voice", details: true });
  assert.deepEqual(e.seen, [
    { operation: "iphone.task", args: { task: "给妈妈发微信" }, holder: "voice" },
    { operation: "iphone.taskStatus", args: { taskId: "tab1" }, holder: "voice" },
    { operation: "iphone.taskCancel", args: { taskId: "tab1" }, holder: "voice" },
  ]);
  // Without holder voice, taskId and cancel mean nothing: text V's check is Poki's own.
  await mcp.call("control", { check: true, taskId: "tab1", cancel: true });
  assert.deepEqual(e.seen.at(-1), { operation: "iphone.ask", args: { check: true } });
});

test("an unreachable service is a state for the model, not a crash", async () => {
  const mcp = await mcpFrom(APP, { env: { V_IPHONE_ENDPOINT: "http://127.0.0.1:9/internal/iphone-request", V_IPHONE_TOKEN_FILE: "/nonexistent" } });
  const out = await mcp.call("look", {});
  mcp.close();
  assert.match(out.content[0].text, /^status: not_configured/u);
  const remote = await mcpFrom(APP, { env: { V_IPHONE_ENDPOINT: "https://voice.example.com/internal/iphone-request", V_IPHONE_TOKEN_FILE: "/x" } });
  assert.match((await remote.call("look", {})).content[0].text, /^status: not_configured\n.*loopback/u);
  remote.close();
});

test("updating the tool definitions takes effect without a restart and tells the node (list_changed)", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "v-iphone-hot-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const d of ["mcp", "core"]) fs.cpSync(path.join(APP, d), path.join(root, d), { recursive: true });
  const e = await entry(t);
  const frames = [];
  const mcp = await mcpFrom(root, { env: e.env, notify: (f) => frames.push(f) });
  t.after(() => mcp.close());
  assert.equal(await mcp.reloadIfChanged(), false);
  const file = path.join(root, "core", "tools.js");
  const before = fs.readFileSync(file, "utf8");
  fs.writeFileSync(file, before.replace("读手机主人 iPhone 的当前屏幕", "读本人 iPhone 当前屏幕（热更新）"));
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(file, later, later);
  const list = await mcp.handle({ jsonrpc: "2.0", id: 3, method: "tools/list" });
  assert.match(list.result.tools[0].description, /热更新/u);
  assert.deepEqual(frames, [{ jsonrpc: "2.0", method: "notifications/tools/list_changed" }]);
  // Calls after the update still work (the client was rebuilt from the new core).
  assert.match((await mcp.call("look", {})).content[0].text, /^status: ok/u);
});

test("a personal phone task reads the facts without speaking Poki's protocol heading", async (t) => {
  let text, state = "done";
  const e = await entry(t, ({operation}) => ({version: 1, operation, status: "ok", result: {taskId: "test", state, text, steps: 4}}));
  const mcp = await mcpFrom(APP, {env: e.env});
  t.after(() => mcp.close());
  const check = () => mcp.call("control", {holder: "voice", details: true, check: true, taskId: "test"});
  for (const [raw, expected] of [
    ["answer (action): 温度: 2°C; 计算器: 2 × 2 = 4", "温度: 2°C; 计算器: 2 × 2 = 4"],
    ["answer (field): 屏幕显示: 97", "屏幕显示: 97"],
    ["answer (list): 标题: A; 第二行: answer (list): B", "标题: A; 第二行: answer (list): B"],
    ["details: 播放中: 示例歌曲", "播放中: 示例歌曲"],
    ["answer (action)", "手机已完成操作，未返回具体读数。"],
    ["answer (unknown): 文本", "answer (unknown): 文本"],
    ["备注: answer (field): 原文", "备注: answer (field): 原文"],
  ]) {
    text = raw;
    const answer = await check();
    assert.deepEqual([answer.structuredContent.text,answer.structuredContent.state,answer.structuredContent.steps], [expected,"done",4]);
    assert.equal(answer.content[0].text, "status: ok\n" + expected);
  }
  state = "not_done";
  text = "answer (action): 还未完成。无法确认重新锁屏。";
  const incomplete = await check();
  assert.equal(incomplete.structuredContent.state, "not_done");
  assert.equal(incomplete.structuredContent.text, "部分操作可能已生效，请先核对，避免重复执行。还未完成。无法确认重新锁屏。");
  state = "working";
  assert.equal((await check()).structuredContent.text, text);
  state = "done";
  assert.equal((await mcp.call("control", {check:true,details:true})).structuredContent.text, text);
});

test("partial device effects keep the negative verdict, preserve the facts and never cause a second write", async t => {
  let text;
  const e = await entry(t, ({operation}) => ({version: 1, operation, status: "ok", result: {taskId: "sample", state: "not_done", text}}));
  const mcp = await mcpFrom(APP, {env: e.env});
  t.after(() => mcp.close());
  const run = async value => {
    text = value;
    return (await mcp.call("control", {holder: "voice", details: true, check: true, taskId: "sample"})).structuredContent;
  };
  for (const facts of ["新备忘录: 测试笔记", "进度: 00:08，已暂停"]) {
    const reply = await run("answer (action): " + facts);
    assert.equal(reply.state, "not_done");
    assert.equal(reply.text, "部分操作可能已生效，请先核对，避免重复执行。" + facts);
  }
  assert.equal((await run("屏幕锁定，尚未开始。")).text, "屏幕锁定，尚未开始。");
  assert.deepEqual(e.seen.map(a => a.operation), Array(3).fill("iphone.taskStatus"));
});

test("chat handoff exposes just one task, raw tools fail even when invoked directly; voice still polls by ID", async t => {
  const e=await entry(t,b=>({version:1,operation:b.operation,status:"ok",
    result:{state:"done",text:"answer (field): 5,551",ms:100,taskId:"t123"}}));
  const mcp=await mcpFrom(APP,{env:{...e.env,V_IPHONE_TOOL_PROFILE:"handoff"}});
  t.after(()=>mcp.close());
  const list=await mcp.handle({jsonrpc:"2.0",id:1,method:"tools/list",params:{}});
  assert.deepEqual(list.result.tools.map(t=>t.name),["control"]);
  assert.equal(list.result.tools[0].title,"手机操控");
  assert.doesNotMatch(JSON.stringify(list.result.tools),/poki/iu);
  assert.deepEqual(Object.keys(list.result.tools[0].inputSchema.properties),["task"]);
  for(const [name,params] of [["look",{}],["skills",{action:"list"}],["do",{actions:[{tap:2}],intent:"play"}],
    ["control",{check:true}],["control",{task:"x",cancel:true}],["control",{task:""}]]){
    assert.equal((await mcp.call(name,params)).isError,true);
  }
  assert.equal(e.seen.length,0);
  const done=await mcp.call("control",{task:"打开计算器"});
  assert.match(done.content[0].text,/5,551/);
  assert.doesNotMatch(done.content[0].text,/answer \(field\)|t123/u);
  assert.deepEqual(e.seen[0],{operation:"iphone.delegate",args:{task:"打开计算器"}});
  const status=await mcp.call("control",{holder:"voice",details:true,check:true,taskId:"t123"});
  assert.equal(status.structuredContent.state,"done");
  assert.equal(e.seen[1].operation,"iphone.taskStatus");
  await assert.rejects(mcpFrom(APP,{env:{...e.env,V_IPHONE_TOOL_PROFILE:"typo"}}),/Unknown V_IPHONE_TOOL_PROFILE/);
});

test("a cached name cannot select a phone or expose another tool, and only one name is listed", async t => {
  const e = await entry(t, b => ({version: 1, operation: b.operation, status: "ok", result: {state: "done", text: "ready"}}));
  const mcp = await mcpFrom(APP, {env: {...e.env, V_IPHONE_TOOL_PROFILE: "handoff"}});
  t.after(() => mcp.close());
  for (const name of ["ask_poki", "control"]) {
    for (const extra of [{device: "other"}, {owner: "other"}, {label: "other"}, {check: true}, {cancel: true}]) {
      assert.equal((await mcp.call(name, {task: "read", ...extra})).isError, true);
    }
    assert.match((await mcp.call(name, {task: "read"})).content[0].text, /ready/u);
  }
  assert.deepEqual(e.seen, Array(2).fill({operation: "iphone.delegate", args: {task: "read"}}));
  const list = await mcp.handle({jsonrpc: "2.0", id: 1, method: "tools/list", params: {}});
  assert.deepEqual(list.result.tools.map(t => t.name), ["control"]);
});

test("older relay system messages stay neutral without rewriting actual screen contents", async t => {
  let state, text;
  const e = await entry(t, b => ({version: 1, operation: b.operation, status: b.operation === "iphone.taskStatus" ? "ok" : state,
    result: {state, text}}));
  const mcp = await mcpFrom(APP, {env: {...e.env, V_IPHONE_TOOL_PROFILE: "handoff"}});
  t.after(() => mcp.close());
  for ([state, text] of [["offline","手机上的 Poki 没有连到 V"], ["unavailable","请打开 Poki 的 ask_poki 工具"],
    ["not_done","Poki 未确认任务完成。请在手机上确认。"], ["failed","Poki 没有给出结果。"],
    ["busy","手机上的 Poki 正在做别的事，这件没有开始。"], ["still_working","Poki 还在手机上做这件事，结果稍后可以再问。"]]) {
    const voice = await mcp.call("control", {holder: "voice", details: true, check: true, taskId: "t1"});
    const chat = await mcp.call("control", {task: "read"});
    assert.doesNotMatch(JSON.stringify([voice, chat]), /poki/iu);
    assert.equal(voice.structuredContent.state, state);
    assert.ok(chat.content[0].text.includes(voice.structuredContent.text));
    if (state === "not_done") assert.match(voice.structuredContent.text, /请在手机上确认/u);
  }
  state = "done";
  text = "Poki 未确认任务完成。这是屏幕上的原文。";
  const readout = await mcp.call("control", {holder: "voice", details: true, check: true, taskId: "t1"});
  assert.equal(readout.structuredContent.text, text);
});

test("chat avoids replay or raw control hints on partial outcomes or a lost phone", async t => {
  let status = "not_done";
  const e = await entry(t, b => ({
    version: 1, operation: b.operation, status,
    result: { state: status, text: status === "not_done" ? "answer (field): 新备忘录已出现" : "连接中断" },
  }));
  const mcp = await mcpFrom(APP, { env: { ...e.env, V_IPHONE_TOOL_PROFILE: "handoff" } });
  t.after(() => mcp.close());
  for (status of ["not_done", "unknown", "still_working", "busy"]) {
    const answer = (await mcp.call("control", {task:"帮我记下明早开会"})).content[0].text;
    assert.ok(answer.includes("status: " + status));
    assert.match(answer, /不要再次提交/u);
    assert.doesNotMatch(answer, /iphone_look|check|answer \(field\)/u);
    if (status === "not_done") assert.match(answer, /部分操作可能已生效.*新备忘录已出现/u);
  }
  assert.deepEqual(e.seen.map(b => b.operation), Array(4).fill("iphone.delegate"));
});

test("only the live caller receives and forwards optional status revisions", async t => {
  const e=await entry(t,b=>({version:1,operation:b.operation,status:"ok",result:{taskId:"tab1",revision:4,state:"working"}}));
  const mcp=await mcpFrom(APP,{env:{...e.env,V_IPHONE_TOOL_PROFILE:"handoff"}});
  t.after(()=>mcp.close());
  const args={taskId:"tab1",afterRevision:3,waitMs:2000};
  assert.equal((await mcp.call("control",{check:true,...args})).isError,true);
  const r=await mcp.call("control",{holder:"voice",check:true,...args,details:true});
  assert.equal(r.structuredContent.revision,4);
  assert.deepEqual(e.seen,[{operation:"iphone.taskStatus",holder:"voice",args}]);
});

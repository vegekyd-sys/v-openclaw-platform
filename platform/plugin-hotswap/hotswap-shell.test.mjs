import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createController, createHotswapShell, readSurface, surfaceDigest } from "./hotswap-shell.mjs";

const SURFACE = {
  tools: [{ name: "probe_tool", label: "Probe", description: "Test tool", parameters: { type: "object", properties: { x: { type: "string" } } } }],
  hooks: [{ name: "before_tool_call", priority: 100, timeoutMs: 1000 }],
  methods: [{ name: "probe.version", scope: "operator.read" }],
};

let counter = 0;
function pluginDir(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hotswap-shell-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "surface.json"), JSON.stringify(SURFACE));
  return root;
}

/** A release whose tool answers `${label}:${params.x}` after `delayMs`. */
function writeRelease(root, rev, { label = rev, surface = SURFACE, body } = {}) {
  const dir = path.join(root, "releases", rev);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "surface.json"), JSON.stringify(surface));
  fs.writeFileSync(path.join(dir, "impl.mjs"), body ?? `
export async function createImpl({ store, config, role, rev }) {
  store.calls = (store.calls ?? 0);
  return {
    tools: {
      probe_tool: async (ctx, id, params) => {
        store.calls += 1;
        if (params.delayMs) await new Promise((r) => setTimeout(r, params.delayMs));
        return { text: ${JSON.stringify(label)} + ":" + params.x + ":" + ctx.who + ":" + config.flag + ":" + role + ":" + rev };
      },
    },
    hooks: { before_tool_call: async (event) => (event.fail ? Promise.reject(new Error("boom")) : { label: ${JSON.stringify(label)} }) },
    methods: { "probe.version": ({ respond }) => respond(true, { label: ${JSON.stringify(label)} }) },
  };
}
`);
}

function setCurrent(root, rev) {
  const tmp = path.join(root, `.current.${process.pid}.${(counter += 1)}`);
  fs.writeFileSync(tmp, `${rev}\n`);
  fs.renameSync(tmp, path.join(root, "current"));
}

/** Registers the shell against a recording fake of the 9.1 plugin api. */
function register(t, root, { pluginConfig = { flag: "on" } } = {}) {
  const id = `probe-${(counter += 1)}`;
  const stateDir = path.join(root, "state");
  const entry = createHotswapShell({ id, name: "Probe", description: "", pluginRoot: root, stateDir });
  const tools = new Map();
  const hooks = new Map();
  const methods = new Map();
  const logs = [];
  entry.register({
    pluginConfig,
    logger: { info: (m) => logs.push(m), warn: (m) => logs.push(m) },
    registerTool: (factory, { name }) => tools.set(name, factory),
    on: (name, handler, options) => hooks.set(name, { handler, options }),
    registerGatewayMethod: (name, handler, options) => methods.set(name, { handler, options }),
  });
  const call = (name, params, ctx = { who: "ann" }) => tools.get(name)(ctx).execute("call-1", params);
  const method = (name, params = {}) => new Promise((resolve) => {
    methods.get(name).handler({ params, respond: (ok, payload, error) => resolve({ ok, payload, error }) });
  });
  t.after(() => {
    for (const timer of []) clearInterval(timer);
  });
  return { id, stateDir, tools, hooks, methods, call, method, logs };
}

test("registers exactly the declared surface plus the two hotswap methods", (t) => {
  const root = pluginDir(t);
  writeRelease(root, "r1");
  setCurrent(root, "r1");
  const shell = register(t, root);
  assert.deepEqual([...shell.tools.keys()], ["probe_tool"]);
  const tool = shell.tools.get("probe_tool")({});
  assert.equal(tool.description, "Test tool");
  assert.deepEqual(tool.parameters, SURFACE.tools[0].parameters);
  assert.deepEqual(shell.hooks.get("before_tool_call").options, { priority: 100, timeoutMs: 1000 });
  assert.deepEqual([...shell.methods.keys()].sort(), ["probe.version", `${shell.id}.hotswap`, `${shell.id}.hotswap.status`].sort());
});

test("a new rev takes effect on the next call, without re-registering; a running call finishes on the old one", async (t) => {
  const root = pluginDir(t);
  writeRelease(root, "r1", { label: "one" });
  writeRelease(root, "r2", { label: "two" });
  setCurrent(root, "r1");
  const shell = register(t, root);
  assert.equal((await shell.call("probe_tool", { x: "a" })).text, "one:a:ann:on:gateway:r1");

  const slow = shell.call("probe_tool", { x: "slow", delayMs: 150 });
  await new Promise((resolve) => setTimeout(resolve, 20));
  setCurrent(root, "r2");
  assert.equal((await shell.call("probe_tool", { x: "b" })).text, "two:b:ann:on:gateway:r2");
  assert.equal((await slow).text, "one:slow:ann:on:gateway:r1", "the in-flight call kept its implementation");
  assert.deepEqual((await shell.method("probe.version")).payload, { label: "two" });

  // Rollback is the same move.
  setCurrent(root, "r1");
  assert.equal((await shell.call("probe_tool", { x: "c" })).text, "one:c:ann:on:gateway:r1");
});

test("the store survives swaps", async (t) => {
  const root = pluginDir(t);
  writeRelease(root, "r1");
  writeRelease(root, "r2");
  setCurrent(root, "r1");
  const shell = register(t, root);
  await shell.call("probe_tool", { x: "a" });
  await shell.call("probe_tool", { x: "a" });
  setCurrent(root, "r2");
  await shell.call("probe_tool", { x: "a" });
  const status = (await shell.method(`${shell.id}.hotswap.status`)).payload;
  assert.equal(status.active[0].rev, "r2");
  assert.equal(globalThis[Symbol.for(`openclaw.v.hotswap.${shell.id}`)].store.calls, 3);
});

for (const [what, release] of [
  ["import throws", { body: "throw new Error('broken module');" }],
  ["createImpl throws", { body: "export async function createImpl() { throw new Error('bad config'); }" }],
  ["selfTest fails", { body: "export async function createImpl() { return { tools: {}, selfTest: async () => { throw new Error('self test failed'); } }; }" }],
  ["no createImpl", { body: "export const nothing = 1;" }],
  ["the surface changed", { surface: { ...SURFACE, tools: [{ ...SURFACE.tools[0], description: "Changed" }] } }],
]) {
  test(`a bad rev (${what}) is refused: the old rev keeps serving and status says why`, async (t) => {
    const root = pluginDir(t);
    writeRelease(root, "good", { label: "good" });
    writeRelease(root, "bad", release);
    setCurrent(root, "good");
    const shell = register(t, root);
    assert.equal((await shell.call("probe_tool", { x: "1" })).text.split(":")[0], "good");
    setCurrent(root, "bad");
    assert.equal((await shell.call("probe_tool", { x: "2" })).text.split(":")[0], "good");
    assert.equal((await shell.call("probe_tool", { x: "3" })).text.split(":")[0], "good", "not retried on every call");
    const status = (await shell.method(`${shell.id}.hotswap`)).payload;
    assert.equal(status.current, "bad");
    assert.equal(status.active[0].rev, "good");
    assert.equal(status.active[0].failed.rev, "bad");
    assert.match(status.lastError, /^rev bad: /u);
    if (what === "the surface changed") assert.match(status.lastError, /needs a Gateway restart/u);
    const report = JSON.parse(fs.readFileSync(path.join(shell.stateDir, "procs", `${process.pid}.json`), "utf8"));
    assert.equal(report.active[0].rev, "good");
    assert.equal(report.history.at(-1).event, "failed");
  });
}

test("no loadable rev at all: tools report the error, hooks stay out of the way", async (t) => {
  const root = pluginDir(t);
  const shell = register(t, root);
  await assert.rejects(shell.call("probe_tool", { x: "a" }), /no current file/u);
  assert.equal(await shell.hooks.get("before_tool_call").handler({ toolName: "browser" }, {}), undefined);
  setCurrent(root, "../etc");
  await assert.rejects(shell.call("probe_tool", { x: "a" }), /invalid rev/u);
});

test("a failing hook implementation returns undefined instead of throwing", async (t) => {
  const root = pluginDir(t);
  writeRelease(root, "r1", { label: "one" });
  setCurrent(root, "r1");
  const shell = register(t, root);
  await shell.call("probe_tool", { x: "warm" });
  const hook = shell.hooks.get("before_tool_call").handler;
  assert.deepEqual(await hook({}, {}), { label: "one" });
  assert.equal(await hook({ fail: true }, {}), undefined);
});

test("separate plugin configs get separate implementations", async (t) => {
  const root = pluginDir(t);
  writeRelease(root, "r1");
  setCurrent(root, "r1");
  const id = `probe-shared-${(counter += 1)}`;
  const entry = createHotswapShell({ id, name: "Probe", description: "", pluginRoot: root, stateDir: path.join(root, "state") });
  const factories = [];
  for (const flag of ["a", "b"]) {
    entry.register({
      pluginConfig: { flag }, logger: {},
      registerTool: (factory) => factories.push(factory), on() {}, registerGatewayMethod() {},
    });
  }
  const results = await Promise.all(factories.map((factory) => factory({ who: "x" }).execute("c", { x: "1" })));
  assert.deepEqual(results.map((r) => r.text.split(":")[3]), ["a", "b"]);
});

test("the worker role is reported to the implementation", async (t) => {
  const root = pluginDir(t);
  writeRelease(root, "r1");
  setCurrent(root, "r1");
  process.env.VLAB_WORKER_CHILD = "1";
  t.after(() => delete process.env.VLAB_WORKER_CHILD);
  const shell = register(t, root);
  assert.match((await shell.call("probe_tool", { x: "a" })).text, /:worker:r1$/u);
});

test("surface identity ignores key order", () => {
  assert.equal(surfaceDigest({ tools: [{ name: "a", label: "b" }] }), surfaceDigest({ tools: [{ label: "b", name: "a" }] }));
  assert.notEqual(surfaceDigest({ tools: [{ name: "a" }] }), surfaceDigest({ tools: [{ name: "b" }] }));
});

test("the implementation sees the latest registration's api.runtime and api.config", async (t) => {
  const root = pluginDir(t);
  writeRelease(root, "r1", { body: `export async function createImpl({ host }) {
    return { tools: { probe_tool: async () => ({ text: host.runtime.tag + ":" + host.config.tag + ":" + host.registrationMode }) } };
  }` });
  setCurrent(root, "r1");
  const id = `probe-host-${(counter += 1)}`;
  const entry = createHotswapShell({ id, name: "Probe", description: "", pluginRoot: root, stateDir: path.join(root, "state") });
  let factory;
  for (const tag of ["first", "second"]) {
    entry.register({
      pluginConfig: {}, logger: {}, runtime: { tag }, config: { tag: `cfg-${tag}` }, registrationMode: "full",
      registerTool: (f) => { factory = f; },
    });
  }
  assert.equal((await factory({}).execute("c", {})).text, "second:cfg-second:full");
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("a hook never waits for a load: it runs on the active rev and the swap happens in the background", async (t) => {
  const root = pluginDir(t);
  writeRelease(root, "r1", { label: "one" });
  writeRelease(root, "slow", { body: `
await new Promise((r) => setTimeout(r, 300));
export async function createImpl() { return { hooks: { before_tool_call: async () => ({ label: "slow" }) } }; }
` });
  setCurrent(root, "r1");
  const shell = register(t, root);
  const hook = shell.hooks.get("before_tool_call").handler;
  assert.equal(await hook({}, {}), undefined, "nothing active yet: allow, do not load inline");
  await shell.call("probe_tool", { x: "warm" });
  setCurrent(root, "slow");
  const started = Date.now();
  assert.deepEqual(await hook({}, {}), { label: "one" });
  assert.ok(Date.now() - started < 100, "the hook did not wait for the 300 ms import");
  await sleep(450);
  assert.deepEqual(await hook({}, {}), { label: "slow" });
});

test("a replaced implementation is disposed only after its last in-flight call", async (t) => {
  const root = pluginDir(t);
  const body = (label) => `
export async function createImpl({ store }) {
  return {
    tools: { probe_tool: async (ctx, id, params) => {
      if (params.delayMs) await new Promise((r) => setTimeout(r, params.delayMs));
      return { text: ${JSON.stringify(label)} + ":" + String(store.disposed ?? []) };
    } },
    dispose: async () => { (store.disposed ??= []).push(${JSON.stringify(label)}); },
  };
}`;
  writeRelease(root, "r1", { body: body("one") });
  writeRelease(root, "r2", { body: body("two") });
  setCurrent(root, "r1");
  const shell = register(t, root);
  const slow = shell.call("probe_tool", { x: "", delayMs: 200 });
  await sleep(30);
  setCurrent(root, "r2");
  assert.equal((await shell.call("probe_tool", { x: "" })).text, "two:", "not disposed while r1 still runs a call");
  assert.equal((await slow).text, "one:");
  await sleep(20);
  assert.equal((await shell.call("probe_tool", { x: "" })).text, "two:one");
});

test("a method that already responded and then throws is not answered twice", async (t) => {
  const root = pluginDir(t);
  writeRelease(root, "r1", { body: `
export async function createImpl() {
  return { methods: { "probe.version": ({ respond }) => { respond(true, { ok: 1 }); throw new Error("after"); } } };
}` });
  setCurrent(root, "r1");
  const shell = register(t, root);
  const answers = [];
  await shell.methods.get("probe.version").handler({ params: {}, respond: (...args) => answers.push(args) });
  assert.equal(answers.length, 1);
  assert.equal(answers[0][0], true);
  assert.ok(shell.logs.some((line) => /failed after responding/u.test(line)));
});

function serviceRelease(root, rev, { startFails = false, stopHangs = false } = {}) {
  writeRelease(root, rev, { surface: { ...SURFACE, service: { id: "svc" } }, body: `
export async function createImpl({ store }) {
  return {
    tools: { probe_tool: async () => ({ text: ${JSON.stringify(rev)} }) },
    service: {
      start: async () => { if (${startFails}) throw new Error("start failed"); (store.events ??= []).push("start:${rev}"); },
      stop: async () => { if (${stopHangs}) await new Promise(() => {}); (store.events ??= []).push("stop:${rev}"); },
    },
  };
}` });
}

test("a new service that fails to start brings the old service back", async (t) => {
  const root = pluginDir(t);
  fs.writeFileSync(path.join(root, "surface.json"), JSON.stringify({ ...SURFACE, service: { id: "svc" } }));
  serviceRelease(root, "good");
  serviceRelease(root, "bad", { startFails: true });
  setCurrent(root, "good");
  const id = `probe-svc-${(counter += 1)}`;
  const entry = createHotswapShell({ id, name: "Probe", description: "", pluginRoot: root, stateDir: path.join(root, "state") });
  let service; let factory; const methods = new Map();
  entry.register({ pluginConfig: {}, logger: {}, registerTool: (f) => { factory = f; }, registerService: (s) => { service = s; },
    registerGatewayMethod: (name, handler) => methods.set(name, handler) });
  await service.start({});
  setCurrent(root, "bad");
  assert.equal((await factory({}).execute("c", {})).text, "good");
  const store = globalThis[Symbol.for(`openclaw.v.hotswap.${id}`)].store;
  assert.deepEqual(store.events, ["start:good", "stop:good", "start:good"]);
  const status = await new Promise((resolve) => methods.get(`${id}.hotswap.status`)({ respond: (ok, payload) => resolve(payload) }));
  assert.ok(status.history.some((h) => h.event === "service-restored"));
});

test("worker processes never start the service", async (t) => {
  const root = pluginDir(t);
  fs.writeFileSync(path.join(root, "surface.json"), JSON.stringify({ ...SURFACE, service: { id: "svc" } }));
  serviceRelease(root, "good");
  setCurrent(root, "good");
  const controller = createController({ id: `probe-w-${(counter += 1)}`, pluginRoot: root, role: "worker", stateDir: path.join(root, "state"), surface: readSurface(path.join(root, "surface.json")), logger: {} });
  const signature = controller.domainFor({});
  await controller.startService({}, signature);
  assert.equal(controller.store.events, undefined);
});

test("with nothing active, a failed first load is retried after 30 s", async (t) => {
  const root = pluginDir(t);
  setCurrent(root, "r1"); // the release is not there yet (a transient error)
  let clock = 1_000_000;
  const controller = createController({ id: `probe-retry-${(counter += 1)}`, pluginRoot: root, stateDir: path.join(root, "state"), surface: SURFACE, logger: {}, now: () => clock });
  const signature = controller.domainFor({});
  await assert.rejects(controller.ensure(signature));
  writeRelease(root, "r1", { label: "one" });
  await assert.rejects(controller.ensure(signature), /failed to load/u, "not retried at once");
  clock += 30_000;
  assert.equal(typeof (await controller.ensure(signature)).tools.probe_tool, "function");
});

test("status carries the fields the publish script checks", async (t) => {
  const root = pluginDir(t);
  writeRelease(root, "r1");
  setCurrent(root, "r1");
  const shell = register(t, root);
  await shell.call("probe_tool", { x: "a" });
  const status = (await shell.method(`${shell.id}.hotswap.status`)).payload;
  for (const key of ["pid", "process", "shellVersion", "surfaceSha256", "rev", "swappedAt", "lastError", "heapUsed"]) {
    assert.ok(key in status, key);
  }
  assert.equal(status.process, "gateway");
  assert.equal(status.rev, "r1");
  assert.equal(status.surfaceSha256, surfaceDigest(SURFACE));
});

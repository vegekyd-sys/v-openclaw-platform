import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";

const root = fileURLToPath(new URL("../", import.meta.url));
const candidate = process.env.VLAB_CANDIDATE_RUNTIME;
const dir = candidate ? join(candidate, "production-worker") :
  join(root, "release/captured/feishu-restart-20261225.worker/dist");
const { WorkerPool } = await import(pathToFileURL(join(dir, "worker-pool.mjs")));
const lifecycle = candidate ? join(dir, "worker-runtime-lifecycle.mjs") :
  join(root, "lab/release-files/worker-roll-readiness/worker-runtime-lifecycle.mjs");
const { acquireWorkerRuntime, createWorkerRuntimeLifecycle, rollWorkerRuntime,
  resolveWorkerRuntime } = await import(pathToFileURL(lifecycle));

async function fixture(t) {
  const key = Symbol("test-worker-roll");
  const pools = [];
  const options = { minWorkers: 1, maxWorkers: 1, sessionsPerWorker: 1,
    warmSpareWorkers: 0, workerPath: join(dir, "fake-delayed-ready-worker.mjs"),
    workerEnv: {}, startupTimeoutMs: 5000 };
  const acquire = (mode) => acquireWorkerRuntime(key, () => {
    const pool = new WorkerPool(options);
    pools.push(pool);
    return { pool };
  }, mode);
  let current;
  const bind = runtime => { current = runtime; };
  const service = createWorkerRuntimeLifecycle({ acquire, bind });
  const ctx = {};
  t.after(async () => {
    await Promise.all(pools.map(p => p.close()));
    delete globalThis[key];
  });
  await service.start(ctx);
  return { key, pools, options, acquire, current: () => current, original: current,
    stop: () => service.stop(ctx), roll: () => rollWorkerRuntime(key, acquire, bind) };
}

test("failed replacement keeps the old process serving and allows retry", async t => {
  const f = await fixture(t);
  const old = f.original;
  const pid = old.pool.status().workers[0].pid;
  f.options.workerEnv = { VLAB_FAKE_WORKER_READY_DELAY_MS: "3000" };
  f.options.startupTimeoutMs = 100;
  await assert.rejects(f.roll(), /startup timed out/);
  assert.equal(old.pool.closing, false);
  assert.equal(f.current(), old);
  assert.equal(globalThis[f.key], old);
  assert.equal(old.serviceOwner.runtime, old);
  assert.equal(f.pools[1].status().workers.length, 0);
  assert.equal((await old.pool.dispatch("agent:a:retry", {kind: "ping"})).workerPid, pid);
  f.options.workerEnv = {};
  f.options.startupTimeoutMs = 5000;
  const next = await f.roll();
  assert.equal(resolveWorkerRuntime(f.key, old), next);
  assert.equal(next.generation, old.generation + 1);
  assert.notEqual((await next.pool.dispatch("agent:a:retry", {kind: "ping"})).workerPid, pid);
  await old.pool.drainedPromise;
});

test("duplicate registrations share one warmup, with new turns still served by the old pool", async t => {
  const f = await fixture(t);
  f.options.workerEnv = { VLAB_FAKE_WORKER_READY_DELAY_MS: "200" };
  let otherBinding;
  const both = Promise.all([f.roll(), rollWorkerRuntime(f.key, f.acquire, runtime => {
    otherBinding = runtime;
  })]);
  const during = f.acquire();
  assert.equal(during, f.original);
  assert.equal(f.current(), during);
  const ping = await during.pool.dispatch("agent:a:busy", {kind: "ping", durationMs: 450});
  const [a, b] = await both;
  assert.equal(a, b);
  assert.equal(otherBinding, a);
  assert.equal(f.pools.length, 2);
  assert.notEqual(ping.workerPid, a.pool.status().workers[0].pid);
  assert.equal(f.current(), a);
  await f.original.pool.drainedPromise;
});

test("service stop during warmup cannot resurrect the old owner or replace a newer service", async t => {
  const f = await fixture(t);
  f.options.workerEnv = { VLAB_FAKE_WORKER_READY_DELAY_MS: "300" };
  const pending = assert.rejects(f.roll(), /superseded|closed|exited|closing/);
  await f.stop();
  f.options.workerEnv = {};
  const other = createWorkerRuntimeLifecycle({ acquire: f.acquire, bind() {} });
  await other.start({});
  const live = globalThis[f.key];
  await pending;
  assert.equal(globalThis[f.key], live);
  assert.equal(f.pools[1].status().workers.length, 0);
  assert.equal(live.pool.closing, false);
  assert.equal(live.pool, f.pools[2]);
});

test("lost readiness before cutover leaves the active generation unchanged", async t => {
  const f = await fixture(t);
  const acquire = mode => {
    const runtime = f.acquire(mode);
    const status = runtime.pool.status.bind(runtime.pool);
    runtime.pool.status = () => ({ ...status(), workers: [] });
    return runtime;
  };
  await assert.rejects(rollWorkerRuntime(f.key, acquire, () => assert.fail("early bind")),
    /lost readiness/);
  assert.equal(globalThis[f.key], f.original);
  assert.equal(f.original.pool.closing, false);
  assert.equal(f.pools[1].closing, true);
  assert.ok((await f.original.pool.dispatch("agent:a:live", {kind: "ping"})).workerPid);
});

test("production registration passes the staged acquisition through the roll callback", () => {
  const index = readFileSync(candidate ? join(dir, "index.mjs") :
    join(root, "lab/release-files/worker-roll-readiness/index.mjs"), "utf8");
  assert.match(index, /rollWorkerRuntime\(\s*SHARED_POOL_KEY,\s*\(mode\) => acquireSharedPool\(poolOptions, workerConfigPath, mode\)/);
  assert.match(index, /return runtime;\s*\}, mode\);/);
});

test("reject a superseded config before handoff and preserve progress and cancellation routes", async t => {
  const f = await fixture(t);
  const { NativeLaneProgressBridge } = await import(pathToFileURL(join(dir, "native-lane-progress.mjs")));
  const bridge = new NativeLaneProgressBridge();
  let calls = 0;
  f.original.nativeLaneProgressBridge = bridge;
  f.original.nativeRequestsByRunId = new Map([["run",{ pool:f.original.pool }]]);
  const remove = bridge.register("request-42", () => { calls++; });
  const acquire = mode => {
    const rt = f.acquire(mode);
    const start = rt.pool.start.bind(rt.pool);
    rt.pool.start = async () => { await start(); rt.pool.configCurrent = () => false; };
    return rt;
  };
  await assert.rejects(rollWorkerRuntime(f.key, acquire, () => assert.fail("early bind")), /config changed/);
  assert.equal(globalThis[f.key], f.original);
  const next = await f.roll();
  assert.equal(next.nativeRequestsByRunId.get("run").pool, f.original.pool);
  await next.nativeLaneProgressBridge.relay({requestId:"request-42"});
  remove();
  assert.equal(calls, 1);
  assert.equal(bridge.missing, 0);
  assert.equal(bridge.handlers.size, 0);
});

test("joint release retries a failed roll with backoff even without a new file change", async t => {
  const {cpSync,mkdtempSync,writeFileSync,rmSync}=await import("node:fs");
  const {tmpdir}=await import("node:os");
  const temp=mkdtempSync(join(tmpdir(),"worker-roll-retry-"));
  t.after(()=>rmSync(temp,{recursive:true,force:true}));
  const watchFile="worker-config-watch.mjs";
  const realJoint=Boolean(candidate && process.env.VLAB_JOINT_POOL_SHA);
  if(!realJoint) {
    cpSync(join(root,"lab/release-files/worker-roll-readiness",watchFile),join(temp,watchFile));
    cpSync(join(dir,"worker-config-derive.mjs"),join(temp,"worker-config-derive.mjs"));
  }
  const { createWorkerConfigWatch,readWorkerConfigSnapshot } = await import(pathToFileURL(join(realJoint?dir:temp,watchFile)));
  t.mock.timers.enable({apis:["Date"],now:1000});
  const path=join(temp,"worker.json");
  writeFileSync(path,'{"version":"a"}');
  let active=readWorkerConfigSnapshot(path);
  let tries=0;
  const watch=createWorkerConfigWatch({gatewayConfigPath:path,workerConfigPath:path,
    derive:()=>({ok:true,changed:false}), runningWorkerConfig:()=>active,
    onWorkerConfigChanged:()=>{ if (++tries===1)return false; active=readWorkerConfigSnapshot(path); }});
  writeFileSync(path,'{"version":"new"}');
  const twice=async()=>{await watch.tick();await watch.tick();};
  await twice();await twice();assert.equal(tries,1);
  t.mock.timers.tick(30000);await twice();assert.equal(tries,2);
  t.mock.timers.tick(300000);await twice();assert.equal(tries,2);
});

test("cold start reacquires a stale config once, only while still owning the service",async()=>{
  for(const succeeds of [true,false]){
    let acquired=0;
    const service=createWorkerRuntimeLifecycle({bind(){},acquire(){
      const n=++acquired;
      return {pool:{closing:false,async start(){
        if(n===1||!succeeds){this.closing=true;throw Object.assign(Error("drift"),{code:"WORKER_CONFIG_CHANGED"});}
      },async close(){this.closing=true;},beginDrain(){this.closing=true;}}};
    }});
    const ctx={};
    if(succeeds)await service.start(ctx);else await assert.rejects(service.start(ctx),/drift/);
    assert.equal(acquired,2);
    await service.stop(ctx);
  }
});

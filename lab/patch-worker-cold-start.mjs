// Generate the Worker plugin files from the frozen capture. Keep the
// 1229 release plans reproducible and reject any previously unseen input.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const capture = fileURLToPath(new URL('../release/captured/workboard-sweep-20270101.worker/dist/', import.meta.url));
export const before = {
  'index.mjs': '90a5ee11abc2cc1de800d49e183d8afe572e3b74acf2de0822ec9c9178ac4ea5',
  'worker-pool.mjs': '1e79bb92775462fb38137b4eb35073fe6e719c1bc8b56ae0e65695e493c1dc63',
  'worker-runtime-lifecycle.mjs': 'd5e5be6586036694b67c6b3b9fe3235ce89ebf35021f3c6537369fb15a07c83b',
};
const sha = value => createHash('sha256').update(value).digest('hex');
function once(text, anchor, replacement) {
  assert.equal(text.split(anchor).length, 2, 'Cold-start anchor changed: ' + anchor);
  return text.replace(anchor, () => replacement);
}

export function patch(file, source) {
  assert.equal(sha(source), before[file], 'Unexpected Worker input: ' + file);
  if (file === 'index.mjs') return patchRegistration(source);
  if (file === 'worker-runtime-lifecycle.mjs') return patchLifecycle(source);

  let out = once(source, '    await Promise.all(startups);', `    try {
      await Promise.all(startups);
    } catch (error) {
      // A cold sibling may already own a running turn. Only tolerate the
      // typed startup deadline in a live, owned, config-current generation.
      if (error.code !== "VLAB_WORKER_STARTUP_TIMEOUT" || this.closing ||
          !this.isServingGeneration?.() || !this.configCurrent() ||
          !this.liveReadyCount()) throw error;
      process.stderr.write("[vlab-worker] degraded startup ready=" +
        this.liveReadyCount() + "/" + this.minWorkers + "\\n");
      this.handleDemandFailure(error);
    }`);
  out = once(out, '        child.kill("SIGKILL");\n      }, this.startupTimeoutMs);',
    '        handle.startupTimedOut = true;\n        child.kill("SIGKILL");\n      }, this.startupTimeoutMs);');
  out = once(out, '        handle.ready = true;', `        handle.ready = true;
        if (this.liveReadyCount() >= this.minWorkers) this.clearFloorRetry();`);
  out = once(out, '    if (!this.closing) this.restoreCapacity();', `    if (this.closing) return;
    // Only the exit callback replaces a timed-out child. No extra fork in
    // the timeout handler. Fresh demand still uses its own admission path.
    if (worker.startupTimedOut && this.workers.size < this.minWorkers &&
        this.liveReadyCount() && this.isServingGeneration?.()) {
      this.deferFloorRetry();
      return;
    }
    this.restoreCapacity();
  }

  liveReadyCount() {
    return [...this.workers.values()].filter(w => w.ready && !w.retiring &&
      w.child.connected && !w.child.killed && w.child.exitCode === null &&
      w.child.signalCode === null).length;
  }

  clearFloorRetry() {
    clearTimeout(this.floorRetryTimer);
    this.floorRetryTimer = undefined;
    this.floorRetryDelayMs = 0;
  }

  deferFloorRetry() {
    if (this.floorRetryTimer) return;
    const delay = this.floorRetryDelayMs ? Math.min(120_000, this.floorRetryDelayMs * 2) : 30_000;
    this.floorRetryDelayMs = delay;
    process.stderr.write("[vlab-worker] floor retry after startup timeout delayMs=" + delay + "\\n");
    this.floorRetryTimer = setTimeout(() => {
      this.floorRetryTimer = undefined;
      if (!this.closing && this.isServingGeneration?.()) this.restoreCapacity();
    }, delay);
    this.floorRetryTimer.unref?.();`);
  out = once(out, '  restoreCapacity() {', `  restoreCapacity() {
    // Loss of the last usable child takes precedence over backoff.
    if (this.floorRetryTimer) {
      if (this.liveReadyCount()) return this.requestPump();
      this.clearFloorRetry();
    }`);
  // Starting processes occupy slots but cannot replace the surviving
  // resident. Neither periodic path may trade it for unready capacity.
  const idle = '      this.workers.size - this.capacityFloor() - this.retiringWorkerCount();';
  out = once(out, idle, idle + `
    if (this.isServingGeneration?.()) {
      removable = Math.min(removable, this.liveReadyCount() - this.minWorkers);
    }`);
  const recycle = '  async recycleOverGrownWorker() {';
  out = once(out, recycle, recycle + `
    if (this.isServingGeneration?.() && this.liveReadyCount() < this.minWorkers) return;`);
  const retire = '      this.recycledWorkerCount += 1;';
  out = once(out, retire, `      if (this.isServingGeneration?.() && this.liveReadyCount() <= this.minWorkers) return;
` + retire);
  out = once(out, '      started: this.started,', `      started: this.started,
      belowMinimum: this.liveReadyCount() < this.minWorkers,
      floorRetryDelayMs: this.floorRetryTimer ? this.floorRetryDelayMs : 0,`);
  const close = '    clearTimeout(this.configTimer);\n    this.closing = true;';
  assert.equal(out.split(close).length, 3, 'drain and close anchors changed');
  // beginDrain owns in-flight work even if stop races an unfinished start.
  out = once(out, '      await this.close();\n      throw error;',
    '      if (!this.draining) await this.close();\n      throw error;');
  return out.replaceAll(close, '    this.clearFloorRetry();\n' + close);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const dir = process.argv[2];
  assert(dir, 'Supply a new local output directory');
  const files = Object.keys(before).map(file =>
    [file, patch(file, readFileSync(join(capture, file), 'utf8'))]);
  mkdirSync(dir);
  for (const [file, content] of files) {
    writeFileSync(join(dir, file), content, { flag: 'wx' });
    console.log(JSON.stringify({ source: join(dir, file), target: 'production-worker/' + file,
      before: before[file], after: sha(content) }));
  }
}

function patchRegistration(source) {
  const service = source.slice(source.indexOf('    api.registerService({'), source.indexOf('    api.registerAgentHarness({'));
  assert(service.includes('await poolLifecycle.start(context);'));
  let out = once(source, service, `    // Opt in only when the declared primary is VDS through Codex.
    function useBackgroundWorkers(config) {
      const agents = config?.agents;
      const defaults = agents?.defaults;
      const primary = model => typeof model === "string" ? model : model?.primary;
      const ref = "deepseek/vds-deepseek-flash";
      const runtime = value => typeof value === "string" ? value : value?.id;
      const base = defaults?.models?.[ref]?.agentRuntime;
      const plugins = config?.plugins;
      if (primary(defaults?.model) !== ref || runtime(base) !== "codex" ||
          plugins?.enabled === false || plugins?.entries?.codex?.enabled === false ||
          plugins?.deny?.includes("codex") ||
          (plugins?.allow?.length && !plugins.allow.includes("codex"))) return false;
      const entries = agents.entries ? Object.entries(agents.entries) :
        (agents.list ?? []).map(entry => [entry.id, entry]);
      const system = defaults.systemAgent?.agentId;
      return entries.every(([id, entry]) => {
        if (entries.length > 1 && id !== "makaron" && id !== system && !entry.default) return true;
        return (!entry.model || primary(entry.model) === ref) &&
          runtime(entry.models?.[ref]?.agentRuntime ?? base) === "codex";
      });
    }

    api.registerService({
      id: "vlab-agent-worker-isolation",
      async start(context) {
        if (useBackgroundWorkers(context?.config ?? api.config)) {
          // The native plugin loop awaits start() serially. Own the lifecycle
          // immediately, but let the loop continue before the first fork.
          poolLifecycle.start(context, { background: true, logger: api.logger })
            .catch(() => api.logger.warn("Worker background startup stopped"));
          workerConfigWatch.start();
          return;
        }
        await poolLifecycle.start(context);
        workerConfigWatch.start();
        api.logger.info(
          "vLab Agent Worker Isolation started with " + minWorkers + "-" + maxWorkers +
          " elastic workers and " + sessionsPerWorker + " sessions per worker",
        );
      },
      async stop(context) {
        workerConfigWatch.stop();
        await poolLifecycle.stop(context);
      },
    });

`);
  return once(out, '          ...pool.status(),', `          ...pool.status(),
          ...(sharedPool.serviceOwner?.background ? {
            startupMode: "background-vds",
            startupPhase: sharedPool.serviceOwner.retryDelayMs ? "retrying" :
              pool.closing ? "closed" : sharedPool.serviceOwner.warming ? "warming" :
              pool.liveReadyCount() < pool.minWorkers ? "degraded" : "ready",
            startupRetryDelayMs: sharedPool.serviceOwner.retryDelayMs ?? 0,
          } : {}),`);
}

function patchLifecycle(source) {
  let out = once(source, 'function publishRuntime(key, runtime, previous) {', `function publishRuntime(key, runtime, previous) {
  // Admission can have started the pool before service.start(). Resolve the
  // current lease at failure time. Private rolls must still reach the floor.
  runtime.pool.isServingGeneration = () => globalThis[key] === runtime &&
    runtime.serviceOwner?.runtime === runtime && !runtime.serviceOwner.stopped;`);
  out = once(out, '  if (!staged && previous && !previous.pool.closing) return previous;',
    `  // A duplicate registration during backoff must not publish an unowned pool.
  if (!staged && previous && (!previous.pool.closing ||
      (previous.serviceOwner?.retryDelayMs && !previous.serviceOwner.stopped))) return previous;`);
  out = once(out, '      if (Date.now() >= deadline) throw error;', `      // A known outage is not a transient config handoff. Do not hold a
      // fallback turn for the whole generation handoff window.
      if (globalThis[key]?.serviceOwner?.retryDelayMs || Date.now() >= deadline) throw error;`);
  out = once(out, '  const owner = previous.serviceOwner;', `  const owner = previous.serviceOwner;
  if (owner.warming) throw new Error("Worker service is still starting");`);
  out = once(out, '    start(context) {', '    start(context, { background = false, logger } = {}) {');
  out = once(out, '      owners.set(key, owner);', `      owner.background = background;
      owner.warming = background;
      owners.set(key, owner);`);
  out = once(out, '      owner.startPromise = (async () => {', `      owner.startPromise = (async () => {
        if (background) {
          await new Promise(resolve => setImmediate(resolve));
          if (owner.stopped || runtime.serviceOwner !== owner) return;
        }
        let backoff = 30_000;`);
  out = once(out, `              if (attempt || error.code !== "WORKER_CONFIG_CHANGED" || owner.stopped ||
                  runtime.serviceOwner !== owner || !runtime.pool.closing) throw error;`,
    `              if (background && (owner.stopped || runtime.serviceOwner !== owner)) return;
              if (owner.stopped || runtime.serviceOwner !== owner || !runtime.pool.closing) throw error;
              if (attempt || error.code !== "WORKER_CONFIG_CHANGED") {
                if (!background || !runtime.pool.isServingGeneration?.()) throw error;
                owner.retryDelayMs = backoff;
                logger?.warn?.("Worker unavailable, background retry in " + backoff + "ms");
                await new Promise(resolve => {
                  const timer = setTimeout(resolve, backoff);
                  timer.unref?.();
                  owner.cancelRetry = () => { clearTimeout(timer); resolve(); };
                });
                owner.cancelRetry = undefined;
                owner.retryDelayMs = 0;
                if (owner.stopped || runtime.serviceOwner !== owner ||
                    !runtime.pool.isServingGeneration?.()) return;
                backoff = Math.min(120_000, backoff * 2);
              }`);
  out = once(out, '          if (owner.stopped || runtime.serviceOwner !== owner || runtime.pool.closing) {',
    `          owner.warming = false;
          if (owner.stopped || runtime.serviceOwner !== owner || runtime.pool.closing) {`);
  out = once(out, '            await runtime.pool.close();\n            if (runtime.serviceOwner === owner)',
    '            if (!owner.stopped) await runtime.pool.close();\n            if (runtime.serviceOwner === owner)');
  return once(out, '      owner.stopped = true;', `      owner.stopped = true;
      owner.cancelRetry?.();`);
}

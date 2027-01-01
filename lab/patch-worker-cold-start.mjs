// Generate the two Worker plugin files from the frozen capture. Keep the
// 1229 release plans reproducible and reject any previously unseen input.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const capture = fileURLToPath(new URL('../release/captured/workboard-sweep-20270101.worker/dist/', import.meta.url));
export const before = {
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
  if (file === 'worker-runtime-lifecycle.mjs') {
    return once(source, 'function publishRuntime(key, runtime, previous) {', `function publishRuntime(key, runtime, previous) {
  // Admission can have started the pool before service.start(). Resolve the
  // current lease at failure time. Private rolls must still reach the floor.
  runtime.pool.isServingGeneration = () => globalThis[key] === runtime &&
    runtime.serviceOwner?.runtime === runtime && !runtime.serviceOwner.stopped;`);
  }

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

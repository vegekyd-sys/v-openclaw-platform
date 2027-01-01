// Share only a live generation across OpenClaw's duplicate runtime registries.
// Service ownership is tied to the native service context, not module identity:
// a cached plugin registration can be started again with a new service context.
//
// worker-generations.1: a replaced generation drains instead of being killed.
// Stopping a service only stops admission; the new generation starts at once
// and takes over unassigned turns, while runs already in the old Workers finish
// there. WorkerPool.close() stays the hard stop.
export function acquireWorkerRuntime(key, createRuntime, { staged = false } = {}) {
  const previous = globalThis[key];
  // A duplicate registration during backoff must not publish an unowned pool.
  if (!staged && previous && (!previous.pool.closing ||
      (previous.serviceOwner?.retryDelayMs && !previous.serviceOwner.stopped))) return previous;
  const runtime = createRuntime();
  runtime.generation = (previous?.generation ?? 0) + 1;
  runtime.pool.generation = runtime.generation;
  inheritRoutes(runtime, previous);
  // A roll builds a private generation. Registration and admission still see
  // the current one until all minimum Workers have acknowledged readiness.
  if (!staged) publishRuntime(key, runtime, previous);
  return runtime;
}

function publishRuntime(key, runtime, previous) {
  // Admission can have started the pool before service.start(). Resolve the
  // current lease at failure time. Private rolls must still reach the floor.
  runtime.pool.isServingGeneration = () => globalThis[key] === runtime &&
    runtime.serviceOwner?.runtime === runtime && !runtime.serviceOwner.stopped;
  if (previous) {
    runtime.predecessor = previous;
    runtime.predecessorDrained = Promise.resolve(previous.pool.beginDrain(runtime.pool));
    runtime.predecessorDrained.catch(() => {});
  }
  globalThis[key] = runtime;
}

function inheritRoutes(runtime, previous) {
  if (previous) {
    // A pending run can move pools before its first IPC. Its registered
    // progress and cancellation handles must outlive that handoff.
    if (previous.nativeRequestsByRunId) runtime.nativeRequestsByRunId = previous.nativeRequestsByRunId;
    if (previous.nativeLaneProgressBridge) runtime.nativeLaneProgressBridge = previous.nativeLaneProgressBridge;
  }
}

// Prepared model snapshots can retain a harness registration whose service was
// never restarted. Resolve only at admission, then keep that generation for the
// entire request. Never create a pool using a stale snapshot's configuration.
export function resolveWorkerRuntime(key, captured) {
  if (!captured.pool.closing) return captured;
  const current = globalThis[key];
  if (current && !current.pool.closing && current.serviceOwner && !current.serviceOwner.stopped) {
    return current;
  }
  throw new Error("worker pool is closing; no active service generation");
}

// A turn admitted during the few seconds of a plugin reload waits for the next
// generation instead of failing.
export async function awaitWorkerRuntime(key, captured, { timeoutMs = 60_000, intervalMs = 50 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return resolveWorkerRuntime(key, captured);
    } catch (error) {
      // A known outage is not a transient config handoff. Do not hold a
      // fallback turn for the whole generation handoff window.
      if (globalThis[key]?.serviceOwner?.retryDelayMs || Date.now() >= deadline) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

// Operator-requested roll: replace the live generation so new Workers re-read
// worker code, worker config and plugins from disk, without a Gateway restart.
// Service ownership moves to the new generation; the old one drains.
export async function rollWorkerRuntime(key, acquire, bind) {
  const previous = globalThis[key];
  if (!previous || previous.pool.closing || !previous.serviceOwner || previous.serviceOwner.stopped) {
    throw new Error("no active worker generation to roll");
  }
  const owner = previous.serviceOwner;
  if (owner.warming) throw new Error("Worker service is still starting");
  // rollInFlight in index.mjs is per registration. Duplicate registrations
  // share the runtime, so only one may prepare a replacement for this owner.
  if (previous.pendingRoll) {
    const active = await previous.pendingRoll.promise;
    if (globalThis[key] === active && !active.pool.closing) bind(active);
    return active;
  }
  const runtime = acquire({ staged: true });
  if (runtime === previous) throw new Error("worker generation did not change");
  const roll = { runtime, promise: null };
  previous.pendingRoll = roll;
  try {
    roll.promise = (async () => {
      try {
        await runtime.pool.start();
        if (globalThis[key] !== previous || previous.pool.closing ||
            previous.serviceOwner !== owner || owner.stopped || runtime.pool.closing) {
          throw new Error("Worker roll was superseded");
        }
        // A child can exit after its ready message while another slot is
        // still starting. Check the live set as well as the startup promises.
        const { workers, minWorkers } = runtime.pool.status();
        if (workers.filter(w => w.ready && !w.retiring).length < minWorkers) {
          throw new Error("replacement worker generation lost readiness");
        }
        if (runtime.pool.configCurrent?.() === false) throw new Error("Worker config changed during roll");
        // No await between checking the lease and handing off admission.
        bind(runtime);
      } catch (error) {
        await runtime.pool.close();
        throw error;
      }
      runtime.serviceOwner = owner;
      owner.runtime = runtime;
      previous.serviceOwner = undefined;
      publishRuntime(key, runtime, previous);
      return runtime;
    })();
    return await roll.promise;
  } finally {
    delete previous.pendingRoll;
  }
}

export function createWorkerRuntimeLifecycle({ acquire, bind }) {
  const owners = new WeakMap();
  const defaultContext = {};
  const contextKey = context => context && typeof context === "object"
    ? context : defaultContext;

  return {
    start(context, { background = false, logger } = {}) {
      const key = contextKey(context);
      const existing = owners.get(key);
      if (existing) {
        if (existing.stopped) return Promise.reject(new Error("Worker service context is retired"));
        return existing.startPromise;
      }
      let runtime = acquire();
      const owner = { runtime, stopped: false, startPromise: null, stopPromise: null };
      owner.background = background;
      owner.warming = background;
      owners.set(key, owner);
      runtime.serviceOwner = owner;
      owner.startPromise = (async () => {
        if (background) {
          await new Promise(resolve => setImmediate(resolve));
          if (owner.stopped || runtime.serviceOwner !== owner) return;
        }
        let backoff = 30_000;
        try {
          if (owner.stopped || runtime.serviceOwner !== owner) {
            throw new Error("Worker service start was superseded");
          }
          // One re-acquisition covers a config rewrite between registration
          // and service start. Never resurrect a stopped or superseded owner.
          for (let attempt = 0; ; attempt++) {
            bind(runtime);
            try {
              await runtime.pool.start();
              break;
            } catch (error) {
              if (background && (owner.stopped || runtime.serviceOwner !== owner)) return;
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
              }
              runtime.serviceOwner = undefined;
              const fresh = acquire();
              if (fresh.serviceOwner && fresh.serviceOwner !== owner) throw error;
              runtime = owner.runtime = fresh;
              runtime.serviceOwner = owner;
            }
          }
          owner.warming = false;
          if (owner.stopped || runtime.serviceOwner !== owner || runtime.pool.closing) {
            throw new Error("Worker service start was superseded");
          }
        } catch (error) {
          if (runtime.serviceOwner === owner) {
            if (!owner.stopped) await runtime.pool.close();
            if (runtime.serviceOwner === owner) runtime.serviceOwner = undefined;
          }
          throw error;
        }
      })();
      return owner.startPromise;
    },
    stop(context) {
      const owner = owners.get(contextKey(context));
      if (!owner) return Promise.resolve();
      if (owner.stopPromise) return owner.stopPromise;
      owner.stopped = true;
      owner.cancelRetry?.();
      owner.stopPromise = (async () => {
        // A late stop belongs only to the generation and lease it started.
        // A roll may have moved this owner to a newer generation.
        const runtime = owner.runtime;
        if (runtime.serviceOwner !== owner) return;
        try {
          // Stop admission only; the next generation adopts unassigned turns
          // and admitted runs finish in the Workers that own them.
          runtime.pool.beginDrain();
          // A private generation must not survive a service stop.
          if (runtime.pendingRoll) await runtime.pendingRoll.runtime.pool.close();
          await owner.startPromise.catch(() => {});
        } finally {
          if (runtime.serviceOwner === owner) runtime.serviceOwner = undefined;
        }
      })();
      return owner.stopPromise;
    },
  };
}

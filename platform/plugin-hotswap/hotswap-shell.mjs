// hotswap-shell v1.0.3 — the stable outer layer of a V plugin on OpenClaw 9.1.
//
// OpenClaw 9.1 caches a plugin's entry module for the life of the process, and
// a `plugins.*` reload only re-runs register() on the cached module, so new
// plugin code needs a Gateway restart (docs/plugin-hot-update-91.md). This
// shell is the part that never changes: register() registers proxies for what
// surface.json declares, and each proxy forwards to the implementation in
// releases/<rev>/impl.mjs named by the one-line file `current`. A new rev is a
// new directory, hence a new ES module URL: `import()` runs the new code.
//
//   <pluginRoot>/index.js            export default createHotswapShell({...})
//   <pluginRoot>/hotswap-shell.mjs   this file, vendored (keep the header line)
//   <pluginRoot>/surface.json        tools, hooks, methods, service: fixed until restart
//   <pluginRoot>/current             "<rev>\n", replaced atomically (write tmp, rename)
//   <pluginRoot>/releases/<rev>/impl.mjs, surface.json, templates/…
//
// impl.mjs:
//   export async function createImpl({ sdk, config, logger, store, paths, role, rev, host }) {
//     // host: the latest registration's api.runtime, api.config, api.registrationMode;
//     // logger: forwards to the latest registration's api.logger
//     return { tools: { name: (ctx, toolCallId, params, signal, onUpdate) => result },
//              hooks: { before_tool_call: (event, ctx) => … },
//              methods: { "x.y": (opts) => … },              // opts as 9.1 passes them
//              service: { start(ctx), stop({ reason }) },     // Gateway process only
//              selfTest: async () => {},                      // pure checks, no network
//              dispose: async () => {} };                     // after it is replaced
//   }
//
// Rules the shell enforces:
//   - A rev whose surface.json differs from the loaded surface is refused (that
//     change needs a restart); so is one whose import, createImpl or selfTest
//     throws. The previous rev keeps running; the failure is reported in status
//     and in procs/<pid>.json, and that rev is not retried until `current` changes.
//   - Every proxied call checks `current` first (one statSync) and swaps before
//     running; a 2 s unref timer covers idle processes. Calls already running
//     finish on the implementation they started with.
//   - A hook never fails the caller because of the shell and never loads a
//     rev on its own path (9.1 hooks have short fail-closed timeouts): it runs
//     on the implementation already active, starts any pending swap in the
//     background, and returns undefined when nothing is active or it throws.
//     Tools and methods wait for a pending swap; a tool reports errors.
//   - A replaced implementation's dispose() runs once its last in-flight call
//     ends (at most 5 min later). A failed service hand-over restarts the old
//     service. With nothing active, a failed rev is retried every 30 s.
//   - `store` (one per process and plugin) survives swaps: keep in-memory state
//     there, as plain data the next rev can read.
//   - Each process follows `current` itself: Gateway and agent workers alike, no
//     worker roll needed. Built-in methods: <id>.hotswap (check now) and
//     <id>.hotswap.status.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const HOTSWAP_SHELL_VERSION = "1.0.3";
const CHECK_INTERVAL_MS = 2_000;
const SERVICE_STOP_TIMEOUT_MS = 10_000;
const DISPOSE_WAIT_MS = 5 * 60_000;
const FIRST_LOAD_RETRY_MS = 30_000;
const REV_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/u;

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value;
}
const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");
/** The surface's identity: key order and whitespace do not matter. */
export function surfaceDigest(surface) {
  return sha256(JSON.stringify(canonical(surface)));
}

/** surface.json: { tools: [{name,label,description,parameters}], hooks: [{name,priority?,timeoutMs?}], methods: [{name,scope?}], service?: {id} } */
export function readSurface(file) {
  const surface = JSON.parse(fs.readFileSync(file, "utf8"));
  for (const key of ["tools", "hooks", "methods"]) {
    if (surface[key] !== undefined && !Array.isArray(surface[key])) throw new TypeError(`surface.${key} must be an array`);
  }
  return { tools: [], hooks: [], methods: [], ...surface };
}

function defaultStateDir(id) {
  const base = process.env.OPENCLAW_STATE_DIR || path.join(os.homedir(), ".openclaw");
  return path.join(base, "plugin-hotswap", id);
}

function processRole() {
  return process.env.VLAB_WORKER_CHILD === "1" ? "worker" : "gateway";
}

const errorText = (error) => String(error?.stack ?? error?.message ?? error).split("\n").slice(0, 3).join(" | ").slice(0, 500);

function withTimeout(promise, ms, what) {
  let timer;
  return Promise.race([
    Promise.resolve(promise).finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms} ms`)), ms);
      timer.unref?.();
    }),
  ]);
}

/**
 * The per-process controller for one plugin: which rev is active for which
 * plugin config, loading and swapping, and the status report. Exported for
 * tests; plugins use createHotswapShell.
 */
export function createController({ id, pluginRoot, sdk = {}, stateDir = defaultStateDir(id), role = processRole(), logger = console, surface, now = Date.now }) {
  const surfaceSha = surfaceDigest(surface);
  const key = Symbol.for(`openclaw.v.hotswap.${id}`);
  // One store per process and plugin; kept across swaps and repeated register() calls.
  globalThis[key] ??= { store: {} };
  const store = globalThis[key].store;
  const currentFile = path.join(pluginRoot, "current");
  const domains = new Map(); // config signature -> { config, active, loading, failed }
  const history = [];
  let currentSeen = { stamp: null, rev: null };
  let lastError = null;
  let service = null; // { ctx, startedImpl } while the Gateway runs the service
  let swappedAt = null;

  const readCurrent = () => {
    let stat;
    try {
      stat = fs.statSync(currentFile);
    } catch (error) {
      return { rev: null, error: `no current file: ${error.code ?? error.message}` };
    }
    const stamp = `${stat.ino}:${stat.mtimeMs}:${stat.size}`;
    if (stamp !== currentSeen.stamp) {
      const rev = fs.readFileSync(currentFile, "utf8").trim();
      currentSeen = { stamp, rev: REV_PATTERN.test(rev) ? rev : null, error: REV_PATTERN.test(rev) ? null : `invalid rev in current: ${JSON.stringify(rev.slice(0, 40))}` };
    }
    return currentSeen;
  };

  const writeProcReport = () => {
    try {
      const dir = path.join(stateDir, "procs");
      fs.mkdirSync(dir, { recursive: true });
      const tmp = path.join(dir, `.${process.pid}.json.tmp`);
      fs.writeFileSync(tmp, JSON.stringify(status(), null, 2));
      fs.renameSync(tmp, path.join(dir, `${process.pid}.json`));
    } catch {
      // Reporting is best effort; it must never break a call.
    }
  };

  const record = (entry) => {
    history.push({ at: now(), ...entry });
    if (history.length > 20) history.splice(0, history.length - 20);
  };

  async function load(rev, domain) {
    const releaseDir = path.join(pluginRoot, "releases", rev);
    const releaseSurface = readSurface(path.join(releaseDir, "surface.json"));
    if (surfaceDigest(releaseSurface) !== surfaceSha) {
      throw new Error(`rev ${rev} changes the registered surface (tools, hooks, methods or service); that needs a Gateway restart`);
    }
    const module = await import(pathToFileURL(path.join(releaseDir, "impl.mjs")).href);
    if (typeof module.createImpl !== "function") throw new Error(`rev ${rev}: impl.mjs exports no createImpl`);
    const impl = await module.createImpl({
      sdk, config: domain.config, logger: domain.logger, store, role, rev,
      paths: { pluginRoot, releaseDir, stateDir },
      host: domain.host,
    });
    if (!impl || typeof impl !== "object") throw new Error(`rev ${rev}: createImpl returned no implementation`);
    if (typeof impl.selfTest === "function") await impl.selfTest();
    return impl;
  }

  // Service hand-over (Gateway only). If the new service fails to start, or
  // the old one does not stop in time (it may be half stopped), the old
  // service is started again and the swap fails: never zero services.
  async function swapService(next) {
    if (!service || role !== "gateway") return;
    const running = service.startedImpl;
    try {
      if (running?.service?.stop) await withTimeout(running.service.stop({ reason: "hotswap" }), SERVICE_STOP_TIMEOUT_MS, "service stop");
      service.startedImpl = null;
      if (next?.service?.start) await next.service.start(service.ctx);
      service.startedImpl = next;
    } catch (error) {
      if (running?.service?.start) {
        try {
          await running.service.start(service.ctx);
          service.startedImpl = running;
          record({ event: "service-restored", error: errorText(error) });
        } catch (restartError) {
          record({ event: "service-lost", error: errorText(restartError) });
        }
      }
      throw error;
    }
  }

  // A replaced implementation is disposed once no call still runs on it
  // (at most DISPOSE_WAIT_MS later), never under a call in flight.
  function retire(entry) {
    entry.retired = true;
    const dispose = () => {
      if (entry.disposed) return;
      entry.disposed = true;
      clearTimeout(entry.disposeTimer);
      if (typeof entry.impl.dispose === "function") Promise.resolve().then(() => entry.impl.dispose()).catch(() => {});
    };
    entry.dispose = dispose;
    if (entry.inflight === 0) dispose();
    else {
      entry.disposeTimer = setTimeout(dispose, DISPOSE_WAIT_MS);
      entry.disposeTimer.unref?.();
    }
  }

  /** The active entry for this config; loads and swaps first if `current` moved. */
  async function ensureEntry(signature) {
    const domain = domains.get(signature);
    const { rev, error } = readCurrent();
    if (!rev) {
      lastError = error;
      if (domain.active) return domain.active;
      throw new Error(`${id}: ${error}`);
    }
    if (domain.active?.rev === rev) return domain.active;
    // A failed rev is not retried while `current` names it, except when
    // nothing is running at all (say a transient disk error at startup).
    if (domain.failed?.rev === rev && (domain.active || now() - domain.failed.at < FIRST_LOAD_RETRY_MS)) {
      if (domain.active) return domain.active;
      throw new Error(`${id}: rev ${rev} failed to load: ${domain.failed.error}`);
    }
    domain.loading ??= (async () => {
      const previous = domain.active;
      try {
        const impl = await load(rev, domain);
        if (domains.size === 1 || domain === domains.values().next().value) await swapService(impl);
        domain.active = { rev, impl, loadedAt: now(), inflight: 0, retired: false };
        domain.failed = null;
        lastError = null;
        swappedAt = now();
        record({ event: "swapped", from: previous?.rev ?? null, to: rev });
        logger.info?.(`${id}: running rev ${rev}${previous ? ` (was ${previous.rev})` : ""}`);
        if (previous) retire(previous);
      } catch (loadError) {
        domain.failed = { rev, error: errorText(loadError), at: now() };
        lastError = `rev ${rev}: ${domain.failed.error}`;
        record({ event: "failed", rev, error: domain.failed.error });
        logger.warn?.(`${id}: rev ${rev} not loaded, staying on ${previous?.rev ?? "nothing"}: ${domain.failed.error}`);
      } finally {
        domain.loading = null;
        writeProcReport();
      }
    })();
    await domain.loading;
    if (domain.active) return domain.active;
    throw new Error(`${id}: rev ${rev} failed to load: ${domain.failed?.error}`);
  }

  async function ensure(signature) {
    return (await ensureEntry(signature)).impl;
  }

  /** Run `fn(impl)` on the implementation current at the start; it finishes there. */
  async function run(signature, fn) {
    const entry = await ensureEntry(signature);
    entry.inflight += 1;
    try {
      return await fn(entry.impl);
    } finally {
      entry.inflight -= 1;
      if (entry.retired && entry.inflight === 0) entry.dispose?.();
    }
  }

  /**
   * For hooks: the implementation already running, never a load on the hook's
   * path (9.1 hooks have short, fail-closed timeouts). A moved `current` is
   * picked up in the background; with no implementation yet, undefined.
   */
  async function runActive(signature, fn) {
    const domain = domains.get(signature);
    const { rev } = readCurrent();
    if (rev && domain.active?.rev !== rev && !domain.loading) void ensureEntry(signature).catch(() => {});
    const entry = domain.active;
    if (!entry) return undefined;
    entry.inflight += 1;
    try {
      return await fn(entry.impl);
    } finally {
      entry.inflight -= 1;
      if (entry.retired && entry.inflight === 0) entry.dispose?.();
    }
  }

  /** `api` fields an implementation may read; the latest registration's values win. */
  function domainFor(config, api = {}) {
    const signature = sha256(JSON.stringify(canonical(config ?? {})));
    if (!domains.has(signature)) {
      const latest = {};
      const log = (level) => (...args) => (latest.logger ?? logger)?.[level]?.(...args);
      domains.set(signature, {
        config: config ?? {}, active: null, loading: null, failed: null, latest,
        // The latest registration's api.logger, for the implementation.
        logger: { debug: log("debug"), info: log("info"), warn: log("warn"), error: log("error") },
        host: {
          get runtime() { return latest.runtime; },
          get config() { return latest.config; },
          get registrationMode() { return latest.registrationMode; },
        },
      });
    }
    Object.assign(domains.get(signature).latest, { runtime: api.runtime, config: api.config, registrationMode: api.registrationMode, logger: api.logger });
    return signature;
  }

  function status() {
    const { rev } = readCurrent();
    const first = domains.values().next().value;
    return {
      id, pid: process.pid, process: role, shellVersion: HOTSWAP_SHELL_VERSION, surfaceSha256: surfaceSha,
      rev: first?.active?.rev ?? null, swappedAt, lastError, heapUsed: process.memoryUsage().heapUsed,
      current: rev, currentError: currentSeen.error ?? null,
      active: [...domains.values()].map((domain) => ({
        rev: domain.active?.rev ?? null, loadedAt: domain.active?.loadedAt ?? null, inflight: domain.active?.inflight ?? 0, failed: domain.failed,
      })),
      history, at: now(),
    };
  }

  async function checkAll() {
    await Promise.all([...domains.keys()].map((signature) => ensure(signature).catch(() => {})));
    return status();
  }

  let timer = null;
  const startTimer = () => {
    if (timer) return;
    timer = setInterval(() => {
      const { rev } = readCurrent();
      if (rev === null) return;
      const due = [...domains.values()].some((d) => d.active?.rev !== rev && (d.failed?.rev !== rev || (!d.active && now() - d.failed.at >= FIRST_LOAD_RETRY_MS)));
      if (due) void checkAll();
    }, CHECK_INTERVAL_MS);
    timer.unref?.();
  };

  return {
    surface, surfaceSha, store, status, checkAll, domainFor, ensure, run, runActive,
    startTimer,
    stop() { clearInterval(timer); timer = null; },
    async startService(ctx, signature) {
      if (role !== "gateway") return; // one service per Gateway, none per worker
      service = { ctx, startedImpl: null };
      const impl = await ensure(signature).catch(() => null);
      // A swap that finished meanwhile may have started it already.
      if (impl && service?.startedImpl !== impl) {
        await impl.service?.start?.(ctx);
        service.startedImpl = impl;
      }
    },
    async stopService(signature, reason = "stop") {
      if (role !== "gateway") return;
      const running = service?.startedImpl;
      service = null;
      await running?.service?.stop?.({ reason });
    },
  };
}

const controllers = new Map();

/**
 * The plugin entry object: { id, name, description, register(api) }. Pass the
 * SDK functions the implementation needs in `sdk` (an implementation loaded
 * by import() cannot resolve `openclaw/plugin-sdk/*` itself).
 */
export function createHotswapShell({ id, name, description, pluginRoot, sdk = {}, stateDir, surfaceFile = path.join(pluginRoot, "surface.json") }) {
  const surface = readSurface(surfaceFile);
  return {
    id,
    name,
    description,
    register(api) {
      const logger = api.logger ?? console;
      // One controller per plugin copy (id and directory) in this process.
      const controllerKey = `${id}\0${path.resolve(pluginRoot)}`;
      let controller = controllers.get(controllerKey);
      if (!controller) {
        controller = createController({ id, pluginRoot, sdk, stateDir, logger, surface });
        controllers.set(controllerKey, controller);
      }
      controller.startTimer();
      const config = api.pluginConfig ?? {};
      const signature = controller.domainFor(config, api);
      // Load the current rev in the background, so the first call is not the one that pays for it.
      void controller.ensure(signature).catch(() => {});

      for (const tool of surface.tools) {
        api.registerTool(
          (ctx) => ({
            name: tool.name,
            label: tool.label ?? tool.name,
            description: tool.description,
            parameters: tool.parameters ?? { type: "object", properties: {} },
            execute(toolCallId, params, signal, onUpdate) {
              return controller.run(signature, (impl) => {
                const handler = impl.tools?.[tool.name];
                if (typeof handler !== "function") throw new Error(`${id}: this rev has no implementation for ${tool.name}`);
                return handler(ctx, toolCallId, params, signal, onUpdate);
              });
            },
          }),
          { name: tool.name },
        );
      }

      for (const hook of surface.hooks) {
        api.on?.(
          hook.name,
          async (event, ctx) => {
            try {
              return await controller.runActive(signature, (impl) => {
                const handler = impl.hooks?.[hook.name];
                return typeof handler === "function" ? handler(event, ctx) : undefined;
              });
            } catch (error) {
              logger.warn?.(`${id}: ${hook.name} hook failed: ${errorText(error)}`);
              return undefined;
            }
          },
          { ...(hook.priority !== undefined ? { priority: hook.priority } : {}), ...(hook.timeoutMs !== undefined ? { timeoutMs: hook.timeoutMs } : {}) },
        );
      }

      for (const method of surface.methods) {
        api.registerGatewayMethod?.(method.name, async (options) => {
          let responded = false;
          const respond = (...args) => {
            responded = true;
            return options.respond?.(...args);
          };
          try {
            return await controller.run(signature, (impl) => {
              const handler = impl.methods?.[method.name];
              if (typeof handler !== "function") throw new Error(`this rev has no implementation for ${method.name}`);
              return handler({ ...options, respond });
            });
          } catch (error) {
            if (responded) logger.warn?.(`${id}: ${method.name} failed after responding: ${errorText(error)}`);
            else respond(false, undefined, { code: "UNAVAILABLE", message: `${id}: ${errorText(error)}` });
            return undefined;
          }
        }, { scope: method.scope ?? "operator.write" });
      }

      if (surface.service?.id) {
        api.registerService?.({
          id: surface.service.id,
          start: (ctx) => controller.startService(ctx, signature),
          stop: (ctx) => controller.stopService(signature, ctx?.reason),
        });
      }

      // Agent worker processes may not offer Gateway methods; their tools and hooks still swap.
      api.registerGatewayMethod?.(`${id}.hotswap`, async ({ respond }) => {
        respond(true, await controller.checkAll());
      }, { scope: "operator.write" });
      api.registerGatewayMethod?.(`${id}.hotswap.status`, async ({ respond }) => {
        respond(true, controller.status());
      }, { scope: "operator.read" });
    },
  };
}

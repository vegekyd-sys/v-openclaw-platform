// hotswap-shell v1.0.0 — the stable outer layer of a V plugin on OpenClaw 9.1.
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
//     // host: the latest registration's api.runtime, api.config, api.registrationMode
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
//   - A hook never fails the caller because of the shell: a missing or failing
//     implementation returns undefined. A tool returns an error result instead.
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

export const HOTSWAP_SHELL_VERSION = "1.0.0";
const CHECK_INTERVAL_MS = 2_000;
const SERVICE_STOP_TIMEOUT_MS = 10_000;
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
  return process.env.VLAB_WORKER_CHILD ? "worker" : "gateway";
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
  let service = null; // { ctx, startedRev } while the Gateway runs the service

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
      sdk, config: domain.config, logger, store, role, rev,
      paths: { pluginRoot, releaseDir, stateDir },
      host: domain.host,
    });
    if (!impl || typeof impl !== "object") throw new Error(`rev ${rev}: createImpl returned no implementation`);
    if (typeof impl.selfTest === "function") await impl.selfTest();
    return impl;
  }

  async function swapService(previous, next) {
    if (!service || role !== "gateway") return;
    if (previous?.service?.stop) await withTimeout(previous.service.stop({ reason: "hotswap" }), SERVICE_STOP_TIMEOUT_MS, "service stop");
    if (next?.service?.start) await next.service.start(service.ctx);
  }

  /** The implementation to use now for this config; swaps first if `current` moved. */
  async function ensure(signature) {
    const domain = domains.get(signature);
    const { rev, error } = readCurrent();
    if (!rev) {
      lastError = error;
      if (domain.active) return domain.active.impl;
      throw new Error(`${id}: ${error}`);
    }
    if (domain.active?.rev === rev) return domain.active.impl;
    if (domain.failed?.rev === rev) {
      if (domain.active) return domain.active.impl;
      throw new Error(`${id}: rev ${rev} failed to load: ${domain.failed.error}`);
    }
    domain.loading ??= (async () => {
      const previous = domain.active;
      try {
        const impl = await load(rev, domain);
        if (domains.size === 1 || domain === domains.values().next().value) await swapService(previous?.impl, impl);
        domain.active = { rev, impl, loadedAt: now() };
        domain.failed = null;
        lastError = null;
        record({ event: "swapped", from: previous?.rev ?? null, to: rev });
        logger.info?.(`${id}: running rev ${rev}${previous ? ` (was ${previous.rev})` : ""}`);
        if (previous?.impl?.dispose) Promise.resolve().then(() => previous.impl.dispose()).catch(() => {});
      } catch (loadError) {
        domain.failed = { rev, error: errorText(loadError) };
        lastError = `rev ${rev}: ${domain.failed.error}`;
        record({ event: "failed", rev, error: domain.failed.error });
        logger.warn?.(`${id}: rev ${rev} not loaded, staying on ${previous?.rev ?? "nothing"}: ${domain.failed.error}`);
      } finally {
        domain.loading = null;
        writeProcReport();
      }
    })();
    await domain.loading;
    if (domain.active) return domain.active.impl;
    throw new Error(`${id}: rev ${rev} failed to load: ${domain.failed?.error}`);
  }

  /** `api` fields an implementation may read; the latest registration's values win. */
  function domainFor(config, api = {}) {
    const signature = sha256(JSON.stringify(canonical(config ?? {})));
    if (!domains.has(signature)) {
      const latest = {};
      domains.set(signature, {
        config: config ?? {}, active: null, loading: null, failed: null, latest,
        host: {
          get runtime() { return latest.runtime; },
          get config() { return latest.config; },
          get registrationMode() { return latest.registrationMode; },
        },
      });
    }
    Object.assign(domains.get(signature).latest, { runtime: api.runtime, config: api.config, registrationMode: api.registrationMode });
    return signature;
  }

  function status() {
    const { rev } = readCurrent();
    return {
      id, shellVersion: HOTSWAP_SHELL_VERSION, surfaceSha, pid: process.pid, role,
      current: rev, currentError: currentSeen.error ?? null,
      active: [...domains.values()].map((domain) => ({
        rev: domain.active?.rev ?? null, loadedAt: domain.active?.loadedAt ?? null, failed: domain.failed,
      })),
      lastError, history, at: now(),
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
      if (readCurrent().rev !== null && [...domains.values()].some((d) => d.active?.rev !== currentSeen.rev && d.failed?.rev !== currentSeen.rev)) void checkAll();
    }, CHECK_INTERVAL_MS);
    timer.unref?.();
  };

  return {
    surface, surfaceSha, store, status, checkAll, domainFor, ensure,
    startTimer,
    stop() { clearInterval(timer); timer = null; },
    async startService(ctx, signature) {
      service = { ctx };
      const impl = await ensure(signature).catch(() => null);
      await impl?.service?.start?.(ctx);
    },
    async stopService(signature, reason = "stop") {
      const active = domains.get(signature)?.active;
      service = null;
      await active?.impl?.service?.stop?.({ reason });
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
      let controller = controllers.get(id);
      if (!controller) {
        controller = createController({ id, pluginRoot, sdk, stateDir, logger, surface });
        controllers.set(id, controller);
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
            async execute(toolCallId, params, signal, onUpdate) {
              const impl = await controller.ensure(signature);
              const run = impl.tools?.[tool.name];
              if (typeof run !== "function") throw new Error(`${id}: this rev has no implementation for ${tool.name}`);
              return run(ctx, toolCallId, params, signal, onUpdate);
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
              const impl = await controller.ensure(signature);
              const run = impl.hooks?.[hook.name];
              return typeof run === "function" ? await run(event, ctx) : undefined;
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
          try {
            const impl = await controller.ensure(signature);
            const run = impl.methods?.[method.name];
            if (typeof run !== "function") throw new Error(`this rev has no implementation for ${method.name}`);
            return await run(options);
          } catch (error) {
            options.respond?.(false, undefined, { code: "UNAVAILABLE", message: `${id}: ${errorText(error)}` });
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

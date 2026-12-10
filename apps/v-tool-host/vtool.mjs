#!/usr/bin/env node
// vtool: put modules on V's tool host, change them and take them off. Nothing restarts: every
// command edits files under the root and bumps <root>/generation; the running host reloads and
// tells the node (tools/list_changed). Output is one JSON object on stdout.
//
//   vtool status                      [--root R]
//   vtool stage <name> <source-dir>   copy into releases/<rev>/ and check it in a child process
//   vtool switch <name> <rev>         make <rev> current (refuses a rev whose check failed)
//   vtool add <name> <source-dir>     stage + switch
//   vtool remove <name>               take the module off (its releases stay)
//   vtool rollback <name> [<rev>]     back to last-good (or <rev>)
//
// The root is --root or V_TOOL_ROOT. The check imports the module, runs createModule with a
// scratch state dir and spool, validates its tools (names, descriptions, closed object schemas)
// and runs selfTest; it never touches the live root's state.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { hostLayout, loadModule, MODULE_NAME, REV } from "./lib/host.mjs";

const self = fileURLToPath(import.meta.url);

function listFiles(dir, base = dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full, base));
    else if (entry.isFile()) out.push(path.relative(base, full));
  }
  return out;
}

/** rev = <version from module.json, or 0>-<sha256 of the files, 8 hex>. */
export function revOf(dir) {
  const hash = crypto.createHash("sha256");
  for (const rel of listFiles(dir)) {
    hash.update(rel).update("\0").update(fs.readFileSync(path.join(dir, rel))).update("\0");
  }
  let version = "0";
  try { version = String(JSON.parse(fs.readFileSync(path.join(dir, "module.json"), "utf8")).version ?? "0"); } catch { /* none */ }
  const rev = `${version.replace(/[^0-9A-Za-z._-]/gu, "")}-${hash.digest("hex").slice(0, 8)}`;
  if (!REV.test(rev)) throw new Error(`bad rev ${rev}`);
  return rev;
}

/** Runs in a child process: load the release with scratch state; print {ok, tools} or {ok:false, error}. */
async function checkDir(name, dir) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "vtool-check-"));
  try {
    const instance = await loadModule({ dir, name, root: scratch, spoolDir: path.join(scratch, "spool"), env: {}, log: () => {} });
    const tools = instance.tools.map((t) => t.name);
    await instance.dispose?.();
    return { ok: true, tools };
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error).slice(0, 500) };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

function runCheck(name, dir) {
  const res = spawnSync(process.execPath, [self, "__check", name, dir], { encoding: "utf8", timeout: 60_000, env: { PATH: process.env.PATH ?? "" } });
  try { return JSON.parse(res.stdout.trim().split("\n").pop()); } catch { return { ok: false, error: `check crashed (exit ${res.status ?? res.signal}): ${String(res.stderr).slice(0, 300)}` }; }
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  const args = [];
  let root = env.V_TOOL_ROOT || "";
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--root") root = argv[++i];
    else args.push(argv[i]);
  }
  const [cmd, name, arg] = args;
  if (cmd === "__check") return checkDir(name, arg);
  if (!root) return { ok: false, error: "no root (--root or V_TOOL_ROOT)" };
  const L = hostLayout(path.resolve(root));
  if (cmd === "status") {
    return { ok: true, root: L.root, modules: Object.fromEntries(L.modules().map((n) => [n, { current: L.current(n) || null, lastGood: L.lastGood(n) || null }])) };
  }
  if (!MODULE_NAME.test(String(name ?? ""))) return { ok: false, error: `bad module name ${JSON.stringify(name)} (want ${MODULE_NAME})` };
  const stage = () => {
    const src = path.resolve(arg ?? "");
    if (!fs.existsSync(path.join(src, "module.mjs"))) return { ok: false, error: `${src} has no module.mjs` };
    const rev = revOf(src);
    const dir = L.releaseDir(name, rev);
    if (!fs.existsSync(dir)) {
      const tmp = `${dir}.tmp-${process.pid}`;
      fs.rmSync(tmp, { recursive: true, force: true });
      fs.mkdirSync(path.dirname(dir), { recursive: true });
      fs.cpSync(src, tmp, { recursive: true, filter: (p) => !path.basename(p).startsWith(".") });
      fs.renameSync(tmp, dir);
    }
    const check = runCheck(name, dir);
    fs.rmSync(path.join(dir, ".refused"), { force: true });
    if (!check.ok) fs.writeFileSync(path.join(dir, ".refused"), `${check.error}\n`);
    L.note(name, check.ok ? "staged" : "refused", rev, check.ok ? "" : check.error);
    return { ok: check.ok, rev, check };
  };
  const switchTo = (rev, { force = false } = {}) => {
    if (!REV.test(String(rev ?? "")) || !fs.existsSync(path.join(L.releaseDir(name, rev), "module.mjs"))) return { ok: false, error: `no release ${rev}` };
    if (!force && fs.existsSync(path.join(L.releaseDir(name, rev), ".refused"))) return { ok: false, error: `release ${rev} failed its check: ${fs.readFileSync(path.join(L.releaseDir(name, rev), ".refused"), "utf8").trim()}` };
    const previous = L.current(name) || null;
    L.setCurrent(name, rev);
    L.note(name, "switch", rev, previous ? `from ${previous}` : "");
    L.bump();
    return { ok: true, rev, previous };
  };
  switch (cmd) {
    case "stage": return stage();
    case "switch": return switchTo(arg);
    case "add": {
      const staged = stage();
      return staged.ok ? { ...switchTo(staged.rev), staged } : staged;
    }
    case "remove": {
      const previous = L.current(name) || null;
      L.clearCurrent(name);
      L.note(name, "remove", previous);
      L.bump();
      return { ok: true, removed: previous };
    }
    case "rollback": {
      const rev = arg || L.lastGood(name);
      if (!rev) return { ok: false, error: "no last-good release" };
      return switchTo(rev, { force: false });
    }
    default:
      return { ok: false, error: `unknown command ${cmd}` };
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const out = await main();
  process.stdout.write(`${JSON.stringify(out)}\n`);
  process.exitCode = out.ok ? 0 : 1;
}

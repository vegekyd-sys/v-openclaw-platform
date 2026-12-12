#!/usr/bin/env node
// Point /astra at GPT-6.3 Astra on OpenClaw 2026.9.1 and run it on the Codex
// harness in every scope (Tianyi 2026-12-12: "astra默认走codex"), and keep
// GPT-6.2 Astra reachable as /astra62 on whatever runtime it has today. Same
// recipe as gpt62-aliases.mjs: one `models.providers.openai.models` row with
// the ChatGPT subscription route; in every scope that defines /astra the new
// ref copies the params (thinking high) of the entry that owns the alias today
// and sets `agentRuntime: codex` (same id in the Gateway and Worker files). So
// the defaults scope moves from `vlab-worker`/`openclaw` to `codex`, while
// /astra62 stays there. `modelPolicy.allow` already has `openai/*` on V.
//
// The Codex harness also needs a Codex client whose catalog lists gpt-6.3-astra
// (0.177.3; 0.169.1 does not). `--codex-command` repoints the app-server, which
// is a restart-only key.
//
//   node gpt63-astra-alias.mjs plan   <config.json> [--codex-command ABS]  -> {sets:[{path,value}]}
//   node gpt63-astra-alias.mjs verify <config.json> [--codex-command ABS]  -> exit 1 on mismatch
//   node gpt63-astra-alias.mjs revert <config.json>                         -> {sets} that hand /astra back to 6.2
//   node gpt63-astra-alias.mjs apply  <config.json> --cli <openclaw.mjs> [--codex-command ABS]
//
// `plan` output is applied with `openclaw config set <path> '<value>' --strict-json --merge`
// (OPENCLAW_CONFIG_PATH selects the file). No secrets are read or printed.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export const ROW = {
  id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra', api: 'openai-chatgpt-responses', reasoning: true,
  input: ['text', 'image'],
  // Same zero cost and window as the running GPT-6.2 Astra row (subscription
  // only; Codex 0.177.3 catalog: context_window 272000, same as 6.2).
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 272000, contextTokens: 272000, maxTokens: 128000,
  compat: { supportsReasoningEffort: true, supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
};

export const ALIAS = 'astra';
export const OLD_REF = 'openai/gpt-6.2-astra';
export const NEW_REF = 'openai/gpt-6.3-astra';
export const FALLBACK = 'astra62';
export const RUNTIME = 'codex';

const lower = (s) => String(s ?? '').toLowerCase();

function modelScopes(config) {
  const scopes = [];
  const d = config.agents?.defaults?.models;
  if (d) scopes.push(['agents.defaults.models', d]);
  for (const [id, entry] of Object.entries(config.agents?.entries ?? {})) {
    if (entry?.models) scopes.push([`agents.entries.${id}.models`, entry.models]);
  }
  return scopes;
}

const owners = (map, alias) => Object.entries(map).filter(([, v]) => lower(v?.alias) === alias).map(([k]) => k);

export function plan(config, { codexCommand } = {}) {
  const sets = [];
  const existing = config.models?.providers?.openai?.models ?? [];
  // v_config_txn / config set replace arrays: always send the whole list.
  if (!existing.some((m) => m.id === ROW.id)) sets.push({ path: 'models.providers.openai.models', value: [...existing, ROW] });

  for (const [where, map] of modelScopes(config)) {
    const own = owners(map, ALIAS);
    if (!own.length) continue; // this scope does not define /astra
    if (own.length > 1) throw new Error(`${where}: /${ALIAS} is defined by ${own.join(',')}`);
    if (own[0] === NEW_REF) { // already migrated; only the runtime may lag
      if (map[NEW_REF].agentRuntime?.id !== RUNTIME) sets.push({ path: where, value: { [NEW_REF]: { agentRuntime: { id: RUNTIME } } } });
      continue;
    }
    if (own[0] !== OLD_REF) throw new Error(`${where}: /${ALIAS} points at ${own[0]}, expected ${OLD_REF}`);
    const taken = owners(map, FALLBACK).filter((k) => k !== OLD_REF);
    if (taken.length) throw new Error(`${where}: alias ${FALLBACK} already used by ${taken.join(',')}`);
    const { alias: _drop, ...rest } = map[OLD_REF];
    sets.push({ path: where, value: {
      [NEW_REF]: { ...structuredClone(rest), agentRuntime: { id: RUNTIME }, alias: ALIAS },
      [OLD_REF]: { ...structuredClone(rest), alias: FALLBACK },
    } });
  }

  if (codexCommand) {
    if (!path.isAbsolute(codexCommand)) throw new Error('--codex-command must be absolute');
    const app = config.plugins?.entries?.codex?.config?.appServer;
    // `config set --merge` refuses scalars; merge the object so mode/sandbox/homeScope stay.
    if (app && app.command !== codexCommand) sets.push({ path: 'plugins.entries.codex.config.appServer', value: { command: codexCommand } });
  }
  return { sets };
}

export function revert(config) {
  const sets = [];
  for (const [where, map] of modelScopes(config)) {
    if (lower(map[NEW_REF]?.alias) !== ALIAS || lower(map[OLD_REF]?.alias) !== FALLBACK) continue;
    sets.push({ path: where, value: {
      [NEW_REF]: { ...map[NEW_REF], alias: 'astra63' },
      [OLD_REF]: { ...map[OLD_REF], alias: ALIAS },
    } });
  }
  return { sets };
}

export function verify(config, { codexCommand } = {}) {
  const problems = [];
  const got = (config.models?.providers?.openai?.models ?? []).find((m) => m.id === ROW.id);
  if (JSON.stringify(got) !== JSON.stringify(ROW)) problems.push(`provider row ${ROW.id} ${got ? 'differs' : 'missing'}`);
  const report = {};
  for (const [where, map] of modelScopes(config)) {
    const own = owners(map, ALIAS);
    if (!own.length) continue;
    report[`${where}:/${ALIAS}`] = { ref: own.join(','), runtime: map[NEW_REF]?.agentRuntime?.id, thinking: map[NEW_REF]?.params?.thinking };
    if (own.length !== 1 || own[0] !== NEW_REF) problems.push(`${where}: /${ALIAS} -> ${own}`);
    if (lower(map[OLD_REF]?.alias) !== FALLBACK) problems.push(`${where}: ${OLD_REF} alias is ${map[OLD_REF]?.alias}, expected ${FALLBACK}`);
    if (map[NEW_REF]?.agentRuntime?.id !== RUNTIME) problems.push(`${where}: ${NEW_REF} runtime is ${map[NEW_REF]?.agentRuntime?.id}, expected ${RUNTIME}`);
    const strip = ({ alias: _a, agentRuntime: _r, ...r }) => JSON.stringify(r);
    if (map[OLD_REF] && map[NEW_REF] && strip(map[OLD_REF]) !== strip(map[NEW_REF])) problems.push(`${where}: ${NEW_REF} params differ from ${OLD_REF}`);
  }
  const app = config.plugins?.entries?.codex?.config?.appServer;
  if (codexCommand && app && app.command !== codexCommand) problems.push(`codex appServer.command is ${app.command}`);
  return { ok: problems.length === 0, problems, aliases: report, codexCommand: app?.command ?? null };
}

// Run the planned sets through the real CLI, then verify. Prints paths and CLI
// status lines only, never values from the file.
export function apply(file, { cli, codexCommand }) {
  const { sets } = plan(JSON.parse(fs.readFileSync(file, 'utf8')), { codexCommand });
  for (const s of sets) {
    const t = Date.now();
    const out = execFileSync(process.execPath, [cli, 'config', 'set', s.path, JSON.stringify(s.value), '--strict-json', '--merge'], {
      env: { ...process.env, OPENCLAW_CONFIG_PATH: file }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
    console.log('SET', s.path, `${Date.now() - t}ms`, out.trim().split('\n').at(-1)?.slice(0, 160));
  }
  return verify(JSON.parse(fs.readFileSync(file, 'utf8')), { codexCommand });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [mode, file, ...rest] = process.argv.slice(2);
  const opt = (name) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : undefined; };
  const codexCommand = opt('--codex-command');
  const cli = opt('--cli');
  if (!['plan', 'verify', 'revert', 'apply'].includes(mode) || !file || (mode === 'apply' && !cli)) {
    console.error('usage: gpt63-astra-alias.mjs plan|verify|revert <config.json> [--codex-command ABS]\n       gpt63-astra-alias.mjs apply <config.json> --cli <openclaw.mjs> [--codex-command ABS]');
    process.exit(2);
  }
  if (codexCommand && mode !== 'revert' && !fs.existsSync(codexCommand)) {
    console.error(`--codex-command does not exist: ${codexCommand}`);
    process.exit(2);
  }
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  const out = mode === 'plan' ? plan(config, { codexCommand })
    : mode === 'revert' ? revert(config)
    : mode === 'apply' ? apply(file, { cli, codexCommand })
    : verify(config, { codexCommand });
  console.log(JSON.stringify(mode === 'apply' ? { ok: out.ok, problems: out.problems, codexCommand: out.codexCommand } : out, null, 1));
  if ((mode === 'verify' || mode === 'apply') && !out.ok) process.exit(1);
}

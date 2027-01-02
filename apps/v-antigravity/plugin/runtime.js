// Plugin-owned execution of the Antigravity CLI, shaped like Claude Code's live
// Agent SDK session in 2026.9.1 (extensions/anthropic/agent-sdk.runtime.js plus
// V's vcc-steer-live-injection-v1):
//
// - one long-lived `agy acp` process per OpenClaw session, spoken to over the
//   Agent Client Protocol (JSON-RPC on stdio): initialize, then session/new or,
//   for a known conversation, session/resume (agy's conversation id is the ACP
//   session id, so conversations started under `--input-format stream-json`
//   resume too), session/set_model, and one session/prompt per message. The
//   host's live-session capability owns the process lifecycle;
// - V's system prompt is the body of a workspace custom agent (`--agent v`),
//   OpenClaw's tools come from the loopback MCP config core prepared for
//   Claude Code, converted to agy's .agents/mcp_config.json with every tool
//   loaded eagerly, and named again in session/new so they are connected
//   before the first prompt;
// - a steer is another session/prompt into the running session. agy hands it
//   to the model at the next step, like Claude Code at a tool boundary: the
//   earlier prompt returns end_turn at once and the rest of the work, the
//   steer included, belongs to the latest prompt. The OpenClaw turn stays open
//   until the last prompt it sent has returned (VLab 2026-12-11: the model
//   answered a steer sent 10 s in while the 25 s command it was waiting for
//   was still running; under stream-json it saw the steer only after its
//   answer, docs/neon-steer-20261211.md).
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { crc32 } from 'node:zlib';
import { fitToolDeclarations, manualNote, MANUAL_DIR_NAME, startMcpProxy, TOOL_BUDGET } from './mcp-proxy.js';

export const AGENT_NAME = 'v';
export const EFFORTS = ['low', 'medium', 'high', 'xhigh'];
// How long an idle agy process is kept for the next turn of its session. A new
// process costs 2.3-4.7 s before agy takes the prompt (on V: four round trips to
// Google at start, loadCodeAssist/fetchAvailableModels), and Tianyi's next /neon
// message usually comes 10-60 min later: with 10 min, 6 of 7 real turns on V
// (2026-12-04..06) paid for a new process. An idle process is ~280 MB RSS.
export const LIVE_IDLE_TIMEOUT_MS = 60 * 60 * 1000;

/** What the reply says about steers agy never took up, so the user can send them again. */
export function unhandledSteerNote(steers) {
  if (!steers?.length) return '';
  const list = steers.map((s) => `「${String(s).trim().replace(/\s+/gu, ' ').slice(0, 80)}${String(s).trim().length > 80 ? '…' : ''}」`).join('、');
  return `（你在这一轮进行中发的 ${list}还没来得及处理，请再发一次。）`;
}
// agy prints nothing while the model streams one long step (a tool call that
// writes a whole HTML deck took 176 s of silent stdout on VLab, 2026-11-28),
// and OpenClaw stops a plugin turn after 180 s without a record. While agy is
// quiet but still receiving its model stream (bytes read, /proc/<pid>/io
// rchar: ~2-3 KB per 5 s generating, ~90 B idle), the runtime yields a status
// record so the turn stays alive; a silence longer than maxQuietMs, or one
// without incoming bytes, still ends in the watchdog.
// The same holds while one of agy's tool steps is running (a long command, an
// OpenClaw tool waiting for a human such as a credential card): agy prints
// nothing until the step ends, and on a resumed turn core gives a CLI only
// 60-180 s of silence. That keepalive stops after toolMaxQuietMs.
export const LIVENESS = Object.freeze({ sampleMs: 5000, quietMs: 30_000, everyMs: 30_000, minBytes: 1024, recentMs: 15_000, maxQuietMs: 15 * 60 * 1000, toolMaxQuietMs: 60 * 60 * 1000 });

// How long agy may take to answer initialize, session/new|resume and set_model
// (a new process takes 1-2 s on VLab, most of it the MCP connection).
export const ACP_SETUP_TIMEOUT_MS = 60 * 1000;

// agy turns a run_command into a background task once its WaitMsBeforeAsync
// passes (agy caps the wait: asked for 90 s it still backgrounds after ~10 s),
// and its own prompt lets the model then either go on with other work or tell
// the user it will wait and end its response. agy does not return the prompt
// until every background task has ended. ACP gives no event when a command
// moves to the background: the command's tool call just stays in_progress
// while the model answers again (thought, text, or the usage_update that ends
// each model response), which it can only do once agy has handed the command
// back. So a tool still running when the model responds is a background command.
// On V (2026-12-10 18:26, oc_def70f3a, session bef8369d) a QC script started that
// way never exited. The model went on for 5 minutes (builds, a Vercel deploy) and
// answered at 18:31:54, but under stream-json OpenClaw saw nothing after 18:27:07:
// that output was ordered by step, so the running background step held back
// everything after it. ACP prints each step as it happens (VLab 2026-12-11: the
// next command and the answer came while a 40 s background sleep still ran), so
// the runtime no longer reads agy's transcript. What stays: a background command
// is an open tool call until it ends (core gives an open tool 15 min without
// progress, a run without one 6 min). Once the model has answered while only
// background commands remain, the runtime ends the turn with that answer and a
// note naming them, and restarts agy, which stops them: settleMs after the
// answer if the model went on with other work after starting them (it is done
// with them), else when waitMs has passed since the last tool event (it said it
// would wait). A foreground run_command past foregroundToolLimitMs ends the turn
// the same way, before core's 15 min abort, so the user learns which command it was.
export const BACKGROUND = Object.freeze({ settleMs: 30_000, waitMs: 12 * 60 * 1000, foregroundToolLimitMs: 14 * 60 * 1000 });

/** A short, readable form of the command (or tool) an ACP tool call runs. */
export function describeToolCall(update) {
  const input = update?.rawInput ?? update?.args ?? {};
  let cmd = input.CommandLine ?? input.command;
  if (typeof cmd === 'string' && cmd.startsWith('"')) { try { cmd = JSON.parse(cmd); } catch {} }
  const text = typeof cmd === 'string' && cmd.trim() ? cmd : (update?.name ?? update?.title ?? 'tool');
  const flat = text.replace(/\s+/gu, ' ').replace(/`/gu, "'").trim();
  return flat.length > 120 ? `${flat.slice(0, 117)}...` : flat;
}

export function formatDuration(ms) {
  const sec = Math.max(1, Math.round(ms / 1000));
  if (sec < 60) return `${sec} 秒`;
  const min = Math.floor(sec / 60); const rest = sec % 60;
  return rest ? `${min} 分 ${rest} 秒` : `${min} 分钟`;
}

/** The note appended to the reply when the runtime ends a turn agy still holds. */
export function earlyEndNote(kind, items, now = Date.now()) {
  const list = items.map((t) => `\`${t.command}\`（已运行 ${formatDuration(now - t.startedAt)}）`).join('、');
  return kind === 'foreground'
    ? `（命令 ${list}一直没有结束，我把它停止了，这一轮先到这里。需要的话可以让我换个方式再跑。）`
    : `（这一轮结束时，后台命令 ${list}还没有结束，已把它停止。需要它的结果可以再让我跑一次并等它结束。）`;
}

/** Every process below pid, children before their parents' siblings (Linux /proc; [] elsewhere). */
export function listDescendants(pid, readProc = defaultReadProc) {
  const children = new Map();
  for (const [p, ppid] of readProc()) {
    if (!children.has(ppid)) children.set(ppid, []);
    children.get(ppid).push(p);
  }
  const out = [];
  const walk = (p) => { for (const c of children.get(p) ?? []) { out.push(c); walk(c); } };
  walk(pid);
  return out;
}

function defaultReadProc() {
  const rows = [];
  let names = [];
  try { names = fs.readdirSync('/proc'); } catch { return rows; }
  for (const name of names) {
    if (!/^\d+$/u.test(name)) continue;
    try {
      const stat = fs.readFileSync(`/proc/${name}/stat`, 'utf8');
      const ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
      rows.push([Number(name), ppid]);
    } catch {}
  }
  return rows;
}

const sessions = new WeakMap();

/** gemini-4-neon + high -> gemini-4-neon-high; an id that already has a tier keeps it. */
export function accountModel(model, effort) {
  const bare = String(model ?? '').replace(/^[^/]+\//, '');
  if (EFFORTS.some((e) => bare.endsWith(`-${e}`))) return bare;
  const level = String(effort ?? '').toLowerCase();
  const tier = level === 'minimal' || level === 'off' ? 'low' : level === 'max' ? 'xhigh' : EFFORTS.includes(level) ? level : 'high';
  return `${bare}-${tier}`;
}

/** Reads the values the host put into the backend argv (MCP config, images, effort). */
export function readHostArgs(args = []) {
  const out = { images: [], disallowed: [] };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--mcp-config') out.mcpConfig = args[++i];
    else if (arg === '--disallowedTools') out.disallowed.push(...String(args[++i] ?? '').split(',').map((s) => s.trim()).filter(Boolean));
    else if (arg === '--image') out.images.push(args[++i]);
    else if (arg === '--effort') out.effort = args[++i];
    else if (arg === '--model') out.model = args[++i];
  }
  return out;
}

/** Claude-format MCP servers ({type:'http', url, headers}) -> agy ({serverUrl, headers}). */
export function toAgyMcpConfig(claudeConfig, { disallowed = [], toolNames = {} } = {}) {
  const servers = {};
  for (const [name, server] of Object.entries(claudeConfig?.mcpServers ?? {})) {
    const entry = {};
    if (server.url || server.serverUrl) {
      entry.serverUrl = server.url ?? server.serverUrl;
      if (server.headers) entry.headers = server.headers;
    } else if (server.command) {
      for (const key of ['command', 'args', 'env', 'cwd']) if (server[key] !== undefined) entry[key] = server[key];
    } else continue;
    const prefix = `mcp__${name.replace(/[^A-Za-z0-9_-]/g, '_')}__`;
    const denied = disallowed.filter((t) => t.startsWith(prefix)).map((t) => t.slice(prefix.length));
    if (denied.length) entry.disabledTools = denied;
    // Eager tools are declared to the model directly (mcp_<server>_<tool>);
    // lazy ones cost an extra read of the tool's schema before every call.
    const eager = (toolNames[name] ?? []).filter((t) => !denied.includes(t));
    if (eager.length) entry.tools = Object.fromEntries(eager.map((t) => [t, { eager: true }]));
    entry.timeoutSeconds = 3600;
    servers[name] = entry;
  }
  return { mcpServers: servers };
}

/** tools/list over MCP Streamable HTTP, so the tools can be loaded eagerly. Best effort. */
async function inspectHttpMcpTools(server, fetchImpl = fetch, signal) {
  const requestSignal = () => {
    signal?.throwIfAborted();
    const deadline = AbortSignal.timeout(10_000);
    return signal ? AbortSignal.any([signal, deadline]) : deadline;
  };
  const url = server.url ?? server.serverUrl;
  if (!url) return { tools: [] };
  const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(server.headers ?? {}) };
  const rpc = async (body, session) => {
    const res = await fetchImpl(url, { method: 'POST', headers: { ...headers, ...(session ? { 'mcp-session-id': session } : {}) }, body: JSON.stringify(body), signal: requestSignal() });
    const text = await res.text();
    const json = text.trim().startsWith('{') ? JSON.parse(text) : JSON.parse(text.split('\n').find((l) => l.startsWith('data:'))?.slice(5) ?? '{}');
    return { json, session: res.headers.get('mcp-session-id') ?? session };
  };
  try {
    const init = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'v-antigravity', version: '1' } } });
    await fetchImpl(url, { method: 'POST', headers: { ...headers, ...(init.session ? { 'mcp-session-id': init.session } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }), signal: requestSignal() }).then((r) => r.text()).catch(() => {});
    const list = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }, init.session);
    const error = list.json?.error ? 'tools/list failed' : init.json?.error ? 'initialize failed' : undefined;
    const tools = (list.json?.result?.tools ?? []).filter((t) => typeof t?.name === 'string');
    return { tools, error };
  } catch (error) {
    return { tools: [], error: error?.name === 'TimeoutError' ? 'timeout' : 'discovery failed' };
  }
}

export async function listHttpMcpTools(server, fetchImpl = fetch) {
  const { tools } = await inspectHttpMcpTools(server, fetchImpl);
  return tools.map((tool) => tool.name);
}

// Keep each endpoint's handshake ordered. Bound independent network work and
// return results in declaration order so the fitting budget and manuals are stable.
async function discoverMcpServers(servers, fetchImpl, signal) {
  const results = new Array(servers.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < servers.length) {
      const index = cursor++;
      const [name, server] = servers[index];
      const { tools, error } = await inspectHttpMcpTools(server, fetchImpl, signal);
      signal?.throwIfAborted();
      results[index] = { name, server, tools, error };
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, servers.length) }, worker));
  return results;
}

// agy's native tools the agent keeps, like Claude Code keeps Bash and its file
// tools: shell, files, web. Scheduling, background tasks, sub-agents and agy's
// own browser stay off; OpenClaw's tools (MCP) cover those. An agent without a
// `tools` list gets no native tools at all, and without
// commandExecutionPolicy: auto commands need agy's sandbox, which Linux hosts
// like V do not provide.
export const NATIVE_TOOLS = Object.freeze([
  'run_command', 'command_status', 'send_command_input',
  'view_file', 'list_dir', 'grep_search', 'find_by_name',
  'write_to_file', 'replace_file_content', 'multi_replace_file_content',
  'read_url_content', 'search_web',
]);

/**
 * agy runs with HOME set to its own state directory (its login lives there), so
 * in V's prompt a `~/...` path (skill locations, notes) would point there for
 * agy's file tools. Spelled out with the Gateway user's home it means what it
 * means on every other harness.
 */
export function absolutizeHome(text, home) {
  if (!home || typeof text !== 'string') return text;
  return text.replace(/(^|[\s(>`'"=:[])~\//gmu, `$1${home.replace(/\/+$/u, '')}/`);
}

export function agentFile(systemPrompt) {
  return [
    '---',
    `name: ${AGENT_NAME}`,
    "description: V, Tianyi's personal agent, on the Antigravity CLI for OpenClaw.",
    'mainAgent: true',
    'subagent: false',
    'commandExecutionPolicy: auto',
    'tools:',
    ...NATIVE_TOOLS.map((t) => `  - ${t}`),
    '---',
    '',
    systemPrompt ?? '',
    '',
    COMMAND_NOTE,
    '',
  ].join('\n');
}

// What the runtime does to commands (BACKGROUND), told to the model so it waits
// for the background commands it needs instead of answering past them.
export const COMMAND_NOTE = [
  '## Long commands on this harness',
  'A run_command that is still running after WaitMsBeforeAsync continues as a background task. Before your final answer, wait for the background commands whose results you need (manage_task with Action status). Background commands still running when you have answered are stopped about 30 seconds later, and one foreground command is stopped after 14 minutes. For longer work, start it detached (`nohup ... > log 2>&1 &`) and check its log in later steps.',
].join('\n');

export function composePrompt({ prompt, promptContext, images = [] }) {
  const parts = [promptContext?.prependContext, prompt, promptContext?.appendContext].filter((p) => typeof p === 'string' && p.trim());
  const text = parts.join('\n\n');
  return images.length ? `${text}\n\n${images.map((p) => `@${p}`).join('\n')}` : text;
}

/** Writes the run directory agy starts in: the custom agent and the MCP config. */
// agy puts its working directory into the prompt prefix, so a conversation
// resumed by a new process in a different directory misses the model's prompt
// cache entirely (VLab 2026-11-28, 53k-token prompt: same directory 51k
// cached, another directory 0). Each conversation therefore keeps one
// directory: runRoot/index/<conversation id> names it, a new process for that
// conversation reuses it, and only the files the runtime wrote (agent prompt,
// MCP bearer config) are removed when a process ends.
export const RUN_DIR_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const CONVERSATION_ID = /^[A-Za-z0-9-]{8,80}$/u;

function indexPath(runRoot, conversation) {
  return CONVERSATION_ID.test(String(conversation ?? '')) ? path.join(runRoot, 'index', conversation) : undefined;
}

/** The directory an earlier process of this conversation used, if it is still there. */
export function knownRunDir(runRoot, conversation) {
  const file = indexPath(runRoot, conversation);
  if (!file) return undefined;
  try {
    const dir = fs.readFileSync(file, 'utf8').trim();
    const inside = path.relative(runRoot, dir);
    if (!inside || inside.startsWith('..') || path.isAbsolute(inside) || !fs.statSync(dir).isDirectory()) return undefined;
    return dir;
  } catch { return undefined; }
}

export function rememberRunDir(runRoot, conversation, runDir) {
  const file = indexPath(runRoot, conversation);
  if (!file || knownRunDir(runRoot, conversation) === runDir) return;
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, `${runDir}\n`, { mode: 0o600 });
}

/** Removes what the runtime wrote into a run directory (prompt, MCP config); the directory stays for the next process. */
export function clearRunDir(runDir) {
  for (const f of [path.join('.agents', 'mcp_config.json'), path.join('.agents', 'agents', `${AGENT_NAME}.md`), path.join('.agents', 'shell-env.sh')]) fs.rmSync(path.join(runDir, f), { force: true });
}

/**
 * Commands agy runs (bash) start with the Gateway user's HOME again, as on every
 * other harness: agy itself needs HOME at its state directory, but `~`, `claude
 * auth status` or `ls ~/.openclaw` in a command must not land there (V
 * 2026-12-04: /neon looked for Claude's login under the agy home). Non-login
 * bash reads $BASH_ENV first; an existing BASH_ENV is still read.
 */
export function writeShellEnv(runDir, { home, previous } = {}) {
  const file = path.join(runDir, '.agents', 'shell-env.sh');
  const q = (v) => `'${String(v).replace(/'/gu, `'\\''`)}'`;
  const lines = ['# written by v-antigravity: commands run with the Gateway user\'s HOME', `export HOME=${q(home)}`];
  if (previous) lines.push(`[ -r ${q(previous)} ] && . ${q(previous)}`);
  fs.writeFileSync(file, `${lines.join('\n')}\n`, { mode: 0o600 });
  return file;
}

/**
 * The variables agy is started with so its commands read the file above. A bash
 * with SHLVL < 2 whose stdin is a socket takes itself for a remote shell and
 * reads ~/.bashrc instead of $BASH_ENV, so SHLVL is raised to at least 1.
 */
export function shellEnvVars(runDir, { home, env = {} } = {}) {
  return { BASH_ENV: writeShellEnv(runDir, { home, previous: env.BASH_ENV }), SHLVL: String(Math.max(1, Number(env.SHLVL) || 0)) };
}

function pruneRunDirs(runRoot, keep, now = Date.now()) {
  let entries = [];
  try { entries = fs.readdirSync(runRoot, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (!e.isDirectory() || !e.name.startsWith('session-')) continue;
    const dir = path.join(runRoot, e.name);
    try { if (dir !== keep && now - fs.statSync(dir).mtimeMs > RUN_DIR_TTL_MS) fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
  try {
    for (const name of fs.readdirSync(path.join(runRoot, 'index'))) if (!knownRunDir(runRoot, name)) fs.rmSync(path.join(runRoot, 'index', name), { force: true });
  } catch {}
}

export async function prepareRunDir({ runRoot, systemPrompt, hostArgs, fetchImpl, conversation, mcpTools, userHome, toolBudget = TOOL_BUDGET, proxies = [], acpServers = [], signal, startProxy = startMcpProxy }) {
  signal?.throwIfAborted();
  fs.mkdirSync(runRoot, { recursive: true, mode: 0o700 });
  let runDir = knownRunDir(runRoot, conversation);
  if (runDir) { const now = new Date(); fs.utimesSync(runDir, now, now); } else runDir = fs.mkdtempSync(path.join(runRoot, 'session-'));
  pruneRunDirs(runRoot, runDir);
  fs.chmodSync(runDir, 0o700);
  fs.mkdirSync(path.join(runDir, '.agents', 'agents'), { recursive: true, mode: 0o700 });
  let prompt = absolutizeHome(systemPrompt, userHome);
  if (hostArgs.mcpConfig) {
    const claude = JSON.parse(fs.readFileSync(hostArgs.mcpConfig, 'utf8'));
    const toolNames = Object.create(null);
    const listedTools = Object.create(null);
    const discoveries = await discoverMcpServers(Object.entries(claude.mcpServers ?? {}), fetchImpl, signal);
    signal?.throwIfAborted();
    for (const { name, server, tools, error } of discoveries) {
      // Derive names, schemas and diagnostics from this run's own result.
      listedTools[name] = Array.isArray(mcpTools) ? tools.filter((tool) => mcpTools.includes(tool.name)) : tools;
      toolNames[name] = listedTools[name].map((tool) => tool.name);
      const sizes = Object.fromEntries(tools.map((tool) => [tool.name, JSON.stringify(tool).length]));
      const bytes = toolNames[name].reduce((n, t) => n + (sizes[t] ?? 0), 0);
      const largest = Object.entries(sizes).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([t, b]) => `${t}:${b}`).join(',');
      process.stderr.write(`[v-antigravity] mcp server ${name}: ${server.url || server.serverUrl ? 'http' : 'stdio'} listed=${tools.length} eagerTools=${toolNames[name].length} schemaBytes=${bytes}/${Object.values(sizes).reduce((a, b) => a + b, 0)} largest=${largest}${error ? ` listError=${error}` : ''}\n`);
    }
    // agy demotes the largest tools past its declaration budget out of the model's
    // sight (see mcp-proxy.js); fit them, and serve the fitted list through a proxy.
    const manualDir = path.join(runDir, '.agents', MANUAL_DIR_NAME);
    fs.rmSync(manualDir, { recursive: true, force: true });
    const fitted = fitToolDeclarations(listedTools, { budget: toolBudget, manualDir });
    const declared = Object.values(listedTools).reduce((n, list) => n + list.length, 0);
    process.stderr.write(`[v-antigravity] tool declarations: ${declared} tools, ${fitted.total} chars after fitting (budget ${toolBudget.totalChars}), ${fitted.manuals.length} shortened${fitted.manuals.length ? ` (${fitted.manuals.slice(0, 6).map((m) => m.name).join(',')}...)` : ''}\n`);
    if (fitted.manuals.length) prompt = `${prompt ?? ''}\n\n${manualNote(manualDir)}`;
    const agyServers = { ...claude.mcpServers };
    for (const [name, server] of Object.entries(claude.mcpServers ?? {})) {
      const url = server.url ?? server.serverUrl;
      if (!url) continue;
      signal?.throwIfAborted();
      const proxy = await startProxy({ upstreamUrl: url, upstreamHeaders: server.headers ?? {}, declared: () => fitted.servers[name] ?? new Map() });
      // finish() may already have drained the session's list while listen()
      // was pending. An unclaimed proxy belongs to this continuation.
      if (signal?.aborted) {
        await proxy.close();
        signal.throwIfAborted();
      }
      proxies.push(proxy);
      agyServers[name] = { ...server, url: proxy.url, serverUrl: undefined, headers: proxy.headers };
      // Also handed to session/new: agy acp connects a workspace mcp_config.json server only once the
      // first prompt has started, too late for that prompt's tool list (VLab 2026-12-11: the first
      // prompt of every new process saw no OpenClaw tool). Named the same, the session's server takes
      // its per-tool settings (eager, disabledTools) from the workspace file and connects at session/new.
      acpServers.push({ type: 'http', name, url: proxy.url, headers: Object.entries(proxy.headers ?? {}).map(([k, v]) => ({ name: k, value: String(v) })) });
    }
    fs.writeFileSync(path.join(runDir, '.agents', 'mcp_config.json'), JSON.stringify(toAgyMcpConfig({ ...claude, mcpServers: agyServers }, { disallowed: hostArgs.disallowed, toolNames }), null, 2), { mode: 0o600 });
  }
  fs.writeFileSync(path.join(runDir, '.agents', 'agents', `${AGENT_NAME}.md`), agentFile(prompt), { mode: 0o600 });
  return runDir;
}

export function buildAgyArgv({ workspaceDir, runDir }) {
  const argv = ['acp', '--agent', AGENT_NAME, '--dangerously-skip-permissions'];
  if (workspaceDir && path.resolve(workspaceDir) !== path.resolve(runDir)) argv.push('--add-dir', workspaceDir);
  return argv;
}

// A model response ends with a usage_update; when it calls a tool, the tool_call
// follows in the same millisecond (VLab 2026-12-11). A tool call this long after
// the usage_update belongs to a new response.
const SAME_RESPONSE_MS = 1000;

/** Tool output as Claude Code would show it: a command's output, else the content agy sent. */
function toolOutputText(update) {
  const raw = update?.rawOutput;
  if (typeof raw?.output === 'string') return raw.output;
  if (typeof raw?.error === 'string') return raw.error;
  if (Array.isArray(update?.content)) {
    const text = update.content.map((c) => c?.content?.text ?? c?.text ?? '').filter(Boolean).join('\n');
    if (text) return text;
  }
  return raw === undefined ? '' : JSON.stringify(raw).slice(0, 4000);
}

/**
 * agy ACP session updates -> Claude Code stream-json records, so OpenClaw's own
 * Claude parser (backend jsonlDialect "claude-stream-json") handles the turn as
 * it handles /vcc: tool calls become tool events and the reply is the text
 * after the last tool.
 *
 * Text is held per segment, as core does for /vcc: a segment followed by a tool
 * call is commentary (the Feishu card's process), the segment at the end of the
 * turn is the reply. Text must not be released as reply before agy has decided
 * whether a tool follows: the Feishu card stops updating its process and tool
 * lines at the first reply text of a non-codex runtime (2026-12-04 V, a DM turn
 * with one opening sentence and 15 tools showed that sentence for 5 minutes).
 * A text-only response is an answer. When the model works on after one (a steer
 * it took, a background command that ended), that answer is a result of its
 * own, as it was under stream-json, and core joins the results into one reply.
 *
 *   ACP session/update                         Claude Code record
 *   (session ready)                            system/init (session_id)
 *   agent_message_chunk                        stream_event text delta in one text block per segment (message_start on a new message)
 *   agent_thought_chunk                        stream_event thinking delta
 *   tool_call (first sight of its id)          stream_event tool_use block (start + stop, input = rawInput)
 *   tool_call(_update) completed / failed      user tool_result
 *   text or tool after a tool                  message_stop, then a new message
 *   new response after a text-only answer      message_stop, result (that answer)
 *   last session/prompt returns                message_stop, result (text after the last tool or answer)
 */
export function createClaudeStreamTranslator({ now = Date.now } = {}) {
  const s = { conv: undefined, open: false, seq: 0, index: 0, textIndex: null, afterTool: false, tools: new Set(), done: new Set(), names: new Map(), segment: '', textInResponse: false, answerEndedAt: undefined };
  const evt = (event) => ({ type: 'stream_event', event });
  const openText = () => {
    s.textIndex = s.index++;
    return [evt({ type: 'content_block_start', index: s.textIndex, content_block: { type: 'text', text: '' } })];
  };
  const start = () => {
    s.seq += 1; s.open = true; s.index = 0; s.textIndex = null; s.afterTool = false;
    return [evt({ type: 'message_start', message: { id: `agy-${s.conv ?? 'turn'}-${s.seq}`, role: 'assistant' } })];
  };
  const stopText = () => {
    if (s.textIndex === null) return [];
    const index = s.textIndex; s.textIndex = null;
    return [evt({ type: 'content_block_stop', index })];
  };
  const stop = () => {
    if (!s.open) return [];
    const out = [...stopText(), evt({ type: 'message_stop' })];
    s.open = false; s.afterTool = false;
    return out;
  };
  const emptyUsage = () => ({ input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0 });
  const resultRecord = (text, usage = emptyUsage()) => ({ type: 'result', subtype: 'success', is_error: false, session_id: s.conv, result: text, usage });
  // The model starts a new response after a text-only one: that one was an answer.
  const flushAnswer = () => {
    s.answerEndedAt = undefined;
    const text = s.segment.trim();
    s.segment = '';
    return [...stop(), ...(text ? [resultRecord(text)] : [])];
  };
  const toolEvents = (u) => {
    const out = [];
    const id = String(u.toolCallId ?? `agy-tool-${s.seq}-${s.index}`);
    const name = u.name ?? s.names.get(id) ?? u.title ?? 'tool';
    s.names.set(id, name);
    if (!s.tools.has(id)) {
      s.tools.add(id);
      if (s.answerEndedAt !== undefined && now() - s.answerEndedAt > SAME_RESPONSE_MS) out.push(...flushAnswer());
      s.answerEndedAt = undefined; s.textInResponse = false;
      if (!s.open) out.push(...start());
      out.push(...stopText());
      const index = s.index++;
      out.push(evt({ type: 'content_block_start', index, content_block: { type: 'tool_use', id, name, input: u.rawInput ?? u.args ?? {} } }));
      out.push(evt({ type: 'content_block_stop', index }));
      s.afterTool = true;
      s.segment = '';
    }
    if ((u.status === 'completed' || u.status === 'failed') && !s.done.has(id)) {
      s.done.add(id);
      out.push({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: toolOutputText(u), is_error: u.status === 'failed' }] } });
    }
    return out;
  };
  return {
    init(sessionId) {
      if (sessionId) s.conv = sessionId;
      return s.conv ? [{ type: 'system', subtype: 'init', session_id: s.conv }] : [];
    },
    translate(u) {
      const kind = u?.sessionUpdate;
      if (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk') {
        const text = u.content?.type === 'text' && typeof u.content.text === 'string' ? u.content.text : '';
        if (!text) return [];
        const out = [];
        if (s.answerEndedAt !== undefined) out.push(...flushAnswer());
        if (s.afterTool) out.push(...stop());
        if (!s.open) out.push(...start());
        if (kind === 'agent_thought_chunk') {
          out.push(evt({ type: 'content_block_delta', index: s.textIndex ?? s.index, delta: { type: 'thinking_delta', thinking: text } }));
          return out;
        }
        if (s.textIndex === null) out.push(...openText());
        // Only public ACP messages can be shown as replaceable drafts while
        // waiting for the next tool/answer boundary. Do not classify them here.
        out.push(evt({ type: 'content_block_delta', index: s.textIndex, delta: { type: 'text_delta', text, openclawPreview: true } }));
        s.segment += text;
        if (text.trim()) s.textInResponse = true;
        return out;
      }
      if (kind === 'usage_update') {
        // The end of a model response; if it wrote text and a tool call does not follow at once, that text is an answer.
        if (Number(u.used) > 0 && s.textInResponse && s.segment.trim()) s.answerEndedAt = now();
        s.textInResponse = false;
        return [];
      }
      if (kind === 'tool_call' || kind === 'tool_call_update') return toolEvents(u);
      return [];
    },
    /** The last session/prompt of the turn returned. */
    finish({ stopReason, usage = {}, error } = {}) {
      const out = stop();
      const u = { input_tokens: usage.inputTokens ?? 0, output_tokens: (usage.outputTokens ?? 0) + (usage.thoughtTokens ?? 0), cache_read_input_tokens: usage.cachedReadTokens ?? 0 };
      const ok = !error && (stopReason === 'end_turn' || stopReason === 'max_tokens' || stopReason === 'max_turn_requests');
      if (ok) out.push(resultRecord(s.segment.trim(), u));
      else {
        const message = `Antigravity CLI ${error ? `error: ${error}` : `stopped: ${stopReason ?? 'no response'}`}`;
        out.push({ type: 'result', subtype: 'error_during_execution', is_error: true, session_id: s.conv, result: message, errors: [message], usage: u });
      }
      s.segment = ''; s.answerEndedAt = undefined;
      return out;
    },
    /** Ends the turn here (agy still holds it): the text after the last tool, then the note. */
    settle(note) {
      const out = stop();
      const text = [s.segment.trim(), note].filter(Boolean).join('\n\n');
      s.segment = ''; s.answerEndedAt = undefined;
      out.push(resultRecord(text));
      return out;
    },
  };
}

class PushQueue {
  constructor() { this.items = []; this.waiters = []; this.ended = false; }
  push(item) { if (this.ended) return; const w = this.waiters.shift(); if (w) w({ value: item, done: false }); else this.items.push(item); }
  end() { this.ended = true; for (const w of this.waiters.splice(0)) w({ value: undefined, done: true }); }
  [Symbol.asyncIterator]() { return { next: () => (this.items.length ? Promise.resolve({ value: this.items.shift(), done: false }) : this.ended ? Promise.resolve({ value: undefined, done: true }) : new Promise((r) => this.waiters.push(r))) }; }
}

/** Bytes agy has read so far (sockets included), or null where /proc is unavailable. */
export function readProcessRchar(pid) {
  try {
    const m = /^rchar:\s*(\d+)/mu.exec(fs.readFileSync(`/proc/${pid}/io`, 'utf8'));
    return m ? Number(m[1]) : null;
  } catch { return null; }
}

// ---- ACP JSON-RPC over agy's stdio ----

function rpc(session, method, params, { timeoutMs } = {}) {
  if (!session.child || session.closed) return Promise.reject(new Error(`Antigravity ACP ${method}: the process is not running`));
  const id = ++session.rpcSeq;
  return new Promise((resolve, reject) => {
    let timer;
    if (timeoutMs) {
      timer = setTimeout(() => { session.pending.delete(id); reject(new Error(`Antigravity ACP ${method} got no answer in ${Math.round(timeoutMs / 1000)} s`)); }, timeoutMs);
      timer.unref?.();
    }
    session.pending.set(id, { method, resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
    session.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
}

/** What the runtime answers to a request agy makes (it runs with --dangerously-skip-permissions, so these are rare). */
export function answerAgentRequest(message) {
  if (message.method === 'session/request_permission') {
    const options = Array.isArray(message.params?.options) ? message.params.options : [];
    const allow = options.find((o) => o?.kind === 'allow_once') ?? options.find((o) => String(o?.kind ?? '').startsWith('allow')) ?? options[0];
    return allow ? { result: { outcome: { outcome: 'selected', optionId: allow.optionId } } } : { result: { outcome: { outcome: 'cancelled' } } };
  }
  return { error: { code: -32601, message: `${message.method} is not provided by the OpenClaw client` } };
}

function onAcpMessage(session, message) {
  if (message.id !== undefined && message.method === undefined) {
    const pending = session.pending.get(message.id);
    if (!pending) return;
    session.pending.delete(message.id);
    // ACP may echo an earlier image on any later request of the same process,
    // including a steer. Keep the RPC code, never the echoed data or cause.
    if (message.error && session.sentImages) {
      const code = Number.isSafeInteger(message.error.code) ? message.error.code : 'unknown';
      pending.reject(new Error(`Antigravity ACP ${pending.method} failed after image input (RPC ${code})`));
    } else if (message.error) {
      pending.reject(Object.assign(new Error(`Antigravity ACP ${pending.method}: ${message.error.message ?? JSON.stringify(message.error)}`), { rpcError: message.error }));
    } else pending.resolve(message.result ?? {});
    return;
  }
  if (message.method && message.id !== undefined) {
    try { session.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, ...answerAgentRequest(message) })}\n`); } catch {}
    return;
  }
  if (message.method === 'session/update') acceptUpdate(session, message.params?.update ?? {});
}

/** initialize, then resume the conversation (or start one), then the model. Returns how the conversation was opened. */
async function openAcpSession(session, { conversation, model, runDir, mcpServers, timeoutMs = ACP_SETUP_TIMEOUT_MS }) {
  const init = await rpc(session, 'initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: 'openclaw-v-antigravity', version: '2' } }, { timeoutMs });
  session.acceptsImages = init?.agentCapabilities?.promptCapabilities?.image === true;
  let opened; let how = 'new';
  if (conversation) {
    try {
      opened = await rpc(session, 'session/resume', { sessionId: conversation, cwd: runDir, mcpServers }, { timeoutMs });
      opened.sessionId ??= conversation;
      how = 'resume';
    } catch (error) {
      if (session.closed) throw error;
      // Same as the host losing a CLI session: a new conversation, said in the log.
      process.stderr.write(`[v-antigravity] session/resume ${conversation} failed (${String(error?.message ?? error).slice(0, 200)}); starting a new conversation\n`);
      how = 'resume-failed-new';
    }
  }
  opened ??= await rpc(session, 'session/new', { cwd: runDir, mcpServers }, { timeoutMs });
  if (!opened?.sessionId) throw new Error('Antigravity ACP session/new returned no sessionId');
  session.conversationId = opened.sessionId;
  if (session.runRoot && session.runDir) { try { rememberRunDir(session.runRoot, opened.sessionId, session.runDir); } catch {} }
  if (model && opened.models?.currentModelId !== model) await rpc(session, 'session/set_model', { sessionId: opened.sessionId, modelId: model }, { timeoutMs });
  return how;
}

// agy acp treats a prompt that starts with "/" as one of its slash commands
// (/goal, /schedule, /swarm ...); stream-json ran with --disable-slash-commands.
export function guardSlashCommand(text) {
  return /^\s*\//u.test(text) ? `​${text}` : text;
}

// Use only bytes from the host's admitted image set. Never open files named
// in argv or in the prompt. Fall back as a unit to preserve image order.
const MAX_INLINE_BASE64 = 8 * 1024 * 1024;

// Check container framing without allocating a bitmap or decompressing on the
// gateway thread. Unknown layouts keep the original attachment transport.
function hasPngFrame(raw) {
  if (raw.length < 57 || raw.toString('hex', 0, 8) !== '89504e470d0a1a0a') return false;
  let hasData = false;
  for (let i = 8; i + 12 <= raw.length;) {
    const n = raw.readUInt32BE(i);
    const end = i + 8 + n;
    if (end + 4 > raw.length || crc32(raw.subarray(i + 4, end)) !== raw.readUInt32BE(end)) return false;
    const type = raw.toString('latin1', i + 4, i + 8);
    if (i === 8) {
      if (type !== 'IHDR' || n !== 13 || !raw.readUInt32BE(16) || !raw.readUInt32BE(20)) return false;
    } else if (type === 'IHDR') return false;
    if (type === 'IDAT' && n) hasData = true;
    if (type === 'IEND') return hasData && n === 0 && end + 4 === raw.length;
    i = end + 4;
  }
  return false;
}

function hasJpegFrame(raw) {
  if (raw.length < 20 || raw.readUInt16BE(0) !== 0xffd8 || raw.readUInt16BE(raw.length - 2) !== 0xffd9) return false;
  let frame = false;
  for (let i = 2; i + 4 <= raw.length - 2;) {
    if (raw[i++] !== 0xff) return false;
    while (raw[i] === 0xff) i++;
    if (i + 3 > raw.length - 2) return false;
    const marker = raw[i++];
    const length = raw.readUInt16BE(i);
    if (length < 2 || i + length > raw.length - 2) return false;
    if (marker >= 0xc0 && marker <= 0xc3) {
      frame = length >= 11 && !!raw.readUInt16BE(i + 3) && !!raw.readUInt16BE(i + 5);
    }
    if (marker === 0xda) return frame && length >= 8 && i + length < raw.length - 2;
    i += length;
  }
  return false;
}

function hasWebpFrame(raw) {
  if (raw.length < 26 || raw.toString('latin1', 0, 4) !== 'RIFF' ||
      raw.readUInt32LE(4) !== raw.length - 8 || raw.toString('latin1', 8, 12) !== 'WEBP') return false;
  let frame = false;
  let i = 12;
  while (i + 8 <= raw.length) {
    const type = raw.toString('latin1', i, i + 4);
    const n = raw.readUInt32LE(i + 4);
    i += 8;
    if (i + n > raw.length) return false;
    if (type === 'VP8 ') {
      frame = n > 10 && raw.toString('hex', i + 3, i + 6) === '9d012a' &&
        !!(raw.readUInt16LE(i + 6) & 0x3fff) && !!(raw.readUInt16LE(i + 8) & 0x3fff);
    } else if (type === 'VP8L') frame = n > 5 && raw[i] === 0x2f;
    i += n + (n & 1);
  }
  return frame && i === raw.length;
}

function imageBlocks(input, paths, prompt) {
  if (typeof input?.prompt !== 'string' || !Array.isArray(input.images) ||
      !input.images.length || input.images.length > 8) return;
  // Current hosts deliver @path mentions in the prompt. Also support older
  // configurations that supply explicit --image paths with a bare text suffix.
  const hasFlags = paths.length > 0;
  if (hasFlags && paths.length !== input.images.length) return;
  const text = input.prompt.trimEnd();
  const suffix = (text ? text + '\n\n' : '') +
    input.images.map((image) => (hasFlags ? '' : '@') + image?.path).join('\n');
  if (prompt !== suffix && !(hasFlags && prompt === input.prompt)) return;
  const blocks = [];
  let remaining = MAX_INLINE_BASE64;
  for (const [i, image] of input.images.entries()) {
    if (typeof image?.path !== 'string' || !image.path || (hasFlags && image.path !== paths[i])) return;
    const { mimeType, data } = image;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(mimeType) ||
        typeof data !== 'string' || !data.length || data.length > remaining) return;
    remaining -= data.length;
    const raw = Buffer.from(data, 'base64');
    if (raw.toString('base64') !== data) return;
    if (mimeType === 'image/png' && !hasPngFrame(raw)) return;
    if (mimeType === 'image/jpeg' && !hasJpegFrame(raw)) return;
    if (mimeType === 'image/webp' && !hasWebpFrame(raw)) return;
    blocks.push({ type: 'image', mimeType, data });
  }
  return blocks;
}

function sendPrompt(session, turn, text, images = []) {
  const entry = { at: Date.now() };
  turn.prompts.add(entry);
  if (images.length) session.sentImages = true;
  rpc(session, 'session/prompt', { sessionId: session.conversationId, prompt: [{ type: 'text', text: guardSlashCommand(text) }, ...images] })
    .then((result) => promptDone(session, turn, entry, result),
      (error) => promptDone(session, turn, entry, undefined, error));
}

function addUsage(total, usage) {
  for (const k of ['inputTokens', 'outputTokens', 'cachedReadTokens', 'thoughtTokens']) if (typeof usage?.[k] === 'number') total[k] = (total[k] ?? 0) + usage[k];
}

function promptDone(session, turn, entry, result, error) {
  turn.prompts.delete(entry);
  if (session.currentTurn !== turn) return;
  if (result?.usage) addUsage(turn.usage, result.usage);
  if (turn.prompts.size > 0) {
    // agy ended this prompt because a later one (a steer) arrived; the work goes on under that one.
    if (error) process.stderr.write(`[v-antigravity] an earlier prompt of this turn failed: ${String(error.message ?? error).slice(0, 200)}\n`);
    return;
  }
  markTurn(turn, { result: true });
  for (const record of turn.translator.finish({ stopReason: result?.stopReason, usage: turn.usage, error: error ? String(error.message ?? error) : undefined })) turn.events.push(record);
  completeTurn(session);
}

function completeTurn(session) {
  const turn = session.currentTurn;
  if (!turn) return;
  session.currentTurn = undefined;
  turn.events.end();
  session.idleTimer = setTimeout(() => session.handle.close('idle'), session.idleTimeoutMs);
  session.idleTimer.unref?.();
}

const MODEL_OUTPUT = new Set(['agent_message_chunk', 'agent_thought_chunk']);

function acceptUpdate(session, update) {
  session.lastEventAt = Date.now();
  const turn = session.currentTurn;
  // Between turns agy only sends session state (commands, config), nothing OpenClaw needs.
  if (!turn || !turn.promptSent) return;
  const now = Date.now();
  const kind = update.sessionUpdate;
  markTurn(turn, update);
  if (process.env.V_ANTIGRAVITY_TRACE && kind !== 'agent_message_chunk' && kind !== 'agent_thought_chunk') {
    process.stderr.write(`[v-antigravity] trace ${kind} ${update.toolCallId ?? ''} ${update.name ?? ''} ${update.status ?? ''}${kind === 'usage_update' ? ` used=${update.used}` : ''} ${kind.startsWith('tool_call') ? describeToolCall(update).slice(0, 80) : ''}\n`);
  }
  let backgroundChanged = false;
  const used = Number(update.used);
  const responded = MODEL_OUTPUT.has(kind) || (kind === 'usage_update' && used > 0 && used !== turn.lastUsed);
  if (responded && turn.runningTools.size > 0) {
    // The model is responding while a tool call is still in progress: agy handed it back as a background task.
    for (const [id, t] of turn.runningTools) turn.background.set(id, { ...t, taskId: id });
    turn.runningTools.clear();
    backgroundChanged = true;
  }
  if (MODEL_OUTPUT.has(kind)) {
    for (const steer of turn.steers) steer.seen = true;
    if (kind === 'agent_thought_chunk') turn.answeredAt = undefined;
    if (kind === 'agent_message_chunk' && String(update.content?.text ?? '').trim()) turn.textSinceResponse = true;
  }
  if (kind === 'usage_update' && used > 0) {
    // The end of a model response: with text in it and no tool call right after, it is the model's answer so far.
    if (used !== turn.lastUsed && turn.textSinceResponse) turn.answeredAt = now;
    turn.lastUsed = used;
    turn.textSinceResponse = false;
  }
  if ((kind === 'tool_call' || kind === 'tool_call_update') && update.toolCallId) {
    const id = String(update.toolCallId);
    const done = update.status === 'completed' || update.status === 'failed';
    if (!turn.toolsSeen.has(id)) {
      turn.toolsSeen.add(id);
      turn.answeredAt = undefined;
      turn.textSinceResponse = false;
      for (const steer of turn.steers) steer.seen = true;
      // Another tool while a command runs in the background: the model went on
      // with other work (agy's option A), so its next answer is its last word.
      if (turn.background.size > 0) turn.workedAfterBackground = true;
      if (!done) turn.runningTools.set(id, { name: update.name ?? update.title ?? 'tool', command: describeToolCall(update), startedAt: now });
    }
    turn.lastToolAt = now;
    if (done) {
      turn.runningTools.delete(id);
      if (turn.background.delete(id)) backgroundChanged = true;
      process.stderr.write(`[v-antigravity] tool ${update.name ?? update.title ?? '?'}${update.status === 'failed' ? ' error' : ''}\n`);
    }
  }
  for (const record of turn.translator.translate(update)) turn.events.push(record);
  if (backgroundChanged) {
    // Claude Code's own record for running background work; core counts it.
    turn.events.push({ type: 'system', subtype: 'background_tasks_changed', tasks: [...turn.background.values()].map((t) => ({ id: t.taskId, description: t.command })) });
  }
}

// One line per turn, so first-token time can be split without a trace:
// prep (agent file + MCP tools/list) and spawn->init (initialize, session
// new/resume with the MCP connection, set_model) only on a fresh process; then
// prompt sent -> agy's first update -> first thought -> first text -> first
// tool -> first model response done -> result; and the model usage of the turn.
function markTurn(turn, update) {
  const t = turn.timing; if (!t) return;
  const now = Date.now();
  const kind = update.sessionUpdate;
  if (kind) t.input ??= now;
  if (kind === 'agent_thought_chunk') t.firstThought ??= now;
  if (kind === 'agent_message_chunk' && String(update.content?.text ?? '').trim()) t.firstText ??= now;
  if (kind === 'tool_call') t.firstTool ??= now;
  if (kind === 'usage_update' && Number(update.used) > 0) t.firstStepDone ??= now;
  if (update.result && t.result === undefined) {
    t.result = now;
    const u = turn.usage ?? {};
    const ms = (a, b) => (a !== undefined && b !== undefined ? `${a - b}` : '-');
    process.stderr.write(`[v-antigravity] turn timing: fresh=${t.fresh ? 'yes' : 'no'}${t.opened ? ` open=${t.opened}` : ''} prep=${ms(t.prepped, t.start)} spawn->init=${ms(t.init, t.spawned)} write->input=${ms(t.input, t.written)} write->firstThought=${ms(t.firstThought, t.written)} write->firstText=${ms(t.firstText, t.written)} write->firstTool=${ms(t.firstTool, t.written)} write->firstStepDone=${ms(t.firstStepDone, t.written)} write->result=${ms(t.result, t.written)} start->write=${ms(t.written, t.start)} prompts=${turn.promptCount} turn in=${u.inputTokens ?? '-'} cache=${u.cachedReadTokens ?? '-'} out=${u.outputTokens ?? '-'} think=${u.thoughtTokens ?? '-'}\n`);
  }
}

const COMMAND_TOOLS = new Set(['run_command', 'send_command_input']);

function endTurnEarly(session, turn, kind, items) {
  if (session.currentTurn !== turn) return;
  // Steers the model has not acted on yet die with the process: name them, so they can be sent again.
  const note = [earlyEndNote(kind, items), unhandledSteerNote(turn.steers.filter((s) => !s.seen).map((s) => s.text))].filter(Boolean).join('\n');
  // Close what is still open, so the card and core see those calls end here.
  for (const [id, t] of [...turn.runningTools.entries(), ...turn.background.entries()]) {
    const output = `Stopped by the runtime after ${formatDuration(Date.now() - t.startedAt)}: still running when the turn ended.`;
    for (const record of turn.translator.translate({ sessionUpdate: 'tool_call_update', toolCallId: id, name: t.name, status: 'failed', rawOutput: { error: output } })) turn.events.push(record);
  }
  turn.runningTools.clear(); turn.background.clear();
  process.stderr.write(`[v-antigravity] turn ended by the runtime: ${kind} command still running (${items.map((t) => `${t.command} ${Math.round((Date.now() - t.startedAt) / 1000)}s`).join('; ')}); restarting agy to stop it\n`);
  for (const record of turn.translator.settle(note)) turn.events.push(record);
  completeTurn(session);
  session.handle.close('restart');
}

function startLiveness(session, turn, { readRchar = readProcessRchar, ...opts } = {}) {
  const o = { ...LIVENESS, ...opts };
  const pid = session.child?.pid;
  let last = pid ? readRchar(pid) : null;
  let receivedAt = 0;
  let sentAt = 0;
  let loggedAt = 0;
  const timer = setInterval(() => {
    if (session.currentTurn !== turn || session.closed) { clearInterval(timer); return; }
    const now = Date.now();
    const cur = pid && last !== null ? readRchar(pid) : null;
    if (cur !== null) {
      if (cur - last >= o.minBytes) receivedAt = now;
      last = cur;
    }
    const quiet = now - (session.lastEventAt ?? now);
    const b = { ...BACKGROUND, ...(session.background ?? {}) };
    const command = [...turn.runningTools.values()].sort((x, y) => x.startedAt - y.startedAt).find((t) => COMMAND_TOOLS.has(t.name));
    if (command && now - command.startedAt >= b.foregroundToolLimitMs) { endTurnEarly(session, turn, 'foreground', [command]); return; }
    // agy's received bytes are no guide here: a background command's output is read by agy too.
    if (turn.runningTools.size === 0 && turn.background.size > 0 && turn.answeredAt !== undefined
      && (turn.workedAfterBackground ? now - turn.answeredAt >= b.settleMs : now - (turn.lastToolAt ?? turn.answeredAt) >= b.waitMs)) {
      endTurnEarly(session, turn, 'background', [...turn.background.values()]);
      return;
    }
    if (quiet < o.quietMs || now - sentAt < o.everyMs) return;
    const tool = turn.runningTools.size > 0 || turn.background.size > 0;
    const generating = cur !== null && now - receivedAt <= o.recentMs && quiet <= o.maxQuietMs;
    if (!(tool && quiet <= o.toolMaxQuietMs) && !generating) return;
    sentAt = now;
    const status = tool ? 'agy_tool_running' : 'agy_generating';
    turn.events.push({ type: 'system', subtype: 'status', status, quiet_seconds: Math.round(quiet / 1000) });
    if (now - loggedAt >= 60_000) { loggedAt = now; process.stderr.write(`[v-antigravity] agy quiet ${Math.round(quiet / 1000)}s while ${tool ? 'a tool step runs' : 'receiving its model stream'}: keepalive\n`); }
  }, o.sampleMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

// The host's live-session capability needs a registered (and, per turn,
// activated) handle before OpenClaw's loopback MCP accepts this session's
// token, so the handle exists before the process: createSession registers it,
// spawnSession starts agy once the MCP tools could be listed.
function createSession(capability, options) {
  let resolveExit;
  const exited = new Promise((r) => { resolveExit = r; });
  const session = {
    capability, closed: false, exited, resolveExit, conversationId: options.conversation,
    idleTimeoutMs: options.idleTimeoutMs ?? LIVE_IDLE_TIMEOUT_MS,
    preparation: new AbortController(), sentImages: false, proxies: [], rpcSeq: 0, pending: new Map(),
  };
  const finish = (reason) => {
    if (!session.closed) {
      session.closed = true;
      session.preparation.abort();
      const turn = session.currentTurn;
      if (turn) {
        turn.error = new Error(`Antigravity CLI exited during a turn (${reason})`);
        session.currentTurn = undefined;
        turn.events.end();
      }
      capability.remove?.(session.handle);
    }
    for (const pending of session.pending.values()) pending.reject(new Error(`Antigravity CLI exited (${reason})`));
    session.pending.clear();
    if (session.runDir) clearRunDir(session.runDir);
    for (const proxy of session.proxies.splice(0)) proxy.close().catch(() => {});
    resolveExit();
  };
  session.finish = finish;
  session.handle = {
    generation: randomUUID(),
    fingerprint: capability.fingerprint,
    isIdle: () => !session.closed && !session.currentTurn,
    // currentTurn is cleared as soon as the last prompt it sent has returned, so
    // a message that arrives after that is a new OpenClaw turn, not a steer.
    // A steer that arrives while a new process is still starting waits for the turn's own prompt.
    canQueueMessage: () => !session.closed && Boolean(session.currentTurn) && !session.currentTurn.aborted,
    queueMessage: async (text) => {
      const turn = session.currentTurn;
      if (session.closed || !turn || turn.aborted) throw new Error('Antigravity live session has no running turn to steer.');
      if (typeof text !== 'string' || !text.trim()) throw new Error('Antigravity live steer needs text.');
      turn.steers.push({ text, at: Date.now(), seen: false });
      turn.promptCount += 1;
      if (!turn.promptSent) {
        turn.heldSteers.push(text);
        process.stderr.write(`[v-antigravity] steer held until the turn's prompt is sent (steers=${turn.steers.length})\n`);
        return;
      }
      sendPrompt(session, turn, text);
      process.stderr.write(`[v-antigravity] steer sent into the running turn as session/prompt (steers=${turn.steers.length}, prompts open=${turn.prompts.size})\n`);
    },
    close: () => {
      clearTimeout(session.idleTimer);
      if (session.currentTurn) session.currentTurn.aborted = true;
      if (!session.child) { finish('closed before start'); return; }
      session.retiring = true;
      if (!session.closed && session.child.exitCode === null) {
        // agy's own commands (background tasks, a hung foreground step) would
        // outlive it as orphans; they belong to this turn, so they go too.
        for (const pid of listDescendants(session.child.pid).reverse()) { try { process.kill(pid, 'SIGTERM'); } catch {} }
        session.child.stdin.end();
        session.child.kill('SIGTERM');
        setTimeout(() => { if (session.child.exitCode === null) session.child.kill('SIGKILL'); }, 5000).unref?.();
      }
    },
    waitForExit: () => session.exited,
  };
  sessions.set(session.handle, session);
  capability.register(session.handle);
  return session;
}

function spawnSession(session, { command, argv, env, runDir }) {
  session.runDir = runDir;
  // The long-lived child can write prompt or attachment bytes to stderr.
  // Its exit status and structured ACP errors are the diagnostic boundary.
  const child = spawn(command, argv, { cwd: runDir, env, stdio: ['pipe', 'pipe', 'ignore'] });
  session.child = child;
  child.stdin.on('error', () => {});
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message && typeof message === 'object') onAcpMessage(session, message);
  });
  child.on('exit', (code, signal) => session.finish(signal ? `signal ${signal}` : `code ${code}`));
  child.on('error', (error) => session.finish(error.message));
}

/** OpenClaw plugin execution entry (prepareExecution().execute). */
export function createAntigravityExecutor(config = {}, deps = {}) {
  const fetchImpl = deps.fetchImpl ?? fetch;
  return async function* executeAntigravity(ctx) {
    const hostArgs = readHostArgs(ctx.args);
    const effort = hostArgs.effort ?? config.defaultEffort ?? 'high';
    const command = config.agyBin ?? ctx.command ?? 'agy';
    const agyHome = config.agyHome ?? os.homedir();
    const userHome = ctx.env?.HOME ?? process.env.HOME;
    const env = { ...process.env, ...(ctx.env ?? {}), HOME: agyHome };
    const runRoot = config.runRoot ?? path.join(agyHome, 'openclaw-runs');
    const capability = ctx.liveSession;
    const model = ctx.modelId ?? hostArgs.model;
    const conversation = ctx.useResume && ctx.sessionId ? ctx.sessionId : undefined;
    if (!capability) throw new Error('Antigravity CLI runs only as a live session (backend liveSession is required).');

    let handle = capability.current();
    let session = handle ? sessions.get(handle) : undefined;
    const why = !handle ? 'none' : !session ? 'foreign-handle' : session.closed || session.retiring ? 'closed' : handle.fingerprint !== capability.fingerprint ? 'fingerprint' : '';
    if (handle && (!session || session.closed || session.retiring || handle.fingerprint !== capability.fingerprint)) {
      handle.close('restart');
      await handle.waitForExit();
      handle = capability.current();
      session = handle ? sessions.get(handle) : undefined;
    }
    const fresh = !session;
    if (fresh) session = createSession(capability, { conversation, idleTimeoutMs: config.idleTimeoutMs });
    session.background = config.background;
    if (session.currentTurn) throw new Error('Antigravity live session is already handling another turn.');
    clearTimeout(session.idleTimer);
    const turn = { events: new PushQueue(), translator: createClaudeStreamTranslator(), steers: [], heldSteers: [], prompts: new Set(), promptCount: 1, usage: {}, aborted: false, promptSent: false, timing: { start: Date.now(), fresh },
      runningTools: new Map(), background: new Map(), toolsSeen: new Set() };
    session.currentTurn = turn;
    let stopLiveness = () => {};
    const abort = () => session.handle.close('abort');
    ctx.abortSignal?.addEventListener('abort', abort, { once: true });
    try {
      if (ctx.abortSignal?.aborted) throw ctx.abortSignal.reason ?? new Error('Antigravity turn was aborted.');
      capability.activate?.(session.handle);
      if (fresh) {
        const acpServers = [];
        const runDir = await prepareRunDir({ runRoot, systemPrompt: ctx.systemPrompt, hostArgs, fetchImpl, conversation, mcpTools: config.mcpTools, userHome: userHome !== agyHome ? userHome : undefined, ...(config.toolBudget ? { toolBudget: { ...TOOL_BUDGET, ...config.toolBudget } } : {}), proxies: session.proxies, acpServers, signal: session.preparation.signal, startProxy: deps.startProxy });
        if (userHome && userHome !== agyHome) Object.assign(env, shellEnvVars(runDir, { home: userHome, env }));
        session.runRoot = runRoot;
        if (conversation) rememberRunDir(runRoot, conversation, runDir);
        turn.timing.prepped = Date.now();
        if (session.closed) { clearRunDir(runDir); throw new Error('Antigravity live session closed before its process started.'); }
        spawnSession(session, { command, argv: buildAgyArgv({ workspaceDir: ctx.cwd ?? config.workspaceDir, runDir }), env, runDir });
        turn.timing.spawned = Date.now();
        turn.timing.opened = await openAcpSession(session, { conversation, model: model ? accountModel(model, effort) : undefined, runDir, mcpServers: acpServers });
        turn.timing.init = Date.now();
        process.stderr.write(`[v-antigravity] process start: reason=${why || 'new'} resume=${conversation ? 'yes' : 'no'} opened=${turn.timing.opened} model=${accountModel(model, effort)} transport=acp\n`);
      }
      if (session.closed) throw new Error('Antigravity live session closed before the prompt was sent.');
      // Tell the host the conversation id first (a resumed one included).
      yield* turn.translator.init(session.conversationId);
      session.lastEventAt = Date.now();
      turn.promptSent = true;
      const blocks = session.acceptsImages && imageBlocks(ctx.inlineImages, hostArgs.images, ctx.prompt);
      const prompt = composePrompt({
        // Keep the original attachment paths available to editing and file
        // tools. Only drop the extra @mentions when sending the pixels.
        prompt: blocks
          ? [ctx.inlineImages.prompt.trimEnd(), ctx.inlineImages.images.map((x) => x.path).join('\n')].filter(Boolean).join('\n\n')
          : ctx.prompt,
        promptContext: ctx.promptContext,
        images: blocks ? [] : hostArgs.images,
      });
      sendPrompt(session, turn, prompt, blocks || []);
      for (const text of turn.heldSteers.splice(0)) sendPrompt(session, turn, text);
      turn.timing.written = Date.now();
      stopLiveness = startLiveness(session, turn, { ...(deps.readRchar ? { readRchar: deps.readRchar } : {}), ...(config.liveness ?? {}) });
      let sawResult = false;
      for await (const record of turn.events) {
        if (record.type === 'result') sawResult = true;
        yield record;
      }
      if (turn.error) throw turn.error;
      if (!sawResult) throw new Error('Antigravity CLI turn ended without a result.');
    } catch (error) {
      if (session.currentTurn === turn) session.currentTurn = undefined;
      if (!session.closed) session.handle.close('abort');
      throw error;
    } finally {
      stopLiveness();
      ctx.abortSignal?.removeEventListener('abort', abort);
    }
  };
}

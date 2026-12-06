// Plugin-owned execution of the Antigravity CLI, shaped like Claude Code's live
// Agent SDK session in 2026.9.1 (extensions/anthropic/agent-sdk.runtime.js plus
// V's vcc-steer-live-injection-v1):
//
// - one long-lived `agy --input-format stream-json` process per OpenClaw
//   session (the host's live-session capability owns its lifecycle; a new
//   process resumes the conversation with --conversation);
// - V's system prompt is the body of a workspace custom agent (`--agent v`),
//   OpenClaw's tools come from the loopback MCP config core prepared for
//   Claude Code, converted to agy's .agents/mcp_config.json with every tool
//   loaded eagerly;
// - a steer is written into the running process. agy queues it and runs it as
//   its own turn right after the current result (the "answer-time" case of
//   Claude Code); the OpenClaw turn stays open until that queued input has been
//   consumed (a `user_input` step) and answered, so both land in one reply.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fitToolDeclarations, manualNote, MANUAL_DIR_NAME, startMcpProxy, TOOL_BUDGET } from './mcp-proxy.js';

export const AGENT_NAME = 'v';
export const EFFORTS = ['low', 'medium', 'high', 'xhigh'];
// How long an idle agy process is kept for the next turn of its session. A new
// process costs 2.3-4.7 s before agy takes the prompt (on V: four round trips to
// Google at start, loadCodeAssist/fetchAvailableModels), and Tianyi's next /neon
// message usually comes 10-60 min later: with 10 min, 6 of 7 real turns on V
// (2026-12-04..06) paid for a new process. An idle process is ~280 MB RSS.
export const LIVE_IDLE_TIMEOUT_MS = 60 * 60 * 1000;
export const STEER_FOLLOW_ON_TIMEOUT_MS = 120 * 1000;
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
export async function listHttpMcpTools(server, fetchImpl = fetch) {
  const url = server.url ?? server.serverUrl;
  if (!url) return [];
  const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(server.headers ?? {}) };
  const rpc = async (body, session) => {
    const res = await fetchImpl(url, { method: 'POST', headers: { ...headers, ...(session ? { 'mcp-session-id': session } : {}) }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
    const text = await res.text();
    const json = text.trim().startsWith('{') ? JSON.parse(text) : JSON.parse(text.split('\n').find((l) => l.startsWith('data:'))?.slice(5) ?? '{}');
    return { json, session: res.headers.get('mcp-session-id') ?? session };
  };
  try {
    const init = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'v-antigravity', version: '1' } } });
    await fetchImpl(url, { method: 'POST', headers: { ...headers, ...(init.session ? { 'mcp-session-id': init.session } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }), signal: AbortSignal.timeout(10_000) }).then((r) => r.text()).catch(() => {});
    const list = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }, init.session);
    listHttpMcpTools.lastError = list.json?.error ? JSON.stringify(list.json.error).slice(0, 200) : init.json?.error ? `init ${JSON.stringify(init.json.error).slice(0, 200)}` : undefined;
    const tools = (list.json?.result?.tools ?? []).filter((t) => typeof t?.name === 'string');
    // Schema sizes, so what the tool list costs every model call is visible in the log.
    listHttpMcpTools.lastSizes = Object.fromEntries(tools.map((t) => [t.name, JSON.stringify(t).length]));
    listHttpMcpTools.lastTools = tools;
    return tools.map((t) => t.name);
  } catch (error) {
    listHttpMcpTools.lastError = String(error?.message ?? error).slice(0, 120);
    return [];
  }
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
  ].join('\n');
}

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

export async function prepareRunDir({ runRoot, systemPrompt, hostArgs, fetchImpl, conversation, mcpTools, userHome, toolBudget = TOOL_BUDGET, proxies = [] }) {
  fs.mkdirSync(runRoot, { recursive: true, mode: 0o700 });
  let runDir = knownRunDir(runRoot, conversation);
  if (runDir) { const now = new Date(); fs.utimesSync(runDir, now, now); } else runDir = fs.mkdtempSync(path.join(runRoot, 'session-'));
  pruneRunDirs(runRoot, runDir);
  fs.chmodSync(runDir, 0o700);
  fs.mkdirSync(path.join(runDir, '.agents', 'agents'), { recursive: true, mode: 0o700 });
  let prompt = absolutizeHome(systemPrompt, userHome);
  if (hostArgs.mcpConfig) {
    const claude = JSON.parse(fs.readFileSync(hostArgs.mcpConfig, 'utf8'));
    const toolNames = {};
    const listedTools = {};
    for (const [name, server] of Object.entries(claude.mcpServers ?? {})) {
      listHttpMcpTools.lastSizes = {};
      listHttpMcpTools.lastTools = [];
      const listed = await listHttpMcpTools(server, fetchImpl);
      // mcpTools (plugin config): only these OpenClaw tools are declared to the model.
      toolNames[name] = Array.isArray(mcpTools) ? listed.filter((t) => mcpTools.includes(t)) : listed;
      listedTools[name] = (listHttpMcpTools.lastTools ?? []).filter((t) => toolNames[name].includes(t.name));
      const sizes = listHttpMcpTools.lastSizes ?? {};
      const bytes = toolNames[name].reduce((n, t) => n + (sizes[t] ?? 0), 0);
      const largest = Object.entries(sizes).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([t, b]) => `${t}:${b}`).join(',');
      process.stderr.write(`[v-antigravity] mcp server ${name}: ${server.url || server.serverUrl ? 'http' : 'stdio'} listed=${listed.length} eagerTools=${toolNames[name].length} schemaBytes=${bytes}/${Object.values(sizes).reduce((a, b) => a + b, 0)} largest=${largest}${listHttpMcpTools.lastError ? ` listError=${listHttpMcpTools.lastError}` : ''}\n`);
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
      const proxy = await startMcpProxy({ upstreamUrl: url, upstreamHeaders: server.headers ?? {}, declared: () => fitted.servers[name] ?? new Map() });
      proxies.push(proxy);
      agyServers[name] = { ...server, url: proxy.url, serverUrl: undefined, headers: proxy.headers };
    }
    fs.writeFileSync(path.join(runDir, '.agents', 'mcp_config.json'), JSON.stringify(toAgyMcpConfig({ ...claude, mcpServers: agyServers }, { disallowed: hostArgs.disallowed, toolNames }), null, 2), { mode: 0o600 });
  }
  fs.writeFileSync(path.join(runDir, '.agents', 'agents', `${AGENT_NAME}.md`), agentFile(prompt), { mode: 0o600 });
  return runDir;
}

export function buildAgyArgv({ model, effort, conversation, workspaceDir, runDir }) {
  const argv = ['--input-format', 'stream-json', '--output-format', 'stream-json', '--agent', AGENT_NAME,
    '--disable-slash-commands', '--dangerously-skip-permissions'];
  if (model) argv.push('--model', accountModel(model, effort));
  if (conversation) argv.push('--conversation', conversation);
  if (workspaceDir && path.resolve(workspaceDir) !== path.resolve(runDir)) argv.push('--add-dir', workspaceDir);
  return argv;
}

/**
 * agy events -> Claude Code stream-json records, so OpenClaw's own Claude parser
 * (backend jsonlDialect "claude-stream-json") handles the turn as it handles
 * /vcc: tool calls become tool events and the reply is the text after the last
 * tool. agy itself reports every text segment of the turn in result.response,
 * so that field is not used.
 *
 * Text is held per segment, as core does for /vcc: a segment followed by a tool
 * call is commentary (the Feishu card's process), the segment at the end of the
 * turn is the reply. Text must not be released as reply before agy has decided
 * whether a tool follows: the Feishu card stops updating its process and tool
 * lines at the first reply text of a non-codex runtime (2026-12-04 V, a DM turn
 * with one opening sentence and 15 tools showed that sentence for 5 minutes).
 *
 *   agy                                        Claude Code record
 *   init                                       system/init (session_id)
 *   agent_response text_delta                  stream_event text delta in one text block per segment (message_start on a new message)
 *   tool step (first update)                   stream_event tool_use block (start + stop, input = parameters)
 *   tool step DONE / ERROR                     user tool_result
 *   agent_response after a tool                message_stop, then a new message
 *   user_input (a consumed steer)              message_stop
 *   result                                     message_stop, result (text after the last tool)
 */
export function createClaudeStreamTranslator() {
  const s = { conv: undefined, open: false, seq: 0, index: 0, textIndex: null, afterTool: false, tools: new Set(), done: new Set(), segment: '' };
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
  const toolId = (step) => `agy-${step.conversation_id ?? s.conv ?? 'turn'}-${step.step_index}`;
  return {
    translate(event) {
      if (event.event === 'init') {
        if (event.conversation_id) s.conv = event.conversation_id;
        return s.conv ? [{ type: 'system', subtype: 'init', session_id: s.conv }] : [];
      }
      if (event.event === 'result') {
        const result = event.result ?? {};
        const u = result.usage ?? {};
        const ok = result.status === 'SUCCESS';
        const out = stop();
        const record = {
          type: 'result', subtype: ok ? 'success' : 'error_during_execution', is_error: !ok,
          session_id: result.conversation_id || s.conv,
          usage: { input_tokens: u.input_tokens ?? 0, output_tokens: (u.output_tokens ?? 0) + (u.thinking_tokens ?? 0), cache_read_input_tokens: u.cache_read_tokens ?? 0 },
        };
        if (ok) record.result = s.segment.trim();
        else {
          const message = `Antigravity CLI ${String(result.status ?? 'ERROR').toLowerCase()}: ${result.error ?? 'no response'}`;
          record.result = message; record.errors = [message];
        }
        s.segment = '';
        out.push(record);
        return out;
      }
      if (event.event !== 'step_update') return [];
      const step = event.step_update ?? {};
      if (step.step_type === 'user_input') return step.state === 'DONE' ? stop() : [];
      if (step.step_type === 'agent_response') {
        const out = [];
        if (s.afterTool) out.push(...stop());
        if (!s.open) out.push(...start());
        if (typeof step.thinking_delta === 'string' && step.thinking_delta) {
          out.push(evt({ type: 'content_block_delta', index: s.textIndex ?? s.index, delta: { type: 'thinking_delta', thinking: step.thinking_delta } }));
        }
        if (typeof step.text_delta === 'string' && step.text_delta) {
          if (s.textIndex === null) out.push(...openText());
          out.push(evt({ type: 'content_block_delta', index: s.textIndex, delta: { type: 'text_delta', text: step.text_delta } }));
          s.segment += step.text_delta;
        }
        return out;
      }
      if (step.step_type === 'tool') {
        const out = [];
        const id = toolId(step);
        const info = step.tool_info ?? {};
        const name = info.name ?? step.tool_name ?? 'tool';
        if (!s.tools.has(id)) {
          s.tools.add(id);
          if (!s.open) out.push(...start());
          out.push(...stopText());
          const index = s.index++;
          out.push(evt({ type: 'content_block_start', index, content_block: { type: 'tool_use', id, name, input: info.parameters ?? {} } }));
          out.push(evt({ type: 'content_block_stop', index }));
          s.afterTool = true;
          s.segment = '';
        }
        if ((step.state === 'DONE' || step.state === 'ERROR') && !s.done.has(id)) {
          s.done.add(id);
          const isError = Boolean(info.error) || step.state === 'ERROR';
          const content = info.error ? (info.error.message ?? String(info.error.type ?? 'error')) : String(info.output ?? '');
          out.push({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] } });
        }
        return out;
      }
      return [];
    },
  };
}

class PushQueue {
  constructor() { this.items = []; this.waiters = []; this.ended = false; }
  push(item) { if (this.ended) return; const w = this.waiters.shift(); if (w) w({ value: item, done: false }); else this.items.push(item); }
  end() { this.ended = true; for (const w of this.waiters.splice(0)) w({ value: undefined, done: true }); }
  [Symbol.asyncIterator]() { return { next: () => (this.items.length ? Promise.resolve({ value: this.items.shift(), done: false }) : this.ended ? Promise.resolve({ value: undefined, done: true }) : new Promise((r) => this.waiters.push(r))) }; }
}

function writeUser(session, text) {
  session.child.stdin.write(`${JSON.stringify({ event: 'user', message: { content: text } })}\n`);
}

function completeTurn(session) {
  const turn = session.currentTurn;
  if (!turn) return;
  clearTimeout(turn.followOnTimer);
  session.currentTurn = undefined;
  turn.events.end();
  session.idleTimer = setTimeout(() => session.handle.close('idle'), session.idleTimeoutMs);
  session.idleTimer.unref?.();
}

function acceptEvent(session, event) {
  session.lastEventAt = Date.now();
  if (event.event === 'init' && event.conversation_id) {
    session.conversationId = event.conversation_id;
    if (session.runRoot && session.runDir) { try { rememberRunDir(session.runRoot, event.conversation_id, session.runDir); } catch {} }
  }
  const turn = session.currentTurn;
  if (!turn) return;
  const step = event.step_update;
  markTurn(turn, event);
  if (event.event === 'step_update' && step?.step_type === 'user_input' && step.state === 'DONE') {
    // The first user_input of a turn is its own prompt; later ones are steers.
    if (turn.inputsSeen > 0 && turn.pendingSteers > 0) turn.pendingSteers -= 1;
    turn.inputsSeen += 1;
  }
  if (process.env.V_ANTIGRAVITY_TRACE && event.event === 'step_update') {
    process.stderr.write(`[v-antigravity] trace step=${step?.step_index} ${step?.step_type} ${step?.state} ${step?.tool_info?.name ?? step?.tool_name ?? ''} out=${String(step?.tool_info?.output ?? '').slice(0, 80).replace(/\s+/g, ' ')} err=${JSON.stringify(step?.tool_info?.error ?? null).slice(0, 300)}\n`);
  }
  if (event.event === 'step_update' && step?.step_type === 'tool') {
    turn.runningTools ??= new Set();
    if (step.state === 'DONE' || step.state === 'ERROR') turn.runningTools.delete(step.step_index);
    else turn.runningTools.add(step.step_index);
  }
  if (event.event === 'step_update' && step?.step_type === 'tool' && (step.state === 'DONE' || step.state === 'ERROR')) {
    const info = step.tool_info ?? {};
    process.stderr.write(`[v-antigravity] tool ${info.name ?? step.tool_name ?? '?'}${info.error || step.state === 'ERROR' ? ' error' : ''}${step.duration_seconds ? ` ${step.duration_seconds}s` : ''}\n`);
  }
  for (const record of turn.translator.translate(event)) turn.events.push(record);
  if (event.event === 'result') {
    turn.results += 1;
    clearTimeout(turn.followOnTimer);
    if (turn.pendingSteers > 0) {
      turn.followOnTimer = setTimeout(() => {
        if (session.currentTurn !== turn) return;
        completeTurn(session);
        session.handle.close('restart');
      }, session.followOnTimeoutMs);
      turn.followOnTimer.unref?.();
      return;
    }
    completeTurn(session);
  }
}

// One line per turn, so first-token time can be split without a trace:
// prep (agent file + MCP tools/list) and spawn->init only on a fresh process;
// then prompt written -> agy took it (user_input) -> first text -> first step
// done -> result; and the model usage of the turn (cache read vs input).
function markTurn(turn, event) {
  const t = turn.timing; if (!t) return;
  const now = Date.now();
  const step = event.step_update;
  if (event.event === 'init') t.init ??= now;
  if (step?.step_type === 'user_input' && step.state === 'DONE') t.input ??= now;
  if (step?.step_type === 'agent_response' && step.text_delta?.trim()) t.firstText ??= now;
  if (step?.step_type === 'tool') t.firstTool ??= now;
  if (step?.step_type === 'agent_response' && step.state === 'DONE') t.firstStepDone ??= now;
  if (step?.step_type === 'agent_response' && step.state === 'DONE' && step.usage && t.firstStepUsage === undefined) t.firstStepUsage = step.usage;
  if (event.event === 'result' && t.result === undefined) {
    t.result = now;
    const u = event.result?.usage ?? {};
    const ms = (a, b) => (a !== undefined && b !== undefined ? `${a - b}` : '-');
    const fu = t.firstStepUsage ?? {};
    process.stderr.write(`[v-antigravity] turn timing: fresh=${t.fresh ? 'yes' : 'no'} prep=${ms(t.prepped, t.start)} spawn->init=${ms(t.init, t.spawned)} write->input=${ms(t.input, t.written)} write->firstText=${ms(t.firstText, t.written)} write->firstTool=${ms(t.firstTool, t.written)} write->firstStepDone=${ms(t.firstStepDone, t.written)} write->result=${ms(t.result, t.written)} start->write=${ms(t.written, t.start)} first-call in=${fu.input_tokens ?? '-'} cache=${fu.cache_read_tokens ?? '-'} think=${fu.thinking_tokens ?? '-'} out=${fu.output_tokens ?? '-'} turn in=${u.input_tokens ?? '-'} cache=${u.cache_read_tokens ?? '-'} out=${u.output_tokens ?? '-'} think=${u.thinking_tokens ?? '-'}\n`);
  }
}

/** Bytes agy has read so far (sockets included), or null where /proc is unavailable. */
export function readProcessRchar(pid) {
  try {
    const m = /^rchar:\s*(\d+)/mu.exec(fs.readFileSync(`/proc/${pid}/io`, 'utf8'));
    return m ? Number(m[1]) : null;
  } catch { return null; }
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
    if (quiet < o.quietMs || now - sentAt < o.everyMs) return;
    const tool = turn.runningTools?.size > 0;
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
    followOnTimeoutMs: options.followOnTimeoutMs ?? STEER_FOLLOW_ON_TIMEOUT_MS,
    stderr: '',
    proxies: [],
  };
  const finish = (reason) => {
    if (!session.closed) {
      session.closed = true;
      const turn = session.currentTurn;
      if (turn) {
        turn.error = new Error(`Antigravity CLI exited during a turn (${reason})${session.stderr ? `: ${session.stderr.trim().split('\n').slice(-3).join(' | ')}` : ''}`);
        session.currentTurn = undefined;
        turn.events.end();
      }
      capability.remove?.(session.handle);
    }
    if (session.runDir) clearRunDir(session.runDir);
    for (const proxy of session.proxies.splice(0)) proxy.close().catch(() => {});
    resolveExit();
  };
  session.finish = finish;
  session.handle = {
    generation: randomUUID(),
    fingerprint: capability.fingerprint,
    isIdle: () => !session.closed && !session.currentTurn,
    canQueueMessage: () => !session.closed && Boolean(session.child) && Boolean(session.currentTurn) && !session.currentTurn.aborted
      && !(session.currentTurn.results > 0 && session.currentTurn.pendingSteers === 0),
    queueMessage: async (text) => {
      const turn = session.currentTurn;
      if (session.closed || !turn || !session.child) throw new Error('Antigravity live session has no running turn to steer.');
      if (turn.results > 0 && turn.pendingSteers === 0) throw new Error('Antigravity live turn already finished.');
      if (typeof text !== 'string' || !text.trim()) throw new Error('Antigravity live steer needs text.');
      turn.pendingSteers += 1;
      writeUser(session, text);
      process.stderr.write(`[v-antigravity] steer queued into the live turn (pending=${turn.pendingSteers})\n`);
    },
    close: () => {
      clearTimeout(session.idleTimer);
      if (session.currentTurn) session.currentTurn.aborted = true;
      if (!session.child) { finish('closed before start'); return; }
      if (!session.closed && session.child.exitCode === null) {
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
  const child = spawn(command, argv, { cwd: runDir, env, stdio: ['pipe', 'pipe', 'pipe'] });
  session.child = child;
  child.stdin.on('error', () => {});
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => { session.stderr = (session.stderr + chunk).slice(-4000); });
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    let event;
    try { event = JSON.parse(line); } catch { return; }
    if (event && typeof event.event === 'string') acceptEvent(session, event);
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
    const prompt = composePrompt({ prompt: ctx.prompt, promptContext: ctx.promptContext, images: hostArgs.images });
    if (!capability) throw new Error('Antigravity CLI runs only as a live session (backend liveSession is required).');

    let handle = capability.current();
    let session = handle ? sessions.get(handle) : undefined;
    const why = !handle ? 'none' : !session ? 'foreign-handle' : session.closed ? 'closed' : handle.fingerprint !== capability.fingerprint ? 'fingerprint' : '';
    if (handle && (!session || session.closed || handle.fingerprint !== capability.fingerprint)) {
      handle.close('restart');
      await handle.waitForExit();
      handle = capability.current();
      session = handle ? sessions.get(handle) : undefined;
    }
    const fresh = !session;
    if (fresh) session = createSession(capability, { conversation, idleTimeoutMs: config.idleTimeoutMs, followOnTimeoutMs: config.followOnTimeoutMs });
    if (session.currentTurn) throw new Error('Antigravity live session is already handling another turn.');
    clearTimeout(session.idleTimer);
    const turn = { events: new PushQueue(), translator: createClaudeStreamTranslator(), pendingSteers: 0, inputsSeen: 0, results: 0, aborted: false, timing: { start: Date.now(), fresh } };
    session.currentTurn = turn;
    let stopLiveness = () => {};
    const abort = () => session.handle.close('abort');
    ctx.abortSignal?.addEventListener('abort', abort, { once: true });
    try {
      if (ctx.abortSignal?.aborted) throw ctx.abortSignal.reason ?? new Error('Antigravity turn was aborted.');
      capability.activate?.(session.handle);
      if (fresh) {
        const runDir = await prepareRunDir({ runRoot, systemPrompt: ctx.systemPrompt, hostArgs, fetchImpl, conversation, mcpTools: config.mcpTools, userHome: userHome !== agyHome ? userHome : undefined, ...(config.toolBudget ? { toolBudget: { ...TOOL_BUDGET, ...config.toolBudget } } : {}), proxies: session.proxies });
        if (userHome && userHome !== agyHome) Object.assign(env, shellEnvVars(runDir, { home: userHome, env }));
        session.runRoot = runRoot;
        if (conversation) rememberRunDir(runRoot, conversation, runDir);
        turn.timing.prepped = Date.now();
        const argv = buildAgyArgv({ model, effort, conversation, workspaceDir: ctx.cwd ?? config.workspaceDir, runDir });
        if (session.closed) { clearRunDir(runDir); throw new Error('Antigravity live session closed before its process started.'); }
        spawnSession(session, { command, argv, env, runDir });
        turn.timing.spawned = Date.now();
        process.stderr.write(`[v-antigravity] process start: reason=${why || 'new'} resume=${conversation ? 'yes' : 'no'} model=${accountModel(model, effort)}\n`);
      }
      // A resumed conversation has no init event: tell the host its id first.
      if (session.conversationId) yield* turn.translator.translate({ event: 'init', conversation_id: session.conversationId });
      session.lastEventAt = Date.now();
      writeUser(session, prompt);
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
      if (!session.closed) session.handle.close('abort');
      throw error;
    } finally {
      stopLiveness();
      ctx.abortSignal?.removeEventListener('abort', abort);
    }
  };
}

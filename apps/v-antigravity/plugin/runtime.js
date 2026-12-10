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
//   agy 1.5.x has no way to hand a stream-json process a message mid-turn: its
//   `queuedMessages: "send-immediately"` setting is not applied to stream-json
//   input, and only `agy acp` feeds a second prompt into the running turn
//   (VLab 2026-12-11, docs/neon-steer-20261211.md). So the model sees a steer
//   only after it has answered the message it is working on.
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
// How long a turn that has its result waits for agy to take up a steer it has
// not consumed yet. Once agy has taken the steer (its `user_input` step), the
// turn runs until that steer's own result, however long the work takes: on V on
// 2026-12-10, a timer that also covered that work stopped two steered website
// changes 120 s into the work and restarted agy, and the user never heard of them.
export const STEER_FOLLOW_ON_TIMEOUT_MS = 120 * 1000;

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

// agy turns a run_command into a background task once its WaitMsBeforeAsync
// passes (agy caps the wait: asked for 90 s it still backgrounds after ~10 s),
// and its own prompt lets the model then either go on with other work or tell
// the user it will wait and end its response. agy holds the turn (no result)
// until every background task has ended, and its stream-json output is in step
// order: nothing after a running background step is printed until that step
// ends (VLab 2026-12-10: `sleep 25` in the background held back a later
// `echo Y` and the final answer for 21 s, then all came at once).
// On V (2026-12-10 18:26, oc_def70f3a, session bef8369d) a QC script started that
// way never exited. The model went on for 5 minutes (builds, a Vercel deploy) and
// answered at 18:31:54, but OpenClaw saw nothing after 18:27:07: one run_command
// open, no progress, and its stuck-session recovery aborted the turn at 15 min.
// The user got "stopped making progress" and lost a finished answer.
// So while a tool step looks stuck in the stream, the runtime reads agy's own
// transcript (written as steps happen) and replays the steps the stream holds
// back; the stream's late copies are dropped. A background command stays an open
// tool call until it ends (core gives an open tool 15 min without progress, a
// run without one 6 min). Once the model has answered while only background
// commands remain, the runtime ends the turn with that answer and a note naming
// them, and restarts agy, which stops them: settleMs after the answer if the
// model went on with other work after starting them (it is done with them), else
// when waitMs has passed since the last tool event (it said it would wait).
// A foreground run_command past foregroundToolLimitMs ends the turn the same way,
// before core's 15 min abort, so the user learns which command it was.
export const BACKGROUND = Object.freeze({ settleMs: 30_000, waitMs: 12 * 60 * 1000, foregroundToolLimitMs: 14 * 60 * 1000, peekAfterMs: 5_000 });

const BACKGROUND_TASK_RE = /running as a background task with task id:\s*(\S+)/u;

/** The agy task id when a tool step reports it moved its command into the background. */
export function backgroundTaskOf(step) {
  if (step?.step_type !== 'tool' || step.state === 'DONE' || step.state === 'ERROR') return undefined;
  const m = BACKGROUND_TASK_RE.exec(String(step.tool_info?.output ?? ''));
  return m ? m[1] : undefined;
}

/** A short, readable form of the command (or tool) a step runs. */
export function describeToolStep(step) {
  const info = step?.tool_info ?? {};
  let cmd = info.parameters?.CommandLine ?? info.parameters?.command;
  if (typeof cmd === 'string' && cmd.startsWith('"')) { try { cmd = JSON.parse(cmd); } catch {} }
  const text = typeof cmd === 'string' && cmd.trim() ? cmd : (info.name ?? step?.tool_name ?? 'tool');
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

/** agy's transcript of a conversation (one JSON row per step, appended as steps happen). */
export function transcriptPath(agyHome, conversationId) {
  return path.join(agyHome, '.gemini', 'antigravity-cli', 'brain', conversationId, '.system_generated', 'logs', 'transcript.jsonl');
}

function decodeArgs(args) {
  const out = {};
  for (const [k, v] of Object.entries(args ?? {})) {
    if (typeof v === 'string') { try { out[k] = JSON.parse(v); continue; } catch {} }
    out[k] = v;
  }
  return out;
}

const TASK_FINISHED_RE = /Task id "([^"]+)" finished/gu;

/**
 * Transcript rows -> the step_update payloads agy's stream would print for them.
 * st: { from, seen (steps the stream printed), replayed (steps already made here),
 * pendingCalls, background (step -> { taskId, name, parameters }) }. A planner
 * row's tool calls belong, in order, to the tool rows after it. A background
 * command's end shows up as a system message naming its task.
 */
export function transcriptSteps(rows, st) {
  const out = [];
  for (const row of rows) {
    const idx = row?.step_index;
    if (typeof idx !== 'number' || idx < st.from) continue;
    if (row.type === 'PLANNER_RESPONSE') {
      st.pendingCalls = (row.tool_calls ?? []).map((c) => ({ name: c.name, parameters: decodeArgs(c.args) }));
      if (st.seen.has(idx) || st.replayed.has(idx)) continue;
      // A response that calls tools is not an answer yet; its tool rows come when they end.
      out.push({ step_index: idx, step_type: 'agent_response', state: 'DONE', text_delta: typeof row.content === 'string' ? row.content : '', calls_tools: st.pendingCalls.length > 0 });
    } else if (row.type === 'GENERIC' && row.source !== 'SYSTEM') {
      const call = st.pendingCalls.shift() ?? { name: 'tool', parameters: {} };
      const output = typeof row.content === 'string' ? row.content : '';
      const state = row.status === 'RUNNING' ? (BACKGROUND_TASK_RE.test(output) ? 'RUNNING' : 'ACTIVE') : row.status === 'ERROR' ? 'ERROR' : 'DONE';
      if (st.replayed.has(idx) || (st.seen.has(idx) && state !== 'RUNNING')) continue;
      out.push({ step_index: idx, step_type: 'tool', state, tool_name: call.name, tool_info: { name: call.name, parameters: call.parameters, output } });
    } else if (row.type === 'SYSTEM_MESSAGE') {
      for (const m of String(row.content ?? '').matchAll(TASK_FINISHED_RE)) {
        for (const [key, t] of st.background) {
          if (t.taskId === m[1]) out.push({ step_index: key, step_type: 'tool', state: 'DONE', tool_name: t.name, tool_info: { name: t.name, parameters: t.parameters, output: `Task ${m[1]} finished.` } });
        }
      }
    } else if (row.type === 'USER_INPUT' && !st.seen.has(idx) && !st.replayed.has(idx)) {
      out.push({ step_index: idx, step_type: 'user_input', state: 'DONE' });
    }
  }
  return out;
}

/** New complete lines appended to a file since the last read (state: { offset, rest }). */
function readAppended(file, state) {
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return []; }
  try {
    const size = fs.fstatSync(fd).size;
    if (size < state.offset) { state.offset = 0; state.rest = ''; }
    if (size === state.offset) return [];
    const buf = Buffer.alloc(size - state.offset);
    fs.readSync(fd, buf, 0, buf.length, state.offset);
    state.offset = size;
    const text = state.rest + buf.toString('utf8');
    const lines = text.split('\n');
    state.rest = lines.pop() ?? '';
    const rows = [];
    for (const line of lines) { try { rows.push(JSON.parse(line)); } catch {} }
    return rows;
  } finally { fs.closeSync(fd); }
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
    COMMAND_NOTE,
    '',
  ].join('\n');
}

// What the runtime does to commands (BACKGROUND), told to the model so it waits
// for the background commands it needs instead of answering past them.
export const COMMAND_NOTE = [
  '## Long commands on this harness',
  'A run_command that is still running after WaitMsBeforeAsync continues as a background task. Before your final answer, wait for the background commands whose results you need (command_status). Background commands still running when you have answered are stopped about 30 seconds later, and one foreground command is stopped after 14 minutes. For longer work, start it detached (`nohup ... > log 2>&1 &`) and check its log in later steps.',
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
    /** Ends the turn here (agy still holds it): the text after the last tool, then the note. */
    settle(note) {
      const out = stop();
      const text = [s.segment.trim(), note].filter(Boolean).join('\n\n');
      s.segment = '';
      out.push({ type: 'result', subtype: 'success', is_error: false, session_id: s.conv, result: text, usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0 } });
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

function acceptEvent(session, event, { replayed = false } = {}) {
  if (!replayed) session.lastEventAt = Date.now();
  if (event.event === 'init' && event.conversation_id) {
    session.conversationId = event.conversation_id;
    if (session.runRoot && session.runDir) { try { rememberRunDir(session.runRoot, event.conversation_id, session.runDir); } catch {} }
  }
  const turn = session.currentTurn;
  if (!turn) return;
  const step = event.step_update;
  if (event.event === 'step_update' && typeof step?.step_index === 'number') {
    turn.firstStep ??= step.step_index;
    if (replayed) turn.replayed.add(step.step_index);
    else {
      turn.seen.add(step.step_index);
      if (turn.replayed.has(step.step_index)) {
        // The stream's late copy of a step the transcript already gave: only a
        // background command's end still matters.
        if (step.step_type === 'tool' && (step.state === 'DONE' || step.state === 'ERROR') && turn.background.has(step.step_index)) {
          acceptEvent(session, event, { replayed: true });
        }
        return;
      }
    }
  }
  markTurn(turn, event);
  if (event.event === 'step_update' && step?.step_type === 'user_input' && step.state === 'DONE') {
    // The first user_input of a turn is its own prompt; later ones are steers.
    // A taken steer is an agy turn of its own: the OpenClaw turn now waits for its
    // result (inputsSeen counts the agy turns started), not for a timer.
    if (turn.inputsSeen > 0 && turn.steers.length > 0) {
      turn.steers.shift();
      process.stderr.write(`[v-antigravity] steer taken up by agy (still queued=${turn.steers.length})\n`);
      if (turn.steers.length === 0) clearTimeout(turn.followOnTimer);
    }
    turn.inputsSeen += 1;
  }
  if (process.env.V_ANTIGRAVITY_TRACE && event.event === 'step_update') {
    process.stderr.write(`[v-antigravity] trace${replayed ? ' (transcript)' : ''} step=${step?.step_index} ${step?.step_type} ${step?.state} ${step?.tool_info?.name ?? step?.tool_name ?? ''} out=${String(step?.tool_info?.output ?? '').slice(0, 80).replace(/\s+/g, ' ')} err=${JSON.stringify(step?.tool_info?.error ?? null).slice(0, 300)}\n`);
  }
  let backgroundChanged = false;
  if (event.event === 'step_update' && step?.step_type === 'tool') {
    const key = step.step_index;
    const taskId = backgroundTaskOf(step);
    const name = step.tool_info?.name ?? step.tool_name;
    turn.lastToolAt = Date.now();
    // Another tool while a command runs in the background: the model went on
    // with other work (agy's option A), so its next answer is its last word.
    if (!taskId && !turn.background.has(key) && turn.background.size > 0) turn.workedAfterBackground = true;
    if (step.state === 'DONE' || step.state === 'ERROR') {
      turn.runningTools.delete(key);
      if (turn.background.delete(key)) backgroundChanged = true;
    } else if (taskId) {
      const started = turn.runningTools.get(key)?.startedAt ?? Date.now();
      turn.runningTools.delete(key);
      if (!turn.background.has(key)) { turn.background.set(key, { taskId, name, parameters: step.tool_info?.parameters, command: describeToolStep(step), startedAt: started }); backgroundChanged = true; }
    } else if (!turn.background.has(key) && !turn.runningTools.has(key)) {
      turn.runningTools.set(key, { name, command: describeToolStep(step), startedAt: Date.now() });
    }
  }
  // The model's last word so far: an answer with nothing after it may be the
  // end of the turn that agy holds for background commands.
  if (event.event === 'step_update') turn.answeredAt = step?.step_type === 'agent_response' && step.state === 'DONE' && !step.calls_tools ? Date.now() : undefined;
  if (event.event === 'step_update' && step?.step_type === 'tool' && (step.state === 'DONE' || step.state === 'ERROR')) {
    const info = step.tool_info ?? {};
    process.stderr.write(`[v-antigravity] tool ${info.name ?? step.tool_name ?? '?'}${info.error || step.state === 'ERROR' ? ' error' : ''}${step.duration_seconds ? ` ${step.duration_seconds}s` : ''}\n`);
  }
  for (const record of turn.translator.translate(event)) turn.events.push(record);
  if (backgroundChanged) {
    // Claude Code's own record for running background work; core counts it.
    turn.events.push({ type: 'system', subtype: 'background_tasks_changed', tasks: [...turn.background.values()].map((t) => ({ id: t.taskId, description: t.command })) });
  }
  if (event.event === 'result') {
    turn.results += 1;
    clearTimeout(turn.followOnTimer);
    if (turn.steers.length > 0) {
      // agy takes a queued input right after a result; one it has not taken up
      // in followOnTimeoutMs is not coming. Say so in the reply, then restart agy
      // so the input does not surface as a stray turn later.
      turn.followOnTimer = setTimeout(() => {
        if (session.currentTurn !== turn) return;
        const note = unhandledSteerNote(turn.steers);
        process.stderr.write(`[v-antigravity] steer not taken up ${Math.round(session.followOnTimeoutMs / 1000)}s after the result (queued=${turn.steers.length}); ending the turn and restarting agy\n`);
        for (const record of turn.translator.settle(note)) turn.events.push(record);
        completeTurn(session);
        session.handle.close('restart');
      }, session.followOnTimeoutMs);
      turn.followOnTimer.unref?.();
      return;
    }
    // A steer agy took up runs as its own agy turn; the OpenClaw turn ends with its result.
    if (turn.results >= turn.inputsSeen) completeTurn(session);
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

const COMMAND_TOOLS = new Set(['run_command', 'send_command_input']);

/** Replays the steps agy's stream holds back, from its transcript. */
function replayTranscript(session, turn) {
  if (!session.agyHome || !session.conversationId || turn.firstStep === undefined) return;
  turn.transcript ??= { offset: 0, rest: '', pendingCalls: [] };
  const rows = readAppended(transcriptPath(session.agyHome, session.conversationId), turn.transcript);
  if (!rows.length) return;
  const st = { from: turn.firstStep, seen: turn.seen, replayed: turn.replayed, background: turn.background, pendingCalls: turn.transcript.pendingCalls };
  const steps = transcriptSteps(rows, st);
  turn.transcript.pendingCalls = st.pendingCalls;
  for (const step of steps) {
    if (session.currentTurn !== turn) return;
    acceptEvent(session, { event: 'step_update', step_update: { conversation_id: session.conversationId, ...step } }, { replayed: true });
  }
}

function endTurnEarly(session, turn, kind, items) {
  if (session.currentTurn !== turn) return;
  // Steers agy has not taken up die with the process: name them, so they can be sent again.
  const note = [earlyEndNote(kind, items), unhandledSteerNote(turn.steers)].filter(Boolean).join('\n');
  // Close what is still open, so the card and core see those calls end here.
  const open = [...turn.runningTools.entries(), ...turn.background.entries()];
  for (const [key, t] of open) {
    const message = `Stopped by the runtime after ${formatDuration(Date.now() - t.startedAt)}: still running when the turn ended.`;
    for (const record of turn.translator.translate({ event: 'step_update', step_update: { step_index: key, conversation_id: session.conversationId, step_type: 'tool', state: 'ERROR', tool_name: t.name, tool_info: { name: t.name, error: { message } } } })) turn.events.push(record);
  }
  turn.runningTools.clear(); turn.background.clear();
  process.stderr.write(`[v-antigravity] turn ended by the runtime: ${kind} command still running (${items.map((t) => `${t.command} ${Math.round((Date.now() - t.startedAt) / 1000)}s`).join('; ')}); restarting agy to stop it\n`);
  for (const record of turn.translator.settle(note)) turn.events.push(record);
  turn.results += 1;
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
    const running = [...turn.runningTools.values()].sort((x, y) => x.startedAt - y.startedAt);
    if (turn.transcript || (running[0] && now - running[0].startedAt >= b.peekAfterMs)) replayTranscript(session, turn);
    if (session.currentTurn !== turn) return;
    const command = turn.runningTools.size ? [...turn.runningTools.values()].sort((x, y) => x.startedAt - y.startedAt).find((t) => COMMAND_TOOLS.has(t.name)) : undefined;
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
    // currentTurn is cleared as soon as the last agy turn it started has its result,
    // so a message that arrives after that is a new OpenClaw turn, not a steer.
    canQueueMessage: () => !session.closed && Boolean(session.child) && Boolean(session.currentTurn) && !session.currentTurn.aborted,
    queueMessage: async (text) => {
      const turn = session.currentTurn;
      if (session.closed || !turn || !session.child || turn.aborted) throw new Error('Antigravity live session has no running turn to steer.');
      if (typeof text !== 'string' || !text.trim()) throw new Error('Antigravity live steer needs text.');
      turn.steers.push(text);
      writeUser(session, text);
      process.stderr.write(`[v-antigravity] steer queued into the live turn (pending=${turn.steers.length}${turn.results > 0 ? ', after a result' : ''})\n`);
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
    const why = !handle ? 'none' : !session ? 'foreign-handle' : session.closed || session.retiring ? 'closed' : handle.fingerprint !== capability.fingerprint ? 'fingerprint' : '';
    if (handle && (!session || session.closed || session.retiring || handle.fingerprint !== capability.fingerprint)) {
      handle.close('restart');
      await handle.waitForExit();
      handle = capability.current();
      session = handle ? sessions.get(handle) : undefined;
    }
    const fresh = !session;
    if (fresh) session = createSession(capability, { conversation, idleTimeoutMs: config.idleTimeoutMs, followOnTimeoutMs: config.followOnTimeoutMs });
    session.background = config.background;
    session.agyHome = agyHome;
    if (session.currentTurn) throw new Error('Antigravity live session is already handling another turn.');
    clearTimeout(session.idleTimer);
    const turn = { events: new PushQueue(), translator: createClaudeStreamTranslator(), steers: [], inputsSeen: 0, results: 0, aborted: false, timing: { start: Date.now(), fresh },
      runningTools: new Map(), background: new Map(), seen: new Set(), replayed: new Set() };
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

#!/usr/bin/env node
// Candidate-only stand-in for the `claude` executable behind V's /vcc (claude-cli runtime, Claude
// Agent SDK 0.3.241, stream-json over stdio). It needs no Anthropic login and calls no model.
// Everything else on the /vcc path is real: OpenClaw builds the turn (grant, MCP config, live
// process reuse), the SDK spawns this file, and this file talks to the Gateway's MCP loopback with
// a standard MCP client, exactly as Claude Code would (url + headers from --mcp-config, ${ENV}
// expanded from its own environment).
//
// Per user message it lists the loopback tools and, for every directive in the prompt
//   FAKECC call <tool> <json args>
// calls that tool once, in order. A line "FAKECC final <text>" makes <text> the whole final reply
// (what a model writes after its tool calls); otherwise the reply text reports both. Every step is appended to
// $FAKE_CLAUDE_LOG (or <this dir>/fake-claude.jsonl) with this process's pid and start time, so a
// test can tell a reused live process from a fresh one.
//
// What this does NOT model: how the real Claude Code caches the tool list (it reads it once per
// process start and on notifications/tools/list_changed, which the 9.1 loopback never sends).
// This fake re-lists on every message, so "next turn sees the tool" here proves the Gateway side
// only. The test therefore also records, per turn, whether the live process was reused.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const LOG = process.env.FAKE_CLAUDE_LOG || path.join(here, 'fake-claude.jsonl');
const started = new Date().toISOString();
const argv = process.argv.slice(2);
const log = (event) => {
  try { fs.appendFileSync(LOG, `${JSON.stringify({ at: new Date().toISOString(), pid: process.pid, started, ...event })}\n`); } catch {}
};
const out = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

if (argv[0] === '--version' || argv[0] === '-v') {
  process.stdout.write('2.1.999 (Claude Code; candidate fake)\n');
  process.exit(0);
}
if (argv[0] === 'auth' && argv[1] === 'status') {
  process.stdout.write(`${JSON.stringify({ loggedIn: true, authMethod: 'candidate-fake' })}\n`);
  process.exit(0);
}

function argValues(flag) {
  const values = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === flag && i + 1 < argv.length) values.push(argv[i + 1]);
    else if (argv[i].startsWith(`${flag}=`)) values.push(argv[i].slice(flag.length + 1));
  }
  return values;
}
const expand = (value) => String(value).replace(/\$\{([A-Z0-9_]+)\}/gu, (_, name) => process.env[name] ?? '');

function loadMcpServers() {
  const servers = {};
  for (const raw of argValues('--mcp-config')) {
    let text = raw;
    if (!raw.trim().startsWith('{')) text = fs.readFileSync(raw, 'utf8');
    Object.assign(servers, JSON.parse(text).mcpServers ?? {});
  }
  return servers;
}

// FAKE_CLAUDE_PROMPT_DIR: keep every system prompt this process receives (flags at spawn, the Agent SDK's
// initialize request) as files, so a test can check what OpenClaw put in it. Off unless set.
const PROMPT_DIR = process.env.FAKE_CLAUDE_PROMPT_DIR;
function keepPrompt(source, value) {
  const text = Array.isArray(value) ? value.filter((v) => typeof v === 'string').join('\n') : (typeof value === 'string' ? value : '');
  if (!PROMPT_DIR || !text) return;
  try {
    fs.mkdirSync(PROMPT_DIR, { recursive: true });
    const file = path.join(PROMPT_DIR, `${new Date().toISOString().replaceAll(':', '-')}-${process.pid}-${source}.txt`);
    fs.writeFileSync(file, text);
    log({ kind: 'prompt', source, chars: text.length, file });
  } catch {}
}
for (const flag of ['--system-prompt', '--append-system-prompt']) for (const v of argValues(flag)) keepPrompt(flag.slice(2), v);
for (const flag of ['--system-prompt-file', '--append-system-prompt-file']) {
  for (const f of argValues(flag)) { try { keepPrompt(flag.slice(2), fs.readFileSync(f, 'utf8')); } catch {} }
}

let sessionId = argValues('--session-id')[0] ?? argValues('--resume')[0] ?? randomUUID();
const servers = loadMcpServers();
log({ kind: 'spawn', argv: argv.filter((a) => !a.startsWith('{')).slice(0, 40), servers: Object.keys(servers) });

let rpcId = 0;
async function mcp(server, method, params) {
  const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  for (const [k, v] of Object.entries(server.headers ?? {})) headers[k] = expand(v);
  const response = await fetch(server.url, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method}: HTTP ${response.status} ${text.slice(0, 200)}`);
  const body = text.trim().startsWith('{') ? text : (text.split('\n').find((l) => l.startsWith('data:')) ?? 'data:{}').slice(5);
  const parsed = JSON.parse(body);
  if (parsed.error) throw new Error(`${method}: ${JSON.stringify(parsed.error).slice(0, 300)}`);
  return parsed.result;
}

async function handleUser(message) {
  const content = message.message?.content;
  const text = typeof content === 'string' ? content : (Array.isArray(content) ? content.filter((b) => b?.type === 'text').map((b) => b.text).join('\n') : '');
  const turn = randomUUID().slice(0, 8);
  // A test tag (ZV...) in the prompt is echoed so the test can match this reply to its turn.
  const lines = [`FAKECC ${text.match(/\bZV[\w-]+/u)?.[0] ?? '-'}`];
  const server = servers.openclaw;
  let names = [];
  if (server) {
    try {
      await mcp(server, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake-claude', version: '0' } });
      const listed = await mcp(server, 'tools/list', {});
      names = (listed.tools ?? []).map((t) => t.name);
      const schemas = Object.fromEntries((listed.tools ?? []).filter((t) => /^zr_|_zr_/u.test(t.name)).map((t) => [t.name, t.inputSchema?.required ?? []]));
      log({ kind: 'tools', turn, count: names.length, names, zr: names.filter((n) => /zr_/u.test(n)), required: schemas });
      lines.push(`FAKECC tools=${names.filter((n) => /zr_/u.test(n)).sort().join(',') || '-'} pid=${process.pid}`);
    } catch (error) {
      log({ kind: 'tools-error', turn, error: String(error.message ?? error) });
      lines.push(`FAKECC tools-error ${error.message}`);
    }
  } else {
    lines.push('FAKECC no-openclaw-mcp');
  }
  for (const [, tool, rawArgs] of server ? text.matchAll(/FAKECC call (\S+) (\{[^\n]*?\})(?=\s|$)/gu) : []) {
    try {
      const result = await mcp(server, 'tools/call', { name: tool, arguments: JSON.parse(rawArgs) });
      const resultText = (result.content ?? []).filter((b) => b?.type === 'text').map((b) => b.text).join(' ').slice(0, 400);
      log({ kind: 'call', turn, tool, isError: result.isError === true, text: resultText });
      lines.push(`FAKECC call ${tool} ${result.isError ? 'ERROR' : 'OK'}: ${resultText}`);
    } catch (error) {
      log({ kind: 'call-error', turn, tool, error: String(error.message ?? error) });
      lines.push(`FAKECC call ${tool} EXCEPTION: ${error.message}`);
    }
  }
  const final = text.match(/^FAKECC final (.+)$/mu)?.[1];
  const reply = final ?? lines.join('\n');
  if (final !== undefined) log({ kind: 'final-override', turn, report: lines.join(' | ').slice(0, 600) });
  const usage = { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  out({ type: 'system', subtype: 'init', session_id: sessionId, uuid: randomUUID(), cwd: process.cwd(), model: argValues('--model')[0] ?? 'claude-opus-5-5', permissionMode: 'default', apiKeySource: 'none', tools: names.map((n) => `mcp__openclaw__${n}`), mcp_servers: Object.keys(servers).map((name) => ({ name, status: 'connected' })), slash_commands: [], output_style: 'default', claude_code_version: '2.1.999' });
  out({ type: 'assistant', session_id: sessionId, uuid: randomUUID(), parent_tool_use_id: null, message: { id: `msg_${randomUUID().replaceAll('-', '')}`, type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: reply }], stop_reason: 'end_turn', stop_sequence: null, usage } });
  out({ type: 'result', subtype: 'success', is_error: false, duration_ms: 5, duration_api_ms: 1, num_turns: 1, result: reply, stop_reason: 'end_turn', session_id: sessionId, total_cost_usd: 0, usage, modelUsage: {}, permission_denials: [], uuid: randomUUID() });
  log({ kind: 'reply', turn, reply });
}

const rl = readline.createInterface({ input: process.stdin });
let queue = Promise.resolve();
rl.on('line', (line) => {
  if (!line.trim()) return;
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message.type === 'control_request') {
    const subtype = message.request?.subtype;
    log({ kind: 'control', subtype });
    if (subtype === 'initialize') {
      keepPrompt('init-systemPrompt', message.request?.systemPrompt);
      keepPrompt('init-appendSystemPrompt', message.request?.appendSystemPrompt);
    }
    const response = subtype === 'initialize'
      ? { commands: [], agents: [], output_style: 'default', available_output_styles: ['default'], models: [], account: {}, pid: process.pid }
      : {};
    out({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response } });
    return;
  }
  if (message.type === 'control_response' || message.type === 'control_cancel_request') return;
  if (message.type === 'user') {
    if (typeof message.session_id === 'string' && message.session_id && message.session_id !== 'default') sessionId = message.session_id;
    queue = queue.then(() => handleUser(message)).catch((error) => log({ kind: 'turn-error', error: String(error?.stack ?? error) }));
  }
});
rl.on('close', () => { log({ kind: 'stdin-closed' }); queue.finally(() => process.exit(0)); });

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildAntigravityCliBackend } from '../apps/v-antigravity/plugin/backend.js';
import { accountModel, readHostArgs, toAgyMcpConfig, composePrompt, createClaudeStreamTranslator, agentFile, backgroundTaskOf, transcriptSteps, describeToolStep, earlyEndNote, formatDuration, listDescendants } from '../apps/v-antigravity/plugin/runtime.js';

// A stand-in for `agy --input-format stream-json --output-format stream-json`
// that behaves like agy 1.5.18 did on VLab (2026-11-28): init once, then per
// user message a user_input step, an answer and a result; a message written
// while a turn runs is queued and runs as the next turn.
const FAKE_AGY = `
const fs = require('node:fs');
const args = process.argv.slice(2);
const at = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined; };
fs.writeFileSync(process.env.FAKE_LOG, JSON.stringify({ args, cwd: process.cwd(), home: process.env.HOME, bashEnv: process.env.BASH_ENV, shlvl: process.env.SHLVL,
  agent: fs.existsSync('.agents/agents/v.md') ? fs.readFileSync('.agents/agents/v.md', 'utf8') : null,
  mcp: fs.existsSync('.agents/mcp_config.json') ? JSON.parse(fs.readFileSync('.agents/mcp_config.json', 'utf8')) : null, pid: process.pid }) + '\\n', { flag: 'a' });
const conv = at('--conversation') || 'conv-' + process.pid;
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
out({ event: 'init', conversation_id: conv, init: { model: at('--model'), agent: at('--agent') } });
let step = 0; const queue = []; let busy = false;
const run = async () => {
  if (busy || !queue.length) return; busy = true;
  const msg = queue.shift();
  out({ event: 'step_update', step_update: { conversation_id: conv, step_index: step++, state: 'DONE', step_type: 'user_input' } });
  if (msg.includes('EXIT')) process.exit(3);
  if (msg.includes('TOOLWAIT')) {
    const tool = { name: 'run_command', parameters: { CommandLine: 'sleep 200' } };
    out({ event: 'step_update', step_update: { conversation_id: conv, step_index: step, state: 'ACTIVE', step_type: 'tool', tool_info: tool } });
    await new Promise((r) => setTimeout(r, 1500));
    out({ event: 'step_update', step_update: { conversation_id: conv, step_index: step++, state: 'DONE', step_type: 'tool', tool_info: { ...tool, output: '' } } });
  }
  // agy's transcript, written as steps happen; its stream prints steps in order,
  // so a running background step holds back everything after it.
  const tr = (row) => {
    const dir = require('node:path').join(process.env.HOME, '.gemini', 'antigravity-cli', 'brain', conv, '.system_generated', 'logs');
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(dir + '/transcript.jsonl', JSON.stringify({ source: 'MODEL', status: 'DONE', ...row }) + '\\n');
  };
  const call = (name, cmd) => ({ name, args: { CommandLine: JSON.stringify(cmd), WaitMsBeforeAsync: '"2000"' } });
  if (msg.includes('BG')) {
    const first = step - 1;
    tr({ step_index: first, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: msg });
    const cmd = msg.includes('BGHANG') || msg.includes('BGWAIT') ? 'node qc_render.mjs' : 'npm run build';
    const planner = step++; const bgStep = step++;
    tr({ step_index: planner, type: 'PLANNER_RESPONSE', tool_calls: [call('run_command', cmd)] });
    out({ event: 'step_update', step_update: { conversation_id: conv, step_index: planner, state: 'DONE', step_type: 'agent_response' } });
    out({ event: 'step_update', step_update: { conversation_id: conv, step_index: bgStep, state: 'ACTIVE', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: cmd } } } });
    await new Promise((r) => setTimeout(r, 150));
    tr({ step_index: bgStep, type: 'GENERIC', status: 'RUNNING', content: 'Created At: x\\nTool is running as a background task with task id: ' + conv + '/task-' + bgStep + '\\nTask Description: ' + cmd });
    if (msg.includes('BGHANG')) {
      // The model goes on (one more command), then answers. Nothing reaches the stream.
      const p2 = step++; const t2 = step++; const ans = step++;
      tr({ step_index: p2, type: 'PLANNER_RESPONSE', content: 'deploying', tool_calls: [call('run_command', 'echo deployed')] });
      tr({ step_index: t2, type: 'GENERIC', content: 'Command exited with code 0.\\nOutput: deployed' });
      tr({ step_index: ans, type: 'PLANNER_RESPONSE', content: 'ANS<' + msg + '>' });
      return;
    }
    if (msg.includes('BGWAIT')) {
      // The model says it will wait and ends its response.
      tr({ step_index: step++, type: 'PLANNER_RESPONSE', content: 'ANS<' + msg + '>' });
      return;
    }
    const ans = step++;
    tr({ step_index: ans, type: 'PLANNER_RESPONSE', content: 'ANS<' + msg + '>' });
    await new Promise((r) => setTimeout(r, 400));
    const sys = step++;
    tr({ step_index: sys, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', content: '[Message] content=Task id "' + conv + '/task-' + bgStep + '" finished with result:' });
    // The command ended: the stream lets out everything it held.
    out({ event: 'step_update', step_update: { conversation_id: conv, step_index: bgStep, state: 'DONE', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: cmd }, output: 'built' } } });
    out({ event: 'step_update', step_update: { conversation_id: conv, step_index: ans, state: 'DONE', step_type: 'agent_response', text_delta: 'ANS<' + msg + '>' } });
    out({ event: 'step_update', step_update: { conversation_id: conv, step_index: sys, state: 'DONE', step_type: 'system_message' } });
    out({ event: 'result', result: { conversation_id: conv, status: 'SUCCESS', response: 'ANS<' + msg + '>', usage: { input_tokens: 10, output_tokens: 2 } } });
    busy = false; run();
    return;
  }
  if (msg.includes('FGHANG')) {
    const tool = { name: 'run_command', parameters: { CommandLine: 'sleep 900' } };
    out({ event: 'step_update', step_update: { conversation_id: conv, step_index: step++, state: 'ACTIVE', step_type: 'tool', tool_info: tool } });
    return;
  }
  if (msg.includes('LONG')) {
    // A steered change that takes real work: a tool, then the answer, well past followOnTimeoutMs.
    const tool = { name: 'run_command', parameters: { CommandLine: 'npm run build' } };
    out({ event: 'step_update', step_update: { conversation_id: conv, step_index: step, state: 'ACTIVE', step_type: 'tool', tool_info: tool } });
    await new Promise((r) => setTimeout(r, 2600));
    out({ event: 'step_update', step_update: { conversation_id: conv, step_index: step++, state: 'DONE', step_type: 'tool', tool_info: { ...tool, output: 'built' } } });
  }
  await new Promise((r) => setTimeout(r, msg.includes('QUIET') ? 1500 : msg.includes('SLOW') ? 300 : 20));
  out({ event: 'step_update', step_update: { conversation_id: conv, step_index: step++, state: 'DONE', step_type: 'agent_response', text_delta: 'ANS<' + msg + '>' } });
  out({ event: 'result', result: { conversation_id: conv, status: 'SUCCESS', response: 'ANS<' + msg + '>', usage: { input_tokens: 10, output_tokens: 2 } } });
  busy = false; run();
};
// IGNORED stands for an input agy never takes up.
require('node:readline').createInterface({ input: process.stdin }).on('line', (l) => { const m = JSON.parse(l).message.content; if (m.includes('IGNORED')) return; queue.push(m); run(); });
`;

function setup(t, { config: extra = {}, deps: extraDeps = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fake = path.join(dir, 'agy');
  fs.writeFileSync(fake, `#!${process.execPath}\n${FAKE_AGY}`, { mode: 0o755 });
  const log = path.join(dir, 'log.jsonl');
  const mcpConfig = path.join(dir, 'host-mcp.json');
  fs.writeFileSync(mcpConfig, JSON.stringify({ mcpServers: { openclaw: { type: 'http', url: 'http://127.0.0.1:1/mcp', headers: { Authorization: 'Bearer t0k' } } } }));
  const handles = new Map();
  let activated = false;
  const capability = {
    fingerprint: 'fp-1',
    current: () => handles.get('k'),
    register: (h) => handles.set('k', h),
    // OpenClaw's loopback MCP accepts the session's token only once the live handle is activated.
    activate: (h) => { assert.equal(handles.get('k'), h, 'activate after register'); activated = true; },
    remove: (h) => { if (handles.get('k') === h) handles.delete('k'); },
  };
  const fetchImpl = async (_url, init) => {
    if (!activated) return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32001, message: 'unauthorized' } }), { headers: { 'content-type': 'application/json' } });
    const body = JSON.parse(init.body);
    const result = body.method === 'tools/list' ? { tools: [{ name: 'memory_search', description: `Search memory. ${'Long guidance. '.repeat(40)}`, inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'what to look for' } }, required: ['query'] } }, { name: 'message' }] } : {};
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }), { headers: { 'content-type': 'application/json' } });
  };
  const backend = buildAntigravityCliBackend({ agyBin: fake, agyHome: dir, runRoot: path.join(dir, 'runs'), idleTimeoutMs: 60_000, followOnTimeoutMs: 2_000, ...extra }, { fetchImpl, ...extraDeps });
  const execute = backend.prepareExecution().execute;
  const ctx = (over = {}) => ({
    args: backend.resolveExecutionArgs({ baseArgs: ['--strict-mcp-config', '--mcp-config', mcpConfig, '--disallowedTools', 'mcp__openclaw__message'], thinkingLevel: 'high' }),
    cwd: '/workspace/v', env: { FAKE_LOG: log }, prompt: 'hello', modelId: 'gemini-4-neon', systemPrompt: "You are V, Tianyi's personal agent.\\nRULES",
    liveSession: capability, ...over,
  });
  const run = async (c) => {
    const records = [];
    for await (const r of execute(c)) records.push(r);
    return records;
  };
  const logs = () => fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  return { dir, ctx, run, logs, capability, handles };
}

// What OpenClaw's Claude stream-json parser reads from the yielded records.
const view = (records) => ({
  text: records.filter((r) => r.type === 'stream_event' && r.event.type === 'content_block_delta' && r.event.delta.type === 'text_delta').map((r) => r.event.delta.text),
  results: records.filter((r) => r.type === 'result').map((r) => r.result),
  sessions: records.filter((r) => r.type === 'system' && r.subtype === 'init').map((r) => r.session_id),
});

// The rule core applies to Claude stream-json when the channel shows progress
// (2026.9.1 createCliJsonlStreamingParser, classifyClaudeCommentary): text still
// pending when a tool_use block starts is commentary; text pending when any
// other block starts, at message_stop or at result is reply text (a partial).
// Then the Feishu card on V (monitor.account, vlab91CommentaryRetiresOnFinal):
// for a runtime outside ['codex', 'vlab-worker'] the first reply partial closes
// the process area, and tool lines after it are no longer drawn. `toolLines`
// is how many tool starts the card actually shows.
function classify(records) {
  const commentary = []; const tools = []; const toolResults = []; const partials = []; let pending = ''; let reply = '';
  let closed = false; let toolLines = 0;
  const release = () => { if (pending) { reply += pending; partials.push(reply); closed = true; } pending = ''; };
  for (const r of records) {
    if (r.type === 'stream_event') {
      const e = r.event;
      if (e.type === 'content_block_delta' && e.delta.type === 'text_delta') pending += e.delta.text;
      else if (e.type === 'content_block_start' && e.content_block.type === 'tool_use') {
        if (pending.trim()) commentary.push(pending.trim());
        pending = '';
        tools.push([e.content_block.name, e.content_block.input]);
        if (!closed) toolLines += 1;
      } else if (e.type === 'content_block_start' || e.type === 'message_stop') release();
    } else if (r.type === 'user') toolResults.push(r.message.content.map((c) => [c.tool_use_id, c.is_error]));
    else if (r.type === 'result') release();
  }
  return { commentary, tools, toolResults: toolResults.flat(), partials, reply: reply.trim(), toolLines };
}

test('a turn runs in a live agy with V\'s prompt as the agent and OpenClaw tools over MCP', async (t) => {
  const { ctx, run, logs, handles } = setup(t);
  const records = await run(ctx());
  assert(records.every((r) => typeof r.type === 'string'), 'every record has a host type');
  assert.equal(records.at(-1).type, 'result');
  const v = view(records);
  assert.deepEqual(v.text, ['ANS<hello>']);
  assert.equal(v.sessions[0].startsWith('conv-'), true);
  assert.deepEqual(v.results, ['ANS<hello>']);
  const [start] = logs();
  assert.deepEqual(start.args.slice(0, 4), ['--input-format', 'stream-json', '--output-format', 'stream-json']);
  assert.equal(start.args[start.args.indexOf('--agent') + 1], 'v');
  assert.equal(start.args[start.args.indexOf('--model') + 1], 'gemini-4-neon-high');
  assert.equal(start.args[start.args.indexOf('--add-dir') + 1], '/workspace/v');
  assert(start.args.includes('--dangerously-skip-permissions'));
  assert.match(start.agent, /^---\nname: v\n[\s\S]*---\n\nYou are V, Tianyi's personal agent\./);
  assert.match(start.agent, /\ncommandExecutionPolicy: auto\ntools:\n  - run_command\n/);
  assert.doesNotMatch(start.agent, /call_mcp_tool|schedule|invoke_subagent/);
  const agyMcp = start.mcp.mcpServers.openclaw;
  assert.match(agyMcp.serverUrl, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/u, 'agy talks to the local proxy');
  assert.notEqual(agyMcp.serverUrl, 'http://127.0.0.1:1/mcp');
  assert.doesNotMatch(JSON.stringify(start.mcp), /t0k/u, 'OpenClaw\'s bearer is not written into agy\'s config');
  assert.deepEqual({ ...agyMcp, serverUrl: undefined, headers: undefined }, {
    serverUrl: undefined, headers: undefined, disabledTools: ['message'], tools: { memory_search: { eager: true } }, timeoutSeconds: 3600,
  });
  assert.equal(fs.realpathSync(start.home), fs.realpathSync(path.dirname(path.dirname(start.cwd))), 'agy runs with the configured HOME');
  handles.get('k').close('test');
  await handles.get('k')?.waitForExit();
});

test('the next turn reuses the process and still reports the conversation id', async (t) => {
  const { ctx, run, logs, handles } = setup(t);
  await run(ctx());
  const second = await run(ctx({ prompt: 'again' }));
  assert.equal(logs().length, 1, 'one agy process for both turns');
  const v = view(second);
  assert.equal(v.sessions.length > 0, true, 'a reused process still reports the conversation id');
  assert.deepEqual(v.text, ['ANS<again>']);
  const h = handles.get('k'); h.close('test'); await h.waitForExit();
});

test('a steer during the turn is answered in the same turn', async (t) => {
  const { ctx, run, handles } = setup(t);
  const pending = run(ctx({ prompt: 'SLOW main' }));
  await new Promise((r) => setTimeout(r, 150));
  const h = handles.get('k');
  assert.equal(h.canQueueMessage(), true);
  await h.queueMessage('STEER kiwi');
  const records = await pending;
  const v = view(records);
  assert.deepEqual(v.text, ['ANS<SLOW main>', 'ANS<STEER kiwi>']);
  // Two results in one host turn: core joins them into one reply, as for /vcc.
  assert.deepEqual(v.results, ['ANS<SLOW main>', 'ANS<STEER kiwi>']);
  assert.equal(h.isIdle(), true);
  assert.equal(h.canQueueMessage(), false);
  await assert.rejects(h.queueMessage('late'), /no running turn/);
  h.close('test'); await h.waitForExit();
});

test('a steered change that takes longer than followOnTimeoutMs still runs to its answer', async (t) => {
  // V 2026-12-10 19:12 and 21:47: agy took the steer after its first answer and
  // started the work; a 120 s timer then ended the turn and restarted agy mid-work.
  const { ctx, run, logs, handles } = setup(t);
  const pending = run(ctx({ prompt: 'SLOW main' }));
  await new Promise((r) => setTimeout(r, 150));
  const h = handles.get('k');
  await h.queueMessage('LONG redo the hero image');
  const records = await pending;
  const v = view(records);
  assert.deepEqual(v.results, ['ANS<SLOW main>', 'ANS<LONG redo the hero image>']);
  assert.deepEqual(classify(records).toolResults.map(([, err]) => err), [false], 'the steered work finished');
  assert.equal(h.isIdle(), true);
  const next = await run(ctx({ prompt: 'again' }));
  assert.deepEqual(view(next).results, ['ANS<again>']);
  assert.equal(new Set(logs().map((l) => l.pid)).size, 1, 'agy was not restarted');
  h.close('test'); await h.waitForExit();
});

test('a second steer during the steered agy turn is taken in the same OpenClaw turn', async (t) => {
  const { ctx, run, handles } = setup(t);
  const pending = run(ctx({ prompt: 'SLOW main' }));
  await new Promise((r) => setTimeout(r, 150));
  const h = handles.get('k');
  await h.queueMessage('LONG first change');
  await new Promise((r) => setTimeout(r, 600));
  assert.equal(h.canQueueMessage(), true, 'the steered agy turn is still running');
  await h.queueMessage('STEER second change');
  const records = await pending;
  assert.deepEqual(view(records).results, ['ANS<SLOW main>', 'ANS<LONG first change>', 'ANS<STEER second change>']);
  h.close('test'); await h.waitForExit();
});

test('a steer agy never takes up is named in the reply and agy restarts', async (t) => {
  const { ctx, run, logs, handles } = setup(t);
  const pending = run(ctx({ prompt: 'SLOW main' }));
  await new Promise((r) => setTimeout(r, 150));
  await handles.get('k').queueMessage('IGNORED make it blue');
  const records = await pending;
  const v = view(records);
  assert.equal(v.results[0], 'ANS<SLOW main>');
  assert.equal(v.results.at(-1), '（你在这一轮进行中发的 「IGNORED make it blue」还没来得及处理，请再发一次。）');
  await handles.get('k')?.waitForExit();
  const next = await run(ctx({ prompt: 'after', useResume: true, sessionId: v.sessions[0] }));
  assert.deepEqual(view(next).results, ['ANS<after>']);
  assert.equal(new Set(logs().map((l) => l.pid)).size, 2);
  const h = handles.get('k'); h.close('test'); await h.waitForExit();
});

test('a new process resumes the stored conversation', async (t) => {
  const { ctx, run, logs, handles } = setup(t);
  const records = await run(ctx({ useResume: true, sessionId: 'conv-old' }));
  assert.equal(logs()[0].args[logs()[0].args.indexOf('--conversation') + 1], 'conv-old');
  assert(view(records).sessions.includes('conv-old'));
  const h = handles.get('k'); h.close('test'); await h.waitForExit();
});

test('agy exiting mid-turn fails the turn and removes its run directory', async (t) => {
  const { ctx, run, dir } = setup(t);
  await assert.rejects(run(ctx({ prompt: 'EXIT now' })), /exited during a turn/);
  await new Promise((r) => setTimeout(r, 50));
  const left = fs.readdirSync(path.join(dir, 'runs'), { recursive: true }).map(String);
  assert(!left.some((f) => f.endsWith('mcp_config.json') || f.endsWith('v.md')), `no MCP bearer or prompt left behind: ${left}`);
});

test('a new process for a known conversation reuses its directory, so the prompt cache still matches', async (t) => {
  const { ctx, run, logs, handles, dir } = setup(t);
  const first = await run(ctx());
  const conv = view(first).sessions[0];
  let h = handles.get('k'); h.close('idle'); await h.waitForExit();
  assert(!fs.existsSync(path.join(logs()[0].cwd, '.agents', 'mcp_config.json')), 'bearer removed when the process ends');
  await run(ctx({ useResume: true, sessionId: conv, prompt: 'after idle' }));
  assert.equal(logs()[1].args[logs()[1].args.indexOf('--conversation') + 1], conv);
  assert.equal(logs()[1].cwd, logs()[0].cwd, 'same working directory as the first process');
  h = handles.get('k'); h.close('idle'); await h.waitForExit();
  await run(ctx({ useResume: true, sessionId: 'conv-other-123', prompt: 'another conversation' }));
  assert.notEqual(logs()[2].cwd, logs()[0].cwd, 'another conversation gets its own directory');
  assert.equal(fs.realpathSync(fs.readFileSync(path.join(dir, 'runs', 'index', conv), 'utf8').trim()), logs()[0].cwd);
  h = handles.get('k'); h.close('test'); await h.waitForExit();
});

test('a changed fingerprint (prompt, model, tools) restarts the process', async (t) => {
  const { ctx, run, logs, capability, handles } = setup(t);
  await run(ctx());
  capability.fingerprint = 'fp-2';
  await run(ctx({ prompt: 'after change' }));
  assert.equal(logs().length, 2);
  const h = handles.get('k'); h.close('test'); await h.waitForExit();
});

test('helpers', () => {
  assert.equal(accountModel('gemini-4-neon', 'high'), 'gemini-4-neon-high');
  assert.equal(accountModel('gemini-account/gemini-4-neon', 'max'), 'gemini-4-neon-xhigh');
  assert.equal(accountModel('gemini-4-neon-low', 'high'), 'gemini-4-neon-low');
  assert.equal(accountModel('gemini-4-neon', undefined), 'gemini-4-neon-high');
  assert.deepEqual(readHostArgs(['--image', '/w/a.png', '--effort', 'low', '--image', '/w/b.jpg']), { images: ['/w/a.png', '/w/b.jpg'], disallowed: [], effort: 'low' });
  assert.equal(composePrompt({ prompt: 'q', promptContext: { prependContext: 'ctx' }, images: ['/w/a.png'] }), 'ctx\n\nq\n\n@/w/a.png');
  assert.deepEqual(toAgyMcpConfig({ mcpServers: { s: { command: 'x', args: ['y'] }, junk: {} } }), { mcpServers: { s: { command: 'x', args: ['y'], timeoutSeconds: 3600 } } });
});

// agy 1.5.18 on VLab, 2026-11-28 17:02 CST: "say what you will do, run hostname, run date, answer".
const TOOL_TURN = [
  { event: 'init', conversation_id: 'c' },
  ['user_input', 'DONE'],
  ['agent_response', 'ACTIVE', 'I will run `hostname` first, '], ['agent_response', 'ACTIVE', 'then `date`.'], ['agent_response', 'DONE', '\n'],
  ['tool', 'ACTIVE', { name: 'run_command', parameters: { CommandLine: 'hostname' } }],
  ['tool', 'DONE', { name: 'run_command', parameters: { CommandLine: 'hostname' }, output: 'VM-0-4-ubuntu' }],
  ['agent_response', 'ACTIVE', 'I will now run `date`.'], ['agent_response', 'DONE', '\n'],
  ['tool', 'ACTIVE', { name: 'run_command', parameters: { CommandLine: 'date' } }],
  ['tool', 'DONE', { name: 'run_command', parameters: { CommandLine: 'date' }, output: 'Sat Nov 28' }],
  ['agent_response', 'ACTIVE', 'Hostname: `VM-0-4-ubuntu`, '], ['agent_response', 'ACTIVE', 'Date: `Sat Nov 28`.'], ['agent_response', 'DONE', '\n'],
  { event: 'result', result: { conversation_id: 'c', status: 'SUCCESS', response: 'I will run `hostname` first, then `date`.\nI will now run `date`.\nHostname: `VM-0-4-ubuntu`, Date: `Sat Nov 28`.\n', usage: { input_tokens: 7, output_tokens: 3, thinking_tokens: 2 } } },
];
function agyEvents(list) {
  let index = 0; let last = null;
  return list.map((e) => {
    if (!Array.isArray(e)) return e;
    const [type, state, x] = e;
    if (type !== last || type === 'user_input' || (type === 'tool' && state === 'ACTIVE')) index += 1;
    last = type;
    const step = { conversation_id: 'c', step_index: index, state, step_type: type };
    if (type === 'agent_response') step.text_delta = x;
    if (type === 'tool') { step.tool_name = x.name; step.tool_info = x; }
    return { event: 'step_update', step_update: step };
  });
}

test('agy text before a tool call becomes commentary and the reply is the text after the last tool', () => {
  const tr = createClaudeStreamTranslator();
  const records = agyEvents(TOOL_TURN).flatMap((e) => tr.translate(e));
  assert(records.every((r) => typeof r.type === 'string'));
  const c = classify(records);
  assert.deepEqual(c.commentary, ['I will run `hostname` first, then `date`.', 'I will now run `date`.'], 'the card shows the process');
  assert.deepEqual(c.tools, [['run_command', { CommandLine: 'hostname' }], ['run_command', { CommandLine: 'date' }]]);
  assert.equal(c.toolLines, 2, 'every tool line reaches the card');
  assert.deepEqual(c.toolResults, [['agy-c-3', false], ['agy-c-5', false]]);
  assert.equal(c.reply, 'Hostname: `VM-0-4-ubuntu`, Date: `Sat Nov 28`.');
  const result = records.at(-1);
  assert.equal(result.result, 'Hostname: `VM-0-4-ubuntu`, Date: `Sat Nov 28`.', 'not agy\'s response, which repeats the commentary');
  assert.deepEqual(result.usage, { input_tokens: 7, output_tokens: 5, cache_read_input_tokens: 0 });
  assert.equal(records.filter((r) => r.type === 'stream_event' && r.event.type === 'message_start').length, 3, 'one message per model call, as Claude Code reports');
});

// V 2026-12-04 02:45 CST, Tianyi's DM: one opening sentence, then 15 tools with no
// text between them, then the answer. With every piece released as reply text the
// card showed that sentence and nothing else for 5 minutes.
test('an opening sentence does not hide the tools that follow it', () => {
  const tools = Array.from({ length: 15 }, (_, i) => [
    ['tool', 'ACTIVE', { name: i % 2 ? 'run_command' : 'mcp_openclaw_memory_search', parameters: { i } }],
    ['tool', 'DONE', { name: i % 2 ? 'run_command' : 'mcp_openclaw_memory_search', parameters: { i }, output: 'ok' }],
  ]).flat();
  const turn = [
    { event: 'init', conversation_id: 'c' },
    ['user_input', 'DONE'],
    ['agent_response', 'ACTIVE', '我先看一下星擎 release '], ['agent_response', 'ACTIVE', '和 CLI 的变化。'], ['agent_response', 'DONE', '\n'],
    ...tools,
    ['agent_response', 'ACTIVE', '报告在这里。'], ['agent_response', 'DONE', '\n'],
    { event: 'result', result: { conversation_id: 'c', status: 'SUCCESS', usage: {} } },
  ];
  const tr = createClaudeStreamTranslator();
  const c = classify(agyEvents(turn).flatMap((e) => tr.translate(e)));
  assert.deepEqual(c.commentary, ['我先看一下星擎 release 和 CLI 的变化。']);
  assert.equal(c.toolLines, 15, 'the card keeps drawing tool lines until the answer');
  assert.deepEqual(c.partials, ['报告在这里。\n'], 'only the answer is reply text');
});

test('a tool step that fails, and a failed result', () => {
  const tr = createClaudeStreamTranslator();
  const records = [
    { event: 'init', conversation_id: 'c' },
    { event: 'step_update', step_update: { conversation_id: 'c', step_index: 4, state: 'ERROR', step_type: 'tool', tool_info: { name: 'mcp_openclaw_memory_search', error: { type: 'TOOL_ERROR', message: 'index metadata is missing' } } } },
    { event: 'result', result: { conversation_id: 'c', status: 'ERROR', error: 'quota' } },
  ].flatMap((e) => tr.translate(e));
  const toolResult = records.find((r) => r.type === 'user').message.content[0];
  assert.deepEqual([toolResult.is_error, toolResult.content], [true, 'index metadata is missing'], 'a tool step that ends in ERROR still closes the tool');
  const failed = records.at(-1);
  assert.equal(failed.is_error, true);
  assert.match(failed.errors[0], /error: quota/);
});

test('the backend is parsed as Claude stream-json', () => {
  const backend = buildAntigravityCliBackend({});
  assert.equal(backend.config.jsonlDialect, 'claude-stream-json');
  assert.equal(backend.parseJsonlEvent, undefined, 'no custom parser: core\'s Claude parser classifies commentary');
  assert.deepEqual(backend.config.sessionIdFields, ['session_id']);
});

test('a long silent step stays alive only while agy is still receiving its model stream', async (t) => {
  const liveness = { sampleMs: 50, quietMs: 300, everyMs: 300, recentMs: 200, minBytes: 1024, maxQuietMs: 60_000 };
  const status = (records) => records.filter((r) => r.type === 'system' && r.subtype === 'status');
  let bytes = 0;
  const receiving = setup(t, { config: { liveness }, deps: { readRchar: () => (bytes += 3000) } });
  const alive = await receiving.run(receiving.ctx({ prompt: 'QUIET deck' }));
  assert(status(alive).length >= 2, `keepalive records while generating (${status(alive).length})`);
  assert.equal(status(alive)[0].status, 'agy_generating');
  assert.equal(alive.at(-1).type, 'result');
  assert.deepEqual(view(alive).results, ['ANS<QUIET deck>']);
  const h1 = receiving.handles.get('k'); h1.close('test'); await h1.waitForExit();

  const stalled = setup(t, { config: { liveness }, deps: { readRchar: () => 5_000_000 } });
  const quiet = await stalled.run(stalled.ctx({ prompt: 'QUIET stuck' }));
  assert.equal(status(quiet).length, 0, 'no incoming bytes: no keepalive, so the host watchdog still applies');
  const h2 = stalled.handles.get('k'); h2.close('test'); await h2.waitForExit();
});

test('a long tool step (a silent command, a credential card waiting for a human) keeps the turn alive', async (t) => {
  const liveness = { sampleMs: 50, quietMs: 300, everyMs: 300, recentMs: 200, minBytes: 1024, maxQuietMs: 60_000, toolMaxQuietMs: 60_000 };
  const status = (records) => records.filter((r) => r.type === 'system' && r.subtype === 'status');
  // No incoming bytes (or no /proc at all): only the running tool step keeps it alive.
  const s = setup(t, { config: { liveness }, deps: { readRchar: () => null } });
  const records = await s.run(s.ctx({ prompt: 'TOOLWAIT x' }));
  assert(status(records).length >= 2, `keepalive records while the tool runs (${status(records).length})`);
  assert(status(records).every((r) => r.status === 'agy_tool_running'));
  assert.equal(records.at(-1).type, 'result');
  const h = s.handles.get('k'); h.close('test'); await h.waitForExit();

  const capped = setup(t, { config: { liveness: { ...liveness, toolMaxQuietMs: 400 } }, deps: { readRchar: () => null } });
  const none = await capped.run(capped.ctx({ prompt: 'TOOLWAIT y' }));
  assert(status(none).length <= 1, 'past toolMaxQuietMs the host watchdog applies again');
  const h2 = capped.handles.get('k'); h2.close('test'); await h2.waitForExit();
});

test('past the declaration budget a tool is shortened, its manual written, and the prompt says where manuals are', async (t) => {
  const { ctx, run, logs, handles } = setup(t, { config: { toolBudget: { totalChars: 10 } } });
  await run(ctx({ env: { FAKE_LOG: ctx().env.FAKE_LOG, HOME: '/home/gw' }, systemPrompt: 'Skills at ~/makaron/skills.' }));
  const [start] = logs();

  assert.match(start.agent, /\[manual: FILE\]/u, 'the prompt names the manual directory');
  const dir = /read (\S+)\/FILE with view_file/u.exec(start.agent)[1];
  assert(fs.readFileSync(path.join(dir, 'openclaw__memory_search.md'), 'utf8').includes('what to look for'), 'the manual has the full schema');
  assert.match(start.agent, /Skills at \/home\/gw\/makaron\/skills\./u, '~ is the Gateway user\'s home');
  assert(start.bashEnv && fs.readFileSync(start.bashEnv, 'utf8').includes("export HOME='/home/gw'"), 'commands get HOME back');
  assert(Number(start.shlvl) >= 1);
  assert(!start.home.endsWith('/gw'), 'agy itself still runs in its own HOME');

  const h = handles.get('k'); h.close('test'); await h.waitForExit();
});

test('mcpTools limits which OpenClaw tools are declared to the model', async (t) => {
  const { ctx, run, logs, handles } = setup(t, { config: { mcpTools: ['memory_search'] } });
  await run(ctx());
  assert.deepEqual(logs()[0].mcp.mcpServers.openclaw.tools, { memory_search: { eager: true } });
  const h = handles.get('k'); h.close('test'); await h.waitForExit();
});

const bgConfig = (background) => ({ config: { liveness: { sampleMs: 50 }, background: { peekAfterMs: 50, ...background } }, deps: { readRchar: () => null } });

test('a background command that ends in time: the held-back steps come once, from the transcript, and the reply is unchanged', async (t) => {
  const s = setup(t, bgConfig({ settleMs: 5_000 }));
  const records = await s.run(s.ctx({ prompt: 'BG build' }));
  const c = classify(records);
  assert.deepEqual(c.tools.map(([name]) => name), ['run_command']);
  assert.deepEqual(c.toolResults.map(([, err]) => err), [false], 'closed once, when the command ended');
  assert.equal(view(records).text.join(''), 'ANS<BG build>', 'the stream\'s late copy of the answer is dropped');
  assert.deepEqual(view(records).results, ['ANS<BG build>']);
  const bg = records.filter((r) => r.type === 'system' && r.subtype === 'background_tasks_changed').map((r) => r.tasks.map((x) => x.description));
  assert.deepEqual(bg, [['npm run build'], []]);
  const h = s.handles.get('k'); h.close('test'); await h.waitForExit();
});

test('the model went on and answered while a background command hangs: the answer comes after settleMs with a note, agy restarts', async (t) => {
  const s = setup(t, bgConfig({ settleMs: 300, waitMs: 60_000 }));
  const started = Date.now();
  const records = await s.run(s.ctx({ prompt: 'BGHANG deploy' }));
  assert(Date.now() - started < 5_000, 'settleMs, not waitMs: the model was done with the command');
  const c = classify(records);
  assert.deepEqual(c.tools.map(([, input]) => input.CommandLine), ['node qc_render.mjs', 'echo deployed'], 'steps the stream held back reach OpenClaw as tool calls');
  assert.deepEqual(c.toolResults.map(([id, err]) => [id.split('-').at(-1), err]), [['4', false], ['2', true]]);
  assert.deepEqual(c.commentary, ['deploying']);
  const [reply] = view(records).results;
  assert.match(reply, /^ANS<BGHANG deploy>\n\n（这一轮结束时，后台命令 `node qc_render\.mjs`（已运行 \d+ 秒）还没有结束，已把它停止。/u);
  assert.equal(records.at(-1).type, 'result');
  assert.equal(records.at(-1).is_error, false);
  await s.handles.get('k').waitForExit();
  const next = await s.run(s.ctx({ prompt: 'after', useResume: true, sessionId: view(records).sessions[0] }));
  assert.deepEqual(view(next).results, ['ANS<after>']);
  assert.equal(new Set(s.logs().map((l) => l.pid)).size, 2, 'the next turn resumes on a new process');
  const h = s.handles.get('k'); h.close('test'); await h.waitForExit();
});

test('a steer behind a hung background command is named in the reply when the runtime ends the turn', async (t) => {
  // agy takes a queued input only after the turn's background tasks end; the runtime
  // stops a forgotten one by restarting agy, and the queued steer goes with it.
  const s = setup(t, bgConfig({ settleMs: 300, waitMs: 60_000 }));
  const pending = s.run(s.ctx({ prompt: 'BGHANG deploy' }));
  await new Promise((r) => setTimeout(r, 100));
  await s.handles.get('k').queueMessage('STEER also report progress');
  const records = await pending;
  const [reply] = view(records).results;
  assert.match(reply, /^ANS<BGHANG deploy>\n\n（这一轮结束时，后台命令 `node qc_render\.mjs`[^\n]*\n（你在这一轮进行中发的 「STEER also report progress」还没来得及处理，请再发一次。）$/u);
  await s.handles.get('k').waitForExit();
});

test('the model said it would wait for its background command: the turn waits up to waitMs, then answers with a note', async (t) => {
  const s = setup(t, bgConfig({ settleMs: 50, waitMs: 700 }));
  const started = Date.now();
  const records = await s.run(s.ctx({ prompt: 'BGWAIT render' }));
  assert(Date.now() - started >= 600, 'waits for the command, not settleMs');
  assert.match(view(records).results[0], /^ANS<BGWAIT render>\n\n（这一轮结束时，后台命令 `node qc_render\.mjs`/u);
  await s.handles.get('k').waitForExit();
});

test('a foreground command past its limit ends the turn with its name and how long it ran', async (t) => {
  const s = setup(t, bgConfig({ foregroundToolLimitMs: 400 }));
  const records = await s.run(s.ctx({ prompt: 'FGHANG x' }));
  assert.match(view(records).results[0], /^（命令 `sleep 900`（已运行 \d+ 秒）一直没有结束，我把它停止了/u);
  assert.deepEqual(classify(records).toolResults.map(([, err]) => err), [true]);
  await s.handles.get('k').waitForExit();
});

test('background helpers', () => {
  const step = (state, output) => ({ step_type: 'tool', state, tool_info: { name: 'run_command', parameters: { CommandLine: '"cd /a && node qc.mjs"' }, output } });
  assert.equal(backgroundTaskOf(step('RUNNING', 'Created At: x\nTool is running as a background task with task id: c1/task-82\nTask Description: y')), 'c1/task-82');
  assert.equal(backgroundTaskOf(step('DONE', 'Tool is running as a background task with task id: c1/task-82')), undefined);
  assert.equal(backgroundTaskOf(step('ACTIVE', '')), undefined);
  assert.equal(describeToolStep(step('RUNNING', '')), 'cd /a && node qc.mjs');
  assert.equal(describeToolStep({ tool_info: { name: 'read_file', parameters: { Path: '/x' } } }), 'read_file');
  assert.equal(describeToolStep({ tool_info: { parameters: { CommandLine: `echo ${'x'.repeat(200)}` } } }).length, 120);
  assert.equal(formatDuration(4_200), '4 秒');
  assert.equal(formatDuration(372_000), '6 分 12 秒');
  assert.equal(formatDuration(840_000), '14 分钟');
  assert.equal(earlyEndNote('background', [{ command: 'a', startedAt: 0 }, { command: 'b', startedAt: 60_000 }], 120_000),
    '（这一轮结束时，后台命令 `a`（已运行 2 分钟）、`b`（已运行 1 分钟）还没有结束，已把它停止。需要它的结果可以再让我跑一次并等它结束。）');
  // pid 10 (agy) -> 11 (bash -c) -> 12 (sleep); 13 is someone else's.
  assert.deepEqual(listDescendants(10, () => [[11, 10], [12, 11], [13, 1], [14, 10]]), [11, 12, 14]);
  assert.deepEqual(listDescendants(10, () => []), []);
  // The V incident's shape (steps 80-82): one planner row with two calls, the second backgrounded.
  const st = { from: 80, seen: new Set([80, 81]), replayed: new Set(), background: new Map(), pendingCalls: [] };
  const rows = [
    { step_index: 79, type: 'SYSTEM_MESSAGE', content: 'older' },
    { step_index: 80, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'read_file', args: { Path: '"/a.webp"' } }, { name: 'run_command', args: { CommandLine: '"npm run build && node qc.mjs"', WaitMsBeforeAsync: '"10000"' } }] },
    { step_index: 81, type: 'GENERIC', status: 'DONE', content: 'Showing binary file' },
    { step_index: 82, type: 'GENERIC', status: 'RUNNING', content: 'Tool is running as a background task with task id: c/task-82\nTask Description: npm run build' },
    { step_index: 83, type: 'PLANNER_RESPONSE', content: 'Fixing the shader.', tool_calls: [{ name: 'edit_file', args: { Path: '"/s.ts"' } }] },
    { step_index: 84, type: 'GENERIC', status: 'ERROR', content: 'no match' },
  ];
  const steps = transcriptSteps(rows, st);
  assert.deepEqual(steps.map((x) => [x.step_index, x.step_type, x.state, x.tool_info?.name]), [
    [82, 'tool', 'RUNNING', 'run_command'], [83, 'agent_response', 'DONE', undefined], [84, 'tool', 'ERROR', 'edit_file']]);
  assert.equal(steps[0].tool_info.parameters.CommandLine, 'npm run build && node qc.mjs');
  assert.equal(steps[1].text_delta, 'Fixing the shader.');
  assert.equal(steps[1].calls_tools, true, 'a response with tool calls is not the answer');
  st.background.set(82, { taskId: 'c/task-82', name: 'run_command', parameters: {} });
  assert.deepEqual(transcriptSteps([{ step_index: 90, type: 'SYSTEM_MESSAGE', source: 'SYSTEM', content: 'content=Task id "c/task-82" finished with result:' }], st).map((x) => [x.step_index, x.state]), [[82, 'DONE']]);
  assert.match(agentFile('PROMPT'), /PROMPT\n\n## Long commands on this harness\n.*command_status.*stopped about 30 seconds later/su);
});

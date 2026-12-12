import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildAntigravityCliBackend } from '../apps/v-antigravity/plugin/backend.js';
import { selectCatchUp, renderCatchUp, buildCatchUp, messageText } from '../apps/v-antigravity/plugin/history.js';
import { accountModel, readHostArgs, toAgyMcpConfig, composePrompt, createClaudeStreamTranslator, agentFile, describeToolCall, earlyEndNote, formatDuration, listDescendants, guardSlashCommand, answerAgentRequest } from '../apps/v-antigravity/plugin/runtime.js';

// A stand-in for `agy acp` that behaves like agy 1.5.18 did on VLab
// (2026-12-11): initialize, session/new|resume, set_model; per prompt a
// usage_update (used 0), then the model's work. Every model response ends with
// a usage_update, and a tool call it makes follows at once. A prompt that
// arrives while one runs makes agy return the running prompt with end_turn and
// hand the new text to the model at its next step (the mailbox); the work goes
// on under the newest prompt. A command still in progress when the model
// responds again has been handed back to it as a background task, and agy
// returns the prompt only when that task ends.
const FAKE_AGY = `
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.writeFileSync(process.env.FAKE_LOG, JSON.stringify({ args, cwd: process.cwd(), home: process.env.HOME, bashEnv: process.env.BASH_ENV, shlvl: process.env.SHLVL,
  agent: fs.existsSync('.agents/agents/v.md') ? fs.readFileSync('.agents/agents/v.md', 'utf8') : null,
  mcp: fs.existsSync('.agents/mcp_config.json') ? JSON.parse(fs.readFileSync('.agents/mcp_config.json', 'utf8')) : null, pid: process.pid }) + '\\n', { flag: 'a' });
const rpcLog = (o) => fs.appendFileSync(process.env.FAKE_LOG + '.rpc', JSON.stringify({ pid: process.pid, ...o }) + '\\n');
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let sid; let current; let busy = false; let used = 100; let n = 0;
const mailbox = [];
const update = (u) => out({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: u } });
const usage = () => update({ sessionUpdate: 'usage_update', used: used += 50, size: 1048576 });
const say = (t) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: t } });
const think = (t) => update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: t } });
const toolStart = (name, input) => { const id = 'call_' + (++n); usage(); update({ sessionUpdate: 'tool_call', toolCallId: id, name, rawInput: input, status: 'in_progress' }); return id; };
const toolEnd = (id, name, input, output) => update({ sessionUpdate: 'tool_call_update', toolCallId: id, name, rawInput: input, status: 'completed', rawOutput: { output } });
const run = async (name, cmd, ms, output) => { const input = { CommandLine: cmd }; const id = toolStart(name, input); await sleep(ms); toolEnd(id, name, input, output); };
const forever = () => new Promise(() => {});
// The model reads the mailbox at its next step.
const takeSteers = async () => { while (mailbox.length) { const m = mailbox.shift(); think('a new message arrived'); await work(m); } };
async function work(msg) {
  if (msg.includes('EXIT')) process.exit(3);
  if (msg.includes('TOOLWAIT')) await run('run_command', 'sleep 200', 1500, '');
  if (msg.includes('LONG')) await run('run_command', 'npm run build', 2600, 'built');
  if (msg.includes('STEERABLE')) {
    // A foreground command the model waits for; a steer hands it back as a background task.
    const input = { CommandLine: 'sleep 25' }; const id = toolStart('run_command', input);
    const started = Date.now();
    while (!mailbox.length && Date.now() - started < 2000) await sleep(20);
    const steered = mailbox.length > 0;
    if (steered) { think('the user added something'); await run('run_command', 'echo STEERED', 20, 'STEERED'); mailbox.length = 0; }
    await sleep(Math.max(0, 2000 - (Date.now() - started)));
    toolEnd(id, 'run_command', input, 'PHASE1');
    say('ANS<' + msg + '>' + (steered ? ' KIWI' : '')); usage();
    return;
  }
  if (msg.includes('BG')) {
    const cmd = msg.includes('BGHANG') || msg.includes('BGWAIT') || msg.includes('BGDEAF') ? 'node qc_render.mjs' : 'npm run build';
    const input = { CommandLine: cmd, WaitMsBeforeAsync: 2000 }; const bg = toolStart('run_command', input);
    await sleep(150);
    if (msg.includes('BGHANG') || msg.includes('BGDEAF')) {
      say('deploying'); await run('run_command', 'echo deployed', 20, 'deployed');
      say('ANS<' + msg + '>'); usage();
      // Waits for the background command, which never ends; a steer still reaches the model.
      for (;;) { await sleep(30); if (!msg.includes('BGDEAF')) await takeSteers(); }
    }
    say('ANS<' + msg + '>'); usage();
    if (msg.includes('BGWAIT')) await forever();
    await sleep(400);
    toolEnd(bg, 'run_command', input, 'built');
    return;
  }
  if (msg.includes('FGHANG')) { toolStart('run_command', { CommandLine: 'sleep 900' }); await forever(); }
  await sleep(msg.includes('QUIET') ? 1500 : msg.includes('SLOW') ? 300 : 20);
  say('ANS<' + msg + '>'); usage();
}
const reply = (id, result) => out({ jsonrpc: '2.0', id, result });
require('node:readline').createInterface({ input: process.stdin }).on('line', async (l) => {
  const m = JSON.parse(l);
  rpcLog({ method: m.method, params: m.params });
  if (m.method === 'initialize') return reply(m.id, { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } } });
  if (m.method === 'session/new') { sid = 'conv-' + process.pid; return reply(m.id, { sessionId: sid, models: { currentModelId: 'gemini-4-neon-low' } }); }
  if (m.method === 'session/resume') {
    if (m.params.sessionId.includes('missing')) return out({ jsonrpc: '2.0', id: m.id, error: { code: -32603, message: 'conversation not found' } });
    sid = m.params.sessionId; return reply(m.id, { models: { currentModelId: 'gemini-4-neon-low' } });
  }
  if (m.method === 'session/set_model') return reply(m.id, {});
  if (m.method !== 'session/prompt') return;
  const text = m.params.prompt[0].text;
  if (busy) {
    // A prompt while one runs: the running prompt returns now, the text waits for the model's next step.
    reply(current, { stopReason: 'end_turn', usage: { inputTokens: 1, outputTokens: 1 } });
    current = m.id; mailbox.push(text);
    return;
  }
  busy = true; current = m.id;
  update({ sessionUpdate: 'usage_update', used: 0, size: 1048576 });
  await work(text);
  await takeSteers();
  busy = false;
  reply(current, { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 2, cachedReadTokens: 5, thoughtTokens: 1 } });
});
`;

function setup(t, { config: extra = {}, deps: extraDeps = {}, history } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fake = path.join(dir, 'agy');
  fs.writeFileSync(fake, `#!${process.execPath}\n${FAKE_AGY}`, { mode: 0o755 });
  const log = path.join(dir, 'log.jsonl');
  const mcpConfig = path.join(dir, 'host-mcp.json');
  fs.writeFileSync(mcpConfig, JSON.stringify({ mcpServers: { openclaw: { type: 'http', url: 'http://127.0.0.1:1/mcp', headers: { Authorization: 'Bearer t0k' } } } }));
  const handles = new Map();
  const historyCalls = [];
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
    // OpenClaw's sessions_history over the loopback MCP: the session's tail, oldest first.
    if (body.method === 'tools/call' && body.params?.name === 'sessions_history') {
      historyCalls.push(body.params.arguments);
      const all = typeof history === 'function' ? history() : history ?? [];
      const messages = all.slice(-body.params.arguments.limit);
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: JSON.stringify({ sessionKey: 'agent:makaron:explicit:t', messages }) }] } }), { headers: { 'content-type': 'application/json' } });
    }
    const result = body.method === 'tools/list' ? { tools: [{ name: 'memory_search', description: `Search memory. ${'Long guidance. '.repeat(40)}`, inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'what to look for' } }, required: ['query'] } }, { name: 'message' }] } : {};
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }), { headers: { 'content-type': 'application/json' } });
  };
  const backend = buildAntigravityCliBackend({ agyBin: fake, agyHome: dir, runRoot: path.join(dir, 'runs'), idleTimeoutMs: 60_000, ...extra }, { fetchImpl, ...extraDeps });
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
  const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const logs = () => read(log);
  const rpcs = () => read(`${log}.rpc`);
  return { dir, ctx, run, logs, rpcs, capability, handles, historyCalls };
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

test('a turn runs in a live agy acp with V\'s prompt as the agent and OpenClaw tools over MCP', async (t) => {
  const { ctx, run, logs, rpcs, handles } = setup(t);
  const records = await run(ctx());
  assert(records.every((r) => typeof r.type === 'string'), 'every record has a host type');
  assert.equal(records.at(-1).type, 'result');
  const v = view(records);
  assert.deepEqual(v.text, ['ANS<hello>']);
  assert.equal(v.sessions[0].startsWith('conv-'), true);
  assert.deepEqual(v.results, ['ANS<hello>']);
  assert.deepEqual(records.at(-1).usage, { input_tokens: 10, output_tokens: 3, cache_read_input_tokens: 5 });
  const [start] = logs();
  assert.deepEqual(start.args, ['acp', '--agent', 'v', '--dangerously-skip-permissions', '--add-dir', '/workspace/v']);
  assert.match(start.agent, /^---\nname: v\n[\s\S]*---\n\nYou are V, Tianyi's personal agent\./);
  assert.match(start.agent, /\ncommandExecutionPolicy: auto\ntools:\n  - run_command\n/);
  assert.doesNotMatch(start.agent, /call_mcp_tool|schedule|invoke_subagent/);
  const agyMcp = start.mcp.mcpServers.openclaw;
  assert.match(agyMcp.serverUrl, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/u, 'agy talks to the local proxy');
  assert.doesNotMatch(JSON.stringify(start.mcp), /t0k/u, 'OpenClaw\'s bearer is not written into agy\'s config');
  assert.deepEqual({ ...agyMcp, serverUrl: undefined, headers: undefined }, {
    serverUrl: undefined, headers: undefined, disabledTools: ['message'], tools: { memory_search: { eager: true } }, timeoutSeconds: 3600,
  });
  assert.equal(fs.realpathSync(start.home), fs.realpathSync(path.dirname(path.dirname(start.cwd))), 'agy runs with the configured HOME');
  const calls = rpcs();
  assert.deepEqual(calls.map((c) => c.method), ['initialize', 'session/new', 'session/set_model', 'session/prompt']);
  const created = calls[1].params;
  assert.equal(fs.realpathSync(created.cwd), fs.realpathSync(start.cwd), 'the session runs in the run directory');
  // The same server, by name, in session/new: agy connects it before the first prompt and takes eager/disabledTools from the file.
  assert.deepEqual(created.mcpServers.map((s) => [s.type, s.name, s.url]), [['http', 'openclaw', agyMcp.serverUrl]]);
  assert.deepEqual(created.mcpServers[0].headers.map((h) => h.name), ['Authorization']);
  assert.doesNotMatch(JSON.stringify(created), /t0k/u, 'the proxy token, not OpenClaw\'s bearer');
  assert.deepEqual(calls[2].params, { sessionId: v.sessions[0], modelId: 'gemini-4-neon-high' });
  assert.deepEqual(calls[3].params, { sessionId: v.sessions[0], prompt: [{ type: 'text', text: 'hello' }] });
  handles.get('k').close('test');
  await handles.get('k')?.waitForExit();
});

test('the next turn reuses the process and still reports the conversation id', async (t) => {
  const { ctx, run, logs, rpcs, handles } = setup(t);
  await run(ctx());
  const second = await run(ctx({ prompt: 'again' }));
  assert.equal(logs().length, 1, 'one agy process for both turns');
  assert.deepEqual(rpcs().map((c) => c.method).slice(-2), ['session/prompt', 'session/prompt'], 'no second session setup');
  const v = view(second);
  assert.equal(v.sessions.length > 0, true, 'a reused process still reports the conversation id');
  assert.deepEqual(v.text, ['ANS<again>']);
  const h = handles.get('k'); h.close('test'); await h.waitForExit();
});

test('a steer during the turn is answered in the same turn', async (t) => {
  const { ctx, run, rpcs, handles } = setup(t);
  const pending = run(ctx({ prompt: 'SLOW main' }));
  await new Promise((r) => setTimeout(r, 150));
  const h = handles.get('k');
  assert.equal(h.canQueueMessage(), true);
  await h.queueMessage('STEER kiwi');
  const records = await pending;
  const v = view(records);
  assert.deepEqual(v.text, ['ANS<SLOW main>', 'ANS<STEER kiwi>']);
  // The answer before the steer is a result of its own, as under stream-json: core joins them into one reply.
  assert.deepEqual(v.results, ['ANS<SLOW main>', 'ANS<STEER kiwi>']);
  assert.deepEqual(rpcs().filter((c) => c.method === 'session/prompt').map((c) => c.params.prompt[0].text), ['SLOW main', 'STEER kiwi'], 'the steer is a session/prompt');
  assert.equal(h.isIdle(), true);
  assert.equal(h.canQueueMessage(), false);
  await assert.rejects(h.queueMessage('late'), /no running turn/);
  h.close('test'); await h.waitForExit();
});

test('a steer while a long command runs reaches the model before the command ends, and the turn waits for the last prompt', async (t) => {
  // VLab 2026-12-11, agy acp: a steer sent 10 s into `sleep 25` was answered at 19 s, before the command ended.
  const { ctx, run, handles } = setup(t);
  const pending = run(ctx({ prompt: 'STEERABLE main' }));
  await new Promise((r) => setTimeout(r, 300));
  const h = handles.get('k');
  await h.queueMessage('also run echo STEERED and say KIWI');
  const records = await pending;
  const c = classify(records);
  assert.deepEqual(c.tools.map(([, input]) => input.CommandLine), ['sleep 25', 'echo STEERED'], 'the steered command ran while sleep 25 was still running');
  const ends = records.filter((r) => r.type === 'user').map((r) => r.message.content[0].content);
  assert.deepEqual(ends, ['STEERED', 'PHASE1'], 'echo STEERED ended before sleep 25 did');
  const bg = records.filter((r) => r.type === 'system' && r.subtype === 'background_tasks_changed').map((r) => r.tasks.map((x) => x.description));
  assert.deepEqual(bg, [['sleep 25'], []], 'agy handed the waited-for command back to the model as a background task');
  assert.deepEqual(view(records).results, ['ANS<STEERABLE main> KIWI']);
  assert.equal(h.isIdle(), true);
  h.close('test'); await h.waitForExit();
});

test('a steered change that takes long still runs to its answer on the same process', async (t) => {
  // V 2026-12-10 19:12 and 21:47: under stream-json a 120 s timer ended steered work midway and restarted agy.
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

test('a second steer during the steered work is taken in the same OpenClaw turn', async (t) => {
  const { ctx, run, handles } = setup(t);
  const pending = run(ctx({ prompt: 'SLOW main' }));
  await new Promise((r) => setTimeout(r, 150));
  const h = handles.get('k');
  await h.queueMessage('LONG first change');
  await new Promise((r) => setTimeout(r, 600));
  assert.equal(h.canQueueMessage(), true, 'the steered work is still running');
  await h.queueMessage('STEER second change');
  const records = await pending;
  assert.deepEqual(view(records).results, ['ANS<SLOW main>', 'ANS<LONG first change>', 'ANS<STEER second change>']);
  h.close('test'); await h.waitForExit();
});

test('a new process resumes the stored conversation', async (t) => {
  const { ctx, run, rpcs, handles } = setup(t);
  const records = await run(ctx({ useResume: true, sessionId: 'conv-old' }));
  const resume = rpcs().find((c) => c.method === 'session/resume');
  assert.equal(resume.params.sessionId, 'conv-old');
  assert.equal(resume.params.mcpServers[0].name, 'openclaw', 'the MCP server is named on resume too');
  assert(!rpcs().some((c) => c.method === 'session/new'));
  assert(view(records).sessions.includes('conv-old'));
  assert.deepEqual(view(records).results, ['ANS<hello>']);
  const h = handles.get('k'); h.close('test'); await h.waitForExit();
});

test('a conversation agy cannot resume becomes a new one instead of failing every turn', async (t) => {
  const { ctx, run, rpcs, handles } = setup(t);
  const records = await run(ctx({ useResume: true, sessionId: 'conv-missing-1' }));
  assert.deepEqual(rpcs().map((c) => c.method).slice(0, 3), ['initialize', 'session/resume', 'session/new']);
  assert(view(records).sessions[0].startsWith('conv-') && !view(records).sessions.includes('conv-missing-1'), 'the host learns the new id');
  assert.deepEqual(view(records).results, ['ANS<hello>']);
  const h = handles.get('k'); h.close('test'); await h.waitForExit();
});

test('a prompt that starts with a slash is not run as an agy slash command', async (t) => {
  const { ctx, run, rpcs, handles } = setup(t);
  await run(ctx({ prompt: '/goal ship it' }));
  assert.equal(rpcs().find((c) => c.method === 'session/prompt').params.prompt[0].text, '​/goal ship it');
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
  const { ctx, run, logs, rpcs, handles, dir } = setup(t);
  const first = await run(ctx());
  const conv = view(first).sessions[0];
  let h = handles.get('k'); h.close('idle'); await h.waitForExit();
  assert(!fs.existsSync(path.join(logs()[0].cwd, '.agents', 'mcp_config.json')), 'bearer removed when the process ends');
  await run(ctx({ useResume: true, sessionId: conv, prompt: 'after idle' }));
  assert.equal(rpcs().filter((c) => c.method === 'session/resume').at(-1).params.sessionId, conv);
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
  assert.equal(guardSlashCommand('hello /x'), 'hello /x');
  assert.equal(guardSlashCommand('  /compact'), '​  /compact');
  assert.deepEqual(answerAgentRequest({ method: 'session/request_permission', params: { options: [{ optionId: 'r', kind: 'reject_once' }, { optionId: 'a', kind: 'allow_once' }] } }), { result: { outcome: { outcome: 'selected', optionId: 'a' } } });
  assert.equal(answerAgentRequest({ method: 'fs/read_text_file' }).error.code, -32601);
});

// The ACP shape of agy 1.5.18 on VLab, 2026-12-11: "say what you will do, run hostname, run date, answer".
const u = {
  think: (text) => ({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text } }),
  say: (text) => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }),
  usage: (used) => ({ sessionUpdate: 'usage_update', used, size: 1048576 }),
  start: (id, name, rawInput) => ({ sessionUpdate: 'tool_call', toolCallId: id, name, rawInput, status: 'in_progress', kind: 'execute' }),
  end: (id, name, rawInput, output) => ({ sessionUpdate: 'tool_call_update', toolCallId: id, name, rawInput, status: 'completed', rawOutput: { output, exit_code: 0 } }),
};
const TOOL_TURN = [
  u.usage(0), u.think('Plan.'), u.say('I will run `hostname` first, '), u.say('then `date`.'), u.usage(3000),
  u.start('call_1', 'run_command', { CommandLine: 'hostname' }), u.end('call_1', 'run_command', { CommandLine: 'hostname' }, 'VM-0-4-ubuntu'),
  u.think('Next.'), u.say('I will now run `date`.'), u.usage(3100),
  u.start('call_2', 'run_command', { CommandLine: 'date' }), u.end('call_2', 'run_command', { CommandLine: 'date' }, 'Sat Nov 28'),
  u.say('Hostname: `VM-0-4-ubuntu`, '), u.say('Date: `Sat Nov 28`.'), u.usage(3200),
];

test('agy text before a tool call becomes commentary and the reply is the text after the last tool', () => {
  const tr = createClaudeStreamTranslator();
  const records = [...tr.init('c'), ...TOOL_TURN.flatMap((e) => tr.translate(e)), ...tr.finish({ stopReason: 'end_turn', usage: { inputTokens: 7, outputTokens: 3, thoughtTokens: 2 } })];
  assert(records.every((r) => typeof r.type === 'string'));
  const c = classify(records);
  assert.deepEqual(c.commentary, ['I will run `hostname` first, then `date`.', 'I will now run `date`.'], 'the card shows the process');
  assert.deepEqual(c.tools, [['run_command', { CommandLine: 'hostname' }], ['run_command', { CommandLine: 'date' }]]);
  assert.equal(c.toolLines, 2, 'every tool line reaches the card');
  assert.deepEqual(c.toolResults, [['call_1', false], ['call_2', false]]);
  assert.equal(c.reply, 'Hostname: `VM-0-4-ubuntu`, Date: `Sat Nov 28`.');
  assert.deepEqual(records.filter((r) => r.type === 'result').map((r) => r.result), ['Hostname: `VM-0-4-ubuntu`, Date: `Sat Nov 28`.']);
  assert.deepEqual(records.at(-1).usage, { input_tokens: 7, output_tokens: 5, cache_read_input_tokens: 0 });
  assert.equal(records.filter((r) => r.type === 'stream_event' && r.event.type === 'message_start').length, 3, 'one message per model call, as Claude Code reports');
});

test('an answer followed later by more work is a result of its own; text then a tool in one response is not', () => {
  let clock = 0;
  const tr = createClaudeStreamTranslator({ now: () => clock });
  const out = [];
  const feed = (e, at) => { clock = at; out.push(...tr.translate(e)); };
  feed(u.say('ANSWERED'), 0); feed(u.usage(100), 10);
  // A background command ends, the model wakes and goes on with a tool 30 s later.
  feed(u.start('call_9', 'run_command', { CommandLine: 'cat log' }), 30_000); feed(u.end('call_9', 'run_command', { CommandLine: 'cat log' }, 'ok'), 30_010);
  feed(u.say('It finished.'), 31_000); feed(u.usage(200), 31_010);
  out.push(...tr.finish({ stopReason: 'end_turn' }));
  assert.deepEqual(out.filter((r) => r.type === 'result').map((r) => r.result), ['ANSWERED', 'It finished.']);
  assert.deepEqual(classify(out).commentary, [], 'the first answer is not commentary');
});

// V 2026-12-04 02:45 CST, Tianyi's DM: one opening sentence, then 15 tools with no
// text between them, then the answer. With every piece released as reply text the
// card showed that sentence and nothing else for 5 minutes.
test('an opening sentence does not hide the tools that follow it', () => {
  const tools = Array.from({ length: 15 }, (_, i) => {
    const name = i % 2 ? 'run_command' : 'mcp_openclaw_memory_search';
    return [u.usage(1000 + i), u.start(`t${i}`, name, { i }), u.end(`t${i}`, name, { i }, 'ok')];
  }).flat();
  const tr = createClaudeStreamTranslator();
  const records = [...tr.init('c'), ...[u.say('我先看一下星擎 release '), u.say('和 CLI 的变化。'), ...tools, u.say('报告在这里。'), u.usage(5000)].flatMap((e) => tr.translate(e)), ...tr.finish({ stopReason: 'end_turn' })];
  const c = classify(records);
  assert.deepEqual(c.commentary, ['我先看一下星擎 release 和 CLI 的变化。']);
  assert.equal(c.toolLines, 15, 'the card keeps drawing tool lines until the answer');
  assert.deepEqual(c.partials, ['报告在这里。'], 'only the answer is reply text');
});

test('a tool call that fails, an MCP tool without output, and failed prompts', () => {
  const tr = createClaudeStreamTranslator();
  const records = [
    u.start('m1', 'mcp_openclaw_memory_search', { query: 'x' }),
    { sessionUpdate: 'tool_call_update', toolCallId: 'm1', name: 'mcp_openclaw_memory_search', status: 'failed', content: [{ type: 'content', content: { type: 'text', text: 'index metadata is missing' } }] },
    { sessionUpdate: 'tool_call', toolCallId: 'm2', name: 'mcp_openclaw_kiwi', status: 'in_progress' },
    { sessionUpdate: 'tool_call_update', toolCallId: 'm2', name: 'mcp_openclaw_kiwi', status: 'completed' },
  ].flatMap((e) => tr.translate(e));
  const results = records.filter((r) => r.type === 'user').map((r) => r.message.content[0]);
  assert.deepEqual(results.map((r) => [r.is_error, r.content]), [[true, 'index metadata is missing'], [false, '']]);
  const failed = tr.finish({ error: 'quota' }).at(-1);
  assert.equal(failed.is_error, true);
  assert.match(failed.errors[0], /error: quota/);
  assert.match(createClaudeStreamTranslator().finish({ stopReason: 'refusal' }).at(-1).errors[0], /stopped: refusal/);
  assert.equal(createClaudeStreamTranslator().finish({ stopReason: 'max_tokens' }).at(-1).is_error, false);
});

test('the backend is parsed as Claude stream-json', () => {
  const backend = buildAntigravityCliBackend({});
  assert.equal(backend.config.jsonlDialect, 'claude-stream-json');
  assert.equal(backend.parseJsonlEvent, undefined, 'no custom parser: core\'s Claude parser classifies commentary');
  assert.deepEqual(backend.config.sessionIdFields, ['session_id']);
  assert.equal(backend.config.liveSession, 'agy-acp');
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

const bgConfig = (background) => ({ config: { liveness: { sampleMs: 50 }, background }, deps: { readRchar: () => null } });
const bgTasks = (records) => records.filter((r) => r.type === 'system' && r.subtype === 'background_tasks_changed').map((r) => r.tasks.map((x) => x.description));

test('a background command that ends in time: open until it ends, the reply unchanged', async (t) => {
  const s = setup(t, bgConfig({ settleMs: 5_000 }));
  const records = await s.run(s.ctx({ prompt: 'BG build' }));
  const c = classify(records);
  assert.deepEqual(c.tools.map(([name]) => name), ['run_command']);
  assert.deepEqual(c.toolResults.map(([, err]) => err), [false], 'closed once, when the command ended');
  assert.equal(view(records).text.join(''), 'ANS<BG build>');
  assert.deepEqual(view(records).results, ['ANS<BG build>']);
  assert.deepEqual(bgTasks(records), [['npm run build'], []]);
  const h = s.handles.get('k'); h.close('test'); await h.waitForExit();
});

test('the model went on and answered while a background command hangs: the answer comes after settleMs with a note, agy restarts', async (t) => {
  const s = setup(t, bgConfig({ settleMs: 300, waitMs: 60_000 }));
  const started = Date.now();
  const records = await s.run(s.ctx({ prompt: 'BGHANG deploy' }));
  assert(Date.now() - started < 5_000, 'settleMs, not waitMs: the model was done with the command');
  const c = classify(records);
  assert.deepEqual(c.tools.map(([, input]) => input.CommandLine), ['node qc_render.mjs', 'echo deployed'], 'every step reaches OpenClaw as it happens');
  assert.deepEqual(c.toolResults.map(([id, err]) => [id, err]), [['call_2', false], ['call_1', true]]);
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

test('a steer behind a hung background command still reaches the model, and its answer ends the turn', async (t) => {
  // Under stream-json agy took a queued input only after the background task ended, so the
  // runtime's restart dropped it; over ACP the model reads it at once.
  const s = setup(t, bgConfig({ settleMs: 300, waitMs: 60_000 }));
  const pending = s.run(s.ctx({ prompt: 'BGHANG deploy' }));
  await new Promise((r) => setTimeout(r, 250));
  await s.handles.get('k').queueMessage('STEER also report progress');
  const records = await pending;
  const results = view(records).results;
  assert.equal(results[0], 'ANS<BGHANG deploy>');
  assert.match(results.at(-1), /^ANS<STEER also report progress>\n\n（这一轮结束时，后台命令 `node qc_render\.mjs`[^\n]*）$/u, 'no "send it again" note: the model saw the steer');
  await s.handles.get('k').waitForExit();
});

test('a steer the model never got to before the runtime ended the turn is named in the reply', async (t) => {
  const s = setup(t, bgConfig({ settleMs: 300, waitMs: 60_000 }));
  const pending = s.run(s.ctx({ prompt: 'BGDEAF deploy' }));
  await new Promise((r) => setTimeout(r, 400));
  await s.handles.get('k').queueMessage('STEER make it blue');
  const records = await pending;
  const [reply] = view(records).results;
  assert.match(reply, /^ANS<BGDEAF deploy>\n\n（这一轮结束时，后台命令 `node qc_render\.mjs`[^\n]*\n（你在这一轮进行中发的 「STEER make it blue」还没来得及处理，请再发一次。）$/u);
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
  assert.deepEqual(bgTasks(records), [], 'a foreground command is not a background task');
  await s.handles.get('k').waitForExit();
});

test('background helpers', () => {
  assert.equal(describeToolCall({ name: 'run_command', rawInput: { CommandLine: '"cd /a && node qc.mjs"' } }), 'cd /a && node qc.mjs');
  assert.equal(describeToolCall({ name: 'read_file', rawInput: { Path: '/x' } }), 'read_file');
  assert.equal(describeToolCall({ rawInput: { CommandLine: `echo ${'x'.repeat(200)}` } }).length, 120);
  assert.equal(formatDuration(4_200), '4 秒');
  assert.equal(formatDuration(372_000), '6 分 12 秒');
  assert.equal(formatDuration(840_000), '14 分钟');
  assert.equal(earlyEndNote('background', [{ command: 'a', startedAt: 0 }, { command: 'b', startedAt: 60_000 }], 120_000),
    '（这一轮结束时，后台命令 `a`（已运行 2 分钟）、`b`（已运行 1 分钟）还没有结束，已把它停止。需要它的结果可以再让我跑一次并等它结束。）');
  // pid 10 (agy) -> 11 (bash -c) -> 12 (sleep); 13 is someone else's.
  assert.deepEqual(listDescendants(10, () => [[11, 10], [12, 11], [13, 1], [14, 10]]), [11, 12, 14]);
  assert.deepEqual(listDescendants(10, () => []), []);
  assert.match(agentFile('PROMPT'), /PROMPT\n\n## Long commands on this harness\n.*manage_task.*stopped about 30 seconds later/su);
});

// The OpenClaw transcript as sessions_history returns it (oldest first).
const T0 = Date.parse('2026-12-12T17:00:00+08:00');
const msg = (role, text, extra = {}, i = 0) => ({ role, content: role === 'user' ? text : [{ type: 'text', text }], timestamp: T0 + i * 1000, ...extra });
const neon = { provider: 'antigravity-cli', model: 'gemini-4-neon' };
const switchedSession = () => [
  msg('user', 'make up a code N1', {}, 1),
  msg('assistant', 'N1=QZRMKT', neon, 2),
  msg('user', '/vcodex', {}, 3),
  msg('assistant', 'Model set to vcodex (openai/gpt-6.2-sol) for this session only.', { provider: 'openclaw', model: 'gateway-injected' }, 4),
  msg('user', 'make up a code X1', {}, 5),
  { role: 'assistant', content: [{ type: 'thinking', thinking: 'secret plan' }, { type: 'text', text: 'X1=VHPLNX' }], provider: 'openai', model: 'gpt-6.2-sol', timestamp: T0 + 6000 },
  { role: 'toolResult', content: [{ type: 'text', text: 'tool output' }], timestamp: T0 + 6500 },
  msg('user', '/neon', {}, 7),
  msg('user', 'what is X1?', {}, 8),
];

test('catch-up after a resumed conversation: only what came after /neon\'s last reply, no switches, thinking or tools', () => {
  const { found, messages } = selectCatchUp(switchedSession(), { resumed: true, prompt: 'Tianyi: what is X1?' });
  assert.equal(found, true);
  assert.deepEqual(messages.map((m) => [m.role, m.text]), [['user', 'make up a code X1'], ['assistant', 'X1=VHPLNX']]);
  const block = renderCatchUp(messages, { resumed: true, maxChars: 24_000 });
  assert.match(block, /^<openclaw_conversation_catchup>\nThese turns of this conversation happened on other models since your last reply/u);
  assert.match(block, /\] User: make up a code X1\n\[2026-12-12 \d\d:00\] Assistant \(gpt-6\.2-sol\): X1=VHPLNX\n<\/openclaw_conversation_catchup>$/u);
  assert.doesNotMatch(block, /secret plan|tool output|Model set|N1=/u);
  assert.equal(messageText({ content: [{ type: 'thinking', thinking: 'x' }, { type: 'text', text: ' a ' }, { type: 'image' }] }), 'a');
});

test('catch-up adds nothing when /neon replied last, or when the prompt already carries the turns (a Feishu group window)', () => {
  const own = [msg('user', 'hi', {}, 1), msg('assistant', 'hello', neon, 2), msg('user', 'again', {}, 3)];
  assert.deepEqual(selectCatchUp(own, { resumed: true, prompt: 'again' }).messages, []);
  const group = 'Chat history since last reply: ⟦openclaw:ctx⟧\n#session:a User: [message_id: om_1] Tianyi（蔡天懿）: make up a code X1\n#session:b Assistant: X1=VHPLNX\n\nTianyi（蔡天懿）: what is X1?';
  const picked = selectCatchUp([msg('assistant', 'N1', neon, 1), msg('user', 'Tianyi（蔡天懿）: make up a code X1', {}, 2), msg('assistant', 'X1=VHPLNX', { provider: 'openai' }, 3), msg('user', 'Tianyi（蔡天懿）: what is X1?', {}, 4)], { resumed: true, prompt: group });
  assert.deepEqual(picked.messages, [], 'already in the window');
});

test('a new agy conversation gets the tail, the newest turns kept within the budget', () => {
  const many = Array.from({ length: 40 }, (_, i) => msg(i % 2 ? 'assistant' : 'user', `turn ${i} ${'x'.repeat(50)}`, i % 2 ? { provider: 'deepseek', model: 'deepseek-flash' } : {}, i));
  const { found, messages } = selectCatchUp(many, { resumed: false, prompt: 'next' });
  assert.equal(found, true);
  assert.equal(messages.length, 40);
  const block = renderCatchUp(messages, { resumed: false, maxChars: 800 });
  assert.match(block, /This conversation started before this session of yours/u);
  assert.match(block, /\n\[older turns omitted\]\n/u);
  assert.match(block, /turn 39 x+\n<\/openclaw_conversation_catchup>$/u, 'the newest turn is kept');
  assert.doesNotMatch(block, /turn 0 /u);
  assert(block.length < 800 + 400);
  // A single message longer than the budget keeps its end.
  const huge = renderCatchUp([{ role: 'user', text: `start ${'y'.repeat(5000)} end` }], { resumed: true, maxChars: 300 });
  assert.match(huge, /…y+ end\n<\//u);
});

test('buildCatchUp reads a short tail first and a long one only when /neon\'s last reply is not in it; failures do not block the turn', async () => {
  const calls = [];
  const tail = [msg('assistant', 'old', neon, 0), ...Array.from({ length: 20 }, (_, i) => msg(i % 2 ? 'assistant' : 'user', `other ${i}`, i % 2 ? { provider: 'openai' } : {}, i + 1))];
  const client = { callTool: async (name, args) => { calls.push([name, args]); return { content: [{ type: 'text', text: JSON.stringify({ messages: tail.slice(-args.limit) }) }] }; } };
  const r = await buildCatchUp({ client, resumed: true, prompt: 'now' });
  assert.deepEqual(calls.map(([n, a]) => [n, a.sessionKey, a.limit]), [['sessions_history', 'current', 12], ['sessions_history', 'current', 60]]);
  assert.equal(r.stats.found, true);
  assert.equal(r.stats.messages, 20);
  const failing = { callTool: async () => { throw new Error('unauthorized'); } };
  const f = await buildCatchUp({ client: failing, resumed: true, prompt: 'now' });
  assert.equal(f.block, '');
  assert.match(f.stats.error, /unauthorized/u);
  const reseeded = await buildCatchUp({ client: failing, resumed: false, prompt: 'Continue this conversation...\n<conversation_history>\n...' });
  assert.equal(reseeded.stats.skipped, 'core-reseed');
});

test('switching back to /neon: agy is told what other models did since its last reply, before the new message', async (t) => {
  let history = [msg('user', 'make up a code N1', {}, 1), msg('assistant', 'N1=QZRMKT', neon, 2)];
  const { ctx, run, rpcs, handles, historyCalls } = setup(t, { history: () => history });
  await run(ctx({ prompt: 'warm up' }));
  // Other models' turns while /neon was away; then the user comes back.
  history = [...switchedSession()];
  const records = await run(ctx({ prompt: 'what is X1?' }));
  const prompts = rpcs().filter((c) => c.method === 'session/prompt').map((c) => c.params.prompt[0].text);
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /^<openclaw_conversation_catchup>\n[\s\S]*User: make up a code X1\n[\s\S]*Assistant \(gpt-6\.2-sol\): X1=VHPLNX\n<\/openclaw_conversation_catchup>\n\nwhat is X1\?$/u);
  assert.doesNotMatch(prompts[1], /N1=QZRMKT/u, 'agy already has its own turns');
  assert.equal(historyCalls.at(-1).sessionKey, 'current');
  assert.match(view(records).results[0], /what is X1\?>$/u);
  const h = handles.get('k'); h.close('test'); await h.waitForExit();
});

test('a new agy conversation in an existing OpenClaw session starts with the tail; historyCatchUp:false turns it off', async (t) => {
  const history = switchedSession();
  const on = setup(t, { history });
  await on.run(on.ctx({ prompt: 'what is X1?' }));
  const first = on.rpcs().find((c) => c.method === 'session/prompt').params.prompt[0].text;
  assert.match(first, /^<openclaw_conversation_catchup>\nThis conversation started before this session of yours[\s\S]*N1=QZRMKT[\s\S]*X1=VHPLNX\n<\/openclaw_conversation_catchup>\n\nwhat is X1\?$/u);
  { const h = on.handles.get('k'); h.close('test'); await h.waitForExit(); }
  const off = setup(t, { history, config: { historyCatchUp: false } });
  await off.run(off.ctx({ prompt: 'what is X1?' }));
  assert.equal(off.rpcs().find((c) => c.method === 'session/prompt').params.prompt[0].text, 'what is X1?');
  assert.equal(off.historyCalls.length, 0);
  { const h = off.handles.get('k'); h.close('test'); await h.waitForExit(); }
});

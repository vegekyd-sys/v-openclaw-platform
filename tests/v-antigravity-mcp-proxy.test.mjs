import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fitToolDeclarations, rewriteToolsListBody, startMcpProxy, declSize, TOOL_BUDGET } from '../apps/v-antigravity/plugin/mcp-proxy.js';
import { absolutizeHome, shellEnvVars } from '../apps/v-antigravity/plugin/runtime.js';

// [name, description chars, parameter-schema chars] of the 122 OpenClaw tools agy
// listed on VLab 2026-12-04 (V's tool set). The model saw every tool up to 1781
// chars and none from 1862 up: the 19 largest, secrets among them.
const SIZES = JSON.parse(fs.readFileSync(new URL('./fixtures/v-antigravity-v-tool-sizes-20261204.json', import.meta.url), 'utf8'));
const tool = ([name, dl, pl]) => {
  const pad = Math.max(0, pl - 80);
  return {
    name,
    description: `${name} does things. ${'x'.repeat(Math.max(0, dl - name.length - 14))}`.slice(0, Math.max(dl, 1)),
    inputSchema: { type: 'object', additionalProperties: false, required: ['action'], properties: { action: { type: 'string', enum: ['a', 'b'], description: 'which action' }, blob: { type: 'object', description: 'd'.repeat(pad), properties: { x: { type: 'string' } } } } },
  };
};
const V_TOOLS = SIZES.map(tool);

test('V\'s tool list is fitted under the budget; the cut tools keep their names and required parameters and get a manual', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-fit-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const before = V_TOOLS.reduce((n, x) => n + declSize(x), 0);
  assert(before > 100_000, `fixture is V-sized (${before})`);
  const fit = fitToolDeclarations({ openclaw: V_TOOLS }, { manualDir: dir });
  assert(fit.total <= TOOL_BUDGET.totalChars, `fits: ${fit.total}`);
  const declared = fit.servers.openclaw;
  assert.equal(declared.size, V_TOOLS.length, 'no tool is dropped');
  for (const name of ['secrets', 'automations', 'browser', 'computer', 'message', 'ask_user', 'sessions_spawn', 'desktop_handoff_request', 'image_generate', 'nodes']) {
    const d = declared.get(name);
    assert(d, name);
    assert(declSize(d) < declSize(V_TOOLS.find((x) => x.name === name)), `${name} is shortened`);
    assert.deepEqual(d.inputSchema.required, ['action'], `${name} keeps required`);
    const m = fit.manuals.find((x) => x.name === name);
    assert(m && d.description.endsWith(`[manual: ${path.basename(m.file)}]`), `${name} points at its manual`);
    const manual = fs.readFileSync(m.file, 'utf8');
    assert(manual.includes(V_TOOLS.find((x) => x.name === name).description), 'manual has the full description');
    assert(manual.includes('"blob"'), 'manual has the full schema');
  }
  // the smallest tools are not touched
  const smallest = [...V_TOOLS].sort((a, b) => declSize(a) - declSize(b)).slice(0, 10);
  for (const x of smallest) assert.deepEqual(declared.get(x.name), x, `${x.name} untouched`);
  // under budget: nothing is cut
  const none = fitToolDeclarations({ openclaw: V_TOOLS.slice(-20) }, { manualDir: dir });
  assert.equal(none.manuals.length, 0);
});

// Gemini's rule that broke the first VLab run: every array has items, every property a type.
function geminiProblems(schema, at = '$') {
  const out = [];
  if (!schema || typeof schema !== 'object') return out;
  if (schema.type === 'array' && !schema.items) out.push(`${at}: array without items`);
  for (const [k, v] of Object.entries(schema.properties ?? {})) {
    if (!v.type && !v.anyOf && !v.oneOf) out.push(`${at}.${k}: no type`);
    out.push(...geminiProblems(v, `${at}.${k}`));
  }
  if (schema.items) out.push(...geminiProblems(schema.items, `${at}[]`));
  return out;
}

test('shortened schemas keep what Gemini requires (array items, property types)', () => {
  const tool = { name: 'v_browser_tabs_like', description: 'x'.repeat(5000), inputSchema: { type: 'object', required: ['tabIds'], properties: {
    tabIds: { type: 'array', items: { type: 'string' } },
    bins: { type: 'array', items: { type: 'object', properties: { a: { type: 'string' } } } },
    grid: { type: 'array', items: { type: 'array', items: { type: 'number' } } },
    mode: { anyOf: [{ const: 'a' }, { const: 'b' }] },
    nullable: { type: ['string', 'null'] },
    either: { anyOf: [{ type: 'array', items: { type: 'integer' } }, { type: 'null' }] },
    loose: {},
  } } };
  const fit = fitToolDeclarations({ s: [tool, ...V_TOOLS] }, { budget: { totalChars: 1000, descChars: 100, minDescChars: 50 } });
  const d = fit.servers.s.get('v_browser_tabs_like');
  assert.deepEqual(geminiProblems(d.inputSchema), []);
  assert.deepEqual(d.inputSchema.properties.tabIds, { type: 'array', items: { type: 'string' } });
  assert.deepEqual(d.inputSchema.properties.either, { type: 'array', items: { type: 'integer' } });
  for (const [name, decl] of fit.servers.s) assert.deepEqual(geminiProblems(decl.inputSchema), [], name);
});

test('tools/list bodies are rewritten as JSON or SSE; other messages pass through', () => {
  const declared = new Map([['big', { name: 'big', description: 'short', inputSchema: { type: 'object' } }]]);
  const msg = { jsonrpc: '2.0', id: 2, result: { tools: [{ name: 'big', description: 'long', inputSchema: {} }, { name: 'small', description: 's' }] } };
  assert.deepEqual(JSON.parse(rewriteToolsListBody(JSON.stringify(msg), declared)).result.tools.map((x) => x.description), ['short', 's']);
  const sse = `event: message\ndata: ${JSON.stringify(msg)}\n\n`;
  const out = rewriteToolsListBody(sse, declared);
  assert.match(out, /^event: message\ndata: /u);
  assert.equal(JSON.parse(out.split('\n')[1].slice(6)).result.tools[0].description, 'short');
  assert.equal(rewriteToolsListBody('{"jsonrpc":"2.0","id":3,"result":{"content":[]}}', declared), '{"jsonrpc":"2.0","id":3,"result":{"content":[]}}');
});

test('the proxy: its own token, the upstream bearer added, tools/list rewritten, a slow tool call streamed through', async (t) => {
  const seen = [];
  const upstream = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.push({ auth: req.headers.authorization, session: req.headers['mcp-session-id'], body });
      if (req.headers.authorization !== 'Bearer up-token') { res.writeHead(401).end(); return; }
      const rpc = JSON.parse(body);
      if (rpc.method === 'tools/list') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'mcp-session-id': 's-1' });
        res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { tools: [{ name: 'secrets', description: 'LONG', inputSchema: {} }] } })}\n\n`);
      } else {
        // a credential request: no bytes until the human answers
        setTimeout(() => {
          res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 's-1' });
          res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { content: [{ type: 'text', text: 'stored' }] } }));
        }, 400);
      }
    });
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  t.after(() => upstream.close());
  const proxy = await startMcpProxy({
    upstreamUrl: `http://127.0.0.1:${upstream.address().port}/mcp`,
    upstreamHeaders: { Authorization: 'Bearer up-token' },
    declared: () => new Map([['secrets', { name: 'secrets', description: 'SHORT', inputSchema: { type: 'object' } }]]),
  });
  t.after(() => proxy.close());
  assert.doesNotMatch(JSON.stringify(proxy.headers), /up-token/u);
  const post = (body, headers = proxy.headers) => fetch(proxy.url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-session-id': 's-1', ...headers }, body: JSON.stringify(body) });
  assert.equal((await post({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, {})).status, 401, 'no token, no entry');
  const list = await post({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.equal(list.headers.get('mcp-session-id'), 's-1');
  const text = await list.text();
  assert.match(text, /"description":"SHORT"/u);
  assert.doesNotMatch(text, /LONG/u);
  const call = await post({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'secrets', arguments: { action: 'request' } } });
  assert.deepEqual((await call.json()).result.content[0].text, 'stored');
  assert(seen.filter((s) => s.auth === 'Bearer up-token').length === 2 && seen.every((s) => s.session === 's-1'), 'bearer and session forwarded');
});

test('commands get the Gateway user\'s HOME back; ~ paths in the prompt are spelled out', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-env-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, '.agents'));
  const prev = path.join(dir, 'prev.sh');
  fs.writeFileSync(prev, 'export FROM_PREV=1\n');
  // agy's own environment (Gateway service: no SHLVL), stdin a socket as from Node
  const vars = shellEnvVars(dir, { home: "/home/o'claw", env: { BASH_ENV: prev } });
  const out = execFileSync('bash', ['-c', 'echo "$HOME|$FROM_PREV"'], { env: { PATH: process.env.PATH, HOME: '/var/agy-home', ...vars } }).toString().trim();
  assert.equal(out, "/home/o'claw|1");
  assert.equal(absolutizeHome('<location>~/makaron-openclaw/x/SKILL.md</location> see `~/a` and ~/b, not a~/c', '/home/openclaw'),
    '<location>/home/openclaw/makaron-openclaw/x/SKILL.md</location> see `/home/openclaw/a` and /home/openclaw/b, not a~/c');
});

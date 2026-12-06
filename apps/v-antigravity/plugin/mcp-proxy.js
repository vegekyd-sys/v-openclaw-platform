// agy declares MCP tools within a budget. Past it, the largest tools are
// demoted to lazy loading, and a lazy tool can only be reached through agy's
// call_mcp_tool, which agy's own safety monitor blocks for an agent with a
// tool allowlist. So the model never sees them. On V (2026-12-04) that was 19
// of OpenClaw's 122 tools, the 19 largest: automations, browser, skill_workshop,
// sessions_spawn, computer, nodes, sessions, image_generate, message, ask_user,
// secrets, desktop_handoff_request, sessions_send... The credential card could
// not be sent because `secrets` was among them. With only 8 tools declared, all
// 8 (secrets included) were visible and callable. VLab measurement: tools up
// to 1781 declaration chars were visible, everything from 1862 up was not,
// about 58-60k chars in all.
//
// The runtime therefore sits between agy and OpenClaw's MCP endpoint: agy's
// config points at a local proxy, which forwards everything unchanged except
// the tools/list result, where the largest tools are cut down (a short
// description plus a schema skeleton) until the list fits. The full
// description and parameter schema of each cut tool are written to a manual
// file the model reads with view_file before calling it; OpenClaw still
// validates every call against the real schema. As a side effect the
// endpoint's bearer is no longer written into agy's config file.
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

// Declaration chars (name + description + JSON schema) for all MCP servers together.
// VLab: agy kept 58.3k of V's tools and dropped the next one at 60.2k; aim well below.
export const TOOL_BUDGET = Object.freeze({ totalChars: 50_000, descChars: 300, minDescChars: 100 });
export const MANUAL_DIR_NAME = 'tool-manuals';

export const declSize = (tool) => String(tool?.name ?? '').length + String(tool?.description ?? '').length + JSON.stringify(tool?.inputSchema ?? {}).length;

function stripNestedDescriptions(node, top = true) {
  if (Array.isArray(node)) return node.map((n) => stripNestedDescriptions(n, false));
  if (!node || typeof node !== 'object') return node;
  const out = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === 'description' && !top) continue;
    if (k === 'properties' && v && typeof v === 'object' && !Array.isArray(v)) {
      out[k] = Object.fromEntries(Object.entries(v).map(([p, s]) => [p, stripNestedDescriptions(s, false)]));
    } else out[k] = stripNestedDescriptions(v, false);
  }
  return out;
}

/** Top-level property names and simple types only; nested structure lives in the manual. */
function schemaSkeleton(schema) {
  const props = schema && typeof schema === 'object' && schema.properties && typeof schema.properties === 'object' ? schema.properties : {};
  // Gemini rejects an array without `items` and a property without a type
  // (GenerateContentRequest ... items: missing field), so every node keeps both.
  const typeOf = (s) => {
    if (typeof s?.type === 'string') return s.type;
    if (Array.isArray(s?.type)) return s.type.find((t) => t !== 'null') ?? 'string';
    for (const k of ['anyOf', 'oneOf']) for (const b of Array.isArray(s?.[k]) ? s[k] : []) { const t = typeOf(b); if (t) return t; }
    if (s?.const !== undefined) return typeof s.const === 'number' ? 'number' : typeof s.const === 'boolean' ? 'boolean' : 'string';
    if (s?.properties) return 'object';
    return undefined;
  };
  const branch = (s) => (s?.type || s?.properties || s?.items ? s : [...(s?.anyOf ?? []), ...(s?.oneOf ?? [])].find((b) => typeOf(b)) ?? s);
  const simple = (s, depth = 0) => {
    const t = typeOf(s) ?? 'string';
    if (t !== 'array') return { type: t };
    const items = branch(s)?.items;
    return { type: 'array', items: depth > 0 ? { type: typeOf(items) === 'array' ? 'string' : typeOf(items) ?? 'string' } : simple(items, depth + 1) };
  };
  const out = { type: 'object', properties: Object.fromEntries(Object.entries(props).map(([k, s]) => [k, simple(s)])) };
  if (Array.isArray(schema?.required) && schema.required.length) out.required = schema.required.filter((r) => Object.hasOwn(props, r));
  return out;
}

function shortDescription(text, max) {
  const s = String(text ?? '').replace(/\s+/gu, ' ').trim();
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const stop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('。'), cut.lastIndexOf('; '));
  return `${(stop > max * 0.5 ? cut.slice(0, stop + 1) : cut).trim()}…`;
}

export function manualText(tool) {
  return [`# ${tool.name}`, '', String(tool.description ?? '').trim(), '', '## Parameters (JSON Schema)', '', '```json', JSON.stringify(tool.inputSchema ?? {}, null, 2), '```', ''].join('\n');
}

/**
 * Cuts the largest tools down until the whole declaration fits the budget.
 * `servers` is {serverName: [tool]}; returns {servers: {serverName: Map(name -> declared tool)}, manuals: [{server, name, file}]}.
 * A cut tool keeps its name and required parameters; its description says where the manual is.
 */
export function fitToolDeclarations(servers, { budget = TOOL_BUDGET, manualDir } = {}) {
  const entries = [];
  for (const [server, tools] of Object.entries(servers)) for (const tool of tools ?? []) if (typeof tool?.name === 'string') entries.push({ server, tool, decl: tool });
  let total = entries.reduce((n, e) => n + declSize(e.decl), 0);
  const manualName = (e) => `${e.server}__${e.tool.name}.md`.replace(/[^A-Za-z0-9_.-]/gu, '_');
  const cut = new Set();
  // The directory is named once in the agent prompt (manualNote); each tool only carries its file name.
  const pointer = (e) => ` [manual: ${manualName(e)}]`;
  const steps = [
    (e) => ({ description: `${shortDescription(e.tool.description, budget.descChars)}${pointer(e)}`, inputSchema: stripNestedDescriptions(e.tool.inputSchema ?? { type: 'object' }) }),
    (e) => ({ description: `${shortDescription(e.tool.description, budget.descChars)}${pointer(e)}`, inputSchema: schemaSkeleton(e.tool.inputSchema) }),
    (e) => ({ description: `${shortDescription(e.tool.description, budget.minDescChars ?? 100)}${pointer(e)}`, inputSchema: schemaSkeleton(e.tool.inputSchema) }),
  ];
  for (const step of steps) {
    for (const e of [...entries].sort((a, b) => declSize(b.decl) - declSize(a.decl))) {
      if (total <= budget.totalChars) break;
      const before = declSize(e.decl);
      const next = { ...e.decl, ...step(e) };
      if (declSize(next) >= before) continue;
      e.decl = next;
      total += declSize(next) - before;
      cut.add(e);
    }
  }
  const manuals = [];
  if (manualDir && cut.size) {
    fs.mkdirSync(manualDir, { recursive: true, mode: 0o700 });
    for (const e of cut) {
      const file = path.join(manualDir, manualName(e));
      fs.writeFileSync(file, manualText(e.tool), { mode: 0o600 });
      manuals.push({ server: e.server, name: e.tool.name, file });
    }
  }
  const out = {};
  for (const e of entries) (out[e.server] ??= new Map()).set(e.tool.name, e.decl);
  return { servers: out, manuals, total };
}

/** The agent-prompt line that tells the model where `[manual: …]` files are. */
export function manualNote(manualDir) {
  return `OpenClaw tools whose description ends in [manual: FILE] are shortened to fit the tool list: before the first call of one, read ${manualDir}/FILE with view_file for its full usage and parameters (OpenClaw validates calls against the full schema).`;
}

/** Rewrites the tools of a tools/list response body (JSON or SSE), leaving everything else as it is. */
export function rewriteToolsListBody(text, declared) {
  const rewrite = (msg) => {
    if (!msg || typeof msg !== 'object' || !Array.isArray(msg.result?.tools)) return msg;
    return { ...msg, result: { ...msg.result, tools: msg.result.tools.map((t) => declared.get(t?.name) ?? t) } };
  };
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) {
    try { return JSON.stringify(rewrite(JSON.parse(trimmed))); } catch { return text; }
  }
  return text.split('\n').map((line) => {
    if (!line.startsWith('data:')) return line;
    try { return `data: ${JSON.stringify(rewrite(JSON.parse(line.slice(5))))}`; } catch { return line; }
  }).join('\n');
}

const FORWARD_HEADERS = ['content-type', 'accept', 'mcp-session-id', 'mcp-protocol-version', 'last-event-id'];
const RETURN_HEADERS = ['content-type', 'mcp-session-id', 'cache-control', 'mcp-protocol-version'];

/**
 * A local MCP proxy for one upstream Streamable HTTP endpoint. agy authenticates
 * with a per-proxy token; the upstream headers (OpenClaw's bearer) stay in memory.
 * Responses stream through (a tool call can wait an hour for a human), except
 * tools/list, which is read whole and rewritten with `declared()`.
 */
export async function startMcpProxy({ upstreamUrl, upstreamHeaders = {}, declared = () => new Map() }) {
  const token = randomBytes(24).toString('base64url');
  const upstream = new URL(upstreamUrl);
  const client = upstream.protocol === 'https:' ? https : http;
  const server = http.createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${token}`) { res.writeHead(401).end(); return; }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      let isList = false;
      try { const rpc = body.length ? JSON.parse(body.toString('utf8')) : undefined; isList = !Array.isArray(rpc) && rpc?.method === 'tools/list'; } catch {}
      const headers = { ...upstreamHeaders };
      for (const h of FORWARD_HEADERS) if (req.headers[h] !== undefined) headers[h] = req.headers[h];
      if (body.length) headers['content-length'] = String(body.length);
      const up = client.request(upstream, { method: req.method, headers }, (ur) => {
        const out = {};
        for (const h of RETURN_HEADERS) if (ur.headers[h] !== undefined) out[h] = ur.headers[h];
        if (isList && (ur.statusCode ?? 500) < 300) {
          const parts = [];
          ur.on('data', (c) => parts.push(c));
          ur.on('end', () => {
            const text = rewriteToolsListBody(Buffer.concat(parts).toString('utf8'), declared());
            res.writeHead(ur.statusCode ?? 200, { ...out, 'content-length': String(Buffer.byteLength(text)) });
            res.end(text);
          });
          ur.on('error', () => res.destroy());
          return;
        }
        res.writeHead(ur.statusCode ?? 502, out);
        ur.pipe(res);
      });
      up.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
      res.on('close', () => { if (!res.writableFinished) up.destroy(); });
      up.end(body.length ? body : undefined);
    });
  });
  server.requestTimeout = 0;
  server.headersTimeout = 60_000;
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  server.unref();
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}${upstream.pathname}${upstream.search}`,
    headers: { Authorization: `Bearer ${token}` },
    close: () => new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections?.(); }),
  };
}

#!/usr/bin/env node
// v-iphone: the owner's iPhone as one of V's own services. Tianyi 2026-12-07: the phone is V's tool and
// the voice service a caller of it, like the map; updating it never restarts V's Gateway.
//
//   phone  --wss (the public tunnel)-->  /v1/<label>/connect   Poki dials in (lib/poki-relay.mjs)
//   V tool --loopback + token------->   /internal/iphone-request  (lib/backend-entry.mjs)
//
// The V tool is apps/v-iphone/mcp/server.mjs on V's tool node (`iphone_look` …); the Gateway's node
// tool guard lets only the owner (or a direct tools.invoke from the voice service) reach it. This
// process owns the one relay, the one Poki session and the queue in front of it (lib/worker.mjs), so
// text V and voice V take turns on the phone. Restarting it (a code update) drops the phone's
// socket; Poki dials again by itself.
//
// Environment:
//   V_IPHONE_PORT              listen port (required)
//   V_IPHONE_HOST              listen address, default 127.0.0.1 (the tunnel connects locally)
//   V_IPHONE_CONNECTOR_FILE    private (600) {"phones":[{"owner","connector"|"label"+"secretHash"}]}
//   V_IPHONE_OWNER             whose phone this service drives, default "tianyi"
//   V_IPHONE_TOKEN_FILE        private (600) token the V tool sends; without it the control entry is closed
//   V_IPHONE_LOG_DIR           optional: per-day timing records (no content)
// Logs are JSON lines with states and timings only: never a task, an action, a screen or an answer.
import http from 'node:http';
import path from 'node:path';
import {statSync} from 'node:fs';
import {appendFile, mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {createPokiRelay} from './lib/poki-relay.mjs';
import {personalRequests} from './lib/personal-request.mjs';
import {createPokiWorker} from './lib/worker.mjs';
import {readIphoneConfig} from './lib/tools.mjs';
import {backendTokenFile, createIphoneBackendEntry} from './lib/backend-entry.mjs';

/** The connector file, read again when it changes (at most once a second). */
export function connectorFile(file, {log = console, now = Date.now} = {}) {
  let checkedAt = -Infinity, stamp = null, phones = [];
  return () => {
    if (now() - checkedAt < 1000) return phones;
    checkedAt = now();
    let next = null;
    try { const stat = statSync(file); next = `${stat.mtimeMs}:${stat.size}:${stat.mode}`; } catch {}
    if (next === stamp) return phones;
    stamp = next;
    try { phones = next ? readIphoneConfig(file).phones : []; } catch (error) {
      phones = [];
      log.warn?.(JSON.stringify({type: 'iphone.config', error: String(error?.message ?? error).slice(0, 120)}));
    }
    return phones;
  };
}

export function createIphoneService(env = process.env, {log = console} = {}) {
  if (!env.V_IPHONE_CONNECTOR_FILE) throw Error('V_IPHONE_CONNECTOR_FILE is required');
  const phones = connectorFile(env.V_IPHONE_CONNECTOR_FILE, {log});
  const owner = env.V_IPHONE_OWNER || 'tianyi';
  const label = () => phones().find(p => p.owner === owner)?.label ?? '';
  const authorizeTask = personalRequests(env.V_IPHONE_OWNER_REQUEST_KEY);
  if (authorizeTask && (phones().length !== 1 || !label())) throw Error('Bind one owner before starting the private candidate.');
  const pinned = label();
  const relay = createPokiRelay({phones: authorizeTask ? () => phones().filter(p => p.owner === owner && p.label === pinned) : phones, authorizeTask,
    onState: state => log.info?.(JSON.stringify({type: 'iphone.relay', connected: state.connected, reason: state.reason ?? null, app: state.app ?? null}))});
  const directory = env.V_IPHONE_LOG_DIR;
  const record = event => {
    log.info?.(JSON.stringify({type: event.type, task: event.task, status: event.status, ...event.timing}));
    if (!directory) return;
    const at = new Date(), file = path.join(directory, `iphone-${at.toISOString().slice(0, 10)}.jsonl`);
    void mkdir(directory, {recursive: true, mode: 0o700}).then(() => appendFile(file, JSON.stringify({at: at.toISOString(), ...event}) + '\n', {mode: 0o600})).catch(() => {});
  };
  const operator = createPokiWorker({relay, label, record});
  const entry = createIphoneBackendEntry({operator, token: backendTokenFile(env.V_IPHONE_TOKEN_FILE, {log})});
  const server = http.createServer((req, res) => {
    const pathname = (() => { try { return new URL(req.url, 'http://x').pathname; } catch { return ''; } })();
    if (entry.handles(pathname)) return entry.handle(req, res);
    // Health is for this host only: the public tunnel (proxy headers) never learns whether the phone is on.
    if (pathname === '/healthz' && !req.headers['cf-connecting-ip'] && !req.headers['x-forwarded-for']) {
      res.writeHead(200, {'content-type': 'application/json', 'cache-control': 'no-store'});
      return res.end(JSON.stringify({ok: true, phone: relay.connected(label()) ? 'connected' : 'offline'}));
    }
    res.writeHead(404).end();
  });
  server.on('upgrade', (req, socket, head) => relay.handleUpgrade(req, socket, head));
  return {server, relay, operator, close: () => { relay.close(); server.close(); }};
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.V_IPHONE_PORT);
  if (!Number.isInteger(port) || port <= 0) { console.error('V_IPHONE_PORT is required'); process.exit(2); }
  const service = createIphoneService(process.env);
  service.server.listen(port, process.env.V_IPHONE_HOST || '127.0.0.1', () => console.info(JSON.stringify({type: 'iphone.listen', port})));
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => { service.close(); setTimeout(() => process.exit(0), 200).unref(); });
}

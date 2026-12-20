// The phone's control entry, for the V tool (apps/v-iphone/mcp/server.mjs on V's tool node): text V
// and voice V both reach the owner's Poki through this service, so the phone keeps one relay, one
// connector and one queue (Tianyi 2026-12-07: the phone is V's tool, the voice service a caller).
// Moved from v-voice lib/iphone/backend-entry.mjs (iphone-backend-entry @ e62fa850).
//
//   POST /internal/iphone-request   Authorization: Bearer <token>
//   {"operation":"iphone.look"|"iphone.do"|"iphone.ask"|"iphone.skills"|"iphone.status"
//              |"iphone.task"|"iphone.taskStatus"|"iphone.taskCancel" (a live call's, holder "voice"),
//    "args":{...},"holder"?:"voice"}
//   -> {version:1, operation, status:"ok"|"failed"|"unknown"|"offline"|"unavailable"|"busy"|"cancelled"|"not_done"|"still_working", result}
//
// holder "voice" marks a call made for a live call (the voice service, through the Gateway's
// tools.invoke); everything else is text V working the screen step by step, which holds the phone
// (worker.mjs). A live call's task answers at once with a taskId; the voice service then polls
// iphone.taskStatus (state, approvalWaiting, steps; read from this process, no phone call) and may
// cancel it. The contract is in ../../README.md "Voice 的接口". Only from this host: loopback peer, loopback Host, no proxy headers (the public
// tunnel adds cf-connecting-ip / x-forwarded-for), no browser Origin. The token file is private (600)
// and read again when it changes, so it can be rotated without a restart; with no file the entry is
// closed. Who may use the phone (the owner only) is decided before this, by the Gateway's node tool
// guard from the channel's sender; this entry only checks that the caller is local and holds the
// token. Nothing asked or answered is logged here.
import {readFileSync, statSync} from 'node:fs';
import {timingSafeEqual} from 'node:crypto';
import {iphoneOperation} from './tools.mjs';

export const IPHONE_BACKEND_PATH = '/internal/iphone-request';
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const PROXY_HEADERS = ['cf-connecting-ip', 'cf-ray', 'x-forwarded-for', 'x-real-ip', 'forwarded'];

/** The backend token, read again when the file changes; '' when missing, not private or too short. */
export function backendTokenFile(file, {now = Date.now, log = console} = {}) {
  let checkedAt = -Infinity, stamp = null, token = '';
  return () => {
    if (!file) return '';
    if (now() - checkedAt < 1000) return token;
    checkedAt = now();
    let next = null, mode = 0;
    try { const stat = statSync(file); next = `${stat.mtimeMs}:${stat.size}:${stat.mode}`; mode = stat.mode; } catch {}
    if (next === stamp) return token;
    stamp = next;
    try { token = next && !(mode & 0o077) ? readFileSync(file, 'utf8').trim() : ''; } catch { token = ''; }
    if (token.length < 32) token = '';
    // Like the connector file: a file that is there but not private or too short keeps the entry closed, said once.
    if (next && !token) log.warn?.(JSON.stringify({type: 'iphone.backend', error: mode & 0o077 ? 'token file must be private (chmod 600)' : 'token must be at least 32 characters'}));
    return token;
  };
}

const sameSecret = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

/**
 * operator: createPokiWorker() (from-env.mjs); token: backendTokenFile(...). Returns
 * {handles(pathname), handle(req, res)}; handle answers every request itself.
 */
export function createIphoneBackendEntry({operator, token, maxBody = 32_000} = {}) {
  const reply = (res, status, body) => {
    res.writeHead(status, {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store'});
    res.end(JSON.stringify(body));
  };
  return {
    handles: pathname => pathname === IPHONE_BACKEND_PATH,
    async handle(req, res) {
      const expected = token();
      if (!expected || !operator) return reply(res, 404, {error: 'Not found'});
      const hostname = (() => { try { return new URL(`http://${req.headers.host ?? ''}`).hostname.replace(/^\[|\]$/gu, ''); } catch { return ''; } })();
      if (req.method !== 'POST' || req.headers.origin || PROXY_HEADERS.some(h => req.headers[h] !== undefined)
        || !LOOPBACK.has(req.socket.remoteAddress) || !['127.0.0.1', 'localhost', '::1'].includes(hostname)) {
        return reply(res, 403, {error: 'Local backend only'});
      }
      const auth = /^Bearer (\S+)$/u.exec(req.headers.authorization ?? '')?.[1] ?? '';
      if (!sameSecret(auth, expected)) return reply(res, 401, {error: 'Unauthorized'});
      let raw = '';
      for await (const chunk of req) { raw += chunk; if (Buffer.byteLength(raw) > maxBody) return reply(res, 413, {error: 'Too large'}); }
      let body;
      try { body = JSON.parse(raw); } catch { return reply(res, 400, {error: 'Invalid JSON'}); }
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => !['operation', 'args', 'holder'].includes(k))) {
        return reply(res, 400, {error: 'Invalid request'});
      }
      const {operation, args = {}, holder} = body;
      if (holder !== undefined && holder !== 'voice') return reply(res, 400, {error: 'holder is "voice" or absent'});
      if (operation === 'iphone.status') {
        return reply(res, 200, {version: 1, operation, status: 'ok', result: {configured: operator.configured(), connected: operator.connected()}});
      }
      const callOnly = ['iphone.task', 'iphone.taskStatus', 'iphone.taskCancel'];
      if (callOnly.includes(operation) && holder !== 'voice') return reply(res, 400, {error: `${operation} is for a live call (holder "voice"); text V uses iphone.ask`});
      let parsed;
      try { parsed = iphoneOperation(operation, args); } catch (error) { return reply(res, 400, {error: String(error?.message ?? error)}); }
      if (parsed[0] === 'delegate') {
        if (holder !== undefined) return reply(res, 400, {error: 'Use iphone.task for a live call'});
        // One bounded operation owns the phone through the terminal answer.
        // Losing a chat connection cannot release the lock on a running action.
        // No taskId, approval ID, polling API or two-minute gesture lease for chat.
        const outcome = await operator.run('task', parsed[1], {});
        if (res.destroyed) return;
        const status = outcome.status === 'done' ? 'ok' : outcome.status;
        const result = {state: outcome.status, text: outcome.result ?? outcome.message ?? '', ms: outcome.ms};
        return reply(res, 200, {version: 1, operation, status, result});
      }
      // A live call's task: answered at once (working + taskId), then polled; never waits on the phone here.
      if (parsed[0] === 'task') {
        const started = operator.startTask(parsed[1].task);
        return reply(res, 200, {version: 1, operation, status: started.status, result: started});
      }
      if (parsed[0] === 'taskStatus' || parsed[0] === 'taskCancel') {
        const {taskId, afterRevision, waitMs} = parsed[1];
        const controller = new AbortController();
        // A disconnected listener must never cancel the handset task.
        res.once('close', () => controller.abort());
        const snap = parsed[0] === 'taskCancel' ? operator.cancelTask(taskId)
          : waitMs ? await operator.waitTask(taskId, afterRevision, waitMs, controller.signal)
          : operator.taskStatus(taskId);
        if (!snap) return reply(res, 429, {error: "Too many task listeners"});
        if (res.destroyed) return;
        return reply(res, 200, {version: 1, operation, status: 'ok', result: snap});
      }
      // The caller hung up (its own timeout or the turn was stopped): stop following the phone.
      const controller = new AbortController();
      res.on('close', () => { if (!res.writableEnded) controller.abort(); });
      const outcome = await operator.run(...parsed, {signal: controller.signal, holder: holder === 'voice' ? null : 'backend'});
      const status = ['observed', 'done'].includes(outcome.status) ? 'ok'
        : ['unknown', 'offline', 'unavailable', 'cancelled', 'busy', 'not_done', 'still_working'].includes(outcome.status) ? outcome.status : 'failed';
      return reply(res, 200, {version: 1, operation, status, result: outcome});
    },
  };
}

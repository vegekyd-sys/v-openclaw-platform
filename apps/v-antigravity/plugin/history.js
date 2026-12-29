// What of the OpenClaw conversation agy has not seen.
//
// /neon shares an OpenClaw session with the other model aliases (/vcc, /vcodex,
// /vds, /deepseek). agy keeps its own conversation and core resumes it with
// only the new message (2026.9.1 execute.runtime: a reused CLI session gets
// `params.prompt`, the OpenClaw history prompt only when it starts fresh, and
// for this backend not even then unless the transcript was compacted). So the
// turns other models had while /neon was away never reached agy, and a new agy
// conversation (first /neon in a session, or a binding core invalidated for
// message-policy / mcp: 15 of 158 /neon turns on V, 2026-12-04..12) started
// with nothing. Feishu groups hid this: they put the last 20 messages into every
// prompt ("Chat history since last reply"); direct chats do not
// (docs/neon-context-switch-20261212.md).
//
// Before each prompt the runtime reads the session's tail through OpenClaw's own
// sessions_history tool on the loopback MCP server agy already uses (sessionKey
// "current": tool messages stripped, secrets redacted, 4000 chars per message)
// and prepends what agy has not seen: after a resumed conversation, everything
// after /neon's last reply; for a new conversation, the tail. Codex does the same
// for /vcodex and /vds (selectNewerVisibleHistoryAfterBinding).

export const BACKEND_PROVIDER = 'antigravity-cli';

export const HISTORY_CATCHUP = Object.freeze({
  // A resumed conversation usually only misses a few turns: read a short tail
  // first, and the long one only when /neon's last reply is not in it.
  probeLimit: 12,
  limit: 60,
  // Newest turns kept within these budgets (characters; CJK is ~1 token each).
  maxChars: 24_000,
  freshMaxChars: 32_000,
  timeoutMs: 4000,
});

const OPEN = '<openclaw_conversation_catchup>';
const CLOSE = '</openclaw_conversation_catchup>';
const OMITTED = '[older turns omitted]';

/** Minimal MCP Streamable HTTP client for one server; keeps its MCP session. */
export function createMcpClient(server, fetchImpl = fetch) {
  const url = server?.url ?? server?.serverUrl;
  const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(server?.headers ?? {}) };
  let session; let ready; let id = 0;
  const post = async (body, timeoutMs) => {
    const res = await fetchImpl(url, { method: 'POST', headers: { ...headers, ...(session ? { 'mcp-session-id': session } : {}) }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    session = res.headers?.get?.('mcp-session-id') ?? session;
    const text = await res.text();
    if (!('id' in body)) return undefined;
    const trimmed = text.trim();
    return trimmed.startsWith('{') ? JSON.parse(trimmed) : JSON.parse(trimmed.split('\n').find((l) => l.startsWith('data:'))?.slice(5) ?? '{}');
  };
  const init = (timeoutMs) => (ready ??= (async () => {
    const r = await post({ jsonrpc: '2.0', id: ++id, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'v-antigravity-history', version: '1' } } }, timeoutMs);
    if (r?.error) throw new Error(`initialize: ${JSON.stringify(r.error).slice(0, 200)}`);
    await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, timeoutMs).catch(() => {});
  })().catch((error) => { ready = undefined; session = undefined; throw error; }));
  return {
    url,
    async callTool(name, args, { timeoutMs = HISTORY_CATCHUP.timeoutMs } = {}) {
      if (!url) throw new Error('MCP server has no url');
      await init(timeoutMs);
      const r = await post({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } }, timeoutMs);
      if (r?.error) { ready = undefined; session = undefined; throw new Error(`${name}: ${JSON.stringify(r.error).slice(0, 200)}`); }
      return r?.result;
    },
  };
}

/** The messages of a sessions_history tool result (its JSON text content). */
export function historyMessages(result) {
  if (Array.isArray(result?.structuredContent?.messages)) return result.structuredContent.messages;
  const text = (result?.content ?? []).find((c) => c?.type === 'text' && typeof c.text === 'string')?.text;
  if (!text) return [];
  try {
    const json = JSON.parse(text);
    return Array.isArray(json?.messages) ? json.messages : [];
  } catch { return []; }
}

/** The visible text of a transcript message (text blocks only; no thinking, tools or images). */
export function messageText(message) {
  const c = message?.content;
  if (typeof c === 'string') return c.trim();
  if (!Array.isArray(c)) return typeof message?.text === 'string' ? message.text.trim() : '';
  return c.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text.trim()).filter(Boolean).join('\n').trim();
}

const squash = (s) => String(s).replace(/\s+/gu, ' ').trim();

/** Whether the prompt already carries this text (a Feishu group's window, core's reseed, or the message itself). */
function inPrompt(prompt, text) {
  const t = squash(text);
  if (!t) return true;
  // A long message is matched by its start and its end, which survive the prompt's own formatting.
  return t.length <= 160 ? prompt.includes(t) : prompt.includes(t.slice(0, 80)) && prompt.includes(t.slice(-80));
}

/** Model switches and their acknowledgements are not conversation. */
function isNoise(message, text) {
  if (message.role === 'assistant' && (message.model === 'gateway-injected' || message.provider === 'openclaw')) return true;
  if (message.role === 'user' && /^(?:[^:：\n]{1,40}[:：]\s*)?\/[A-Za-z][\w-]*(?:\s+\S+)?$/u.test(text)) return true;
  return false;
}

/**
 * What to tell agy. `resumed`: agy has this conversation, so only what came after
 * /neon's last reply; otherwise the tail. `found` is false when a resumed
 * conversation's last reply is not in `messages` (read a longer tail).
 */
export function selectCatchUp(messages, { resumed, prompt = '' }) {
  const all = Array.isArray(messages) ? messages.filter((m) => m && (m.role === 'user' || m.role === 'assistant')) : [];
  let start = 0; let found = !resumed;
  if (resumed) {
    for (let i = all.length - 1; i >= 0; i -= 1) {
      if (all[i].role === 'assistant' && all[i].provider === BACKEND_PROVIDER) { start = i + 1; found = true; break; }
    }
  }
  const flat = squash(prompt);
  const picked = [];
  for (const m of all.slice(start)) {
    const text = messageText(m);
    if (!text || isNoise(m, text) || inPrompt(flat, text)) continue;
    picked.push({ role: m.role, text, timestamp: m.timestamp, provider: m.provider, model: m.model });
  }
  return { found, messages: picked };
}

function stamp(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `[${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}] `;
}

/** The block prepended to the prompt, newest turns kept within maxChars; '' when nothing is missing. */
export function renderCatchUp(picked, { resumed, maxChars }) {
  if (!picked.length) return '';
  const lines = picked.map((m) => `${stamp(m.timestamp)}${m.role === 'user' ? 'User' : `Assistant${m.model ? ` (${m.model})` : ''}`}: ${m.text}`);
  const kept = [];
  let size = 0; let omitted = false;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (size + line.length + 1 > maxChars) {
      // The newest message always goes in, cut from its start if it alone is too long.
      if (!kept.length) kept.unshift(`…${line.slice(-(maxChars - 1))}`);
      omitted = true;
      break;
    }
    kept.unshift(line);
    size += line.length + 1;
  }
  const intro = resumed
    ? 'These turns of this conversation happened on other models since your last reply (oldest first). You did not see them; treat them as part of the conversation and continue from them.'
    : 'This conversation started before this session of yours (other models, or an earlier session of yours). Its latest turns, oldest first; treat them as part of the conversation and continue from them.';
  return [OPEN, intro, ...(omitted ? [OMITTED] : []), ...kept, CLOSE].join('\n');
}

/** The OpenClaw loopback MCP server from the host's MCP config (claude format). */
export function openClawServer(claudeConfig) {
  const servers = Object.entries(claudeConfig?.mcpServers ?? {}).filter(([, s]) => s?.url || s?.serverUrl);
  return (servers.find(([name]) => name === 'openclaw') ?? servers[0])?.[1];
}

/**
 * Reads the session's tail and returns { block, stats }. Never throws: a turn
 * without the catch-up is what /neon did before.
 */
export async function buildCatchUp({ client, resumed, prompt, config = HISTORY_CATCHUP }) {
  const started = Date.now();
  const stats = { mode: resumed ? 'resumed' : 'fresh', window: 0, found: false, messages: 0, chars: 0, ms: 0 };
  // core already reseeded a fresh CLI session from a compacted transcript.
  if (!resumed && prompt.includes('<conversation_history>')) return { block: '', stats: { ...stats, skipped: 'core-reseed' } };
  try {
    const read = async (limit) => {
      stats.window = limit;
      return historyMessages(await client.callTool('sessions_history', { sessionKey: 'current', limit }, { timeoutMs: Math.max(1, config.timeoutMs - (Date.now() - started)) }));
    };
    let messages = await read(resumed ? config.probeLimit : config.limit);
    let pick = selectCatchUp(messages, { resumed, prompt });
    if (resumed && !pick.found && messages.length >= config.probeLimit && config.limit > config.probeLimit) {
      messages = await read(config.limit);
      pick = selectCatchUp(messages, { resumed, prompt });
    }
    const block = renderCatchUp(pick.messages, { resumed, maxChars: resumed ? config.maxChars : config.freshMaxChars });
    Object.assign(stats, { found: pick.found, messages: pick.messages.length, chars: block.length, ms: Date.now() - started });
    return { block, stats };
  } catch (error) {
    return { block: '', stats: { ...stats, ms: Date.now() - started, error: String(error?.message ?? error).slice(0, 160) } };
  }
}

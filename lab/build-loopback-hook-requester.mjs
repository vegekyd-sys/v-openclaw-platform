// Build lab/release-files/loopback-hook-requester/mcp-http-BL3X6y4w.js: V's MCP loopback (the
// path Claude CLI /vcc tool calls take) runs before_tool_call hooks with ctx.requester, the way
// native and Codex runs already do. Source: openclaw-versa
// versa/port-loopback-hook-requester-20261207 (src/gateway/mcp-http.ts, mcp-http.request.ts).
//
// Base = the bytes V runs, release/source-map.json core mcp-http-BL3X6y4w.js c10aece4…
// (versa:647f1203f38, loopback-early-status #573). Read it from V or VLab and pass the dir:
//
//   node lab/build-loopback-hook-requester.mjs --base <dir holding mcp-http-BL3X6y4w.js>
//
// Before shipping, re-read V's live file: if its hash is not c10aece4…, rebuild on those bytes
// (memory release-artifact-rebase-trap).
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const FILE = 'mcp-http-BL3X6y4w.js';
export const BASE_SHA256 = 'c10aece48b15cb8195f6ac51f31758fa65daf6d1e2745e3502f7e793f13e213e';
export const MARKER = 'v-loopback-hook-requester-v1';

const sha = (value) => createHash('sha256').update(value).digest('hex');

function replaceOnce(text, anchor, replacement, label) {
  const parts = text.split(anchor);
  if (parts.length !== 2) throw new Error(`${label}: anchor found ${parts.length - 1} times`);
  return parts.join(replacement);
}

export function patchMcpHttp(original) {
  if (original.includes(MARKER)) throw new Error('already patched');
  let text = original;
  // 1. The helper, next to resolveMcpRequestContext (same module in the dist bundle).
  text = replaceOnce(
    text,
    'function resolveMcpRequestContext(req, cfg, auth) {\n',
    `/** ${MARKER}: the before_tool_call requester for a loopback tool call, shaped like agent-tools.
* Channel, account and sender come only from a Gateway-minted CLI grant (the child cannot rewrite
* it); header-authenticated callers get just the owner bit their bearer token proves. */
function resolveMcpLoopbackHookRequester(context, auth) {
	const trusted = auth.boundClientGrant !== void 0;
	const channel = trusted ? normalizeOptionalString(context.messageProvider) : void 0;
	const accountId = trusted ? normalizeOptionalString(context.accountId) : void 0;
	const senderId = trusted ? normalizeOptionalString(context.channelContext?.sender?.id) : void 0;
	const requester = {
		...channel ? { channel } : {},
		...accountId ? { accountId } : {},
		...senderId ? { senderId } : {},
		...typeof context.senderIsOwner === "boolean" ? { senderIsOwner: context.senderIsOwner } : {}
	};
	return Object.keys(requester).length > 0 ? requester : void 0;
}
function resolveMcpRequestContext(req, cfg, auth) {\n`,
    'helper',
  );
  // 2. Resolve it once per HTTP request, from the same auth the context came from.
  text = replaceOnce(
    text,
    '\t\t\t\tconst requestContext = resolveMcpRequestContext(req, cfg, auth);\n',
    '\t\t\t\tconst requestContext = resolveMcpRequestContext(req, cfg, auth);\n\t\t\t\tconst hookRequester = resolveMcpLoopbackHookRequester(requestContext, auth);\n',
    'request',
  );
  // 3. Hand it to the hooks.
  text = replaceOnce(
    text,
    '\t\t\t\t\t\t\t\tturnSourceThreadId: requestContext.currentThreadTs,\n',
    '\t\t\t\t\t\t\t\tturnSourceThreadId: requestContext.currentThreadTs,\n\t\t\t\t\t\t\t\t...hookRequester ? { requester: hookRequester } : {},\n',
    'hookContext',
  );
  return text;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const at = process.argv.indexOf('--base');
  if (at < 0 || !process.argv[at + 1]) throw new Error(`usage: --base <dir holding ${FILE}>`);
  const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  const original = fs.readFileSync(path.join(path.resolve(process.argv[at + 1]), FILE), 'utf8');
  const before = sha(original);
  if (before !== BASE_SHA256) throw new Error(`Unexpected input checksum for ${FILE}: ${before}`);
  const patched = patchMcpHttp(original);
  const out = 'lab/release-files/loopback-hook-requester';
  fs.mkdirSync(path.join(repo, out), { recursive: true });
  fs.writeFileSync(path.join(repo, out, FILE), patched);
  console.log(JSON.stringify([{ source: `${out}/${FILE}`, target: `openclaw/dist/${FILE}`, before, after: sha(patched) }], null, 2));
}

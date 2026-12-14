import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

// A /vcc (claude-cli) turn on production V sent "Turn yielded." to Feishu group oc_78ba435b as its
// reply (2026-12-14 10:41:48 CST; see lab/release-files/cli-yield-echo/README.md).
//
// sessions_yield returns { status: "yielded", message } ("Turn yielded." when the model passes no
// message). The embedded runner aborts the turn at the yield, so its model never writes after it. A
// Claude CLI turn keeps going after the tool result, so the model writes one more assistant message;
// buildCliRunResult (cli-runner-CQZaLUVE.js) delivered that message as the reply. Opus 5.5 wrote
// "Turn yielded.".
//
// execute.runtime-DRmvah87.js: the loopback capture's onYield keeps the private yield message and
// withExecutionEvidence returns it as yieldMessage. cli-runner-CQZaLUVE.js: a yielded turn whose final
// text is only the yield status or the private message (quotes, emphasis and trailing punctuation
// aside) becomes NO_REPLY, exactly as if the model had written NO_REPLY. A real waiting reply after
// the yield, and the text of any turn that did not yield, are unchanged.
// Source: openclaw-versa versa/port-cli-yield-echo-20261214 @ 4fc83409b05 (on bfcb8cbe429).

export const MARKER = 'cli-yield-echo';
export const sha256 = (value) => createHash('sha256').update(value).digest('hex');

const count = (source, needle) => source.split(needle).length - 1;
const swap = (pairs) => ({
  patch(source) {
    assert(!source.includes(MARKER), 'already patched');
    for (const [before, , what] of pairs) assert.equal(count(source, before), 1, `Expected exactly one ${what}`);
    return pairs.reduce((text, [before, after]) => text.replace(before, after), source);
  },
  unpatch(source) {
    assert(source.includes(MARKER), 'not patched');
    for (const [, after, what] of pairs) assert.equal(count(source, after), 1, `Expected exactly one patched ${what}`);
    return pairs.reduce((text, [before, after]) => text.replace(after, before), source);
  },
});

// ---- execute.runtime-DRmvah87.js (V bytes = cli-subagent-progress, versa:bfcb8cbe429) ----
const YIELD_STATE_BEFORE = '\tlet yieldAcknowledgment;\n';
const YIELD_STATE_AFTER = '\tlet yieldAcknowledgment;\n\t// cli-yield-echo: the private sessions_yield message, to tell an echo of it from a reply\n\tlet yieldMessage;\n';
const ON_YIELD_BEFORE = `\t\t\tonYield: (_message, acknowledgment) => {
\t\t\t\tyielded = true;
\t\t\t\tyieldAcknowledgment = acknowledgment;
`;
const ON_YIELD_AFTER = `\t\t\tonYield: (message, acknowledgment) => {
\t\t\t\tyielded = true;
\t\t\t\tyieldMessage = message;
\t\t\t\tyieldAcknowledgment = acknowledgment;
`;
const EVIDENCE_BEFORE = `\t\t\t\t...yieldAcknowledgment ? { yieldAcknowledgment } : {},
\t\t\t\t...current.didSendViaMessagingTool ? { didSendViaMessagingTool: true } : {},
`;
const EVIDENCE_AFTER = `\t\t\t\t...yieldAcknowledgment ? { yieldAcknowledgment } : {},
\t\t\t\t...yielded && yieldMessage ? { yieldMessage } : {},
\t\t\t\t...current.didSendViaMessagingTool ? { didSendViaMessagingTool: true } : {},
`;

// ---- cli-runner-CQZaLUVE.js (V bytes, stock 9.1 db91.6) ----
export const HELPER_ANCHOR = 'function buildCliRunResult(params) {\n';
export const HELPER = `//#region src/agents/tools/sessions-yield-status.ts (${MARKER})
const SESSIONS_YIELD_DEFAULT_MESSAGE = "Turn yielded.";
const YIELD_ECHO_WRAPPER_CHARS = "\\"'\`*_~「」『』“”‘’()（）[]【】<>";
const YIELD_ECHO_TRAILING_PUNCTUATION = /[\\s.。!！…]+$/u;
function normalizeYieldEchoText(value) {
\tlet text = value.normalize("NFKC").trim();
\tfor (;;) {
\t\tconst before = text;
\t\ttext = text.replace(YIELD_ECHO_TRAILING_PUNCTUATION, "").trim();
\t\twhile (text.length > 0 && YIELD_ECHO_WRAPPER_CHARS.includes(text[0] ?? "")) text = text.slice(1).trim();
\t\twhile (text.length > 0 && YIELD_ECHO_WRAPPER_CHARS.includes(text.at(-1) ?? "")) text = text.slice(0, -1).trim();
\t\tif (text === before) break;
\t}
\treturn text.replace(/\\s+/gu, " ").toLowerCase();
}
/** True when a yielded turn's final text is only the yield status or the private yield message. */
function isSessionsYieldStatusEcho(text, yieldMessage) {
\tif (!text) return false;
\tconst normalized = normalizeYieldEchoText(text);
\tif (!normalized) return false;
\tif (normalized === normalizeYieldEchoText(SESSIONS_YIELD_DEFAULT_MESSAGE)) return true;
\tconst privateMessage = yieldMessage ? normalizeYieldEchoText(yieldMessage) : "";
\treturn privateMessage.length > 0 && normalized === privateMessage;
}
//#endregion
`;
const TEXT_BEFORE = `\tconst runParams = context.params;
\tconst text = output.text?.trim();
\tconst rawText = output.rawText?.trim();
\tconst sourceReplyMirror = resolveCliSourceReplyMirror({`;
const TEXT_AFTER = `\tconst runParams = context.params;
\tconst finalText = output.text?.trim();
\t// ${MARKER}: a Claude CLI turn keeps going after sessions_yield returns, so the model writes one
\t// more message. When it only repeats the yield status or the private yield message, the turn
\t// ended silently: NO_REPLY instead of sending "Turn yielded." to the chat (V, 2026-12-14).
\tconst text = output.yielded === true && isSessionsYieldStatusEcho(finalText, output.yieldMessage) ? SILENT_REPLY_TOKEN : finalText;
\tconst rawText = output.rawText?.trim();
\tconst sourceReplyMirror = resolveCliSourceReplyMirror({`;

export const FILES = {
  'execute.runtime-DRmvah87.js': {
    before: '2cb9b0e9ba7706db85dd322a3b98e48740cfbe68c2db283a0046778ef6b419d5',
    ...swap([
      [YIELD_STATE_BEFORE, YIELD_STATE_AFTER, 'yield state'],
      [ON_YIELD_BEFORE, ON_YIELD_AFTER, 'loopback onYield'],
      [EVIDENCE_BEFORE, EVIDENCE_AFTER, 'yield execution evidence'],
    ]),
  },
  'cli-runner-CQZaLUVE.js': {
    before: '014de572e871b386877edb5c12f2d6fe1d12e021e30a3766c2da5e9adb0e550b',
    ...swap([
      [HELPER_ANCHOR, `${HELPER}${HELPER_ANCHOR}`, 'buildCliRunResult'],
      [TEXT_BEFORE, TEXT_AFTER, 'CLI final text'],
    ]),
  },
};

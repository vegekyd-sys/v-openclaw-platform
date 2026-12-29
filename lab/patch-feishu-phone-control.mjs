// Keep the existing opt-in for a single ordinary DM reply across the MCP
// rename. Authentication and owner checks live in v-node-tool-guard.
import assert from 'node:assert/strict';

export function patchFeishuPhoneControl(source) {
  const previous = 'if (payload.name === "iphone_ask_poki" && params.sessionKey &&';
  const current = 'if ((payload.name === "iphone_control" || payload.name === "iphone_ask_poki") && params.sessionKey &&';
  assert.equal(source.split(previous).length, 2, 'Unexpected Feishu iPhone dispatcher');
  assert(!source.includes(current), 'Already updated');
  return source.replace(previous, current);
}

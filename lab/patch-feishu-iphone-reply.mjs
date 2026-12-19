// This is a presentation choice, never a permission check. It only opts an
// explicitly configured direct conversation into ordinary Feishu posts when
// the phone is actually being used. Do not drop or replace a visible card.
import assert from 'node:assert/strict';

export const MARKER = 'v-feishu-iphone-reply-v1';
export function patchFeishuIphoneReply(source) {
  assert(!source.includes(MARKER), 'iPhone presentation patch already present');
  const once = (before, after) => {
    assert.equal(source.split(before).length, 2, 'Feishu dispatcher has changed: ' + before);
    source = source.replace(before, () => after);
  };
  once('const renderMode = account.config?.renderMode ?? "auto";',
    'let renderMode = account.config?.renderMode ?? "auto";');
  once('const streamingEnabled = !requiredMentionTargets?.length && resolveChannelPreviewStreamMode(',
    'let streamingEnabled = !requiredMentionTargets?.length && resolveChannelPreviewStreamMode(');
  const tool = 'onToolStart: previewStreamingEnabled ? (payload) => {';
  once(tool, `${tool}
        // ${MARKER}. A precreated CardKit entity is invisible. Leave it
        // unreferenced, just as when a turn has no streaming output.
        if (payload.name === "iphone_ask_poki" && params.sessionKey &&
            params.sessionKey === process.env.OPENCLAW_FEISHU_IPHONE_DM &&
            params.sessionKey.includes(":feishu:direct:") && !params.boundTaskPresentation &&
            !streaming && !streamingStartPromise && !visibleReplySent &&
            !streamText && !reasoningText && !vProgressText) {
          renderMode = "raw";
          streamingEnabled = false;
          return false;
        }`);
  return source;
}

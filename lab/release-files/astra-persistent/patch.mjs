// OpenClaw 2026.9.1. Transform an isolated staging tree, never a running installation.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';

// Registered on the same authorized, text-command path as /astra. Do not interpret
// directives embedded in the task, a quote, another agent's message or a filename.
export function parseAstraMode(text) {
  const m = /^\s*\/(astrap|persistent|astra)(?=\s|$)\s*([\s\S]*)$/i.exec(text);
  if (!m) return;
  const name = m[1].toLowerCase();
  const body = m[2].trim();
  if (name === 'astra' && body) return;
  const off = name === 'astra' || (name === 'persistent' && /^off$/i.test(body));
  const task = off ? '' : body;
  return { task, once: Boolean(task), level: off ? 'high' : 'persistent' };
}

export function routeAstraMode(params, clearInlineDirectives) {
  if (!params.canInterpretTextDirectives || !params.isAuthorizedSender || params.nativeCommand ||
      !params.modelAliases.some(alias => alias.toLowerCase() === 'astra')) return;
  const mode = parseAstraMode(params.commandText);
  if (!mode) return;
  const directives = {
    ...clearInlineDirectives(mode.task),
    hasModelDirective: true, modelDirectiveSource: 'alias', rawModelDirective: 'astra',
    modelScope: 'session', hasThinkDirective: true, thinkLevel: mode.level,
    rawThinkLevel: mode.level, astraMode: mode
  };
  // Keep any channel-provided history or attachment context in the agent text.
  const raw = params.agentText || params.commandText;
  const start = raw.lastIndexOf(params.commandText.trim());
  const cleanedBody = start < 0 ? raw : raw.slice(0, start) + mode.task + raw.slice(start + params.commandText.trim().length);
  return {directives, cleanedBody, hasInlineStatus: false, unauthorizedReasoningDirectiveAttempt: false};
}

export function sleepProgress(item, now = Date.now()) {
  const ms = item.durationMs;
  if (!Number.isSafeInteger(ms) || ms <= 0 || ms > 86400000) return '💤 Persistent 等待中，可直接发消息唤醒。';
  const wake = new Date(now + ms).toLocaleTimeString('zh-CN', {timeZone:'Asia/Shanghai', hour12:false});
  return '💤 Persistent 等待中，预计北京时间 ' + wake + ' 继续。发消息可提前唤醒，/stop 停止任务。';
}

function once(src, before, after) {
  assert.equal(src.split(before).length, 2, 'ambiguous or missing anchor: ' + before.slice(0,70));
  return src.replace(before, () => after);
}
function insert(src, before, extra) { return once(src,before,before+'\n'+extra); }
export const changes = {
  'core/get-reply-CqW1y05D.js': src => {
    const anchor = 'function resolveReplyDirectiveRouting(params) {';
    src = once(src,anchor,parseAstraMode+'\n'+routeAstraMode+'\n'+anchor+'\n\tconst astra = routeAstraMode(params, clearInlineDirectives);\n\tif (astra) return astra;');
    // Unlike normal thinking levels, do not carry Persistent to a different model.
    return insert(src,'let { directives } = routedDirectives;',`\tif (targetSessionEntry?.thinkingLevel === "persistent" && isModelSelectionDirective(directives) && !directives.hasThinkDirective && command.isAuthorizedSender) {
      directives = { ...directives, hasThinkDirective: true, clearThinkLevel: true };
    }`);
  },
  'core/directive-handling.impl-CoR1-5xR.js': src => {
    // Run the original model policy, lock, profile, runtime and effort validation.
    // A one-shot changes only the run, before any session write or switch event.
    src = insert(src,'const thinkingRuntime = resolveThinkingRuntime(prospectiveSessionEntry);',`\tif (directives.astraMode && (!modelSelection || resolvedProvider !== "openai" || resolvedModel !== "gpt-6.3-astra" || thinkingRuntime !== "codex")) return rejectModelTransaction("需要使用 Codex 的 Astra 6.3，当前会话无法切换。");`);
    src = insert(src,'const nextThinkLevel = directives.hasThinkDirective ? directives.thinkLevel : sessionEntry?.thinkingLevel ?? currentThinkLevel;',`\tif (directives.astraMode?.once) {
      if (!params.persistenceState) return rejectModelTransaction("请在 /persistent 后填写任务。");
      params.persistenceState.outcome = {kind:"applied", provider:resolvedProvider, model:resolvedModel, modelCatalog:thinkingCatalog};
      return;
    }`);
    return insert(src,'const ack = parts.join(" ").trim();',`\tif (directives.astraMode) return {text: directives.astraMode.level === "persistent"
      ? "已切换至 Astra 6.3 ∞ Persistent。当前会话持续生效，/stop 停止任务，/astra 恢复 High。"
      : "已切换至 Astra 6.3 · High。"};`);
  },
  'core/thinking.shared-bHYuuc1L.js': src => insert(once(src,'ultra: 80','ultra: 80,\n\tpersistent: 90'),
    'if (collapsed === "ultra") return "ultra";','\tif (key === "persistent") return "persistent";'),
  'core/thinking-DxxV8Ztb.js': src => {
    const anchor = 'function resolveThinkingProfile(params) {';
    return once(src,anchor,`${anchor}
    const profile = resolveStandardThinkingProfile(params);
    if (params.provider === "openai" && params.model === "gpt-6.3-astra" && params.agentRuntime === "codex" && profile.levels.some(l => l.id === "high")) appendProfileLevel(profile, "persistent");
    return profile;
}
function resolveStandardThinkingProfile(params) {`);
  },
  'codex/thread-lifecycle-DAcEJ_Om.js': src => insert(src,'function resolveCodexAppServerReasoningEffort(params) {',
    '\tif (params.thinkLevel === "persistent" && params.modelId === "gpt-6.3-astra") return "persistent";'),
  'codex/run-attempt-D1hJO4fX.js': src => {
    const marker = 'async handleItemStarted(params) {\n\t\tconst item = readItem(params.item);';
    src = insert(src,marker,`\t\tif (item?.type === "sleep" && this.params.thinkLevel === "persistent") {
      this.assistantProjection.emitCommentaryProgress({itemId:"astra-wait:"+this.turnId, text:sleepProgress(item), phase:"end"});
    }`);
    src = insert(src,'async handleItemCompleted(params) {\n\t\tconst item = readItem(params.item);',`\t\tif (item?.type === "sleep" && this.params.thinkLevel === "persistent" && !this.projectionClosed) {
      this.assistantProjection.emitCommentaryProgress({itemId:"astra-wait:"+this.turnId, text:"∞ Persistent 已唤醒，继续处理。", phase:"end"});
    }`);
    return src + '\n' + sleepProgress + '\n';
  },
};

export function patch({core,codex}) {
  const hash = text => createHash('sha256').update(text).digest('hex');
  const edits = Object.entries(changes).map(([target, transform]) => {
    const [layer, file] = target.split('/');
    const dest = path.join({core,codex}[layer],file);
    const src = fs.readFileSync(dest,'utf8');
    const next = transform(src);
    return {target,dest,next,before:hash(src),after:hash(next)};
  });
  for (const {dest,next} of edits) fs.writeFileSync(dest,next);
  return edits.map(({target,before,after}) => ({target,before,after}));
}

// Session keys and the labels people see for them (design §7.1).
//
//   agent:<agentId>:<channel>:<direct|dm|group|channel>:<peer>[:…]   a chat on a channel
//   agent:<agentId>:main                                             V 主会话
//   agent:<agentId>:cron:…                                           定时任务
//   agent:<agentId>:webchat:… / :ios:… / :app:…                      V App
//   agent:<agentId>:subagent:… / …:run:… / hook:…                    not handled by the plugin

import { CHANNEL_ALIASES, bridgeChannelOf } from "./contracts.js";
import { clip } from "./visible.js";

export { bridgeChannelOf };

/** True when two delivery channel ids name the same channel ("dingtalk-connector" = "dingtalk"). */
export function sameChannel(a, b) {
  return Boolean(a) && Boolean(b) && bridgeChannelOf(a) === bridgeChannelOf(b);
}

export const LABEL_MAX = 24;

/** Parse a session key; never throws. */
export function parseSessionKey(sessionKey) {
  const key = String(sessionKey ?? "");
  const parts = key.split(":");
  if (parts[0] !== "agent" || !parts[1]) {
    return { key, agentId: null, kind: key.startsWith("hook:") ? "hook" : "other" };
  }
  const agentId = parts[1];
  const rest = parts.slice(2);
  if (rest.includes("subagent")) return { key, agentId, kind: "subagent" };
  if (rest.includes("run")) return { key, agentId, kind: "run" };
  if (rest[0] === "hook") return { key, agentId, kind: "hook" };
  if (rest.length === 1 && rest[0] === "main") return { key, agentId, kind: "main" };
  if (rest[0] === "cron") return { key, agentId, kind: "cron" };
  if (["webchat", "ios", "app", "android", "macos"].includes(rest[0])) return { key, agentId, kind: "app" };
  if (rest.length >= 3 && /^(direct|dm|group|channel)$/iu.test(rest[1])) {
    const direct = /^(direct|dm)$/iu.test(rest[1]);
    return { key, agentId, kind: "channel", channel: rest[0].toLowerCase(), chatType: direct ? "direct" : "group", peer: rest[2] };
  }
  return { key, agentId, kind: "other" };
}

/**
 * An isolated cron run, `agent:<agentId>:cron:<jobId>:run:<runId>`, or null. Such a run cannot take a
 * result back (it has ended by then); the engine hands it to the job's owner chat (engine._cronOrigin).
 */
export function parseCronRunKey(sessionKey) {
  const m = /^agent:([^:]+):cron:([^:]+):run:([^:]+)$/u.exec(String(sessionKey ?? ""));
  return m ? { agentId: m[1], jobId: m[2], runId: m[3] } : null;
}

/**
 * Session key of a cron job's chat: its owner session when that is a chat of the same agent, else a
 * Feishu delivery target (`oc_…` group, `ou_…` direct). Null when the job names no chat.
 */
export function cronJobChatKey(job, agentId) {
  const owner = job?.owner?.sessionKey;
  if (typeof owner === "string" && owner) {
    const p = parseSessionKey(owner);
    return p.kind === "channel" && p.agentId === agentId ? owner : null;
  }
  const d = job?.delivery;
  if (d?.channel !== "feishu" || typeof d.to !== "string") return null;
  const to = d.to.replace(/^(chat|user|group):/u, "");
  if (/^oc_[0-9a-f]+$/u.test(to)) return `agent:${agentId}:feishu:group:${to}`;
  if (/^ou_[0-9a-f]+$/u.test(to)) return `agent:${agentId}:feishu:direct:${to}`;
  return null;
}

// Stream jobs whose source script says where the run came from: the X @ mention watcher → 「来自 X」.
const CRON_SOURCES = Object.freeze([{ re: /x-mention-bridge/u, tag: "来自 X" }]);

/** 「来自 …」 line of a request a cron run sent on behalf of its job's chat. */
export function cronOriginTag(job) {
  const command = Array.isArray(job?.schedule?.command) ? job.schedule.command.join(" ") : "";
  const known = CRON_SOURCES.find((s) => s.re.test(command));
  if (known) return known.tag;
  const name = String(job?.name ?? "").split(/[｜|]/u)[0].replace(/\s+/gu, " ").trim();
  return name ? `来自定时任务「${clip(name, 16)}」` : "来自定时任务";
}

/** A voice call's run (GPT Live consult tasks use the run id prefix voice-product-task). */
export function isVoiceRequester({ sessionKey, runId } = {}) {
  if (typeof runId === "string" && runId.startsWith("voice-product-task:")) return true;
  return /^agent:[^:]+:explicit:gpt-live-h5-/u.test(String(sessionKey ?? ""));
}
export const VOICE_ORIGIN_TAG = "来自语音";

/** Requester sessions the plugin leaves to the core's v2 path (§6.2). */
export function isUnsupportedRequester(sessionKey) {
  const p = parseSessionKey(sessionKey);
  return p.kind === "subagent" || p.kind === "run" || p.kind === "hook" || p.kind === "cron";
}
/** Targets the plugin leaves to the core (sub-agents, run-scoped and hook sessions). */
export function isUnsupportedTarget(sessionKey) {
  const p = parseSessionKey(sessionKey);
  return p.kind === "subagent" || p.kind === "run" || p.kind === "hook" || p.agentId === null;
}

/**
 * `commands.ownerAllowFrom` ids of one channel, without the "feishu:" prefix. A channel's aliases
 * count too: DingTalk owners are listed as "dingtalk-connector:<staffId>" (review-dingtalk).
 */
export function ownerIdsFor(cfg, channel) {
  const list = cfg?.commands?.ownerAllowFrom;
  if (!Array.isArray(list) || !channel) return [];
  const canonical = bridgeChannelOf(channel);
  const prefixes = [canonical, ...Object.keys(CHANNEL_ALIASES).filter((alias) => CHANNEL_ALIASES[alias] === canonical)].map((c) => `${c}:`);
  const ids = [];
  for (const e of list) {
    if (typeof e !== "string") continue;
    const prefix = prefixes.find((p) => e.toLowerCase().startsWith(p));
    const id = prefix ? e.slice(prefix.length).trim() : "";
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

function agentName(agentId, agentNames) {
  return (agentNames && typeof agentNames[agentId] === "string" && agentNames[agentId]) || agentId;
}

/**
 * The label of a session as a person in `viewerAgentId`'s chats would read it:
 *   1. the group name (route.label from getChatInfo), the entry's subject or its label (never the
 *      core's displayName, an id-like "<provider>:g-<slug>");
 *   2. the owner's direct chat: 「{ownerName} 私聊」;
 *   3. anyone else's direct chat: 「一个私聊」 (never who);
 *   4. main 「V 主会话」, cron 「定时任务」, webchat/iOS 「V App」.
 * Another agent's session gets 「{agentName} · 」 in front. ≤ 24 characters.
 */
export function sessionLabel({ sessionKey, route, entry, ownerName = "Tianyi", ownerIds = [], viewerAgentId, agentNames } = {}) {
  const p = parseSessionKey(sessionKey);
  let base;
  if (p.kind === "channel" || route) {
    const chatType = route?.chatType ?? p.chatType;
    if (chatType === "direct") {
      const peer = route?.peerId ?? p.peer;
      const owner = route?.humans === "owner_only" || (peer && ownerIds.includes(peer));
      base = owner ? `${ownerName} 私聊` : "一个私聊";
    } else {
      // Never entry.displayName: 9.1 builds it as "<provider>:g-<slug>" (buildGroupDisplayName), an id,
      // which the R2 candidate showed in WeCom hand-back lines as 「wecom:g-wrgrprooma0isr2」.
      base = route?.label || entry?.subject || entry?.label || "一个群聊";
    }
  } else if (p.kind === "main") base = "V 主会话";
  else if (p.kind === "cron") base = "定时任务";
  else if (p.kind === "app") base = "V App";
  else base = entry?.subject || entry?.displayName || entry?.label || "一个会话";
  const prefix = viewerAgentId && p.agentId && p.agentId !== viewerAgentId ? `${agentName(p.agentId, agentNames)} · ` : "";
  return clip(`${prefix}${String(base).replace(/\s+/gu, " ").trim()}`, LABEL_MAX);
}

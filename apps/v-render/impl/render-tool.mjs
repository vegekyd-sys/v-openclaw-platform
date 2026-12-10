// `v_card`: sends a card a node tool prepared into the conversation the turn came from. The
// Gateway-side half of every rich node tool: node tools (apps/v-tool-host) cannot know the
// conversation or hold the bot's credentials, so they write a render request into the spool and
// return its ref; this tool runs as an ordinary plugin tool in every runtime (worker, Codex for
// /vds and /vcodex, the claude-cli loopback for /vcc), where the tool context names the channel,
// the target and the account.
//
// Runs behind the hot-swap shell (plugin `v-render`): build.mjs copies this file as
// releases/<rev>/impl.mjs next to spool.mjs and feishu.mjs. The tool's name and schema never
// change, so installing it is the last Gateway restart rich node tools need.
//
// Rules: a ref is used once (the first call in any process wins) and expires (15 min by default);
// a ref from a tool that the node tool policy does not make public only renders for the owner;
// Feishu gets the card, any other channel gets {sent:false, text} for the model to send. Pictures
// are uploaded as the bot; one that is not there within imageWaitMs is left out and patched into
// the same card when it arrives. Never throws; never logs card content or people.
import fs from "node:fs";

import { FeishuApi, feishuCredentials, feishuReceiver } from "./feishu.mjs";
import { claimRender, readImage, readRender, resolveImages, waitImage } from "./spool.mjs";

const result = (text, details) => ({ content: [{ type: "text", text }], details });
const glob = (pattern, name) => new RegExp(`^${String(pattern).toLowerCase().replace(/[.+?^${}()|[\]\\]/gu, "\\$&").replace(/\*/gu, ".*")}$`, "u").test(String(name).toLowerCase());

/** The conversation of this turn: {channel, target, accountId, via} from the tool context. */
export function conversationOf(ctx = {}) {
  const dc = ctx.deliveryContext ?? {};
  const fromKey = /:(feishu|lark|telegram|dingtalk|wecom|discord|slack):(?:group|direct|dm|channel):([^:]+)$/u.exec(String(ctx.sessionKey ?? ""));
  const channel = [ctx.messageChannel, dc.channel, fromKey?.[1]].find((c) => typeof c === "string" && c.trim())?.trim() ?? "";
  if (typeof dc.to === "string" && dc.to.trim()) return { channel, target: dc.to.trim(), accountId: dc.accountId ?? ctx.agentAccountId, via: "deliveryContext" };
  if (fromKey) return { channel, target: fromKey[2], accountId: dc.accountId ?? ctx.agentAccountId, via: "sessionKey" };
  return { channel, target: "", accountId: dc.accountId ?? ctx.agentAccountId, via: "none" };
}

/** p2p | group for this conversation: the session key says so; else a user target is a DM. */
export function chatTypeOf(ctx = {}, receiver = null) {
  const kind = /:(?:feishu|lark):(group|direct|dm|channel):/u.exec(String(ctx.sessionKey ?? ""))?.[1];
  if (kind) return kind === "group" || kind === "channel" ? "group" : "p2p";
  return receiver?.receiveIdType === "open_id" ? "p2p" : "group";
}

/**
 * Every native card callback (value {oc: "ocf1", ...}) gets the conversation it was sent into: c.t
 * (p2p | group) so the tap goes back to the same session without asking Feishu what the chat is,
 * and c.h (the chat id) in a group so a forwarded card cannot be tapped elsewhere. A value that
 * already has them keeps its own.
 */
export function stampCallbacks(card, { chatType, chatId } = {}) {
  const walk = (node) => {
    if (Array.isArray(node)) return node.map(walk);
    if (!node || typeof node !== "object") return node;
    const out = {};
    for (const [k, v] of Object.entries(node)) out[k] = walk(v);
    if (out.oc === "ocf1" && typeof out.k === "string") {
      const c = { ...(out.c && typeof out.c === "object" ? out.c : {}) };
      if (chatType && !c.t) c.t = chatType;
      if (chatType === "group" && chatId && !c.h) c.h = chatId;
      out.c = c;
    }
    return out;
  };
  return walk(card);
}

function readPolicy(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}

export async function createImpl({ config = {}, host = {}, store = {}, logger, fetchImpl = globalThis.fetch, now = Date.now } = {}) {
  store.apis ??= new Map(); // appId -> FeishuApi (keeps the tenant token)
  store.pending ??= new Set(); // late pictures still being patched in (tests wait on these)
  const spool = config.spoolDir;
  const waitMs = config.imageWaitMs ?? 2500;
  const patchMs = config.imagePatchMs ?? 45_000;
  const log = (msg) => logger?.info?.(`v-render: ${msg}`);

  function allowed(request, ctx) {
    if (!config.policyFile || config.ownerOnlyUnlessPublic === false) return { ok: true, why: "no-policy" };
    const policy = readPolicy(config.policyFile);
    const isPublic = (policy?.public ?? []).some((p) => glob(p, request.tool));
    if (isPublic) return { ok: true, why: "public" };
    if (ctx?.senderIsOwner === true) return { ok: true, why: "owner" };
    return { ok: false, why: "owner-only" };
  }

  async function upload(api, request, names, ms) {
    const keys = {}, why = {};
    await Promise.all(names.map(async (name) => {
      const found = await waitImage(spool, request.ref, name, ms);
      if (!found) return;
      if (found.failed) { why[name] = found.failed; return; }
      try { keys[name] = await api.uploadImage(found.bytes, `${name}.${found.ext}`); }
      catch (error) { why[name] = /failed: (\S+)/u.exec(String(error?.message))?.[1] ?? "upload-failed"; }
    }));
    return { keys, why };
  }

  return {
    tools: {
      async v_card(ctx, _toolCallId, params = {}) {
        if (!spool) return result("v_card 没配置 spoolDir。", { ok: false, error: "no-spool" });
        const ref = String(params?.ref ?? "").trim().toLowerCase();
        const { request, error } = readRender(spool, ref, { now });
        if (error) return result(error === "expired" ? "这张卡片已过期，重新调用原来的工具生成。" : "没有这个 ref。只用工具结果里给出的 ref，不要自己编。", { ok: false, error });
        const gate = allowed(request, ctx);
        if (!gate.ok) return result("这张卡片只能发给本人。", { ok: false, error: gate.why });
        const conv = conversationOf(ctx);
        const receiver = conv.channel === "feishu" && request.feishu ? feishuReceiver(conv.target) : null;
        const creds = receiver ? feishuCredentials(ctx?.config ?? ctx?.runtimeConfig ?? host.config, conv.accountId) : null;
        if (!receiver || !creds) {
          return result(`这个对话发不了卡片（${conv.channel || "没有渠道"}）。把下面的文字发给用户：\n${request.text}`, { ok: true, sent: false, channel: conv.channel || null, via: conv.via, text: request.text });
        }
        if (!claimRender(spool, ref)) return result("这张卡片已经发过了，不用再发。", { ok: true, sent: false, error: "already-sent" });
        const started = now();
        try {
          let api = store.apis.get(creds.appId);
          if (!api || api.appSecret !== creds.appSecret || api.host !== creds.host) { api = new FeishuApi({ ...creds, fetchImpl, now }); store.apis.set(creds.appId, api); }
          const chatType = chatTypeOf(ctx, receiver);
          const card = stampCallbacks(request.feishu, { chatType, chatId: receiver.receiveIdType === "chat_id" ? receiver.receiveId : null });
          const first = await upload(api, request, request.images, waitMs);
          const messageId = await api.sendCard(receiver, resolveImages(card, first.keys));
          const late = request.images.filter((n) => !first.keys[n] && !first.why[n]);
          if (late.length) {
            // Patch the same card when the rest arrive (or give up after patchMs).
            const patch = upload(api, request, late, patchMs).then(async (more) => {
              const keys = { ...first.keys, ...more.keys };
              if (Object.keys(more.keys).length) await api.patchCard(messageId, resolveImages(card, keys));
              log(`patched ${messageId.slice(-6)} images=${Object.keys(more.keys).length}/${late.length}`);
            }).catch(() => null);
            store.pending.add(patch);
            patch.finally(() => store.pending.delete(patch));
          }
          log(`sent tool=${request.tool} via=${conv.via} chat=${chatType} images=${Object.keys(first.keys).length}/${request.images.length}${late.length ? ` later=${late.length}` : ""} ms=${now() - started}`);
          return result("卡片已发出。不用再把卡片里的内容重复一遍。", { ok: true, sent: true, channel: conv.channel, via: conv.via, messageId, images: Object.keys(first.keys).length, later: late.length, ...(Object.keys(first.why).length ? { imageWhy: first.why } : {}), ms: now() - started });
        } catch (error) {
          const code = /feishu (\w+ \S+) failed: (\S+)/u.exec(String(error?.message))?.slice(1).join(" ") ?? "send-failed";
          try { fs.rmSync(`${spool}/${ref}.sent`, { force: true }); } catch { /* let a retry try again */ }
          return result(`卡片没发出去（${code}）。把下面的文字发给用户：\n${request.text}`, { ok: false, sent: false, error: code, text: request.text });
        }
      },
    },
    async selfTest() {
      const card = resolveImages({ schema: "2.0", body: { elements: [{ tag: "img", img_key: "@v-image:map" }, { tag: "interactive_container", elements: [{ tag: "img", img_key: "@v-image:x" }] }, { tag: "markdown", content: "a" }] } }, { map: "img_1" });
      if (card.body.elements.length !== 2 || card.body.elements[0].img_key !== "img_1") throw new Error("resolveImages is off");
      if (conversationOf({ sessionKey: "agent:a:feishu:group:oc_1" }).target !== "oc_1") throw new Error("conversationOf is off");
      if (readImage("/nonexistent", "0".repeat(32), "map") !== null) throw new Error("readImage is off");
    },
  };
}

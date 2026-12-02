// Sends the V Browser connect link straight to the person who asked for it,
// in their private chat, so the link never passes through the model: GPT
// models (OpenClaw's credential-safety prompt forbids echoing pairing codes)
// refuse to relay it, and a link in the model's reply would also land in the
// transcript, Memory and compaction summaries.
//
//   Feishu      a native card (schema 2.0) sent as the same bot app through
//               the Open API, from whichever process runs the tool.
//   Telegram,   `openclaw message send` (the path V's handoff card and Night
//   DingTalk,   Shift use), as plain text.
//   WeCom, …
//   anything    not delivered here: v_browser_pair falls back to handing the
//   else        link to the model, as before.
import { execFile } from "node:child_process";

import { renderCard } from "./card-templates.js";

const FEISHU_HOSTS = { feishu: "https://open.feishu.cn", lark: "https://open.larksuite.com" };

/** Channels the link goes to directly by default. Feishu: native card; the others: `openclaw message send`. */
export const DIRECT_SEND_CHANNELS = ["feishu", "telegram", "dingtalk-connector", "wecom", "slack", "discord"];

/** App credentials of the Feishu account this conversation runs on, from the Gateway config. */
export function feishuCredentials(config, accountId) {
  const channel = config?.channels?.feishu;
  if (!channel || typeof channel !== "object") return null;
  const account = accountId && channel.accounts && typeof channel.accounts === "object" ? channel.accounts[accountId] : null;
  const pick = (key) => (typeof account?.[key] === "string" && account[key]) || (typeof channel[key] === "string" && channel[key]) || null;
  const appId = pick("appId");
  const appSecret = pick("appSecret");
  if (!appId || !appSecret) return null;
  const domain = pick("domain") ?? "feishu";
  return { appId, appSecret, host: FEISHU_HOSTS[domain] ?? (String(domain).startsWith("https://") ? domain : FEISHU_HOSTS.feishu) };
}

/** "user:ou_x" | "feishu:ou_x" | "ou_x" -> the Feishu open_id receiver; anything else (a group) -> null. */
export function feishuDirectReceiver(target) {
  const id = String(target ?? "").trim().replace(/^(feishu|lark|user|open_id):/iu, "");
  return /^ou_[A-Za-z0-9_-]+$/u.test(id) ? { receiveIdType: "open_id", receiveId: id } : null;
}

/** Where the private chat is: its channel, the person's id there, the account. Null when unknown. */
export function privateChatOf(context = {}) {
  const channel = typeof context.messageChannel === "string" ? context.messageChannel.trim().toLowerCase() : "";
  const to = typeof context.deliveryContext?.to === "string" ? context.deliveryContext.to.trim() : "";
  const sender = typeof context.requesterSenderId === "string" ? context.requesterSenderId.trim() : "";
  const target = to || sender;
  if (!channel || !target) return null;
  const accountId = typeof context.deliveryContext?.accountId === "string" && context.deliveryContext.accountId
    ? context.deliveryContext.accountId
    : undefined;
  return { channel, target, accountId };
}

const minutesLeft = (expiresAt, now) => Math.max(1, Math.round((Number(expiresAt) - now) / 60_000));

// One short line under the button (Tianyi, after seeing the card on a phone:
// the three steps and notes were too much). The pairing page walks through the rest.
function hint(expiresAt, now) {
  return `用电脑上的 Chrome 打开，按页面提示装好插件、点「连接」即可 · ${minutesLeft(expiresAt, now)} 分钟内有效`;
}

/**
 * The Feishu card, from templates/feishu-pairing-card.json (read now, from
 * `templateDirs` in order, else the built-in copy): header 连接你的 Chrome
 * with how long it lasts, at most three steps, the 在 Chrome 中打开 button, and
 * (folded under 打不开？) the link to copy and the bare code.
 */
export function feishuPairingCard({ pairingUrl, manualPairingString, expiresAt, now = Date.now(), templateDirs = [], onTemplateError }) {
  return renderCard("feishu-pairing-card", { pairingUrl, manualPairingString, minutes: minutesLeft(expiresAt, now) }, { dirs: templateDirs, onError: onTemplateError }).card;
}

/** The same message as plain text, for channels without the Feishu card. */
export function pairingText({ pairingUrl, manualPairingString, expiresAt, now = Date.now() }) {
  const lines = [`连接你的 Chrome：${pairingUrl}`, hint(expiresAt, now)];
  if (manualPairingString) lines.push(`打不开时，在 V Browser 插件里粘贴配对码：${manualPairingString}`);
  return lines.join("\n");
}

async function tenantToken({ creds, fetchImpl }) {
  const tokenRes = await fetchImpl(`${creds.host}/open-apis/auth/v3/tenant_access_token/internal`, {
    method: "POST",
    headers: { "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify({ app_id: creds.appId, app_secret: creds.appSecret }),
    signal: AbortSignal.timeout(15_000),
  });
  const token = await tokenRes.json().catch(() => ({}));
  if (token.code !== 0 || !token.tenant_access_token) {
    throw new Error(`feishu token failed: ${token.code ?? tokenRes.status} ${token.msg ?? ""}`.trim());
  }
  return token.tenant_access_token;
}

async function sendFeishuCard({ creds, receiver, card, fetchImpl }) {
  const token = await tenantToken({ creds, fetchImpl });
  const res = await fetchImpl(`${creds.host}/open-apis/im/v1/messages?receive_id_type=${receiver.receiveIdType}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify({ receive_id: receiver.receiveId, msg_type: "interactive", content: JSON.stringify(card) }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.code !== 0) {
    throw new Error(`feishu message send failed: ${body.code ?? res.status} ${body.msg ?? ""}`.trim());
  }
  return body.data?.message_id ?? null;
}

/** Replace a sent card's content (the card has config.update_multi). */
async function updateFeishuCard({ creds, messageId, card, fetchImpl }) {
  const token = await tenantToken({ creds, fetchImpl });
  const res = await fetchImpl(`${creds.host}/open-apis/im/v1/messages/${encodeURIComponent(messageId)}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify({ content: JSON.stringify(card) }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.code !== 0) {
    throw new Error(`feishu card update failed: ${body.code ?? res.status} ${body.msg ?? ""}`.trim());
  }
}

/**
 * After the card is sent, watch the person's devices until the code is used
 * or expires, then turn the card into 已连接 ✓ or 已过期 in place. Connected
 * = one of the person's devices is online and connected at or after
 * `issuedAt` (the Broker sets lastSeenAt when a device connects): a new
 * Chrome, or the same, already connected Chrome pairing again with this
 * code. A device that merely stays online does not count. (An unrelated
 * reconnect inside the 10 minutes also counts; rare and harmless.)
 * Best effort: runs in this process only (an agent worker that exits takes
 * it along, and the card then simply stays as sent). Returns a stop function.
 */
export function followPairingCard({
  listDevices, issuedAt, messageId, creds, expiresAt, templateDirs = [], logger,
  fetchImpl = globalThis.fetch, pollMs = 5_000, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout,
}) {
  if (!Number.isFinite(issuedAt)) throw new TypeError("issuedAt is required");
  let timer = null;
  let stopped = false;
  const finish = async (name, vars) => {
    stopped = true;
    try {
      const { card } = renderCard(name, vars, { dirs: templateDirs, onError: (message) => logger?.warn?.(`V Browser card template: ${message}`) });
      await updateFeishuCard({ creds, messageId, card, fetchImpl });
      logger?.info?.(`V Browser: pairing card updated (${name})`);
    } catch (error) {
      logger?.warn?.(`V Browser: pairing card not updated: ${error.message}`);
    }
  };
  const tick = async () => {
    timer = null;
    if (stopped) return;
    try {
      const { devices } = await listDevices();
      const fresh = devices.find((device) => device.online && device.access === "owner" && Number(device.lastSeenAt) >= issuedAt);
      if (fresh) {
        await finish("feishu-pairing-connected", { deviceLabel: fresh.label || "Chrome" });
        return;
      }
    } catch {
      // The Broker may be restarting; try again on the next tick.
    }
    if (now() >= expiresAt) {
      await finish("feishu-pairing-expired", {});
      return;
    }
    if (!stopped) {
      timer = setTimer(tick, Math.min(pollMs, Math.max(0, expiresAt - now())));
      timer?.unref?.();
    }
  };
  timer = setTimer(tick, pollMs);
  timer?.unref?.();
  return () => {
    stopped = true;
    if (timer) clearTimer(timer);
  };
}

function runOpenclaw({ command, entry, args, env = process.env, timeoutMs = 30_000 }) {
  const [bin, argv] = entry ? [process.execPath, [entry, ...args]] : [command ?? "openclaw", args];
  return new Promise((resolve, reject) => {
    execFile(bin, argv, { env, timeout: timeoutMs, maxBuffer: 1024 * 1024 }, (error, _stdout, stderr) => {
      // Never echo the command line: it carries the link.
      if (error) reject(new Error(`openclaw message send failed: ${String(stderr || error.code || "error").slice(0, 200)}`));
      else resolve();
    });
  });
}

/**
 * Sends the link to the private chat. Resolves to {via} when it went out,
 * or {skipped: reason} when this chat has no direct path (the caller then
 * falls back to the model's reply). Rejects when a direct path failed.
 */
export async function deliverPairing({ chat, cfg, pairing, channels = DIRECT_SEND_CHANNELS, openclawCommand, openclawEntry, fetchImpl = globalThis.fetch, runner = runOpenclaw, now = Date.now(), templateDirs = [], onTemplateError }) {
  if (!chat) return { skipped: "no private chat to send to" };
  if (!channels.includes(chat.channel)) return { skipped: `channel ${chat.channel} has no direct send` };
  const content = { ...pairing, now, templateDirs, onTemplateError };
  if (chat.channel === "feishu") {
    const creds = feishuCredentials(cfg, chat.accountId);
    const receiver = feishuDirectReceiver(chat.target);
    if (!creds) return { skipped: "no Feishu app credentials in the Gateway config" };
    if (!receiver) return { skipped: "the Feishu target is not a person" };
    const messageId = await sendFeishuCard({ creds, receiver, card: feishuPairingCard(content), fetchImpl });
    return { via: "feishu-card", messageId, creds };
  }
  await runner({
    command: openclawCommand,
    entry: openclawEntry,
    args: ["message", "send", "--channel", chat.channel, "--target", chat.target, "--message", pairingText(content), "--json", ...(chat.accountId ? ["--account", chat.accountId] : [])],
  });
  return { via: "openclaw-message-send" };
}

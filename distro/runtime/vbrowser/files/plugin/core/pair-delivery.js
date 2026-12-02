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

const plain = (content) => ({ tag: "plain_text", content });

/**
 * The Feishu card: title, the 连接我的 Chrome button, one grey line, and
 * (folded under 打不开？) the link to copy into Chrome and the bare code.
 * No dividers or boxes; Feishu's own blue button, no green.
 */
export function feishuPairingCard({ pairingUrl, manualPairingString, expiresAt, now = Date.now() }) {
  const fallback = [
    { tag: "markdown", content: "<font color='grey'>把链接复制到电脑上的 Chrome 里打开：</font>", text_size: "notation" },
    { tag: "markdown", content: "```\n" + pairingUrl + "\n```" },
  ];
  if (manualPairingString) {
    fallback.push(
      { tag: "markdown", content: "<font color='grey'>或者在 V Browser 插件里粘贴配对码：</font>", text_size: "notation" },
      { tag: "markdown", content: "```\n" + manualPairingString + "\n```" },
    );
  }
  return {
    schema: "2.0",
    config: { update_multi: true },
    header: { title: plain("连接你的 Chrome"), template: "default" },
    body: {
      elements: [
        {
          tag: "column_set",
          flex_mode: "none",
          columns: [
            {
              tag: "column",
              width: "auto",
              elements: [
                {
                  tag: "button",
                  text: plain("连接我的 Chrome"),
                  type: "primary_filled",
                  size: "medium",
                  behaviors: [{ type: "open_url", default_url: pairingUrl, pc_url: pairingUrl, android_url: pairingUrl, ios_url: pairingUrl }],
                },
              ],
            },
          ],
        },
        { tag: "markdown", content: `<font color='grey'>${hint(expiresAt, now)}</font>`, text_size: "notation" },
        {
          tag: "collapsible_panel",
          expanded: false,
          header: { title: { tag: "markdown", content: "<font color='grey'>打不开？</font>" }, icon_position: "right", icon_expanded_angle: -180 },
          elements: fallback,
        },
      ],
    },
  };
}

/** The same message as plain text, for channels without the Feishu card. */
export function pairingText({ pairingUrl, manualPairingString, expiresAt, now = Date.now() }) {
  const lines = [`连接你的 Chrome：${pairingUrl}`, hint(expiresAt, now)];
  if (manualPairingString) lines.push(`打不开时，在 V Browser 插件里粘贴配对码：${manualPairingString}`);
  return lines.join("\n");
}

async function sendFeishuCard({ creds, receiver, card, fetchImpl }) {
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
  const res = await fetchImpl(`${creds.host}/open-apis/im/v1/messages?receive_id_type=${receiver.receiveIdType}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token.tenant_access_token}`, "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify({ receive_id: receiver.receiveId, msg_type: "interactive", content: JSON.stringify(card) }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.code !== 0) {
    throw new Error(`feishu message send failed: ${body.code ?? res.status} ${body.msg ?? ""}`.trim());
  }
  return body.data?.message_id ?? null;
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
export async function deliverPairing({ chat, cfg, pairing, channels = DIRECT_SEND_CHANNELS, openclawCommand, openclawEntry, fetchImpl = globalThis.fetch, runner = runOpenclaw, now = Date.now() }) {
  if (!chat) return { skipped: "no private chat to send to" };
  if (!channels.includes(chat.channel)) return { skipped: `channel ${chat.channel} has no direct send` };
  const content = { ...pairing, now };
  if (chat.channel === "feishu") {
    const creds = feishuCredentials(cfg, chat.accountId);
    const receiver = feishuDirectReceiver(chat.target);
    if (!creds) return { skipped: "no Feishu app credentials in the Gateway config" };
    if (!receiver) return { skipped: "the Feishu target is not a person" };
    await sendFeishuCard({ creds, receiver, card: feishuPairingCard(content), fetchImpl });
    return { via: "feishu-card" };
  }
  await runner({
    command: openclawCommand,
    entry: openclawEntry,
    args: ["message", "send", "--channel", chat.channel, "--target", chat.target, "--message", pairingText(content), "--json", ...(chat.accountId ? ["--account", chat.accountId] : [])],
  });
  return { via: "openclaw-message-send" };
}

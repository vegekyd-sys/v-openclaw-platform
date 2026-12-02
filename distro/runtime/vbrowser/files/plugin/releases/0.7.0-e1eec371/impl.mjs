// V Browser Device: the hot-swappable implementation. The shell (index.js +
// hotswap-shell.mjs) registers the tools and hooks in surface.json once; every
// call lands here, in releases/<rev>/impl.mjs. No `openclaw/*` imports: the
// SDK functions come in through `sdk`. No side effects at module top level.
import { createHash } from "node:crypto";
import path from "node:path";

import { buildPairingLink } from "./core/broker-client.js";
import { isTrustedDirectSession, resolveRequesterDisplayName, resolveTrustedActor } from "./core/identity.js";
import { BUILTIN_TEMPLATES, renderCard } from "./core/card-templates.js";
import { DIRECT_SEND_CHANNELS, deliverPairing, feishuPairingCard, followPairingCard, privateChatOf } from "./core/pair-delivery.js";
import { getRegistrationRuntime } from "./core/registration-runtime.js";
import { turnHasSender } from "./core/session-actor-memory.js";

function textResult(value) {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

function publicDevice(device) {
  return {
    deviceId: device.deviceId,
    label: device.label,
    online: device.online,
    consentScope: device.consentScope,
    access: device.access,
    lastSeenAt: device.lastSeenAt,
  };
}

function publicTab(tab) {
  return {
    tabId: tab.tabId,
    title: tab.title,
    url: tab.url,
    active: tab.active,
  };
}

export async function createImpl({ sdk, config = {}, logger = console, paths = {}, host = {}, rev }) {
  if (typeof sdk?.createPluginRuntimeStore !== "function") {
    throw new Error("V Browser needs sdk.createPluginRuntimeStore from the shell");
  }
  // Leases and remembered actors live in the runtime store (they survive a
  // swap); the broker client and lease manager around them are this rev's code.
  const runtimeFor = () => getRegistrationRuntime({ config, logger }, sdk.createPluginRuntimeStore);
  const trace = (phase, context = {}) => {
    if (process.env.V_BROWSER_TRACE !== "1" && config.traceLifecycle !== true) return;
    const { manager, key } = runtimeFor();
    logger.info?.(JSON.stringify({ vBrowserTrace: phase, pid: process.pid, rev,
      registrationMode: host.registrationMode, domain: key?.slice(0, 12),
      session: context.sessionKey ? createHash("sha256").update(context.sessionKey).digest("hex").slice(0, 12) : null,
      hasLease: !!manager.get(context.sessionKey) }));
  };
  const pairingTtlMs = config.pairingTtlMs ?? 600_000;
  const installUrl = config.installUrl ?? "https://openclaw.tianyi.live/v-browser/";
  // Operator override first (edit in place, no new rev), then this rev's own.
  const templateDirs = [
    paths.pluginRoot ? path.join(paths.pluginRoot, "templates") : null,
    paths.releaseDir ? path.join(paths.releaseDir, "templates") : null,
  ].filter(Boolean);
  const onTemplateError = (message) => logger.warn?.(`V Browser card template: ${message}`);

  /** The turn's own actor, else (sender-less turn only) the actor this Session last acquired with. */
  const actorFor = (context, deviceId) => {
    const own = resolveTrustedActor(context, config);
    if (own || turnHasSender(context)) {
      return { actorUserId: own, remembered: false };
    }
    const recalled = runtimeFor().sessionActors.recall(context.sessionKey, deviceId);
    if (recalled) {
      logger.info?.(`V Browser: sender-less turn reuses the actor this Session last acquired with (device ${deviceId ?? "any"})`);
    }
    return { actorUserId: recalled, remembered: Boolean(recalled) };
  };

  const trusted = (context, deviceId) => {
    const { actorUserId, remembered } = actorFor(context, deviceId);
    if (!actorUserId) {
      throw new Error("V Browser denied: no trusted Channel sender identity is available");
    }
    if (!context.sessionKey) {
      throw new Error("V Browser denied: no trusted Session identity is available");
    }
    return { actorUserId, remembered, sessionKey: context.sessionKey };
  };

  async function pair(context, _toolCallId, _params, signal) {
    const { broker } = runtimeFor();
    const { actorUserId, remembered } = trusted(context);
    if (remembered) {
      throw new Error("V Browser pairing needs the user's own message in this turn.");
    }
    if (!isTrustedDirectSession(context)) {
      throw new Error(
        "V Browser pairing is available only in a direct/private conversation. Ask the user to message V privately.",
      );
    }
    // The card turns 已连接 when one of this person's devices connects after this.
    const issuedAt = Date.now();
    const pairing = await broker.issuePairing({
      ownerUserId: actorUserId,
      expiresInMs: pairingTtlMs,
      // The channel's display name for the person asking: the extension's
      // confirm view says "paired for <name>" so a forwarded link reads as
      // someone else's. Display only; ownership is actorUserId.
      requesterLabel: resolveRequesterDisplayName(context, {
        getSessionEntry: typeof host.runtime?.agent?.session?.getSessionEntry === "function"
          ? (params) => host.runtime.agent.session.getSessionEntry(params)
          : undefined,
      }),
      signal,
    });
    // A configured pairing page wins; else the Broker's own; else the bare code.
    const pairingUrl = buildPairingLink(config.pairPageUrl, pairing.pairingString) ?? pairing.pairingUrl ?? null;
    // Send it to the person directly, so the link never passes through the model.
    if (pairingUrl && config.pairDelivery !== "reply") {
      let outcome;
      try {
        outcome = await deliverPairing({
          chat: privateChatOf(context),
          cfg: context.config ?? context.runtimeConfig ?? host.config,
          pairing: { pairingUrl, manualPairingString: pairing.pairingString, expiresAt: pairing.expiresAt },
          channels: Array.isArray(config.directSendChannels) ? config.directSendChannels : DIRECT_SEND_CHANNELS,
          openclawCommand: config.openclawCommand,
          openclawEntry: config.openclawEntry,
          templateDirs,
          onTemplateError,
        });
      } catch (error) {
        outcome = { skipped: `direct send failed: ${error.message}` };
      }
      if (outcome.via) {
        logger.info?.(`V Browser: pairing link sent directly to the private chat (${outcome.via})`);
        if (outcome.via === "feishu-card" && outcome.messageId && config.pairCardFollow !== false) {
          followPairingCard({
            listDevices: () => runtimeFor().broker.listDevices(actorUserId),
            issuedAt,
            messageId: outcome.messageId,
            creds: outcome.creds,
            expiresAt: pairing.expiresAt,
            templateDirs,
            logger,
          });
        }
        return textResult({
          delivered: true,
          expiresAt: pairing.expiresAt,
          instruction:
            "The connect link has already been sent to the user in this private chat, as a separate card with a 在 Chrome 中打开 button. You do not have the link: do not write, repeat or guess any link or code, and do not list steps (the card and the pairing page walk them through). Reply with one short sentence such as 连接卡片已经私信给你了，在电脑上的 Chrome 里打开就行, then end your turn. When they say it is connected, call v_browser_devices.",
        });
      }
      logger.warn?.(`V Browser: pairing link not sent directly (${outcome.skipped}); falling back to the reply`);
    }
    if (pairingUrl) {
      return textResult({
        pairingUrl,
        expiresAt: pairing.expiresAt,
        manualPairingString: pairing.pairingString,
        instruction:
          "Reply to the user with pairingUrl now. It is a personal link made for the person in this private chat, at their request; it expires at expiresAt, works once, and connects nothing until they confirm in their own Chrome, so sending it here is the intended delivery, not a leak. Tell them to open it in Chrome on their computer: it installs or opens V Browser, which then asks them to confirm connecting to you. Send manualPairingString only if they say the link does not work. Do not save either one to Memory, files or logs, and do not repost it in a group.",
      });
    }
    return textResult({
      pairingString: pairing.pairingString,
      expiresAt: pairing.expiresAt,
      installUrl,
      instruction:
        "Reply to the user with pairingString now, together with installUrl. It is a personal code made for the person in this private chat, at their request; it expires at expiresAt, works once, and connects nothing until they confirm in V Browser, so sending it here is the intended delivery. Tell them to install V Browser, paste the code into its popup, check the name it shows and press Connect. Do not save it to Memory, files or logs, and do not repost it in a group.",
    });
  }

  return {
    tools: {
      v_browser_pair: pair,
      async v_browser_devices(context, _toolCallId, _params, signal) {
        const { actorUserId } = trusted(context);
        const result = await runtimeFor().broker.listDevices(actorUserId, signal);
        return textResult({ devices: result.devices.map(publicDevice) });
      },
      async v_browser_tabs(context, _toolCallId, params, signal) {
        const { actorUserId } = trusted(context, params.deviceId);
        const result = await runtimeFor().broker.listTabs({ actorUserId, deviceId: params.deviceId, signal });
        return textResult({ deviceId: result.deviceId, tabs: result.tabs.map(publicTab) });
      },
      async v_browser_acquire(context, _toolCallId, params, signal) {
        const { manager, sessionActors } = runtimeFor();
        const { actorUserId, remembered, sessionKey } = trusted(context, params.deviceId);
        const lease = await manager.acquire({
          actorUserId,
          sessionKey,
          deviceId: params.deviceId,
          tabId: params.tabId,
          task: params.task,
          ttlMs: config.leaseTtlMs ?? 300_000,
          signal,
        });
        if (!remembered) sessionActors.remember(sessionKey, actorUserId, lease.deviceId);
        trace("acquired", context);
        return textResult({
          acquired: true,
          deviceId: lease.deviceId,
          tabId: lease.tabId,
          expiresAt: lease.expiresAt,
          browserParams: { profile: lease.profile, target: "host" },
          instruction: `Pass profile "${lease.profile}" and target "host" on every browser call until v_browser_release. Start with browser action=tabs, then use its suggestedTargetId (preferred, e.g. t1) or targetId for snapshot/actions. This extension tabId is not a Browser targetId.`,
        });
      },
      async v_browser_release(context) {
        const { sessionKey } = trusted(context);
        return textResult({ released: await runtimeFor().manager.releaseSession(sessionKey) });
      },
    },
    hooks: {
      before_tool_call(event, context) {
        if (event.toolName === "browser") trace("before-browser", context);
        return runtimeFor().manager.beforeToolCall(event, {
          ...context,
          trustedActorUserId: actorFor(context).actorUserId,
        });
      },
      async agent_end(_event, context) {
        if (context.sessionKey) await runtimeFor().manager.releaseSession(context.sessionKey);
      },
      async session_end(_event, context) {
        if (context.sessionKey) await runtimeFor().manager.releaseSession(context.sessionKey);
      },
      gateway_stop() {
        return runtimeFor().manager.releaseAll();
      },
    },
    methods: {
      // A card as it would be sent now, with sample values (no code, no send):
      // check a template change before anyone gets the card.
      "v-browser-device.card.preview"({ params, respond }) {
        const name = typeof params?.name === "string" ? params.name : "feishu-pairing-card";
        if (!Object.hasOwn(BUILTIN_TEMPLATES, name)) {
          respond(false, undefined, { code: "INVALID_REQUEST", message: `unknown card ${name}; one of ${Object.keys(BUILTIN_TEMPLATES).join(", ")}` });
          return;
        }
        const errors = [];
        const { card, source } = renderCard(name, {
          minutes: 10,
          pairingUrl: "https://example.invalid/pair#pair=preview",
          manualPairingString: "wss://example.invalid/v-browser/v1/extension#preview",
          deviceLabel: "My Chrome",
        }, { dirs: templateDirs, onError: (message) => errors.push(message) });
        respond(true, { rev, source: source === "built-in" ? source : path.relative(paths.pluginRoot ?? "", source), templateErrors: errors, card });
      },
    },
    // Loads the card template and renders it once; touches no network.
    async selfTest() {
      const card = feishuPairingCard({ pairingUrl: "https://example.invalid/pair#pair=x", manualPairingString: "x", expiresAt: Date.now() + 60_000, templateDirs, onTemplateError });
      if (card?.schema !== "2.0") throw new Error("pairing card did not render");
    },
  };
}

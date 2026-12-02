import { Type } from "typebox";
import { createHash } from "node:crypto";
import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";
import { createPluginRuntimeStore } from "openclaw/plugin-sdk/runtime-store";

import { buildPairingLink } from "./core/broker-client.js";
import { isTrustedDirectSession, resolveRequesterDisplayName, resolveTrustedActor } from "./core/identity.js";
import { DIRECT_SEND_CHANNELS, deliverPairing, privateChatOf } from "./core/pair-delivery.js";
import { getRegistrationRuntime } from "./core/registration-runtime.js";
import { SessionActorMemory, turnHasSender } from "./core/session-actor-memory.js";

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

export default definePluginEntry({
  id: "v-browser-device",
  name: "V Browser Device",
  description: "Binds user-authorized remote Chrome devices to trusted OpenClaw Sessions.",
  register(api) {
    const config = api.pluginConfig ?? {};
    const runtime = getRegistrationRuntime(
      { config, logger: api.logger }, createPluginRuntimeStore,
    );
    const { broker, manager, key } = runtime;
    runtime.sessionActors ??= new SessionActorMemory({ ttlMs: config.sessionActorTtlMs ?? 30 * 60_000 });
    const sessionActors = runtime.sessionActors;
    const trace = (phase, context = {}) => {
      if (process.env.V_BROWSER_TRACE !== "1" && config.traceLifecycle !== true) return;
      api.logger.info(JSON.stringify({vBrowserTrace:phase,pid:process.pid,
        registrationMode:api.registrationMode,domain:key?.slice(0,12),
        session:context.sessionKey ? createHash('sha256').update(context.sessionKey).digest('hex').slice(0,12) : null,
        hasLease:!!manager.get(context.sessionKey)}));
    };
    trace('register');
    const pairingTtlMs = config.pairingTtlMs ?? 600_000;
    const installUrl = config.installUrl ?? "https://openclaw.tianyi.live/v-browser/";

    /** The turn's own actor, else (sender-less turn only) the actor this Session last acquired with. */
    const actorFor = (context, deviceId) => {
      const own = resolveTrustedActor(context, config);
      if (own || turnHasSender(context)) {
        return { actorUserId: own, remembered: false };
      }
      const recalled = sessionActors.recall(context.sessionKey, deviceId);
      if (recalled) {
        api.logger.info?.(`V Browser: sender-less turn reuses the actor this Session last acquired with (device ${deviceId ?? "any"})`);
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

    api.registerTool(
      (context) => ({
        name: "v_browser_pair",
        label: "V Browser Pair",
        description:
          "Send the user who is messaging you a personal V Browser connect link, so they can connect their own Chrome to you. Use it when that user asks you to connect or pair their Chrome. It works only in a direct/private conversation; in a group, ask the user to message you privately. The tool usually sends the link to them itself; follow the instruction it returns.",
        parameters: Type.Object({}),
        async execute(_toolCallId, _params, signal) {
          const { actorUserId, remembered } = trusted(context);
          if (remembered) {
            throw new Error("V Browser pairing needs the user's own message in this turn.");
          }
          if (!isTrustedDirectSession(context)) {
            throw new Error(
              "V Browser pairing is available only in a direct/private conversation. Ask the user to message V privately.",
            );
          }
          const pairing = await broker.issuePairing({
            ownerUserId: actorUserId,
            expiresInMs: pairingTtlMs,
            // The channel's display name for the person asking: the extension's
            // confirm view says "paired for <name>" so a forwarded link reads as
            // someone else's. Display only; ownership is actorUserId.
            requesterLabel: resolveRequesterDisplayName(context, {
              getSessionEntry: typeof api.runtime?.agent?.session?.getSessionEntry === "function"
                ? (params) => api.runtime.agent.session.getSessionEntry(params)
                : undefined,
            }),
            signal,
          });
          // A configured pairing page wins; else the Broker's own; else the bare code.
          const pairingUrl =
            buildPairingLink(config.pairPageUrl, pairing.pairingString) ?? pairing.pairingUrl ?? null;
          // Send it to the person directly, so the link never passes through the model.
          if (pairingUrl && config.pairDelivery !== "reply") {
            let outcome;
            try {
              outcome = await deliverPairing({
                chat: privateChatOf(context),
                cfg: context.config ?? context.runtimeConfig ?? api.config,
                pairing: { pairingUrl, manualPairingString: pairing.pairingString, expiresAt: pairing.expiresAt },
                channels: Array.isArray(config.directSendChannels) ? config.directSendChannels : DIRECT_SEND_CHANNELS,
                openclawCommand: config.openclawCommand,
                openclawEntry: config.openclawEntry,
              });
            } catch (error) {
              outcome = { skipped: `direct send failed: ${error.message}` };
            }
            if (outcome.via) {
              api.logger.info?.(`V Browser: pairing link sent directly to the private chat (${outcome.via})`);
              return textResult({
                delivered: true,
                expiresAt: pairing.expiresAt,
                instruction:
                  "The connect link has already been sent to the user in this private chat, as a separate message with a 连接我的 Chrome button. You do not have the link: do not write, repeat or guess any link or code, and do not list steps (the pairing page walks them through). Reply with one short sentence such as 连接链接已经私信给你了，用电脑上的 Chrome 打开，按页面提示做就行, then end your turn. When they say it is connected, call v_browser_devices.",
              });
            }
            api.logger.warn?.(`V Browser: pairing link not sent directly (${outcome.skipped}); falling back to the reply`);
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
        },
      }),
      { name: "v_browser_pair" },
    );

    api.registerTool(
      (context) => ({
        name: "v_browser_devices",
        label: "V Browser Devices",
        description:
          "List remote Chrome devices that the current trusted user owns or has been granted. Use before v_browser_acquire.",
        parameters: Type.Object({}),
        async execute(_toolCallId, _params, signal) {
          const { actorUserId } = trusted(context);
          const result = await broker.listDevices(actorUserId, signal);
          return textResult({ devices: result.devices.map(publicDevice) });
        },
      }),
      { name: "v_browser_devices" },
    );

    api.registerTool(
      (context) => ({
        name: "v_browser_tabs",
        label: "V Browser Tabs",
        description:
          "List the ordinary Chrome tabs currently authorized on one V Browser device. Use this to select a specific tab before v_browser_acquire.",
        parameters: Type.Object({
          deviceId: Type.String({ description: "Device ID returned by v_browser_devices" }),
        }),
        async execute(_toolCallId, params, signal) {
          const { actorUserId } = trusted(context, params.deviceId);
          const result = await broker.listTabs({ actorUserId, deviceId: params.deviceId, signal });
          return textResult({ deviceId: result.deviceId, tabs: result.tabs.map(publicTab) });
        },
      }),
      { name: "v_browser_tabs" },
    );

    api.registerTool(
      (context) => ({
        name: "v_browser_acquire",
        label: "V Browser Acquire",
        description:
          "Acquire exclusive control of one authorized remote Chrome tab for this Session. Omit tabId to use the active authorized tab, or choose one returned by v_browser_tabs. The result returns browserParams: pass them (profile and target) on every browser call until v_browser_release. Start with browser action=tabs and use its suggestedTargetId (preferred) or targetId for snapshot/actions. The extension tabId is not a Browser targetId.",
        parameters: Type.Object({
          deviceId: Type.String({ description: "Device ID returned by v_browser_devices" }),
          tabId: Type.Optional(Type.Integer({ description: "Tab ID returned by v_browser_tabs" })),
          task: Type.Optional(Type.String({
            maxLength: 40,
            description: "Short name of the user's task (e.g. 买巴黎水, 订机票). Tabs V opens go into a Chrome tab group titled 'V · <task>' so the user sees what V is doing.",
          })),
        }),
        async execute(_toolCallId, params, signal) {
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
          trace('acquired',context);
          return textResult({
            acquired: true,
            deviceId: lease.deviceId,
            tabId: lease.tabId,
            expiresAt: lease.expiresAt,
            browserParams: { profile: lease.profile, target: "host" },
            instruction: `Pass profile "${lease.profile}" and target "host" on every browser call until v_browser_release. Start with browser action=tabs, then use its suggestedTargetId (preferred, e.g. t1) or targetId for snapshot/actions. This extension tabId is not a Browser targetId.`,
          });
        },
      }),
      { name: "v_browser_acquire" },
    );

    api.registerTool(
      (context) => ({
        name: "v_browser_release",
        label: "V Browser Release",
        description: "Release this Session's remote Chrome device immediately.",
        parameters: Type.Object({}),
        async execute() {
          const { sessionKey } = trusted(context);
          return textResult({ released: await manager.releaseSession(sessionKey) });
        },
      }),
      { name: "v_browser_release" },
    );

    api.on(
      "before_tool_call",
      (event, context) => {
        if(event.toolName === 'browser') trace('before-browser',context);
        return manager.beforeToolCall(event, {
          ...context,
          trustedActorUserId: actorFor(context).actorUserId,
        });
      },
      {
        priority: 100,
        timeoutMs: 10_000,
      },
    );
    api.on("agent_end", async (_event, context) => {
      if (context.sessionKey) {
        await manager.releaseSession(context.sessionKey);
      }
    });
    api.on("session_end", async (_event, context) => {
      if (context.sessionKey) {
        await manager.releaseSession(context.sessionKey);
      }
    });
    api.on("gateway_stop", () => manager.releaseAll());
  },
});

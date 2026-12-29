// v-node-tool-guard: node-hosted tools (a node's nodeHost.mcp.servers, e.g. the iPhone or map
// tools) are owner only. Installed once (one Gateway restart); after that, new node tools are
// guarded without touching OpenClaw config:
//   - every tool a connected node publishes is owner only by default (allNodeTools), found
//     through api.runtime.nodes.list in the Gateway (cached for a few seconds) and, in a Worker
//     child, from the names the worker-node-plugin-tools patch publishes on a process global;
//   - the policy file (re-read when its mtime changes) adds owners, ownerOnly globs and
//     public globs. Editing it is not a config change, so no reload and no worker roll.
// The decision uses only host facts: the requester context (channel + senderId, or senderIsOwner),
// the toolCallId the host made (direct tools.invoke calls are operator calls) and the session key;
// tool parameters only ever refuse (directOnlyArgs), never allow. Must be in openclaw.json and worker-openclaw.json: Worker runs execute
// their tools in the Worker child.
import fs from "node:fs";
import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";

import { decideCall, decideRequester, describeRequester, isPhoneControl, matchesAny, mergePolicy } from "./core/policy.js";

const NODE_TOOL_NAMES_KEY = Symbol.for("openclaw.v.nodePluginToolNames");
const NODE_CACHE_MS = 3_000;
const NODE_LIST_TIMEOUT_MS = 2_000;

function createPolicyReader(config, logger) {
  let cached = { mtimeMs: -1, file: {} };
  return () => {
    const file = config.policyFile;
    if (file) {
      try {
        const st = fs.statSync(file);
        if (st.mtimeMs !== cached.mtimeMs) cached = { mtimeMs: st.mtimeMs, file: JSON.parse(fs.readFileSync(file, "utf8")) };
      } catch (error) {
        if (error?.code !== "ENOENT") logger?.warn?.(`v-node-tool-guard: policy file unreadable, keeping last good: ${error.message}`);
        else cached = { mtimeMs: -1, file: {} };
      }
    }
    return mergePolicy(config, cached.file);
  };
}

function createNodeToolNames(api, logger) {
  let at = 0;
  let names = null;
  let inflight = null;
  let source = "unknown";
  const load = async () => {
    const list = api.runtime?.nodes?.list;
    if (typeof list !== "function") {
      source = "unavailable";
      return null;
    }
    const result = await Promise.race([
      list({ connected: true }),
      new Promise((_, reject) => setTimeout(() => reject(new Error("nodes.list timeout")), NODE_LIST_TIMEOUT_MS)),
    ]);
    const set = new Set();
    for (const node of result?.nodes ?? []) for (const tool of node.nodePluginTools ?? []) if (tool?.name) set.add(String(tool.name).toLowerCase());
    source = "runtime";
    return set;
  };
  return {
    get source() {
      return source;
    },
    async get(toolName) {
      // Worker child: api.runtime.nodes is Gateway-only there. The worker-node-plugin-tools
      // patch publishes the names of the node tools this process materialized.
      const published = globalThis[NODE_TOOL_NAMES_KEY];
      if (published?.names instanceof Set) {
        source = "worker-snapshot";
        return published.names;
      }
      if (process.env.VLAB_WORKER_CHILD === "1") {
        // No snapshot yet means this Worker has no node tools to guard (it builds them
        // only from that snapshot); policy globs still apply.
        source = "worker-none";
        return null;
      }
      const fresh = Date.now() - at < NODE_CACHE_MS;
      if (names && (fresh || names.has(toolName))) return names;
      inflight ??= load()
        .then((set) => {
          if (set) {
            names = set;
            at = Date.now();
          }
          return names;
        })
        .catch((error) => {
          source = "error";
          logger?.warn?.(`v-node-tool-guard: node list failed (${error.message}); using policy globs only`);
          return names;
        })
        .finally(() => {
          inflight = null;
        });
      return inflight;
    },
  };
}

export default definePluginEntry({
  id: "v-node-tool-guard",
  name: "V Node Tool Guard",
  description: "Node-hosted tools are owner only; the policy file is read live, so new node tools need no restart.",
  register(api) {
    const config = api.pluginConfig ?? {};
    const logger = api.logger;
    const policy = createPolicyReader(config, logger);
    const nodeTools = createNodeToolNames(api, logger);
    const role = process.env.VLAB_WORKER_CHILD === "1" ? "worker" : "gateway";
    api.on(
      "before_tool_call",
      async (event, ctx) => {
        const toolName = String(event?.toolName ?? ctx?.toolName ?? "").toLowerCase();
        if (!toolName) return undefined;
        const current = policy();
        const names = current.allNodeTools ? await nodeTools.get(toolName) : null;
        const decision = decideCall(
          { toolName, params: event?.params, toolCallId: event?.toolCallId ?? ctx?.toolCallId, sessionKey: ctx?.sessionKey, requester: ctx?.requester },
          current,
          names,
        );
        if (!decision) {
          // A node tool open to everyone (policy `public`) needs no decision, but who used it is
          // still worth one line: "a non-owner used v_map" is otherwise invisible in the logs.
          if (names?.has(toolName) && matchesAny(toolName, current.public)) {
            const who = decideRequester(ctx?.requester, current.owners);
            logger?.info?.(`v-node-tool-guard: allowed ${toolName} role=${role} why=public basis=${who.basis} actor=${who.actor ?? "-"} owner=${who.allowed} requester=${describeRequester(ctx?.requester)} nodes=${nodeTools.source}`);
          }
          return undefined;
        }
        const line = `v-node-tool-guard: ${decision.allowed ? "allowed" : "refused"} ${toolName} role=${role} why=${decision.why} basis=${decision.basis} actor=${decision.actor ?? "-"} requester=${describeRequester(ctx?.requester)} nodes=${nodeTools.source}`;
        if (decision.allowed) {
          logger?.info?.(line);
          return undefined;
        }
        logger?.warn?.(line);
        if (decision.why === "session-limit") {
          if (isPhoneControl(toolName) && current.iphoneGroupAccount) {
            return { block: true, blockReason: "未能核实这条请求来自手机本人，未执行。不要转交其他设备或会话。" };
          }
          return { block: true, blockReason: "This tool is unavailable in this session. 请在已绑定的本人私聊里使用。" };
        }
        if (isPhoneControl(toolName)) {
          return { block: true, blockReason: decision.why === "direct-only-args"
            ? "手机操控不接受指定调用身份或回执格式，未执行。"
            : "手机操控只限已授权的机主本人使用，未执行。" };
        }
        const blockReason =
          decision.why === "direct-only-args"
            ? `${toolName}: ${decision.basis.slice(5)} may only come from a direct Gateway call, not from a model; the tool was not called. 这个参数只能由调用方直接传，模型不能传。`
            : decision.why === "public-visitor"
              ? `${toolName} is not available to public visitors; the tool was not called. 访客不能用这个工具。`
              : `${toolName} is for the owner only (node tool guard): this request is not from the owner, so the tool was not called. 这个工具只给本人用。`;
        return { block: true, blockReason };
      },
      { priority: 95, timeoutMs: 5_000 },
    );
    logger?.info?.(`v-node-tool-guard: registered role=${role} owners=${mergePolicy(config, {}).owners.length} policyFile=${config.policyFile ? "set" : "none"}`);
  },
});

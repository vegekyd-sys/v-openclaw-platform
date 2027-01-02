"use strict";
const fs = require("node:fs"),
  crypto = require("node:crypto");
const digest = (v) =>
  crypto.createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 20);

// The ACP kind describes a category, and the title and arguments can contain
// arbitrary text. Preserve only the exact identity under test and a hashed ID.
function nativeToolEvidence(u, expected) {
  const paths = [u.rawInput, u.args]
    .flatMap((a) => [a?.Path, a?.AbsolutePath, a?.path])
    .filter((p) => p != null);
  const result = JSON.stringify([u.rawOutput, u.content]);
  const codes = result.length < 2000000 ? result.match(/[0-9A-F]{12}/g) || [] : [];
  return {
    present: !!u.content,
    raw: !!u.rawOutput,
    len: result.length,
    code: codes.length,
    ref: typeof u.toolCallId === "string" && u.toolCallId.trim() ? digest(u.toolCallId) : undefined,
    call: u.sessionUpdate === "tool_call",
    file: paths.length
      ? paths.every(
          (p) =>
            typeof p === "string" &&
            crypto.createHash("sha256").update(p).digest("hex") === expected?.pathHash,
        )
      : undefined,
    identity:
      u.name == null
        ? "unknown"
        : ["view_file", "read_file"].includes(u.name)
          ? u.name
          : "other",
    kind: ["read", "execute", "search"].includes(u.kind) ? u.kind : "other",
    status: ["completed", "failed", "pending", "in_progress"].includes(u.status)
      ? u.status
      : "unknown",
    ok:
      !!expected?.secretHash &&
      codes.some(
        (code) => crypto.createHash("sha256").update(code).digest("hex") === expected.secretHash,
      ),
  };
}
module.exports = { nativeToolEvidence };

const dir = process.env.VLAB_CANDIDATE_DATA;
if (
  dir ===
    "/srv/vlab-production-mirror/labs/candidate-tests/runs/" +
      process.env.VLAB_CANDIDATE_ID +
      "/data" &&
  process.argv.includes("gateway") &&
  process.env.ISC_FEISHU_MODE === "mock"
) {
  const root = dir + "/turn-markers",
    log = root + "/events";
  const event = (name, props = {}) =>
    fs.appendFileSync(log, JSON.stringify({ t: Date.now(), event: name, ...props }) + "\n", {
      mode: 0o600,
    });
  const cp = require("node:child_process"),
    orig = cp.spawn;
  const now = () => Date.now();
  cp.spawn = function (command, args, ...rest) {
    const who =
      Array.isArray(args) && args.includes("app-server")
        ? "codex"
        : Array.isArray(args) && args.includes("acp")
          ? "agy"
          : null;
    const begin = now(),
      child = Reflect.apply(orig, this, arguments);
    if (!who || !child.stdin || !child.stdout) return child;
    event(who + "-process", { begin, ms: now() - begin });
    if (
      who === "agy" &&
      process.env.CONTEXT_TEST === "1" &&
      fs.existsSync(root + "/context-check")
    ) {
      const cwd = rest[0]?.cwd;
      if (typeof cwd === "string" && fs.realpathSync(cwd).startsWith(dir + "/neon-runs/session-")) {
        const { initial, revised } = JSON.parse(fs.readFileSync(root + "/context-check", "utf8"));
        const file = cwd + "/.agents/agents/v.md";
        if (fs.realpathSync(file) === file) {
          const agent = fs.readFileSync(file, "utf8");
          event("agent-context", {
            initial: agent.includes("玉兰签编号是 " + initial),
            revised: agent.includes("玉兰签编号现在是 " + revised),
            hasProject: agent.includes("# Project Context"),
            hasClosingBoundary: agent.includes("## Silent Replies"),
          });
        }
      }
    }
    const pending = new Map(),
      write = child.stdin.write,
      send = child.stdout.emit;
    let buf = "",
      first = false,
      thought = false;
    child.stdin.write = function (chunk, ...rest) {
      try {
        const msg = JSON.parse(String(chunk)),
          method = msg.method,
          p = msg.params;
        if (
          (who === "codex" && typeof method === "string" && /^[a-zA-Z_/]{2,64}$/.test(method)) ||
          [
            "initialize",
            "thread/start",
            "thread/resume",
            "turn/start",
            "session/new",
            "session/resume",
            "session/set_model",
            "session/prompt",
          ].includes(method)
        ) {
          const props =
            method === "turn/start"
              ? {
                  settings: digest([
                    p?.model,
                    p?.effort,
                    p?.serviceTier,
                    p?.sandboxPolicy?.type,
                    p?.approvalPolicy,
                    p?.collaborationMode?.mode,
                  ]),
                  tier:
                    p?.serviceTier == null
                      ? "unset"
                      : p.serviceTier === "priority"
                        ? "priority"
                        : "other",
                  high: p?.effort === "high",
                  priority: p?.serviceTier === "priority",
                  model: p?.model?.includes("astra"),
                  thread: !!p?.threadId,
                }
              : method === "thread/start"
                ? {
                    priority: p.serviceTier === "priority",
                    toolDefs: p.dynamicTools?.length ?? 0,
                    toolHash: digest(p.dynamicTools ?? []),
                  }
                : method === "session/set_model"
                  ? { high: p?.modelId?.endsWith("-high") }
                  : {};
          if (["turn/start", "session/prompt"].includes(method)) first = thought = false;
          const t = now();
          pending.set(String(msg.id), { method, t });
          event(method, props);
        }
      } catch {}
      return Reflect.apply(write, this, arguments);
    };
    child.stdout.emit = function (kind, chunk, ...rest) {
      if (kind === "data" && chunk) {
        try {
          buf += chunk.toString("utf8");
          let n;
          while ((n = buf.indexOf("\n")) !== -1) {
            const l = buf.slice(0, n);
            buf = buf.slice(n + 1);
            let o;
            try {
              o = JSON.parse(l);
            } catch {
              continue;
            }
            if (o.id != null && !o.method) {
              const p = pending.get(String(o.id));
              if (!p) continue;
              event(p.method + "-ack", {
                wait: now() - p.t,
                ok: !o.error,
                ...(p.method === "session/new" || p.method === "session/resume"
                  ? { high: o.result?.models?.currentModelId?.endsWith("-high") }
                  : {}),
              });
              pending.delete(String(o.id));
              continue;
            }
            const k = o.params?.update?.sessionUpdate;
            if (k === "tool_call" || k === "tool_call_update") {
              const hashes = fs.existsSync(root + "/verify")
                ? JSON.parse(fs.readFileSync(root + "/verify", "utf8"))
                : undefined;
              event("native-tool", nativeToolEvidence(o.params.update, hashes));
            }
            if (
              !first &&
              ((o.method === "item/agentMessage/delta" && o.params?.delta?.trim()) ||
                (k === "agent_message_chunk" && o.params?.update?.content?.text?.trim()))
            ) {
              first = true;
              event(who + "-text");
            }
            if (
              !thought &&
              (/item\/reasoning\//.test(o.method ?? "") || k === "agent_thought_chunk")
            ) {
              thought = true;
              event(who + "-reasoning");
            }
          }
          if (buf.length > 8388608) buf = "";
        } catch {}
      }
      return Reflect.apply(send, this, arguments);
    };
    return child;
  };
  require("node:module").syncBuiltinESMExports();
  let t = now();
  const tick = setInterval(() => {
    const lag = now() - t - 80;
    t = now();
    if (lag > 60) event("loop", { lag });
  }, 80);
  tick.unref();
  event("observer-ready", {
    node: process.versions.node,
    frame: process.execArgv.includes("--experimental-async-context-frame"),
  });
}

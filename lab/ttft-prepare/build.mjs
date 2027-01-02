import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// All changes are private, pre-merge overlays. The live bundles contain V-specific
// fences and handoff code that must not be replaced with a fresh upstream build.
export const pinned = {
  "openclaw/dist/cli-live-session-registry-Bux1JHPe.js":
    "83fe2b9f43ec2d5f98e95fe00db477e4f6a22e9f94e2ab5fed12cf2b301c9a98",
  "openclaw/dist/execute.runtime-DRmvah87.js":
    "cc425ab521d1771125cf666a13c2d1d72299a6a7a3224dafe9deb95f0c55f553",
  "openclaw/dist/dispatch-from-config-DOJq_7CI.js":
    "97e69403f0c37f178c2fc60b57cfb15711009a4e1257ebce12e4dd0d6dba43aa",
  "openclaw/dist/agent-runner.runtime-CAdsMsQt.js":
    "94b1522e19098deddd841ce1816b8ce63e45e50c38cddf5b40615aa976d2f0ab",
  "openclaw/dist/server-startup-post-attach-BPE6Pv6n.js":
    "fdd1061374a6e999bf7f80cfda0f6676ce05889c75473cd80fedd989e45a891c",
  "openclaw/dist/update-startup-BUxaEXu_.js":
    "6caceb1dd43e2aa3d7862e7ca22319fa1d99dd814a2561d5595859c98a2ccebc",
  "openclaw/dist/workspace-BFk42BX6.js":
    "e49f5b519edee3c21f6ea939192acf8848302e8ab25145317357ca020a08870b",
  "npm/projects/openclaw-codex-8902d781d4__openclaw-generation__g-b42d646e5561ece2/node_modules/@openclaw/codex/dist/run-attempt-D1hJO4fX.js":
    "afa303d5897515ee65c8a42c3c5c12bf547b95eba7c305ef9863e41443eaeb72",
  "npm/projects/openclaw-codex-8902d781d4__openclaw-generation__g-b42d646e5561ece2/node_modules/@openclaw/codex/dist/harness-DXVZ5II5.js":
    "dddb90ef9f77120611a78507669378675f7f693470644a7d77acd6fa08bbbcc0",
  "openclaw/dist/get-reply-CqW1y05D.js":
    "4f28a879f75a373e71e0d058f8a764a3d806217576bbfe3e05b64b4153d9ef4f",
  "npm/projects/openclaw-feishu-dc69f44688__openclaw-generation__g-f7df18f5e5ab9a05/node_modules/@openclaw/feishu/dist/monitor.account-WFdlCDhR.js":
    "4fbf250f73d0f11da6452ec90fc57d749f9b0cbc0f3b60897fb6822d3f149b46",
};
const phaseTwoMonitor = "7c8626a1c2a2c7e64d755000a649472441b3ae4a4d8ec6d06b9b334cd0ffc822";
export const sha = (value) => createHash("sha256").update(value).digest("hex");

// A physical bundle contains many source files. Never let one replacement
// swallow a neighbouring declaration, even when the output still parses.
export function verifyScope(original, output) {
  const declarations = (text) =>
    new Set(
      Array.from(
        text.matchAll(/^(?:async )?(?:function\*?|class|const|var|let)\s+([\w$]+)/gm),
        (match) => match[1],
      ),
    );
  const names = declarations(output);
  for (const id of declarations(original))
    assert(names.has(id), "missing top-level declaration: " + id);
}

export function once(text, from, to) {
  assert.equal(text.split(from).length, 2, "anchor drift: " + from.slice(0, 70));
  return text.replace(from, () => to);
}
export function part(text, from, to, after = "") {
  const fromIndex = text.indexOf(after);
  const i = text.indexOf(from, fromIndex);
  const j = text.indexOf(to, i + from.length);
  assert(
    fromIndex >= 0 && i >= fromIndex && j > i && text.indexOf(from, i + from.length) < 0,
    "source drift: " + from,
  );
  return text.slice(i, j);
}
export function build({ live, source, previous, output, previousRunner }) {
  assert(
    source && live && previous && output,
    "pass the live tree, source checkout, prior monitor and output directory",
  );
  const ts = (path) =>
    stripTypeScriptTypes(readFileSync(join(source, path), "utf8"), { mode: "transform" });
  const files = [];
  mkdirSync(output, { recursive: true });
  function change(suffix, apply) {
    const matches = Object.entries(pinned).filter(([t]) => t.endsWith("/" + suffix));
    assert.equal(matches.length, 1, suffix);
    const [[target, before]] = matches;
    const base = readFileSync(join(live, target), "utf8");
    assert.equal(sha(base), before, target);
    const content = apply(base);
    assert.notEqual(content, base);
    verifyScope(base, content);
    const file = join(output, basename(target));
    writeFileSync(file, content);
    files.push({ target, source: file, before, after: sha(content) });
  }

  const dispatcherImport =
    'import { t as getTotalPendingReplies } from "./dispatcher-registry-B2AzyUtN.js";\n';
  const dispatcher = readFileSync(join(live, "openclaw/dist/dispatcher-registry-B2AzyUtN.js"));
  assert.equal(sha(dispatcher), "fc15d34358dd4eaf2fbcf9eb0e006df0cecf46d679240f766dd3cb5c3471582a");
  change("server-startup-post-attach-BPE6Pv6n.js", (s) => {
    const gateway = ts("src/gateway/server-startup-handler-prewarm.ts");
    const index = s.indexOf("const item = items[nextIndex++]");
    assert(index > 0);
    const target = "delayMs: 0,\n\t\t\t\tretryDelayMs: GATEWAY_HANDLER_PREWARM_RETRY_DELAY_MS,";
    assert(gateway.includes("getTotalPendingReplies() > 0"));
    const delay = "GATEWAY_HANDLER_PREWARM_RETRY_DELAY_MS";
    s = once(
      s,
      target,
      "delayMs: nextIndex === 1 ? " + delay + " : 0,\n\t\t\t\tretryDelayMs: " + delay + ",",
    );
    return (
      dispatcherImport +
      once(
        s,
        "\t\t\t\tisBusy: () => getActiveGatewayRootWorkCount({ excludeCurrent: true }) > 0,",
        "\t\t\t\tisBusy: () => getActiveGatewayRootWorkCount({ excludeCurrent: true }) > 0 || getTotalPendingReplies() > 0,",
      )
    );
  });
  change("update-startup-BUxaEXu_.js", (s) => {
    const update = ts("src/infra/update-startup.ts");
    const first = "function scheduleRemoteModelCatalogRefresh(";
    const at = update.indexOf("const STARTUP_CATALOG_RETRY_MS =");
    assert(at > 0);
    s = once(s, first, update.slice(at, update.indexOf(first)) + first);
    const start = update.indexOf("const pending = params.activeWorkInspectors", at);
    const end = update.indexOf("return ()=>{", start);
    assert(start > 0 && end > start && end - start < 1300);
    const cleanup = "return () => {\n\t\tstopped = true;\n\t\tactiveAbortController?.abort();";
    return (
      dispatcherImport + once(s, "\ttick();\n\t" + cleanup, update.slice(start, end) + cleanup)
    );
  });
  change("workspace-BFk42BX6.js", (s) => {
    const w = ts("src/agents/workspace.ts");
    const boundary = "initialState = readCanonicalWorkspaceStateSnapshot(dir);";
    s = once(
      s,
      part(s, "const agentsTemplate = await loadTemplate(", boundary),
      part(w, "const [agentsTemplate, soulTemplate,", boundary),
    );
    const read = "async function loadWorkspaceBootstrapFiles(";
    return once(
      s,
      part(s, "const result = [];\n\tfor (const entry of entries) {", "if (loaded.ok) {", read),
      part(w, "const reads = await Promise.all(", "if (loaded.ok) {", read),
    );
  });
  change("run-attempt-D1hJO4fX.js", (s) => {
    const prewarm = ts("extensions/codex/src/app-server/run-attempt-client-prewarm.ts");
    const fn = "function prewarmCodexAttemptClient(params) {";
    assert(prewarm.includes(fn));
    s = once(s, part(s, fn, "//#endregion"), prewarm.slice(prewarm.indexOf(fn)) + "\n");
    s = once(
      s,
      "\tprewarmCodexAttemptClient({",
      "\tconst leasePrewarmedClient = prewarmCodexAttemptClient({",
    );
    return once(
      s,
      "await resolveCodexProviderWebSearchSupport({\n\t\tclientFactory: attemptClientFactory,",
      "await resolveCodexProviderWebSearchSupport({\n\t\tclientFactory: leasePrewarmedClient ?? attemptClientFactory,",
    );
  });
  change("harness-DXVZ5II5.js", (s) => {
    const hook = part(ts("extensions/codex/harness.ts"), "preloadAttempt:", "runAttempt:").replace(
      "./src/app-server/run-attempt.js",
      "./run-attempt-D1hJO4fX.js",
    );
    return once(s, "runAttempt: async (params) => {", hook + "runAttempt: async (params) => {");
  });
  change("get-reply-CqW1y05D.js", (s) => {
    const logical = ts("src/auto-reply/reply/get-reply-run-admission.ts");
    const end = "if (!thinkingLevelSupported) {";
    s = once(
      s,
      part(s, "const skillResult = isFastTestRuntimeEnv()", end),
      part(logical, "const prepareMessage = async", end),
    );
    const preload = ts("src/auto-reply/reply/get-reply-preload.ts");
    const start = preload.indexOf("const preloaded =");
    assert(start >= 0);
    const code = preload
      .slice(start)
      .replace("export function", "function")
      .replaceAll("../../agents/cli-runner/", "./");
    const imports =
      "import { v as getPluginRegistryForContext } from './runtime-MupoouIC.js';\nimport { s as isPluginRegistryRetired } from './registry-lifecycle-yJcZYGGM.js';\n";
    const where = "const embeddedAgentRuntimeLoader =";
    s = once(s, where, imports + code + "\n" + where);
    const hook = "const fullAccessState = resolveEmbeddedFullAccessState({";
    return once(
      s,
      hook,
      "if(!useFastReplyRuntime && !opts?.abortSignal?.aborted) preloadReplyRuntimeCode(thinkingRuntime);\n" +
        hook,
    );
  });
  if (previousRunner) {
    change("cli-live-session-registry-Bux1JHPe.js", (s) => {
      const parsed = ts("src/agents/cli-output-stream.ts");
      const anchor = "let taggedReasoningRouter =";
      const helper = ts("src/agents/cli-pending-text-preview.ts");
      const start = helper.indexOf("export function createPendingTextPreview(");
      assert(start >= 0);
      s = once(
        s,
        anchor,
        helper.slice(start + "export ".length) +
          "\n" +
          part(parsed, "const pendingPreview =", anchor) +
          anchor,
      );
      for (const field of ["assistantText = ", "if (text) params.onCommentaryText?.(text);"]) {
        const from = 'pendingClaudeText = "";\n\t\t' + field;
        s = once(s, from, 'pendingClaudeText = "";\n\t\tpendingPreview?.reset();\n\t\t' + field);
      }
      const finish = "finish() {\n\t\t\tif (parseErrorText) return;";
      s = once(
        s,
        finish,
        "revokePendingPreview() { pendingPreview?.revoke(); },\n\t\tfinish() {\n\t\t\tpendingPreview?.revoke();\n\t\t\tif (parseErrorText) return;",
      );
      const body = part(
        parsed,
        "const previousLength = pendingClaudeText.length;",
        "} else {\n                emitClaudeVisibleText(delta);",
      );
      return once(
        s,
        "if (claudeStreamJson) routeTaggedReasoningDeltas(taggedReasoningRouter.push(delta));",
        "if (claudeStreamJson) {\n" + body + "\n}",
      );
    });
    change("execute.runtime-DRmvah87.js", (s) => {
      const at = "onSessionId: params.observeForkSuccessor,";
      const failed = "if (runParams.abortSignal?.aborted || params.events.hasObservedCliActivity()) throw error;";
      s = once(s, failed, "streamingParser?.revokePendingPreview();\n\t\t" + failed);
      const abort = 'result.reason === "manual-cancel" && !terminalInterruption) throw createCliAbortError();';
      s = once(s, abort, 'result.reason === "manual-cancel" && !terminalInterruption) { streamingParser?.revokePendingPreview(); throw createCliAbortError(); }');
      return once(
        s,
        at,
        part(ts("src/agents/cli-runner/execute-process.ts"), "onPendingTextPreview:", at) + at,
      );
    });
    change("dispatch-from-config-DOJq_7CI.js", (s) => {
      const at = "onReasoningStream: wrapProgressCallback(params.replyOptions?.onReasoningStream),";
      return once(
        s,
        at,
        part(
          ts("src/auto-reply/reply/dispatch-from-config.execute.ts"),
          "onPendingTextPreview:",
          at,
        ) + at,
      );
    });
    change("agent-runner.runtime-CAdsMsQt.js", () => {
      let s = readFileSync(previousRunner, "utf8");
      assert.equal(
        sha(s),
        "b418e6bdc6a5f042b07d884b0cfcf22cc097953aa13f92456191f56d65e5702f",
        "previous agent runner",
      );
      const at = "const bridgeCliDurableCommentary =";
      const hook = part(
        ts("src/auto-reply/reply/agent-runner-cli-candidate.ts"),
        "const pendingPreview =",
        at,
      );
      s = once(s, at, once(hook, "HEARTBEAT_TOKEN", '"HEARTBEAT_OK"') + at);
      const run = "runParams: {\n\t\t\t\tpreparedRunAdmission: params.preparedRunAdmission,";
      return once(s, run, run + "\n\t\t\t\tonPendingTextPreview,");
    });
  }
  change("monitor.account-WFdlCDhR.js", () => {
    // Keep the accepted batching protocol from the second series underneath.
    let s = readFileSync(previous, "utf8");
    assert.equal(sha(s), phaseTwoMonitor, "previous Feishu monitor");
    const bot = ts("extensions/feishu/src/bot.ts");
    const content = ts("extensions/feishu/src/bot-content.ts");
    const start = 'if (messageType === "post") {';
    const after = "async function resolveFeishuMediaList(";
    const end = "const mediaKeys = parseMediaKeys(content, messageType);";
    s = once(s, part(s, "const out = [];", end, after), part(content, start, end, after));
    const missing = "const unavailableMediaCount =";
    s = once(
      s,
      part(s, "const mediaList = await resolveFeishuMediaList(", missing),
      part(bot, "const [mediaRead, quoteRead] =", missing),
    );
    const guard = "if (quotedMessageInfo &&";
    s = once(
      s,
      part(s, "quotedMessageInfo = await getMessageFeishu(", guard),
      part(bot, 'if (quoteRead.status === "rejected")', guard),
    );
    if (previousRunner) {
      // Keep the mirror's ask card and split-completion guards. An ephemeral
      // update must never be marked as an answer before classification.
      const at = "onPartialReply: previewStreamingEnabled";
      // Carry the draft guard through the actual queue, token wait and V's
      // ask-user wrapper. Keep the bundle's image-link normalization.
      const oldCard = part(s, "async replaceCardContent(text, onError) {", "async updateNoteContent(note) {");
      const card = ts("extensions/feishu/src/streaming-card.ts");
      const cardState = ts("extensions/feishu/src/streaming-card-state.ts");
      const helpers = part(
        cardState, "export function markUnacknowledgedReplacement(", "const STREAMING_SIGNIFICANT_DELTA_CHARS",
      ).replaceAll("export function ", "function ");
      const session = "var FeishuStreamingSession = class {";
      s = once(s, session, helpers + session);
      const newCard = part(
        card,
        "async replaceCardContent(text, onError, isCurrent) {",
        "async updateNoteContent(note) {",
      );
      assert(oldCard.includes("text = cardImageLinks(text);"));
      assert(newCard.includes("getCardWriteToken") && newCard.includes("preview?.isCurrent"));
      const update = "async update(text, isCurrent) {";
      s = once(s, oldCard, once(newCard, update, update + "\n        text = cardImageLinks(text);").replaceAll("FEISHU_HTTP_TIMEOUT_MS", "3e4"));
      // V's finalization always replaces the content element and has its
      // own batch eligibility gate. Only transplant the draft disposition.
      const disposition = part(card, "const body = inspectCardBody(", "const batchOutcome =");
      const batch = "options?.batchFinal && finalText !== undefined && options?.note";
      s = once(s, "const batchOutcome =", disposition + "const batchOutcome =");
      s = once(s, batch, "!unresolvedPreview && " + batch);
      s = once(s, "let visibleContentSent = Boolean(this.state.sentText.trim());",
        "let visibleContentSent = body.visible;");
      s = once(s, "if ((text || finalText !== void 0) && text !== this.state.sentText) {",
        "if (unresolvedPreview || ((text || finalText !== void 0) && text !== this.state.sentText)) {");
      const bodyAccepted = "visibleContentSent = Boolean(text.trim());";
      const failure = part(card, "} else if (body.onlyDraft && text", "if (options?.note) {").trimEnd();
      assert(failure.includes("Draft cleanup failed"));
      const tail = part(s, bodyAccepted, "if (options?.note) await ocCardPhaseAwait");
      assert.match(tail.slice(bodyAccepted.length), /^\s*\}\s*\}\s*$/);
      s = once(s, tail, "unresolvedPreview = false; " + bodyAccepted + "\n" + failure + "\n");
      const oldReceipt = part(s, "const bodyUncertain =", "this.state.sequence += 1;");
      const newReceipt = part(card, "const bodyUncertain =", "this.state.sequence += 1;");
      assert(oldReceipt.includes("const acceptedText = bodyUncertain ?"));
      assert(newReceipt.includes("const acceptedText = unresolvedPreview || bodyUncertain ?"));
      s = once(s, oldReceipt, newReceipt);
      s = once(s, "Session.prototype.replaceCardContent = function (text, onError) {",
          "Session.prototype.replaceCardContent = function (text, onError, isCurrent) {");
      s = once(s,
          "return replace.call(this, this.vAskAttached ? continuation(this, text) : text, onError);",
          "return replace.call(this, this.vAskAttached ? continuation(this, text) : text, onError, isCurrent);");
      s = once(s, "await next.session.update(next.combined);",
          "await next.session.update(next.combined, next.isCurrent);");
      // A draft may be revoked before the precreated entity or ordinary
      // CardKit create resolves. Keep the source guard and allow a confirmed
      // update to claim the pending send. V's bound task already owns its card.
      const dispatcher = ts("extensions/feishu/src/reply-dispatcher.ts");
      const pendingStart = part(dispatcher, "const draftStarts =", "if (!streamingEnabled || streamingStartPromise");
      const gateSend = part(dispatcher, "activeStreamingGeneration = generation;", "try {");
      s = once(s, "const startStreaming = () => {", pendingStart.trimEnd());
      s = once(s, "activeStreamingGeneration = generation;", gateSend.trimEnd());
      const initial = "initialText: () => buildCombinedStreamText(reasoningText, streamText)";
      s = once(s, initial, "...previewAllowed && !params.boundTaskPresentation ? {shouldSend} : {},\n" + initial);
      const beforePost = 'const vInitialText = cardImageLinks(';
      s = once(s, beforePost,
        "if (options?.shouldSend && !this.vAskAttached && !options.shouldSend()) { this.state = null; return; }\n" + beforePost);
      const afterPost = "// the model may have been picked after the entity was made";
      s = once(s, afterPost, "if (streaming !== session) return;\n" + afterPost);
      let hook = part(dispatcher, "onPendingTextPreview:", at);
      hook = once(
        hook,
        "separateCompletion",
        "vCompletion || streaming?.vAskAttached || vModelCardShownCount || idleRequestedForReply",
      );
      hook = once(hook, "commentary.isClosed()", "vlab91Commentary.isClosed()");
      hook = once(
        hook,
        "commentaryRetiresOnAnswer(visibleProgressRuntimes, selectedAgentRuntime())",
        "vlab91CommentaryRetiresOnFinal(responsePrefixContextProvider().agentRuntime)",
      );
      hook = once(hook, "completionDue?.()", "vDue?.()");
      s = once(s, at, hook + at);
      s = once(
        s,
        "const flushStreamingCardUpdate = (combined) => {",
        "const flushStreamingCardUpdate = (combined, isCurrent) => {",
      );
      const gate = part(
        ts("extensions/feishu/src/reply-dispatcher.ts"),
        "if (isCurrent && latestStreamingUpdate",
        "latestStreamingUpdate = {",
      );
      s = once(s, "latestStreamingUpdate = {", gate + "latestStreamingUpdate = {");
      s = once(
        s,
        "hasAnswer: Boolean(streamText)",
        "isCurrent, hasAnswer: !isCurrent && Boolean(streamText)",
      );
      s = once(
        s,
        "next.generation !== void 0 && next.session?.isActive()",
        "next.generation !== void 0 && next.session?.isActive() && next.isCurrent?.() !== false",
      );
    }
    return (
      'import { runTasksWithConcurrency } from "openclaw/plugin-sdk/concurrency-runtime";\n' + s
    );
  });
  writeFileSync(join(output, "files.json"), JSON.stringify(files, null, 2) + "\n");
  return files;
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [live, source, previous, output, previousRunner] = process.argv.slice(2);
  console.log(
    build({ live, source, previous, output, previousRunner }).map(({ target, after }) => [
      basename(target),
      after,
    ]),
  );
}

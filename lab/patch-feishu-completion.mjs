// Overlay on the last accepted Feishu build. The pure delivery policy is compiled
// from extensions/feishu/src/task-completion.ts in the matching OpenClaw worktree.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve, dirname } from "node:path";
import { pathToFileURL } from "node:url";

// The reproducible build starts from the pre-completion iPhone artifact.
// The release plan separately pins the installed version we may upgrade.
export const buildBaseline = "1d9c53e8bcca6c4aa488f46381803c87b5a8e8b83c8e029b2053298524cc889b";

export function patchCompletion(source, policy) {
  const once = (anchor, replacement) => {
    assert.equal(source.split(anchor).length, 2, "Feishu build drift: " + anchor);
    source = source.replace(anchor, () => replacement);
  };
  const dispatcher = "function createFeishuReplyDispatcher(params) {";
  once(dispatcher, policy + "\n" + dispatcher);
  once(
    '"card.action.trigger": async (data) => {',
    '"card.action.trigger": async (data) => {\n      const recovery = recoverFeishuCompletion(data,accountId); if (recovery) return recovery;',
  );
  once(
    "if (broadcastAgents) {",
    `const vCompletionRequest = !interSession && !ctx.suppressReplyTarget && defaultReplyTargetMessageId ? {
          inbound: defaultReplyTargetMessageId, text: commandFacingContent,
          initiator: ctx.senderOpenId, sender: isGroup ? ctx.senderOpenId : undefined
        } : undefined;
    if (broadcastAgents) {`,
  );
  // Observer agents do not own an outbound dispatcher.
  for (const anchor of [
    "vInterSession: interSession,",
    "dispatcher: createFeishuReplyDispatcher({",
  ]) {
    once(anchor, anchor + "\n        completionRequest: vCompletionRequest,");
  }
  once(
    "let hasStreamingFinalText = false;",
    `let hasStreamingFinalText = false;
  const vRequest = !params.boundTaskPresentation && !params.vInterSession && params.completionRequest;
  const vDue = trackFeishuCompletion(vRequest ? {
    inbound:vRequest.inbound,account:account.accountId,conversation:params.sessionKey ?? chatId,
    initiator:vRequest.initiator,sender:vRequest.sender,requested:wantsFeishuCompletion(vRequest.text)
  } : undefined);
  let vCompletion, vLastChecklist = "", vPublicWork = "", vShowingCompletionStatus = false;
  const vResultDelivery = (payload, hasMedia, nativeCard) => {
    if (hasMedia || payload.isReasoning || streaming?.vAskAttached) return;
    const due = vDue?.();
    return due && {...due,inThread:effectiveReplyInThread,failed:payload.isError===true,
      progress:vLastChecklist,commentary:cardImageLinks(vPublicWork),nativeCard};
  };`,
  );
  // Preserve the public cumulative work text independently of the final answer.
  once(
    "const text = vlab91Commentary.push(responsePrefixContextProvider().agentRuntime, payload);",
    "if (vCompletion) return false; const text = vlab91Commentary.push(responsePrefixContextProvider().agentRuntime, payload); if(text) vPublicWork = text;",
  );
  once(
    "if (next === vProgressText) return;",
    'if(next) vLastChecklist = card?.steps ? vProgressNormalizeSteps(card.steps).map(vProgressStepLine).join("\\n") : next;\n\t\t\tif (next === vProgressText) return;',
  );
  once(
    'if (cleaned.trimStart().startsWith("{")) {',
    'if (vCompletion) return false; if (vDue?.() && !streaming?.vAskAttached) {\n              if (!vPublicWork && !vLastChecklist && !vShowingCompletionStatus) {\n                startStreaming();\n                vShowingCompletionStatus = true;\n                flushStreamingCardUpdate(buildCombinedStreamText("", "正在整理结果…"));\n              }\n              return false;\n            }\n\t\t\t\tif (cleaned.trimStart().startsWith("{")) {',
  );
  // Idle closes may race a progress/status update. Guard every preview write.
  once(
    "const flushStreamingCardUpdate = (combined) => {",
    "const flushStreamingCardUpdate = (combined) => { if (vCompletion) return;",
  );
  once(
    "\n\t\thasStreamingFinalText = false;",
    '\n\t\thasStreamingFinalText = false; vCompletion = undefined; vLastChecklist = ""; vPublicWork = ""; vShowingCompletionStatus = false;',
  );
  once(
    "hasStreamingFinalText = true;",
    `hasStreamingFinalText = true;
                vCompletion = !hasIndependentPresentation && vResultDelivery(payload,hasMedia);`,
  );
  once(
    "const finalizedAnswerText = streamText;",
    "const finalizedAnswerText = streamText; const vFinalDelivery = vCompletion;",
  );
  once(
    "closed = await streamingToClose.closeWithResult(text, { note: finalNote });",
    `closed = (vFinalDelivery ? await streamingToClose.deliverCompletion({...vFinalDelivery,note:finalNote},cardImageLinks(finalizedAnswerText)) : undefined)
              ?? await streamingToClose.closeWithResult(text, { note: finalNote });`,
  );
  once(
    "async closeWithResult(finalText, options) {",
    `async deliverCompletion(delivery,answer) {
    if (!this.state || this.closed || this.vAskAttached) return;
    return deliverFeishuCompletion({
      delivery:this.vTaskStatusCard?.inserted ? {...delivery,preserveLayout:true} : delivery,answer,state:this.state,client:this.client,log:this.log,
      close:label=>delivery.nativeCard ? this.vCloseWithModelCard({
        schema:"2.0",config:{streaming_mode:false,summary:{content:label}},
        body:{elements:[{tag:"markdown",element_id:"content",content:label}]}
      }) : this.closeWithResult(label)
    });
  }
  async closeWithResult(finalText, options) {`,
  );
  once(
    "const closed = await session.vCloseWithModelCard(vModelCard);",
    `const due = info?.kind === "final" && vResultDelivery(payload,hasMedia,vModelCard); if(due) vCompletion=due;
            const closed = (due ? await session.deliverCompletion(due,resolvedText ?? "") : undefined)
              ?? await session.vCloseWithModelCard(vModelCard);`,
  );
  once(
    'summary: { content: truncateSummary(card.header?.title?.content ?? "") }',
    'summary: { content: truncateSummary(card.config?.summary?.content ?? card.header?.title?.content ?? "") }',
  );
  return source;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cwd = resolve(process.argv[2]);
  const [file] = JSON.parse(readFileSync("lab/feishu-completion.plan.json", "utf8")).files;
  const before = readFileSync(
    file.source.replace("/feishu-completion/", "/feishu-iphone-reply/"),
    "utf8",
  );
  assert.equal(createHash("sha256").update(before).digest("hex"), buildBaseline);
  const policy = execFileSync(
    "node_modules/.bin/esbuild",
    ["extensions/feishu/src/task-completion.ts", "--target=node22", "--charset=utf8"],
    { cwd, encoding: "utf8" },
  )
    .replace(/^import .*;$/gm, "")
    .replaceAll("export function ", "function ")
    .replaceAll("export async function ", "async function ");
  assert(!/^import |^export /m.test(policy));
  mkdirSync(dirname(file.source), { recursive: true });
  const result = patchCompletion(before, policy);
  writeFileSync(file.source, result);
  writeFileSync(
    "lab/feishu-completion.overlay.json",
    JSON.stringify({ policy, sha256: createHash("sha256").update(result).digest("hex") }, null, 2) +
      "\n",
  );
}

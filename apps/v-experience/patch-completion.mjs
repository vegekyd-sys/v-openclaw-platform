// VLab-only candidate. Apply in memory to frozen connector modules. Fail
// closed on build drift or a second application. No installer or credentials.
import assert from "node:assert/strict";
import { createCompletionTracker } from "./completion-policy.mjs";

// DingTalk shows Markdown's title verbatim in the chat list. Keep direct
// plain replies in its native text bubble and keep the full Markdown in the
// body when formatting or a group mention is needed.
function prepareDingTalkCompletion(text, isDirect) {
  if (
    isDirect &&
    Buffer.byteLength(text) <= 4000 &&
    !/[\r\n*_`#\[\]<>~|]|^[-+]\s/u.test(text)
  ) {
    return { plain: true };
  }
  const title = text
    .slice(0, 512)
    .split(/\r?\n/u)
    .map((line) =>
      line
        .trim()
        .replace(/^(?:#{1,6}\s+|>+\s*|[-+*]\s+)/u, "")
        .replace(/!?\[([^\]]+)\]\([^)]+\)/gu, "$1")
        .replace(/(\*\*|__|~~|`)(.+?)\1/gu, "$2")
        .trim(),
    )
    .filter(Boolean)
    .slice(0, 2)
    .join(" ");
  return { plain: false, title: Array.from(title).slice(0, 32).join("") || "任务回复" };
}

const marker = "// v-completion-delivery-v1";
export function patchChannelCompletion(channel, input) {
  assert(!input.includes(marker), "completion policy already applied");
  let out = input;
  function once(before, after) {
    assert.equal(out.split(before).length, 2, channel + " build drift at " + before.slice(0, 70));
    out = out.replace(before, () => after);
  }
  function insert(at, text) {
    once(at, text + "\n" + at);
  }
  const policy =
    marker + "\nconst vBeginCompletion = (" + createCompletionTracker.toString() + ")();";
  if (channel === "dingtalk") {
    insert("function createDingtalkReplyDispatcher(params) {", policy);
    once(
      "onPartialReply: async (payload) => {",
      "onPartialReply: async (payload) => { if (payload?.isReasoning) return;",
    );
    once(
      "deliver: async (payload, info) => {",
      "deliver: async (payload, info) => { if (payload?.isReasoning) return;",
    );
    once(
      "vSessionKey: sessionKey\n",
      "vSessionKey: sessionKey, vCompletionText: rawText, vInboundId: data.msgId, vWebhookExpires: data.sessionWebhookExpiredTime\n",
    );
    insert(
      'let vAnswerText = "";',
      `
    const vDone = vBeginCompletion({
      session: params.vSessionKey, account: accountId, text:params.vCompletionText, inbound:params.vInboundId,
      enabled:!asyncMode && Boolean(sessionWebhook)
    });
    let vFinalPayload;
    `,
    );
    once(
      'if (await vDeliverToolPayload(payload) || info?.kind === "tool") return;',
      'if (await vDeliverToolPayload(payload)) { vDone.disable(); return; } if (info?.kind === "tool") return;',
    );
    // Core already deduplicates message-tool text per route. A prior send
    // may be a progress update. Only use it for the native empty-reply case.
    once(
      "accumulatedText = text;",
      `
            if (vDone.eligible(payload,info.kind)) vFinalPayload=payload;
            accumulatedText = text;`,
    );
    once(
      "vWork.compose(vAnswerText), false, account.config",
      'vWork.compose(vDone.hideAnswer()?"":vAnswerText), false, account.config',
    );
    once(
      "vAnswerText = payload.text;",
      'if (vDone.hideAnswer()) { vAnswerText=""; return; } vAnswerText = payload.text;',
    );
    once(
      "await streamAICard(currentCardTarget, text, false, account.config, log);",
      "if(!vDone.hideAnswer() || payload.isCommentary) await streamAICard(currentCardTarget, text, false, account.config, log);",
    );
    // AI cards do not support Feishu's panel. Leave a single status line and
    // send one native reply with only the requesting staff ID in a group.
    once(
      "await finishCardOnce(cardSnapshot, finalText);\n\t\t\tvStartBackground(cardSnapshot, finalText);",
      `
    const vSplit = vFinalPayload && finalText.trim() && Buffer.byteLength(finalText) < 18000 &&
      (!params.vWebhookExpires || Number(params.vWebhookExpires)>Date.now()+5000) && vDone.seal(vFinalPayload);
    let vClosedText = vSplit ? vSplit.title : finalText;
    await finishCardOnce(cardSnapshot,vClosedText);
    if (vSplit) {
      let response;
      try {
        const presentation = (${prepareDingTalkCompletion.toString()})(finalText,isDirect);
        const options = {atUserId:isDirect?undefined:senderId,log:params.runtime.log};
        response = presentation.plain
          ? await sendTextMessage(account.config,sessionWebhook,finalText,options)
          : await sendMarkdownMessage(account.config,sessionWebhook,presentation.title,finalText,options);
      } catch (error) {
        // A response may be lost after acceptance. Never repeat that POST.
        response = error?.response?.data;
      }
      if (response?.errcode !== 0) {
        vClosedText = typeof response?.errcode === "number" ? finalText : "暂未确认送达，如未收到请要求重发结果。";
        try { await finishAICard({...cardSnapshot,tokenExpireTime:0},vClosedText,account.config,log); }
        catch { log.warn?.("completion preview could not be updated"); }
      }
    }
    if(vSplit) {try {vStartBackground(cardSnapshot,vClosedText);}catch {log.warn?.("completion background watcher unavailable");}} else vStartBackground(cardSnapshot,vClosedText);`,
    );
  } else if (channel === "wecom") {
    insert("async function finishThinkingStream(ctx) {", policy);
    once(
      "const vSessionKey = ctxPayload.SessionKey ?? route.sessionKey;",
      `
    const vSessionKey = ctxPayload.SessionKey ?? route.sessionKey;
    const vCanStream = !frame.body?.vFromCardEvent && frame.body?.msgtype!=="event" && !!state.streamId;
    const vDone=vBeginCompletion({session:vSessionKey,account:account.accountId,inbound:ctxPayload.MessageSid,
      text:ctxPayload.RawBody,enabled:vCanStream});
    `,
    );
    // WeCom rejects stream edits after six minutes (846608). End only
    // the existing preview, in order with outstanding frames. The task keeps
    // running and its result follows the connector's normal expired-stream path.
    once(
      "const vStop = async () => {",
      `const vCloseTimer = vCanStream && !state.streamExpired ? setTimeout(() => {
        if (state.vFinished || state.streamExpired || !vDone.due() || state.vFinalPayload ||
            state.hasMedia || state.hasTemplateCard || vWork.waitingForAnswer?.() ||
            (!state.vLastSent && !(isShowThink && account.sendThinkingMessage !== false))) return;
        state.streamExpired = true;
        if (vTimer) clearTimeout(vTimer);
        vTimer = null;
        vSending = vSending.then(() => sendWeComReply({
            wsClient, frame, runtime, streamId:state.streamId,
            text:"已工作超过 5 分钟，结果另发", finish:true,
        })).catch((err) => {
            if (!(err instanceof StreamExpiredError)) runtime.error?.("[wecom] could not close work preview before expiry");
        });
    }, Math.max(0, 320_000 - (Date.now() - (state.vTurnStartedAt ?? Date.now())))) : undefined;
    vCloseTimer?.unref?.();
    const vStop = async () => {
        if (vCloseTimer) clearTimeout(vCloseTimer);`,
    );
    once(
      "if (!isShowThink && state.streamId && !state.accumulatedText) {",
      "if (!isShowThink && state.streamId && !state.streamExpired && !state.accumulatedText) {",
    );
    once(
      "if (!payload?.text) return;\n                    vPartial = payload.text;",
      "if (!payload?.text || payload.isReasoning) return;\n                    vPartial = payload.text;",
    );
    once(
      "const text = vWork.compose(answer);",
      'const text = vWork.compose(vDone.hideAnswer() ? "" : answer);',
    );
    once(
      'if ((info.kind === "tool" || payload?.channelData?.askUser) && await vDeliverQuestion(payload)) return;',
      `
      if ((info.kind === "tool" || payload?.channelData?.askUser) && await vDeliverQuestion(payload)) {vDone.disable();return;}
      if(payload?.isReasoning) return;\n      if(vDone.eligible(payload,info.kind)) state.vFinalPayload=payload;
    `,
    );
    once(
      "if (state.accumulatedText && !state.streamExpired) {",
      "if (state.accumulatedText && !state.streamExpired && !vDone.hideAnswer()) {",
    );
    once(
      "state.accumulatedText = vWork.finalText(state.accumulatedText);",
      `
        state.accumulatedText = vWork.finalText(state.accumulatedText);
        if (state.vFinalPayload && !state.hasMedia && !state.hasTemplateCard && !state.streamExpired &&
            state.accumulatedText.trim()) {
          state.vSplit ||= vDone.seal(state.vFinalPayload);
        }`,
    );
    // A WeCom stream cannot be edited after finish=true. Put the elapsed
    // time on it first, then finish the same stream once we know whether the
    // proactive send worked. Never retry a request whose receipt was lost.
    once(
      "const visibleText = state.accumulatedText;",
      `if (state.vCompletionAttempted) return;
    const visibleText = state.accumulatedText;
    if (state.vSplit && !state.streamExpired && Buffer.byteLength(visibleText, "utf8") <= 20480) {
        state.vCompletionAttempted = true;
        const update = (text,finish) => sendWeComReply({wsClient, frame, runtime,
            streamId:state.streamId, text, finish});
        let expired=false;
        try { await update(state.vSplit.title,false); }
        catch(err) {
            expired=err instanceof StreamExpiredError;
            if(!expired) runtime.error?.("[wecom] completion preview could not be updated");
        }
        const codeOf = (value) => {
            const code=value?.errcode ?? value?.response?.data?.errcode;
            return typeof code==="number" && Number.isInteger(code) && code!==0;
        };
        let rejected=false;
        let receiptLost=false;
        try {
            const receipt=await wsClient.sendMessage(chatId, {
                msgtype: "markdown", markdown: { content:visibleText }
            });
            rejected=codeOf(receipt);
        } catch(err) {
            rejected=codeOf(err);
            receiptLost=!rejected;
        }
        if (expired) {
            if (rejected || receiptLost) runtime.error?.("[wecom] completion not confirmed on expired stream");
            return;
        }
        const closeText=rejected ? visibleText : receiptLost ?
            "暂未确认送达。如未收到，请回复“重发结果”。" : state.vSplit.title;
        try { await update(closeText,true); }
        catch(err) {
            // A retry here could send another result on the expired stream path.
            runtime.error?.(rejected ? "[wecom] result fallback failed" : "[wecom] could not close work preview");
        }
        return;
    }`,
    );
    once(
      "if (expired) {\n            runtime.log?.(`[wecom] Stream expired, sending final text via sendMessage (proactive)`);",
      "if (expired) {\n            state.vCompletionAttempted = true;",
    );
  } else if (channel === "telegram") {
    insert("const vRenderWork = async (turn) => {", policy);
    once(
      "const endDeliveryCorrelation = beginDeliveryCorrelation();",
      `
    const endDeliveryCorrelation = beginDeliveryCorrelation();
    turn.vDone = vBeginCompletion({
      account:context.route.accountId,session:context.route.sessionKey,
      inbound:context.ctxPayload.MessageSid ?? context.msg.message_id, text:context.ctxPayload.RawBody,
      enabled:!isRoomEvent && !!turn.answerLane.stream
    });`,
    );
    once("turn.vQuestionPause = true;", "turn.vDone?.disable(); turn.vQuestionPause = true;");
    once(
      "await ingestDraftLaneSegments(turn, payload);",
      `
      if (!turn.vDone?.hideAnswer() || payload.isReasoning) await ingestDraftLaneSegments(turn, payload);`,
    );
    // Always let the native dispatcher send the report (including buttons,
    // reply target, topic, durable receipt and delivery authorization).
    insert(
      "async function deliverTelegramProgressModeFinalAnswer(",
      `
    async function vArchiveTelegramWork(turn,payload) {
      const stream=turn.answerLane.stream;
      const tracker=turn.vDone;
      if(!stream || !tracker?.eligible(payload,"final") || turn.vQuestionPause) return false;
      tracker.remember(turn.vWork?.compose(""));
      const record=tracker.seal(payload);
      if(!record) return false;
      turn.progressCompositor.suppress();
      try {
        await stream.waitForInFlight?.();
        if (turn.answerLane.hasStreamedMessage || typeof stream.messageId?.()==="number") {
          const work=Array.from(record.work).slice(0,1700).join("").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
          const text=record.title + (work ? "\\n<blockquote expandable>" + work + "</blockquote>" : "");
          stream.updatePreview({text,parseMode:"HTML"});
          await stream.flush();
          await stream.stop();
        }
      } catch {
        // A failed edit cannot prevent the real answer. Delete the stale
        // draft if possible, never edit a report after a durable send.
        try { await stream.clear(); } catch {}
      }
      turn.vWorkArchived=true;
      return true;
    }
    `,
    );
    once(
      "const afterAcceptedDraft = turn.answerLane.stream?.hasConsumedReplyTarget?.() === true;",
      "const afterAcceptedDraft = !turn.vWorkArchived && turn.answerLane.stream?.hasConsumedReplyTarget?.() === true;",
    );
    once(
      "async function teardownProgressWindow(turn) {",
      "async function teardownProgressWindow(turn) { if(turn.vWorkArchived) return;",
    );
    once(
      'if (!isFollowUp && turn.streamMode === "progress") result = await deliverTelegramProgressModeFinalAnswer(',
      'if (!isFollowUp && (await vArchiveTelegramWork(turn,answerPayload) || turn.streamMode === "progress")) result = await deliverTelegramProgressModeFinalAnswer(',
    );
  } else if (channel === "msteams") {
    insert("function createTeamsReplyStreamController(params) {", policy);
    once(
      "const streamController = createTeamsReplyStreamController({",
      `
    const streamController = createTeamsReplyStreamController({
      vSource:{account:params.accountId,session:params.sessionKey,
        inbound:params.context.activity?.id ?? params.conversationRef.activityId,text:params.context.activity?.text},`,
    );
    once(
      "let tokensEmitted = false;",
      `
    const vDone = vBeginCompletion({...params.vSource,enabled:!!stream});
    let vReturnFinal=false;
    let tokensEmitted = false;`,
    );
    once(
      "const fullText = payload.text;",
      `
      // A native Teams delta is append-only. Once an inline answer starts,
      // keep that same destination through the end of this stream.
      if (payload.isReasoning || (!tokensEmitted && vDone.hideAnswer())) return;
      const fullText = payload.text;`,
    );
    once(
      "preparePayload(payload) {",
      `
    preparePayload(payload,kind) {
      if(stream && !wasCanceled() && !tokensEmitted && !streamFinalizationPending &&
         vDone.eligible(payload,kind)) {
        const record=vDone.seal(payload);
        if(!lastInformativeText) return payload;
        try {stream.emit(record.title);} catch(err){
          if(isStreamCancelledError(err)){canceledLocally=true;return;}
          return payload;
        }
        pendingFinalPayload=payload;
        vReturnFinal=true;
        streamFinalizationPending=true;
        return;
      }`,
    );
    once(
      "deliver: async (payload) => {\n\t\t\tconst preparedPayload = streamController.preparePayload(payload);",
      "deliver: async (payload,info) => {\n\t\t\tconst preparedPayload = streamController.preparePayload(payload,info?.kind);",
    );
    once(
      "const result = await stream.close();\n\t\t\t\tstreamFinalizationPending = false;\n\t\t\t\tif (!result) {",
      `
        const result = await stream.close();
        streamFinalizationPending = false;
        if (!result || vReturnFinal) {`,
    );
    // Show only visible preambles in personal partial mode; retain native
    // progress mode and the normal non-streaming group path.
    once(
      "async onReplyStart() {},\n\t\tonPartialReply(payload) {",
      `
      async onReplyStart() {},
      vPreamble(payload){
        if (!stream || wasCanceled() || streamMode!=="partial" || tokensEmitted || streamFinalizationPending ||
          payload?.isReasoning || payload?.kind!=="preamble" || typeof payload.progressText!=="string" || !payload.progressText.trim()) return;
        const text=Array.from(payload.progressText.trim()).slice(0,800).join("");
        try { stream.update(text); lastInformativeText=text; }
        catch(err){ if(isStreamCancelledError(err)) canceledLocally=true; }
      },
      onPartialReply(payload) {`,
    );
    once(
      "onItemEvent: async (payload) => {\n\t\t\tawait streamController.pushProgressLine(",
      `
      onItemEvent: async (payload) => {
        streamController.vPreamble(payload);
        await streamController.pushProgressLine(`,
    );
  } else {
    throw Error("Unsupported completion channel: " + channel);
  }
  return out;
}

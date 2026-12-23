// This function is embedded once in each built connector by patch-completion.mjs.
// Keep it self-contained. It receives already-authorized inbound routes, never
// raw conversation history or model reasoning.
export function createCompletionTracker(now = Date.now) {
  const latest = new Map();
  return function begin({ account, session, inbound, text, enabled = true }) {
    const start = now();
    const track = enabled && Boolean(session) && Boolean(inbound);
    const key = JSON.stringify([account, session]);
    if (track) {
      latest.delete(key);
      latest.set(key, inbound);
      if (latest.size > 2048) latest.delete(latest.keys().next().value);
    }
    const requested = wantsCompletion(text ?? "");
    function wantsCompletion(text) {
      // Honor a negative request in its own clause, including an intervening
      // task subject. Reading 不用着急，做完后通知我 as one clause drops the opt-in.
      let requested = false;
      let previousEnd = 0;
      const request = /(?:请|记得|再|另行|专门|单独)?(?:通知|提醒|告诉|推给)我/gu;
      for (const match of text.matchAll(request)) {
        const before = text
          .slice(previousEnd, match.index)
          .trimEnd()
          .replace(/[，,]$/u, "")
          .trimEnd();
        previousEnd = match.index + match[0].length;
        const clause = before.split(/[，,。！？.!?；;：:\n]/u).at(-1) ?? "";
        const afterWork = /(?:完成|结束|做完|好了|跑完)(?:后|以后|了|时|之后)?$/u.test(clause);
        // A negative must modify the reminder or its timing, not some other
        // action in the same clause, e.g. 不要忘记告诉我结果.
        const cancel =
          /(?:不用|不要|不必|无需|不需要|别)(?:再|另行|专门|单独)?$/u.test(clause) ||
          (afterWork && /(?:不用|不要|不必|无需|不需要|别(?:再|在|等|$))(?!忘)/u.test(clause));
        if (cancel) {
          // The same rule applies to all supported verbs. A bare cancellation
          // may end in several particles and punctuation or an emoji. A separate
          // object such as 喝水 or 怎么做 belongs to a different instruction.
          const object =
            text
              .slice(previousEnd, previousEnd + 64)
              .trimStart()
              .match(/^[\p{L}\p{N}]+/u)?.[0] ?? "";
          const topic = object
            .replace(/[了啦吧哈呀啊哦喔哟耶诶呢嘛哇吗噢嘞呗咯唉]+$/u, "")
            .replace(/(?:好不好|好|行不行|行|可不可以|可以)$/u, "");
          if (
            /^(?:(?:(?:任务|工作)的?)?(?:完成情况|运行结果|最终结果|结果|进度|状态|完成时间))?了?$/u.test(
              topic,
            )
          ) {
            requested = false;
          }
        } else if (afterWork) {
          requested = true;
        }
      }
      return requested;
    }

    let sealed = false;
    let disabled = false;
    let work = "";
    const due = () =>
      track &&
      !disabled &&
      (requested || now() - start >= 90000 || (latest.has(key) && latest.get(key) !== inbound));
    return {
      due,
      disable() {
        disabled = true;
      },
      hideAnswer() {
        return sealed || due();
      },
      // Only public, structured progress. Never snapshot rendered answer text.
      remember(text) {
        if (!sealed && typeof text === "string" && text.trim()) work = text.trim();
      },
      eligible(payload, kind) {
        const value = typeof payload?.text === "string" ? payload.text.trim() : "";
        return (
          kind === "final" &&
          !sealed &&
          due() &&
          Boolean(value) &&
          !/^(?:NO_REPLY|HEARTBEAT_OK|Turn yielded\.)$/iu.test(value) &&
          !payload.isReasoning &&
          !payload.isCommentary &&
          !payload.mediaUrl &&
          !payload.mediaUrls?.length &&
          !payload.channelData?.askUser &&
          !payload.presentation
        );
      },
      seal(payload) {
        if (sealed || !due()) return;
        sealed = true;
        const elapsed = Math.max(0, Math.floor((now() - start) / 1000));
        const minutes = Math.floor(elapsed / 60);
        const duration = [
          minutes && minutes + " 分",
          (elapsed % 60 || !minutes) && (elapsed % 60) + " 秒",
        ]
          .filter(Boolean)
          .join(" ");
        const title = (payload?.isError ? "任务遇到问题" : "✓ 已工作") + " " + duration;
        return { title, work: work === payload?.text?.trim() ? "" : work };
      },
    };
  };
}

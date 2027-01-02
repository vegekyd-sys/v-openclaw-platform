// Optional candidate, applied only to the already verified VLab Feishu bundle.
// The upstream extension lacks V's precreated CardKit entities and the parallel
// initial PUT. Keep this change local to the platform that owns that behavior.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { once, part, sha, verifyScope } from "./build.mjs";

export const original = "c5e2c06ca2485afa4d8b9fa0826fe1d6e60ff67a2bb545f606ae9e5f9313b239";

// A short-lived slot belongs to one session and one card send. It accepts only
// the normal partial-reply queue's classified text. No pending payload, tool
// event or reasoning delta is ever passed to its writer.
export function makeFirstAnswerSlot(generation) {
  let start;
  let issued = false;
  return {
    arm(write) {
      start = write;
    },
    disarm() {
      start = undefined;
    },
    stillPending() {
      return !issued;
    },
    offer(update, owner, answer) {
      if (
        !start ||
        issued ||
        !owner ||
        typeof answer !== "string" ||
        !answer.trim() ||
        ["<", "{", "["].includes(answer.trimStart()[0]) ||
        /^(?:NO_REPLY|HEARTBEAT_OK|Turn yielded\.)$/iu.test(answer.trim()) ||
        !update ||
        update.generation !== generation ||
        update.session !== owner ||
        update.isCurrent ||
        !update.hasAnswer ||
        update.combined !== answer
      )
        return;
      issued = start(answer) === true;
    },
  };
}

export function buildCardOverlap(base) {
  assert.equal(sha(base), original, "expected the verified phase-three monitor");
  const patch = (old, replacement) => {
    base = once(base, old, replacement);
  };
  const prev = base;
  const oldWrite = part(base, "const vInitialPut = vInitialText ?", "const vSendStartedAt");
  const write = part(oldWrite, "this.replaceCardContent(vInitialText,", " : null;");
  // Reuse the original PUT, success bookkeeping and graceful failure behavior.
  // The normal queue still retries the confirmed answer if this PUT failed.
  patch(
    oldWrite,
    `const vSetFirst = (vInitialText) => ${write};
    let vInitialPut = vInitialText ? vSetFirst(vInitialText) : null;
    const slot = !vInitialPut && vPrecreated && VFEISHU_CARD_PRECREATE_ENABLED &&
      !options?.taskUuid && !options?.taskCheckpoint && options?.vAnswerSlot;
    if (slot) slot.arm((text) => {
      if (vInitialPut || this.closed || this.vAskAttached ||
          this.state?.cardId !== cardId || this.state.sentText ||
          this.state.currentText || this.state.messageId || this.pendingText) return false;
      const visible = cardImageLinks(text);
      if (!visible) return false;
      vInitialPut = vSetFirst(visible);
      return true;
    });
    `,
  );
  patch(
    "throw error;\n\t\t}\n\t\tconst vSendMs",
    `throw error;
    } finally {
      if (slot) slot.disarm();
    }
    const vSendMs`,
  );
  patch("initialText: Boolean(vInitialText)", "initialText: Boolean(vInitialPut)");

  // Allocation is limited to a public Neon preview that actually initiated
  // a new, non-task stream. Weak ownership avoids carrying this into a retry.
  patch(
    "const startStreaming = () => {",
    `const vAnswerSlots = new WeakMap();
    const vMakeFirstAnswerSlot = ${makeFirstAnswerSlot.toString()};
    const startStreaming = (fromPending = false) => {`,
  );
  patch(
    "activeStreamingGeneration = generation;",
    `activeStreamingGeneration = generation;
      if (fromPending === true && !params.boundTaskPresentation &&
          responsePrefixContextProvider().agentRuntime === "antigravity-cli") {
        vAnswerSlots.set(session, vMakeFirstAnswerSlot(generation));
      }`,
  );
  const initial = "initialText: () => buildCombinedStreamText(reasoningText, streamText)";
  patch(initial, `vAnswerSlot: vAnswerSlots.get(session),\n          ${initial}`);
  const preview =
    'flushStreamingCardUpdate(buildCombinedStreamText("", cleaned), payload.isCurrent);';
  patch(
    "startStreaming();\n                    " + preview,
    `startStreaming(true);
                    const slot = vAnswerSlots.get(streaming);
                    flushStreamingCardUpdate(buildCombinedStreamText("", cleaned),
                      slot ? () => slot.stillPending() && payload.isCurrent() : payload.isCurrent);`,
  );
  const classified = part(base, "queueStreamingUpdate(cleaned, {", "return false;");
  patch(
    classified,
    classified +
      `// Only a genuine plain answer can use the open slot. Existing
        // cancellation, classification, hooks and close checks stay in charge.
        if (!idleRequestedForReply && !streaming?.vAskAttached && !vModelCardShownCount &&
            !reasoningText && streamText === cleaned &&
            activeStreamingGeneration !== undefined &&
            activeStreamingGeneration === latestStreamingUpdate?.generation) {
          vAnswerSlots.get(streaming)?.offer(latestStreamingUpdate, streaming, cleaned);
        }
        `,
  );
  verifyScope(prev, base);
  return base;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [source, target] = process.argv.slice(2);
  assert(
    source && target && resolve(source) !== resolve(target),
    "monitor input and new output required",
  );
  const content = buildCardOverlap(readFileSync(source, "utf8"));
  writeFileSync(target, content, { flag: "wx" });
  console.log(sha(content));
}

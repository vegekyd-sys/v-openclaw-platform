import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import fs from "node:fs";

export const baseSha = "4fbf250f73d0f11da6452ec90fc57d749f9b0cbc0f3b60897fb6822d3f149b46";
export function patchFeishuFileLane(base) {
  assert.equal(createHash("sha256").update(base).digest("hex"), baseSha);
  let src = base;
  const change = (anchor, replacement) => {
    assert.equal(src.split(anchor).length, 2, anchor);
    src = src.replace(anchor, () => replacement);
  };
  const helper = fs.readFileSync(new URL("./feishu-file-burst.js.txt", import.meta.url), "utf8");
  change(
    "function createFeishuDurableIngress(options) {",
    helper + "\nfunction createFeishuDurableIngress(options) {",
  );
  change(
    "inspect: (rawEnvelope, context) => {",
    `onDurableAdmission: (raw, { isNew }) => {
      if (isNew) options.noteFile?.(raw);
    },
    inspect: (rawEnvelope, context) => {`,
  );
  change(
    "const eventDispatcher = createEventDispatcher(account);",
    `const eventDispatcher = createEventDispatcher(account);
    const fileBurst = connectionMode === "websocket" && account.appId
      ? createFeishuFileBurst(account.appId, abortSignal) : void 0;`,
  );
  change(
    "dispatcher: eventDispatcher,",
    "dispatcher: eventDispatcher,\n      noteFile: fileBurst?.admit,",
  );
  change(
    "registerEventHandlers(eventDispatcher, {",
    "registerEventHandlers(eventDispatcher, {\n      fileBurst,",
  );
  change(
    "return handleFeishuMessage(params);",
    "return handleFeishuMessage({ ...params, fileBurst: context.fileBurst });",
  );
  change("let requireMention = false;", "let allowNextFile;\n  let requireMention = false;");
  change(
    "if ((await resolveFeishuGroupConversationIngressAccess({",
    "const checkGroup = () => resolveFeishuGroupConversationIngressAccess({",
  );
  change(
    "groupExplicitlyConfigured\n\t\t})).ingress.admission",
    "groupExplicitlyConfigured\n\t\t});\n\t\tif ((await checkGroup()).ingress.admission",
  );
  change(
    "const groupSenderActivationIngress = await resolveFeishuGroupSenderActivationIngressAccess({",
    "const checkSender = (mentionedBot) => resolveFeishuGroupSenderActivationIngressAccess({",
  );
  change(
    "mentionedBot: ctx.mentionedBot || params.askUserAnswerOnly === true\n\t\t});",
    `mentionedBot
    });
    const groupSenderActivationIngress = await checkSender(ctx.mentionedBot || params.askUserAnswerOnly === true);
    if (!requireMention && !broadcastAgents && groupSession?.groupSessionScope === "group" && params.fileBurst) {
      allowNextFile = async (next) => {
        const key = resolveFeishuMessageDedupeKey(next);
        if (!key || await hasProcessedFeishuMessage(key, account.accountId, log)) return false;
        if ((await checkGroup()).ingress.admission !== "dispatch") return false;
        const access = await checkSender(false);
        return access.senderAccess.decision === "allow" && access.ingress.admission === "dispatch";
      };
    }`,
  );
  const start = src.indexOf("const mediaList = await resolveFeishuMediaList({");
  const end = src.indexOf("const unavailableMediaCount", start);
  assert(start > 0 && end > start);
  change(
    src.slice(start, end),
    `const loadMedia = (item) => resolveFeishuMediaList({
      cfg, messageId: item.message.message_id, messageType: item.message.message_type,
      content: item.message.content, maxBytes: mediaMaxBytes, log, accountId: account.accountId
    });
    const mediaList = await (params.fileBurst && allowNextFile && processingClaim && turnAdoptionLifecycle && event.message.message_type === "file"
      ? params.fileBurst.resolve({event, signal: turnAdoptionLifecycle.abortSignal, authorize: allowNextFile, load: loadMedia})
      : loadMedia(event));
    `,
  );
  return src;
}

// The helper is compiled from openclaw-versa#21, extensions/feishu/src/file-burst.ts,
// using that checkout's esbuild --target=node22 and removing the "export " prefix.
// Keep the deployed chunk's other patches and module aliases intact.

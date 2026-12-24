import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const plan = JSON.parse(readFileSync(new URL("./owner-grant-1224.plan.json", import.meta.url)));
const [reply, meta, prompt, feishu] = plan.files.map(({ source, after }) => {
  const file = new URL("../" + source, import.meta.url);
  const text = readFileSync(file, "utf8");
  assert.equal(createHash("sha256").update(text).digest("hex"), after);
  execFileSync(process.execPath, ["--input-type=module", "--check"], {input:text});
  return text;
});
const verify = runInNewContext(reply.slice(reply.indexOf("function isVerifiedOwnerMessage("),
  reply.indexOf("async function prepareReplyRunContext(")) + "\nisVerifiedOwnerMessage", {normalizeChatType: x => x});
for (const ChatType of ["direct","group"]) {
  const ctx = { SenderId: "owner", ChatType, MessageSid: "m", Provider: "feishu",
    OriginatingChannel: "feishu", InboundAccessAuthorized: true, InboundEventKind: "user_request" };
  const params = { ctx, sessionCtx: {...ctx}, command: {senderId:"owner",senderIsOwner:true,channel:"feishu"},
    cfg: {commands:{ownerAllowFrom:["feishu:owner","telegram:another"]}} };
  assert.equal(verify(params), true);
  for (const change of [{SenderIsBot:true},{ForwardedFromType:"merge_forward"},{MessageSid:"old"},
    {InboundAccessAuthorized:false},{InboundEventKind:"system_event"},{InputProvenance:{kind:"inter_session"}}]) {
    assert.equal(verify({...params,ctx:{...ctx,...change}}),false);
  }
  for (const ownerAllowFrom of [[],["*"],["feishu:*"],["feishu:other"],["feishu:owner","feishu:other"]]) {
    assert.equal(verify({...params,cfg:{commands:{ownerAllowFrom}}}),false);
  }
  const other = {...ctx, SenderId:"other"};
  assert.equal(verify({...params,ctx:other,sessionCtx:other,command:{...params.command,senderId:"other"}}),false);
}
assert.equal(reply.split("envelopeOptions, inboundContextSessionEntry, verifiedOwner)").length,3);
assert.ok(meta.includes("verified_owner: options?.verifiedOwner === true"));
assert.ok(meta.includes("verified_owner: verifiedOwner"));
assert.ok(prompt.includes("Identity alone is not consent"));
assert.ok(feishu.includes('event.message.message_type === "merge_forward" ? { ForwardedFromType: "merge_forward" }'));
console.log("4 compiled files and owner verification scenarios passed");


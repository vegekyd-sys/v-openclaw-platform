import assert from "node:assert/strict";
import test from "node:test";

import { decideRequester, isGuarded, mergePolicy } from "../core/policy.js";

const owners = ["feishu:ou_owner"];

test("every connected node tool is owner only unless public", () => {
  const policy = mergePolicy({ owners }, { public: ["map_*"] });
  const nodes = new Set(["iphone_look", "map_route"]);
  assert.deepEqual(isGuarded("iphone_look", policy, nodes), { guarded: true, why: "node-tool" });
  assert.equal(isGuarded("map_route", policy, nodes).guarded, false);
  assert.equal(isGuarded("read", policy, nodes).guarded, false);
});

test("ownerOnly globs guard without a node list; the file can switch allNodeTools off", () => {
  const policy = mergePolicy({ owners, ownerOnly: ["iphone_*"] }, { allNodeTools: false });
  assert.equal(isGuarded("iphone_do", policy, null).guarded, true);
  assert.equal(isGuarded("zr_ping", policy, new Set(["zr_ping"])).guarded, false);
});

test("only the host's requester decides; no requester fails closed", () => {
  assert.equal(decideRequester({ channel: "feishu", senderId: "ou_owner" }, owners).allowed, true);
  assert.equal(decideRequester({ channel: "feishu", senderId: "ou_other", senderIsOwner: true }, owners).allowed, false);
  assert.equal(decideRequester({ channel: "feishu", senderIsOwner: true }, owners).allowed, true);
  assert.equal(decideRequester({ channel: "feishu", senderIsOwner: false }, owners).allowed, false);
  assert.deepEqual(decideRequester(undefined, owners), { allowed: false, actor: null, basis: "no-requester" });
});

test("policy file owners add to config owners", () => {
  const policy = mergePolicy({ owners }, { owners: ["telegram:42"] });
  assert.equal(decideRequester({ channel: "telegram", senderId: "42" }, policy.owners).allowed, true);
});

import { decideCall, forbiddenArgs, isDirectInvoke } from "../core/policy.js";

const nodes = new Set(["v_map", "iphone_look"]);
const owner = { channel: "feishu", senderId: "ou_owner" };
const stranger = { channel: "feishu", senderId: "ou_other" };

test("direct calls (tools.invoke) are operator calls: allowed with no requester; off with directInvoke:false", () => {
  const policy = mergePolicy({ owners }, {});
  assert.equal(isDirectInvoke("rpc-agent-1733550000000"), true);
  assert.equal(isDirectInvoke("http-agent-1"), true);
  for (const id of ["call_abc", "toolu_01x", "mcp-1f2e", undefined, "node-1"]) assert.equal(isDirectInvoke(id), false, String(id));
  assert.deepEqual(decideCall({ toolName: "v_map", toolCallId: "rpc-agent-1", sessionKey: "agent:makaron:feishu:direct:ou_owner" }, policy, nodes), { allowed: true, guarded: true, why: "node-tool", basis: "direct-invoke", actor: "operator" });
  assert.equal(decideCall({ toolName: "v_map", toolCallId: "rpc-agent-1" }, mergePolicy({ owners }, { directInvoke: false }), nodes).allowed, false);
  // A model call still needs the owner.
  assert.equal(decideCall({ toolName: "v_map", toolCallId: "call_1", requester: stranger }, policy, nodes).allowed, false);
  assert.equal(decideCall({ toolName: "v_map", toolCallId: "call_1", requester: owner }, policy, nodes).allowed, true);
});

test("directOnlyArgs: a model call carrying them is refused, even for a public tool and even for the owner", () => {
  const policy = mergePolicy({ owners, directOnlyArgs: { v_map: ["at", "details"] } }, { public: ["v_map"] });
  assert.deepEqual(forbiddenArgs("v_map", { action: "find", at: { lat: 1, lng: 2 } }, policy), ["at"]);
  assert.deepEqual(forbiddenArgs("v_map", { action: "find", at: undefined }, policy), []);
  assert.deepEqual(forbiddenArgs("iphone_look", { at: 1 }, policy), []);
  for (const requester of [owner, stranger, undefined]) {
    const d = decideCall({ toolName: "v_map", params: { action: "find", at: { lat: 1, lng: 2 } }, toolCallId: "call_1", requester }, policy, nodes);
    assert.equal(d.allowed, false);
    assert.equal(d.why, "direct-only-args");
  }
  assert.equal(decideCall({ toolName: "v_map", params: { details: true }, toolCallId: "toolu_1", requester: owner }, policy, nodes).why, "direct-only-args");
  // Public tool, no forbidden args: no opinion (anyone may use it).
  assert.equal(decideCall({ toolName: "v_map", params: { action: "find", near: "外滩" }, toolCallId: "call_1", requester: stranger }, policy, nodes), null);
  // Direct call with `at`: allowed.
  assert.equal(decideCall({ toolName: "v_map", params: { at: { lat: 1, lng: 2 }, details: true }, toolCallId: "rpc-agent-9" }, policy, nodes), null);
  // The file can add a rule live.
  const later = mergePolicy({ owners }, { directOnlyArgs: { "iphone_*": ["raw"] } });
  assert.equal(decideCall({ toolName: "iphone_look", params: { raw: 1 }, toolCallId: "call_1", requester: owner }, later, nodes).why, "direct-only-args");
});

test("Public voice visitors get no node tool, direct or not, unless publicVisitors lists it", () => {
  const visitor = "agent:makaron:feishu:direct:ou_voicepublic0a1b2c";
  const policy = mergePolicy({ owners }, { public: ["v_map"] });
  for (const toolCallId of ["rpc-agent-1", "call_1"]) {
    const d = decideCall({ toolName: "v_map", params: { action: "find" }, toolCallId, sessionKey: visitor }, policy, nodes);
    assert.equal(d.allowed, false, toolCallId);
    assert.equal(d.why, "public-visitor");
  }
  assert.equal(decideCall({ toolName: "v_map", toolCallId: "rpc-agent-1", sessionKey: "voice:guest:abc" }, policy, nodes).why, "public-visitor");
  const opened = mergePolicy({ owners }, { public: ["v_map"], publicVisitors: ["v_map"] });
  assert.equal(decideCall({ toolName: "v_map", params: {}, toolCallId: "rpc-agent-1", sessionKey: visitor }, opened, nodes), null);
  // Not a node tool: not the guard's business.
  assert.equal(decideCall({ toolName: "read", toolCallId: "call_1", sessionKey: visitor }, policy, nodes), null);
});

test("a phone can be restricted to one authenticated owner DM for both model and direct calls", () => {
  const sessionKey="agent:makaron:feishu:direct:ou_owner";
  const policy=mergePolicy({owners,ownerOnly:["iphone_*"],sessionLimits:{"iphone_*":[sessionKey]}},
    {directOnlyArgs:{"iphone_*":["holder","details"]}});
  const base={toolName:"iphone_ask_poki",toolCallId:"call_1",requester:owner,sessionKey};
  const decide=(p,config=policy)=>decideCall({...base,...p},config,nodes);
  assert.equal(decide({}).allowed,true);
  assert.equal(decide({requester:stranger}).allowed,false);
  assert.equal(decide({params:{holder:"voice"}}).allowed,false);
  assert.equal(decide({toolCallId:"rpc-agent-1",params:{holder:"voice"}}).allowed,true);
  for(const key of [undefined,"","agent:makaron:feishu:group:chat","agent:makaron:feishu:direct:ou_other",sessionKey+":thread:x"]){
    for(const toolCallId of ["call_1","rpc-agent-1"])assert.equal(decide({sessionKey:key,toolCallId}).allowed,false);
  }
  for(const invalid of [null,[],[""],"bogus",["*"]]){
    const narrow=mergePolicy({owners,sessionLimits:{"iphone_*":[sessionKey]}},{sessionLimits:{"iphone_*":invalid}});
    assert.equal(decide({},narrow).allowed,false);
  }
  const publicFile=mergePolicy({owners,sessionLimits:{"iphone_*":[sessionKey]}},{public:["*"]});
  assert.equal(decide({requester:stranger},publicFile).allowed,false);
  assert.equal(decide({requester:null},publicFile).allowed,false);
  assert.equal(decide({sessionKey:sessionKey+":other"},publicFile).allowed,false);
  assert.equal(decide({toolName:"v_map",sessionKey:"elsewhere"}).allowed,true);
});

for (const control of ["iphone_control", "iphone_ask_poki"]) {
  test("owner group handoffs, topics and reserved arguments for " + control, () => {
    const dm="agent:makaron:feishu:direct:ou_owner";
    const key="agent:makaron:feishu:group:oc_backup";
    const requester={channel:"feishu",accountId:"default",senderId:"ou_owner"};
    const config={owners:[...owners,"feishu:ou_other"],sessionLimits:{"iphone_*":[dm]},directOnlyArgs:{"iphone_*":["holder","details"]}};
    const enabled={iphoneGroupAccount:"default"};
    const run=(patch={},file=enabled)=>decideCall({toolName:control,toolCallId:"call_1",params:{task:"play"},requester,sessionKey:key,...patch},mergePolicy(config,file),nodes).allowed;
    assert.equal(run({},{}),false);
    for (const sessionKey of [key,key.replace("backup","other"),key+":sender:ou_owner",key+":topic:om_ab12",key+":topic:om_ab12:sender:ou_owner"]) {
      assert.equal(run({sessionKey}),true);
      assert.equal(run({sessionKey,requester:{...requester,senderId:"ou_other",senderIsOwner:true}}),false);
    }
    for(const sender of [null,{}, {senderIsOwner:true}, {...requester,senderId:"ou_visitor"}, {...requester,accountId:"other"}, {...requester,channel:"telegram"}])
      assert.equal(run({requester:sender,params:{senderId:"ou_owner",task:"do"}}),false);
    for(const id of ["rpc-1","http-1"])assert.equal(run({toolCallId:id}),false);
    for(const patch of [{params:{holder:"voice"}},{params:{details:true}},{sessionKey:key+":sender:ou_other"},{sessionKey:key+":thread:unknown"},{sessionKey:key.replace("makaron","other")},{toolName:"iphone_look"},{toolName:"iphone_do"}])
      assert.equal(run(patch),false);
    assert.equal(run({},{...enabled,sessionLimits:{"iphone_ask_poki":[]}}),false);
    assert.equal(run({sessionKey:dm,toolCallId:"rpc-1",requester:null}),true);
  });

  test("cached and current identifiers share restrictions, never public access: " + control, () => {
    const dm = "agent:makaron:feishu:direct:ou_owner";
    const requester = {channel:"feishu",accountId:"default",senderId:"ou_owner"};
    const sibling = control === "iphone_control" ? "iphone_ask_poki" : "iphone_control";
    const policy = mergePolicy({owners, allNodeTools:false, sessionLimits:{[sibling]:[dm]},
      directOnlyArgs:{[sibling]:["holder","details"]}}, {public:["*"]});
    const run = patch => decideCall({toolName:control,toolCallId:"call_1",params:{task:"read"},sessionKey:dm,requester,...patch},policy,null).allowed;
    assert.equal(run({}),true);
    for(const patch of [{sessionKey:dm+"2"}, {sessionKey:"voice:guest:x"}, {requester:null},
      {requester:{...requester,senderId:"ou_other"}}, {params:{holder:"voice"}}, {params:{details:true}}])
      assert.equal(run(patch),false);
    const uncatalogued = mergePolicy({owners,allNodeTools:false},{public:["*"]});
    assert.equal(isGuarded(control,uncatalogued,null).guarded,true);
    assert.equal(run({toolName:control.toUpperCase(),sessionKey:dm+"2"}),false);
    assert.equal(decideCall({toolName:control,toolCallId:"rpc-1",sessionKey:"voice:guest:x"},uncatalogued,null).allowed,false);
  });
}

test("the guard rechecks each host turn in the very same Feishu group", async (t) => {
  // The platform checkout does not install the Gateway SDK peer dependency.
  const {registerHooks}=await import("node:module");
  const hookModule=registerHooks({resolve(specifier,ctx,next) {
    if(specifier==="openclaw/plugin-sdk/plugin-entry")
      return {shortCircuit:true,url:"data:text/javascript,export const definePluginEntry = entry => entry"};
    return next(specifier,ctx);
  }});
  t.after(()=>hookModule.deregister());
  const {default:plugin}=await import("../index.js");
  let hook;
  plugin.register({pluginConfig:{owners,allNodeTools:false,iphoneGroupAccount:"default",
    sessionLimits:{"iphone_*":["agent:makaron:feishu:direct:ou_owner"]}},
    on:(name,fn)=>{if(name==="before_tool_call")hook=fn;}});
  const call={toolName:"iphone_control",toolCallId:"call_1",params:{task:"music"}};
  const turn=senderId=>({sessionKey:"agent:makaron:feishu:group:oc_group",requester:{accountId:"default",channel:"feishu",senderId}});
  assert.equal(await hook(call,turn("ou_owner")),undefined);
  const refusal=await hook(call,turn("ou_stranger"));
  assert.equal(refusal.block,true);
  assert.doesNotMatch(refusal.blockReason,/私聊/);
  assert.equal((await hook(call,turn(null))).block,true);
  assert.equal(await hook(call,turn("ou_owner")),undefined);
});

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

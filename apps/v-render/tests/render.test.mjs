import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { build } from "../build.mjs";
import { chatTypeOf, conversationOf, createImpl, stampCallbacks } from "../impl/render-tool.mjs";
import { failImage, putImage, writeRender } from "../impl/spool.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "v-render-test-"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const CONFIG = { channels: { feishu: { appId: "cli_test", appSecret: "secret-test-value" } } }; // made up
const OWNER_DM = { messageChannel: "feishu", deliveryContext: { channel: "feishu", to: "user:ou_owner" }, senderIsOwner: true, config: CONFIG };

/** A fake Feishu Open API: records messages, uploads and patches. */
function fakeFeishu() {
  const calls = [];
  let n = 0;
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    const json = (data) => ({ ok: true, json: async () => ({ code: 0, ...data }) });
    if (u.pathname.endsWith("/tenant_access_token/internal")) return { ok: true, json: async () => ({ code: 0, tenant_access_token: "t", expire: 7200 }) };
    if (u.pathname === "/open-apis/im/v1/images") { calls.push({ kind: "upload" }); return json({ data: { image_key: `img_${++n}` } }); }
    if (u.pathname === "/open-apis/im/v1/messages" && init.method === "POST") {
      const body = JSON.parse(init.body);
      calls.push({ kind: "send", to: body.receive_id, type: u.searchParams.get("receive_id_type"), card: JSON.parse(body.content) });
      return json({ data: { message_id: `om_${++n}` } });
    }
    if (init.method === "PATCH") { calls.push({ kind: "patch", id: u.pathname.split("/").pop(), card: JSON.parse(JSON.parse(init.body).content) }); return json({}); }
    return { ok: false, status: 404, json: async () => ({ code: 404 }) };
  };
  return { calls, fetchImpl };
}

const card = { schema: "2.0", body: { elements: [{ tag: "img", img_key: "@v-image:map" }, { tag: "markdown", content: "hi" }] } };

test("Feishu: the card goes to the turn's conversation with its picture, once", async () => {
  const spool = tmp();
  const { calls, fetchImpl } = fakeFeishu();
  const impl = await createImpl({ config: { spoolDir: spool }, fetchImpl });
  await impl.selfTest();
  const ref = writeRender(spool, { tool: "v_x", text: "fallback", feishu: card, images: ["map"] });
  putImage(spool, ref, "map", PNG);
  const out = await impl.tools.v_card(OWNER_DM, "call_1", { ref });
  assert.equal(out.details.sent, true, JSON.stringify(out));
  const send = calls.find((c) => c.kind === "send");
  assert.equal(send.to, "ou_owner");
  assert.equal(send.type, "open_id");
  assert.equal(send.card.body.elements[0].img_key, "img_1");
  assert.equal(out.details.via, "deliveryContext");
  const again = await impl.tools.v_card(OWNER_DM, "call_2", { ref });
  assert.equal(again.details.error, "already-sent");
});

test("a late picture: the card goes without it, then the same card is patched", async () => {
  const spool = tmp();
  const { calls, fetchImpl } = fakeFeishu();
  const store = {};
  const impl = await createImpl({ config: { spoolDir: spool, imageWaitMs: 100, imagePatchMs: 3000 }, fetchImpl, store });
  const ref = writeRender(spool, { tool: "v_x", text: "fallback", feishu: card, images: ["map"] });
  const out = await impl.tools.v_card({ ...OWNER_DM, deliveryContext: { channel: "feishu", to: "chat:oc_group" } }, "c", { ref });
  assert.equal(out.details.later, 1);
  const sent = calls.find((c) => c.kind === "send");
  assert.equal(sent.type, "chat_id");
  assert.deepEqual(sent.card.body.elements.map((e) => e.tag), ["markdown"]);
  putImage(spool, ref, "map", PNG);
  await Promise.all([...store.pending]);
  const patch = calls.find((c) => c.kind === "patch");
  assert.equal(patch.id, out.details.messageId);
  assert.match(patch.card.body.elements[0].img_key, /^img_\d+$/u);
  assert.equal(calls.filter((c) => c.kind === "upload").length, 1);
});

test("a picture that failed is left out without waiting", async () => {
  const spool = tmp();
  const { fetchImpl } = fakeFeishu();
  const impl = await createImpl({ config: { spoolDir: spool, imageWaitMs: 5000 }, fetchImpl });
  const ref = writeRender(spool, { tool: "v_x", text: "f", feishu: card, images: ["map"] });
  failImage(spool, ref, "map", "timeout");
  const t = Date.now();
  const out = await impl.tools.v_card(OWNER_DM, "c", { ref });
  assert.ok(Date.now() - t < 1000);
  assert.deepEqual(out.details.imageWhy, { map: "timeout" });
  assert.equal(out.details.later, 0);
});

test("other channels get the text; nothing is claimed", async () => {
  const spool = tmp();
  const { calls, fetchImpl } = fakeFeishu();
  const impl = await createImpl({ config: { spoolDir: spool }, fetchImpl });
  const ref = writeRender(spool, { tool: "v_x", text: "1. a\n2. b", feishu: card });
  const out = await impl.tools.v_card({ messageChannel: "telegram", deliveryContext: { channel: "telegram", to: "123" }, config: CONFIG }, "c", { ref });
  assert.equal(out.details.sent, false);
  assert.match(out.content[0].text, /1\. a/u);
  assert.equal(calls.length, 0);
});

test("bad, unknown and expired refs are refused", async () => {
  const spool = tmp();
  const impl = await createImpl({ config: { spoolDir: spool }, fetchImpl: fakeFeishu().fetchImpl });
  assert.equal((await impl.tools.v_card(OWNER_DM, "c", { ref: "../../x" })).details.error, "bad-ref");
  assert.equal((await impl.tools.v_card(OWNER_DM, "c", { ref: "a".repeat(32) })).details.error, "unknown-ref");
  const ref = writeRender(spool, { tool: "v_x", text: "f", feishu: card, ttlMs: 1 });
  await sleep(5);
  assert.equal((await impl.tools.v_card(OWNER_DM, "c", { ref })).details.error, "expired");
});

test("with a policy file: a ref from a non-public tool renders only for the owner", async () => {
  const spool = tmp();
  const policyFile = path.join(tmp(), "policy.json");
  fs.writeFileSync(policyFile, JSON.stringify({ public: ["v_map*"] }));
  const impl = await createImpl({ config: { spoolDir: spool, policyFile }, fetchImpl: fakeFeishu().fetchImpl });
  const stranger = { ...OWNER_DM, senderIsOwner: false, deliveryContext: { channel: "feishu", to: "chat:oc_g" } };
  const priv = writeRender(spool, { tool: "v_iphone_look", text: "f", feishu: card });
  assert.equal((await impl.tools.v_card(stranger, "c", { ref: priv })).details.error, "owner-only");
  assert.equal((await impl.tools.v_card(OWNER_DM, "c", { ref: priv })).details.sent, true);
  const pub = writeRender(spool, { tool: "v_map_card", text: "f", feishu: card });
  assert.equal((await impl.tools.v_card(stranger, "c", { ref: pub })).details.sent, true);
});

test("conversationOf: delivery context first, then the session key", () => {
  assert.deepEqual(conversationOf({ messageChannel: "feishu", deliveryContext: { to: "chat:oc_1", accountId: "a" } }), { channel: "feishu", target: "chat:oc_1", accountId: "a", via: "deliveryContext" });
  assert.equal(conversationOf({ sessionKey: "agent:makaron:feishu:direct:ou_9" }).target, "ou_9");
  assert.equal(conversationOf({ sessionKey: "agent:makaron:feishu:direct:ou_9" }).channel, "feishu");
  assert.equal(conversationOf({ sessionKey: "agent:makaron:main" }).via, "none");
});

test("card callbacks carry the conversation they were sent into", async () => {
  const quick = (q) => ({ tag: "button", behaviors: [{ type: "callback", value: { oc: "ocf1", k: "quick", a: "feishu.payload.button", q } }] });
  const own = { oc: "ocf1", k: "quick", a: "x", q: "keep", c: { t: "group", h: "oc_other" } };
  const buttons = { schema: "2.0", body: { elements: [quick("我选 1. 面"), { tag: "button", behaviors: [{ type: "callback", value: own }] }, { tag: "button", behaviors: [{ type: "open_url", default_url: "https://example.invalid" }] }] } };
  const stamped = stampCallbacks(buttons, { chatType: "group", chatId: "oc_room" });
  assert.deepEqual(stamped.body.elements[0].behaviors[0].value.c, { t: "group", h: "oc_room" });
  assert.deepEqual(stamped.body.elements[1].behaviors[0].value.c, { t: "group", h: "oc_other" }, "a value's own c stays");
  assert.equal(stamped.body.elements[2].behaviors[0].c, undefined);
  assert.deepEqual(stampCallbacks(buttons, { chatType: "p2p", chatId: "oc_dm" }).body.elements[0].behaviors[0].value.c, { t: "p2p" });
  assert.equal(chatTypeOf({ sessionKey: "agent:makaron:feishu:direct:ou_1" }), "p2p");
  assert.equal(chatTypeOf({ sessionKey: "agent:makaron:feishu:group:oc_1" }), "group");
  assert.equal(chatTypeOf({}, { receiveIdType: "open_id" }), "p2p");

  const spool = tmp();
  const { calls, fetchImpl } = fakeFeishu();
  const impl = await createImpl({ config: { spoolDir: spool }, fetchImpl });
  const ref = writeRender(spool, { tool: "v_x", text: "fallback", feishu: buttons });
  assert.equal((await impl.tools.v_card({ ...OWNER_DM, sessionKey: "agent:makaron:feishu:direct:ou_owner" }, "c", { ref })).details.sent, true);
  assert.deepEqual(calls.find((c) => c.kind === "send").card.body.elements[0].behaviors[0].value.c, { t: "p2p" });
});

test("build: shell + release + current; the shell is the vendored hotswap shell", () => {
  const out = tmp();
  const { rev, files } = build(out);
  assert.equal(fs.readFileSync(path.join(out, "current"), "utf8").trim(), rev);
  for (const f of ["index.js", "hotswap-shell.mjs", "surface.json", "openclaw.plugin.json", `releases/${rev}/impl.mjs`, `releases/${rev}/spool.mjs`, `releases/${rev}/feishu.mjs`]) assert.ok(files.includes(f), f);
  assert.equal(fs.readFileSync(path.join(here, "..", "plugin", "hotswap-shell.mjs"), "utf8"), fs.readFileSync(path.join(here, "..", "..", "..", "platform", "plugin-hotswap", "hotswap-shell.mjs"), "utf8"));
  const manifest = JSON.parse(fs.readFileSync(path.join(out, "openclaw.plugin.json"), "utf8"));
  const surface = JSON.parse(fs.readFileSync(path.join(out, "surface.json"), "utf8"));
  assert.deepEqual(manifest.contracts.tools, surface.tools.map((t) => t.name));
});

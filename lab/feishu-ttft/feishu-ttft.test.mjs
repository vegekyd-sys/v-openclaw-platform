import { test } from "node:test";
import assert from "node:assert/strict";
import { buildBatch } from "./build.mjs";
import { providerPatch, providerInputs } from "./providers.mjs";
import { maintenancePatch, maintenanceInputs } from "./maintenance.mjs";
import { timePlan } from "./timer.mjs";
import { fixturePath } from "./fixture.mjs";
import { applyCardBatch, watchCards, classifyTiming, firstNumericBody } from "./wire.mjs";
import { FakeFeishu } from "../candidate/feishu-fake-open-api.mjs";
import { select, buildPlan } from "./plan.mjs";

function update(element_id, content) {
  return {
    action: "update_element",
    params: { element_id, element: { tag: "markdown", element_id, content } },
  };
}
const note = update("note", "final note");
const settings = {
  action: "partial_update_setting",
  params: { settings: { config: { streaming_mode: false, summary: { content: "preview" } } } },
};
const batch = (...actions) => ({ uuid: "one", sequence: 5, actions: JSON.stringify(actions) });

test("a note and settings preserve the existing answer", () => {
  const card = { updates: { "/elements/content/content": "earlier" } };
  applyCardBatch(card, batch(note, settings));
  assert.equal(card.updates["/elements/content/content"], "earlier");
  assert.equal(card.updates["/elements/note"].content, "final note");
  assert.equal(card.updates["/settings"].config.streaming_mode, false);
});
test("a batch can replace the content before disabling streaming", () => {
  const card = { updates: { "/elements/content/content": "earlier" } };
  applyCardBatch(card, batch(update("content", "answer"), note, settings));
  assert.equal(card.updates["/elements/content"].content, "answer");
  assert.equal(card.updates["/elements/content/content"], undefined);
  assert.equal(card.updates["/settings"].config.summary.content, "preview");
});
test("reject an out-of-order or incomplete batch without partial state", () => {
  for (const input of [
    batch(settings),
    batch(settings, note),
    batch(note, note, settings),
    batch(update("secret", "hidden"), settings),
    { ...batch(note, settings), sequence: 1 },
    { ...batch(note, settings), uuid: "" },
    { ...batch(note, settings), actions: "bad" },
  ]) {
    const card = { updates: { "/elements/note": { content: "initial" } } };
    const before = structuredClone(card);
    assert.throws(() => applyCardBatch(card, input));
    assert.deepEqual(card, before);
  }
});
test("a new transport edit replaces the old body without changing historical snapshots", () => {
  const fake = new FakeFeishu({ owner: "test", dmChat: "dm" });
  const total = watchCards(fake);
  const prefix = "/open-apis/cardkit/v1/cards";
  const id = fake.handle("POST", prefix, { data: "{}" }).data.card_id;
  const base = prefix + "/" + id;
  fake.post({
    msg_type: "interactive",
    content: JSON.stringify({ type: "card", data: { card_id: id } }),
    receive_id: "test",
  });
  const original = fake.snapshots.length;
  fake.handle("PUT", base + "/elements/content", {
    element: JSON.stringify({ element_id: "content", content: "old" }),
  });
  fake.handle("PUT", base + "/elements/content/content", { content: "streamed" });
  const at = (i) => JSON.parse(fake.snapshots[original + i].message.body.content).updates;
  assert.equal(at(1)["/elements/content/content"], "streamed");
  assert(!at(1)["/elements/content"]);
  fake.handle("POST", base + "/batch_update", batch(update("content", "new"), note, settings));
  assert.equal(total(), 1);
  assert.equal(at(0)["/elements/content"].content, "old");
  assert.equal(at(2)["/elements/content"].content, "new");
  assert(!at(2)["/elements/content/content"]);
  assert.equal(fake.list("dm").length, 1);
  assert.deepEqual(fake.unimplemented, []);
});
test("different runtime bytes are refused before looking for an anchor", () => {
  assert.throws(() => buildBatch("drift", ""));
  assert.throws(() => timePlan("drift"));
  for (const i of providerInputs.keys()) assert.throws(() => providerPatch("drift", "", i));
  for (const i of maintenanceInputs.keys())
    assert.throws(() => maintenancePatch("drift", "", "", i));
});
test("model tests have neither a live endpoint nor a session snapshot", () => {
  for (const arm of ["vds", "worker", "pro", "neon", "load"])
    for (const [variant, n] of Object.entries({ A: 0, P: 4, M: 2, B: 10 })) {
      const { plan, inputs } = select(arm, variant);
      assert.equal(plan.env.ISC_FEISHU_MODE, "mock");
      assert(!("ISC_ALLOW_LIVE_FEISHU" in plan.env));
      assert.equal(plan.files.length, n + Number(arm === "load"));
      assert.deepEqual(plan.databases, []);
      assert.equal(plan.support.includes("lab/feishu-ttft/fixture.mjs"), arm === "load");
      assert.equal(plan.support.includes("scripts/gemini-neon-alias.mjs"), arm === "neon");
      assert.equal(new Set(plan.files.map((x) => x.target)).size, plan.files.length);
      for (const { before, source, target } of plan.files) {
        assert.match(before, /^[a-f0-9]{64}$/);
        assert.match(source, /^tmp\//);
        assert.match(target, /^(openclaw\/dist|npm\/projects)\//);
      }
      for (const input of inputs) assert.match(input.after, /^[a-f0-9]{64}$/);
    }
});
test("only the non-Gateway verifier reads an isolated database copy", () => {
  const { plan, inputs } = select("snapshot");
  assert.equal(plan.databases.length, 1);
  assert.equal(plan.files.length, 0);
  assert.equal(inputs.length, 2);
  assert.deepEqual(plan.env, {});
  assert.equal(plan.command[1], "lab/feishu-ttft/verify-maintenance.mjs");
  assert(!plan.support.some((s) => s.includes("inter-session-support")));
});
test("reject invalid test combinations and stale untracked material", () => {
  for (const args of [
    ["cross-neon", "AB"],
    ["cross-vds", "A"],
    ["cross-worker", "BA", 0],
    ["snapshot", "B"],
    ["live", "A"],
    ["worker", "X"],
    ["load", "B", 1],
    ["load", "B", 6],
    ["pro", "B", -1],
    ["pro", "B", 3.2],
  ])
    assert.throws(() => select(...args));
  for (const args of [["vds", "A"], ["worker", "B"], ["snapshot"]])
    assert.throws(() => buildPlan(args, () => Buffer.from("drift")), /rebuild/);
  assert.throws(() => fixturePath({ platformMode: "live" }));
});

test("two crossover plans are complementary and only switch the profiled code", () => {
  for (const arm of ["vds", "worker"]) {
    const a = select("cross-" + arm, "AB").plan;
    const b = select("cross-" + arm, "BA").plan;
    const full = select(arm, "B").plan;
    assert.equal(a.env.ARM, arm);
    assert.equal(a.env.QUALITY, "0");
    assert.equal(a.env.N, "26");
    assert.equal(a.env.ISC_FEISHU_MODE, "mock");
    assert.deepEqual(a.databases, []);
    assert.deepEqual(a.files, b.files);
    assert.equal(a.files.length, full.files.length);
    assert.equal(a.files.filter((f, i) => f.source !== full.files[i].source).length, 2);
    assert.equal(a.files.filter((f) => f.source.startsWith("tmp/e2e/cross/")).length, 2);
    assert.deepEqual(
      a.files.map((f) => f.target),
      full.files.map((f) => f.target),
    );
    const order = a.env.TTFT_ORDER;
    assert.equal(order.length, 26);
    assert.equal(order.slice(2).split("A").length, 13);
    assert.equal(
      order.replace(/[AB]/g, (v) => (v === "A" ? "B" : "A")),
      b.env.TTFT_ORDER,
    );
    assert.equal(full.env.TTFT_ORDER, undefined);
  }
});

test("classify the first answer only when all markers exist in order", () => {
  const t = { sent: 0, received: 20, runStart: 40, firstAnswerToken: 50, firstAnswerPush: 60 };
  assert.equal(classifyTiming(t), "ordered");
  assert.equal(classifyTiming({ ...t, firstAnswerPush: 50 }), "ordered");
  assert.equal(classifyTiming({ ...t, firstAnswerPush: 42 }), "push-before-token");
  assert.equal(classifyTiming({ ...t, firstAnswerPush: undefined }), "incomplete");
  assert.equal(classifyTiming({ ...t, received: -1 }), "out-of-order");
  assert.equal(classifyTiming({ ...t, firstAnswerToken: NaN }), "incomplete");
});
test("a numeric body must persist on the right final card, even if commentary came first", () => {
  const finalMessage = { message_id: "A", chat_id: "target" };
  const check = (series, expected = "842") =>
    firstNumericBody(
      series.map(([at, text, override]) => ({
        at,
        message: { ...finalMessage, text, ...override },
      })),
      finalMessage,
      expected,
      (m) => [m.text],
    );
  const frames = [
    [10, ""],
    [20, "working"],
    [22, "8", { message_id: "B" }],
    [23, "84", { chat_id: "other" }],
    [25, "something 842"],
  ];
  assert.equal(check(frames), undefined);
  assert.equal(check([...frames, [30, "8"], [40, "84"], [50, "842"]]), 30);
  assert.equal(check([...frames, [30, "8"], [40, "85"], [50, "842"]]), 50);
  assert.equal(check([...frames, [30, "8"], [40, "842"], [45, ""]]), undefined);
  assert.equal(check([...frames, [30, "84"]], "84xyz"), undefined);
});

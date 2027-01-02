import { test } from "node:test";
import assert from "node:assert/strict";
import { buildBatch, digest } from "./build.mjs";
import { providerPatch, providerInputs } from "./providers.mjs";
import { maintenancePatch, maintenanceInputs } from "./maintenance.mjs";
import { timePlan } from "./timer.mjs";
import { fixturePath } from "./fixture.mjs";
import {
  applyCardBatch,
  watchCards,
  classifyTiming,
  corroboratePush,
  firstNumericBody,
} from "./wire.mjs";
import { verifyArtifacts, deliveryEvidence, crossoverCoverage } from "./evidence.mjs";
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
    sequence: 2,
    element: JSON.stringify({ element_id: "content", content: "old" }),
  });
  fake.handle("PUT", base + "/elements/content/content", { sequence: 3, content: "streamed" });
  const at = (i) => JSON.parse(fake.snapshots[original + i].message.body.content).updates;
  assert.equal(at(1)["/elements/content/content"], "streamed");
  assert(!at(1)["/elements/content"]);
  fake.handle("POST", base + "/batch_update", batch(update("content", "new"), note, settings));
  assert.equal(total(), 1);
  assert.equal(total(fake.list("dm")[0].message_id), 1);
  assert.equal(total("unrelated"), 0);
  assert.equal(at(0)["/elements/content"].content, "old");
  assert.equal(at(2)["/elements/content"].content, "new");
  assert(!at(2)["/elements/content/content"]);
  assert.equal(fake.list("dm").length, 1);
  assert.deepEqual(fake.unimplemented, []);
});
test("reject stale and repeated edits across transports before changing the visible body", () => {
  const fake = new FakeFeishu({ owner: "test", dmChat: "dm" });
  const total = watchCards(fake);
  const prefix = "/open-apis/cardkit/v1/cards";
  const create = () => fake.handle("POST", prefix, { data: "{}" }).data.card_id;
  const id = create();
  const base = prefix + "/" + id;
  fake.post({
    msg_type: "interactive",
    content: JSON.stringify({ type: "card", data: { card_id: id } }),
    receive_id: "test",
  });
  const edit = (sequence) =>
    fake.handle("PUT", base + "/elements/content/content", { sequence, content: "live" });
  const send = (sequence) =>
    fake.handle("POST", base + "/batch_update", {
      ...batch(update("content", "answer"), note, settings),
      sequence,
    });
  const unchanged = (attempt) => {
    const cards = fake.list("dm"),
      before = fake.snapshots.length,
      accepted = total();
    assert.throws(attempt, /sequence/);
    assert.deepEqual(fake.list("dm"), cards);
    assert.equal(fake.snapshots.length, before);
    assert.equal(total(), accepted);
  };
  edit(3);
  unchanged(() => send(2));
  unchanged(() => edit(3));
  send(5);
  unchanged(() => send(4));
  unchanged(() => edit(5));
  unchanged(() => edit(undefined));
  fake.handle("PATCH", base + "/settings", { sequence: 7, settings: "{}" });
  unchanged(() => send(6));
  fake.handle("PUT", base, { sequence: 8, card: { data: "{}" } });
  unchanged(() => edit(8));
  edit(9);
  assert.equal(total(), 1);
  fake.handle("POST", prefix + "/" + create() + "/batch_update", batch(note, settings));
  assert.equal(total(), 2);
});
test("direct batch replay and an invalid higher sequence leave the last accepted state intact", () => {
  const card = {};
  applyCardBatch(card, batch(note, settings));
  const before = structuredClone(card);
  assert.throws(() => applyCardBatch(card, { ...batch(note, settings), sequence: 4 }));
  assert.throws(() => applyCardBatch(card, { ...batch(settings, note), sequence: 8 }));
  assert.deepEqual(card, before);
  applyCardBatch(card, { ...batch(note, settings), sequence: 6 });
});
test("a rejected or throwing write preserves the accepted body, history and sequence", () => {
  for (const failure of ["reject", "throw"]) {
    const fake = new FakeFeishu({ owner: "test", dmChat: "dm" });
    const original = fake.handle.bind(fake);
    let fail = false;
    fake.handle = (...args) => {
      const result = original(...args);
      if (!fail) return result;
      if (failure === "throw") throw Error("dropped");
      return { code: 901 };
    };
    const total = watchCards(fake);
    const prefix = "/open-apis/cardkit/v1/cards";
    const id = fake.handle("POST", prefix, { data: "{}" }).data.card_id;
    const base = prefix + "/" + id;
    const { message_id } = fake.post({
      msg_type: "interactive",
      content: JSON.stringify({ type: "card", data: { card_id: id } }),
      receive_id: "test",
    });
    fake.handle("PUT", base + "/elements/content/content", { sequence: 2, content: "preview" });
    const saved = fake.list("dm"),
      snapshots = structuredClone(fake.snapshots);
    fail = true;
    for (const send of [
      () =>
        fake.handle("PUT", base + "/elements/content", {
          sequence: 3,
          element: JSON.stringify({ element_id: "content", content: "rejected" }),
        }),
      () =>
        fake.handle(
          "POST",
          base + "/batch_update",
          batch(update("content", "rejected"), note, settings),
        ),
    ]) {
      if (failure === "throw") assert.throws(send, /dropped/);
      else assert.equal(send().code, 901);
      assert.deepEqual(fake.list("dm"), saved);
      assert.deepEqual(fake.snapshots, snapshots);
      assert.equal(total(message_id), 0);
    }
    fail = false;
    assert.throws(
      () => fake.handle("PUT", base + "/elements/content", { sequence: 2 }),
      /sequence/,
    );
    fake.handle("PUT", base + "/elements/content/content", { sequence: 3, content: "accepted" });
    fake.handle("POST", base + "/batch_update", batch(note, settings));
    assert.equal(total(message_id), 1);
    assert.equal(fake.cards.get(id).updates["/elements/content/content"], "accepted");
  }
});
test("only batches captured on the answer's card within the frozen snapshot window count", () => {
  const fake = new FakeFeishu({ owner: "test", dmChat: "dm" });
  const total = watchCards(fake);
  const prefix = "/open-apis/cardkit/v1/cards";
  const id = fake.handle("POST", prefix, { data: "{}" }).data.card_id;
  const base = prefix + "/" + id;
  const { message_id } = fake.post({
    msg_type: "interactive",
    content: JSON.stringify({ type: "card", data: { card_id: id } }),
    receive_id: "test",
  });
  const send = (sequence) =>
    fake.handle("POST", base + "/batch_update", {
      ...batch(note, settings),
      sequence,
    });
  send(2);
  const before = fake.snapshots.length;
  fake.handle("PUT", base + "/elements/content/content", { sequence: 3, content: "842" });
  const end = fake.snapshots.length;
  send(4); // The history RPC has begun. This batch is too late.
  assert.equal(total(message_id, before, end), 0);
  assert.equal(total(message_id, end, end + 1), 1);
  assert.equal(total("unrelated", end, end + 1), 0);
  assert.equal(total(), 2);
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
      assert.equal(plan.env.TTFT_REQUIRE_BATCH, variant === "B" ? "1" : "0");
      const manifest = JSON.parse(plan.env.TTFT_INPUTS);
      assert.deepEqual(
        manifest.overlays,
        inputs.slice(0, -1).map(({ target, after }) => ({ target, after })),
      );
      assert.equal(manifest.checks, inputs.at(-1).after);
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
test("a saved plan refuses drift in installed code or copied checks before import", () => {
  const probe = select("cross-worker", "AB").plan;
  const saved = JSON.parse(JSON.stringify(probe));
  const { overlays } = JSON.parse(saved.env.TTFT_INPUTS);
  const runtime = "/test/runtime";
  const files = new Map();
  for (const item of overlays) {
    const bytes = Buffer.from(item.target);
    item.after = digest(bytes);
    files.set(runtime + "/" + item.target, bytes);
  }
  const helper = new URL("../../tmp/e2e/checks.mjs", import.meta.url);
  const checks = Buffer.from("expected");
  files.set(helper.href, checks);
  const encoded = JSON.stringify({ overlays, checks: digest(checks) });
  const verify = (changed) =>
    verifyArtifacts(runtime, encoded, (file) => {
      const path = String(file);
      return changed === path ? Buffer.from("wrong") : files.get(path);
    });
  assert.equal(verify().href, helper.href);
  for (const filename of files.keys()) assert.throws(() => verify(filename), /input drift/);
  assert.throws(() => verifyArtifacts(runtime, undefined));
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
test("the crossover needs real measured calls at both sites for both variants", () => {
  const c = crossoverCoverage();
  const rows = (tag) =>
    [0, 1].map((site) => ({
      tag,
      site,
      calls: [
        [100, 101, 1.25],
        [108, 110, 1.3],
      ],
    }));
  const record = (tag, meter) => c.record(tag, meter, 100, 110);
  assert.deepEqual(record("A0", []), [
    [0, 0],
    [0, 0],
  ]);
  for (const tag of ["A0", "B1"]) record(tag, rows(tag));
  assert.deepEqual(c.summary(), { calls: { A: [0, 0], B: [0, 0] }, complete: false });
  record("A2", [...rows("A2"), ...rows("B3")]);
  record("B3", rows("B3").slice(0, 1));
  assert.equal(c.summary().complete, false);
  assert.throws(() => record("B4", [{ tag: "B4", site: 1, calls: [] }]));
  record("B4", rows("B4").slice(1));
  assert.deepEqual(c.summary(), { calls: { A: [2, 2], B: [2, 2] }, complete: true });
});
test("crossover excludes history and post-answer calls even when reported with an earlier tag", () => {
  const c = crossoverCoverage();
  for (const tag of ["A2", "B3"]) {
    const rows = [0, 1].map((site) => ({
      tag,
      site,
      calls: [
        [111, 114, 3],
        [120, 123, 3],
      ],
    }));
    assert.deepEqual(c.record(tag, rows, 100, 110), [
      [0, 0],
      [0, 0],
    ]);
  }
  assert.equal(c.summary().complete, false);
  const mixed = [
    {
      tag: "B4",
      site: 1,
      calls: [
        [90, 93, 3],
        [101, 104, 3],
        [109, 112, 3],
        [111, 114, 3],
      ],
    },
  ];
  assert.deepEqual(c.record("B4", mixed, 100, 110), [
    [0, 0],
    [1, 3],
  ]);
});

test("classify the first answer only when all markers exist in order", () => {
  const t = {
    sent: 0,
    received: 20,
    runStart: 40,
    firstAnswerToken: 50,
    firstAnswerPush: 60,
    end: 700,
  };
  assert.equal(classifyTiming(t), "ordered");
  assert.equal(classifyTiming({ ...t, firstAnswerPush: 50 }), "ordered");
  assert.equal(classifyTiming({ ...t, firstAnswerPush: 42 }), "push-before-token");
  assert.equal(classifyTiming({ ...t, firstAnswerPush: undefined }), "incomplete");
  assert.equal(classifyTiming({ ...t, received: -1 }), "out-of-order");
  assert.equal(classifyTiming({ ...t, firstAnswerToken: NaN }), "incomplete");
  assert.equal(classifyTiming({ ...t, end: undefined }), "incomplete");
  assert.equal(classifyTiming({ ...t, end: 59 }), "out-of-order");
  assert.equal(corroboratePush(t, 500), "push-before-body");
  assert.equal(corroboratePush(t, undefined), "missing-body-evidence");
  assert.equal(corroboratePush(t, 49), "body-before-token");
  assert.equal(corroboratePush(t, 49, 47), "ordered");
  assert.equal(corroboratePush(t, 50), "ordered");
  assert.equal(corroboratePush(t, 60), "ordered");
});
test("a duplicate answer, another final card or an early progress push cannot pass", () => {
  const card = { message: { message_id: "reply" } };
  const t = {
    sent: 0,
    received: 20,
    runStart: 40,
    firstAnswerToken: 50,
    firstAnswerPush: 60,
    end: 700,
  };
  const sample = { card, final: card, cards: 1, t, numeric: true, bodyAt: 55 };
  const check = (override) => deliveryEvidence({ ...sample, ...override }).delivered;
  assert(check({}));
  assert(!check({ cards: 2 }));
  assert(!check({ numeric: false, cards: 2 }));
  assert(!check({ final: { message: { message_id: "other" } } }));
  assert(!check({ bodyAt: 500 }));
  assert(!check({ t: { ...t, end: 58 } }));
  assert.equal(t.firstAnswerPush, 60);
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

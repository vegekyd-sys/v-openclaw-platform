import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";
import { mkdirSync, mkdtempSync, realpathSync, readFileSync, rmSync } from "node:fs";
import { contextTurns } from "./context-fixture.mjs";
import { installRichFixture } from "./rich-fixture.mjs";
import { EventEmitter } from "node:events";
import { once, part, pinned, verifyScope } from "./build.mjs";
import { control, environment, selectFiles } from "./plan.mjs";
import { answer, displayParts, matchedCard } from "../candidate/ttft/checks.mjs";
import {
  firstStablePrefix,
  firstVisibleBody,
  scenarioTurns,
  verifiedViewFile,
} from "./evidence.mjs";
import { nativeToolEvidence } from "./observe.cjs";
import { makeFirstAnswerSlot } from "./card-overlap.mjs";
import { installCardDelays } from "./card-overlap-fixture.mjs";

test("an answer slot can neither promote a preview nor write across sessions", () => {
  const slot = makeFirstAnswerSlot(3);
  const owner = {};
  const usual = { hasAnswer: true, session: owner, generation: 3, combined: "approved" };
  const seen = [];
  const attempt = (update) => slot.offer(update, owner, "approved");
  attempt(usual);
  slot.arm((s) => {
    seen.push(s);
    return true;
  });
  for (const invalid of [
    { hasAnswer: false },
    { session: {} },
    { isCurrent: () => true },
    { generation: 4 },
    { combined: "other" },
  ])
    attempt({ ...usual, ...invalid });
  for (const special of [
    "",
    "  ",
    "<private>",
    "NO_REPLY",
    "HEARTBEAT_OK",
    "Turn yielded.",
    "[1]",
    "{}",
  ]) {
    slot.offer({ ...usual, combined: special }, owner, special);
  }
  assert.deepEqual(seen, []);
  assert(slot.stillPending());
  attempt(usual);
  attempt(usual);
  assert.deepEqual(seen, ["approved"]);
  assert(!slot.stillPending());
  slot.disarm();
  attempt(usual);
  assert.deepEqual(seen, ["approved"]);
});

test("no text is written when disarmed, with or without a previous attempt", () => {
  const session = {};
  const update = { hasAnswer: true, generation: 1, session, combined: "answer" };
  for (const offer of [true, false]) {
    const slot = makeFirstAnswerSlot(1);
    let attempts = 0;
    slot.arm(() => {
      attempts++;
      return false;
    });
    if (offer) slot.offer(update, session, "answer");
    slot.disarm();
    slot.offer(update, session, "answer");
    assert.equal(attempts, Number(offer));
    assert(slot.stillPending());
  }
});

test("a card delay fixture cannot attach to a real platform or non-loopback server", (t) => {
  const fake = {
    server: Object.assign(new EventEmitter(), { address: () => ({ address: "0.0.0.0" }) }),
  };
  const original = () => {};
  fake.server.on("request", original);
  const control = { fake, platformMode: "mock" };
  const old = process.env.ISC_FEISHU_MODE;
  t.after(() => {
    if (old === undefined) delete process.env.ISC_FEISHU_MODE;
    else process.env.ISC_FEISHU_MODE = old;
  });
  process.env.ISC_FEISHU_MODE = "mock";
  assert.throws(() => installCardDelays({ ...control, platformMode: "live" }, "late"));
  assert.throws(() => installCardDelays(control, "late"));
  fake.server.address = () => ({ address: "127.0.0.1" });
  assert.throws(() => installCardDelays(control, "unknown"));
  assert.deepEqual(fake.server.listeners("request"), [original]);
});

test("the final card must contain the entire expected answer, on the same route", () => {
  const final = { message_id: "card", chat_id: "chat" };
  const message = (at, body, extra = {}) => ({ at, message: { ...final, body, ...extra } });
  const first = (snaps) => firstStablePrefix(snaps, final, "清晨，雨停了。", (m) => [m.body]);
  const updates = [
    message(1, "清", { chat_id: "other" }),
    message(2, "清晨", { message_id: "temporary" }),
    message(3, "查询中"),
    message(4, "清晨"),
    message(5, "清晨，雨停了。"),
    message(6, "清晨，雨停了。"),
  ];
  assert.equal(first(updates), 4);
  assert.equal(first(updates.slice(0, 4)), undefined);
  assert.equal(first([...updates, message(8, "补充说明")]), undefined);
  assert.equal(first([...updates, message(8, "清晨，"), message(9, "清晨，雨停了。")]), 8);
  assert.equal(first([...updates, message(8, "处理中"), message(9, "清晨，雨停了。")]), 9);
});

test("an old numeric prefix does not qualify after a progress rewrite", () => {
  const message = { message_id: "card", chat_id: "chat" };
  const snaps = ["4", "44", "Thinking", "4", "442"].map((text, at) => ({
    at,
    message: { ...message, text },
  }));
  assert.equal(
    firstStablePrefix(snaps, message, "442", (m) => [m.text]),
    3,
  );
  assert.equal(
    firstStablePrefix(snaps, message, "445", (m) => [m.text]),
    undefined,
  );
});

test("a wrong visible answer keeps its latency independently of quality", () => {
  const card = { message_id: "reply", chat_id: "dm" };
  const frame = (at, updates) => ({
    at,
    message: {
      ...card,
      body: {
        content: JSON.stringify({
          header: { content: "443" },
          body: { elements: [{ element_id: "content", content: "working" }] },
          updates,
        }),
      },
    },
  });
  const snapshots = [
    frame(10, { "/elements/content/content": "4" }),
    frame(20, { "/elements/content/content": "working" }),
    frame(30, { "/elements/content/content": 44 }),
    frame(40, { "/elements/content": { element_id: "content", content: "442" } }),
  ];
  const final = snapshots.at(-1).message;
  const first = (messages, chat = "dm") =>
    firstVisibleBody(snapshots, messages, chat, (message) => displayParts(message).map(answer));
  assert.equal(matchedCard(snapshots, "dm", "443"), undefined);
  assert.equal(first([final]), 30);
  assert.equal(first([final], "other"), undefined);
  assert.equal(first([]), undefined);
  assert.equal(first([final, final]), undefined);
  assert.equal(first([{ ...final, message_id: "another" }]), undefined);
  assert.equal(first([{ ...final, body: { content: "bad-json" } }]), undefined);
  assert.equal(first([frame(50, { "/elements/content/content": "444" }).message]), undefined);
});

test("Neon requires exactly one named view_file call and its own completed read", () => {
  const secret = "012345ABCDEF";
  const path = "/private/fixture/ticket.txt";
  const hash = {
    secretHash: createHash("sha256").update(secret).digest("hex"),
    pathHash: createHash("sha256").update(path).digest("hex"),
  };
  const call = {
    sessionUpdate: "tool_call",
    toolCallId: "synthetic-id",
    name: "view_file",
    kind: "read",
    title: "view_file ticket.txt",
    rawInput: { path, hint: "view_file" },
  };
  const done = {
    sessionUpdate: "tool_call_update",
    toolCallId: call.toolCallId,
    status: "completed",
    rawOutput: { output: secret },
  };
  const history = { tools: [], toolResults: 0, toolOk: false };
  const evidence = (updates) => updates.map((u) => nativeToolEvidence(u, hash));
  const verify = (updates, accessed = false) =>
    verifiedViewFile(evidence(updates), history, accessed);
  assert(verify([call, done]));
  const native = { ...call, name: "read_file", rawInput: { Path: path } };
  const completed = { ...done, name: "read_file", rawOutput: undefined };
  assert(verify([native, completed], true));
  assert(!verify([native, completed], false));
  assert(!verify([call, completed], true));
  assert(!verify([{ ...native, rawInput: { Path: "/other/ticket.txt" } }, completed], true));
  assert(!verify([{ ...native, rawInput: {} }, completed], true));
  assert(!verify([native, { ...completed, rawInput: { Path: "other" } }], true));
  assert(!JSON.stringify(evidence([native, completed])).includes(path));
  assert(
    verify([
      { ...call, name: undefined },
      { ...done, name: "view_file" },
    ]),
  );
  const wire = JSON.stringify(evidence([call, done]));
  assert(!wire.includes(secret) && !wire.includes(call.toolCallId));
  for (const name of [undefined, "read", "other_view_file", "VIEW_FILE"]) {
    assert(!verify([{ ...call, name }, done], true));
  }
  assert(!verify([call, { ...done, name: "read" }]));
  assert(!verify([call, { ...done, toolCallId: "unrelated" }]));
  assert(!verify([call, { ...done, toolCallId: undefined }]));
  assert(!verify([call, call, done]));
  assert(!verify([call, { ...done, status: "failed" }], true));
  assert(!verify([call, { ...done, rawInput: { secret }, rawOutput: undefined }]));
  assert(!verifiedViewFile(evidence([call, done]), { ...history, tools: ["read"] }, true));
});

test("materialize a quoted message before taking the count of new cards", (t) => {
  const prev = process.env.ISC_FEISHU_MODE;
  process.env.ISC_FEISHU_MODE = "mock";
  t.after(() => {
    if (prev === undefined) delete process.env.ISC_FEISHU_MODE;
    else process.env.ISC_FEISHU_MODE = prev;
  });
  const server = new EventEmitter();
  server.address = () => ({ address: "127.0.0.1" });
  server.on("request", () => assert.fail("no requests during setup"));
  const snapshots = [];
  const fake = {
    server,
    post() {
      const m = { message_id: "seed" };
      snapshots.push(m);
      return m;
    },
  };
  const rich = installRichFixture({ fake });
  const input = rich.prepare("session", "123456");
  const before = snapshots.length;
  assert.equal(before, 1);
  assert.equal(fake.quotedPosts.get(input.post), "seed");
  assert(!JSON.stringify(input).includes("123456"));
  snapshots.push({ message_id: "reply" });
  assert.deepEqual(snapshots.slice(before), [{ message_id: "reply" }]);
});

test("explicit scenarios keep real Feishu off and do not silently change tiers", () => {
  for (const arm of ["astra", "neon", "vds", "worker", "pro"]) {
    const env = environment(arm, "C", "qa", 7);
    assert.equal(env.ISC_FEISHU_MODE, "mock");
    assert.equal(env.ISC_ALLOW_LIVE_FEISHU, undefined);
    assert.equal(env.PRIORITY_SESSION, undefined);
    assert.equal(env.LITE, "0");
  }
  assert.equal(environment("astra", "C", "fast", 8).PRIORITY_SESSION, "1");
  assert.equal(environment("astra", "C", "standard", 8).PRIORITY_SESSION, "0");
  assert.equal(environment("neon", "C", "cold87", 8).SEED_EVENTS, "87888");
  assert.equal(environment("neon", "C", "slowcard", 4).LONG_TEXT, "1");
  assert.equal(environment("neon", "C", "slowcard", 4).SLOW_CARD, "1");
  assert.equal(environment("astra", "C", "context", 5).CONTEXT_TEST, "1");
  assert.throws(() => environment("astra", "C", "context", 4));
  assert.equal(environment("astra", "C", "cross", 4).SEED_EVENTS, "87888");
  assert.equal(environment("astra", "C", "cross", 4).CROSS_TEST, "1");
  assert.throws(() => environment("neon", "A", "cross", 4));
  assert.throws(() => environment("neon", "C", "fast", 7));
  assert.throws(() => environment("astra", "shared", "short", 7));
  assert.throws(() => environment("worker", "A", "short", 1));
  assert.throws(() => environment("worker", "A", "invalid", 4));
});

test("workspace fixtures keep random facts out of the inputs and replace a single fact", (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "context-test-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const workspace = join(root, "ws");
  mkdirSync(workspace);
  assert.throws(() => contextTurns(root, workspace));
  const steps = contextTurns(workspace, root);
  assert.equal(steps.length, 5);
  const lite = [...Array(5).fill("arithmetic"), "remember", "recall"];
  assert.deepEqual(
    scenarioTurns(lite, steps, 5).map((step) => step.task),
    ["soul", "user", "memory", "soul-changed", "soul-recall"],
  );
  assert.equal(scenarioTurns(lite, undefined, 5), lite);
  assert.throws(() => scenarioTurns(lite, steps, 4));
  assert.throws(() => scenarioTurns(lite, steps.slice(1), 4));
  const source = (name) => readFileSync(join(workspace, name + ".md"), "utf8");
  for (const item of steps) {
    assert.equal(item.text.includes(item.want), false);
    assert(!item.tool);
  }
  for (const [i, name] of ["SOUL", "USER", "MEMORY"].entries())
    assert(source(name).includes(steps[i].want));
  assert.throws(() => contextTurns(workspace, root));
  steps[3].refresh();
  assert(!source("SOUL").includes(steps[0].want));
  assert(source("SOUL").includes(steps[3].want));
  assert.equal(steps[4].want, steps[3].want);
});

test("replacement cannot cross a neighbouring declaration or ignore ambiguous matches", () => {
  const before = "function first() {}\nconst second = 1;\nasync function third() {}";
  assert.doesNotThrow(() => verifyScope(before, once(before, "= 1;", "= 2;")));
  assert.throws(() => verifyScope(before, once(before, "const second = 1;", "")));
  assert.throws(() => once(before, "function", "updated"));
  assert.throws(() => part(before, "function", "{}"));
  assert.throws(() => part(before, "third", "first"));
});

test("C overlays supersede only their exact B targets, on verified paths", () => {
  const files = Object.entries(pinned).map(([target, before]) => ({
    target,
    before,
    after: "a".repeat(64),
    source: join("tmp/prepare/C", basename(target)),
  }));
  assert.deepEqual(selectFiles("A"), []);
  assert.deepEqual(selectFiles("B"), control);
  const next = selectFiles("C", files);
  assert.equal(next.length, 19);
  assert.equal(new Set(next.map((f) => f.target)).size, next.length);
  for (const f of control) assert(next.some((n) => n.target === f.target && n.before === f.before));
  assert.throws(() => selectFiles("C", files.slice(1)));
  assert.throws(() => selectFiles("C", files.concat(files[0])));
  assert.throws(() => selectFiles("C", [{ ...files[0], source: "outside.js" }, ...files.slice(1)]));
  assert.throws(() =>
    selectFiles("C", [{ ...files[0], before: "a".repeat(64) }, ...files.slice(1)]),
  );
});

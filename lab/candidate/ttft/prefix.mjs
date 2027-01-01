// Compare an unchanged system prefix with a changing batch identifier at its start or end.
// The marker is synthetic and is never inserted into real sessions or the shipped build.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { measureControl } from "./control.mjs";
import { describe } from "./timing.mjs";

export function prefixTrial(body, arm, mark, question) {
  const req = structuredClone(body);
  const list = req.input ?? req.messages;
  assert(Array.isArray(list));
  assert.equal(list.pop()?.role, "user");
  const instructions = list.filter((x) => ["system", "developer"].includes(x.role));
  assert(instructions.length);
  if (arm !== "stable") {
    assert(arm === "front" || arm === "tail");
    const before = arm === "front";
    const item = instructions[before ? 0 : instructions.length - 1];
    const move = (text) => (before ? mark + "\n" + text : text + "\n" + mark);
    if (typeof item.content === "string") item.content = move(item.content);
    else {
      const span = item.content.filter((x) => typeof x.text === "string").at(before ? 0 : -1);
      span.text = move(span.text);
    }
  }
  list.push({
    role: "user",
    content: req.input ? [{ type: "input_text", text: question }] : question,
  });
  return req;
}
export async function comparePrefix({ body, route, key, emit }) {
  const orders = [
    [0, 1, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
    [1, 0, 2],
    [0, 2, 1],
  ];
  const schema = describe(body).schemaDigest;
  for (let i = 0; i < 12; i++) {
    const mark = "[记录编号 " + randomBytes(8).toString("hex") + "]";
    const question = "请只用数字回答，不调用工具，" + (137 + i) + " 加 454 等于多少？";
    for (const j of orders[i % orders.length]) {
      const arm = ["stable", "front", "tail"][j];
      const req = prefixTrial(body, arm, mark, question);
      assert.equal(describe(req).schemaDigest, schema);
      await measureControl({
        req,
        route,
        key,
        want: String(591 + i),
        emit,
        fields: { test: "prefix", arm, i },
      });
    }
  }
}

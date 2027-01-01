// Provider-only controls. Hold the model, effort, instructions and tools fixed; vary the amount
// of synthetic history on the wire. Do not confuse this with the separately seeded local database.
import assert from "node:assert/strict";
import { describe } from "./timing.mjs";
import { measureControl } from "./control.mjs";

export function archive(rows) {
  return Array.from(
    { length: rows },
    (_, i) =>
      "发运单" +
      String(100000 + i) +
      "，箱数" +
      (i % 89) +
      "，等级" +
      String.fromCharCode(65 + (i % 5)) +
      "，批次" +
      (103 + (i % 201)) +
      "。",
  ).join("\n");
}
export async function compareLength({ body, route, key, emit }) {
  assert.equal(body.model, "deepseek-flash");
  assert.equal(route, "/v1/responses");
  assert(body.stream && Array.isArray(body.input));
  const large = process.env.SCENARIO === "scale";
  const list = (large ? [0, 21250, 41250] : [0, 1150, 4850]).map((n) => ({
    n,
    archive: archive(n),
  }));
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
    for (const index of orders[i % orders.length]) {
      const r = list[index];
      const prompt =
        "请只用阿拉伯数字回答，不要调用工具，不引用存档，" + (130 + i) + " 加 484 等于多少？";
      const req = structuredClone(body);
      assert.equal(req.input.pop()?.role, "user");
      assert.equal(req.instructions, body.instructions);
      // An entire round is repeated unchanged within each length group, so the provider can reuse
      // the same stable prefix on subsequent questions. Never reuse the prior generated answer.
      if (r.n)
        req.input.push(
          {
            role: "user",
            content: [{ type: "input_text", text: "这是只供存档的合成批次表。\n" + r.archive }],
          },
          { role: "assistant", content: [{ type: "output_text", text: "已收到。" }] },
        );
      req.input.push({ role: "user", content: [{ type: "input_text", text: prompt }] });
      assert.equal(describe(req).schemaDigest, schema);
      await measureControl({
        req,
        route,
        key,
        want: String(614 + i),
        emit,
        wire: large,
        fields: { test: large ? "scale" : "length", i, rows: r.n },
      });
    }
  }
}

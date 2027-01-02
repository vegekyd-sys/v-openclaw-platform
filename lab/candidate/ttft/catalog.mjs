// Size-matched control only. Use a synthetic read-only directory, never production skills.
// Every arm includes the same archive & tools. The altered variants are not deployment options.
import assert from "node:assert/strict";
import { archive } from "./length.mjs";
import { measureControl } from "./control.mjs";
import { describe } from "./timing.mjs";

const system = (x) => ["system", "developer"].includes(x.role);
function systemParts(input) {
  return input.filter(system).flatMap((x) =>
    typeof x.content === "string"
      ? [
          {
            get text() {
              return x.content;
            },
            set text(t) {
              x.content = t;
            },
          },
        ]
      : x.content.filter((c) => typeof c.text === "string"),
  );
}
export function systemChars(input) {
  return systemParts(input).reduce((n, x) => n + [...x.text].length, 0);
}
export function extendSyntheticCatalog(input, chars = 81200) {
  const add = chars - systemChars(input);
  assert(add > 0 && add < 100000);
  const title =
    "\nThis is an inert synthetic test directory for reference only. No entries here are callable.\n";
  const rows = Array.from(
    { length: 700 },
    (_, i) =>
      "Reference " +
      String(100000 + i) +
      ": packaging group " +
      String.fromCharCode(65 + (i % 5)) +
      ", customs code " +
      (100 + (i % 77)) +
      ". This reference card contains shipping and stock procedures for the warehouse batch ledger. The local guide lists regions, acceptance windows and proof of receipt.\n",
  );
  systemParts(input).at(-1).text += (title + rows.join("")).slice(0, add);
  assert.equal(systemChars(input), chars);
}
export async function compareCatalog({ body, route, key, emit }) {
  assert.equal(route, "/v1/responses");
  const schema = describe(body).schemaDigest;
  const content = archive(21250);
  const orders = [
    [0, 1, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
    [1, 0, 2],
    [0, 2, 1],
  ];
  for (let i = 0; i < 12; i++) {
    const prompt =
      "请只用阿拉伯数字回答，不用工具，不引用档案，" + (227 + i) + " 加 365 等于多少？";
    for (const j of orders[i % orders.length]) {
      const arm = ["sized", "original", "noSystem"][j];
      const req = structuredClone(body);
      assert.equal(req.input.pop()?.role, "user");
      if (arm === "sized") extendSyntheticCatalog(req.input);
      if (arm === "noSystem") {
        req.input = req.input.filter((x) => !system(x));
        delete req.instructions;
      }
      const chars = systemChars(req.input);
      req.input.push(
        {
          role: "user",
          content: [{ type: "input_text", text: "合成档案，仅供查询。\n" + content }],
        },
        { role: "assistant", content: [{ type: "output_text", text: "已收到。" }] },
        { role: "user", content: [{ type: "input_text", text: prompt }] },
      );
      assert.equal(describe(req).schemaDigest, schema);
      await measureControl({
        req,
        route,
        key,
        want: String(592 + i),
        emit,
        wire: true,
        fields: { test: "catalog", arm, i, chars },
      });
    }
  }
}

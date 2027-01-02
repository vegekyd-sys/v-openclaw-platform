// Causal control, never installed. Repeat one private candidate turn on its own provider.
// Deliberately incomplete prompts are diagnostic controls, not candidate answers.
import assert from "node:assert/strict";
import { measureControl } from "./control.mjs";

export async function comparePrompt({ body, route, key, repetitions, emit }) {
  assert(["/v1/responses", "/v1/chat/completions"].includes(route));
  assert.equal(body.model, "deepseek-flash");
  assert.equal(body.stream, true);
  const fields = body.input ? "input" : "messages";
  const controls = ["full", "noSystem", "noTools", "bare"];
  const orders = [
    [0, 1, 3, 2],
    [1, 2, 0, 3],
    [2, 3, 1, 0],
    [3, 0, 2, 1],
  ];
  for (let i = 0; i < repetitions; i++)
    for (const j of orders[i % 4]) {
      const arm = controls[j];
      const b = structuredClone(body);
      const prompt = "请只用数字回答，不调用工具，" + (183 + i) + " 加 421 等于多少？";
      const wanted = String(604 + i);
      if (arm === "noSystem" || arm === "bare") {
        delete b.instructions;
        b[fields] = b[fields].filter((x) => !["developer", "system"].includes(x.role));
      }
      if (arm === "noTools" || arm === "bare") {
        for (const field of ["tools", "tool_choice", "parallel_tool_calls"]) delete b[field];
      }
      b[fields] = arm === "bare" ? [] : b[fields].slice(0, -1);
      b[fields].push({
        role: "user",
        content: fields === "input" ? [{ type: "input_text", text: prompt }] : prompt,
      });
      await measureControl({
        req: b,
        route,
        key,
        want: wanted,
        emit,
        fields: { test: "prompt", arm, i },
      });
    }
}

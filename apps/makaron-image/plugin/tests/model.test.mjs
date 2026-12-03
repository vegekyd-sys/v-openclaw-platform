import assert from "node:assert/strict";
import test from "node:test";

import { DEFAULT_MODEL, MODELS, cliModel, editArgs } from "../core/model.js";

test("default and legacy names run on GPT Image 2.6 Flare", () => {
  assert.equal(DEFAULT_MODEL, "gpt-image-2.6-flare");
  for (const name of [undefined, "", "gpt-image-2", "makaron-image/gpt-image-2", "flare", "no-such-model"]) {
    assert.equal(cliModel(name), "gpt-image-2.6-flare", String(name));
  }
});

test("a listed model is passed through", () => {
  for (const id of MODELS) assert.equal(cliModel(id), id);
  assert.equal(cliModel("makaron-image/seedream-5.5"), "seedream-5.5");
});

test("edit arguments always name the model", () => {
  assert.deepEqual(editArgs({ prompt: "a red apple" }), ["edit", "--image-model", "gpt-image-2.6-flare", "a red apple"]);
  assert.deepEqual(
    editArgs({ model: "gemini", inputImage: "/tmp/in.png", prompt: "  " }),
    ["edit", "--image-model", "gemini", "--image", "/tmp/in.png", "Edit this image naturally."],
  );
});

// The relay's /search (and /health, 404) answer exactly as the v-voice relay it replaces on the
// Shanghai machine: voice's recommend_places keeps working until voice moves to the map tool.
// fixtures/legacy-search.json was recorded from that relay's code with legacy-fakes.mjs.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { createAmap } from "../impl/amap.mjs";
import { createRelayServer } from "../impl/relay.mjs";
import { CASES, fakeAmap, NOW, runCases } from "./legacy-fakes.mjs";

const fixture = JSON.parse(fs.readFileSync(new URL("./fixtures/legacy-search.json", import.meta.url), "utf8"));

test("/search answers field for field as the v-voice relay did", async () => {
  const fake = fakeAmap();
  const got = await runCases(createRelayServer({ lookup: (key) => createAmap({ key, fetchImpl: fake.fetchImpl, now: () => NOW }) }), fake);
  assert.equal(fixture.cases.length, CASES.length);
  for (const [i, want] of fixture.cases.entries()) {
    assert.deepStrictEqual(got[i], want, want.name);
    assert.equal(JSON.stringify(got[i]), JSON.stringify(want), `${want.name}: key order`);
  }
});

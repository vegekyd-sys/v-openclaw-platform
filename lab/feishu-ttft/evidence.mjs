import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { classifyTiming, corroboratePush } from "./wire.mjs";

// Candidate runner binds the bytes it receives, which may be newer than the
// plan. Compare against the original build before loading the copied helper.
export function verifyArtifacts(runtime, encoded, read = readFileSync) {
  assert(isAbsolute(runtime));
  const { checks, overlays } = JSON.parse(encoded);
  assert(Array.isArray(overlays));
  const check = (file, hash) => {
    const bytes = read(file);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), hash, "input drift: " + file);
  };
  for (const { target, after } of overlays) {
    assert(/^(openclaw\/dist|npm\/projects)\//.test(target) && !target.split("/").includes(".."));
    check(join(runtime, target), after);
  }
  const helper = new URL("../../tmp/e2e/checks.mjs", import.meta.url);
  check(helper, checks);
  return helper;
}

export function deliveryEvidence({ card, final, cards, numeric, t, bodyAt }) {
  const timing = numeric ? corroboratePush(t, bodyAt) : classifyTiming(t);
  const same = card && final && card.message.message_id === final.message.message_id;
  return { timing, delivered: Boolean(cards === 1 && same && (!numeric || timing === "ordered")) };
}

// Only measured, correctly tagged observations count. Keep call totals by
// variant and site separate: the two profiled functions can be nested.
export function crossoverCoverage() {
  const calls = { A: [0, 0], B: [0, 0] };
  return {
    record(tag, meter, from, to) {
      assert(/^[AB][0-9]+$/.test(tag));
      const measured = Number(tag.slice(1)) >= 2;
      return [0, 1].map((site) => {
        let n = 0,
          ms = 0;
        for (const row of meter) {
          if (row.tag !== tag || row.site !== site) continue;
          assert(Array.isArray(row.calls) && row.calls.length > 0);
          for (const [start, end, elapsed] of row.calls) {
            assert(Number.isFinite(start) && Number.isFinite(end) && start <= end);
            assert(Number.isFinite(elapsed) && elapsed >= 0);
            // A timer can flush a mixture of answer and later calls. Use the
            // actual invocation interval, never the timer's emission time.
            if (from <= start && end <= to) {
              n++;
              ms += elapsed;
            }
          }
        }
        if (measured) calls[tag[0]][site] += n;
        return [n, Math.round(ms * 10) / 10];
      });
    },
    summary() {
      return { calls, complete: [...calls.A, ...calls.B].every((n) => n > 0) };
    },
  };
}

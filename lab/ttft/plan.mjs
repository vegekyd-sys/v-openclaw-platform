// Build an isolated candidate plan from reviewed inputs, without editing the shared runtime.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { artifact, patches, sha } from "./build.mjs";
import { buildThreshold } from "./threshold.mjs";
import { buildOwner } from "./worker-ownership.mjs";

const single = { SCENARIO: "burst", COUNT: "17", LANES: "1", CROSSOVER: "1" };
const measuredMemory = {
  SCENARIO: "burst",
  COUNT: "9",
  LANES: "1",
  COLD_HINT: "1",
  TTFT_FIXTURE_MEMORY: "1",
};
const mediumFixture = { ...measuredMemory, FLUSH_STATE: "unmarked", SEED_EVENTS: "24000" };
const workerFixture = { ...mediumFixture, ARM: "worker" };
const proFixture = { ...workerFixture, TEST_MODEL: "deepseek-v4-pro" };
const large = { ...single, SEED_EVENTS: "87500" };
const concurrent = { ...large, COUNT: "9", LANES: "3" };
const full = { SCENARIO: "full", COUNT: "1", SEED_EVENTS: "12000" };
const direct = { SCENARIO: "burst", DIRECT: "1", LANES: "1", COUNT: "9", SEED_EVENTS: "87500" };
// "paired" installs the two pinned files and compares them with the base in the same run.
// "separate" may run the untouched base and the exact build in separate fresh candidates.
export const presets = {
  "cold-heavy": ["probe", "paired", { ...concurrent, COLD_HINT: "1" }],
  "import-control": ["probe", "control", { COUNT: "4", TTFT_IMPORT_PROBE: "noop" }],
  "import-module": ["probe", "control", { COUNT: "4", TTFT_IMPORT_PROBE: "module" }],
  "size-quality": ["probe", "threshold", { SCENARIO: "quality" }],
  "size-quality-worker": ["probe", "threshold", { ARM: "worker", SCENARIO: "quality" }],
  "size-neon-cold": [
    "cli",
    "threshold",
    {
      ARM: "neon",
      SCENARIO: "burst",
      TTFT_CLI_MEMORY: "1",
      FLUSH_STATE: "unmarked",
      COLD_HINT: "1",
      SEED_EVENTS: "24000",
    },
  ],
  "size-neon": ["cli", "threshold", { ARM: "neon" }],
  "size-gpt": ["fixtures", "threshold", { ARM: "openai-fixture" }],
  "size-claude": ["fixtures", "threshold", { ARM: "vcc-fixture" }],
  "size-snapshot": ["snapshot", "threshold", { VERIFY_THRESHOLD: "1" }],
  "size-memory": [
    "probe",
    "threshold",
    { ...full, SEED_EVENTS: "24000", FLUSH_FIXTURE: "1", COLD_HINT: "1" },
  ],
  "size-memory-long": [
    "probe",
    "threshold",
    { ...full, SEED_EVENTS: "87500", FLUSH_FIXTURE: "1", COLD_HINT: "1" },
  ],
  // Same plugins and guards for baseline and candidate. Change only the input or the provider.
  "size-fresh": ["probe", "threshold", { ...measuredMemory, COLD_HINT: "0", SEED_EVENTS: "0" }],
  "size-warm": ["probe", "threshold", { ...mediumFixture, COLD_HINT: "0", NATIVE_ROWS: "21250" }],
  "size-warm-marked": [
    "probe",
    "threshold",
    { ...mediumFixture, COLD_HINT: "0", NATIVE_ROWS: "21250", FLUSH_STATE: "marked" },
  ],
  "size-idle": [
    "probe",
    "threshold",
    { ...mediumFixture, COUNT: "3", COLD_HINT: "0", TTFT_IDLE: "1" },
  ],
  "size-idle-worker": [
    "probe",
    "threshold",
    { ...workerFixture, COUNT: "3", COLD_HINT: "0", TTFT_IDLE: "1" },
  ],
  "stagger-vds": [
    "probe",
    "threshold",
    {
      ...measuredMemory,
      LANES: "2",
      SEED_EVENTS: "87500",
      FLUSH_STATE: "marked",
      TTFT_FOLLOWER: "vds",
    },
  ],
  "stagger-worker": [
    "probe",
    "threshold",
    {
      ...measuredMemory,
      LANES: "2",
      SEED_EVENTS: "87500",
      FLUSH_STATE: "marked",
      TTFT_FOLLOWER: "worker",
    },
  ],
  "size-three-marked": [
    "probe",
    "threshold",
    { ...measuredMemory, LANES: "3", SEED_EVENTS: "87500", FLUSH_STATE: "marked" },
  ],
  "size-three-unmarked": [
    "probe",
    "threshold",
    { ...measuredMemory, LANES: "3", SEED_EVENTS: "87500", FLUSH_STATE: "unmarked" },
  ],
  "size-worker": ["probe", "threshold", workerFixture],
  "size-pro": ["probe", "threshold", proFixture],
  "size-recall": [
    "probe",
    "threshold",
    { ...mediumFixture, NATIVE_ROWS: "21250", TTFT_REGRESSION: "1" },
  ],
  "size-recall-worker": ["probe", "threshold", { ...workerFixture, TTFT_REGRESSION: "1" }],
  "size-recall-pro": ["probe", "threshold", { ...proFixture, TTFT_REGRESSION: "1" }],
  "size-context": [
    "probe",
    "threshold",
    { ...measuredMemory, NATIVE_ROWS: "21250", SEED_EVENTS: "24000", FLUSH_STATE: "unmarked" },
  ],
  "size-context-long": [
    "probe",
    "threshold",
    { ...measuredMemory, NATIVE_ROWS: "41000", SEED_EVENTS: "87500", FLUSH_STATE: "unmarked" },
  ],
  "size-context-marked": [
    "probe",
    "threshold",
    { ...measuredMemory, NATIVE_ROWS: "21250", SEED_EVENTS: "24000", FLUSH_STATE: "marked" },
  ],
  "size-context-long-marked": [
    "probe",
    "threshold",
    { ...measuredMemory, NATIVE_ROWS: "41000", SEED_EVENTS: "87500", FLUSH_STATE: "marked" },
  ],
  "size-cold": ["probe", "threshold", { ...direct, ...measuredMemory, FLUSH_STATE: "marked" }],
  "size-unmarked": [
    "probe",
    "threshold",
    { ...direct, ...measuredMemory, SEED_EVENTS: "24000", FLUSH_STATE: "unmarked" },
  ],
  "size-unmarked-long": [
    "probe",
    "threshold",
    { ...direct, ...measuredMemory, FLUSH_STATE: "unmarked" },
  ],
  single: ["probe", "separate", { COUNT: "9" }],
  worker: ["probe", "separate", { ARM: "worker", COUNT: "9" }],
  quality: ["probe", "separate", { SCENARIO: "quality" }],
  "quality-worker": ["probe", "separate", { ARM: "worker", SCENARIO: "quality" }],
  "direct-long": ["probe", "separate", direct],
  "direct-cold": ["probe", "separate", { ...direct, COLD_HINT: "1" }],
  "direct-burst": ["probe", "separate", { ...direct, LANES: "3" }],
  "direct-worker": ["probe", "separate", { ...direct, ARM: "worker", SEED_EVENTS: "0" }],
  "long-worker": ["probe", "paired", { ...single, ARM: "worker", SEED_EVENTS: "24000" }],
  "long-pro": [
    "probe",
    "paired",
    { ...single, SEED_EVENTS: "24000", ARM: "worker", TEST_MODEL: "deepseek-v4-pro" },
  ],
  "worker-pro": ["probe", "paired", { ...single, ARM: "worker", TEST_MODEL: "deepseek-v4-pro" }],
  "warm-worker": ["probe", "paired", { ...single, ARM: "worker" }],
  warm: ["probe", "paired", single],
  long: ["probe", "paired", large],
  "native-median": ["probe", "paired", { ...large, NATIVE_ROWS: "21250", SEED_EVENTS: "24000" }],
  "native-high": ["probe", "paired", { ...large, NATIVE_ROWS: "41250" }],
  burst: ["probe", "paired", concurrent],
  "cold-high": ["probe", "paired", { ...large, COLD_HINT: "1" }],
  "cold-native": ["probe", "paired", { ...large, COLD_HINT: "1", NATIVE_ROWS: "41250" }],
  "cold-median": [
    "probe",
    "paired",
    { ...large, SEED_EVENTS: "24000", COLD_HINT: "1", NATIVE_ROWS: "21250" },
  ],
  "cold-worker": [
    "probe",
    "paired",
    { ...large, ARM: "worker", SEED_EVENTS: "24000", COLD_HINT: "1" },
  ],
  "cold-burst": ["probe", "paired", { ...concurrent, SEED_EVENTS: "24000", COLD_HINT: "1" }],
  "cold-long": ["probe", "paired", { ...large, SEED_EVENTS: "24000", COLD_HINT: "1" }],
  "same-read": ["probe", "paired", { COUNT: "11", SEED_EVENTS: "87500", PAIR_HISTORY: "1" }],
  full: ["probe", "paired", full],
  waits: [
    "probe",
    "separate",
    { SCENARIO: "burst", LANES: "1", COUNT: "5", SEED_EVENTS: "87500", TTFT_WAITS: "1" },
  ],
  cold: ["probe", "paired", { ...full, SEED_EVENTS: "24000", COLD_HINT: "1" }],
  reset: ["probe", "paired", { ...full, FULL_BOUNDARY: "reset" }],
  compaction: ["probe", "paired", { ...full, FULL_BOUNDARY: "compaction" }],
  snapshot: ["snapshot", "paired", {}],
  neon: ["cli", "paired", { ARM: "neon", CROSSOVER: "1" }],
  "neon-long": ["cli", "paired", { ARM: "neon", CROSSOVER: "1", SEED_EVENTS: "24000" }],
  "neon-quality": ["cli", "separate", { ARM: "neon" }],
  "gpt-protocol": ["fixtures", "separate", { ARM: "openai-fixture" }],
  "claude-protocol": ["fixtures", "separate", { ARM: "vcc-fixture" }],
  prompt: ["probe", "control", { COUNT: "3", PROMPT_REPS: "12" }],
  "prompt-worker": ["probe", "control", { COUNT: "3", PROMPT_REPS: "12", ARM: "worker" }],
  prefix: ["probe", "control", { COUNT: "3", SCENARIO: "prefix" }],
  "prefix-worker": ["probe", "control", { COUNT: "3", SCENARIO: "prefix", ARM: "worker" }],
  catalog: ["probe", "control", { COUNT: "3", SCENARIO: "catalog" }],
  scale: ["probe", "control", { COUNT: "3", SCENARIO: "scale" }],
  length: ["probe", "control", { COUNT: "3", SCENARIO: "length" }],
  encoding: ["encoding", "control", {}],
};
for (const dataset of ["one", "two"]) {
  for (const suffix of ["", "-worker", "-pro"]) {
    const [suite, kind, env] = presets["size-recall" + suffix];
    presets["size-pair-" + dataset + suffix] = [suite, kind, { ...env, TTFT_PAIR: dataset }];
  }
}
for (const sample of ["one", "two"]) {
  const [suite, kind, env] = presets["size-pair-" + sample];
  presets["recall-check-" + sample] = [suite, kind, { ...env, TTFT_VERIFY_INPUT: "1" }];
}
// Isolate the Worker ownership fix. The old controls remain runnable on their own.
for (const suffix of ["worker", "pro"]) {
  for (const type of ["", "-recall", "-pair-one", "-pair-two"]) {
    const [suite, kind, env] = presets["size" + type + "-" + suffix];
    presets["owner" + type + "-" + suffix] = [suite, kind, { ...env, TTFT_OWNER_TRIAL: "1" }];
  }
  const [suite, kind, env] = presets["owner-" + suffix];
  presets["owner-marked-" + suffix] = [suite, kind, { ...env, FLUSH_STATE: "marked" }];
  presets["owner-idle-" + suffix] = [
    suite,
    kind,
    { ...env, TTFT_IDLE: "1", COUNT: "6", COLD_HINT: "0" },
  ];
}
export function plan(name, side, order, outputRoot) {
  assert(Object.hasOwn(presets, name), "Choose one of " + Object.keys(presets).join(", "));
  const [suite, kind, env] = presets[name];
  side ??= kind === "control" ? "baseline" : "candidate";
  assert(["candidate", "baseline"].includes(side));
  if (kind === "paired")
    assert.equal(side, "candidate", "A paired test includes both implementations");
  if (kind === "control")
    assert.equal(side, "baseline", "Provider controls do not install a change");
  if (order != null) {
    assert(["ABBA", "BAAB"].includes(order));
    assert(env.CROSSOVER === "1" || (env.COLD_HINT === "1" && env.SCENARIO === "full"));
  }
  const config = JSON.parse(
    readFileSync(new URL("../candidate/ttft/" + suite + ".plan.json", import.meta.url)),
  );
  config.env = { ...config.env, ...env, ...(order ? { ORDER: order } : {}) };
  if (!["snapshot", "encoding"].includes(suite)) assert.equal(config.env.ISC_FEISHU_MODE, "mock");
  config.timeoutSeconds = Math.max(config.timeoutSeconds, 780);
  if (env.TTFT_IMPORT_PROBE) config.support.push("lab/candidate/ttft/import-probe.cjs");
  if (kind === "threshold") {
    assert(!config.env.CROSSOVER);
    if (env.TTFT_CLI_MEMORY) {
      assert(suite === "cli" && config.env.ARM === "neon" && !config.databases?.length);
      config.support.push("lab/candidate/ttft/fixture-memory.mjs");
    }
    if (env.TTFT_FIXTURE_MEMORY) {
      assert.equal(config.env.SCENARIO, "burst");
      assert(["vds", "worker"].includes(config.env.ARM));
      if (config.env.ARM === "worker") assert(!env.NATIVE_ROWS && !env.DIRECT);
      if (name === "size-fresh")
        assert(!env.FLUSH_STATE && env.SEED_EVENTS === "0" && env.COLD_HINT === "0");
      else assert(["marked", "unmarked"].includes(config.env.FLUSH_STATE));
      config.support.push("lab/candidate/ttft/fixture-memory.mjs");
      if (env.TTFT_OWNER_TRIAL) {
        assert(config.env.ARM === "worker" && env.SEED_EVENTS === "24000" && !env.CROSSOVER);
        config.support.push("lab/candidate/ttft/worker-cycle.mjs");
      }
      if (env.TTFT_IDLE) config.support.push("lab/candidate/ttft/idle.mjs");
      if (env.TTFT_PAIR) config.support.push("lab/candidate/ttft/paired-inputs.mjs");
    }
    if (config.env.FLUSH_FIXTURE || config.env.VERIFY_THRESHOLD) {
      config.support.push(
        "lab/release-files/recovery-alias-narrow/session-accessor-K0XuW6ln.js",
        "lab/candidate/ttft/original-accessor.mjs",
      );
    }
    if (config.env.VERIFY_THRESHOLD) config.timeoutSeconds = 1800;
    if (config.env.FLUSH_FIXTURE) {
      config.support.push(
        "lab/candidate/ttft/preflight-state.mjs",
        "lab/memory-flush-test-helpers.mjs",
      );
      config.timeoutSeconds = 1200;
    }
    if (config.env.FLUSH_FIXTURE || config.env.VERIFY_THRESHOLD) assert.equal(side, "candidate");
    if (side === "candidate") {
      const build = env.TTFT_OWNER_TRIAL ? buildOwner : buildThreshold;
      config.files = build(outputRoot).map(({ source, target, before }) => ({
        source,
        target,
        before,
      }));
    }
  } else if (side === "candidate") {
    config.files = patches.map((spec) => {
      const source = "lab/release-files/ttft/" + spec.file;
      const { output } = artifact(spec);
      assert.equal(
        sha(readFileSync(new URL("../../" + source, import.meta.url))),
        sha(output),
        "Rebuild the candidate first",
      );
      return { source, target: "openclaw/dist/" + spec.file, before: spec.before };
    });
  }
  return config;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  assert(process.argv.length <= 5);
  console.log(JSON.stringify(plan(...process.argv.slice(2)), null, 2));
}

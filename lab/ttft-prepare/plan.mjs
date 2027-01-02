import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { sha, pinned } from "./build.mjs";

// Outputs of the previous two series (same VLab mirror). Do not silently mix
// measurements from different bundles.
export const control = [
  {
    source: "tmp/ttft/threshold-build/session-manager-CNTG_BAJ.js",
    target: "openclaw/dist/session-manager-CNTG_BAJ.js",
    before: "84317e326ad0f19575f7d6cfc5482f2a6f8c5b9f29004411a51ede68e4935edf",
    after: "5056cf1a4494df75aa1ed62b53f0f2b021a14e5d7e0a2d85721a856997875354",
  },
  {
    source: "tmp/ttft/threshold-build/agent-runner-memory-7VF-zwNt.js",
    target: "openclaw/dist/agent-runner-memory-7VF-zwNt.js",
    before: "b1b929b080325d6dd36e196b0249da0333942ebdad996ec65333bcfdd09abe10",
    after: "8c3bb7399cd626f94758d776909e5982c4e2199af5ffe5bbbb537d271f447e12",
  },
  {
    source: "tmp/ttft/threshold-build/session-accessor-K0XuW6ln.js",
    target: "openclaw/dist/session-accessor-K0XuW6ln.js",
    before: "1e8c641dea0e3df52b5f340131ca86e9c96c3abab88af2154e2787ee604f5d87",
    after: "06cfb021c7845224607ee21acc4c2ebbc92ded684de74b2e33385ac3d5a512bb",
  },
  {
    source: "tmp/ttft/threshold-build/agent-runner.runtime-CAdsMsQt.js",
    target: "openclaw/dist/agent-runner.runtime-CAdsMsQt.js",
    before: "94b1522e19098deddd841ce1816b8ce63e45e50c38cddf5b40615aa976d2f0ab",
    after: "b418e6bdc6a5f042b07d884b0cfcf22cc097953aa13f92456191f56d65e5702f",
  },
  {
    source: "tmp/e2e/changed.js",
    target:
      "npm/projects/openclaw-feishu-dc69f44688__openclaw-generation__g-f7df18f5e5ab9a05/node_modules/@openclaw/feishu/dist/monitor.account-WFdlCDhR.js",
    before: "4fbf250f73d0f11da6452ec90fc57d749f9b0cbc0f3b60897fb6822d3f149b46",
    after: "7c8626a1c2a2c7e64d755000a649472441b3ae4a4d8ec6d06b9b334cd0ffc822",
  },
  {
    source: "tmp/e2e/pl/registry-lifecycle-yJcZYGGM.js",
    target: "openclaw/dist/registry-lifecycle-yJcZYGGM.js",
    before: "b6defc0931dd56bda1b7a2aea24f9534f8be6dd9554563d3650623185874ac95",
    after: "4f5302844a8a50c2144471687bdd00a08b712f2d04abbb0eed79c3d7e2f3f951",
  },
  {
    source: "tmp/e2e/pl/providers.runtime-hWZm6XxB.js",
    target: "openclaw/dist/providers.runtime-hWZm6XxB.js",
    before: "3f747968d3700f2bdfce5051ef3be7856d82d845e86f3c2bc65a65af26e2f091",
    after: "c37bcc50923c42743471f4bce2212b6ebcd2b06222cebf11de8118ffcad5681e",
  },
  {
    source: "tmp/e2e/pl/plugin-auto-enable-CKnydTHu.js",
    target: "openclaw/dist/plugin-auto-enable-CKnydTHu.js",
    before: "70f3ffccd5f719fd629e324635a1405c88fdf1a427d8e9b784562dffd2204c16",
    after: "8b32b30cc020f67b8ba1d735e76a1118e16a21e63e0be0b83e480bc1006d2665",
  },
  {
    source: "tmp/e2e/ms/session-history-eviction-d5aiCsHS.js",
    target: "openclaw/dist/session-history-eviction-d5aiCsHS.js",
    before: "2dce5e13809133fec7c135084d1167aba1a44d2cabf0f3c485bf478a7ba2cbee",
    after: "cb353f934689701ad082d38f3e70c1591fd909a1b33af53797c66f3d1a9f5b7c",
  },
  {
    source: "tmp/e2e/ms/disk-budget-BzLS0kmH.js",
    target: "openclaw/dist/disk-budget-BzLS0kmH.js",
    before: "aa6aaf56f629b42588b905607ec5d0372a97c76c7fa58deb7186a4ebfc9665a4",
    after: "ca6561277cba131269c3ccc73996a8efbde0b402c35def5c90905ddf69e48f22",
  },
];
const helpers = {
  "apps/v-antigravity/plugin/backend.js":
    "844e3c26a3c751fcf6f077cf3e89daf956059be844f2bdd74a3c9a91f9eaaf2f",
  "apps/v-antigravity/plugin/runtime.js":
    "86fe387de62d003ce75331fab626621f6985757987e5276058f5bc09a5a0669d",
  "lab/feishu-ttft/wire.mjs": "6025bc97004244130cf0ffb22b9bf408d048d2f662d06c25c6b846793ed90cc1",
  "lab/candidate/ttft/history.mjs":
    "85319a846af0fd2bd2b80ee1b62e374b3eae49e4e8a4f0955ce0b7b668b44552",
  "lab/candidate/ttft/cold.mjs": "3005c9101594e78a2ce355e2640cfe856ecb7d33eaa7e6a6c4fc56289a2add53",
  "lab/candidate/ttft/checks.mjs":
    "3d4fd972d4a628c9cea9317d4abc923833f0dc05ff8442bb5068427248cc3707",
};
const staticSupport = [
  "lab/candidate/inter-session-support.mjs",
  "lab/candidate/inter-session-workspace.mjs",
  "lab/candidate/lark-cli-shim/lark-cli",
  "lab/candidate/feishu-fake-open-api.mjs",
  "lab/candidate/feishu-no-live.cjs",
  "scripts/gemini-neon-alias.mjs",
  "apps/v-antigravity/plugin/index.js",
  "apps/v-antigravity/plugin/backend.js",
  "apps/v-antigravity/plugin/runtime.js",
  "apps/v-antigravity/plugin/mcp-proxy.js",
  "apps/v-antigravity/plugin/package.json",
  "apps/v-antigravity/plugin/openclaw.plugin.json",
];
const main = "lab/ttft-prepare/run.mjs";
const support = [
  "run.mjs",
  "authorized.mjs",
  "observe.cjs",
  "rich-fixture.mjs",
  "context-fixture.mjs",
  "peer.mjs",
  "evidence.mjs",
].map((s) => "lab/ttft-prepare/" + s);
function readChecked(path, hash) {
  const bytes = readFileSync(path);
  assert.equal(sha(bytes), hash, path);
  return bytes;
}
function stageHelpers(root) {
  assert(root, "Set SECOND_PLATFORM to the previously reviewed platform checkout");
  const dir = "tmp/prepare/base";
  mkdirSync(dir, { recursive: true });
  return Object.entries(helpers).map(([file, hash]) => {
    const dest = join(dir, basename(file));
    const content = readChecked(join(root, file), hash);
    writeFileSync(dest, content);
    return dest;
  });
}
export function selectFiles(variant, next = []) {
  assert(["A", "B", "C", "prep"].includes(variant));
  if (variant === "A") return [];
  if (variant === "B") return control;
  const expected = Object.keys(pinned).filter(
    (target) =>
      variant === "C" ||
      !/(cli-live-session-registry-|execute\.runtime-|dispatch-from-config-|agent-runner\.runtime-)/u.test(
        target,
      ),
  );
  assert.deepEqual(
    next.map((f) => f.target).toSorted(),
    expected.toSorted(),
    "incomplete overlay set",
  );
  for (const f of next) {
    assert.equal(f.before, pinned[f.target]);
    assert.equal(f.source, join("tmp/prepare", variant, basename(f.target)));
    assert(/^[a-f0-9]{64}$/.test(f.after) && f.after !== f.before);
  }
  return [...control.filter((f) => !expected.includes(f.target)), ...next];
}
export function environment(arm, variant, scenario, count, lane = 0) {
  assert(["astra", "neon", "vds", "worker", "pro"].includes(arm));
  assert(["A", "B", "C", "prep"].includes(variant));
  assert(
    [
      "short",
      "qa",
      "long",
      "rich",
      "context",
      "slowcard",
      "cold87",
      "cross",
      "fast",
      "standard",
    ].includes(scenario),
  );
  if (scenario === "context") assert.equal(count, 5);
  assert(arm === "astra" || !["fast", "standard", "cross"].includes(scenario));
  assert(Number.isInteger(count) && count >= 2 && count <= 32);
  assert(Number.isSafeInteger(lane) && lane >= 0 && lane <= 1000);
  return {
    ARM: arm,
    TTFT_VARIANT: variant,
    N: String(count),
    MATH_SET: String(lane),
    ISC_FEISHU_MODE: "mock",
    LITE: scenario === "qa" ? "0" : "1",
    ...(scenario === "long" || scenario === "slowcard" ? { LONG_TEXT: "1" } : {}),
    ...(scenario === "slowcard" ? { SLOW_CARD: "1" } : {}),
    ...(scenario === "context" ? { CONTEXT_TEST: "1" } : {}),
    ...(scenario === "rich" ? { RICH_TEST: "1" } : {}),
    ...(scenario === "cross" ? { CROSS_TEST: "1" } : {}),
    ...(scenario === "cold87" || scenario === "cross"
      ? { FLUSH_STATE: "unmarked", SCENARIO: "burst", SEED_EVENTS: "87888", COLD_HINT: "1" }
      : {}),
    ...(scenario === "fast" || scenario === "standard"
      ? { PRIORITY_SESSION: scenario === "fast" ? "1" : "0" }
      : {}),
  };
}
export function plan(arm, variant, scenario, count, lane) {
  const env = environment(arm, variant, scenario, count, lane);
  const next = ["C", "prep"].includes(variant)
    ? JSON.parse(readFileSync("tmp/prepare/" + variant + "/files.json", "utf8"))
    : [];
  return candidate(env, selectFiles(variant, next));
}
export function candidate(env, files) {
  const arm = env.ARM;
  for (const f of files) readChecked(f.source, f.after);
  const codex = files.filter((f) => f.target.includes("/@openclaw/codex/dist/"));
  if (codex.length && ["astra", "vds"].includes(arm)) {
    env.ISC_CODEX_RUNTIME_FILES = codex.map((f) => f.target).join(",");
    env.TTFT_OVERLAY_CHECKS = codex.map((f) => f.before + ":" + f.after).join(",");
  }
  return {
    support: [
      ...staticSupport,
      "scripts/gpt63-astra-alias.mjs",
      ...support,
      ...stageHelpers(process.env.SECOND_PLATFORM),
    ],
    user: "lab-db91-parity",
    timeoutSeconds: 1200,
    command: ["/opt/vlab/node-v22.23.1-linux-x64/bin/node", main],
    env,
    files: files.map(({ source, target, before }) => ({ source, target, before })),
    databases: [],
  };
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [arm, variant, scenario = "short", n = "7", lane = "0"] = process.argv.slice(2);
  console.log(JSON.stringify(plan(arm, variant, scenario, Number(n), Number(lane)), null, 2));
}

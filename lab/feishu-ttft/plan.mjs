import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { baseline, monitor, digest } from "./build.mjs";
import { providerInputs } from "./providers.mjs";
import { maintenanceInputs } from "./maintenance.mjs";
import { timerBefore, timerTarget } from "./timer.mjs";

const gatewaySupport = [
  "lab/candidate/inter-session-support.mjs",
  "lab/candidate/inter-session-workspace.mjs",
  "lab/candidate/lark-cli-shim/lark-cli",
  "lab/candidate/feishu-fake-open-api.mjs",
  "lab/candidate/feishu-no-live.cjs",
];
const optionalBackend = [
  "scripts/gemini-neon-alias.mjs",
  "apps/v-antigravity/plugin/index.js",
  "apps/v-antigravity/plugin/backend.js",
  "apps/v-antigravity/plugin/runtime.js",
  "apps/v-antigravity/plugin/mcp-proxy.js",
  "apps/v-antigravity/plugin/package.json",
  "apps/v-antigravity/plugin/openclaw.plugin.json",
];
const checks = "tmp/e2e/checks.mjs";
const checksHash = "3d4fd972d4a628c9cea9317d4abc923833f0dc05ff8442bb5068427248cc3707";

function dist(dir, [name, before], after) {
  return { source: dir + "/" + name, target: "openclaw/dist/" + name, before, after };
}
const history = [
  dist(
    "tmp/ttft/threshold-build",
    [
      "session-manager-CNTG_BAJ.js",
      "84317e326ad0f19575f7d6cfc5482f2a6f8c5b9f29004411a51ede68e4935edf",
    ],
    "5056cf1a4494df75aa1ed62b53f0f2b021a14e5d7e0a2d85721a856997875354",
  ),
  dist(
    "tmp/ttft/threshold-build",
    [
      "agent-runner-memory-7VF-zwNt.js",
      "b1b929b080325d6dd36e196b0249da0333942ebdad996ec65333bcfdd09abe10",
    ],
    "8c3bb7399cd626f94758d776909e5982c4e2199af5ffe5bbbb537d271f447e12",
  ),
  dist(
    "tmp/ttft/threshold-build",
    [
      "session-accessor-K0XuW6ln.js",
      "1e8c641dea0e3df52b5f340131ca86e9c96c3abab88af2154e2787ee604f5d87",
    ],
    "06cfb021c7845224607ee21acc4c2ebbc92ded684de74b2e33385ac3d5a512bb",
  ),
  dist(
    "tmp/ttft/threshold-build",
    [
      "agent-runner.runtime-CAdsMsQt.js",
      "94b1522e19098deddd841ce1816b8ce63e45e50c38cddf5b40615aa976d2f0ab",
    ],
    "b418e6bdc6a5f042b07d884b0cfcf22cc097953aa13f92456191f56d65e5702f",
  ),
];
const card = {
  source: "tmp/e2e/changed.js",
  target: monitor,
  before: baseline,
  after: "7c8626a1c2a2c7e64d755000a649472441b3ae4a4d8ec6d06b9b334cd0ffc822",
};
const providerHashes = [
  "4f5302844a8a50c2144471687bdd00a08b712f2d04abbb0eed79c3d7e2f3f951",
  "c37bcc50923c42743471f4bce2212b6ebcd2b06222cebf11de8118ffcad5681e",
  "8b32b30cc020f67b8ba1d735e76a1118e16a21e63e0be0b83e480bc1006d2665",
];
const maintenanceHashes = [
  "cb353f934689701ad082d38f3e70c1591fd909a1b33af53797c66f3d1a9f5b7c",
  "ca6561277cba131269c3ccc73996a8efbde0b402c35def5c90905ddf69e48f22",
];
const providers = providerInputs.map((v, i) => dist("tmp/e2e/pl", v, providerHashes[i]));
const crossover = [
  providers[0],
  dist(
    "tmp/e2e/cross",
    providerInputs[1],
    "984400f46678b76eaa695d6728e3f30c3e1de3510f8bb784011bd3011b71a624",
  ),
  dist(
    "tmp/e2e/cross",
    providerInputs[2],
    "751f682f90c8d74b50d3a743afeca74998856a5b220de472595f1b8d18e8c737",
  ),
];
const maintenance = maintenanceInputs.map((v, i) => dist("tmp/e2e/ms", v, maintenanceHashes[i]));
const timer = {
  source: "tmp/e2e/timer.js",
  target: timerTarget,
  before: timerBefore,
  after: "7fc39d21d9b5747e53eff92e31338e9562e2d0493ea02d788c13f4ca61c8eab9",
};
const variants = new Map([
  ["A", []],
  ["P", history],
  ["M", maintenance],
  ["B", [...history, card, ...providers, ...maintenance]],
]);
const base = { user: "lab-db91-parity", timeoutSeconds: 900 };
const run = (entry) => ["/opt/vlab/node-v22.23.1-linux-x64/bin/node", entry];

// Return a plan plus its local input validation list. All model tests use an
// isolated webhook. Only the read-only planner takes a database snapshot.
export function select(arm, variant, n) {
  if (arm === "snapshot") {
    assert(!variant && n === undefined);
    const main = "lab/feishu-ttft/verify-maintenance.mjs";
    const plan = {
      ...base,
      command: run(main),
      support: [main, ...maintenance.map((f) => f.source)],
      env: {},
      files: [],
      databases: ["agents/makaron/agent/openclaw-agent.sqlite"],
    };
    return { plan, inputs: maintenance };
  }
  // AB and BA include two warmups. Per-position complements balance drift in
  // latency even when the worker is getting faster or slower across turns.
  const cross = arm === "cross-vds" || arm === "cross-worker";
  let order;
  if (cross) {
    assert(n === undefined && (variant === "AB" || variant === "BA"));
    order = variant + (variant === "AB" ? "ABBABAAB" : "BAABABBA").repeat(3);
    arm = arm.slice("cross-".length);
    n = order.length;
    variant = "B";
  }
  const load = arm === "load";
  assert(["vds", "worker", "pro", "neon", "load"].includes(arm), "unknown model or scenario");
  assert(variants.has(variant));
  const count = Number(n ?? (load ? 3 : 7));
  assert(Number.isInteger(count) && count >= (load ? 2 : 1) && count <= (load ? 5 : 100));
  const main = "lab/feishu-ttft/probe.mjs";
  const overlays = cross
    ? [...history, card, ...crossover, ...maintenance]
    : [...variants.get(variant), ...(load ? [timer] : [])];
  const plan = {
    ...base,
    timeoutSeconds: arm === "neon" ? 1200 : base.timeoutSeconds,
    command: run(main),
    databases: [],
    support: [
      main,
      ...gatewaySupport,
      "lab/feishu-ttft/wire.mjs",
      "lab/feishu-ttft/evidence.mjs",
      checks,
      ...(arm === "neon" ? optionalBackend : []),
      ...(load ? ["lab/feishu-ttft/fixture.mjs"] : []),
    ],
    env: {
      ARM: load ? "vds" : arm,
      ISC_FEISHU_MODE: "mock",
      N: String(count),
      QUALITY: load || cross ? "0" : "1",
      TTFT_INPUTS: JSON.stringify({
        checks: checksHash,
        overlays: overlays.map(({ target, after }) => ({ target, after })),
      }),
      TTFT_REQUIRE_BATCH: overlays.includes(card) ? "1" : "0",
      ...(cross ? { TTFT_ORDER: order } : {}),
      ...(load ? { TTFT_LOAD: "1" } : {}),
    },
    files: overlays.map(({ source, target, before }) => ({ source, target, before })),
  };
  return { plan, inputs: [...overlays, { source: checks, after: checksHash }] };
}
export function buildPlan(args, read = readFileSync) {
  assert(
    args.length >= 1 && args.length <= 3,
    "plan.mjs snapshot | <vds|worker|pro|neon|load> <A|P|M|B> [count] | <cross-vds|cross-worker> <AB|BA>",
  );
  const { plan, inputs } = select(...args);
  for (const { source, after } of inputs)
    assert.equal(digest(read(source)), after, "rebuild and verify " + source);
  return plan;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(buildPlan(process.argv.slice(2)), null, 2));
}

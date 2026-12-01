import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { partition, publicUsage } from "./publish.mjs";
import worker from "./worker.mjs";

test("ranking bootstrap keeps all individual rows, detail preserves every reported amount and card grouping", () => {
  const person = '["feishu","","u"]';
  const rows = [
    [1, "feishu", person, "a/1", "p", "m", 0, 1, 2, 3, 6, 1],
    [2, "内部任务", "未归属", "a/2", "p", "m", 3, 4, 5, 6, 18, 1],
  ];
  const data = {
    start: 1,
    end: 2,
    rows,
    names: { [person]: "甲" },
    sessions: { "a/1": { kind: "direct" } },
    workloads: { "a/1": "对话", "a/2": "子代理" },
    nightshift: { "a/1": "card", "a/2": "card" },
    unknownReasons: [[2, "内部任务", "a/2", "p", "m", "缺失", 18]],
  };
  const { home, full } = partition(data, "version");
  assert.deepEqual(home.rows, [rows[0]]);
  assert.deepEqual(home.workloads, { "a/1": "对话" });
  // Run the same decoder used by the public browser.
  const src = readFileSync(new URL("../public.js", import.meta.url), "utf8");
  const unpacked = vm.runInNewContext(
    src.slice(0, src.indexOf("async function openPublishedFeed")) +
      "; unpackUsage(input)",
    { input: full },
  );
  assert.deepEqual(unpacked.rows, rows);
  assert.deepEqual(unpacked.unknownReasons, data.unknownReasons);
  assert.equal(unpacked.nightshift["a/1"], unpacked.nightshift["a/2"]);
  assert.ok(unpacked.nightshift["a/1"]);
});
test("public worker exposes only static assets and public usage routes", async () => {
  const request = (path, method) =>
    worker.fetch(new Request("https://example.test" + path, { method }), {});
  for (const path of [
    "/key",
    "/api/usage",
    "/api/status",
    "/snapshot.json.gz",
    "/home.bin",
    "/datasets/1795348375-7133c1752aa6023e.bin",
    "/usage/datasets/junk.gz",
  ])
    assert.equal((await request(path, "GET")).status, 404);
  assert.equal((await request("/usage/home.gz", "POST")).status, 405);
});

test("public feed preserves user totals and distinct sessions and display labels without internal references", () => {
  const user = '["feishu","tenant123","ou_secret"]',
    session = "agent/private-session";
  const raw = {
    rows: [
      ["d", "feishu", user, session, "p", "m", 1, 2, 3, 4, 10, 1],
      ["d", "内部任务", "未归属", session, "p", "m", 1, 2, 3, 4, 10, 1],
    ],
    names: { [user]: "小王" },
    sessions: { [session]: { kind: "group", title: "保密项目" } },
    workloads: { [session]: "子代理" },
    nightshift: { [session]: "private-card" },
    unknownReasons: [["d", "内部任务", session, "p", "m", "缺失", 10]],
  };
  const salt = Buffer.alloc(32, 7),
    view = publicUsage(raw, salt);
  const [homeId, sid] = view.rows[0].slice(2, 4);
  assert.equal(view.names[homeId], "小王");
  assert.equal(view.rows[1][3], sid);
  assert.equal(view.unknownReasons[0][2], sid);
  assert.equal(publicUsage(raw, salt).rows[0][2], homeId);
  const wire = partition(view, "v");
  assert.equal(wire.home.rows[0][10], 10);
  assert.equal(wire.full.rows.length, 2);
  for (const part of [wire.home, wire.full]) {
    assert.deepEqual(part.sessions[sid], raw.sessions[session]);
    assert.equal(part.names[homeId], raw.names[user]);
  }
  assert.doesNotMatch(
    JSON.stringify(wire),
    /tenant123|ou_secret|private-session|private-card/,
  );
});

import { mkdtempSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { site } from "./publish.mjs";
import { accessAllowed } from "./worker.mjs";
import { checkConfig, wranglerConfig, accessApplication, deploy } from "./deploy.mjs";

test("an installed agent's page carries its own name and picture, never V's", () => {
  const dir = mkdtempSync(join(tmpdir(), "usage-site-"));
  try {
    const image = join(dir, "avatar.png");
    writeFileSync(image, "png");
    site(join(dir, "out"), { name: '小顾 <"&>', image });
    const html = readFileSync(join(dir, "out/index.html"), "utf8");
    const css = readFileSync(join(dir, "out/style.css"), "utf8");
    assert.match(html, /<title>用户用量 · 小顾 &lt;&quot;&amp;&gt;<\/title>/);
    assert.match(html, /<b>小顾 &lt;&quot;&amp;&gt;<\/b><span>用量<\/span>/);
    assert.match(html, /data-feed="published"/);
    assert.match(css, /url\("\/brand\.png"\)/);
    assert.doesNotMatch(html + css, /V Platform|v-brand|<b>V<\/b>/);
    assert.ok(existsSync(join(dir, "out/brand.png")));
    site(join(dir, "out"), { name: "Agent" });
    assert.match(readFileSync(join(dir, "out/style.css"), "utf8"), /#240b40 none right/);
    assert.ok(!existsSync(join(dir, "out/brand.png")));
    assert.throws(() => site(join(dir, "out"), { name: "A", image: join(dir, "x.gif") }), /webp, png or jpg/);
    // V's own page is unchanged.
    writeFileSync(join(dir, "v-brand.webp"), "webp");
    site(join(dir, "v"), { image: join(dir, "v-brand.webp") });
    assert.match(readFileSync(join(dir, "v/index.html"), "utf8"), /<b>V<\/b><span>Platform<\/span>/);
    assert.ok(existsSync(join(dir, "v/v-brand.webp")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("brand pictures are served; Access mode lets through only a valid Access token", async () => {
  const assets = { fetch: async () => new Response("ok", { status: 200 }) };
  const get = (path, env, headers = {}) =>
    worker.fetch(new Request("https://usage.example.test" + path, { headers }), { ASSETS: assets, ...env });
  for (const path of ["/brand.png", "/brand.jpg", "/brand.webp", "/"])
    assert.equal((await get(path, {})).status, 200);

  const pair = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  );
  const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1" };
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const sign = async (claims, kid = "k1") => {
    const unsigned = enc({ alg: "RS256", kid }) + "." + enc(claims);
    const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(unsigned));
    return unsigned + "." + Buffer.from(sig).toString("base64url");
  };
  const env = { ACCESS_MODE: "access", ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com", ACCESS_AUD: "aud1" };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    assert.equal(String(url), "https://team.cloudflareaccess.com/cdn-cgi/access/certs");
    return new Response(JSON.stringify({ keys: [jwk] }));
  };
  try {
    const good = { aud: ["aud1"], iss: "https://team.cloudflareaccess.com", exp: now + 600 };
    assert.equal((await get("/", env)).status, 403);
    assert.equal((await get("/usage/home.gz", env)).status, 403);
    assert.equal((await get("/", env, { "Cf-Access-Jwt-Assertion": await sign(good) })).status, 200);
    for (const bad of [
      await sign({ ...good, aud: ["other"] }),
      await sign({ ...good, iss: "https://evil.cloudflareaccess.com" }),
      await sign({ ...good, exp: now - 1 }),
      await sign(good, "unknown"),
      (await sign(good)).slice(0, -4) + "AAAA",
      "garbage",
    ])
      assert.equal((await get("/", env, { "Cf-Access-Jwt-Assertion": bad })).status, 403);
    // Access mode without its settings stays closed.
    const token = await sign(good);
    assert.equal(await accessAllowed(new Request("https://x/", { headers: { "Cf-Access-Jwt-Assertion": token } }), { ACCESS_MODE: "access" }), false);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("deploy configuration is checked and names only the operator's own resources", async () => {
  const config = {
    state: mkdtempSync(join(tmpdir(), "usage-deploy-")),
    domain: "usage.example.com",
    worker: "agent-usage",
    bucket: "agent-usage-private",
    access: "public",
    brand: { name: "小顾" },
  };
  try {
    assert.throws(() => checkConfig({ ...config, domain: "https://x" }), /domain/);
    assert.throws(() => checkConfig({ ...config, bucket: "Bad_Name" }), /bucket/);
    assert.throws(() => checkConfig({ ...config, access: "access" }), /accessEmails/);
    assert.throws(() => checkConfig({ ...config, access: "access", accessEmails: ["nobody"] }), /not an email/);
    const w = wranglerConfig(config);
    assert.deepEqual(w.routes, [{ pattern: "usage.example.com", custom_domain: true }]);
    assert.deepEqual(w.r2_buckets, [{ binding: "USAGE", bucket_name: "agent-usage-private" }]);
    assert.equal(w.assets.binding, "ASSETS");
    assert.equal(w.assets.run_worker_first, true);
    assert.equal(w.workers_dev, false);
    assert.deepEqual(w.vars, { ACCESS_MODE: "public" });
    assert.doesNotMatch(JSON.stringify(w), /tianyi|v-usage|v-token-usage/);
    const app = accessApplication({ ...config, access: "access", accessEmails: ["a@x.com", "@corp.com"] });
    assert.deepEqual(app.policies[0].include, [{ email: { email: "a@x.com" } }, { email_domain: { domain: "corp.com" } }]);
    const out = await deploy(config, { dryRun: true });
    assert.equal(out.url, "https://usage.example.com/");
    assert.match(readFileSync(join(config.state, "site/public/index.html"), "utf8"), /小顾/);
    assert.ok(existsSync(join(config.state, "site/worker.mjs")));
  } finally {
    rmSync(config.state, { recursive: true, force: true });
  }
});

test("a host without Night Shift publishes and the page drops that view", () => {
  const user = '["feishu","default","ou_x"]';
  const raw = {
    start: 1, end: 2, stats: {},
    rows: [["d", "feishu", user, "a/s", "p", "m", 1, 0, 0, 0, 1, 1]],
    names: { [user]: "甲" }, sessions: {}, workloads: {}, nightshift: null, unknownReasons: [],
  };
  const { full } = partition(publicUsage(raw, Buffer.alloc(32, 1)), "v");
  assert.equal(full.hasNightshift, false);
  const src = readFileSync(new URL("../public.js", import.meta.url), "utf8");
  const unpacked = vm.runInNewContext(src.slice(0, src.indexOf("async function openPublishedFeed")) + "; unpackUsage(input)", { input: full });
  assert.equal(unpacked.nightshift, null);
  assert.match(readFileSync(new URL("../ui.js", import.meta.url), "utf8"), /data\.nightshift === null/);
});

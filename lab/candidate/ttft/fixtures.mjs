// Protocol checks ONLY. Both upstreams are local fixtures. There is no model speed/quality claim.
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import http from "node:http";
import path from "node:path";
import { once } from "node:events";
import * as S from "../inter-session-support.mjs";
import { matchedCard, checkHistory } from "./checks.mjs";
import { record } from "./burst.mjs";
import { addHistory } from "./history.mjs";
import { describe } from "./timing.mjs";

const emit = (x) => console.log(JSON.stringify(x));
const labels = ["ORCHARD", "MEADOW", "VALLEY", "ARCADIA"];
const claude = process.env.ARM === "vcc-fixture";
assert.equal(process.env.ISC_FEISHU_MODE, "mock");
assert(claude || process.env.ARM === "openai-fixture");
const c = await S.prepareCandidate({
  harness: claude ? "vcc" : "vds",
  plugin: "absent",
  workspace: false,
  maxWorkers: 1,
});
c.patchedBridge = false;
const cfg = c.config,
  agent = cfg.agents.entries.makaron;
const calls = [];
const log = path.join(c.data, "claude-stdio.jsonl");
let server;

function useClaudeFixture() {
  const dir = path.join(c.data, "cli-bin");
  fs.mkdirSync(dir, { mode: 0o700 });
  const pkg = path.join(c.data, "lib/node_modules/@anthropic-ai/claude-code");
  fs.mkdirSync(pkg, { mode: 0o700, recursive: true });
  const source = fs.readFileSync(path.resolve("lab/candidate/fake-claude.mjs"), "utf8");
  const marker = "path.join(here, 'fake-claude.jsonl')";
  assert(source.includes("FAKECC final") && source.includes(marker));
  fs.writeFileSync(
    path.join(pkg, "package.json"),
    JSON.stringify({
      name: "@anthropic-ai/claude-code",
      version: "2.1.999",
      type: "module",
      bin: { claude: "cli.js" },
    }),
  );
  fs.writeFileSync(
    path.join(pkg, "cli.js"),
    "#!" +
      process.execPath +
      "\n" +
      source.slice(source.indexOf("\n") + 1).replace(marker, JSON.stringify(log)),
    { mode: 0o700 },
  );
  fs.symlinkSync(path.join(pkg, "cli.js"), path.join(dir, "claude"));
  // Keep the candidate's CLI first when OpenClaw prepares its own environment.
  Object.assign(c.env, {
    OPENCLAW_PATH_BOOTSTRAPPED: "1",
    DISABLE_AUTOUPDATER: "1",
    CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
    FAKE_CLAUDE_LOG: log,
    PATH: dir + ":" + c.env.PATH,
  });
  const version = execFileSync("claude", ["--version"], {
    encoding: "utf8",
    env: c.env,
    timeout: 3000,
  });
  assert.match(version, /candidate fake/);
}
function serve(req, res) {
  let raw = "";
  req.on("data", (part) => (raw += part));
  req.on("end", () => {
    if (!req.url.endsWith("/responses") || req.method !== "POST") {
      res.writeHead(404).end();
      return;
    }
    const request = JSON.parse(raw);
    const last = request.input.findLast((x) => x.role === "user");
    const i = labels.findIndex((k) => JSON.stringify(last).includes(k + "_QUESTION"));
    if (i < 0) {
      res.writeHead(400).end();
      return;
    }
    const text = labels[i] + "_ANSWER";
    const previous =
      i === 0 ||
      request.input.some(
        (x) => x.role === "assistant" && JSON.stringify(x).includes(labels[i - 1] + "_ANSWER"),
      );
    const id = calls.push({ ...describe(request), previous });
    const item = {
      type: "message",
      role: "assistant",
      phase: "final_answer",
      id: "msg_" + id,
      status: "completed",
      content: [{ type: "output_text", text, annotations: [] }],
    };
    const response = { id: "resp_" + id, object: "response", model: request.model };
    const send = (type, body) =>
      res.write("event: " + type + "\ndata: " + JSON.stringify({ type, ...body }) + "\n\n");
    res.writeHead(200, { "content-type": "text/event-stream" });
    send("response.created", { response: { ...response, status: "in_progress", output: [] } });
    send("response.output_item.added", {
      item: { ...item, status: "in_progress", content: [] },
      output_index: 0,
    });
    send("response.output_text.delta", {
      item_id: item.id,
      output_index: 0,
      content_index: 0,
      delta: text,
    });
    send("response.output_item.done", { item, output_index: 0 });
    send("response.completed", {
      response: {
        ...response,
        status: "completed",
        output: [item],
        usage: { input_tokens: 32000, output_tokens: 8, total_tokens: 32008 },
      },
    });
    res.end();
  });
}
async function useOpenAIFixture() {
  // The same isolated test provider as the project's astra-persistent fixture.
  server = http.createServer(serve).listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port + "/v1";
  const home = path.join(agent.agentDir, "codex-home");
  fs.writeFileSync(
    path.join(home, "config.toml"),
    'model_provider = "fixture"\n[model_providers.fixture]\nname="Test"\nbase_url="' +
      url +
      '"\nwire_api="responses"\n',
  );
  const projects = path.join(c.stateDir, "npm/projects");
  const codex = path.join(
    projects,
    fs.readdirSync(projects).find((s) => s.startsWith("openclaw-codex-")),
    "node_modules/@openclaw/codex/dist",
  );
  assert(fs.realpathSync(codex).startsWith(c.stateDir + "/"));
  function edit(name, from, to) {
    const file = path.join(codex, name);
    const s = fs.readFileSync(file, "utf8");
    assert.equal(s.split(from).length, 2);
    fs.writeFileSync(
      file,
      s.replace(from, () => to),
    );
  }
  const login = 'await params.client.request("account/login/start", loginParams);';
  edit(
    "shared-client-DxcfF9KX.js",
    login,
    'if (loginParams.accessToken !== "fixture-test") ' + login,
  );
  const marker = "function resolveCodexAppServerModelProvider(params) {";
  edit(
    "thread-lifecycle-DAcEJ_Om.js",
    marker,
    marker +
      '\n if(params.modelId==="gpt-6.3-astra" || params.provider==="openai")return "fixture";',
  );
  const { y: save } = await import(path.join(c.dist, "store-CZzbMlii.js"));
  const profiles = {
    "openai:fixture": {
      type: "oauth",
      provider: "openai",
      access: "fixture-test",
      accountId: "fixture",
      expires: Date.now() + 7200000,
      refresh: "",
    },
  };
  save({ version: 1, profiles }, agent.agentDir);
  cfg.auth ??= {};
  cfg.auth.order = { ...cfg.auth.order, openai: Object.keys(profiles) };
}
try {
  const model = claude ? S.HARNESS_MODELS.vcc : "openai/gpt-6.3-astra";
  assert(c.fake && c.platformMode === "mock" && agent.agentDir.startsWith(c.data + "/"));
  if (claude) useClaudeFixture();
  else await useOpenAIFixture();
  agent.model = { primary: model, fallbacks: [] };
  agent.models[model] = {
    ...agent.models[model],
    agentRuntime: { id: claude ? "claude-cli" : "codex" },
    params: { ...agent.models[model]?.params, thinking: "high" },
  };
  const allow = cfg.agents.defaults.modelPolicy?.allow;
  if (Array.isArray(allow) && !allow.includes(model)) allow.push(model);
  cfg.browser = { enabled: false };
  fs.mkdirSync(agent.workspace, { recursive: true });
  fs.writeFileSync(path.join(agent.workspace, "IDENTITY.md"), "Name: V\n");
  fs.writeFileSync(path.join(agent.workspace, "BOOTSTRAP.md"), "这是一次回环协议测试。\n");
  fs.writeFileSync(c.configPath, JSON.stringify(cfg), { mode: 0o600 });
  await c.start({ timeoutMs: 180000 });
  assert((await c.ensureSession(S.dmKey(), { model })).ok);
  for (const [i, label] of labels.entries()) {
    if (i === 1 && !claude) emit({ seed: addHistory(c, S.dmKey(), 24000) });
    const snap = c.fake.snapshots.length,
      mark = c.mark();
    const want = label + "_ANSWER";
    const text = claude ? "回环验收。\nFAKECC final " + want + "\n" : label + "_QUESTION";
    const { at, messageId } = await c.dm(text);
    const get = (tag) => record(c.lines.slice(mark), tag);
    const find = () => get("firsttext-e2e.1").find((x) => x.inboundMessageId === messageId);
    await S.until(find, { timeoutMs: 100000, intervalMs: 80, label: "reply" });
    await S.sleep(200);
    const r = find(),
      match = matchedCard(c.fake.snapshots.slice(snap), S.DM_CHAT, want);
    const { messages } = await c.rpc("chat.history", { sessionKey: S.dmKey(), limit: 10 });
    const proof = checkHistory(messages, { want, text, messageId, at });
    const replies =
      claude && fs.existsSync(log)
        ? fs
            .readFileSync(log, "utf8")
            .trim()
            .split("\n")
            .map((s) => JSON.parse(s))
            .filter((x) => x.kind === "reply")
        : [];
    const mock = claude
      ? replies.length === i + 1 && replies[i].reply === want
      : calls.length === i + 1 && calls[i].previous && calls[i].model === model.split("/")[1];
    const issues =
      claude && (!mock || !match)
        ? [
            "not logged in",
            "permission denied",
            "untrusted",
            "durable",
            "not found",
            "timeout",
            "timed out",
            "cli exit",
            "spawn",
            "install",
            "auth status",
            "executable",
            "no such file",
            "invalid config",
            "SDK error",
          ].filter((s) =>
            c.lines.slice(mark).some(({ line }) => line.toLowerCase().includes(s.toLowerCase())),
          )
        : [];
    emit({
      fixture: process.env.ARM,
      i,
      issues,
      replyCount: replies.length,
      model: r.model,
      runtime: r.agentRuntime,
      matched: !!match,
      proof,
      mock,
      wire: calls[i],
      bounded: get("codex-bounded-history.1").length,
    });
    assert(mock && match && proof.right && proof.toolOk && r.model === model.split("/")[1]);
    await S.sleep(350);
  }
  emit({ passed: labels.length, total: labels.length, fixture: true });
} catch (e) {
  emit({
    error: e.name,
    code: e.code,
    at: e.stack?.match(/fixtures[.]mjs:[0-9:]+/u)?.[0],
    httpCalls: calls.length,
  });
  process.exitCode = 1;
} finally {
  await c.stop();
  server?.close();
  server?.closeAllConnections();
  await c.cleanup();
}

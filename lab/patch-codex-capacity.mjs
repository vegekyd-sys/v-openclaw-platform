// DB91.6 backport of openclaw-versa #17. Compile changed functions only.
// Usage: node lab/patch-codex-capacity.mjs <versa checkout> <voice-session-model-20261226.codex/dist>
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { stripTypeScriptTypes } from "node:module";
import { pathToFileURL } from "node:url";
import { PLUGIN_DIST } from "./patch-codex-process-inspection-budget.mjs";

const out = "lab/release-files/codex-capacity";
const sha = (text) => createHash("sha256").update(text).digest("hex");
const read = (file) => fs.readFileSync(file, "utf8");
const compile = (ts) => stripTypeScriptTypes(ts, { mode: "transform" }).trim();
function replace(s, old, value, expected = 1) {
  assert.equal(s.split(old).length - 1, expected, old);
  return s.replaceAll(old, () => value);
}
function region(text, name) {
  const i = text.indexOf("function " + name + "(");
  assert(i >= 0, name);
  const j = text.indexOf("\n}", i);
  assert(j > i);
  return text.slice(i, j + 2);
}
export function build(versa, codex) {
  const source = (name) => read(path.join(versa, name + ".ts"));
  const app = (name) => source("extensions/codex/src/app-server/" + name);
  const facade = source("src/plugin-state/plugin-state-store");
  const store = source("src/plugin-state/plugin-state-store.sqlite");
  const compiled = (text, name) => region(compile(text), name);
  const files = [];
  function patch(name, before, hash, operation, plugin = false) {
    assert.equal(before === null ? null : sha(before), hash, name);
    const content = operation(before);
    assert.notEqual(content, before);
    files.push({
      target: (plugin ? PLUGIN_DIST : "openclaw/dist") + "/" + name,
      source: out + "/" + name,
      before: hash,
      content,
    });
  }
  const core = "plugin-state-store-PhQA2Nhh.js";
  patch(
    core,
    read("lab/fixtures/worker-loop-native-baseline/" + core),
    "68cd2f15ca331bb633c9f18491ec74a08a7f80d9459aba36d3258ae3e3aa0b32",
    (s) => {
      s = replace(
        s,
        "i as openOpenClawStateDatabase,",
        "c as runWithOpenClawStateBusyTimeout, i as openOpenClawStateDatabase,",
      );
      for (const name of ["assertCanInsertPluginStateEntry", "pluginStateDeleteIf"])
        s = replace(s, region(s, name), compiled(store, name));
      s = replace(
        s,
        "function createSyncKeyedStoreForPluginId(",
        compiled(facade, "validateReserve") + "\nfunction createSyncKeyedStoreForPluginId(",
      );
      for (const name of [
        "registerPluginStateEntry",
        "pluginStateRegisterIfAbsent",
        "pluginStateUpdate",
      ]) {
        const old = region(s, name);
        const block = old.indexOf("assertCanInsertPluginStateEntry({");
        assert(block >= 0);
        s = replace(
          s,
          old,
          old.slice(0, block) +
            replace(
              old.slice(block),
              "assertCanInsertPluginStateEntry({",
              "assertCanInsertPluginStateEntry({\n                reservePluginEntries: params.reservePluginEntries,",
            ),
        );
      }
      for (const [name, count] of [
        ["createSyncKeyedStoreForPluginId", 4],
        ["importPluginStateEntriesForDoctor", 2],
      ]) {
        const old = region(s, name);
        let f = replace(
          old,
          "const env = options.env;",
          "const reservePluginEntries = validateReserve(options);\n\tconst env = options.env;",
        );
        f = replace(f, "overflowPolicy,\n", "overflowPolicy, reservePluginEntries,\n", count);
        if (count === 4)
          f = replace(
            replace(f, "deleteIf(key, predicate) {", "deleteIf(key, predicate, opts) {"),
            "predicate: (current) => predicate(current),",
            "predicate: (current) => predicate(current), noWait: opts?.noWait,",
          );
        s = replace(s, old, f);
      }
      return s;
    },
  );
  const agent = "openclaw-agent-db-readonly-wb-jdztx.js";
  patch(
    agent,
    read(out + "/before/" + agent),
    "1decc43b0c26fa96c712fb1695756319e824a10388c6d614a242ee1d91c021b6",
    (s) => {
      s = replace(
        s,
        "${OPENCLAW_SQLITE_BUSY_TIMEOUT_MS}",
        "${behavior.noWait ? 0 : OPENCLAW_SQLITE_BUSY_TIMEOUT_MS}",
      );
      s = replace(
        s,
        "const processOpened = behavior.allowExtension ?",
        "const processOpened = behavior.noWait || behavior.allowExtension ?",
      );
      return replace(
        s,
        "if (database && behavior.allowExtension)",
        'if (behavior.noWait) return { found: false, reason: "database-missing" };\n\t\tif (database && behavior.allowExtension)',
      );
    },
  );
  function plugin(file, hash, fn) {
    patch(file, read(path.join(codex, file)), hash, fn, true);
  }
  const reserve = (s) =>
    replace(
      s,
      "maxEntries: CODEX_APP_SERVER_BINDING_MAX_ENTRIES,",
      "maxEntries: CODEX_APP_SERVER_BINDING_MAX_ENTRIES, reservePluginEntries: 16,",
    );
  plugin(
    "doctor-contract-api.js",
    "1e295baea9eb3702a5d01b952a5c982173990ab40a64d5c950ae694d63a1c803",
    reserve,
  );
  plugin(
    "session-catalog-yyvTWFOw.js",
    "872e82e401d952d6d9838e5c8403c9154c9b1f87257180a43d253cbe0a385524",
    (s) => s + "\nexport {resolveCodexCatalogHomes};\n",
  );
  plugin("index.js", "c052373ea8af99ebdab1549c388ed2eae0f1a6f26a69f09f2b768d4bd1296c54", (s) => {
    s = replace(
      reserve(s),
      'overflowPolicy: "evict-oldest"',
      'overflowPolicy: "reject-new", reservePluginEntries: 512',
    );
    s = replace(
      s,
      "const bindingStore = createLazyCodexAppServerBindingStore(lazyBindingStateStore,",
      "api.registerService(createCodexRetentionService({bindings:openBindingStateStore,markers:openManagedThreadStateStore},resolveCurrentPluginConfig));\n\t\tconst bindingStore = createLazyCodexAppServerBindingStore(lazyBindingStateStore,",
    );
    const service = compiled(app("state-retention-service"), "createCodexRetentionService");
    return (
      s +
      "\n" +
      replace(service, "../session-catalog-homes.js", "./session-catalog-yyvTWFOw.js") +
      "\n"
    );
  });
  patch(
    "state-retention.js",
    null,
    null,
    () =>
      [
        'import fs from "node:fs"; import path from "node:path"; import {createHash} from "node:crypto";',
        'import {openNodeSqliteDatabase,withOpenClawAgentDatabaseReadOnly} from "openclaw/plugin-sdk/sqlite-runtime";',
        'import {resolveStateDir} from "openclaw/plugin-sdk/state-paths";',
        'import {Jt as readCodexSessionMeta, Et as isCodexAppServerLiveThreadClaimed, _ as retainSharedCodexAppServerClientByInstanceId, wt as hasCodexAppServerLiveThread} from "./shared-client-DxcfF9KX.js";',
        'import {o as withCodexAppServerThreadMutation} from "./thread-ownership-zGokd8i1.js";',
        'import {f as sessionBinding} from "./session-binding-BHuTCRZQ.js";',
        "const {readStoredCodexAppServerBinding}=sessionBinding;",
        'import {n as CODEX_APP_SERVER_BINDING_NAMESPACE} from "./session-binding-meta-B7aEMU7g.js";',
        'import {q as CODEX_MANAGED_THREAD_NAMESPACE} from "./thread-lifecycle-DAcEJ_Om.js";',
        compiled(app("managed-thread-store"), "managedThreadStoreKey"),
        compiled(app("session-binding"), "stableBindingKey"),
        compile(
          app("settled-workboard").slice(app("settled-workboard").indexOf("function settledCard(")),
        ),
        compile(
          app("state-retention").slice(app("state-retention").indexOf("function openExisting(")),
        ),
        "",
      ].join("\n"),
    true,
  );
  return files;
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const files = build(process.argv[2], process.argv[3]);
  for (const { source, content } of files) fs.writeFileSync(source, content);
  fs.writeFileSync(
    out + "/plan.json",
    JSON.stringify(
      { baseRelease: "voice-session-model-1226-v2", files: files.map(({ content, ...f }) => f) },
      null,
      2,
    ) + "\n",
  );
}

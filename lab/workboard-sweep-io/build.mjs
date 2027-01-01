// DB91 packaging: preserve all existing SQL, decoders and legacy exports.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const base = "lab/release-files/workboard-list-page";
const out = "lab/release-files/workboard-sweep-io";
const hash = (s) => createHash("sha256").update(s).digest("hex");
export function build(repo) {
  const from = (name) => readFileSync(join(repo, "extensions/workboard/src", name), "utf8");
  const plan = { files: [] };
  function add(name, before, code) {
    const source = join(out, name);
    mkdirSync(join(source, ".."), { recursive: true });
    writeFileSync(source, code);
    plan.files.push({ source, target: "openclaw/dist/" + name, before, after: hash(code) });
  }
  function patch(name, before, fn) {
    const input = readFileSync(join(base, name), "utf8");
    assert.equal(hash(input), before);
    add(name, before, fn(input));
  }
  function change(input, anchor, next) {
    assert.equal(input.split(anchor).length, 2, anchor);
    return input.replace(anchor, () => next);
  }
  const helper = stripTypeScriptTypes(from("workboard-sweep-reader.ts"), {
    mode: "transform",
  }).replace("export async function readSweepRows", "async function readSweepRows");
  patch(
    "sqlite-store-CH-caj1l.js",
    "b698bea4752f603c92a6c8ef06fa66e34f15ac34494669ab9ced34d34378f02d",
    (source) => {
      for (const method of ["listLifecycleStates", "listLifecycleSweepLinks"]) {
        const start = source.indexOf("async " + method + "()");
        const end = source.indexOf("\n\t}", start);
        const old = source.slice(start, end);
        const updated = change(
          change(old, "return this.db.prepare(", "return readSweepRows(this.db, "),
          ").all().map(",
          ", ",
        );
        source = change(source, old, updated);
      }
      return helper + "\n" + source;
    },
  );
  patch(
    "extensions/workboard/index.js",
    "c964e7306ad4229f698b452cf950a2da06d73d1c437fbf713b853a6d560b698d",
    (source) => {
      const loop = "for (const card of params.cards ?? await params.store.list()) {";
      source = change(
        source,
        loop,
        `let sliceEnd = performance.now() + 8;
	${loop}
		if (performance.now() >= sliceEnd) {
			await new Promise((resume) => setImmediate(resume));
			sliceEnd = performance.now() + 8;
		}
		if (!params.isCurrent()) break;`,
      );
      const sync = "const changed = await syncWorkboardLifecycleSessions({";
      source = change(
        source,
        sync,
        sync + "\n\t\t\t\t\t\t\tisCurrent: () => generation === owner,",
      );
      const gate =
        'typeof params.store.cardStore?.listLifecycleStates === "function" && typeof params.store.cardStore?.lifecycleStatusTransition === "function" && process.env.OPENCLAW_V_WORKBOARD_SWEEP_BOUNDED !== "0"';
      source = change(source, "let projected = false;", "");
      const start = source.indexOf("let cards = links?.some(workboardLinkNeedsReconciliation)");
      const end = source.indexOf("if (!cards) {", start);
      assert(start > 0 && end > start);
      source = change(
        source,
        source.slice(start, end),
        `let cards, cardIds;
					let projected = false;
					if (!links || !links.some(workboardLinkNeedsReconciliation)) {
						const states = links && ${gate} ? await params.store.listLifecycleStates() : void 0;
						if (generation !== owner) return;
						if (states && links) {
							cardIds = workboardWorktreeLinkIds(links);
							projected = true;
							cards = states;
						} else cards = await params.store.list();
						if (generation !== owner) return;
					}
					`,
      );
      source = change(
        source,
        "if (changed !== 0 || projected)",
        "if (changed !== 0 && !projected)",
      );
      const cleanup =
        "if (generation === owner) await cleanupWorktrees(cards ?? await readCards(),";
      source = change(
        source,
        cleanup,
        "if (generation === owner && projected && cardIds) cards = await readCards();\n\t\t\t\t\t" +
          cleanup,
      );
      source = source.replace(/^[\t ]+$/gm, "");
      const warn = "ctx.logger.warn(`workboard lifecycle sync failed: ${String(error)}`);";
      return change(source, warn, warn + "\n\t\t\t\t\t\tif (!cards && !cardIds) return;");
    },
  );
  const worker = "workboard-sweep-reader.worker.mjs";
  add(worker, null, from(worker));
  for (const name of ["candidate", "service", "recovery", "compact"]) {
    const path = "lab/workboard-sweep-io/" + name + ".json";
    const p = JSON.parse(readFileSync(path, "utf8"));
    writeFileSync(path, JSON.stringify({ ...p, ...plan }, null, 2) + "\n");
  }
  writeFileSync("lab/workboard-sweep-io/release.json", JSON.stringify(plan, null, 2) + "\n");
  return plan;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) build(resolve(process.argv[2]));

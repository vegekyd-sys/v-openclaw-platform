// Private experiment. Do not build tools, open a thread, issue a warm-up model call or alter prompts.
// Both arms receive a fixed post-ready idle window. The only difference is one ESM import.
if (
  /^candidate-[a-f0-9-]{36}$/u.test(process.env.VLAB_CANDIDATE_ID ?? "") &&
  process.argv.includes("gateway") &&
  ["noop", "module"].includes(process.env.TTFT_IMPORT_PROBE)
) {
  const fs = require("node:fs"),
    { join } = require("node:path"),
    assert = require("node:assert/strict");
  const { createHash } = require("node:crypto");
  const data = join(
    "/srv/vlab-production-mirror/labs/candidate-tests/runs",
    process.env.VLAB_CANDIDATE_ID,
    "data",
  );
  assert.equal(fs.realpathSync(process.env.VLAB_CANDIDATE_DATA), data);
  const start = join(data, "ttft-import-start");
  const timer = setInterval(() => {
    if (!fs.existsSync(start)) return;
    clearInterval(timer);
    void (async () => {
      const result = { mode: process.env.TTFT_IMPORT_PROBE, ok: false };
      try {
        const dir = join(data, "state/npm/projects");
        const choices = fs.readdirSync(dir).filter((n) => n.startsWith("openclaw-codex-"));
        assert.equal(choices.length, 1);
        const file = join(
          dir,
          choices[0],
          "node_modules/@openclaw/codex/dist/run-attempt-D1hJO4fX.js",
        );
        assert.equal(fs.realpathSync(file), file);
        assert.equal(fs.statSync(file).nlink, 1);
        assert.equal(
          createHash("sha256").update(fs.readFileSync(file)).digest("hex"),
          "afa303d5897515ee65c8a42c3c5c12bf547b95eba7c305ef9863e41443eaeb72",
        );
        const before = process.memoryUsage().rss,
          now = performance.now();
        if (result.mode === "module") await import(file);
        result.importMs = Math.round(performance.now() - now);
        result.rssDeltaMiB = Math.round((process.memoryUsage().rss - before) / 1048576);
        result.ok = true;
      } catch (e) {
        result.error = e.name;
      }
      result.finished = Date.now();
      fs.writeFileSync(join(data, "ttft-import-finished"), JSON.stringify(result), {
        flag: "wx",
        mode: 0o600,
      });
    })();
  }, 30);
  timer.unref();
}

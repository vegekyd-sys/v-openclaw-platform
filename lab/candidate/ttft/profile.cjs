// Throwaway Gateway only. Profiler data stays in memory. Publish counts, never args, file paths or code.
if (
  /^candidate-[a-f0-9-]{36}$/u.test(process.env.VLAB_CANDIDATE_ID ?? "") &&
  process.argv.includes("gateway") &&
  process.env.TTFT_CPU === "1"
) {
  const { Session } = require("node:inspector");
  const { channel } = require("node:diagnostics_channel");
  const fs = require("node:fs");
  const path = require("node:path");
  const marker = path.join(process.env.VLAB_CANDIDATE_DATA, "ttft-cpu-stop");
  let busy = false;
  channel("http.server.request.start").subscribe(({ request }) => {
    if (busy || request?.url !== "/candidate/inter-session") return;
    busy = true;
    const s = new Session();
    s.connect();
    s.post("Profiler.enable");
    s.post("Profiler.setSamplingInterval", { interval: 600 });
    s.post("Profiler.start");
    const deadline = Date.now() + 20000;
    const timer = setInterval(() => {
      if (Date.now() < deadline && !fs.existsSync(marker)) return;
      clearInterval(timer);
      s.post("Profiler.stop", (err, r) => {
        s.disconnect();
        busy = false;
        if (err || !r?.profile) return;
        const { nodes, samples, timeDeltas } = r.profile;
        const index = new Map(nodes.map((n) => [n.id, n]));
        for (const n of nodes) for (const id of n.children ?? []) index.get(id).parent = n;
        const self = new Map(),
          total = new Map();
        const label = (f) => {
          const fn = f.functionName?.replace(/[^a-zA-Z0-9_.() -]/gu, "").slice(0, 57) || "anon";
          return (
            fn +
            "@" +
            path
              .basename(f.url || "_")
              .replace(/-[a-z0-9_-]{8}\.js$/iu, "")
              .slice(0, 40)
          );
        };
        const sum = (m, k, v) => m.set(k, (m.get(k) ?? 0) + v);
        for (let i = 0; i < samples.length; i++) {
          let n = index.get(samples[i]);
          const us = timeDeltas[i];
          sum(self, label(n.callFrame), us);
          const seen = new Set();
          while (n) {
            const k = label(n.callFrame);
            if (!seen.has(k)) sum(total, k, us);
            seen.add(k);
            n = n.parent;
          }
        }
        const top = (m, n) =>
          [...m]
            .sort((a, b) => b[1] - a[1])
            .slice(0, n)
            .map(([k, t]) => [k, Math.round(t / 100) / 10]);
        console.error(
          "[ttft-cpu] " + JSON.stringify({ self: top(self, 22), total: top(total, 38) }),
        );
      });
    }, 10);
    timer.unref();
  });
}

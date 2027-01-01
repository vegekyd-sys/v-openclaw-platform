import { gzipSync, zstdCompressSync, deflateSync } from "node:zlib";
import { watchSse } from "./timing.mjs";
import { request } from "node:https";
import assert from "node:assert/strict";
assert(process.env.VLAB_CANDIDATE_RUNTIME && process.env.DEEPSEEK_API_KEY);
for (const path of ["responses", "chat/completions"]) {
  const body =
    path === "responses"
      ? {
          input: [{ role: "user", content: "三加七等于几？只答数字。" }],
          reasoning: { effort: "high" },
        }
      : {
          messages: [{ role: "user", content: "三加七等于几？只答数字。" }],
          reasoning_effort: "high",
        };
  const raw = Buffer.from(JSON.stringify({ ...body, model: "deepseek-flash", stream: true }));
  for (const [enc, fn] of [
    ["identity", (x) => x],
    ["gzip", gzipSync],
    ["zstd", zstdCompressSync],
    ["deflate", deflateSync],
  ]) {
    const data = fn(raw);
    const t = { path, enc, size: data.length };
    let text = "";
    const s = watchSse(t, (d) => {
      text += d;
    });
    const at = Date.now();
    await new Promise((done) => {
      const req = request(
        "https://api.deepseek.com/v1/" + path,
        {
          method: "POST",
          headers: {
            "content-length": data.length,
            "Content-Type": "application/json",
            authorization: "Bearer " + process.env.DEEPSEEK_API_KEY,
            ...(enc === "identity" ? {} : { "Content-Encoding": enc }),
          },
          signal: AbortSignal.timeout(12000),
        },
        (res) => {
          t.status = res.statusCode;
          res.on("data", s.data);
          res.on("end", () => {
            s.end();
            done();
          });
          res.on("error", () => done());
        },
      );
      req.on("error", () => done());
      req.end(data);
    });
    console.log(
      JSON.stringify({
        path,
        enc,
        size: data.length,
        status: t.status,
        correct: text.trim() === "10",
        ttft: t.textAt ? t.textAt - at : null,
      }),
    );
  }
}

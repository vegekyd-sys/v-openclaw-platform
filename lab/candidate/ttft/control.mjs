// These controls run only on isolated, synthetic turns. Never write input, keys or outputs.
import assert from "node:assert/strict";
import { request } from "node:https";
import { describe, watchSse } from "./timing.mjs";

export async function measureControl({ req, route, key, want, emit, fields, wire = false }) {
  assert.match(process.env.VLAB_CANDIDATE_ID, /^candidate-[a-f0-9-]{36}$/u);
  assert.equal(process.env.ISC_FEISHU_MODE, "mock");
  assert(["/v1/responses", "/v1/chat/completions"].includes(route));
  assert.equal(req.model, "deepseek-flash");
  assert.equal(req.stream, true);
  assert(key);
  const t = { ...fields, ...describe(req) };
  assert.equal(t.effort, "high");
  let output = "";
  const reader = watchSse(t, (s) => (output += s));
  const raw = JSON.stringify(req);
  const headers = {
    "content-type": "application/json",
    authorization: "Bearer " + key,
    "accept-encoding": "identity",
  };
  const at = Date.now();
  try {
    const url = "https://api.deepseek.com" + route;
    const res = wire
      ? await new Promise((ok, fail) => {
          const q = request(
            url,
            {
              method: "POST",
              headers: { ...headers, "content-length": Buffer.byteLength(raw) },
              signal: AbortSignal.timeout(120000),
            },
            (r) => ok({ status: r.statusCode, body: r }),
          );
          q.on("socket", (s) => {
            t.socketAt = Date.now();
            t.reused = q.reusedSocket;
            if (s.connecting) s.once("secureConnect", () => (t.tlsAt = Date.now()));
          });
          // finish means handed to the local transport, not an acknowledgement by the provider.
          q.once("finish", () => (t.finishAt = Date.now()));
          q.once("error", fail);
          q.end(raw);
        })
      : await fetch(url, {
          method: "POST",
          redirect: "error",
          headers,
          signal: AbortSignal.timeout(90000),
          body: raw,
        });
    t.headerAt = Date.now();
    t.status = res.status;
    for await (const chunk of res.body) reader.data(chunk);
    reader.end();
    t.correct = output.trim() === want;
  } catch (e) {
    t.error = e.name;
  }
  for (const k of Object.keys(t)) if (k.endsWith("At")) t[k] -= at;
  emit(t);
  if (t.status !== 200 || !t.textAt) throw Error("provider control did not complete");
}

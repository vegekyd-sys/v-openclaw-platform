import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { request } from "node:https";
import { StringDecoder } from "node:string_decoder";
import { once } from "node:events";

const bytes = (x) =>
  x == null ? 0 : Buffer.byteLength(typeof x === "string" ? x : JSON.stringify(x));
export function describe(body) {
  const input = body.input ?? body.messages ?? [];
  const sizes = {};
  if (Array.isArray(input))
    for (const item of input) {
      const k = item.role ?? item.type ?? "other";
      sizes[k] = (sizes[k] ?? 0) + bytes(item);
    }
  return {
    model: body.model,
    bytes: bytes(body),
    instructions: bytes(body.instructions),
    tools: body.tools?.length,
    schema: bytes(body.tools),
    sizes,
    effort: body.reasoning?.effort ?? body.reasoning_effort ?? body.thinking?.type,
    stream: body.stream,
    schemaDigest: createHash("sha256")
      .update(JSON.stringify(body.tools ?? []))
      .digest("hex")
      .slice(0, 16),
  };
}

export function watchSse(timing, onText) {
  const decoder = new StringDecoder("utf8");
  let pending = "";
  function line(s) {
    if (!s.startsWith("data:")) return;
    let e;
    try {
      e = JSON.parse(s.slice(5));
    } catch {
      return;
    }
    const d = e.choices?.[0]?.delta;
    const text = e.type === "response.output_text.delta" ? e.delta : d?.content;
    if (typeof text === "string") {
      if (text.trim()) timing.textAt ??= Date.now();
      onText?.(text, timing);
    }
    if (d?.reasoning_content || (e.type?.includes("reasoning") && e.delta))
      timing.reasonAt ??= Date.now();
    if (d?.tool_calls?.length || e.item?.type === "function_call") timing.toolAt ??= Date.now();
    const u = e.response?.usage ?? e.usage;
    if (u)
      Object.assign(timing, {
        input: u.input_tokens ?? u.prompt_tokens,
        cached:
          u.input_tokens_details?.cached_tokens ??
          u.prompt_tokens_details?.cached_tokens ??
          u.prompt_cache_hit_tokens,
        reasoning:
          u.output_tokens_details?.reasoning_tokens ??
          u.completion_tokens_details?.reasoning_tokens,
        output: u.output_tokens ?? u.completion_tokens,
      });
  }
  return {
    data(c) {
      timing.byteAt ??= Date.now();
      pending += decoder.write(c);
      const lines = pending.split(/\r?\n/u);
      pending = lines.pop();
      for (const s of lines) line(s);
    },
    end() {
      line(pending + decoder.end());
      timing.doneAt = Date.now();
    },
  };
}

// Forward the private candidate's own requests only. Return sizes and timestamps, never content.
export async function observeDeepSeek({ onRequest, onText } = {}) {
  const calls = [];
  const server = createServer((req, res) => {
    if (req.method !== "POST" || !/^\/(?:v1\/)?(?:responses|chat\/completions)$/u.test(req.url)) {
      res.writeHead(404).end();
      return;
    }
    const timing = { at: Date.now(), route: req.url };
    calls.push(timing);
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks);
        const body = JSON.parse(raw);
        if (process.env.TTFT_VERIFY_INPUT === "1")
          timing.originalDigest = createHash("sha256").update(raw).digest("hex");
        Object.assign(timing, describe(body));
        onRequest?.(body, timing);
      } catch {
        timing.unparsed = true;
      }
    });
    const up = request(
      "https://api.deepseek.com" + req.url,
      {
        method: "POST",
        headers: { ...req.headers, host: "api.deepseek.com", "accept-encoding": "identity" },
      },
      (r) => {
        Object.assign(timing, { status: r.statusCode, headerAt: Date.now() });
        const stream = watchSse(timing, onText);
        r.on("data", stream.data);
        r.on("end", stream.end);
        r.on("error", () => res.destroy());
        res.writeHead(r.statusCode, r.headers);
        r.pipe(res);
      },
    );
    req.on("error", () => up.destroy());
    res.on("error", () => up.destroy());
    up.on("error", () => {
      timing.error = true;
      res.destroy();
    });
    res.on("close", () => {
      if (!res.writableFinished) up.destroy();
    });
    req.pipe(up);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address.address === "127.0.0.1");
  return {
    calls,
    url: "http://127.0.0.1:" + address.port + "/v1",
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}

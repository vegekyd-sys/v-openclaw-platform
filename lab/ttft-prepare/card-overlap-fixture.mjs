// Opt-in, loopback-only delivery schedule. Calibrated on two authorized short
// replies. The visibility of the element PUT is an assumption, so model both
// early and late application while keeping the response latency constant.
import assert from "node:assert/strict";

export function installCardDelays(candidate, mode) {
  const { fake, platformMode } = candidate;
  assert.equal(platformMode, "mock");
  assert.equal(process.env.ISC_FEISHU_MODE, "mock");
  assert(!process.env.ISC_ALLOW_LIVE_FEISHU);
  assert.equal(fake.server.address().address, "127.0.0.1");
  assert.equal(fake.server.listenerCount("request"), 1);
  assert(mode === "early" || mode === "late");
  const [handler] = fake.server.listeners("request");
  const records = [];
  fake.server.off("request", handler);
  fake.server.on("request", (request, response) => {
    const { pathname } = new URL(request.url, "https://127.0.0.1");
    const post = request.method === "POST" && pathname === "/open-apis/im/v1/messages";
    const put =
      request.method === "PUT" &&
      /^\/open-apis\/cardkit\/v1\/cards\/[^/]+\/elements\/content(?:\/content)?$/u.test(pathname);
    if (!post && !put) return handler.call(fake.server, request, response);
    const start = Date.now();
    const row = { op: post ? "post" : "put", start };
    records.push(row);
    const applyAfter = post ? 500 : mode === "early" ? 220 : 340;
    const ackAfter = post ? 620 : 340;
    const end = response.end;
    response.end = function (...args) {
      // The mock handler calls writeHead and end once. It never streams chunks.
      row.apply = Date.now();
      const finish = () => {
        row.ack = Date.now();
        row.status = response.statusCode;
        end.apply(response, args);
      };
      const wait = start + ackAfter - Date.now();
      if (wait > 0) setTimeout(finish, wait);
      else finish();
      return this;
    };
    setTimeout(() => handler.call(fake.server, request, response), applyAfter);
  });
  return {
    mark: () => records.length,
    timings(mark, origin) {
      return records.slice(mark).map(({ op, start, apply, ack, status }) => ({
        op,
        start: start - origin,
        apply: apply - origin,
        ack: ack - origin,
        status,
      }));
    },
  };
}

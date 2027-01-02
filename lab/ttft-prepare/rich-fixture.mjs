// Only affects the local Feishu fixture. A parent contains a random answer that the
// caller never gets in the post. Every distinct attachment produces one 404 after
// a controlled delay. Deliberately don't simulate model/media recognition here.
import assert from "node:assert/strict";
export function installRichFixture(candidate) {
  const { fake } = candidate;
  assert(fake && process.env.ISC_FEISHU_MODE === "mock");
  assert.equal(fake.server.address().address, "127.0.0.1");
  const [original] = fake.server.listeners("request");
  assert.equal(fake.server.listenerCount("request"), 1);
  const calls = [];
  fake.quotedPosts = new WeakMap();
  let parent;
  fake.server.off("request", original);
  fake.server.on("request", (req, res) => {
    const url = new URL(req.url, "https://127.0.0.1");
    const resource = url.pathname.match(
      /^\/open-apis\/im\/v1\/messages\/[^/]+\/resources\/(img_bench_\d+)$/,
    );
    const quote = parent && url.pathname === "/open-apis/im/v1/messages/" + parent;
    if (req.method !== "GET" || (!resource && !quote)) return original.call(fake.server, req, res);
    const item = {
      kind: quote ? "quote" : "media",
      slot: resource ? Number(resource[1].split("_").at(-1)) : null,
      begin: Date.now(),
    };
    calls.push(item);
    setTimeout(
      () => {
        item.end = Date.now();
        if (quote) return original.call(fake.server, req, res);
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ code: 230001, msg: "expired test attachment" }));
      },
      quote ? 860 : 450,
    );
  });
  return {
    prepare(chat, want) {
      calls.length = 0;
      assert(/^\d{6}$/.test(want));
      const record = fake.post({
        receive_id: chat,
        msg_type: "text",
        content: JSON.stringify({ text: "本条的六位数货号为 " + want + "。" }),
      });
      parent = record.message_id;
      const text = "只回复被我引用的那条消息里的六位数货号。不要标点，不用工具，忽略失效附件。";
      const post = {
        title: "核对货号",
        content: [
          [{ tag: "text", text }],
          ...[1, 2, 1, 3, 4, 5, 6].map((i) => [{ tag: "img", image_key: "img_bench_" + i }]),
        ],
      };
      fake.quotedPosts.set(post, parent);
      return { chatId: chat, chatType: "p2p", post };
    },
    metrics(at) {
      const intervals = calls.map(({ kind, begin, end, slot }) => [
        kind,
        begin - at,
        end - at,
        slot,
      ]);
      const reads = calls.filter((x) => x.kind === "media");
      return {
        intervals,
        distinct: new Set(reads.map((x) => x.slot)).size,
        total: Math.max(...calls.map((x) => x.end)) - Math.min(...calls.map((x) => x.begin)),
        peak: Math.max(
          0,
          ...reads.map((x) => reads.filter((y) => y.begin <= x.begin && y.end > x.begin).length),
        ),
        valid:
          reads.length === 6 &&
          calls.length === 7 &&
          calls.every((x) => x.end >= x.begin) &&
          new Set(reads.map((x) => x.slot)).size === 6,
      };
    },
  };
}

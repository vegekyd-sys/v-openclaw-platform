// A tool-host module with rich output: it prepares a Feishu card (with a picture that arrives a
// moment later, and a button that answers in the same conversation) and hands it to the Gateway's
// v_card tool through the render spool. The model then calls v_card with the ref.
const PNG_1PX = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

export function demoCard(title, choices) {
  const quick = (text) => ({ oc: "ocf1", k: "quick", a: "feishu.payload.button", q: text });
  return {
    schema: "2.0",
    config: { update_multi: true },
    header: { title: { tag: "plain_text", content: title }, template: "blue" },
    body: {
      elements: [
        { tag: "img", img_key: "@v-image:picture", alt: { tag: "plain_text", content: "picture" }, scale_type: "fit_horizontal" },
        ...choices.map((c, i) => ({ tag: "button", text: { tag: "plain_text", content: c }, type: "primary_filled", behaviors: [{ type: "callback", value: quick(`我选 ${i + 1}. ${c}`) }] })),
      ],
    },
  };
}

export async function createModule({ render }) {
  return {
    tools: [{
      name: "demo_card",
      description: "Prepares a demo choice card (example module). Then call v_card with the ref it returns.",
      inputSchema: { type: "object", additionalProperties: false, required: ["title", "choices"], properties: { title: { type: "string" }, choices: { type: "array", items: { type: "string" }, minItems: 2, maxItems: 4 } } },
    }],
    async call(_tool, args) {
      const choices = (Array.isArray(args.choices) ? args.choices : []).map(String).slice(0, 4);
      const title = String(args.title ?? "选一个").slice(0, 40);
      const r = render({ tool: "demo_card", text: [title, ...choices.map((c, i) => `${i + 1}. ${c}`), "回复序号选择。"].join("\n"), feishu: demoCard(title, choices), images: ["picture"] });
      setTimeout(() => { try { r.putImage("picture", PNG_1PX, "image/png"); } catch {} }, 50);
      return { content: [{ type: "text", text: `卡片已准备好：调用 v_card，ref=${r.ref}` }] };
    },
  };
}

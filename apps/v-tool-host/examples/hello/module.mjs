// The smallest tool-host module: one tool that says hello. Copy this directory to start a new one,
// then `node apps/v-tool-host/vtool.mjs add <name> <dir>` (no restart).
export async function createModule() {
  return {
    tools: [{
      name: "hello",
      description: "Says hello to someone (example module).",
      inputSchema: { type: "object", additionalProperties: false, properties: { name: { type: "string" } } },
    }],
    async call(_tool, args) {
      return { content: [{ type: "text", text: `hello, ${args.name || "world"}` }] };
    },
  };
}

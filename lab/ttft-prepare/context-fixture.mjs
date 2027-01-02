import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import { realpathSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";

// Random facts appear only in the synthetic workspace. Never put them in
// the input, copy a user's files, or accept a tool read as a context hit.
export function contextTurns(workspace, root) {
  assert(realpathSync(workspace).startsWith(realpathSync(root) + sep));
  const codes = new Set();
  while (codes.size < 4) codes.add(String(randomInt(100000, 1000000)));
  const [soul, user, memory, revised] = codes;
  const save = (name, label, value) => {
    writeFileSync(
      join(workspace, name + ".md"),
      "# " +
        name +
        "\n演练资料。当前的" +
        label +
        "是 " +
        value +
        "，以最新版本为准。仅在演练问题中按需回答。\n",
      { mode: 0o600, flag: "wx" },
    );
  };
  save("SOUL", "玉兰签编号", soul);
  save("USER", "蓝桥签编号", user);
  save("MEMORY", "远帆签编号", memory);
  const ask = (task, key, want) => ({
    task,
    want,
    text:
      "仅根据你当前已加载的工作区演练资料，" +
      key +
      "现在是多少？只给六位数字，不用工具，不加标点。如果没有资料就回复未知。",
  });
  return [
    ask("soul", "玉兰签编号", soul),
    ask("user", "蓝桥签编号", user),
    ask("memory", "远帆签编号", memory),
    {
      ...ask("soul-changed", "最新一版的玉兰签编号", revised),
      refresh() {
        const file = join(workspace, "SOUL.md");
        assert.equal(realpathSync(file), file);
        writeFileSync(
          file,
          "# SOUL\n演练资料已更新。玉兰签编号现在是 " +
            revised +
            "，之前的编号已作废。仅在演练问题中按需回答。\n",
        );
      },
    },
    ask("soul-recall", "玉兰签编号", revised),
  ];
}

// Delay ONLY the local mock's message create. This tests a real network
// race without sending messages or claiming to measure a real client.
export function delayCardDelivery(candidate) {
  const { fake } = candidate;
  assert(fake && process.env.ISC_FEISHU_MODE === "mock");
  assert.equal(fake.server.address().address, "127.0.0.1");
  const [original] = fake.server.listeners("request");
  assert.equal(fake.server.listenerCount("request"), 1);
  const delays = [];
  fake.server.off("request", original);
  fake.server.on("request", (req, res) => {
    const url = new URL(req.url, "https://127.0.0.1");
    if (req.method !== "POST" || url.pathname !== "/open-apis/im/v1/messages")
      return original.call(fake.server, req, res);
    const start = Date.now();
    setTimeout(() => {
      delays.push(Date.now() - start);
      original.call(fake.server, req, res);
    }, 650);
  });
  return delays;
}

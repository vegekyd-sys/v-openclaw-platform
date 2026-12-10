#!/usr/bin/env node
// Assemble a release directory of the map module for `vtool stage map <dir>`:
//   node apps/v-tool-host/modules/map/pack.mjs <outDir> [--v-map <apps/v-map>]
// Copies module.mjs, writes surface.json (the map tool's surface from apps/v-map/plugin and the
// map_card surface below) and apps/v-map/impl/{impl,amap,relay,cards}.mjs into impl/.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const IMPL = ["impl.mjs", "amap.mjs", "relay.mjs", "cards.mjs"];

export const MAP_CARD = {
  description: "把 v_map 查到的地点做成卡片：place=一个地点（地图+导航按钮）；pick=2–6 个候选让用户点选，点了会发来「我选 N. 名字（id …）」。返回 ref，再用 v_card 发出去。ids 用 v_map 结果里的 id。",
  parameters: {
    type: "object",
    additionalProperties: false,
    required: ["kind", "ids"],
    properties: {
      kind: { type: "string", enum: ["place", "pick"] },
      ids: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 6, description: "v_map 结果里的地点 id，按显示顺序" },
      metres: { type: "array", items: { type: "number" }, maxItems: 6, description: "可选：与 ids 对应的距离（米），v_map 结果里有就带上" },
      title: { type: "string", description: "可选：卡片标题" },
    },
  },
};

export function pack(outDir, { vMap = path.join(here, "..", "..", "..", "v-map") } = {}) {
  fs.mkdirSync(path.join(outDir, "impl"), { recursive: true });
  fs.copyFileSync(path.join(here, "module.mjs"), path.join(outDir, "module.mjs"));
  for (const f of IMPL) {
    const from = path.join(vMap, "impl", f);
    if (!fs.existsSync(from)) throw new Error(`${from} is missing (cards.mjs comes with PR #766)`);
    fs.copyFileSync(from, path.join(outDir, "impl", f));
  }
  const map = JSON.parse(fs.readFileSync(path.join(vMap, "plugin", "surface.json"), "utf8")).tools[0];
  fs.writeFileSync(path.join(outDir, "surface.json"), `${JSON.stringify({ map: { description: map.description, parameters: map.parameters }, map_card: MAP_CARD }, null, 2)}\n`);
  const { version } = JSON.parse(fs.readFileSync(path.join(vMap, "plugin", "package.json"), "utf8"));
  fs.writeFileSync(path.join(outDir, "module.json"), `${JSON.stringify({ version })}\n`);
  return outDir;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = process.argv[2];
  if (!out) { console.error("usage: pack.mjs <outDir> [--v-map <dir>]"); process.exit(2); }
  const i = process.argv.indexOf("--v-map");
  console.log(JSON.stringify({ dir: pack(path.resolve(out), i > 0 ? { vMap: path.resolve(process.argv[i + 1]) } : {}) }));
}

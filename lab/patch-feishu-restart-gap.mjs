// Regenerate from the Feishu lineage, preserving unrelated monitor edits.
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const [root, before, after] = process.argv.slice(2);
const file = path.resolve(root, "extensions/feishu/src/ingress-catchup.ts");
const { transformSync } = createRequire(file)("esbuild");
const source = fs.readFileSync(file,"utf8");
const {code} = transformSync(source.slice(source.indexOf("export const feishuIngressCatchupEnabled")).replaceAll("export ", ""), {loader:"ts",target:"node22"});
const tag = "// v-feishu-ingress-catchup-v1";
const end = "// v-feishu-inter-session-bridge-v1";
const orig = fs.readFileSync(before,"utf8");
assert.equal(createHash("sha256").update(orig).digest("hex"),"1c3c1e0d612abad8c8a9122f8d909e4897283956319283b2c8d991a098f260c6", "require feishu-completion monitor");
assert.equal(orig.split(tag).length,3);
assert.equal(orig.split(end).length,2);
assert(!orig.includes("v-feishu-restart-gap-v1"));
const region = orig.slice(orig.indexOf(tag),orig.indexOf(end));
assert(region.startsWith(tag) && region.includes("function createVFeishuIngressCatchup("));
const body = `// v-feishu-restart-gap-v1
const { feishuIngressCatchups: vFeishuIngressCatchups, createFeishuIngressCatchup: createVFeishuIngressCatchup, enabled: VFEISHU_INGRESS_CATCHUP_ENABLED } = (() => {
${code}
return { feishuIngressCatchups, createFeishuIngressCatchup, enabled: feishuIngressCatchupEnabled() };
})();
`;
fs.writeFileSync(after,orig.replace(region,()=>body));

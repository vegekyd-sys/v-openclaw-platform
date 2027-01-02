import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { digest } from "./build.mjs";

// Identical timing marks in both isolated arms. Do not change admission, the
// sweep interval, the coordinator lease, the transaction or the selected plan.
export const timerTarget = "openclaw/dist/session-accessor.sqlite-entry-BlklNPKQ.js";
export const timerBefore = "7cba57ac7e6c80bf741934f54211070977188892f9e888480a894d72c102da37";
export function timePlan(base) {
  assert.equal(digest(base), timerBefore);
  const start =
    "const planned = runSqliteDeferredTransactionSync(owner.database.db, () => applySessionEntryMaintenance(";
  const end = "if (!planned.plannedEntryArchives?.length) return planned;";
  for (const anchor of [start, end]) assert.equal(base.split(anchor).length, 2);
  return base
    .replace(start, "const measuredAt = Date.now();\n" + start)
    .replace(
      end,
      'process.stderr.write("[feishu-load-probe.1] "+JSON.stringify({start:measuredAt,ms:Date.now()-measuredAt,mode:owner.maintenanceConfig?.mode,plans:planned.plannedEntryArchives?.length??0})+"\\n");\n' +
        end,
    );
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [root, dest] = process.argv.slice(2);
  assert(root && dest);
  const output = timePlan(readFileSync(join(root, timerTarget), "utf8"));
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, output);
  console.log(JSON.stringify({ before: timerBefore, after: digest(output) }));
}

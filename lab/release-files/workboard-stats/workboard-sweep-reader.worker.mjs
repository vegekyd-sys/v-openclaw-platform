import { once } from "node:events";
// The only input is a private, fixed SELECT from sqlite-store. Never open the
// writer, run schema migrations, or publish partial results to the sweep.
import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";

const db = new DatabaseSync(workerData.file, { readOnly: true });
try {
  db.exec("PRAGMA query_only=ON; PRAGMA busy_timeout=1000");
  let rows = [];
  for (const row of db.prepare(workerData.query).iterate(...workerData.params)) {
    rows.push(row);
    if (rows.length === 256) {
      parentPort.postMessage(rows);
      // Keep at most one batch in flight even when the Gateway is busy.
      await once(parentPort, "message");
      rows = [];
    }
  }
  if (rows.length) {
    parentPort.postMessage(rows);
  }
} finally {
  db.close();
}
parentPort.postMessage(null);

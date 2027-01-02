import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { g as scanCanonicalSqliteSessionEntries } from "./session-accessor.sqlite-transcript-state-Cz9g7S9v.js";
import { scanTranscriptIndexPreflight as scanFile } from "./session-transcript-reconcile-j5qhAafV.js";
const scanTranscriptIndexPreflight=({path},needs)=>scanFile(path,needs,true);
import { t as openNodeSqliteDatabase } from "./node-sqlite-CL-d6drd.js";
import { sqliteReadFamily } from "./sqlite-read-witness.mjs";
import { prepareExistingWal } from "./sqlite-restart-checkpoint.mjs";
import { traceStartupRead } from "./sqlite-startup-read.mjs";
import { readAheadLargeState } from "./restart-read-ahead.mjs";
import { createReadAuthority, maxHandoffMs } from "./restart-read-authority.mjs";
import { eligibleFacts, hashString, readSocket, workerReadHints, } from "./restart-read-contract.mjs";
import { createRestartSummary } from "./restart-read-facts.mjs";
import { createTurnSignal } from "./restart-read-turn.mjs";
function resolveTarget(root, agentId) {
    if (!path.isAbsolute(root) ||
        fs.realpathSync(root) !== root ||
        !/^[a-z0-9_-]{1,64}$/.test(agentId) ||
        root !== process.env.OPENCLAW_STATE_DIR ||
        process.env.OPENCLAW_CANONICAL_SCAN_LEAN === "0") {
        throw new Error("invalid preparation target");
    }
    const filename = path.join(root, "agents", agentId, "agent", "openclaw-agent.sqlite");
    // Require a live WAL store. Never create an observer's missing sidecars.
    for (const suffix of ["-shm", "-wal"]) {
        const f = filename + suffix;
        const info = fs.lstatSync(f);
        if (!info.isFile() ||
            info.uid !== process.getuid?.() ||
            info.nlink !== 1 ||
            fs.realpathSync(f) !== f ||
            info.mode & 0o077) {
            throw new Error("unknown WAL family");
        }
    }
    return filename;
}
// Executed only via the explicit, separate checkpoint command. This process
// cannot offer grants or export facts, and exits before any scan starts.
export function checkpointBeforeRestartReads(root, agentId, owner) {
    const filename = resolveTarget(root, agentId);
    const before = sqliteReadFamily(filename);
    const db = openNodeSqliteDatabase(filename, { readOnly: true });
    try {
        db.exec("PRAGMA query_only=ON;PRAGMA busy_timeout=0;");
        const auth = createReadAuthority({ root, agentId, owner, filename, db, before });
        const bytes = prepareExistingWal(db, filename, auth.stillLive);
        const after = sqliteReadFamily(filename);
        const fresh = createReadAuthority({ root, agentId, owner, filename, db, before: after });
        fresh.stillLive();
        if (auth.from !== fresh.from) {
            throw new Error("owner changed at checkpoint");
        }
        return bytes;
    }
    finally {
        db.close();
    }
}
export async function prepareRestartReads(root, agentId, owner, mode, notifyWorkerRead) {
    if (!["shadow", "scans", "full"].includes(mode)) {
        throw new Error("unknown preparation mode");
    }
    const filename = resolveTarget(root, agentId);
    if (fs.lstatSync(filename + "-wal").size !== 0) {
        throw new Error("nonempty WAL");
    }
    const start = performance.now();
    const before = sqliteReadFamily(filename);
    const db = openNodeSqliteDatabase(filename, { readOnly: true });
    let server;
    try {
        db.exec("PRAGMA query_only=ON; PRAGMA busy_timeout=80;");
        // sqlite-allow-raw: bootstrap reads the same persisted key as the consumer.
        if (db.prepare("SELECT main_key FROM session_key_contract WHERE id=1").get()?.main_key !==
            "main" ||
            db.prepare("PRAGMA journal_mode").get()?.journal_mode !== "wal") {
            throw new Error("unsupported store");
        }
        const authority = createReadAuthority({ root, agentId, owner, filename, db, before });
        const check = () => {
            if (!authority.unchanged() || performance.now() - start > 600_000) {
                throw new Error("changed preparation");
            }
        };
        const tx = performance.now();
        const scan = await scanTranscriptIndexPreflight({ path: filename, agentId }, true);
        traceStartupRead("transcript", tx, "prepare", scan.ftsRows);
        if (scan.needsReconcile || scan.orphans.length) {
            throw new Error("transcript maintenance required");
        }
        check();
        const summary = createRestartSummary(check);
        const canon = performance.now();
        const count = scanCanonicalSqliteSessionEntries({ db, agentId, path: filename }, undefined, "main", summary.batch);
        const facts = summary.finish(scan.ftsRows);
        if (!eligibleFacts(facts) || count !== facts.count) {
            throw new Error("invalid summary");
        }
        traceStartupRead("canonical", canon, "prepare", count);
        const { pairBytes, ...compact } = facts;
        const warmed = await readAheadLargeState(root, check);
        check();
        authority.stillLive();
        const addr = readSocket(root, authority.from, hashString(filename));
        const turn = createTurnSignal(mode === "full" && notifyWorkerRead ? process.env.OPENCLAW_RESTART_TURN_HARNESS : undefined);
        const hint = notifyWorkerRead && mode !== "shadow"
            ? workerReadHints(() => {
                turn.offer();
                notifyWorkerRead();
            })
            : undefined;
        const live = net.createServer({ allowHalfOpen: true }, (socket) => {
            socket.setTimeout(400, () => socket.destroy());
            socket.on("error", () => socket.destroy());
            let input = "";
            socket.on("data", (part) => {
                input += String(part);
                if (input.length > 2048) {
                    socket.destroy();
                }
            });
            socket.on("end", () => {
                try {
                    if (turn.request(input, socket, authority.unchanged)) {
                        return;
                    }
                    const q = JSON.parse(input);
                    if (authority.permits(q)) {
                        // Only the identity owner receives the bounded pair index.
                        const include = q.kind === "identity" && mode !== "scans" && pairBytes;
                        const timing = q.kind === "canonical" && q.role === "gateway" ? turn.hint() : undefined;
                        socket.end(JSON.stringify({ ...q, mode, facts: include ? facts : compact, turn: timing }), () => hint?.(q));
                        return;
                    }
                }
                catch {
                    /* Invalid requests never grant a read. */
                }
                socket.end();
            });
        });
        server = live;
        live.maxConnections = 8;
        await new Promise((resolve, reject) => {
            live.once("error", reject);
            live.listen(addr, () => resolve());
        });
        fs.chmodSync(addr, 0o600);
        traceStartupRead("prepare", start, "prepared", count);
        let closed = false;
        let expiry;
        const close = () => {
            if (closed) {
                return;
            }
            closed = true;
            clearTimeout(expiry);
            turn.close();
            live.close();
            db.close();
        };
        live.on("error", close);
        expiry = setTimeout(close, 90_000);
        return {
            count,
            warmed,
            ftsRows: facts.ftsRows,
            close,
            arm() {
                if (closed) {
                    throw new Error("expired preparation");
                }
                authority.arm();
                turn.arm();
                clearTimeout(expiry);
                expiry = setTimeout(close, maxHandoffMs);
            },
        };
    }
    catch (error) {
        server?.close();
        db.close();
        throw error;
    }
}

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { t as openNodeSqliteDatabase } from "./node-sqlite-CL-d6drd.js";
import { sqliteReadFamily } from "./sqlite-read-witness.mjs";
import { traceStartupRead } from "./sqlite-startup-read.mjs";
import { l as runSqliteDeferredTransactionSync } from "./node-sqlite-CL-d6drd.js";
import { readReusableVerification as readReusableAgentDatabaseVerification } from "./db91-integrity-gate.mjs";
import { currentEpoch, eligibleFacts, epochPath, hashString, readNonce, readPrivateRecord, readRelease, readSocket, } from "./restart-read-contract.mjs";
import { firstTurnWindow } from "./restart-read-turn.mjs";
// The existing consumers are synchronous. Only on a planned restart, use a
// bounded local socket round-trip while the caller's read snapshot is pinned.
// No shell, inherited credentials, NODE_OPTIONS, eval of responses or temp files.
const client = [
    'import net from "node:net"; import fs from "node:fs";',
    "const s=net.connect(process.argv[1]);",
    "s.setTimeout(250,()=>process.exit(2));",
    's.on("error",()=>process.exit(2));',
    's.once("connect",()=>s.end(fs.readFileSync(0)));',
    "s.pipe(process.stdout);",
].join("\n");
function roundTrip(addr, q) {
    const s = fs.lstatSync(addr);
    if (!s.isSocket() || s.uid !== process.getuid?.() || (s.mode & 0o077) !== 0) {
        return undefined;
    }
    const child = spawnSync(process.execPath, ["--input-type=module", "--eval", client, "--", addr], {
        encoding: "utf8",
        env: {},
        input: JSON.stringify(q),
        timeout: 400,
        killSignal: "SIGKILL",
        maxBuffer: q.kind === "identity" ? 4_300_000 : 4096,
    });
    if (child.status !== 0 || child.error || !child.stdout) {
        return undefined;
    }
    const r = JSON.parse(child.stdout);
    if (!r || !eligibleFacts(r.facts) || !["shadow", "scans", "full"].includes(r.mode)) {
        return undefined;
    }
    for (const key of Object.keys(q)) {
        if (q[key] !== r[key]) {
            return undefined;
        }
    }
    const after = fs.lstatSync(addr);
    if (s.dev === after.dev && s.ino === after.ino && s.ctimeMs === after.ctimeMs) {
        return r;
    }
    return undefined;
}
export function compareRestartRead(kind, shadow, match) {
    if (!shadow.expected) {
        return;
    }
    const start = performance.now();
    let same = false;
    try {
        same = match(shadow.expected);
    }
    catch {
        /* Native result always wins. */
    }
    traceStartupRead(kind, start, same ? "shadow-match" : "shadow-difference");
}
// Discovery is not authority. A socket, both native receipts and the observer
// must still be live for every use. Avoid reopening a receipt on hot-path misses.
let previous;
function discover(root, epoch, target, kind) {
    if (kind === "plugin-cleanup" || kind === "checkpoint") {
        return readSocket(root, epoch, target);
    }
    if (previous?.epoch !== epoch || previous.target !== target) {
        const file = path.join(epochPath(root, epoch), target + ".json");
        if (!fs.existsSync(file)) {
            return undefined;
        }
        const receipt = readPrivateRecord(file);
        previous = {
            epoch,
            target,
            from: receipt.source === "carried-clean-restart" && typeof receipt.carriedFrom === "string"
                ? receipt.carriedFrom
                : undefined,
        };
    }
    return previous.from ? readSocket(root, previous.from, target) : undefined;
}
export function withRestartRead(kind, target, apply, shadow, mainKey) {
    const started = performance.now();
    const env = process.env;
    const root = env.OPENCLAW_DB91_INTEGRITY_STATE_ROOT;
    const epoch = env.OPENCLAW_DB91_INTEGRITY_EPOCH;
    const filename = target.path;
    if (!root ||
        !epoch ||
        !filename ||
        !path.isAbsolute(root) ||
        target.db?.isTransaction ||
        env.OPENCLAW_RESTART_READS === "0" ||
        env.OPENCLAW_CANONICAL_SCAN_LEAN === "0" ||
        env.OPENCLAW_CANONICAL_SCAN_PATH_CACHE === "0" ||
        (mainKey !== undefined && mainKey !== "main")) {
        return undefined;
    }
    const agentId = path.basename(path.dirname(path.dirname(filename)));
    if (!/^[a-z0-9_-]{1,64}$/.test(agentId) ||
        (target.agentId && target.agentId !== agentId) ||
        filename !== path.join(root, "agents", agentId, "agent", "openclaw-agent.sqlite")) {
        return undefined;
    }
    let owned;
    let attempted = false;
    let outcome = "miss";
    let offer;
    try {
        const key = hashString(filename);
        const addr = discover(root, epoch, key, kind);
        if (!addr || !fs.existsSync(addr)) {
            return undefined;
        }
        attempted = true;
        if (currentEpoch(root) !== epoch ||
            env.OPENCLAW_DB91_INTEGRITY_DIR !== epochPath(root, epoch) ||
            (env.OPENCLAW_STATE_DIR && path.resolve(env.OPENCLAW_STATE_DIR) !== root)) {
            return undefined;
        }
        if (env.OPENCLAW_CONFIG_PATH &&
            ![
                path.join(root, "openclaw.json"),
                path.join(root, "experiments/agent-worker-isolation-v1/worker-openclaw.json"),
            ].includes(path.resolve(env.OPENCLAW_CONFIG_PATH))) {
            return undefined;
        }
        const family = sqliteReadFamily(filename);
        const release = readRelease(root);
        const db = target.db ?? (owned = openNodeSqliteDatabase(filename, { readOnly: true }));
        if (db.location() !== filename) {
            return undefined;
        }
        const adopted = runSqliteDeferredTransactionSync(db, () => {
            // sqlite-allow-raw: BEGIN DEFERRED alone does not establish the snapshot.
            const keyRow = db.prepare("SELECT main_key FROM session_key_contract WHERE id=1").get();
            if (keyRow?.main_key !== "main" || !db.isTransaction) {
                return undefined;
            }
            const response = roundTrip(addr, {
                kind,
                pid: process.pid,
                parent: process.ppid,
                role: env.VLAB_WORKER_CHILD === "1" ? "worker" : "gateway",
                epoch,
                release,
                nonce: readNonce(),
                target: key,
                family,
            });
            if (!response ||
                !db.isTransaction ||
                currentEpoch(root) !== epoch ||
                !readReusableAgentDatabaseVerification(db, filename, agentId) ||
                sqliteReadFamily(filename) !== family ||
                readRelease(root) !== release) {
                return undefined;
            }
            const enabled = env.OPENCLAW_RESTART_READS?.split(",");
            const optional = kind === "identity" || kind === "inventory" || kind === "plugin-cleanup";
            if ((response.mode === "shadow" && kind !== "checkpoint") ||
                (optional && response.mode === "scans") ||
                (kind !== "checkpoint" && enabled && !enabled.includes(kind))) {
                if (shadow) {
                    shadow.expected = response.facts;
                }
                outcome = "native";
                return undefined;
            }
            const result = apply(response.facts, db);
            outcome = result === undefined ? "ineligible" : "reused";
            if (result !== undefined &&
                kind === "canonical" &&
                response.mode === "full" &&
                response.role === "gateway" &&
                response.turn) {
                offer = { address: addr, turn: response.turn };
            }
            return result;
        });
        // Nothing asynchronous runs inside the transaction. Only an adopted
        // canonical result with a matching release can arm a scheduling hint.
        if (offer?.turn && process.platform === "linux") {
            firstTurnWindow.register(offer.address, agentId, offer.turn, started);
        }
        return adopted;
    }
    catch (error) {
        // All grant callbacks are pure. A failed optional read can replay the
        // native path only once its transaction was completely unwound.
        if (target.db?.isTransaction && attempted) {
            throw error;
        }
        return undefined;
    }
    finally {
        owned?.close();
        if (attempted) {
            traceStartupRead(kind, started, outcome);
        }
    }
}

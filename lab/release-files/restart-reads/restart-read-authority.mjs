import fs from "node:fs";
import path from "node:path";
import { observeSqliteReads } from "./sqlite-read-witness.mjs";
import { readReusableVerification as readReusableAgentDatabaseVerification } from "./db91-integrity-gate.mjs";
import { readBootId as readHostBootId } from "./db91-restart-carry.mjs";
import { currentEpoch, epochPath, hashString, readKinds, readPrivateRecord, readRelease, requirePrivateDirectory, validNonce, } from "./restart-read-contract.mjs";
const lifecycleFormat = "openclaw-db91-lifecycle-v1";
export const maxHandoffMs = 90_000;
function requireMatch(value) {
    if (!value) {
        throw new Error("ineligible restart handoff");
    }
}
// The Linux service permits the successor itself and direct, same-uid
// Worker children only. A Worker can prewarm a read, never clean up a store.
function successorOwns(q, pid) {
    if (q.role === "gateway") {
        return q.pid === pid;
    }
    if (q.role !== "worker" ||
        q.pid === pid ||
        q.parent !== pid ||
        (q.kind !== "canonical" && q.kind !== "inventory")) {
        return false;
    }
    try {
        process.kill(q.pid, 0);
        if (process.platform === "linux") {
            const folder = "/proc/" + q.pid;
            return (fs.statSync(folder).uid === process.getuid?.() &&
                Number(/^PPid:\s*(\d+)$/m.exec(fs.readFileSync(folder + "/status", "utf8"))?.[1]) === pid);
        }
        return process.platform === "darwin";
    }
    catch {
        return false;
    }
}
export function createReadAuthority(params) {
    const { root, agentId, owner, filename, db, before } = params;
    const target = hashString(filename);
    const release = readRelease(root);
    const from = currentEpoch(root);
    const boot = readHostBootId();
    requireMatch(boot && process.getuid?.() !== 0 && Number.isSafeInteger(owner) && owner > 1);
    const observer = observeSqliteReads(db, filename, before);
    function proof(epoch) {
        const dir = epochPath(root, epoch);
        requirePrivateDirectory(dir);
        const lifecycle = readPrivateRecord(path.join(dir, "lifecycle.json"));
        requireMatch(lifecycle.format === lifecycleFormat &&
            lifecycle.epoch === epoch &&
            lifecycle.bootId === boot &&
            !lifecycle.alongside &&
            typeof lifecycle.pid === "number" &&
            Number.isSafeInteger(lifecycle.pid) &&
            lifecycle.pid > 1 &&
            typeof lifecycle.startedAt === "number" &&
            Number.isFinite(lifecycle.startedAt) &&
            lifecycle.startedAt <= Date.now());
        const receipt = readPrivateRecord(path.join(dir, target + ".json"));
        requireMatch(receipt.epoch === epoch &&
            typeof receipt.checkedAt === "number" &&
            receipt.checkedAt <= Date.now() &&
            !receipt.provisional &&
            receipt.source !== "bounded-crash-admission");
        // Admission is immutable. The delayed native verifier can publish a NEWER
        // full receipt for an unchanged admission before a planned restart. Pin
        // that receipt too; any refresh while preparing cancels the handoff.
        const admission = readPrivateRecord(path.join(dir, "admission.json"));
        const entry = admission.databases?.[target];
        requireMatch(admission.format === "openclaw-db91-admission-v1" &&
            admission.epoch === epoch &&
            admission.pid === lifecycle.pid &&
            entry &&
            entry.epoch === epoch &&
            entry.format === receipt.format &&
            !entry.provisional &&
            entry.source !== "bounded-crash-admission" &&
            entry.fence === receipt.fence &&
            ((entry.checkedAt === receipt.checkedAt &&
                entry.source === receipt.source &&
                entry.carriedFrom === receipt.carriedFrom) ||
                (epoch === from &&
                    receipt.source === "native-verifier-child" &&
                    !receipt.carriedFrom &&
                    typeof entry.checkedAt === "number" &&
                    entry.checkedAt < receipt.checkedAt &&
                    receipt.checkedAt >= lifecycle.startedAt)) &&
            JSON.stringify(entry.identity) === JSON.stringify(receipt.identity));
        const env = {
            OPENCLAW_DB91_INTEGRITY_STATE_ROOT: root,
            OPENCLAW_STATE_DIR: root,
            OPENCLAW_DB91_INTEGRITY_EPOCH: epoch,
            OPENCLAW_DB91_INTEGRITY_DIR: dir,
        };
        requireMatch(readReusableAgentDatabaseVerification(db, filename, agentId, { env }));
        return {
            pid: lifecycle.pid,
            started: lifecycle.startedAt,
            checked: receipt.checkedAt,
            source: receipt.source,
            from: receipt.carriedFrom,
            fence: receipt.fence,
            pinned: hashString(JSON.stringify([lifecycle, entry, receipt])),
        };
    }
    const old = proof(from);
    requireMatch(old.pid === owner);
    const oldDir = epochPath(root, from);
    const cleanPath = path.join(oldDir, "clean-exit.json");
    let bound;
    let validity = true;
    let armedAt;
    let armedMono = 0;
    function unchanged() {
        return validity && observer.unchanged();
    }
    function previousValid() {
        requireMatch(unchanged() && readHostBootId() === boot && release === readRelease(root));
        const check = proof(from);
        requireMatch(check.pid === old.pid &&
            check.started === old.started &&
            check.checked === old.checked &&
            check.source === old.source &&
            check.fence === old.fence &&
            check.pinned === old.pinned);
    }
    function ownerAlive() {
        process.kill(owner, 0);
        requireMatch(!fs.existsSync(cleanPath) && currentEpoch(root) === from && !bound && unchanged());
    }
    previousValid();
    ownerAlive();
    return {
        from,
        unchanged,
        stillLive() {
            previousValid();
            ownerAlive();
        },
        arm() {
            requireMatch(armedAt === undefined);
            previousValid();
            ownerAlive();
            armedAt = Date.now();
            armedMono = performance.now();
        },
        permits(q) {
            if (!q ||
                !validity ||
                armedAt === undefined ||
                !readKinds.includes(q.kind) ||
                !validNonce(q.nonce) ||
                !Number.isSafeInteger(q.pid) ||
                q.pid < 2 ||
                q.target !== target ||
                q.family !== before ||
                q.release !== release) {
                return false;
            }
            try {
                const now = Date.now();
                requireMatch(now >= armedAt &&
                    now - armedAt <= maxHandoffMs &&
                    performance.now() - armedMono <= maxHandoffMs);
                requireMatch(q.epoch === currentEpoch(root));
                previousValid();
                if (q.kind === "plugin-cleanup" || q.kind === "checkpoint") {
                    if (q.role !== "gateway" || q.epoch !== from || q.pid !== owner || bound) {
                        return false;
                    }
                    // DB91's process exit listener records clean-exit before the SQLite
                    // cache's own exit listener closes handles. Only the zero-page
                    // checkpoint can execute here, never a session or cleanup read.
                    if (q.kind === "checkpoint") {
                        process.kill(owner, 0);
                    }
                    else {
                        ownerAlive();
                    }
                }
                else {
                    requireMatch(q.epoch !== from && (!bound || bound === q.epoch));
                    const clean = readPrivateRecord(cleanPath);
                    requireMatch(clean.format === lifecycleFormat &&
                        clean.epoch === from &&
                        clean.pid === old.pid &&
                        typeof clean.at === "number" &&
                        clean.at >= armedAt &&
                        clean.at <= now);
                    const successor = proof(q.epoch);
                    requireMatch(successor.started >= clean.at &&
                        successor.source === "carried-clean-restart" &&
                        successor.from === from &&
                        successor.checked === old.checked &&
                        successor.pid !== owner);
                    if (!successorOwns(q, successor.pid)) {
                        return false;
                    }
                    process.kill(successor.pid, 0);
                    requireMatch(!fs.existsSync(path.join(epochPath(root, q.epoch), "clean-exit.json")));
                    bound = q.epoch;
                }
                requireMatch(unchanged() && q.epoch === currentEpoch(root));
                return true;
            }
            catch {
                validity = false;
                return false;
            }
        },
    };
}

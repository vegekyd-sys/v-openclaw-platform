import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
export const readKinds = [
    "workspace",
    "transcript",
    "canonical",
    "inventory",
    "identity",
    "checkpoint",
    "plugin-cleanup",
];
export const validNonce = (s) => typeof s === "string" && /^[a-f0-9]{48}$/.test(s);
export const readNonce = () => randomBytes(24).toString("hex");
export const hashString = (v) => createHash("sha256").update(v).digest("hex");
// Advisory timing only. A sent offer never counts as a consumed proof,
// a successful prewarm, or admission of a process. Bound the pipe to two bytes.
export function workerReadHints(notify) {
    const offered = new Set();
    return (request) => {
        if (request.kind !== "canonical" ||
            request.role !== "worker" ||
            !Number.isSafeInteger(request.pid) ||
            request.pid < 2 ||
            offered.size >= 2 ||
            offered.has(request.pid)) {
            return;
        }
        offered.add(request.pid);
        try {
            notify();
        }
        catch {
            // The original automatic wake still runs when a hint is lost.
        }
    };
}
export function eligibleFacts(f) {
    if (!f) {
        return false;
    }
    return (Number.isSafeInteger(f.count) &&
        f.count > 0 &&
        f.count <= 100000 &&
        Number.isSafeInteger(f.ftsRows) &&
        f.ftsRows >= 0 &&
        typeof f.pluginEmpty === "boolean" &&
        typeof f.keys === "string" &&
        /^[a-f0-9]{64}$/.test(f.keys) &&
        typeof f.identities === "string" &&
        /^[a-f0-9]{64}$/.test(f.identities));
}
export function requirePrivateDirectory(dir) {
    const s = fs.lstatSync(dir);
    if (!s.isDirectory() ||
        fs.realpathSync(dir) !== dir ||
        s.uid !== process.getuid?.() ||
        s.mode & 0o077) {
        throw new Error("untrusted lifecycle directory");
    }
}
export function readPrivateRecord(file) {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
        const s = fs.fstatSync(fd);
        if (!s.isFile() ||
            s.uid !== process.getuid?.() ||
            s.mode & 0o077 ||
            s.size > 65536 ||
            s.nlink !== 1) {
            throw new Error("untrusted lifecycle record");
        }
        const value = JSON.parse(fs.readFileSync(fd, "utf8"));
        if (!value || typeof value !== "object" || Array.isArray(value)) {
            throw new Error("invalid lifecycle record");
        }
        return value;
    }
    finally {
        fs.closeSync(fd);
    }
}
export function epochPath(root, epoch) {
    if (typeof epoch !== "string" || !/^[0-9a-f-]{32,64}$/.test(epoch)) {
        throw new Error("invalid lifecycle");
    }
    return path.join(root, ".db91-integrity", epoch);
}
export function currentEpoch(root) {
    const base = path.join(root, ".db91-integrity");
    requirePrivateDirectory(base);
    const rec = readPrivateRecord(path.join(base, "last-lifecycle.json"));
    if (rec.format !== "openclaw-db91-lifecycle-v1") {
        throw new Error("invalid lifecycle");
    }
    requirePrivateDirectory(epochPath(root, rec.epoch));
    return String(rec.epoch);
}
export function readSocket(root, epoch, target) {
    const dir = epochPath(root, epoch);
    requirePrivateDirectory(dir);
    if (!/^[a-f0-9]{64}$/.test(target)) {
        throw new Error("invalid restart reader");
    }
    const file = path.join(dir, "r-" + target.slice(0, 16));
    const relative = path.relative(process.cwd(), file);
    // sockaddr_un is 104 bytes on Darwin. Use a short cwd-relative spelling
    // only if it resolves to this same private directory.
    const addr = Buffer.byteLength(file) > 100 && relative.length < file.length ? relative : file;
    if (Buffer.byteLength(addr) > 100) {
        throw new Error("restart socket path too long");
    }
    return addr;
}
// The V packager pins these to the exact owner modules in the release. An
// unbundled or partial installation has no matching release and always scans.
const releaseFiles = ["abort-primitives--Bw2kolT.js","db91-integrity-bootstrap.mjs","db91-integrity-gate.mjs","db91-restart-carry.mjs","db91-state-read-ahead.mjs","dispatch-from-config-DOJq_7CI.js","kysely-sync-DKYGT267.js","lifecycle-YRwzpo9_.js","main-session-restart-recovery--2blnuu5.js","node-sqlite-CL-d6drd.js","openclaw-agent-db-CUTe8BX6.js","openclaw-agent-db-maintenance-DYSkzMMg.js","openclaw-state-db-Bh3Bq87y.js","placement-store-CkyLHi6x.js","restart-read-ahead.mjs","restart-read-authority.mjs","restart-read-client.mjs","restart-read-contract.mjs","restart-read-facts.mjs","restart-read-main.mjs","restart-read-server.mjs","restart-read-turn.mjs","session-accessor-K0XuW6ln.js","session-accessor.entry-B8arwR7t.js","session-accessor.sqlite-entry-store-VfW3gyuj.js","session-accessor.sqlite-lifecycle-state-CrB_K2kA.js","session-accessor.sqlite-transcript-state-Cz9g7S9v.js","session-stable-reply-mode-B53DWmq1.js","session-transcript-index-9itOio9h.js","session-transcript-reconcile-j5qhAafV.js","sqlite-read-witness.mjs","sqlite-restart-checkpoint.mjs","sqlite-startup-read.mjs","sqlite-wal-B8YRh3_y.js","startup-migration-D_mLCQI1.js","task-registry.store.sqlite-paxOzi9K.js"];
// Embedded at packaging. Pin the owner bytes actually loaded into the old
// process too. A consistent but different release on disk cannot authorize it.
const releasePin = "4f74d770838dd4bc88c5025bd9a91589c9d59344d6f5ac7691ba0920848760db";
export function readRelease(root) {
    if (!releaseFiles.length) {
        throw new Error("unpackaged restart reader");
    }
    const h = createHash("sha256");
    const dir = path.dirname(fileURLToPath(import.meta.url));
    for (const name of releaseFiles) {
        const file = path.join(dir, name);
        const s = fs.lstatSync(file, { bigint: true });
        if (!s.isFile() || s.size > 16n * 1024n * 1024n || fs.realpathSync(file) !== file) {
            throw new Error("bad release file");
        }
        const bytes = fs.readFileSync(file);
        // The one self-reference is normalized back to the generator's placeholder.
        if (name === "restart-read-contract.mjs") {
            const text = bytes.toString("utf8");
            const parts = text.split(JSON.stringify(releasePin));
            if (parts.length !== 2) {
                throw new Error("release pin mismatch");
            }
            h.update(name).update(parts.join(JSON.stringify("unpackaged")));
        }
        else {
            h.update(name).update(bytes);
        }
    }
    if (h.copy().digest("hex") !== releasePin) {
        throw new Error("release bytes changed");
    }
    for (const name of [
        "openclaw.json",
        "experiments/agent-worker-isolation-v1/worker-openclaw.json",
    ]) {
        const file = path.join(root, name);
        const s = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
        if (!s && name !== "openclaw.json") {
            h.update("no-worker-config");
            continue;
        }
        if (!s?.isFile() || fs.realpathSync(file) !== file) {
            throw new Error("bad config location");
        }
        // Do not expose configuration content to the helper.
        h.update([s.dev, s.ino, s.size, s.uid, s.ctimeNs, s.mtimeNs].join("/"));
    }
    return h
        .update(process.versions.node)
        .update(process.versions.sqlite ?? "")
        .digest("hex");
}

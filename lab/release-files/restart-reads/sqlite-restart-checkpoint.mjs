import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { t as openNodeSqliteDatabase } from "./node-sqlite-CL-d6drd.js";
import { sqliteReadFamily } from "./sqlite-read-witness.mjs";
// Same ceiling as SQLite WAL maintenance. Never use a large checkpoint as
// preparation to speed a stop. The serving process can remain in service.
export const maxPlannedWalBytes = 64 * 1024 * 1024;
function validate(condition) {
    if (!condition) {
        throw new Error("planned WAL checkpoint unavailable");
    }
}
function header(file) {
    const s = fs.lstatSync(file, { bigint: true });
    validate(s.isFile() &&
        s.nlink === 1n &&
        s.uid === BigInt(process.getuid?.() ?? -1) &&
        (s.mode & 63n) === 0n &&
        fs.realpathSync(file) === file);
    return [s.dev, s.ino, s.birthtimeNs, s.uid, s.mode].join("/");
}
function counter(db) {
    // sqlite-allow-raw: compare the observer's own version during PASSIVE only.
    const v = db.prepare("PRAGMA main.data_version").get()?.data_version;
    validate(typeof v === "number" && Number.isSafeInteger(v) && !db.isTransaction);
    return v;
}
/**
 * Optional, before any scan. This separate operation can write physical
 * database pages. Never perform it on the read-only proof connection.
 * First let SQLite backfill without waiting for any lock; only recycle
 * a WAL with every frame accounted for and no write in between. A raced
 * TRUNCATE is still a native checkpoint. All scans start AFTER it, with
 * a fresh read-only observer and new validation, never a patched witness.
 */
export function prepareExistingWal(observer, file, stillLive) {
    validate(observer.location() === file && !observer.isTransaction);
    const wal = file + "-wal";
    const identity = [file, wal, file + "-shm"].map(header);
    const before = sqliteReadFamily(file);
    const bytes = fs.statSync(wal).size;
    validate(bytes > 0 && bytes <= maxPlannedWalBytes);
    const version = counter(observer);
    stillLive();
    const uri = pathToFileURL(file);
    uri.searchParams.set("mode", "rw"); // Opening an absent store must fail, never create.
    const db = openNodeSqliteDatabase(uri.href);
    try {
        db.exec("PRAGMA busy_timeout=0; PRAGMA query_only=ON; PRAGMA synchronous=FULL;");
        if (process.platform === "darwin") {
            db.exec("PRAGMA checkpoint_fullfsync=ON;");
        }
        // sqlite-allow-raw: fixed native PRAGMAs only; no SQL updates.
        validate(db.location() === file &&
            db.prepare("PRAGMA query_only").get()?.query_only === 1 &&
            db.prepare("PRAGMA main.journal_mode").get()?.journal_mode === "wal" &&
            db.prepare("PRAGMA busy_timeout").get()?.timeout === 0 &&
            db.prepare("PRAGMA synchronous").get()?.synchronous === 2 &&
            sqliteReadFamily(file) === before &&
            counter(observer) === version);
        const passive = db.prepare("PRAGMA main.wal_checkpoint(PASSIVE)").get();
        validate(passive?.busy === 0 &&
            typeof passive.log === "number" &&
            passive.log >= 0 &&
            passive.log === passive.checkpointed &&
            counter(observer) === version &&
            sqliteReadFamily(file).split("|")[1] === before.split("|")[1]);
        validate([file, wal, file + "-shm"].every((f, i) => header(f) === identity[i]));
        const done = db.prepare("PRAGMA main.wal_checkpoint(TRUNCATE)").get();
        validate(done?.busy === 0 &&
            done.log === 0 &&
            done.checkpointed === 0 &&
            fs.statSync(wal).size === 0 &&
            [file, wal, file + "-shm"].every((f, i) => header(f) === identity[i]));
        return bytes;
    }
    finally {
        db.close();
    }
}

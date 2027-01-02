import fs from "node:fs";
/**
 * A metadata match alone is never a proof. Keep one observer open across the
 * complete read and compare data_version on THAT connection, outside a transaction.
 * Check the file family too, since a replacement can strand an old SQLite handle.
 */
function fileStamp(file) {
    const s = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
    if (!s) {
        return "absent";
    }
    if (!s.isFile() ||
        s.nlink !== 1n ||
        fs.realpathSync(file) !== file ||
        s.uid !== BigInt(process.getuid?.() ?? -1)) {
        throw new Error("unsafe SQLite file family");
    }
    const times = [s.mtimeNs, s.ctimeNs];
    return [s.dev, s.ino, s.birthtimeNs, s.uid, s.mode, s.size, ...times].join("/");
}
export function sqliteReadFamily(file) {
    const main = fileStamp(file);
    if (main === "absent" || fileStamp(file + "-journal") !== "absent") {
        throw new Error("unavailable SQLite file family");
    }
    return main + "|" + fileStamp(file + "-wal");
}
function version(db) {
    if (db.isTransaction) {
        throw new Error("observer must be outside a transaction");
    }
    // sqlite-allow-raw: observer-local commit counter, never compared between connections.
    const value = db.prepare("PRAGMA main.data_version").get()?.data_version;
    if (typeof value !== "number" || !Number.isSafeInteger(value)) {
        throw new Error("no data version");
    }
    return value;
}
export function observeSqliteReads(db, file, before = sqliteReadFamily(file)) {
    if (db.location() !== file) {
        throw new Error("wrong observer connection");
    }
    const original = version(db);
    let valid = true;
    return {
        family: before,
        unchanged() {
            if (!valid) {
                return false;
            }
            try {
                valid =
                    version(db) === original && sqliteReadFamily(file) === before && version(db) === original;
            }
            catch {
                valid = false;
            }
            return valid;
        },
    };
}
/** A TRUNCATE of an already zero-byte WAL still advances data_version. Only
 * accept a real RESTART checkpoint reporting no work on that same empty file.
 * Any other result goes through the original TRUNCATE and error handling.
 */
export function checkpointAlreadyEmpty(db, file, authorized) {
    try {
        if (db.isTransaction || db.location() !== file) {
            return false;
        }
        const wal = file + "-wal";
        const before = fileStamp(wal);
        if (before === "absent" || fs.lstatSync(wal).size !== 0 || !authorized()) {
            return false;
        }
        // sqlite-allow-raw: compare all three columns of SQLite's checkpoint report.
        const row = db.prepare("PRAGMA wal_checkpoint(RESTART);").get();
        return (row?.busy === 0 &&
            row.log === 0 &&
            row.checkpointed === 0 &&
            fileStamp(wal) === before &&
            fs.lstatSync(wal).size === 0);
    }
    catch {
        return false;
    }
}

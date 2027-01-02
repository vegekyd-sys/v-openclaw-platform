import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { traceStartupRead } from "./sqlite-startup-read.mjs";
const mib = 1024 * 1024;
const gib = mib * 1024;
export function largeStateReadBudget(bytes, available) {
    return (Number.isSafeInteger(bytes) &&
        bytes > gib &&
        bytes <= 2 * gib &&
        Number.isSafeInteger(available) &&
        available >= 2 * bytes + gib);
}
/**
 * Sequential read-ahead only. The helper has no SQLite handle on this state
 * file. This never authorizes a query or an integrity check. Leave the
 * existing <=1 GiB startup policy and its opt-out completely intact.
 */
export async function readAheadLargeState(root, check, available = () => {
    const approved = Number(process.env.OPENCLAW_RESTART_READ_HEADROOM);
    return process.platform === "linux"
        ? Math.min(approved, process.availableMemory?.() ?? 0)
        : approved;
}) {
    const start = performance.now();
    const file = path.join(root, "state", "openclaw.sqlite");
    let bytes = 0;
    let result = "skipped";
    if (process.env.OPENCLAW_DB91_STATE_READ_AHEAD_ENABLE !== "1" ||
        root !== process.env.OPENCLAW_DB91_INTEGRITY_STATE_ROOT ||
        root !== process.env.OPENCLAW_STATE_DIR ||
        !path.isAbsolute(root)) {
        return { bytes, ms: 0, deferred: 0 };
    }
    const status = (deferred = 0) => ({ bytes, ms: Math.round(performance.now() - start), deferred });
    let handle;
    try {
        const stat = fs.lstatSync(file);
        if (stat.size <= gib ||
            stat.size > 2 * gib ||
            !stat.isFile() ||
            stat.nlink !== 1 ||
            stat.uid !== process.getuid?.() ||
            (stat.mode & 0o077) !== 0 ||
            fs.realpathSync(file) !== file) {
            return status();
        }
        const room = available();
        if (!largeStateReadBudget(stat.size, room)) {
            return status(Number.isSafeInteger(room) && room > 0 ? stat.size : 0);
        }
        const buffer = Buffer.allocUnsafe(mib);
        handle = await fs.promises.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
        const opened = await handle.stat();
        if (opened.dev !== stat.dev ||
            opened.ino !== stat.ino ||
            opened.size !== stat.size ||
            !opened.isFile()) {
            return status();
        }
        while (bytes < stat.size) {
            if (bytes % (64 * mib) === 0) {
                check();
                if (!largeStateReadBudget(stat.size, available())) {
                    result = "budget";
                    break;
                }
            }
            const n = await handle.read(buffer, 0, Math.min(buffer.length, stat.size - bytes), bytes);
            bytes += n.bytesRead;
            if (n.bytesRead < mib) {
                break;
            }
        }
        if (bytes === stat.size) {
            result = "warmed";
        }
        return status();
    }
    finally {
        await handle?.close();
        traceStartupRead("state-read-ahead", start, result, bytes);
    }
}
// One optional, one-way command, negotiated before ARM. Never send data
// back on the Worker hints pipe or delay authorization, startup or rollback.
export function postExitReadControl(deferred, arm, request) {
    let input = "";
    let armedAt;
    let received = false;
    return (data) => {
        input += data;
        if (received || input.length > 24) {
            return false;
        }
        if (armedAt === undefined) {
            if (input === "ARM\n") {
                arm();
                armedAt = performance.now();
                input = "";
                return true;
            }
            return "ARM\n".startsWith(input);
        }
        if (!deferred || performance.now() - armedAt > 30_000) {
            return false;
        }
        if (!input.includes("\n")) {
            return "WARM ".startsWith(input) || /^WARM [1-9][0-9]{0,15}$/.test(input);
        }
        const cmd = /^WARM ([1-9][0-9]{0,15})\n$/.exec(input);
        if (!cmd || !largeStateReadBudget(deferred, Number(cmd[1]))) {
            return false;
        }
        received = true;
        request(Number(cmd[1]));
        return true;
    };
}
export async function readAheadAfterExit(root, room) {
    const start = performance.now();
    await readAheadLargeState(root, () => {
        const load = os.loadavg()[0] ?? Number.POSITIVE_INFINITY;
        if (performance.now() - start > 10_000 ||
            !(load >= 0 && load < 3 * os.availableParallelism())) {
            throw new Error("read budget exhausted");
        }
    }, () => Math.min(room, process.availableMemory?.() ?? 0));
}
// Warm once after a complete sequential read. Never share integrity results.
const warmed = new Map();
export function warmStateBeforeAdmission(filename, env, warm) {
    if (env.OPENCLAW_DB91_STATE_READ_AHEAD_ENABLE !== "1") {
        return;
    }
    const stat = fs.lstatSync(filename, { bigint: true, throwIfNoEntry: false });
    if (!stat?.isFile() ||
        env.OPENCLAW_DB91_INTEGRITY_STATE_ROOT !== path.dirname(path.dirname(filename)) ||
        filename !== path.join(env.OPENCLAW_DB91_INTEGRITY_STATE_ROOT, "state", "openclaw.sqlite") ||
        fs.realpathSync(filename) !== filename) {
        warm(filename, env);
        return;
    }
    const key = [stat.dev, stat.ino, stat.birthtimeNs, stat.size].join("/");
    if (warmed.get(filename) === key) {
        return;
    }
    const result = warm(filename, env);
    if ("bytes" in result && result.bytes === Number(stat.size) && result.bytes > 0) {
        warmed.set(filename, key);
    }
}

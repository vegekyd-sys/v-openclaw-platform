export function traceStartupRead(stage, start, result, count) {
    if (process.env.OPENCLAW_DB91_PHASE_TRACE !== "1") {
        return;
    }
    // No paths, session IDs, configuration or exception text in timing records.
    try {
        process.stderr.write("[restart-read] " +
            JSON.stringify({
                stage,
                result,
                count,
                pid: process.pid,
                at: Date.now(),
                ms: Math.round(performance.now() - start),
            }) +
            "\n");
    }
    catch {
        // Diagnostics cannot change the outcome of a database operation.
    }
}
/** Temporary connection-local cap. Never replace operator settings or tune a writer. */
export function withStartupReadCache(db, stage, read) {
    const start = performance.now();
    let changed = false;
    let success = false;
    try {
        // An open coordinator alone does not imply headroom. Respect OS/cgroup pressure.
        // Darwin reports only free pages (inactive pages are excluded). Keep at least
        // twice the aggregate target of the local Gateway and both Workers in reserve.
        const minFreeMiB = process.platform === "darwin" ? 192 : 1024;
        if (process.env.OPENCLAW_RESTART_READ_CACHE !== "0" &&
            typeof process.availableMemory === "function" &&
            process.availableMemory() >= minFreeMiB * 1024 * 1024 &&
            db.prepare("PRAGMA main.cache_size").get()?.cache_size === -2000) {
            db.exec(stage === "placements" || stage === "placement-changes"
                ? "PRAGMA main.cache_size=-16384"
                : "PRAGMA main.cache_size=-32768");
            changed = true;
        }
        const result = read();
        success = true;
        return result;
    }
    finally {
        if (changed) {
            db.exec("PRAGMA main.cache_size=-2000");
        }
        traceStartupRead(stage, start, success ? (changed ? "bounded" : "unchanged") : "failed");
    }
}

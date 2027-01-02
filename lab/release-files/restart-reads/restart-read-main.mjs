import { postExitReadControl, readAheadAfterExit } from "./restart-read-ahead.mjs";
import { checkpointBeforeRestartReads, prepareRestartReads } from "./restart-read-server.mjs";
// A disposable, unprivileged helper owned by v-self-restart. stdout is a
// bounded control protocol; never send database paths or diagnostic text.
async function run() {
    const [agentId, owner, mode] = process.argv.slice(2);
    const root = process.env.OPENCLAW_STATE_DIR ?? "";
    if (mode === "checkpoint") {
        const bytes = checkpointBeforeRestartReads(root, agentId ?? "", Number(owner));
        process.stdout.write("CHECKPOINTED " + bytes + "\n", () => process.exit(0));
        return;
    }
    let finished = false;
    let closeReader = undefined;
    const stop = (code) => {
        if (finished) {
            return;
        }
        finished = true;
        closeReader?.();
        process.exit(code);
    };
    process.stdin.once("end", () => stop(0));
    process.stdin.once("error", () => stop(1));
    process.stdout.once("error", () => stop(1));
    process.once("SIGTERM", () => stop(0));
    process.stdin.resume();
    const deadline = setTimeout(() => stop(1), 610_000);
    const reader = await prepareRestartReads(root, agentId ?? "", Number(owner), mode, () => {
        // A successor cannot exist until ARM has completed and the old owner exited.
        // No identifier is sent. Only the optional self-wake scheduler reads these bytes.
        process.stdout.write("W");
    });
    closeReader = reader.close;
    clearTimeout(deadline);
    const lifetime = setTimeout(() => stop(0), 185_000);
    lifetime.unref();
    const deferred = mode === "full" &&
        process.platform === "linux" &&
        process.env.OPENCLAW_RESTART_READ_AFTER_EXIT === "1"
        ? reader.warmed.deferred
        : 0;
    const accept = postExitReadControl(deferred, () => {
        reader.arm();
        process.stdout.write("ARMED\n");
    }, (room) => {
        void readAheadAfterExit(root, room).catch(() => {
            // Unrelated to the read authority. Native integrity verification runs either way.
        });
    });
    process.stdin.on("data", (data) => {
        try {
            if (accept(String(data))) {
                return;
            }
        }
        catch {
            // Reject a failed ARM exactly like a malformed command.
        }
        stop(1);
    });
    const warm = reader.warmed.bytes
        ? " " + reader.warmed.bytes + " " + reader.warmed.ms
        : deferred
            ? " AFTER " + deferred
            : "";
    process.stdout.write("PREPARED " + reader.count + " " + reader.ftsRows + warm + "\n");
}
void run().catch(() => {
    process.stdout.write("UNAVAILABLE\n", () => process.exit(1));
});

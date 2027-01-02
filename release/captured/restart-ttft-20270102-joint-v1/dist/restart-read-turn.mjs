import net from "node:net";
import { traceStartupRead } from "./sqlite-startup-read.mjs";
const maxWait = 6_000;
const windowMs = 30_000;
const turnRequest = "TURN\n";
const valid = (id) => typeof id === "string" && /^[a-z0-9][a-z0-9_-]{0,62}$/.test(id);
export function createTurnSignal(harness) {
    let armedAt;
    let offers = 0;
    let waiting;
    function hint() {
        if (armedAt === undefined || offers >= 2 || !valid(harness)) {
            return undefined;
        }
        const remainingMs = Math.floor(windowMs - (performance.now() - armedAt));
        return remainingMs > 0 && remainingMs <= windowMs ? { harness, remainingMs } : undefined;
    }
    function close() {
        waiting?.end();
        waiting = undefined;
        armedAt = undefined;
    }
    return {
        arm() {
            armedAt = performance.now();
        },
        hint,
        close,
        offer() {
            // Only after distinct Worker offers. Leave room for both receivers
            // to check their own snapshots. Never block any other socket.
            if (++offers === 2 && waiting) {
                setTimeout(close, 150).unref();
            }
        },
        request(input, socket, current) {
            if (input !== turnRequest) {
                return false;
            }
            const info = hint();
            if (!info || waiting || !current()) {
                socket.end();
                return true;
            }
            waiting = socket;
            socket.setTimeout(Math.min(maxWait, info.remainingMs), () => socket.destroy());
            socket.once("close", () => {
                if (waiting === socket) {
                    waiting = undefined;
                }
            });
            return true;
        },
    };
}
function waitForOffers(invitation, signal) {
    let cancel = () => { };
    const done = new Promise((resolve) => {
        const start = performance.now();
        const socket = new net.Socket();
        let finished = false;
        const finish = (reason) => {
            if (finished) {
                return;
            }
            finished = true;
            clearTimeout(timer);
            signal?.removeEventListener("abort", cancel);
            socket.destroy();
            traceStartupRead("turn-window", start, reason);
            resolve();
        };
        const timer = setTimeout(() => finish("timeout"), Math.min(maxWait, invitation.deadline - start));
        cancel = () => finish("cancelled");
        signal?.addEventListener("abort", cancel, { once: true });
        socket.once("error", () => finish("unavailable"));
        socket.once("close", () => finish("closed"));
        socket.once("data", () => finish("unexpected"));
        socket.once("end", () => finish("released"));
        try {
            socket.connect(invitation.address, () => socket.end(turnRequest));
        }
        catch {
            finish("unavailable");
        }
    });
    return { done, cancel };
}
export function createFirstTurnWindow() {
    let invitation;
    let consumed = false;
    let pending;
    return {
        register(address, agentId, hint, started) {
            if (consumed ||
                invitation ||
                !valid(hint.harness) ||
                !Number.isInteger(hint.remainingMs) ||
                hint.remainingMs <= 0 ||
                hint.remainingMs > windowMs) {
                return;
            }
            invitation = {
                address,
                agentId,
                harness: hint.harness,
                deadline: started + hint.remainingMs,
            };
        },
        active: () => Boolean(invitation || pending),
        beforeWrite(select, signal, options) {
            // Release the first immediately on any concurrent arrival. A routed
            // recorder joins the already released promise to preserve invocation
            // order across the await. No second socket or timer is started.
            if (pending) {
                pending.cancel();
                return options?.joinOnCancel ? pending.done : undefined;
            }
            const first = invitation;
            if (!first) {
                return undefined;
            }
            consumed = true;
            invitation = undefined;
            try {
                if (signal?.aborted || performance.now() >= first.deadline) {
                    return undefined;
                }
                const route = select();
                if (!route ||
                    route.agentId !== first.agentId ||
                    route.harness !== first.harness ||
                    signal?.aborted ||
                    performance.now() >= first.deadline) {
                    return undefined;
                }
                const wait = waitForOffers(first, signal);
                const done = wait.done
                    .catch(() => { })
                    .finally(() => {
                    pending = undefined;
                });
                pending = { cancel: wait.cancel, done };
                return done;
            }
            catch {
                // Any failed observation leaves the original dispatch untouched.
                return undefined;
            }
        },
    };
}
export const firstTurnWindow = createFirstTurnWindow();

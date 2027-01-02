import { createHash } from "node:crypto";
export function createRestartSummary(check) {
    const keys = createHash("sha256");
    const identities = createHash("sha256");
    const pairs = [];
    let count = 0;
    let pluginEmpty = true;
    let last = "";
    const batch = {
        check,
        accept(key, id, entry) {
            if (!key ||
                !id ||
                typeof key !== "string" ||
                typeof id !== "string" ||
                key === last ||
                count >= 100000 ||
                Buffer.byteLength(key) > 4096 ||
                Buffer.byteLength(id) > 4096) {
                throw new Error("unsupported restart identity");
            }
            if (["pluginExtensions", "pluginExtensionSlotKeys", "pluginNextTurnInjections"].some((k) => Reflect.get(entry, k) != null)) {
                pluginEmpty = false;
            }
            last = key;
            keys.update(JSON.stringify(key) + "\n");
            identities.update(JSON.stringify([key, id]) + "\n");
            pairs.push(pairHash(key, id));
            count++;
        },
    };
    return {
        batch,
        finish(ftsRows) {
            check();
            const payload = Buffer.concat(pairs);
            pairs.length = 0;
            return {
                pairDigest: createHash("sha256").update(payload).digest("hex"),
                pairBytes: payload.toString("base64"),
                keys: keys.digest("hex"),
                identities: identities.digest("hex"),
                count,
                pluginEmpty,
                ftsRows,
            };
        },
    };
}
export function confirmedInventory(facts, keys) {
    const seen = [];
    const hash = createHash("sha256");
    for (const key of keys) {
        if (!key || typeof key !== "string" || seen.length >= facts.count) {
            return undefined;
        }
        hash.update(JSON.stringify(key) + "\n");
        seen.push(key);
    }
    return seen.length === facts.count && hash.digest("hex") === facts.keys ? seen : undefined;
}
/** Only proves a complete set of exact, already present pairs. Never infers absence. */
export function confirmsAllIdentities(facts, items) {
    if (items.length !== facts.count) {
        return false;
    }
    const sorted = [];
    for (const { sessionKey, sessionId } of items) {
        if (!sessionKey ||
            typeof sessionKey !== "string" ||
            !sessionId ||
            typeof sessionId !== "string") {
            return false;
        }
        sorted.push([sessionKey, sessionId]);
    }
    sorted.sort(([a], [b]) => (a === b ? 0 : a < b ? -1 : 1));
    const hash = createHash("sha256");
    for (const [i, pair] of sorted.entries()) {
        if (i > 0 && sorted[i - 1]?.[0] === pair[0]) {
            return false;
        }
        hash.update(JSON.stringify(pair) + "\n");
    }
    return hash.digest("hex") === facts.identities;
}
function pairHash(key, id) {
    return createHash("sha256")
        .update(JSON.stringify([key, id]))
        .digest();
}
/** Only an exact positive is useful. Leave duplicates, id-only probes, moves
 * and all misses to SQLite, including ambiguous current_session_id lookups. */
export function confirmedIdentityPositions(facts, items) {
    if (items.length < 512 || items.length > 100000) {
        return undefined;
    }
    if (confirmsAllIdentities(facts, items)) {
        return new Set(items.keys());
    }
    if (process.env.OPENCLAW_RESTART_READ_PARTIAL === "0" ||
        !Number.isSafeInteger(facts.count) ||
        facts.count < 1 ||
        facts.count > 100000 ||
        typeof facts.pairBytes !== "string" ||
        typeof facts.pairDigest !== "string" ||
        facts.pairBytes.length !== 4 * Math.ceil((facts.count * 32) / 3)) {
        return undefined;
    }
    const bytes = Buffer.from(facts.pairBytes, "base64");
    if (bytes.length !== facts.count * 32 ||
        bytes.toString("base64") !== facts.pairBytes ||
        createHash("sha256").update(bytes).digest("hex") !== facts.pairDigest) {
        return undefined;
    }
    const positives = new Set();
    for (let off = 0; off < bytes.length; off += 32) {
        positives.add(bytes.toString("hex", off, off + 32));
    }
    if (positives.size !== facts.count) {
        return undefined;
    }
    const seen = new Set(), duplicate = new Set();
    for (const { sessionKey: key } of items) {
        if (key) {
            if (seen.has(key)) {
                duplicate.add(key);
            }
            seen.add(key);
        }
    }
    const found = new Set();
    for (const [index, { sessionKey: key, sessionId: id }] of items.entries()) {
        if (typeof key === "string" &&
            key &&
            typeof id === "string" &&
            id &&
            !duplicate.has(key) &&
            Buffer.byteLength(key) <= 4096 &&
            Buffer.byteLength(id) <= 4096 &&
            positives.has(pairHash(key, id).toString("hex"))) {
            found.add(index);
        }
    }
    return found.size > 0 ? found : undefined;
}

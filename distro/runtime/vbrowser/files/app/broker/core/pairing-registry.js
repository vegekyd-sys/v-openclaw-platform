import crypto from "node:crypto";

function hashToken(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}

export class PairingRegistry {
  constructor({ now = Date.now, randomToken = () => crypto.randomBytes(32).toString("hex") } = {}) {
    this.now = now;
    this.randomToken = randomToken;
    this.records = new Map();
  }

  // `requesterLabel` is the display name of the person who asked for the code
  // (already cleaned by the caller). The confirm view shows "paired for <label>"
  // so a forwarded link reads as someone else's.
  issue({ ownerUserId, expiresInMs = 10 * 60_000, requesterLabel = null }) {
    if (typeof ownerUserId !== "string" || !ownerUserId.trim()) {
      throw new TypeError("ownerUserId is required");
    }
    if (!Number.isFinite(expiresInMs) || expiresInMs <= 0) {
      throw new TypeError("expiresInMs must be positive");
    }
    const token = this.randomToken();
    const tokenHash = hashToken(token);
    this.records.set(tokenHash, {
      tokenHash,
      ownerUserId: ownerUserId.trim(),
      ...(typeof requesterLabel === "string" && requesterLabel ? { requesterLabel } : {}),
      expiresAt: this.now() + expiresInMs,
      createdAt: this.now(),
    });
    return { token, expiresAt: this.now() + expiresInMs };
  }

  /**
   * Who a still-valid code was issued to, without using it up. The Broker
   * checks the device can be admitted first and only then consumes the code,
   * so a rejected hello (device limit, no free slot) leaves the code usable.
   */
  lookup(token) {
    const record = this.records.get(hashToken(token));
    if (!record || record.expiresAt <= this.now()) {
      return null;
    }
    return { ownerUserId: record.ownerUserId, requesterLabel: record.requesterLabel ?? null };
  }

  consume(token) {
    const tokenHash = hashToken(token);
    const record = this.records.get(tokenHash);
    if (!record) {
      return null;
    }
    this.records.delete(tokenHash);
    if (record.expiresAt <= this.now()) {
      return null;
    }
    return { ownerUserId: record.ownerUserId, requesterLabel: record.requesterLabel ?? null };
  }

  /** Fill in the requester's display name later (e.g. from a directory lookup). */
  setRequesterLabel(token, requesterLabel) {
    const record = this.records.get(hashToken(token));
    if (!record || typeof requesterLabel !== "string" || !requesterLabel || record.requesterLabel) {
      return false;
    }
    record.requesterLabel = requesterLabel;
    return true;
  }

  /**
   * Read-only lookup by the code's SHA-256 (what the extension sends before the
   * user confirms). Consumes nothing; the hash cannot be used to pair.
   */
  peek(tokenHash) {
    if (typeof tokenHash !== "string" || !/^[0-9a-f]{64}$/.test(tokenHash)) {
      return null;
    }
    const record = this.records.get(tokenHash);
    if (!record || record.expiresAt <= this.now()) {
      return null;
    }
    return { requesterLabel: record.requesterLabel ?? null, expiresAt: record.expiresAt };
  }

  exportRecords() {
    return [...this.records.values()].map((record) => ({ ...record }));
  }

  importRecords(records) {
    this.records.clear();
    for (const record of records ?? []) {
      if (
        typeof record?.tokenHash === "string" &&
        typeof record?.ownerUserId === "string" &&
        Number.isFinite(record?.expiresAt)
      ) {
        this.records.set(record.tokenHash, { ...record });
      }
    }
  }
}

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

  issue({ ownerUserId, expiresInMs = 10 * 60_000 }) {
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
      expiresAt: this.now() + expiresInMs,
      createdAt: this.now(),
    });
    return { token, expiresAt: this.now() + expiresInMs };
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
    return { ownerUserId: record.ownerUserId };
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

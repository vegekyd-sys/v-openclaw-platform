import crypto from "node:crypto";

function hashToken(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}

export class DeviceCredentialRegistry {
  constructor({ randomToken = () => crypto.randomBytes(32).toString("hex") } = {}) {
    this.randomToken = randomToken;
    this.records = new Map();
  }

  issue({ ownerUserId, deviceId }) {
    if (![ownerUserId, deviceId].every((value) => typeof value === "string" && value)) {
      throw new TypeError("ownerUserId and deviceId are required");
    }
    const token = this.randomToken();
    this.records.set(deviceId, {
      ownerUserId,
      deviceId,
      tokenHash: hashToken(token),
      createdAt: Date.now(),
    });
    return { token, deviceId, ownerUserId };
  }

  authenticate({ token, deviceId }) {
    const record = this.records.get(deviceId);
    if (!record) {
      return null;
    }
    const expected = Buffer.from(record.tokenHash, "hex");
    const actual = Buffer.from(hashToken(token), "hex");
    if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
      return null;
    }
    return { ownerUserId: record.ownerUserId, deviceId: record.deviceId };
  }

  revoke({ ownerUserId, deviceId }) {
    const record = this.records.get(deviceId);
    if (!record || record.ownerUserId !== ownerUserId) {
      return false;
    }
    this.records.delete(deviceId);
    return true;
  }

  exportRecords() {
    return [...this.records.values()].map((record) => ({ ...record }));
  }

  importRecords(records) {
    this.records.clear();
    for (const record of records ?? []) {
      if (
        typeof record?.ownerUserId === "string" &&
        typeof record?.deviceId === "string" &&
        typeof record?.tokenHash === "string"
      ) {
        this.records.set(record.deviceId, { ...record });
      }
    }
  }
}

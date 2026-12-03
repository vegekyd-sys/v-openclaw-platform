import crypto from "node:crypto";

const DEFAULT_LEASE_TTL_MS = 5 * 60_000;
const MAX_LEASE_TTL_MS = 15 * 60_000;
const MAX_ID_LENGTH = 160;
const MAX_LABEL_LENGTH = 120;
// Several people share one deployment's browser profile slots (16 by default).
// These per-person limits keep one person from taking every slot.
export const DEFAULT_MAX_DEVICES_PER_OWNER = 4;
export const DEFAULT_MAX_LEASES_PER_ACTOR = 4;

function isIdentifier(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_ID_LENGTH &&
    /^[A-Za-z0-9][A-Za-z0-9_.:@/-]*$/.test(value)
  );
}

export class RegistryError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "RegistryError";
    this.code = code;
  }
}

/** A user-readable task name for a Chrome tab group: one line, no control characters, ≤ 24 chars. */
export function normalizeGroupTitle(value) {
  if (typeof value !== "string") return null;
  const title = [...value.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/gu, " ").replace(/\s+/gu, " ").trim()].slice(0, 24).join("").trim();
  return title || null;
}

function defaultId(prefix) {
  return `${prefix}_${crypto.randomUUID()}`;
}

function publicDevice(device, access) {
  return {
    deviceId: device.deviceId,
    label: device.label,
    consentScope: device.consentScope,
    online: device.online,
    profile: device.profile,
    lastSeenAt: device.lastSeenAt,
    access,
  };
}

export class DeviceRegistry {
  constructor({
    slots,
    now = Date.now,
    id = defaultId,
    maxDevicesPerOwner = DEFAULT_MAX_DEVICES_PER_OWNER,
    maxLeasesPerActor = DEFAULT_MAX_LEASES_PER_ACTOR,
  } = {}) {
    if (!Array.isArray(slots) || slots.length === 0) {
      throw new TypeError("at least one browser profile slot is required");
    }
    for (const [name, value] of [["maxDevicesPerOwner", maxDevicesPerOwner], ["maxLeasesPerActor", maxLeasesPerActor]]) {
      if (!Number.isInteger(value) || value < 1) {
        throw new TypeError(`${name} must be a positive integer`);
      }
    }
    this.maxDevicesPerOwner = maxDevicesPerOwner;
    this.maxLeasesPerActor = maxLeasesPerActor;
    this.slots = [...new Set(slots)];
    this.now = now;
    this.id = id;
    this.devices = new Map();
    this.grants = new Map();
    this.leases = new Map();
    this.fencingTokens = new Map();
  }

  connectDevice({ ownerUserId, deviceId, connectionId, label, consentScope, ownerLabel }) {
    if (![ownerUserId, deviceId, connectionId].every(isIdentifier)) {
      throw new RegistryError("invalid_device", "ownerUserId, deviceId, and connectionId are required");
    }
    const existing = this.devices.get(deviceId);
    if (existing && existing.ownerUserId !== ownerUserId) {
      throw new RegistryError("device_owner_mismatch", "device is registered to another owner");
    }
    if (!existing) {
      const owned = [...this.devices.values()].filter((candidate) => candidate.ownerUserId === ownerUserId).length;
      if (owned >= this.maxDevicesPerOwner) {
        throw new RegistryError("owner_device_limit", "device limit reached for this person");
      }
    }
    const usedProfiles = new Set(
      [...this.devices.values()]
        .filter((candidate) => candidate.deviceId !== deviceId)
        .map((candidate) => candidate.profile),
    );
    const profile = existing?.profile ?? this.slots.find((slot) => !usedProfiles.has(slot));
    if (!profile) {
      throw new RegistryError("capacity_exhausted", "no browser profile slot is available");
    }
    const device = {
      ownerUserId,
      deviceId,
      connectionId,
      label:
        typeof label === "string" && label.trim()
          ? label.trim().slice(0, MAX_LABEL_LENGTH)
          : "Chrome",
      consentScope: consentScope === "browser" ? "browser" : "tabs",
      profile,
      online: true,
      lastSeenAt: this.now(),
      ownerLabel:
        typeof ownerLabel === "string" && ownerLabel ? ownerLabel.slice(0, 40) : existing?.ownerLabel ?? null,
    };
    this.devices.set(deviceId, device);
    return publicDevice(device, "owner");
  }

  /**
   * Can `deviceId` be admitted for `ownerUserId` with a fresh pairing code?
   * Changes nothing. Returns the devices that have to go first: when the
   * person is at their device limit, their longest-offline devices make room
   * (every Chrome reinstall gets a new deviceId, so stale entries pile up).
   * Online devices are never chosen. Throws the RegistryError that admitting
   * would throw, so the caller can reject before it consumes the code.
   */
  planEnrollment({ ownerUserId, deviceId }) {
    if (![ownerUserId, deviceId].every(isIdentifier)) {
      throw new RegistryError("invalid_device", "ownerUserId and deviceId are required");
    }
    const existing = this.devices.get(deviceId);
    if (existing && existing.ownerUserId === ownerUserId) {
      return { evictDeviceIds: [] };
    }
    const owned = [...this.devices.values()].filter((candidate) => candidate.ownerUserId === ownerUserId);
    const excess = owned.length - this.maxDevicesPerOwner + 1;
    const evict = [];
    if (excess > 0) {
      const offline = owned
        .filter((candidate) => !candidate.online && candidate.deviceId !== deviceId)
        .sort((a, b) => a.lastSeenAt - b.lastSeenAt);
      if (offline.length < excess) {
        throw new RegistryError("owner_device_limit", "device limit reached for this person");
      }
      evict.push(...offline.slice(0, excess));
    }
    if (!existing) {
      const leaving = new Set(evict.map((candidate) => candidate.deviceId));
      const usedProfiles = new Set(
        [...this.devices.values()]
          .filter((candidate) => !leaving.has(candidate.deviceId))
          .map((candidate) => candidate.profile),
      );
      if (!this.slots.some((slot) => !usedProfiles.has(slot))) {
        throw new RegistryError("capacity_exhausted", "no browser profile slot is available");
      }
    }
    return { evictDeviceIds: evict.map((candidate) => candidate.deviceId) };
  }

  /** A device's owner and last-seen time, for audit records. */
  describeDevice(deviceId) {
    const device = this.devices.get(deviceId);
    return device
      ? { ownerUserId: device.ownerUserId, online: device.online, lastSeenAt: device.lastSeenAt, label: device.label }
      : null;
  }

  /** Records a display name for a device paired before one was known. */
  setOwnerLabel(deviceId, ownerUserId, ownerLabel) {
    const device = this.devices.get(deviceId);
    if (!device || device.ownerUserId !== ownerUserId || device.ownerLabel || typeof ownerLabel !== "string" || !ownerLabel) {
      return false;
    }
    device.ownerLabel = ownerLabel.slice(0, 40);
    return true;
  }

  /** The display name recorded when the device was paired (for `ready.pairedFor`). */
  ownerLabelFor(deviceId) {
    return this.devices.get(deviceId)?.ownerLabel ?? null;
  }

  disconnectDevice({ deviceId, connectionId }) {
    const device = this.devices.get(deviceId);
    if (!device || device.connectionId !== connectionId) {
      return false;
    }
    device.online = false;
    device.connectionId = null;
    device.lastSeenAt = this.now();
    for (const lease of this.activeLeasesForDevice(deviceId)) {
      this.leases.delete(lease.leaseId);
    }
    return true;
  }

  grantAccess({ ownerUserId, granteeUserId, deviceId, expiresAt }) {
    const device = this.devices.get(deviceId);
    if (!device || device.ownerUserId !== ownerUserId) {
      throw new RegistryError("access_denied", "only the device owner can grant access");
    }
    if (!isIdentifier(granteeUserId) || !Number.isFinite(expiresAt)) {
      throw new RegistryError("invalid_grant", "granteeUserId and expiresAt are required");
    }
    if (expiresAt <= this.now()) {
      throw new RegistryError("invalid_grant", "grant expiry must be in the future");
    }
    const grantId = this.id("grant");
    this.grants.set(grantId, { grantId, ownerUserId, granteeUserId, deviceId, expiresAt });
    return { grantId, deviceId, granteeUserId, expiresAt };
  }

  revokeGrant({ ownerUserId, grantId }) {
    const grant = this.grants.get(grantId);
    if (!grant || grant.ownerUserId !== ownerUserId) {
      return false;
    }
    this.grants.delete(grantId);
    for (const lease of this.activeLeasesForDevice(grant.deviceId)) {
      if (lease.actorUserId === grant.granteeUserId) {
        this.leases.delete(lease.leaseId);
      }
    }
    return true;
  }

  getGrant(grantId) {
    const grant = this.grants.get(grantId);
    return grant ? { ...grant } : null;
  }

  removeDevice({ ownerUserId, deviceId }) {
    const device = this.devices.get(deviceId);
    if (!device) {
      return false;
    }
    if (device.ownerUserId !== ownerUserId) {
      throw new RegistryError("access_denied", "only the owner can revoke this device");
    }
    this.devices.delete(deviceId);
    for (const [grantId, grant] of this.grants) {
      if (grant.deviceId === deviceId) {
        this.grants.delete(grantId);
      }
    }
    for (const lease of this.activeLeasesForDevice(deviceId)) {
      this.leases.delete(lease.leaseId);
    }
    this.fencingTokens.delete(deviceId);
    return true;
  }

  transferDeviceOwnership({ deviceId, ownerUserId }) {
    if (![deviceId, ownerUserId].every(isIdentifier)) {
      throw new RegistryError("invalid_device", "ownerUserId and deviceId are required");
    }
    const device = this.devices.get(deviceId);
    if (!device || device.ownerUserId === ownerUserId) {
      return {
        transferred: false,
        previousOwnerUserId: device?.ownerUserId ?? null,
      };
    }
    const owned = [...this.devices.values()].filter((candidate) => candidate.ownerUserId === ownerUserId).length;
    if (owned >= this.maxDevicesPerOwner) {
      throw new RegistryError("owner_device_limit", "device limit reached for this person");
    }
    const previousOwnerUserId = device.ownerUserId;
    for (const [grantId, grant] of this.grants) {
      if (grant.deviceId === deviceId) {
        this.grants.delete(grantId);
      }
    }
    for (const lease of this.activeLeasesForDevice(deviceId)) {
      this.leases.delete(lease.leaseId);
    }
    this.fencingTokens.delete(deviceId);
    device.ownerUserId = ownerUserId;
    device.ownerLabel = null;
    device.connectionId = null;
    device.online = false;
    device.lastSeenAt = this.now();
    return { transferred: true, previousOwnerUserId };
  }

  accessFor(actorUserId, device) {
    if (device.ownerUserId === actorUserId) {
      return "owner";
    }
    for (const grant of this.grants.values()) {
      if (
        grant.deviceId === device.deviceId &&
        grant.granteeUserId === actorUserId &&
        grant.expiresAt > this.now()
      ) {
        return "granted";
      }
    }
    return null;
  }

  accessExpiresAt(actorUserId, device) {
    if (device.ownerUserId === actorUserId) {
      return Number.POSITIVE_INFINITY;
    }
    let expiresAt = 0;
    for (const grant of this.grants.values()) {
      if (
        grant.deviceId === device.deviceId &&
        grant.granteeUserId === actorUserId &&
        grant.expiresAt > this.now()
      ) {
        expiresAt = Math.max(expiresAt, grant.expiresAt);
      }
    }
    return expiresAt;
  }

  listDevices({ actorUserId }) {
    this.pruneExpired();
    const result = [];
    for (const device of this.devices.values()) {
      const access = this.accessFor(actorUserId, device);
      if (access) {
        result.push(publicDevice(device, access));
      }
    }
    return result.sort((a, b) => a.label.localeCompare(b.label));
  }

  acquireLease({ actorUserId, deviceId, taskId, tabId, groupTitle, ttlMs = DEFAULT_LEASE_TTL_MS }) {
    this.pruneExpired();
    if (!isIdentifier(actorUserId) || !isIdentifier(deviceId) || !isIdentifier(taskId)) {
      throw new RegistryError("invalid_lease", "actorUserId, deviceId, and taskId are required");
    }
    const device = this.devices.get(deviceId);
    const accessExpiresAt = device ? this.accessExpiresAt(actorUserId, device) : 0;
    if (!device || accessExpiresAt <= this.now()) {
      throw new RegistryError("access_denied", "actor cannot access this device");
    }
    if (!device.online) {
      throw new RegistryError("device_offline", "device is offline");
    }
    // One Chrome serves several Sessions at once, each on its own tab: a lease
    // is exclusive per tab, and each lease drives its own browser profile slot
    // (its own relay and Playwright connection). The first lease keeps the
    // device's own slot; concurrent ones borrow a slot no device owns.
    const leases = this.activeLeasesForDevice(deviceId);
    if (Number.isInteger(tabId) && leases.some((lease) => lease.tabId === tabId)) {
      throw new RegistryError("tab_busy", "this browser tab is already controlled by another Session");
    }
    // Fair share: one person's Sessions may hold at most maxLeasesPerActor tabs
    // at once across every device they can reach, so spare slots stay
    // available to other people. Each device's own first lease always has the
    // device's own slot.
    const actorLeases = [...this.leases.values()].filter(
      (lease) => lease.actorUserId === actorUserId && lease.expiresAt > this.now(),
    ).length;
    if (actorLeases >= this.maxLeasesPerActor) {
      throw new RegistryError(
        "actor_lease_limit",
        `this person already controls ${actorLeases} browser tabs; release one before taking another`,
      );
    }
    const profile = this.leaseProfileFor(device);
    if (!profile) {
      throw new RegistryError("device_busy", "every browser profile slot is in use; try again when another Session releases its tab");
    }
    const boundedTtl = Math.min(Math.max(1_000, ttlMs), MAX_LEASE_TTL_MS);
    const fencingToken = (this.fencingTokens.get(deviceId) ?? 0) + 1;
    this.fencingTokens.set(deviceId, fencingToken);
    const lease = {
      leaseId: this.id("lease"),
      actorUserId,
      deviceId,
      taskId,
      profile,
      ...(Number.isInteger(tabId) ? { tabId } : {}),
      ...(normalizeGroupTitle(groupTitle) ? { groupTitle: normalizeGroupTitle(groupTitle) } : {}),
      fencingToken,
      createdAt: this.now(),
      expiresAt: Math.min(this.now() + boundedTtl, accessExpiresAt),
    };
    this.leases.set(lease.leaseId, lease);
    return { ...lease };
  }

  renewLease({ actorUserId, leaseId, fencingToken, groupTitle, ttlMs = DEFAULT_LEASE_TTL_MS }) {
    this.pruneExpired();
    const lease = this.leases.get(leaseId);
    if (!lease) {
      throw new RegistryError("lease_not_found", "control lease is no longer active");
    }
    if (lease.actorUserId !== actorUserId) {
      throw new RegistryError("access_denied", "actor cannot renew this lease");
    }
    if (lease.fencingToken !== fencingToken) {
      throw new RegistryError("stale_fencing_token", "control lease fencing token is stale");
    }
    const device = this.devices.get(lease.deviceId);
    const accessExpiresAt = device ? this.accessExpiresAt(actorUserId, device) : 0;
    if (!device || !device.online || accessExpiresAt <= this.now()) {
      this.leases.delete(leaseId);
      throw new RegistryError("lease_not_found", "device access is no longer active");
    }
    const boundedTtl = Math.min(Math.max(1_000, ttlMs), MAX_LEASE_TTL_MS);
    lease.expiresAt = Math.min(this.now() + boundedTtl, accessExpiresAt);
    if (normalizeGroupTitle(groupTitle)) lease.groupTitle = normalizeGroupTitle(groupTitle);
    return { ...lease };
  }

  releaseLease({ actorUserId, leaseId }) {
    const lease = this.leases.get(leaseId);
    if (!lease) {
      return false;
    }
    const device = this.devices.get(lease.deviceId);
    if (lease.actorUserId !== actorUserId && device?.ownerUserId !== actorUserId) {
      throw new RegistryError("access_denied", "actor cannot release this lease");
    }
    this.leases.delete(leaseId);
    return true;
  }

  assertLease({ leaseId, fencingToken }) {
    this.pruneExpired();
    const lease = this.leases.get(leaseId);
    if (!lease) {
      throw new RegistryError("lease_not_found", "control lease is no longer active");
    }
    if (lease.fencingToken !== fencingToken) {
      throw new RegistryError("stale_fencing_token", "control lease fencing token is stale");
    }
    return { ...lease };
  }

  getLease(leaseId) {
    this.pruneExpired();
    const lease = this.leases.get(leaseId);
    return lease ? { ...lease } : null;
  }

  invalidateLease(leaseId) {
    const lease = this.leases.get(leaseId);
    if (!lease) {
      return null;
    }
    this.leases.delete(leaseId);
    return { ...lease };
  }

  activeLeaseForDevice(deviceId) {
    return this.activeLeasesForDevice(deviceId)[0] ?? null;
  }

  activeLeasesForDevice(deviceId) {
    return [...this.leases.values()].filter(
      (lease) => lease.deviceId === deviceId && lease.expiresAt > this.now(),
    );
  }

  leaseProfileFor(device) {
    const leased = new Set(
      [...this.leases.values()].filter((lease) => lease.expiresAt > this.now()).map((lease) => lease.profile),
    );
    if (!leased.has(device.profile)) {
      return device.profile;
    }
    const owned = new Set([...this.devices.values()].map((candidate) => candidate.profile));
    return this.slots.find((slot) => !owned.has(slot) && !leased.has(slot)) ?? null;
  }

  pruneExpired() {
    const expiredAccess = [];
    for (const [grantId, grant] of this.grants) {
      if (grant.expiresAt <= this.now()) {
        expiredAccess.push({ deviceId: grant.deviceId, actorUserId: grant.granteeUserId });
        this.grants.delete(grantId);
      }
    }
    for (const [leaseId, lease] of this.leases) {
      if (
        lease.expiresAt <= this.now() ||
        expiredAccess.some(
          (access) => access.deviceId === lease.deviceId && access.actorUserId === lease.actorUserId,
        )
      ) {
        this.leases.delete(leaseId);
      }
    }
  }

  exportState() {
    this.pruneExpired();
    return {
      devices: [...this.devices.values()].map((device) => ({
        ownerUserId: device.ownerUserId,
        deviceId: device.deviceId,
        label: device.label,
        consentScope: device.consentScope,
        profile: device.profile,
        lastSeenAt: device.lastSeenAt,
        ...(device.ownerLabel ? { ownerLabel: device.ownerLabel } : {}),
      })),
      grants: [...this.grants.values()].map((grant) => ({ ...grant })),
      fencingTokens: [...this.fencingTokens.entries()],
    };
  }

  importState(state) {
    this.devices.clear();
    this.grants.clear();
    this.leases.clear();
    this.fencingTokens.clear();
    const usedProfiles = new Set();
    for (const device of state?.devices ?? []) {
      if (
        typeof device?.ownerUserId !== "string" ||
        typeof device?.deviceId !== "string" ||
        typeof device?.profile !== "string" ||
        !this.slots.includes(device.profile) ||
        usedProfiles.has(device.profile)
      ) {
        continue;
      }
      usedProfiles.add(device.profile);
      this.devices.set(device.deviceId, {
        ownerUserId: device.ownerUserId,
        deviceId: device.deviceId,
        connectionId: null,
        label: typeof device.label === "string" && device.label ? device.label : "Chrome",
        consentScope: device.consentScope === "browser" ? "browser" : "tabs",
        profile: device.profile,
        online: false,
        lastSeenAt: Number.isFinite(device.lastSeenAt) ? device.lastSeenAt : this.now(),
        ownerLabel: typeof device.ownerLabel === "string" && device.ownerLabel ? device.ownerLabel.slice(0, 40) : null,
      });
    }
    for (const grant of state?.grants ?? []) {
      if (
        typeof grant?.grantId === "string" &&
        typeof grant?.ownerUserId === "string" &&
        typeof grant?.granteeUserId === "string" &&
        typeof grant?.deviceId === "string" &&
        this.devices.get(grant.deviceId)?.ownerUserId === grant.ownerUserId &&
        Number.isFinite(grant.expiresAt) &&
        grant.expiresAt > this.now()
      ) {
        this.grants.set(grant.grantId, { ...grant });
      }
    }
    for (const entry of state?.fencingTokens ?? []) {
      if (Array.isArray(entry) && typeof entry[0] === "string" && Number.isInteger(entry[1])) {
        this.fencingTokens.set(entry[0], entry[1]);
      }
    }
  }
}

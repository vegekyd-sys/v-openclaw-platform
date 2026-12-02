import crypto from "node:crypto";

export function browserRouteInstruction(profile) {
  return (
    `This Session controls a V Browser device. Call browser again with profile "${profile}" ` +
    `and target "host", keeping your other parameters. To use V's own browser instead, ` +
    `call v_browser_release first.`
  );
}

function taskIdForSession(sessionKey) {
  const digest = crypto.createHash("sha256").update(sessionKey).digest("hex").slice(0, 24);
  return `agent-turn-${digest}`;
}

export class SessionLeaseManager {
  constructor({
    broker,
    profilePrefix = "vbrowser-",
    leaseTtlMs = 300_000,
    autoAcquireSingleDevice = false,
    logger = console,
    // Handed in so a hot-swapped implementation keeps the Sessions' leases.
    sessions = new Map(),
  }) {
    this.broker = broker;
    this.profilePrefix = profilePrefix;
    this.leaseTtlMs = leaseTtlMs;
    this.autoAcquireSingleDevice = autoAcquireSingleDevice;
    this.logger = logger;
    this.sessions = sessions;
  }

  get(sessionKey) {
    const lease = this.sessions.get(sessionKey);
    return lease ? { ...lease } : null;
  }

  async acquire({ sessionKey, actorUserId, deviceId, tabId, task, ttlMs = this.leaseTtlMs, signal }) {
    if (!sessionKey) {
      throw new Error("V Browser requires a runtime Session identity");
    }
    const current = this.sessions.get(sessionKey);
    if (current) {
      if (
        current.deviceId === deviceId &&
        current.actorUserId === actorUserId &&
        (!Number.isInteger(tabId) || current.tabId === tabId)
      ) {
        const renewed = await this.broker.renewLease({
          actorUserId,
          leaseId: current.leaseId,
          fencingToken: current.fencingToken,
          ttlMs,
          groupTitle: task,
          signal,
        });
        const next = { ...current, ...renewed };
        this.sessions.set(sessionKey, next);
        return { ...next };
      }
      await this.releaseSession(sessionKey);
    }
    const lease = await this.broker.acquireLease({
      actorUserId,
      deviceId,
      taskId: taskIdForSession(sessionKey),
      tabId,
      ttlMs,
      groupTitle: task,
      signal,
    });
    const bound = { ...lease, actorUserId, deviceId, ttlMs };
    this.sessions.set(sessionKey, bound);
    return { ...bound };
  }

  async beforeToolCall(event, context) {
    if (event.toolName !== "browser") {
      return undefined;
    }
    const params = event.params && typeof event.params === "object" ? event.params : {};
    const requestedProfile = typeof params.profile === "string" ? params.profile : null;
    const sessionKey = context.sessionKey;
    let lease = sessionKey ? this.sessions.get(sessionKey) : null;

    if (
      !lease &&
      this.autoAcquireSingleDevice &&
      sessionKey &&
      context.trustedActorUserId &&
      (!requestedProfile || requestedProfile.startsWith(this.profilePrefix))
    ) {
      let devices;
      try {
        const result = await this.broker.listDevices(context.trustedActorUserId);
        devices = Array.isArray(result.devices) ? result.devices : [];
      } catch (error) {
        return {
          block: true,
          blockReason: `V Browser device discovery failed: ${error.message}`,
        };
      }
      const online = devices.filter(
        (device) =>
          device?.online === true &&
          (!requestedProfile || device.profile === requestedProfile),
      );
      if (online.length === 1) {
        try {
          lease = await this.acquire({
            sessionKey,
            actorUserId: context.trustedActorUserId,
            deviceId: online[0].deviceId,
            ttlMs: this.leaseTtlMs,
          });
        } catch (error) {
          return {
            block: true,
            blockReason: `V Browser auto-acquire failed: ${error.message}`,
          };
        }
      } else if (online.length > 1) {
        return {
          block: true,
          blockReason:
            "Multiple V Browser devices are online. Use v_browser_devices and v_browser_acquire to choose one.",
        };
      } else if (devices.length > 0 || requestedProfile?.startsWith(this.profilePrefix)) {
        return {
          block: true,
          blockReason: "No matching V Browser device is online for this user.",
        };
      }
    }

    // A group Session is shared by everyone in the chat. A lease belongs to the
    // person whose request acquired it: another sender's turn never drives it.
    if (lease && context.trustedActorUserId && lease.actorUserId !== context.trustedActorUserId) {
      return {
        block: true,
        blockReason:
          "This Session's V Browser tab belongs to another person's request. Use v_browser_devices and v_browser_acquire for the current sender's own browser.",
      };
    }

    if (!lease) {
      if (requestedProfile?.startsWith(this.profilePrefix)) {
        return {
          block: true,
          blockReason: "V Browser profile requires a lease bound to this Session.",
        };
      }
      return undefined;
    }
    if (requestedProfile?.startsWith(this.profilePrefix) && requestedProfile !== lease.profile) {
      return {
        block: true,
        blockReason: "Browser profile does not match this Session's V Browser lease.",
      };
    }
    try {
      const renewed = await this.broker.renewLease({
        actorUserId: lease.actorUserId,
        leaseId: lease.leaseId,
        fencingToken: lease.fencingToken,
        ttlMs: lease.ttlMs,
      });
      this.sessions.set(sessionKey, { ...lease, ...renewed });
    } catch (error) {
      this.sessions.delete(sessionKey);
      try {
        await this.broker.releaseLease({
          actorUserId: lease.actorUserId,
          leaseId: lease.leaseId,
        });
      } catch {
        // The Broker lease may already be gone; its TTL remains the final fail-closed boundary.
      }
      return {
        block: true,
        blockReason: `V Browser lease is no longer active: ${error.message}`,
      };
    }
    // Route by asking for explicit parameters, never by rewriting them. The Codex
    // harness relays before_tool_call through its PreToolUse hook and refuses any
    // call whose parameters a plugin changed, so a rewrite works only on some
    // runtimes. Explicit parameters behave the same on every harness.
    if (requestedProfile === lease.profile && params.target === "host") {
      return undefined;
    }
    return {
      block: true,
      blockReason: browserRouteInstruction(lease.profile),
    };
  }

  async releaseSession(sessionKey) {
    const lease = this.sessions.get(sessionKey);
    if (!lease) {
      return false;
    }
    this.sessions.delete(sessionKey);
    try {
      await this.broker.releaseLease({
        actorUserId: lease.actorUserId,
        leaseId: lease.leaseId,
      });
      return true;
    } catch (error) {
      if (error.code !== "lease_not_found" && error.status !== 404 && error.status !== 410) {
        this.logger.warn?.(`V Browser lease release failed: ${error.message}`);
      }
      return false;
    }
  }

  async releaseAll() {
    await Promise.all([...this.sessions.keys()].map((sessionKey) => this.releaseSession(sessionKey)));
  }
}

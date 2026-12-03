import fs from "node:fs";

/**
 * The one-click pairing link: the product's fixed static pairing page with the
 * code in the URL fragment (browsers never send a fragment to the page's host).
 * Returns null unless the page is https.
 */
export function buildPairingLink(pairPageUrl, pairingString) {
  if (typeof pairPageUrl !== "string" || !/^https:\/\//i.test(pairPageUrl.trim()) || !pairingString) {
    return null;
  }
  const page = new URL(pairPageUrl.trim());
  page.hash = `pair=${encodeURIComponent(pairingString)}`;
  return page.href;
}

export class BrokerClient {
  constructor({ baseUrl, adminTokenFile }) {
    this.baseUrl = String(baseUrl ?? "http://127.0.0.1:23891").replace(/\/$/, "");
    this.adminTokenFile = adminTokenFile;
  }

  readToken() {
    if (!this.adminTokenFile) {
      throw new Error("V Browser Broker adminTokenFile is not configured");
    }
    return fs.readFileSync(this.adminTokenFile, "utf8").trim();
  }

  async request(path, { method = "GET", body, signal } = {}) {
    const response = await fetch(`${this.baseUrl}${path}`, {
      method,
      signal,
      headers: {
        authorization: `Bearer ${this.readToken()}`,
        ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    let value;
    try {
      value = await response.json();
    } catch {
      throw new Error(`V Browser Broker returned HTTP ${response.status}`);
    }
    if (!response.ok) {
      const error = new Error(value.message || value.error || `Broker HTTP ${response.status}`);
      error.code = value.error;
      error.status = response.status;
      throw error;
    }
    return value;
  }

  listDevices(actorUserId, signal) {
    return this.request(`/v1/devices?actorUserId=${encodeURIComponent(actorUserId)}`, { signal });
  }

  listTabs({ actorUserId, deviceId, signal }) {
    return this.request(
      `/v1/devices/${encodeURIComponent(deviceId)}/tabs?actorUserId=${encodeURIComponent(actorUserId)}`,
      { signal },
    );
  }

  issuePairing({ ownerUserId, expiresInMs, requesterLabel, signal }) {
    return this.request("/v1/pairings", {
      method: "POST",
      signal,
      body: { ownerUserId, expiresInMs, ...(requesterLabel ? { requesterLabel } : {}) },
    });
  }

  revokeDevice({ ownerUserId, deviceId, signal }) {
    return this.request(`/v1/devices/${encodeURIComponent(deviceId)}`, {
      method: "DELETE",
      signal,
      body: { ownerUserId },
    });
  }

  acquireLease({ actorUserId, deviceId, taskId, tabId, ttlMs, groupTitle, signal }) {
    return this.request("/v1/leases", {
      method: "POST",
      signal,
      body: { actorUserId, deviceId, taskId, tabId, ttlMs, ...(groupTitle ? { groupTitle } : {}) },
    });
  }

  renewLease({ actorUserId, leaseId, fencingToken, ttlMs, groupTitle, signal }) {
    return this.request(`/v1/leases/${encodeURIComponent(leaseId)}/renew`, {
      method: "POST",
      signal,
      body: { actorUserId, fencingToken, ttlMs, ...(groupTitle ? { groupTitle } : {}) },
    });
  }

  releaseLease({ actorUserId, leaseId, signal }) {
    return this.request(`/v1/leases/${encodeURIComponent(leaseId)}`, {
      method: "DELETE",
      signal,
      body: { actorUserId },
    });
  }
}

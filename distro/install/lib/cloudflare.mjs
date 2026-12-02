// A Cloudflare tunnel for this machine's public links, made with a customer's scoped API token
// (RUNBOOK, V Browser: plan A2). Used only when the customer gives an API token instead of a ready
// tunnel token. It never prints or returns a secret: the tunnel token goes straight into
// /etc/v/secrets.env as CLOUDFLARE_TUNNEL_TOKEN.
//
// Token permissions it needs: Account > Cloudflare Tunnel > Edit, Zone > DNS > Edit (that zone only).
// What it does, idempotently:
//   1. finds or creates a remotely managed tunnel named v-distro-<hostname>;
//   2. sets that tunnel's ingress: <hostname>/v-browser -> http://127.0.0.1:23890, and
//      <hostname>/desktop-handoff -> http://127.0.0.1:23950 when the desktop is on,
//      <hostname>/v-node (the node WebSocket) and /v-node/j/<code> (one-time join links) -> the Gateway,
//      as V's Gateway is reachable for the owner's other computers; anything else 404;
//   3. points <hostname> at the tunnel (proxied CNAME <id>.cfargotunnel.com). A record of that name
//      that points elsewhere (say the customer's website) is never replaced unless asked to;
//   4. returns the tunnel token for the caller to store.

import crypto from 'node:crypto';

const API = 'https://api.cloudflare.com/client/v4';

export const tunnelName = (hostname) => `v-distro-${hostname}`;

/** Only the node WebSocket and one-time join links reach the Gateway: not its Control UI or HTTP APIs. */
export const NODES_INGRESS_PATH = '^/v-node(?:/j/[A-Za-z0-9_-]{22})?$';

export function ingressRules(hostname, { desktop = false, gatewayPort = 18789 } = {}) {
  return [
    { hostname, path: '^/v-browser(?:/.*)?$', service: 'http://127.0.0.1:23890' },
    ...(desktop ? [{ hostname, path: '^/desktop-handoff(?:/.*)?$', service: 'http://127.0.0.1:23950' }] : []),
    { hostname, path: NODES_INGRESS_PATH, service: `http://127.0.0.1:${Number(gatewayPort)}` },
    { service: 'http_status:404' },
  ];
}

export function hostnameOf(origin) {
  if (!/^https:\/\/[^\s/]+$/.test(origin ?? '')) throw new Error('V_PUBLIC_ORIGIN must be https://<hostname> (no path) for a Cloudflare tunnel');
  const u = new URL(origin);
  if (u.port) throw new Error('V_PUBLIC_ORIGIN must not carry a port for a Cloudflare tunnel');
  return u.hostname;
}

/** Zone candidates for a hostname, longest first: a.b.example.com -> a.b.example.com, b.example.com, example.com. */
export function zoneCandidates(hostname) {
  const parts = hostname.split('.');
  const out = [];
  for (let i = 0; i <= parts.length - 2; i += 1) out.push(parts.slice(i).join('.'));
  return out;
}

export async function setupTunnel({ token, accountId, hostname, desktop = false, gatewayPort = 18789, replaceDns = false, fetchImpl = fetch, log = () => {} }) {
  if (!token) throw new Error('CLOUDFLARE_API_TOKEN is missing');
  if (!/^[0-9a-f]{32}$/.test(accountId ?? '')) throw new Error('CLOUDFLARE_ACCOUNT_ID must be the 32-character account id');
  const call = async (method, path, body) => {
    const r = await fetchImpl(`${API}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body == null ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
    });
    let data = {};
    try { data = await r.json(); } catch { /* not JSON */ }
    if (!r.ok || data.success === false) {
      const why = (data.errors ?? []).map((e) => `${e.code}: ${e.message}`).join('; ') || `HTTP ${r.status}`;
      throw new Error(`Cloudflare ${method} ${path.replace(/\?.*$/, '')} failed: ${why}${r.status === 403 ? ' (the API token lacks a permission; see RUNBOOK, V Browser)' : ''}`);
    }
    return data.result;
  };
  const name = tunnelName(hostname);
  const found = await call('GET', `/accounts/${accountId}/cfd_tunnel?name=${encodeURIComponent(name)}&is_deleted=false`);
  let tunnel = Array.isArray(found) ? found.find((t) => t.name === name) : null;
  const created = !tunnel;
  if (!tunnel) {
    tunnel = await call('POST', `/accounts/${accountId}/cfd_tunnel`, { name, config_src: 'cloudflare', tunnel_secret: crypto.randomBytes(32).toString('base64') });
    log(`created tunnel ${name} (${tunnel.id})`);
  }
  await call('PUT', `/accounts/${accountId}/cfd_tunnel/${tunnel.id}/configurations`, { config: { ingress: ingressRules(hostname, { desktop, gatewayPort }) } });

  let zone = null;
  for (const candidate of zoneCandidates(hostname)) {
    const zones = await call('GET', `/zones?name=${encodeURIComponent(candidate)}`);
    if (Array.isArray(zones) && zones.length) { zone = zones[0]; break; }
  }
  if (!zone) throw new Error(`no Cloudflare zone for ${hostname} under this token (Zone > DNS > Edit on the customer's zone)`);
  const target = `${tunnel.id}.cfargotunnel.com`;
  const records = (await call('GET', `/zones/${zone.id}/dns_records?name=${encodeURIComponent(hostname)}`)) ?? [];
  const ours = records.find((r) => r.type === 'CNAME' && r.content === target);
  let dns;
  if (ours) {
    if (!ours.proxied) await call('PATCH', `/zones/${zone.id}/dns_records/${ours.id}`, { proxied: true });
    dns = 'kept';
  } else if (records.length && !replaceDns) {
    throw new Error(`${hostname} already has DNS records (${records.map((r) => r.type).join(', ')}) pointing elsewhere; use another hostname, or pass --replace-dns after the customer agrees`);
  } else {
    for (const r of records) await call('DELETE', `/zones/${zone.id}/dns_records/${r.id}`);
    await call('POST', `/zones/${zone.id}/dns_records`, { type: 'CNAME', name: hostname, content: target, proxied: true, comment: 'v-distro: public links of this machine (Cloudflare tunnel)' });
    dns = records.length ? 'replaced' : 'created';
  }
  const tunnelToken = await call('GET', `/accounts/${accountId}/cfd_tunnel/${tunnel.id}/token`);
  if (typeof tunnelToken !== 'string' || tunnelToken.length < 20) throw new Error('Cloudflare returned no tunnel token');
  return { tunnelId: tunnel.id, tunnelName: name, created, zone: zone.name, dns, ingress: ingressRules(hostname, { desktop, gatewayPort }).length - 1, tunnelToken };
}

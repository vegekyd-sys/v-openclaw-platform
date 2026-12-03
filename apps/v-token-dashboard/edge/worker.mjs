const assetPaths = new Set([
  "/",
  "/index.html",
  "/ui.js",
  "/public.js",
  "/style.css",
  "/v-brand.webp",
  "/brand.webp",
  "/brand.png",
  "/brand.jpg",
]);

// ACCESS_MODE=access (set by deploy.mjs): every request must carry a Cloudflare Access token for
// this application, checked here as well (signature, audience, issuer, expiry), so the page stays
// closed if the Access application is missing or misconfigured. Otherwise the page is public,
// as V's is (noindex either way).
let certs = { team: "", keys: [], until: 0 };

async function accessKeys(team) {
  if (certs.team !== team || Date.now() > certs.until) {
    const res = await fetch(`https://${team}/cdn-cgi/access/certs`);
    if (!res.ok) throw Error("Access certificates unavailable");
    certs = { team, keys: (await res.json()).keys || [], until: Date.now() + 3600000 };
  }
  return certs.keys;
}

const base64url = (text) =>
  Uint8Array.from(
    atob(text.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(text.length / 4) * 4, "=")),
    (c) => c.charCodeAt(0),
  );

export async function accessAllowed(request, env, now = Date.now() / 1000) {
  const team = env.ACCESS_TEAM_DOMAIN,
    aud = env.ACCESS_AUD;
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!team || !aud || !token) return false;
  try {
    const [head, body, signature] = token.split(".");
    const header = JSON.parse(new TextDecoder().decode(base64url(head)));
    const claims = JSON.parse(new TextDecoder().decode(base64url(body)));
    if (header.alg !== "RS256") return false;
    if (![claims.aud].flat().includes(aud)) return false;
    if (claims.iss !== `https://${team}`) return false;
    if (!(claims.exp > now) || (claims.nbf && claims.nbf > now + 60)) return false;
    const jwk = (await accessKeys(team)).find((key) => key.kid === header.kid);
    if (!jwk) return false;
    const key = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    return await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      base64url(signature),
      new TextEncoder().encode(head + "." + body),
    );
  } catch {
    return false;
  }
}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    const headers = new Headers({
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex, nofollow, noarchive",
      "Content-Security-Policy":
        "default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
      "Cache-Control": "no-store",
    });
    if (!["GET", "HEAD"].includes(request.method))
      return new Response(null, { status: 405, headers });
    if (env.ACCESS_MODE === "access" && !(await accessAllowed(request, env)))
      return new Response(null, { status: 403, headers });
    if (
      path === "/usage/home.gz" ||
      /^\/usage\/datasets\/[0-9]+-[0-9a-f]{16}\.gz$/.test(path)
    ) {
      const key = path.slice(1);
      const object =
        request.method === "HEAD"
          ? await env.USAGE.head(key)
          : await env.USAGE.get(key, { onlyIf: request.headers });
      if (!object) return new Response(null, { status: 404, headers });
      headers.set("Content-Type", "application/octet-stream");
      headers.set(
        "Cache-Control",
        path === "/usage/home.gz"
          ? "private, no-cache"
          : "private, max-age=86400, immutable",
      );
      headers.set("ETag", object.httpEtag);
      if (request.method === "GET" && !("body" in object))
        return new Response(null, { status: 304, headers });
      headers.set("Content-Length", String(object.size));
      return new Response(object.body || null, { headers });
    }
    if (path === "/favicon.ico")
      return new Response(null, { status: 204, headers });
    if (!assetPaths.has(path))
      return new Response(null, { status: 404, headers });
    const asset = await env.ASSETS.fetch(request);
    const response = new Response(asset.body, asset);
    for (const [name, value] of headers) response.headers.set(name, value);
    response.headers.set("Cache-Control", "no-cache");
    return response;
  },
};

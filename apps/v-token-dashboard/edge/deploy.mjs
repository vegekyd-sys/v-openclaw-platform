// Deploy the published page for a local-mode install: its own Worker, private R2 bucket and
// custom domain in the operator's Cloudflare account.
//
//   node edge/deploy.mjs CONFIG.json [--dry-run]
//
// CONFIG (written by systemd/install.py): { state, domain, worker, bucket, access: "public" |
// "access", accessEmails: [...], brand: { name, image } }. The Cloudflare API token and account
// come from the environment (CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID; systemd reads them from
// a root-only file) and are never printed. Wrangler is the pinned one in WRANGLER.
//
// Steps: page files into STATE/site/public, STATE/site/wrangler.json; the bucket (created when
// missing); with access "access", the Cloudflare Access application for the domain (created or
// updated; allowed emails or @domains); then `wrangler deploy`. Re-running is safe.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { site } from "./publish.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const NAME = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
const DOMAIN = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const EMAIL = /^([^@\s]+@|@)[a-z0-9.-]+\.[a-z]{2,63}$/i;

export function checkConfig(config) {
  const problems = [];
  if (!DOMAIN.test(config.domain || "")) problems.push("domain must be a host name like usage.example.com");
  for (const key of ["worker", "bucket"])
    if (!NAME.test(config[key] || "")) problems.push(`${key} must be 3-63 lowercase letters, digits or -`);
  if (!["public", "access"].includes(config.access)) problems.push('access must be "public" or "access"');
  const emails = config.accessEmails || [];
  if (config.access === "access" && !emails.length)
    problems.push("access=access needs accessEmails (addresses, or @domain for a whole domain)");
  for (const e of emails) if (!EMAIL.test(e)) problems.push(`not an email or @domain: ${e}`);
  if (!config.state) problems.push("state directory missing");
  if (problems.length) throw Error(problems.join("; "));
  return config;
}

export function wranglerConfig(config, { accessTeam = null, accessAud = null } = {}) {
  return {
    name: config.worker,
    main: "worker.mjs",
    compatibility_date: "2026-11-01",
    workers_dev: false,
    preview_urls: false,
    routes: [{ pattern: config.domain, custom_domain: true }],
    // The Worker runs first for every path: security and noindex headers, the Access check,
    // and 404 for anything that is not the page.
    assets: { directory: "./public", binding: "ASSETS", run_worker_first: true },
    r2_buckets: [{ binding: "USAGE", bucket_name: config.bucket }],
    vars: {
      ACCESS_MODE: config.access,
      ...(config.access === "access" ? { ACCESS_TEAM_DOMAIN: accessTeam, ACCESS_AUD: accessAud } : {}),
    },
    ...(process.env.CLOUDFLARE_ACCOUNT_ID ? { account_id: process.env.CLOUDFLARE_ACCOUNT_ID } : {}),
  };
}

export function accessApplication(config) {
  const include = config.accessEmails.map((e) =>
    e.startsWith("@") ? { email_domain: { domain: e.slice(1) } } : { email: { email: e } },
  );
  return {
    name: `${config.brand?.name || "Agent"} usage`,
    domain: config.domain,
    type: "self_hosted",
    session_duration: "24h",
    app_launcher_visible: false,
    policies: [{ name: "Allowed viewers", decision: "allow", include }],
  };
}

async function api(method, path, body) {
  const token = process.env.CLOUDFLARE_API_TOKEN,
    account = process.env.CLOUDFLARE_ACCOUNT_ID;
  if (!token || !account) throw Error("CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are required");
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 404 && method === "GET") return null;
  if (!res.ok || data.success === false) {
    const why = (data.errors || []).map((e) => `${e.code} ${e.message}`).join("; ");
    throw Error(`Cloudflare ${method} ${path.split("?")[0]}: HTTP ${res.status} ${why}`);
  }
  return data.result;
}

async function ensureBucket(name) {
  if (await api("GET", `/r2/buckets/${name}`)) return "kept";
  await api("POST", "/r2/buckets", { name });
  return "created";
}

async function ensureAccess(config) {
  const org = await api("GET", "/access/organizations");
  if (!org?.auth_domain)
    throw Error("Cloudflare Zero Trust is not set up for this account (no team domain); set it up, or use access=public");
  const apps = (await api("GET", "/access/apps")) || [];
  const found = apps.find((a) => a.domain === config.domain);
  const body = accessApplication(config);
  const app = found
    ? await api("PUT", `/access/apps/${found.id}`, body)
    : await api("POST", "/access/apps", body);
  return { team: org.auth_domain, aud: app.aud, application: found ? "updated" : "created" };
}

export async function deploy(config, { dryRun = false } = {}) {
  checkConfig(config);
  const dir = join(config.state, "site");
  site(join(dir, "public"), { name: config.brand?.name || "Agent", image: config.brand?.image || null });
  copyFileSync(join(here, "worker.mjs"), join(dir, "worker.mjs"));
  if (dryRun) {
    writeFileSync(join(dir, "wrangler.json"), JSON.stringify(wranglerConfig(config, { accessTeam: "TEAM", accessAud: "AUD" }), null, 2));
    return { dryRun: true, site: dir, url: `https://${config.domain}/`, access: config.access };
  }
  const bucket = await ensureBucket(config.bucket);
  const access = config.access === "access" ? await ensureAccess(config) : null;
  writeFileSync(
    join(dir, "wrangler.json"),
    JSON.stringify(wranglerConfig(config, { accessTeam: access?.team, accessAud: access?.aud }), null, 2),
  );
  execFileSync(process.env.WRANGLER || "wrangler", ["deploy", "--config", join(dir, "wrangler.json")], {
    cwd: dir,
    stdio: ["ignore", "inherit", "inherit"],
    timeout: 300000,
  });
  return { url: `https://${config.domain}/`, worker: config.worker, bucket, access: access ? { mode: "access", application: access.application } : { mode: "public" } };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [file, flag] = process.argv.slice(2);
  if (!file || (flag && flag !== "--dry-run")) throw Error("usage: deploy.mjs CONFIG.json [--dry-run]");
  const config = JSON.parse(readFileSync(file, "utf8"));
  mkdirSync(join(config.state, "site"), { recursive: true });
  console.log(JSON.stringify(await deploy(config, { dryRun: flag === "--dry-run" })));
}

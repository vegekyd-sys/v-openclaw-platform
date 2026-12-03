// The token-usage page for an installed agent (V_USAGE=1): V's apps/v-token-dashboard in local
// mode, shipped as optional/usage and installed by its own systemd/install.py, the same code V
// runs. This module only turns install.env into that installer's options.
//
//   collector  v-usage-collect.service, as openclaw with ~openclaw mounted read-only -> /var/lib/v-usage/stage
//   publisher  v-usage-publish.service, as the v-usage user; the Cloudflare token comes from
//              /etc/v/usage-cloudflare.env (root 0600, read by systemd), never from secrets.env,
//              so neither the Gateway nor its agent ever has it
//   timer      v-usage.timer, V_USAGE_INTERVAL minutes (default 15) after the previous round
//   page       v-usage-deploy.service: Worker + private R2 bucket + https://usage.<domain>/ in the
//              customer's Cloudflare account; public (noindex) by default, V_USAGE_ACCESS=access for
//              Cloudflare Access
//
// V_USAGE=1 alone collects locally (capability localOnly). Publishing needs, in addition, the
// token file with CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID, and a domain (V_USAGE_DOMAIN,
// or usage.<the domain of V_PUBLIC_ORIGIN>).
import fs from 'node:fs';
import path from 'node:path';

export const USAGE = {
  name: 'v-usage',
  dir: '/var/lib/v-usage',
  publisher: 'v-usage',
  units: ['v-usage.timer', 'v-usage-publish.service', 'v-usage-collect.service', 'v-usage-deploy.service'],
  tokenFile: (etc) => path.join(etc, 'usage-cloudflare.env'),
  tokenKeys: ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID'],
  app: (releaseDir) => path.join(releaseDir, 'optional', 'usage'),
};

export const usageEnabled = (env) => env.V_USAGE === '1';
export const usageShipped = (releaseDir) => fs.existsSync(path.join(USAGE.app(releaseDir), 'systemd', 'install.py'));

/** An env-file key that must never reach secrets.env (and so the Gateway's environment). */
export function forbiddenSecret(key) {
  return key === 'CLOUDFLARE_API_TOKEN' || key === 'V_USAGE_CLOUDFLARE_API_TOKEN'
    ? `${key} is the usage page's Cloudflare token: it goes to /etc/v/usage-cloudflare.env (install/put-secrets.py --file /etc/v/usage-cloudflare.env, RUNBOOK), never into the env file, whose keys reach the Gateway and its agent`
    : null;
}

/** usage.<customer domain>: V_USAGE_DOMAIN, else from V_PUBLIC_ORIGIN (v.example.com -> usage.example.com). */
export function usageDomain(env) {
  if (env.V_USAGE_DOMAIN) return env.V_USAGE_DOMAIN.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!env.V_PUBLIC_ORIGIN) return null;
  let host;
  try { host = new URL(env.V_PUBLIC_ORIGIN).hostname.toLowerCase(); } catch { return null; }
  if (!host.includes('.') || /^[\d.]+$/.test(host) || host.includes(':')) return null;
  const labels = host.split('.');
  return `usage.${labels.length >= 3 ? labels.slice(1).join('.') : host}`;
}

/** Which keys the token file holds (never the values). */
export function tokenState(text) {
  const keys = new Set();
  for (const raw of (text || '').split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Z_]+)=\s*(\S+)/.exec(raw);
    if (m && !raw.trim().startsWith('#')) keys.add(m[1]);
  }
  return { token: keys.has('CLOUDFLARE_API_TOKEN'), account: keys.has('CLOUDFLARE_ACCOUNT_ID') };
}

const IMAGE = /\.(png|jpe?g|webp)$/i;

/**
 * A picture the page may show: a regular file (not a symlink: the workspace is the agent's, and root
 * copies this file into the published page), at most 5 MB, whose bytes are PNG, JPEG or WebP.
 */
export function isPicture(file) {
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.size > 5 * 1024 * 1024 || st.size < 12) return false;
    const fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(12);
    fs.readSync(fd, head, 0, 12, 0);
    fs.closeSync(fd);
    return head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
      || (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff)
      || (head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WEBP');
  } catch {
    return false;
  }
}

/**
 * The agent's name and picture for the page, from the install config: V_USAGE_BRAND_NAME /
 * V_USAGE_BRAND_IMAGE, else V_AGENT_NAME and the workspace's IDENTITY.md (名字, 头像), else its
 * avatars/ or assets/avatar.*. Without a name: "Agent"; without a picture: none. Never V's.
 */
export function usageBrand(env, workspace) {
  let identity = '';
  try { identity = fs.readFileSync(path.join(workspace, 'IDENTITY.md'), 'utf8'); } catch { /* none yet */ }
  const field = (label) => {
    const m = new RegExp(`\\*\\*${label}\\*\\*[：:]\\s*(.+)`).exec(identity);
    // "V（2026-11-29 主人选择不起名字，继续叫 V）" -> "V"; "（待主人起）" -> none.
    const value = m && m[1].trim().split(/[（(]/)[0].trim().replace(/^`|`$/g, '');
    return value || null;
  };
  const name = env.V_USAGE_BRAND_NAME || env.V_AGENT_NAME || field('名字') || 'Agent';
  const candidates = [];
  if (env.V_USAGE_BRAND_IMAGE) candidates.push(env.V_USAGE_BRAND_IMAGE);
  const fromIdentity = field('头像');
  if (fromIdentity) candidates.push(path.resolve(workspace, fromIdentity.replace(/`/g, '').trim()));
  try {
    for (const f of fs.readdirSync(path.join(workspace, 'avatars')).sort()) if (IMAGE.test(f)) candidates.push(path.join(workspace, 'avatars', f));
  } catch { /* none */ }
  for (const ext of ['png', 'jpg', 'jpeg', 'webp']) candidates.push(path.join(workspace, 'assets', `avatar.${ext}`));
  const image = candidates.find((f) => IMAGE.test(f) && isPicture(f)) || null;
  return { name, image };
}

/** systemd/install.py install options for this machine. */
export function installArgs({ env, etc, releaseDir, prefix, workspace, user, publish, unitsDir = null }) {
  const interval = Number(env.V_USAGE_INTERVAL || 15);
  const args = [
    '--app', USAGE.app(releaseDir), '--name', USAGE.name, '--dir', USAGE.dir, '--publisher', USAGE.publisher,
    '--openclaw-user', user, '--interval', String(interval),
    '--full-hour', String(Number(env.V_USAGE_FULL_HOUR || 4)),
  ];
  if (fs.existsSync(path.join(etc, 'lark.env'))) args.push('--feishu-env', path.join(etc, 'lark.env'));
  args.push('--feishu-domain', env.FEISHU_DOMAIN === 'lark' ? 'lark' : 'feishu');
  if (!publish) return [...args, '--no-publish', ...(unitsDir ? ['--units-dir', unitsDir] : [])];
  const brand = usageBrand(env, workspace);
  args.push(
    '--node', path.join(prefix, 'node', 'current', 'bin', 'node'), '--install-wrangler', path.join(prefix, 'tools'),
    '--cloudflare-env', USAGE.tokenFile(etc), '--domain', usageDomain(env),
    '--worker', env.V_USAGE_WORKER || 'agent-usage', '--bucket', env.V_USAGE_BUCKET || 'agent-usage-private',
    '--access', env.V_USAGE_ACCESS === 'access' ? 'access' : 'public', '--brand-name', brand.name,
  );
  if (env.V_USAGE_ACCESS === 'access') args.push('--access-emails', env.V_USAGE_ACCESS_EMAILS || '');
  if (brand.image) args.push('--brand-image', brand.image);
  if (env.V_NPM_REGISTRY) args.push('--registry', env.V_NPM_REGISTRY);
  if (unitsDir) args.push('--units-dir', unitsDir);
  return args;
}

export const USAGE_HOWTO = 'V_USAGE=1 in install.env collects usage on this machine; to publish the page, the Cloudflare token: install/put-secrets.py --file /etc/v/usage-cloudflare.env --only CLOUDFLARE_API_TOKEN,CLOUDFLARE_ACCOUNT_ID, and a domain (V_PUBLIC_ORIGIN gives usage.<its domain>; or V_USAGE_DOMAIN); then v-ctl reconfigure (RUNBOOK: 用量看板)';

/** The capability entry: off, collecting only (localOnly), or published with its URL. */
export function usageCapability(env, { token = { token: false, account: false } } = {}) {
  if (!usageEnabled(env)) return { on: false, reason: 'V_USAGE is off', howTo: USAGE_HOWTO };
  const domain = usageDomain(env);
  const missing = [!token.token && 'CLOUDFLARE_API_TOKEN', !token.account && 'CLOUDFLARE_ACCOUNT_ID', !domain && 'a domain (V_PUBLIC_ORIGIN or V_USAGE_DOMAIN)'].filter(Boolean);
  if (missing.length) return { on: false, localOnly: true, reason: `collecting on this machine, not published: no ${missing.join(', ')}`, howTo: USAGE_HOWTO };
  return { on: true, url: `https://${domain}/`, access: env.V_USAGE_ACCESS === 'access' ? 'access' : 'public' };
}

/**
 * Bring the usage units in line with install.env and the current release: installed (and the page
 * deployed when publishing), or removed when V_USAGE is off or the release does not ship it (data
 * in /var/lib/v-usage stays). Never touches OpenClaw's state or the Gateway.
 */
export function usageServices({ env, etc, releaseDir, prefix, workspace, user, unitsDir, run, spawn, log = () => {}, noSystemctl = false }) {
  const present = USAGE.units.filter((u) => fs.existsSync(path.join(unitsDir, u)));
  if (!usageEnabled(env) || !usageShipped(releaseDir)) {
    if (present.length) {
      if (!noSystemctl) spawn('systemctl', ['disable', '--now', ...present]);
      for (const u of present) fs.rmSync(path.join(unitsDir, u), { force: true });
      if (!noSystemctl) run('systemctl', ['daemon-reload']);
    }
    return { skipped: !usageEnabled(env) ? 'V_USAGE is not 1' : 'the current release has no optional/usage', removed: present, kept: fs.existsSync(USAGE.dir) ? USAGE.dir : null };
  }
  // A CLOUDFLARE_API_TOKEN already in secrets.env is the agent's own Cloudflare access (a customer
  // gave it one to publish pages and edit DNS; 车脉, 2026-12-03). The usage units never read it: they
  // use only /etc/v/usage-cloudflare.env. So it does not block the page; the env file still refuses
  // to take the key (forbiddenSecret), so the usage token cannot land there by mistake.
  if (env.CLOUDFLARE_API_TOKEN) log('secrets.env has a CLOUDFLARE_API_TOKEN (the agent\'s own); the usage page uses only ' + USAGE.tokenFile(etc));
  let tokenText = '';
  try { tokenText = fs.readFileSync(USAGE.tokenFile(etc), 'utf8'); } catch { /* not yet */ }
  const cap = usageCapability(env, { token: tokenState(tokenText) });
  const publish = cap.on;
  const installer = path.join(USAGE.app(releaseDir), 'systemd', 'install.py');
  const args = installArgs({ env, etc, releaseDir, prefix, workspace, user, publish, unitsDir });
  if (noSystemctl) args.push('--no-systemctl', '--no-start');
  const installed = JSON.parse(run('python3', [installer, 'install', ...args]).trim().split('\n').pop());
  let deployed = null;
  if (publish && !noSystemctl) {
    // The page follows the release (its ui.js and worker); re-deploying an unchanged page is harmless.
    const r = spawn('systemctl', ['start', 'v-usage-deploy.service']);
    deployed = r.status === 0;
    if (!deployed) log('the usage page did not deploy: journalctl -u v-usage-deploy.service -n 30 (data is still collected; the publisher retries every round)');
  }
  return { ok: true, publish, url: cap.url ?? null, access: cap.access ?? null, localOnly: !!cap.localOnly, reason: cap.reason ?? null, units: installed.installed, deployed, interval: installed.interval };
}

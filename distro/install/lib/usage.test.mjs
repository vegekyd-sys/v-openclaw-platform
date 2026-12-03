import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  USAGE, forbiddenSecret, usageDomain, tokenState, usageBrand, isPicture, installArgs, usageCapability, usageServices,
} from './usage.mjs';
import { splitEnv, capabilities } from './vctl.mjs';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'usage-'));

test('the page lives at usage.<customer domain>, derived from the public origin unless set', () => {
  assert.equal(usageDomain({ V_PUBLIC_ORIGIN: 'https://v.chemai.example' }), 'usage.chemai.example');
  assert.equal(usageDomain({ V_PUBLIC_ORIGIN: 'https://example.com' }), 'usage.example.com');
  assert.equal(usageDomain({ V_PUBLIC_ORIGIN: 'https://agent.team.example.co.uk/' }), 'usage.team.example.co.uk');
  assert.equal(usageDomain({ V_PUBLIC_ORIGIN: 'https://v.example.com', V_USAGE_DOMAIN: 'https://Stats.Example.com/' }), 'stats.example.com');
  assert.equal(usageDomain({ V_PUBLIC_ORIGIN: 'http://127.0.0.1:23950' }), null);
  assert.equal(usageDomain({}), null);
});

test('the Cloudflare token never goes through the env file (it would reach the Gateway)', () => {
  assert.throws(() => splitEnv('V_OWNER_NAME=a\nCLOUDFLARE_API_TOKEN=x\n'), /usage-cloudflare\.env/);
  assert.throws(() => splitEnv('V_USAGE_CLOUDFLARE_API_TOKEN=x\n'), /never into the env file/);
  assert.equal(forbiddenSecret('CLOUDFLARE_TUNNEL_TOKEN'), null);
  assert.deepEqual(splitEnv('V_USAGE=1\nV_USAGE_ACCESS=access\n').install, ['V_USAGE=1', 'V_USAGE_ACCESS=access']);
});

test('token file: which keys are there, never the values', () => {
  assert.deepEqual(tokenState('# c\nCLOUDFLARE_API_TOKEN=abc\nCLOUDFLARE_ACCOUNT_ID=def\n'), { token: true, account: true });
  assert.deepEqual(tokenState('CLOUDFLARE_API_TOKEN=\n#CLOUDFLARE_ACCOUNT_ID=x'), { token: false, account: false });
});

test("the page shows the agent's own name and picture, and only real pictures from the workspace", () => {
  const ws = tmp();
  try {
    assert.deepEqual(usageBrand({}, ws), { name: 'Agent', image: null });
    fs.writeFileSync(path.join(ws, 'IDENTITY.md'), '- **名字**：（待主人起）\n- **头像**：（可选，`avatars/` 下）\n');
    assert.deepEqual(usageBrand({}, ws), { name: 'Agent', image: null });
    fs.mkdirSync(path.join(ws, 'avatars'));
    fs.writeFileSync(path.join(ws, 'avatars', 'b.png'), PNG);
    fs.writeFileSync(path.join(ws, 'avatars', 'a.png'), 'not a png at all');
    fs.writeFileSync(path.join(ws, 'IDENTITY.md'), '- **名字**：小顾\n- **头像**：（可选）\n');
    assert.deepEqual(usageBrand({}, ws), { name: '小顾', image: path.join(ws, 'avatars', 'b.png') });
    assert.equal(usageBrand({ V_AGENT_NAME: '顾问' }, ws).name, '顾问');
    fs.writeFileSync(path.join(ws, 'IDENTITY.md'), '- **名字**：V（2026-11-29 主人选择不起名字，继续叫 V）\n- **头像**：`avatars/b.png`\n');
    assert.deepEqual(usageBrand({}, ws), { name: 'V', image: path.join(ws, 'avatars', 'b.png') });
    assert.equal(usageBrand({ V_AGENT_NAME: '顾问', V_USAGE_BRAND_NAME: '车脉助手' }, ws).name, '车脉助手');
    // A symlink in the agent's workspace must not make root copy another file into the public page.
    const secret = path.join(ws, 'secret.env');
    fs.writeFileSync(secret, Buffer.concat([PNG, Buffer.from('TOKEN=x')]));
    fs.rmSync(path.join(ws, 'avatars', 'b.png'));
    fs.symlinkSync(secret, path.join(ws, 'avatars', 'b.png'));
    assert.equal(isPicture(path.join(ws, 'avatars', 'b.png')), false);
    assert.equal(usageBrand({}, ws).image, null);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('capability: off, collecting only, or published (public by default)', () => {
  assert.equal(usageCapability({}).on, false);
  const local = usageCapability({ V_USAGE: '1', V_PUBLIC_ORIGIN: 'https://v.example.com' }, { token: { token: true, account: false } });
  assert.equal(local.localOnly, true);
  assert.match(local.reason, /CLOUDFLARE_ACCOUNT_ID/);
  assert.match(usageCapability({ V_USAGE: '1' }, { token: { token: true, account: true } }).reason, /a domain/);
  assert.deepEqual(usageCapability({ V_USAGE: '1', V_PUBLIC_ORIGIN: 'https://v.example.com' }, { token: { token: true, account: true } }),
    { on: true, url: 'https://usage.example.com/', access: 'public' });
  assert.equal(usageCapability({ V_USAGE: '1', V_USAGE_DOMAIN: 'u.example.com', V_USAGE_ACCESS: 'access' }, { token: { token: true, account: true } }).access, 'access');
  const caps = capabilities({ V_USAGE: '1' });
  assert.equal(caps.usageDashboard.localOnly, true);
  assert.match(capabilities({}).usageDashboard.howTo, /put-secrets\.py --file \/etc\/v\/usage-cloudflare\.env/);
});

test('installer options: collect only, or publish with the pinned tools and this machine', () => {
  const etc = tmp();
  try {
    fs.writeFileSync(path.join(etc, 'lark.env'), '');
    const base = { env: { V_USAGE: '1', FEISHU_DOMAIN: 'lark' }, etc, releaseDir: '/opt/v/releases/r1', prefix: '/opt/v', workspace: '/nonexistent', user: 'openclaw' };
    const local = installArgs({ ...base, publish: false });
    assert.ok(local.includes('--no-publish'));
    assert.deepEqual(local.slice(0, 2), ['--app', '/opt/v/releases/r1/optional/usage']);
    assert.equal(local[local.indexOf('--feishu-env') + 1], path.join(etc, 'lark.env'));
    assert.equal(local[local.indexOf('--feishu-domain') + 1], 'lark');
    assert.equal(local[local.indexOf('--interval') + 1], '15');
    assert.ok(!local.includes('--cloudflare-env'));
    const env = { ...base.env, V_PUBLIC_ORIGIN: 'https://v.example.com', V_AGENT_NAME: '小顾', V_NPM_REGISTRY: 'https://registry.npmmirror.com', V_USAGE_INTERVAL: '10' };
    const pub = installArgs({ ...base, env, publish: true });
    const value = (k) => pub[pub.indexOf(k) + 1];
    assert.equal(value('--domain'), 'usage.example.com');
    assert.equal(value('--cloudflare-env'), path.join(etc, 'usage-cloudflare.env'));
    assert.equal(value('--install-wrangler'), '/opt/v/tools');
    assert.equal(value('--node'), '/opt/v/node/current/bin/node');
    assert.equal(value('--access'), 'public');
    assert.equal(value('--brand-name'), '小顾');
    assert.equal(value('--interval'), '10');
    assert.equal(value('--registry'), 'https://registry.npmmirror.com');
    assert.ok(!pub.includes('--no-publish') && !pub.includes('--access-emails') && !pub.includes('--brand-image'));
    const access = installArgs({ ...base, env: { ...env, V_USAGE_ACCESS: 'access', V_USAGE_ACCESS_EMAILS: 'boss@example.com' }, publish: true });
    assert.equal(access[access.indexOf('--access-emails') + 1], 'boss@example.com');
  } finally {
    fs.rmSync(etc, { recursive: true, force: true });
  }
});

test('services: installed while on, removed (data kept) when off or the release has none', () => {
  const root = tmp();
  try {
    const release = path.join(root, 'release'), units = path.join(root, 'units'), etc = path.join(root, 'etc');
    for (const d of [path.join(release, 'optional/usage/systemd'), units, etc]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(release, 'optional/usage/systemd/install.py'), '');
    const calls = [];
    const run = (cmd, args) => {
      calls.push([cmd, ...args]);
      for (const u of USAGE.units.slice(0, 3)) fs.writeFileSync(path.join(units, u), '');
      return 'npm noise\n{"installed": ["v-usage-collect.service"], "interval": 15}\n';
    };
    const common = { etc, releaseDir: release, prefix: '/opt/v', workspace: root, user: 'openclaw', unitsDir: units, run, spawn: () => ({ status: 0 }), noSystemctl: true };
    const on = usageServices({ ...common, env: { V_USAGE: '1' } });
    assert.equal(on.publish, false);
    assert.equal(on.localOnly, true);
    assert.ok(calls[0].includes('--no-publish') && calls[0].includes('--no-systemctl'));
    // The agent's own Cloudflare token in secrets.env does not block the page (车脉 2026-12-03).
    const logs = [];
    assert.equal(usageServices({ ...common, env: { V_USAGE: '1', CLOUDFLARE_API_TOKEN: 'x' }, log: (m) => logs.push(m) }).ok, true);
    assert.match(logs.join('\n'), /usage-cloudflare\.env/);
    const off = usageServices({ ...common, env: {} });
    assert.deepEqual(off.removed.sort(), USAGE.units.slice(0, 3).sort());
    assert.equal(fs.readdirSync(units).length, 0);
    fs.rmSync(path.join(release, 'optional'), { recursive: true });
    assert.match(usageServices({ ...common, env: { V_USAGE: '1' } }).skipped, /no optional\/usage/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

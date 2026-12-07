// The agent's sudo and v-self-restart (agent-admin.mjs), the Gateway unit that lets sudo work, the
// guard that keeps Gateway-stopping scripts out of the agent's own exec, and the shims beside V's script.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ADMIN, sudoersText, selfRestartWrapper, installAgentAdmin } from './agent-admin.mjs';

const here = path.dirname(new URL(import.meta.url).pathname);
const install = path.join(here, '..');
const repo = path.join(install, '..', '..');
const tmpdir = (t, p) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), p)); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

test('sudoers: V\'s rule for the service user, with sudo I/O logging; a bad user name is refused', () => {
  const s = sudoersText('openclaw');
  assert.match(s, /^Defaults:openclaw log_output$/m);
  assert.match(s, /^openclaw ALL=\(ALL:ALL\) NOPASSWD: ALL$/m);
  assert.throws(() => sudoersText('bad user'), /bad service user/);
  assert.throws(() => sudoersText('ALL'), /bad service user/);
});

test('v-self-restart wrapper: V\'s script from the current release with this machine\'s paths', () => {
  const w = selfRestartWrapper({ prefix: '/opt/v', home: '/home/openclaw', agentId: 'makaron' });
  assert.match(w, /^#!\/bin\/sh\n/);
  assert.match(w, /^export V_SELF_RESTART_UNIT='openclaw-gateway\.service'$/m);
  assert.match(w, /^export V_SELF_RESTART_CONFIG='\/home\/openclaw\/\.openclaw\/openclaw\.json'$/m);
  // No second Worker config and no state-DB cleanup on v-distro: empty, not V's defaults.
  assert.match(w, /^export V_SELF_RESTART_WORKER_CONFIG=''$/m);
  assert.match(w, /^export V_SELF_RESTART_STATE_DB='\/nonexistent\/[^']+'$/m);
  assert.match(w, /^export V_SELF_RESTART_RUN_AS='root'$/m);
  assert.match(w, /^export V_SELF_RESTART_OPENCLAW='\/opt\/v\/current\/runtime\/ops\/v-openclaw-cli'$/m);
  assert.match(w, /^export V_SELF_RESTART_AGENT='makaron'$/m);
  assert.match(w, /^exec \/usr\/bin\/python3 -B '\/opt\/v\/current\/runtime\/ops\/v-self-restart\.py' "\$@"$/m);
  assert.throws(() => selfRestartWrapper({ prefix: '/opt/v', home: '/h', agentId: 'a b' }), /bad agent id/);
  // Every override the wrapper sets is one V's script reads.
  const py = fs.readFileSync(path.join(repo, 'scripts/v-self-restart.py'), 'utf8');
  for (const [, k] of w.matchAll(/^export V_SELF_RESTART_([A-Z_]+)=/gm)) assert.ok(py.includes(`env("${k}"`), k);
});

test('install: sudoers 0440 checked by visudo before it lands, wrapper 0755; idempotent; a rejected file leaves the old one', (t) => {
  const root = tmpdir(t, 'v-admin-');
  const ok = path.join(root, 'visudo-ok'); fs.writeFileSync(ok, '#!/bin/sh\ngrep -q NOPASSWD "$2"\n', { mode: 0o755 });
  const r = installAgentAdmin({ user: 'openclaw', prefix: '/opt/v', home: '/home/openclaw', agentId: 'makaron', root, visudo: ok });
  assert.deepEqual(r.changed, [ADMIN.sudoers, ADMIN.selfRestart]);
  assert.equal(fs.statSync(root + ADMIN.sudoers).mode & 0o777, 0o440);
  assert.equal(fs.statSync(root + ADMIN.selfRestart).mode & 0o777, 0o755);
  assert.deepEqual(installAgentAdmin({ user: 'openclaw', prefix: '/opt/v', home: '/home/openclaw', agentId: 'makaron', root, visudo: ok }).changed, []);
  const bad = path.join(root, 'visudo-bad'); fs.writeFileSync(bad, '#!/bin/sh\necho "syntax error" >&2; exit 1\n', { mode: 0o755 });
  assert.throws(() => installAgentAdmin({ user: 'other', prefix: '/opt/v', home: '/home/other', agentId: 'makaron', root, visudo: bad }), /visudo rejected.*syntax error/);
  assert.match(fs.readFileSync(root + ADMIN.sudoers, 'utf8'), /^openclaw ALL/m);
  assert.deepEqual(fs.readdirSync(path.dirname(root + ADMIN.sudoers)), ['v-agent-root']);
});

test('the Gateway unit lets sudo work, as V\'s drop-in does', () => {
  const unit = fs.readFileSync(path.join(install, 'systemd/openclaw-gateway.service'), 'utf8');
  assert.match(unit, /^NoNewPrivileges=false$/m);
  assert.doesNotMatch(unit, /^NoNewPrivileges=true$/m);
  assert.match(unit, /^SupplementaryGroups=adm systemd-journal$/m);
  // ProtectSystem/ProtectHome would make sudo's root see a read-only /etc or /home.
  assert.doesNotMatch(unit, /^Protect(System|Home)=/m);
});

test('reconfigure, update, rollback refuse inside the Gateway and name the v-self-restart command; outside they go on', (t) => {
  const d = tmpdir(t, 'v-cg-');
  const inside = path.join(d, 'inside'); fs.writeFileSync(inside, '0::/system.slice/openclaw-gateway.service/foreground\n');
  const outside = path.join(d, 'outside'); fs.writeFileSync(outside, '0::/system.slice/v-self-restart-20261207-120000-abcd.service\n');
  const guard = path.join(install, 'lib/inside-gateway.sh');
  const run = (cg) => spawnSync('bash', ['-c', `. ${guard}; v_refuse_inside_gateway reconfigure "v-ctl reconfigure"; echo went-on`], { env: { ...process.env, V_CGROUP_FILE: cg }, encoding: 'utf8' });
  const a = run(inside);
  assert.equal(a.status, 3);
  assert.match(a.stderr, /sudo v-self-restart .*--while-stopped "v-ctl reconfigure"/s);
  assert.doesNotMatch(a.stdout, /went-on/);
  const b = run(outside);
  assert.equal(b.status, 0);
  assert.match(b.stdout, /went-on/);
  for (const f of ['reconfigure.sh', 'update.sh', 'rollback.sh']) assert.match(fs.readFileSync(path.join(install, f), 'utf8'), /v_refuse_inside_gateway /, f);
  assert.match(fs.readFileSync(path.join(install, 'uninstall.sh'), 'utf8'), /refused inside the Gateway/);
});

test('the release ships V\'s v-self-restart with its helper and the two v-distro shims, executable where it matters', () => {
  const ops = JSON.parse(fs.readFileSync(path.join(install, '..', 'runtime/components.json'), 'utf8')).ops;
  for (const f of ['scripts/v-self-restart.py', 'scripts/v-self-restart-gateway.mjs', 'distro/install/ops/sentinel.py', 'distro/install/ops/v-openclaw-cli', 'scripts/v-memory-indexer-run.py']) {
    assert.ok(f in ops, f);
    assert.ok(fs.existsSync(path.join(repo, f)), f);
  }
  assert.ok(fs.statSync(path.join(install, 'ops/v-openclaw-cli')).mode & 0o100);
  // V's script finds the helper and `import sentinel` beside its real path: all three land in runtime/ops.
  const base = new Set(Object.keys(ops).map((f) => path.basename(f)));
  for (const f of ['v-self-restart.py', 'v-self-restart-gateway.mjs', 'sentinel.py', 'v-openclaw-cli', 'v-memory-indexer-run.py']) assert.ok(base.has(f), f);
});

test('sentinel stand-in: app from /etc/v, result to --chat, else the owner\'s DM; no secret printed', (t) => {
  const etc = tmpdir(t, 'v-etc-');
  fs.writeFileSync(path.join(etc, 'install.env'), 'FEISHU_APP_ID=cli_test\nV_OWNER_FEISHU_OPEN_ID=ou_owner\n');
  fs.writeFileSync(path.join(etc, 'secrets.env'), 'FEISHU_APP_SECRET="s3cret-value"\n');
  // Stub the network: record what would be sent.
  const code = `
import json, sys, urllib.request
sys.path.insert(0, ${JSON.stringify(path.join(install, 'ops'))})
sent = []
class R:
    def __init__(self, d): self.d = d
    def read(self): return json.dumps(self.d).encode()
def fake(rq, timeout=0):
    body = json.loads(rq.data)
    sent.append((rq.full_url, body))
    import io
    if 'tenant_access_token' in rq.full_url:
        assert body == {"app_id": "cli_test", "app_secret": "s3cret-value"}
        return io.BytesIO(json.dumps({"code": 0, "tenant_access_token": "t"}).encode())
    return io.BytesIO(json.dumps({"code": 0}).encode())
urllib.request.urlopen = fake
import sentinel
assert sentinel.ALERT_TO == "ou_owner"
assert sentinel.feishu("hello")
sentinel.ALERT_CHAT = "oc_abc"
assert sentinel.feishu("again")
print(json.dumps([u for u, _ in sent if "messages" in u]))
`;
  const r = spawnSync('python3', ['-I', '-c', code], { env: { ...process.env, V_ETC: etc }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), ['https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=open_id', 'https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=chat_id']);
  assert.doesNotMatch(r.stdout + r.stderr, /s3cret/);
});

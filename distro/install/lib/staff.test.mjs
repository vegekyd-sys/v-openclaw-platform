// V_DUAL_AGENT=1, host side: what the staff user may reach, the management workspace copy, the role
// sections, the keys the staff node may get, and agent-route's edit of install.env (车脉, 2026-12-09).

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as staff from './staff.mjs';
import { STAFF as CFG_STAFF, MANAGEMENT_ID as CFG_MGMT } from '../config/openclaw-config.mjs';

test('the installer and the config generator agree on the staff user, node name and management id', () => {
  assert.deepEqual({ ...staff.STAFF }, { ...CFG_STAFF });
  assert.equal(staff.MANAGEMENT_ID, CFG_MGMT);
});

test('the staff user can enter the state directory, use its workspace and read skills; nothing else is open to it', () => {
  const cmds = staff.staffPermissionCommands({
    home: '/home/openclaw', stateDir: '/home/openclaw/.openclaw', workspace: '/home/openclaw/.openclaw/workspace',
    managementWorkspace: '/home/openclaw/.openclaw/workspace-management', gatewayUser: 'openclaw',
    entries: ['workspace', 'workspace-management', 'skills', 'agents', 'openclaw.json', 'node-cua', 'credentials'],
  }).map((c) => c.join(' '));
  assert.ok(cmds.includes('setfacl -m u:v-staff:x /home/openclaw /home/openclaw/.openclaw'), 'enter only');
  assert.ok(cmds.includes('setfacl -R -m u:v-staff:rwX,u:openclaw:rwX /home/openclaw/.openclaw/workspace'));
  assert.ok(cmds.some((c) => c.startsWith('find /home/openclaw/.openclaw/workspace -type d -exec setfacl -m d:u:v-staff:rwX,d:u:openclaw:rwX')), 'default ACLs both ways');
  assert.ok(cmds.includes('setfacl -R -m u:v-staff:rX /home/openclaw/.openclaw/skills'), 'skills read-only');
  for (const e of ['agents', 'openclaw.json', 'node-cua', 'credentials', 'workspace-management']) assert.ok(cmds.includes(`chmod -R o-rwx /home/openclaw/.openclaw/${e}`), e);
  assert.ok(!cmds.some((c) => c.startsWith('chmod') && (c.endsWith('/workspace') || c.endsWith('/skills'))));
  assert.ok(cmds.includes('chmod 0700 /home/openclaw/.openclaw/workspace-management'));
  assert.ok(!cmds.some((c) => c.includes('u:v-staff') && c.includes('workspace-management')), 'never an ACL on the management workspace');
});

test('the management workspace is a checked full copy made once; later runs leave it alone', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'staff-'));
  const ws = path.join(root, 'workspace');
  fs.mkdirSync(path.join(ws, 'memory', 'projects'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'memory', 'projects', 'finance.md'), '现金流');
  fs.writeFileSync(path.join(ws, 'TOOLS.md'), 'tools');
  fs.symlinkSync('TOOLS.md', path.join(ws, 'link'));
  const mg = path.join(root, 'workspace-management');
  const copy = (a, b) => fs.cpSync(a, b, { recursive: true, verbatimSymlinks: true });
  const first = staff.initManagementWorkspace({ workspace: ws, managementWorkspace: mg, copy });
  assert.equal(first.created, true);
  assert.deepEqual(staff.treeHashes(mg), staff.treeHashes(ws));
  assert.equal(fs.statSync(mg).mode & 0o777, 0o700);
  assert.ok(!fs.existsSync(`${mg}.partial`));
  fs.writeFileSync(path.join(mg, 'mine.md'), 'management only');
  assert.deepEqual(staff.initManagementWorkspace({ workspace: ws, managementWorkspace: mg, copy }), { created: false });
  assert.equal(fs.readFileSync(path.join(mg, 'mine.md'), 'utf8'), 'management only');
  fs.rmSync(root, { recursive: true, force: true });
});

test('a copy that lost files is refused and nothing is put in place', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'staff-'));
  const ws = path.join(root, 'workspace');
  fs.mkdirSync(ws);
  for (let i = 0; i < 10; i += 1) fs.writeFileSync(path.join(ws, `f${i}.md`), String(i));
  const mg = path.join(root, 'workspace-management');
  const broken = (a, b) => { fs.mkdirSync(b); fs.copyFileSync(path.join(a, 'f0.md'), path.join(b, 'f0.md')); };
  assert.throws(() => staff.initManagementWorkspace({ workspace: ws, managementWorkspace: mg, copy: broken }), /missing 9 files/);
  assert.ok(!fs.existsSync(mg) && !fs.existsSync(`${mg}.partial`));
  fs.rmSync(root, { recursive: true, force: true });
});

test('role sections: one per workspace, replaced in place, owner text around them kept', () => {
  const names = { staffName: '小顾', managementName: '超级小顾' };
  const s = staff.roleSection('staff', names);
  const m = staff.roleSection('management', names);
  assert.match(s, /你是员工版「小顾」/);
  assert.match(s, /不是 root/);
  assert.match(m, /你是管理版「超级小顾」/);
  assert.match(m, /名单外的人/);
  assert.match(m, /sudo v-ctl agent-route --group/);
  const owner = '# TOOLS\n\nowner notes\n';
  const once = staff.withRoleSection(owner, s);
  assert.ok(once.startsWith(owner));
  assert.equal(staff.withRoleSection(once, s), once, 'idempotent');
  const renamed = staff.withRoleSection(once, staff.roleSection('staff', { ...names, staffName: '顾' }));
  assert.equal(renamed.split('v-dual-agent:begin').length, 2, 'still one section');
  assert.match(renamed, /员工版「顾」/);
  assert.equal(staff.withRoleSection(once, null).trimEnd(), owner.trimEnd());
});

test('the staff node gets only the listed keys, never the Gateway token or the app secret', () => {
  const secrets = { MAKARON_API_KEY: 'mk', APIFY_TOKEN: 'ap', OPENCLAW_GATEWAY_TOKEN: 'gw', FEISHU_APP_SECRET: 'fs' };
  assert.equal(staff.staffEnvFile({}, secrets).keys.length, 0);
  const r = staff.staffEnvFile({ V_STAFF_ENV_KEYS: 'MAKARON_API_KEY, XAI_API_KEY' }, secrets);
  assert.deepEqual(r.keys, ['MAKARON_API_KEY']);
  assert.deepEqual(r.missing, ['XAI_API_KEY']);
  assert.match(r.text, /^MAKARON_API_KEY=mk$/m);
  assert.ok(!r.text.includes('gw') && !r.text.includes('APIFY'));
  assert.throws(() => staff.staffEnvFile({ V_STAFF_ENV_KEYS: 'OPENCLAW_GATEWAY_TOKEN' }, secrets), /may not contain/);
  assert.throws(() => staff.staffEnvFile({ V_STAFF_ENV_KEYS: 'FEISHU_APP_SECRET' }, secrets), /may not contain/);
});

test('agent-route moves one group or DM and keeps the rest of install.env as it was', () => {
  const env = '# comment\nV_DUAL_AGENT=1\nV_MANAGEMENT_GROUPS=oc_a\nTZ=Asia/Shanghai\n';
  const add = staff.routeEnv(env, { group: 'oc_b', to: 'management' });
  assert.equal(add.changed, true);
  assert.equal(add.text, '# comment\nV_DUAL_AGENT=1\nV_MANAGEMENT_GROUPS=oc_a,oc_b\nTZ=Asia/Shanghai\n');
  assert.equal(staff.routeEnv(add.text, { group: 'oc_b', to: 'management' }).changed, false);
  const back = staff.routeEnv(add.text, { group: 'oc_a', to: 'staff' });
  assert.equal(back.text, '# comment\nV_DUAL_AGENT=1\nV_MANAGEMENT_GROUPS=oc_b\nTZ=Asia/Shanghai\n');
  const dm = staff.routeEnv(env, { dm: 'ou_x', to: 'management' });
  assert.equal(dm.key, 'V_MANAGEMENT_ALLOW_FROM');
  assert.equal(dm.text, '# comment\nV_DUAL_AGENT=1\nV_MANAGEMENT_GROUPS=oc_a\nTZ=Asia/Shanghai\nV_MANAGEMENT_ALLOW_FROM=ou_x\n');
  assert.equal(staff.routeEnv(env, { group: 'oc_zz', to: 'staff' }).changed, false);
  assert.throws(() => staff.routeEnv(env, { group: 'ou_x', to: 'management' }), /oc_/);
  assert.throws(() => staff.routeEnv(env, { group: 'oc_a', dm: 'ou_x', to: 'management' }), /exactly one/);
  assert.throws(() => staff.routeEnv(env, { group: 'oc_a', to: 'root' }), /--to/);
});

test('the node unit runs as the staff user, without the Gateway token, and fills every placeholder', () => {
  const tpl = fs.readFileSync(new URL('../systemd/staff/v-staff-node.service', import.meta.url), 'utf8');
  const unit = staff.fillUnit(tpl, { '@PREFIX@': '/opt/v', '@ETC@': '/etc/v', '@PORT@': '18789', '@TZ@': 'Asia/Shanghai', '@STAFF_USER@': 'v-staff', '@STAFF_HOME@': '/home/v-staff', '@WORKSPACE@': '/home/openclaw/.openclaw/workspace', '@NODE_NAME@': 'V staff exec' });
  assert.match(unit, /^User=v-staff$/m);
  assert.match(unit, /^NoNewPrivileges=true$/m);
  assert.match(unit, /--display-name "V staff exec"/);
  assert.ok(!/secrets\.env/.test(unit), 'no secrets.env');
  assert.ok(!/OPENCLAW_GATEWAY_TOKEN/.test(unit.replace(/^#.*$/gm, '')));
  assert.match(unit, /^EnvironmentFile=-\/etc\/v\/staff\.env$/m);
  assert.throws(() => staff.fillUnit(tpl, {}), /unfilled/);
});

test('the ACL keeper unit runs the watcher on the staff workspace for both users', () => {
  assert.deepEqual([...staff.UNITS], ['v-staff-acl.service', 'v-staff-node.service']);
  const tpl = fs.readFileSync(new URL('../systemd/staff/v-staff-acl.service', import.meta.url), 'utf8');
  const unit = staff.fillUnit(tpl, { '@PREFIX@': '/opt/v', '@USER@': 'openclaw', '@STAFF_USER@': 'v-staff', '@WORKSPACE@': '/home/openclaw/.openclaw/workspace' });
  assert.match(unit, /staff-acl-watch\.py \/home\/openclaw\/\.openclaw\/workspace openclaw v-staff$/m);
  assert.ok(fs.existsSync(new URL('./staff-acl-watch.py', import.meta.url)));
});

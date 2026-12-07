// scripts/configure-v-node-tool-guard.mjs: both configs, owners from commands.ownerAllowFrom,
// policy file created once, refuses under a running Gateway, exact undo.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyEdits, revertEdits, ownersOf, run, INITIAL_POLICY, PLUGIN_ID } from '../scripts/configure-v-node-tool-guard.mjs';

const repo = path.dirname(path.dirname(new URL(import.meta.url).pathname));

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'guard-cfg-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const pluginDir = path.join(root, 'extensions', PLUGIN_ID);
  fs.cpSync(path.join(repo, 'apps/v-node-tool-guard/plugin'), pluginDir, { recursive: true });
  const worker = path.join(root, 'worker-openclaw.json');
  const main = path.join(root, 'openclaw.json');
  fs.writeFileSync(main, JSON.stringify({
    commands: { ownerAllowFrom: ['feishu:ou_owner', 'telegram:42'] },
    plugins: { allow: ['feishu', 'vlab-agent-worker-isolation'], load: { paths: ['/x/feishu'] },
      entries: { 'vlab-agent-worker-isolation': { enabled: true, config: { workerConfigPath: worker } } } },
  }, null, 2), { mode: 0o600 });
  fs.writeFileSync(worker, JSON.stringify({ plugins: { allow: ['feishu'], entries: {} } }, null, 2), { mode: 0o600 });
  return { root, main, worker, pluginDir, policyFile: path.join(root, 'node-tool-policy.json'), undoDir: path.join(root, 'undo') };
}

test('owners come from commands.ownerAllowFrom; none is refused', () => {
  assert.deepEqual(ownersOf({ commands: { ownerAllowFrom: ['feishu:ou_a', '*', 'bad', ' telegram:1 '] } }), ['feishu:ou_a', 'telegram:1']);
  assert.throws(() => ownersOf({}), /ownerAllowFrom/);
});

test('apply is idempotent and revert keeps the entry as an off switch', () => {
  const opts = { pluginDir: '/p/v-node-tool-guard', owners: ['feishu:ou_a'], policyFile: '/p/policy.json' };
  const once = applyEdits({ plugins: { allow: ['a'] } }, opts);
  assert.deepEqual(once.config.plugins.allow, ['a', PLUGIN_ID]);
  assert.deepEqual(once.config.plugins.entries[PLUGIN_ID], { enabled: true, config: { owners: ['feishu:ou_a'], policyFile: '/p/policy.json', allNodeTools: true } });
  assert.equal(applyEdits(once.config, opts).changes.length, 0);
  // no allowlist is never created
  assert.equal(applyEdits({}, opts).config.plugins.allow, undefined);
  const off = revertEdits(once.config, opts);
  assert.equal(off.config.plugins.entries[PLUGIN_ID].enabled, false);
  assert.deepEqual(off.config.plugins.allow, ['a']);
  assert.deepEqual(off.config.plugins.load.paths, []);
  assert.throws(() => applyEdits({ plugins: { deny: [PLUGIN_ID] } }, opts), /deny/);
});

test('apply writes both configs and the policy file, then nothing; exact undo restores both', (t) => {
  const f = fixture(t);
  const before = { main: fs.readFileSync(f.main), worker: fs.readFileSync(f.worker) };
  const base = { config: f.main, pluginDir: f.pluginDir, policyFile: f.policyFile, unit: 'none', undoDir: f.undoDir };
  const plan = run({ ...base, mode: 'plan' });
  assert.equal(plan.apply.length, 2);
  assert.equal(fs.readFileSync(f.main).equals(before.main), true, 'plan writes nothing');

  const applied = run({ ...base, mode: 'apply' });
  assert.equal(applied.result, 'written');
  assert.equal(applied.policyCreated, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.policyFile, 'utf8')), INITIAL_POLICY);
  assert.equal(fs.statSync(f.policyFile).mode & 0o777, 0o600);
  for (const file of [f.main, f.worker]) {
    const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(cfg.plugins.entries[PLUGIN_ID].enabled, true);
    assert.deepEqual(cfg.plugins.entries[PLUGIN_ID].config.owners, ['feishu:ou_owner', 'telegram:42']);
    assert.ok(cfg.plugins.allow.includes(PLUGIN_ID));
    assert.ok(cfg.plugins.load.paths.includes(f.pluginDir));
  }
  // An edited policy is never overwritten by a second apply.
  fs.writeFileSync(f.policyFile, '{"ownerOnly":["x_*"]}');
  assert.equal(run({ ...base, mode: 'apply' }).result, 'already applied; nothing written');
  assert.equal(fs.readFileSync(f.policyFile, 'utf8'), '{"ownerOnly":["x_*"]}');

  run({ ...base, mode: 'revert', undo: applied.undo });
  assert.equal(fs.readFileSync(f.main).equals(before.main), true);
  assert.equal(fs.readFileSync(f.worker).equals(before.worker), true);
});

test('refuses to write under a running Gateway, and to point at a missing plugin', (t) => {
  const f = fixture(t);
  const base = { config: f.main, pluginDir: f.pluginDir, policyFile: f.policyFile, unit: 'gw.service', undoDir: f.undoDir };
  const before = fs.readFileSync(f.main);
  assert.throws(() => run({ ...base, mode: 'apply', exec: () => 'active\n' }), /stop it first/);
  assert.equal(fs.readFileSync(f.main).equals(before), true);
  assert.equal(fs.existsSync(f.policyFile), false);
  fs.rmSync(path.join(f.pluginDir, 'core'), { recursive: true });
  assert.throws(() => run({ ...base, mode: 'apply', exec: () => 'inactive\n' }), /plugin directory not usable/);
});

import { decideCall, mergePolicy } from '../apps/v-node-tool-guard/plugin/core/policy.js';

test('the initial policy (Tianyi, 2026-12-07): v_map for everyone, position only by direct call, other node tools owner only', () => {
  const policy = mergePolicy({ owners: ['feishu:ou_owner'], allNodeTools: true }, JSON.parse(JSON.stringify(INITIAL_POLICY)));
  const nodes = new Set(['v_map', 'iphone_look']);
  const owner = { channel: 'feishu', senderId: 'ou_owner' };
  const member = { channel: 'feishu', senderId: 'ou_member' };
  const group = 'agent:makaron:feishu:group:oc_test';
  const visitor = 'agent:makaron:feishu:direct:ou_voicepublic0a1b2c';
  const call = (toolName, params, toolCallId, requester, sessionKey = group) => decideCall({ toolName, params, toolCallId, requester, sessionKey }, policy, nodes);
  const allowed = (d) => d === null || d.allowed === true;

  // v_map: anyone, from a group, a DM, a Public voice visitor, or with no requester at all.
  for (const requester of [owner, member, { channel: 'feishu', senderIsOwner: false }, undefined]) {
    assert.equal(allowed(call('v_map', { action: 'find', near: '新天地' }, 'call_1', requester)), true);
  }
  assert.equal(allowed(call('v_map', { action: 'find', near: '新天地' }, 'call_1', undefined, visitor)), true);
  assert.equal(allowed(call('v_map', { action: 'find', at: { lat: 31.2, lng: 121.4 } }, 'rpc-agent-1', undefined, visitor)), true);

  // A model call never carries a position, not even the owner's.
  for (const requester of [owner, member]) {
    for (const params of [{ action: 'find', at: { lat: 31.2, lng: 121.4 } }, { action: 'find', details: true }]) {
      assert.equal(call('v_map', params, 'toolu_1', requester).why, 'direct-only-args');
    }
  }
  assert.equal(call('v_map', { at: { lat: 31.2, lng: 121.4 } }, 'call_1', undefined, visitor).why, 'direct-only-args');
  assert.equal(allowed(call('v_map', { action: 'find', at: { lat: 31.2, lng: 121.4 }, details: true }, 'rpc-agent-1', undefined)), true);

  // Any other node tool stays owner only.
  assert.equal(call('iphone_look', {}, 'call_1', member).allowed, false);
  assert.equal(call('iphone_look', {}, 'call_1', owner).allowed, true);
  assert.equal(call('iphone_look', {}, 'rpc-agent-1', undefined, visitor).why, 'public-visitor');
});

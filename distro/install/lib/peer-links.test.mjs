// Snapshot rollback leaves OpenClaw's npm plugins linked to the newer release's core, and probe
// records that name sessions the snapshot does not have (test machine, 2026-12-01).

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { relinkPeers, trimEvidence, npmRoots } from './peer-links.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

function tmp(t) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'v-peer-'));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
}
const write = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
const core = (root, name) => { const c = path.join(root, 'releases', name, 'core'); write(path.join(c, 'package.json'), '{"name":"openclaw"}'); return c; };
const pkg = (dir, manifest) => write(path.join(dir, 'package.json'), JSON.stringify(manifest));

/** A state dir as the test machine had it after `update` then a snapshot restore. */
function stateAfterRestore(t) {
  const root = tmp(t);
  const oldCore = core(root, 'old');
  const newCore = core(root, 'new');
  const current = path.join(root, 'current');
  fs.symlinkSync(path.join(root, 'releases', 'old'), current);
  const state = path.join(root, 'state');
  const codex = path.join(state, 'npm/projects/openclaw-codex-1/node_modules/@openclaw/codex');
  pkg(codex, { name: '@openclaw/codex', peerDependencies: { openclaw: '>=2026.9.1' } });
  fs.mkdirSync(path.join(codex, 'node_modules'));
  fs.symlinkSync(newCore, path.join(codex, 'node_modules/openclaw'));
  const feishu = path.join(state, 'npm/projects/openclaw-feishu-1/node_modules/@openclaw/feishu');
  pkg(feishu, { name: '@openclaw/feishu', dependencies: { openclaw: '2026.9.1' } }); // no node_modules/openclaw yet
  const plain = path.join(state, 'npm/projects/openclaw-feishu-1/node_modules/zod');
  pkg(plain, { name: 'zod' });
  const ok = path.join(state, 'npm/projects/openclaw-deepseek-1/node_modules/@openclaw/deepseek-provider');
  pkg(ok, { name: '@openclaw/deepseek-provider', peerDependencies: { openclaw: '*' } });
  fs.mkdirSync(path.join(ok, 'node_modules'));
  fs.symlinkSync(oldCore, path.join(ok, 'node_modules/openclaw'));
  return { root, state, current, oldCore, newCore, codex, feishu, plain, ok };
}

test('peer links: every package that declares openclaw points at the current core; others are untouched', (t) => {
  const s = stateAfterRestore(t);
  const host = fs.realpathSync(s.oldCore);
  assert.equal(npmRoots(s.state).length, 3);

  const check = relinkPeers({ stateDir: s.state, hostRoot: path.join(s.current, 'core'), dryRun: true });
  assert.equal(check.packages, 3);
  assert.deepEqual(check.problems.map((p) => path.relative(s.state, p.link)).sort(), [
    'npm/projects/openclaw-codex-1/node_modules/@openclaw/codex/node_modules/openclaw',
    'npm/projects/openclaw-feishu-1/node_modules/@openclaw/feishu/node_modules/openclaw',
  ]);
  assert.equal(fs.realpathSync(path.join(s.codex, 'node_modules/openclaw')), fs.realpathSync(s.newCore), 'dry run changes nothing');

  const r = relinkPeers({ stateDir: s.state, hostRoot: path.join(s.current, 'core') });
  assert.equal(r.host, host);
  assert.equal(r.relinked.length, 2);
  assert.deepEqual(r.problems, []);
  for (const p of [s.codex, s.feishu, s.ok]) assert.equal(fs.realpathSync(path.join(p, 'node_modules/openclaw')), host);
  assert.ok(!fs.existsSync(path.join(s.plain, 'node_modules')), 'a package without the declaration gets no link');
  assert.deepEqual(relinkPeers({ stateDir: s.state, hostRoot: path.join(s.current, 'core'), dryRun: true }).problems, [], 'second check is clean');
  assert.equal(relinkPeers({ stateDir: s.state, hostRoot: path.join(s.current, 'core') }).relinked.length, 0, 'idempotent');
  // No temporary link is left behind.
  assert.deepEqual(fs.readdirSync(path.join(s.codex, 'node_modules')), ['openclaw']);
});

test('peer links: a real directory in place of the link is reported, not replaced; a missing core is an error', (t) => {
  const s = stateAfterRestore(t);
  fs.unlinkSync(path.join(s.codex, 'node_modules/openclaw'));
  fs.mkdirSync(path.join(s.codex, 'node_modules/openclaw'));
  const r = relinkPeers({ stateDir: s.state, hostRoot: path.join(s.current, 'core') });
  assert.equal(r.problems.length, 1);
  assert.match(r.problems[0].reason, /not a symlink/);
  assert.ok(fs.statSync(path.join(s.codex, 'node_modules/openclaw')).isDirectory());
  assert.throws(() => relinkPeers({ stateDir: s.state, hostRoot: path.join(s.root, 'nowhere') }), /host core/);
  assert.deepEqual(relinkPeers({ stateDir: path.join(s.root, 'empty'), hostRoot: s.oldCore }), { host: fs.realpathSync(s.oldCore), packages: 0, relinked: [], problems: [] });
});

test('evidence: probe records from after the snapshot move aside; earlier ones and other files stay', (t) => {
  const root = tmp(t);
  const ev = path.join(root, 'probes');
  const snap = path.join(root, 'backups', '20261201-112613-2026.11.29-browser-attach.1');
  write(path.join(snap, 'state.tar'), '');
  write(path.join(snap, 'snapshot.json'), JSON.stringify({ takenAt: '2026-12-01T03:26:13.000Z' }));
  const rec = (name, startedAt) => write(path.join(ev, name), JSON.stringify({ key: `agent:makaron:explicit:${name}`, startedAt, passed: true }));
  rec('before.json', '2026-12-01T03:00:00.000Z');
  rec('after.json', '2026-12-01T03:26:30.000Z');
  write(path.join(ev, 'notes.txt'), 'x');
  write(path.join(ev, 'broken.json'), '{');
  const r = trimEvidence({ evidenceDir: ev, snapshotDir: snap });
  assert.equal(r.takenAt, '2026-12-01T03:26:13.000Z');
  assert.deepEqual(r.moved, ['after.json']);
  assert.deepEqual(fs.readdirSync(ev).sort(), ['after-snapshot', 'before.json', 'broken.json', 'notes.txt']);
  assert.ok(fs.existsSync(path.join(ev, 'after-snapshot', path.basename(snap), 'after.json')), 'kept for inspection, out of the history check');
  assert.deepEqual(trimEvidence({ evidenceDir: ev, snapshotDir: snap }).moved, [], 'idempotent');
  // A snapshot without snapshot.json falls back to the tar's time.
  const old = path.join(root, 'backups', 'old');
  write(path.join(old, 'state.tar'), '');
  fs.utimesSync(path.join(old, 'state.tar'), new Date('2026-12-01T03:10:00Z'), new Date('2026-12-01T03:10:00Z'));
  assert.deepEqual(trimEvidence({ evidenceDir: ev, snapshotDir: old, dryRun: true }).moved, []);
  rec('later.json', '2026-12-01T03:20:00.000Z');
  assert.deepEqual(trimEvidence({ evidenceDir: ev, snapshotDir: old, dryRun: true }).moved, ['later.json']);
});

test('rollback.sh: --latest-snapshot skips archives/; a restore trims evidence and both paths relink before the Gateway starts, then a real probe', (t) => {
  const s = fs.readFileSync(path.join(HERE, '..', 'rollback.sh'), 'utf8');
  // The glob, run against a backup dir like the test machine's.
  const b = tmp(t);
  for (const d of ['20261130-150919-x', '20261201-112613-x', 'archives']) fs.mkdirSync(path.join(b, d));
  const glob = /RESTORE="\$\(ls -1d \/var\/backups\/v\/(\S+) 2>/.exec(s)[1];
  const picked = spawnSync('bash', ['-c', `ls -1d ${b}/${glob} 2>/dev/null | sort | tail -1`], { encoding: 'utf8' }).stdout.trim();
  assert.equal(path.basename(picked), '20261201-112613-x');
  const at = (re) => { const m = re.exec(s); assert.ok(m, String(re)); return m.index; };
  const restore = at(/restore "\$RESTORE"/);
  const trim = at(/evidence-trim "\$RESTORE"/);
  const relink = at(/SELF_VCTL" peer-links\n/);
  const start = at(/systemctl start openclaw-gateway/);
  const verify = at(/peer-links --dry-run/);
  const history = at(/probe --check-history --history-only/);
  const real = at(/"\$\{VCTL\[@\]\}" probe \|\| PROBE_OK=0/);
  assert.ok(restore < trim && trim < relink && relink < start && start < verify && verify < history && history < real);
  const u = fs.readFileSync(path.join(HERE, '..', 'update.sh'), 'utf8');
  const fn = u.slice(u.indexOf('rollback() {'), u.indexOf('fail() {'));
  assert.ok(fn.indexOf('restore "$SNAP"') < fn.indexOf('evidence-trim "$SNAP"'));
  assert.ok(fn.indexOf('NEW_VCTL[@]}" peer-links') < fn.indexOf('systemctl start openclaw-gateway'));
});

test('evidence: a backup restore trims by the archive\'s own time, under its label', (t) => {
  const root = tmp(t);
  const ev = path.join(root, 'probes');
  const rec = (name, startedAt) => write(path.join(ev, name), JSON.stringify({ key: name, startedAt, passed: true }));
  rec('a.json', '2026-12-01T03:00:00.000Z');
  rec('b.json', '2026-12-01T04:00:00.000Z');
  const r = trimEvidence({ evidenceDir: ev, takenAt: '2026-12-01T03:30:00.000Z', label: 'backup-x' });
  assert.deepEqual(r.moved, ['b.json']);
  assert.ok(fs.existsSync(path.join(ev, 'after-snapshot', 'backup-x', 'b.json')));
  assert.throws(() => trimEvidence({ evidenceDir: ev, takenAt: 'not a time', label: 'y' }), /no usable time/);
});

test('every path that starts a Gateway on another release relinks first: update, its own rollback, and overlay-plugins (install, reconfigure)', () => {
  const u = fs.readFileSync(path.join(HERE, '..', 'update.sh'), 'utf8');
  const main = u.slice(u.indexOf('say "Switch to $NEW"'));
  assert.ok(main.indexOf('"${VCTL[@]}" peer-links') > main.indexOf('units || fail'));
  assert.ok(main.indexOf('"${VCTL[@]}" peer-links') < main.indexOf('systemctl start openclaw-gateway'));
  const v = fs.readFileSync(path.join(HERE, 'vctl.mjs'), 'utf8');
  const overlay = v.slice(v.indexOf('async function cmdOverlayPlugins'), v.indexOf('function cmdStatus'));
  assert.ok(overlay.indexOf('relinkPeers(') > 0 && overlay.indexOf('relinkPeers(') < overlay.indexOf('overlayStatePlugins('));
  assert.match(overlay, /links\.relinked\.length > 0 \|\|/, 'a relink counts as a change, so --restart restarts');
  for (const f of ['install.sh', 'reconfigure.sh']) assert.match(fs.readFileSync(path.join(HERE, '..', f), 'utf8'), /overlay-plugins --restart/);
  const restoreBackup = v.slice(v.indexOf('async function cmdRestoreBackup'), v.indexOf('function readLink'));
  assert.match(restoreBackup, /trimEvidence\(\{ evidenceDir: P\.evidence, takenAt: manifest\.takenAt/);
});

test('manual and automatic rollback retain operator limits with the target generator', (t) => {
  const root = tmp(t);
  const config = path.join(root, '.openclaw/openclaw.json');
  const lib = path.join(root, 'current/install/lib');
  fs.mkdirSync(lib, { recursive: true });
  fs.mkdirSync(path.dirname(config));
  const astra = 'openai/gpt-6.3-astra';
  const prior = { maxConcurrent: 45, subagents: { maxConcurrent: 45 },
    model: { primary: 'deepseek/vds-deepseek-flash', fallbacks: [astra] } };
  fs.writeFileSync(config, JSON.stringify({ agents: { defaults: prior }, stale: true }));
  fs.writeFileSync(path.join(lib, 'vctl.mjs'), `
    import fs from 'node:fs';
    if (process.argv[2] !== 'configure') process.exit(1);
    fs.writeFileSync(process.env.V_HOME + '/.openclaw/openclaw.json', JSON.stringify({
      generatedByTarget: true, models: { providers: { openai: { models: [{ id: 'gpt-6.2-sol' }] } } },
      agents: { defaults: { maxConcurrent: 8, subagents: { maxConcurrent: 8 },
        model: { primary: 'deepseek/vds-deepseek-flash', fallbacks: [] }, models: {}, modelPolicy: { allow: [] } } }
    }));
  `);
  const r = spawnSync(process.execPath, [path.join(HERE, 'vctl.mjs'), 'rollback-configure'],
    { env: { ...process.env, V_HOME: root, V_PREFIX: root }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const result = JSON.parse(fs.readFileSync(config, 'utf8'));
  assert.equal(result.generatedByTarget, true);
  assert.equal(result.stale, undefined);
  assert.equal(result.agents.defaults.maxConcurrent, 45);
  assert.equal(result.agents.defaults.subagents.maxConcurrent, 45);
  assert.deepEqual(result.agents.defaults.model, prior.model);
  assert.equal(fs.statSync(config).mode & 0o777, 0o600);
  for (const script of ['update.sh', 'rollback.sh']) {
    assert.match(fs.readFileSync(path.join(HERE, '..', script), 'utf8'), /" rollback-configure$/m);
  }
});

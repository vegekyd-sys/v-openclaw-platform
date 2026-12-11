import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { assertAcceptedReleaseBinding, assertPromotionLease, classifyAlignFailure, REMOTE } from './promote-to-v.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function acceptedFixture() {
  const release = 'offline-release', sourceCommit = 'a'.repeat(40);
  const artifact = { id: release, branch: 'dev', sourceCommit, files: [] };
  const artifactBytes = Buffer.from(JSON.stringify(artifact, null, 2) + '\n');
  const current = { release, accepted: true, sourceCommit, artifactSha: hash(artifactBytes) };
  const manifest = { id: release, branch: 'dev', sourceCommit, artifactSha: current.artifactSha };
  return { release, current, artifact, manifest, artifactBytes, manifestBytes: Buffer.from(JSON.stringify(manifest) + '\n') };
}

test('accepted current, manifest and exact artifact bytes bind one canonical source', () => {
  const f = acceptedFixture();
  assert.deepEqual(assertAcceptedReleaseBinding(f.current, f.release, f.manifestBytes, f.artifactBytes), f.artifact);
});

test('same artifact JSON with changed formatting is rejected by raw accepted SHA', () => {
  const f = acceptedFixture();
  assert.throws(() => assertAcceptedReleaseBinding(f.current, f.release, f.manifestBytes, Buffer.from(JSON.stringify(f.artifact))), /raw bytes/u);
});

test('reject stale acceptance, source mismatches, manifest SHA and release identities', () => {
  const f = acceptedFixture();
  for (const current of [
    { ...f.current, accepted: false }, { ...f.current, release: 'previous' },
    { ...f.current, sourceCommit: 'b'.repeat(40) }, { ...f.current, artifactSha: undefined },
  ]) assert.throws(() => assertAcceptedReleaseBinding(current, f.release, f.manifestBytes, f.artifactBytes));
  for (const change of [
    { sourceCommit: 'b'.repeat(40) }, { artifactSha: 'b'.repeat(64) }, { id: 'previous' }, { branch: 'task' },
  ]) assert.throws(() => assertAcceptedReleaseBinding(f.current, f.release, Buffer.from(JSON.stringify({ ...f.manifest, ...change })), f.artifactBytes));
  // Even a self-consistent new SHA cannot silently replace the accepted source.
  for (const change of [{ sourceCommit: 'b'.repeat(40) }, { id: 'previous' }, { branch: 'task' }]) {
    const bytes = Buffer.from(JSON.stringify({ ...f.artifact, ...change }));
    const artifactSha = hash(bytes);
    assert.throws(() => assertAcceptedReleaseBinding({ ...f.current, artifactSha }, f.release,
      Buffer.from(JSON.stringify({ ...f.manifest, artifactSha })), bytes));
  }
});

test('apply requires the current integration lease and no pending shared cutover', () => {
  const status = { lease: { owner: 'this-task' }, pending: null };
  assertPromotionLease(status, 'this-task');
  for (const [value, owner] of [[status, undefined], [status, 'another-task'], [{ ...status, lease: null }, 'this-task'],
    [{ ...status, pending: { release: 'next' } }, 'this-task'], [{ lease: status.lease }, 'this-task']])
    assert.throws(() => assertPromotionLease(value, owner));
});

function withFiles(callback) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'promote-offline-'));
  try { callback(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
function stage(dir) {
  const target = path.join(dir, 'runtime', 'existing.mjs'), added = path.join(dir, 'runtime', 'new.mjs');
  fs.mkdirSync(path.dirname(target)); fs.writeFileSync(target, 'original\n', { mode: 0o640 });
  // A privileged local test uses a different owner to exercise the original bug.
  if (process.getuid() === 0) fs.chownSync(target, 1234, 1235);
  const originalStat = fs.statSync(target);
  const files = [
    { vPath: target, before: hash('original\n'), after: hash('replacement\n') },
    { vPath: added, before: null, after: hash('added\n') },
  ];
  fs.mkdirSync(path.join(dir, 'files')); fs.writeFileSync(path.join(dir, 'files', '0'), 'replacement\n');
  fs.writeFileSync(path.join(dir, 'files', '1'), 'added\n');
  fs.writeFileSync(path.join(dir, 'plan.json'), JSON.stringify({ files }));
  return { target, added, originalStat };
}
function remote(mode, dir) {
  return spawnSync(process.execPath, ['-', mode, dir], { input: REMOTE, encoding: 'utf8', timeout: 15000 });
}
function metadata(stat) { return { uid: stat.uid, gid: stat.gid, mode: stat.mode & 0o7777 }; }

test('actual remote installer and undo preserve original owner and mode and remove added files', () => withFiles(dir => {
  const { target, added, originalStat } = stage(dir);
  let run = remote('install', dir); assert.equal(run.status, 0, run.stderr);
  assert.equal(fs.readFileSync(target, 'utf8'), 'replacement\n');
  assert.deepEqual(metadata(fs.statSync(target)), metadata(originalStat));
  const undo = JSON.parse(fs.readFileSync(path.join(dir, 'undo.json')));
  assert.deepEqual({ uid: undo[0].uid, gid: undo[0].gid, mode: undo[0].mode }, metadata(originalStat));
  assert.deepEqual(metadata(fs.statSync(undo[0].backup)), metadata(originalStat));
  // Undo must use saved target metadata even if backup metadata later changes.
  fs.chmodSync(undo[0].backup, 0o600);
  run = remote('undo', dir); assert.equal(run.status, 0, run.stderr);
  assert.equal(fs.readFileSync(target, 'utf8'), 'original\n');
  assert.deepEqual(metadata(fs.statSync(target)), metadata(originalStat));
  assert.equal(fs.existsSync(added), false);
}));

test('actual remote install rejects changed before bytes before creating any backup or replacement', () => withFiles(dir => {
  const { target, added } = stage(dir); fs.writeFileSync(target, 'another release\n');
  const run = remote('install', dir); assert.notEqual(run.status, 0);
  assert.equal(fs.readFileSync(target, 'utf8'), 'another release\n');
  assert.equal(fs.existsSync(path.join(dir, 'undo.json')), false); assert.equal(fs.existsSync(added), false);
}));

test('legacy undo still restores its backup metadata and explicitly reports its uncertified original owner', () => withFiles(dir => {
  const { target } = stage(dir); assert.equal(remote('install', dir).status, 0);
  const undo = JSON.parse(fs.readFileSync(path.join(dir, 'undo.json')));
  for (const entry of undo) for (const key of ['uid', 'gid', 'mode']) delete entry[key];
  fs.writeFileSync(path.join(dir, 'undo.json'), JSON.stringify(undo));
  fs.chmodSync(undo[0].backup, 0o600);
  const run = remote('undo', dir); assert.equal(run.status, 0, run.stderr);
  assert.match(run.stderr, /legacy undo: using backup metadata; original owner cannot be certified/u);
  assert.equal(fs.statSync(target).mode & 0o7777, 0o600); assert.equal(fs.readFileSync(target, 'utf8'), 'original\n');
}));

test('partial explicit undo metadata fails closed instead of silently using backup ownership', () => withFiles(dir => {
  const { target } = stage(dir); assert.equal(remote('install', dir).status, 0);
  const undo = JSON.parse(fs.readFileSync(path.join(dir, 'undo.json'))); delete undo[0].gid;
  fs.writeFileSync(path.join(dir, 'undo.json'), JSON.stringify([undo[0]]));
  const run = remote('undo', dir); assert.notEqual(run.status, 0); assert.match(run.stderr, /Invalid undo file metadata/u);
  assert.equal(fs.readFileSync(target, 'utf8'), 'replacement\n');
}));

test('align refusal after install: own files -> undo, sidecar -> install on V, lagging -> sync, parity fine -> rerun align', () => {
  const mine = new Set(['openclaw/dist/a.js', 'extensions/wecom-openclaw-plugin/dist/src/channel.js']);
  const p = (...findings) => ({ state: 'DIVERGED', findings });
  assert.equal(classifyAlignFailure(null, mine).kind, 'unknown');
  assert.equal(classifyAlignFailure({ state: 'ALIGNED', findings: [] }, mine).kind, 'parity-aligned');
  assert.equal(classifyAlignFailure({ state: 'ALIGNED', findings: [{ target: 'sidecar:handoff/service/x.js', component: 'handoff', kind: 'only-on-v', advisory: true }] }, mine).kind, 'parity-aligned');
  assert.equal(classifyAlignFailure(p({ target: 'extensions/wecom-openclaw-plugin/dist/src/channel.js', kind: 'differs' }), mine).kind, 'undo');
  // A release that also installed the secret-entry service, on VLab only so far.
  const side = classifyAlignFailure(p({ target: 'sidecar:secret-entry/server.mjs', component: 'secret-entry', kind: 'only-on-vlab' }), mine);
  assert.equal(side.kind, 'sidecars');
  assert.deepEqual(side.sidecars.map(([id, list]) => [id, list.length]), [['secret-entry', 1]]);
  assert.deepEqual(side.lagging, []);
  const lag = classifyAlignFailure(p({ target: 'openclaw/dist/other.js', kind: 'differs' }), mine);
  assert.deepEqual([lag.kind, lag.lagging.length], ['lagging', 1]);
  // Something only on VLab outside the sidecars is not "V ahead": undo path.
  assert.equal(classifyAlignFailure(p({ target: 'openclaw/dist/new.js', kind: 'only-on-vlab' }), mine).kind, 'unknown');
  // This release's Codex file reached V and VLab's runtime/ copy, not the copy VLab's Gateway loads.
  const codex = 'npm/projects/openclaw-codex-8902d781d4__openclaw-generation__g-b42d646e5561ece2/node_modules/@openclaw/codex/dist/a.js';
  const copy = classifyAlignFailure(p({ target: codex, component: 'codex', copy: 'vlab-gateway', kind: 'differs' }), new Set([...mine, codex]));
  assert.deepEqual([copy.kind, copy.handCopy.length], ['hand-copy', 1]);
  // Anything else wrong besides it is still classified on its own.
  assert.equal(classifyAlignFailure(p({ target: codex, copy: 'vlab-gateway', kind: 'differs' }, { target: 'openclaw/dist/a.js', kind: 'differs' }), mine).kind, 'undo');
});

test('a new plugin directory: install creates it (0755) with its files, undo removes the files and the directories it created', () => withFiles(dir => {
  // V's extensions directory exists; the plugin directory and its subdirectories do not.
  const ext = path.join(dir, 'extensions');
  fs.mkdirSync(path.join(ext, 'wecom-openclaw-plugin'), { recursive: true });
  fs.writeFileSync(path.join(ext, 'wecom-openclaw-plugin', 'index.js'), 'wecom\n');
  const plugin = path.join(ext, 'v-session-relay');
  const rel = ['core/contracts.js', 'core/engine.js', 'core/transports/agent.js', 'core/transports/bridge.js', 'index.js', 'package.json'];
  const files = rel.map((r) => ({ vPath: path.join(plugin, r), before: null, after: hash(`${r}\n`) }));
  fs.mkdirSync(path.join(dir, 'files'));
  rel.forEach((r, i) => fs.writeFileSync(path.join(dir, 'files', String(i)), `${r}\n`));
  fs.writeFileSync(path.join(dir, 'plan.json'), JSON.stringify({ files }));
  assert.equal(remote('check', dir).status, 0, 'a missing file is the before-state of an added file');
  let run = remote('install', dir); assert.equal(run.status, 0, run.stderr);
  for (const r of rel) assert.equal(fs.readFileSync(path.join(plugin, r), 'utf8'), `${r}\n`);
  for (const d of [plugin, path.join(plugin, 'core'), path.join(plugin, 'core/transports')]) assert.equal(fs.statSync(d).mode & 0o777, 0o755, d);
  assert.equal(fs.statSync(path.join(plugin, 'index.js')).mode & 0o777, 0o644);
  const undo = JSON.parse(fs.readFileSync(path.join(dir, 'undo.json')));
  assert.deepEqual(undo.map((u) => u.createdDirs ?? null), [[plugin, path.join(plugin, 'core')], null, [path.join(plugin, 'core/transports')], null, null, null]);
  assert.equal(remote('install', dir).status, 3, 'a second install sees the release already there');
  run = remote('undo', dir); assert.equal(run.status, 0, run.stderr);
  assert.equal(fs.existsSync(plugin), false, 'the plugin directory is gone again');
  assert.deepEqual(fs.readdirSync(ext), ['wecom-openclaw-plugin'], 'nothing else in extensions/ was touched');
}));

test('a new file and the directories made for it take the owner of the nearest existing ancestor, not of the uploaded copy', () => withFiles(dir => {
  // 2026-12-07: the uploaded copies were the packing Mac's uid (501); copyFile carried it over to the new plugin on V,
  // and OpenClaw refused to load it ("suspicious ownership"). As root this test reproduces that; otherwise every
  // owner is the test user's and it still checks the ancestor rule.
  const ext = path.join(dir, 'extensions'), plugin = path.join(ext, 'v-node-tool-guard');
  fs.mkdirSync(ext);
  const root = process.getuid() === 0;
  if (root) fs.chownSync(ext, 4321, 4322);
  const rel = ['index.js', 'core/policy.js'];
  const files = rel.map((r) => ({ vPath: path.join(plugin, r), before: null, after: hash(`${r}\n`) }));
  fs.mkdirSync(path.join(dir, 'files'));
  rel.forEach((r, i) => { const f = path.join(dir, 'files', String(i)); fs.writeFileSync(f, `${r}\n`); if (root) fs.chownSync(f, 501, 20); });
  fs.writeFileSync(path.join(dir, 'plan.json'), JSON.stringify({ files }));
  const run = remote('install', dir); assert.equal(run.status, 0, run.stderr);
  const want = { uid: fs.statSync(ext).uid, gid: fs.statSync(ext).gid };
  for (const p of [plugin, path.join(plugin, 'core'), ...files.map((f) => f.vPath)]) {
    const st = fs.statSync(p);
    assert.deepEqual({ uid: st.uid, gid: st.gid }, want, p);
  }
}));

test('undo keeps a created directory that something else has put a file into since', () => withFiles(dir => {
  const plugin = path.join(dir, 'extensions', 'v-session-relay');
  fs.mkdirSync(path.join(dir, 'extensions'));
  const files = [{ vPath: path.join(plugin, 'index.js'), before: null, after: hash('i\n') }];
  fs.mkdirSync(path.join(dir, 'files')); fs.writeFileSync(path.join(dir, 'files', '0'), 'i\n');
  fs.writeFileSync(path.join(dir, 'plan.json'), JSON.stringify({ files }));
  assert.equal(remote('install', dir).status, 0);
  fs.writeFileSync(path.join(plugin, 'notes.txt'), 'someone else\n');
  const run = remote('undo', dir); assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(fs.readdirSync(plugin), ['notes.txt']);
}));

// ---- components V updates itself (selfRev: v-map-cards, v-map) ------------------------------------
// The owner is resolved by name with `id` on V; here it is the test user (chown to oneself needs no root).
const ME = os.userInfo().username;
function selfRevPlan(dir, files, extra = {}) {
  fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
  files.forEach((f, i) => fs.writeFileSync(path.join(dir, 'files', String(i)), f.bytes));
  fs.writeFileSync(path.join(dir, 'plan.json'), JSON.stringify({ files: files.map(({ bytes, ...f }) => f), ...extra }));
}
const sr = (root, role, rev) => ({ component: 'v-map-cards', role, ...(rev ? { rev } : {}), owner: ME, root });

test('self-rev: a first install creates the root as the owner, files 0644 and directories 0755; undo removes it again', () => withFiles(dir => {
  const home = path.join(dir, 'home'), root = path.join(home, 'v-map-cards');
  fs.mkdirSync(home, { mode: 0o700 });
  const files = [
    { vPath: path.join(root, 'index.js'), before: null, after: hash('shell\n'), bytes: 'shell\n', selfRev: sr(root, 'shell') },
    { vPath: path.join(root, 'releases/0.1.0-a/impl.mjs'), before: null, after: hash('A\n'), bytes: 'A\n', selfRev: sr(root, 'rev', '0.1.0-a') },
    { vPath: path.join(root, 'current'), before: null, after: hash('0.1.0-a\n'), bytes: '0.1.0-a\n', selfRev: sr(root, 'pointer') },
  ];
  selfRevPlan(dir, files);
  const run = remote('install', dir); assert.equal(run.status, 0, run.stderr);
  const me = os.userInfo();
  for (const p of [root, path.join(root, 'releases'), path.join(root, 'releases/0.1.0-a')]) {
    const st = fs.statSync(p); assert.deepEqual([st.uid, st.mode & 0o777], [me.uid, 0o755], p);
  }
  for (const f of files) { const st = fs.statSync(f.vPath); assert.deepEqual([st.uid, st.mode & 0o777], [me.uid, 0o644], f.vPath); }
  assert.equal(remote('undo', dir).status, 0);
  assert.equal(fs.existsSync(root), false);
  assert.deepEqual(fs.readdirSync(home), []);
}));

test('self-rev: an existing group-writable directory and file become owner-writable only; undo restores their modes', () => withFiles(dir => {
  const root = path.join(dir, 'v-map'), rel = path.join(root, 'releases');
  fs.mkdirSync(rel, { recursive: true }); fs.chmodSync(root, 0o775); fs.chmodSync(rel, 0o777);
  const shell = path.join(root, 'index.js'); fs.writeFileSync(shell, 'old\n'); fs.chmodSync(shell, 0o664);
  const files = [
    { vPath: shell, before: hash('old\n'), after: hash('new\n'), bytes: 'new\n', selfRev: sr(root, 'shell') },
    { vPath: path.join(rel, '0.1.0-b/impl.mjs'), before: null, after: hash('B\n'), bytes: 'B\n', selfRev: sr(root, 'rev', '0.1.0-b') },
  ];
  selfRevPlan(dir, files);
  const run = remote('install', dir); assert.equal(run.status, 0, run.stderr);
  assert.equal(fs.statSync(shell).mode & 0o777, 0o644);
  assert.equal(fs.statSync(root).mode & 0o777, 0o755);
  assert.equal(fs.statSync(rel).mode & 0o777, 0o755);
  assert.equal(remote('undo', dir).status, 0);
  assert.equal(fs.readFileSync(shell, 'utf8'), 'old\n');
  assert.equal(fs.statSync(shell).mode & 0o777, 0o664);
  assert.equal(fs.statSync(root).mode & 0o777, 0o775);
  assert.equal(fs.statSync(rel).mode & 0o777, 0o777);
}));

test('self-rev: a rev V already staged itself (same bytes) is left alone; other components still refuse unexpected bytes', () => withFiles(dir => {
  const root = path.join(dir, 'v-map-cards'), revFile = path.join(root, 'releases/0.1.0-b/impl.mjs');
  fs.mkdirSync(path.dirname(revFile), { recursive: true }); fs.writeFileSync(revFile, 'B\n');
  fs.writeFileSync(path.join(root, 'current'), '0.1.0-a\n');
  const files = [
    { vPath: revFile, before: null, after: hash('B\n'), bytes: 'B\n', selfRev: sr(root, 'rev', '0.1.0-b') },
    { vPath: path.join(root, 'current'), before: hash('0.1.0-a\n'), after: hash('0.1.0-b\n'), bytes: '0.1.0-b\n', selfRev: sr(root, 'pointer') },
  ];
  selfRevPlan(dir, files);
  const run = remote('install', dir); assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /left alone: .*impl\.mjs/);
  assert.equal(fs.readFileSync(path.join(root, 'current'), 'utf8'), '0.1.0-b\n');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'undo.json'))).map((u) => path.basename(u.vPath)), ['current']);
  // The same situation without selfRev is still "V is not where this release starts".
  const plain = path.join(dir, 'plain'); fs.mkdirSync(plain);
  selfRevPlan(plain, [{ vPath: revFile, before: null, after: hash('B\n'), bytes: 'B\n' }, { vPath: path.join(root, 'current'), before: hash('0.1.0-a\n'), after: hash('0.1.0-c\n'), bytes: '0.1.0-c\n' }]);
  assert.notEqual(remote('check', plain).status, 0);
}));

test('self-rev: `current` V switched itself is refused by default; --v-current keep leaves it, take switches and undo puts V\'s back', () => withFiles(dir => {
  const root = path.join(dir, 'v-map-cards'), cur = path.join(root, 'current');
  const setup = (sub, vCurrent) => {
    const d = path.join(dir, sub); fs.mkdirSync(d);
    fs.mkdirSync(path.join(root, 'releases'), { recursive: true });
    fs.writeFileSync(cur, '0.1.0-mine\n'); // V switched to its own rev; the release expects 0.1.0-a
    fs.rmSync(path.join(root, 'releases/0.1.0-c'), { recursive: true, force: true });
    selfRevPlan(d, [
      { vPath: path.join(root, 'releases/0.1.0-c/impl.mjs'), before: null, after: hash('C\n'), bytes: 'C\n', selfRev: sr(root, 'rev', '0.1.0-c') },
      { vPath: cur, before: hash('0.1.0-a\n'), after: hash('0.1.0-c\n'), bytes: '0.1.0-c\n', selfRev: sr(root, 'pointer') },
    ], vCurrent ? { vCurrent } : {});
    return d;
  };
  let d = setup('refuse');
  let run = remote('install', d);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /names 0\.1\.0-mine \(V switched itself\).*switches to 0\.1\.0-c.*--v-current keep.*--v-current take/s);
  assert.equal(fs.existsSync(path.join(root, 'releases/0.1.0-c')), false, 'nothing installed');

  d = setup('keep', 'keep');
  run = remote('install', d); assert.equal(run.status, 0, run.stderr);
  assert.equal(fs.readFileSync(cur, 'utf8'), '0.1.0-mine\n', "V's choice stays");
  assert.equal(fs.readFileSync(path.join(root, 'releases/0.1.0-c/impl.mjs'), 'utf8'), 'C\n', 'the release rev is staged beside it');

  d = setup('take', 'take');
  run = remote('install', d); assert.equal(run.status, 0, run.stderr);
  assert.equal(fs.readFileSync(cur, 'utf8'), '0.1.0-c\n');
  assert.equal(remote('undo', d).status, 0);
  assert.equal(fs.readFileSync(cur, 'utf8'), '0.1.0-mine\n', "undo restores V's own pointer");
}));

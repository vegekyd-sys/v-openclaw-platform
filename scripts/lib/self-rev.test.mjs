// Components V updates itself (selfRev: v-map-cards, v-map): the table, parity,
// the release builder and the VLab target rules (docs/self-rev-components.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  COMPONENTS, VLAB_RUNTIME, assertSelfRevPlan, byId, parityPairs, resolveVDirs, selfRevComponents, selfRevFromPointerSha,
  selfRevInstallInfo, selfRevPath, vPathForTarget, captureSourceForTarget,
} from './runtime-components.mjs';
import { evaluateParity } from './parity.mjs';
import { SELF_REV_ROOTS, target as vlabTarget } from '../../lab/shared/files.mjs';
import { selfRevRelease } from '../self-rev-release.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const sha = (s) => createHash('sha256').update(s).digest('hex');
const V_HOME = '/home/openclaw/.openclaw';

test('the table: v-map-cards and the map node root are runtime components V updates itself, owned by openclaw', () => {
  assert.deepEqual(selfRevComponents().map((c) => [c.id, c.kind, c.v.fixed, c.vlab.fixed, c.selfRev.owner, c.absentOk, c.blocking]), [
    ['v-map-cards', 'runtime', `${V_HOME}/v-map-cards`, 'extensions/v-map-cards', 'openclaw', true, true],
    ['v-map', 'runtime', `${V_HOME}/v-map`, 'v-map', 'openclaw', true, true],
  ]);
  // Every other component keeps promote-to-v's ownership rule.
  assert.deepEqual(COMPONENTS.filter((c) => c.selfRev).map((c) => c.id), ['v-map-cards', 'v-map']);
  const vDirs = resolveVDirs('/opt/x/core', (g) => [g.replace('*', 'g')]);
  assert.equal(vPathForTarget('extensions/v-map-cards/releases/0.1.0-aa/impl.mjs', vDirs), `${V_HOME}/v-map-cards/releases/0.1.0-aa/impl.mjs`);
  assert.equal(vPathForTarget('extensions/v-map-cards/current', vDirs), `${V_HOME}/v-map-cards/current`);
  assert.equal(vPathForTarget('v-map/releases/0.1.0-bb/impl/impl.mjs', vDirs), `${V_HOME}/v-map/releases/0.1.0-bb/impl/impl.mjs`);
  // sync-vlab-from-v finds V's bytes in the capture.
  assert.equal(captureSourceForTarget('rel', 'v-map/current'), 'release/captured/rel.v-map/dist/current');
  assert.equal(captureSourceForTarget('rel', 'extensions/v-map-cards/index.js'), 'release/captured/rel.v-map-cards/dist/index.js');
});

test('paths: state, pointer, rev and shell; a state directory covers what is under it', () => {
  const cards = byId('v-map-cards');
  const map = byId('v-map');
  const role = (c, p) => selfRevPath(c, p).role;
  assert.equal(role(cards, 'current'), 'pointer');
  assert.equal(role(cards, './current'), 'pointer');
  assert.deepEqual(selfRevPath(cards, 'releases/0.1.0-bc21822d/impl.mjs'), { role: 'rev', rev: '0.1.0-bc21822d' });
  assert.equal(role(cards, 'index.js'), 'shell');
  assert.equal(role(cards, 'hotswap-shell.mjs'), 'shell');
  for (const p of ['history.log', '.current.tmp', '.current.123.tmp', 'releases/0.1.0-x.staging-77/impl.mjs']) assert.equal(role(cards, p), 'state', p);
  for (const p of ['last-good', 'history.log', 'current.1.2.tmp', 'last-good.1.2.tmp', 'releases/0.1.0-x.staging-9/impl/impl.mjs']) assert.equal(role(map, p), 'state', p);
  assert.deepEqual(selfRevPath(map, 'releases/0.1.0-36294977/impl/amap.mjs'), { role: 'rev', rev: '0.1.0-36294977' });
  assert.equal(role(cards, 'last-good'), 'shell', 'only the map root has last-good as state');
});

test('the pointer is recognised from its hash alone, with or without the newline', () => {
  assert.equal(selfRevFromPointerSha(sha('0.1.0-b\n'), ['0.1.0-a', '0.1.0-b'], sha), '0.1.0-b');
  assert.equal(selfRevFromPointerSha(sha('0.1.0-a'), ['0.1.0-a'], sha), '0.1.0-a');
  assert.equal(selfRevFromPointerSha(sha('0.1.0-z\n'), ['0.1.0-a'], sha), null);
  assert.equal(selfRevFromPointerSha(null, ['0.1.0-a'], sha), null);
});

test('VLab target rules (lab/shared/files.mjs) list the same self-rev roots and accept only their `current`', () => {
  assert.deepEqual(SELF_REV_ROOTS, selfRevComponents().map((c) => c.vlab.fixed));
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'self-rev-target-')));
  try {
    for (const t of ['extensions/v-map-cards/current', 'extensions/v-map-cards/releases/0.1.0-a/impl.mjs', 'v-map/current', 'v-map/releases/0.1.0-a/impl/impl.mjs', 'v-map/releases/0.1.0-a/manifest.json']) {
      assert.equal(vlabTarget(root, t), path.join(root, t), t);
    }
    for (const t of ['extensions/wecom-openclaw-plugin/current', 'openclaw/current', 'v-map/history.log', 'v-map/last-good', 'extensions/v-map-cards/releases/x/current']) {
      assert.throws(() => vlabTarget(root, t), undefined, t);
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('package check: current must name a shipped or present rev; state files never ship', () => {
  const f = (target, text) => ({ target, content: Buffer.from(text).toString('base64') });
  const rev = 'extensions/v-map-cards/releases/0.1.0-aa/impl.mjs';
  assertSelfRevPlan([f(rev, 'x'), f('extensions/v-map-cards/current', '0.1.0-aa\n')]);
  assertSelfRevPlan([f(rev, 'x')], {}); // a new rev without switching keeps `current`
  assertSelfRevPlan([f('extensions/v-map-cards/current', '0.1.0-aa\n')], { selfRev: { present: ['0.1.0-aa'] } });
  assert.throws(() => assertSelfRevPlan([f('extensions/v-map-cards/current', '0.1.0-bb\n'), f(rev, 'x')]), /switches to 0.1.0-bb/);
  assert.throws(() => assertSelfRevPlan([f('extensions/v-map-cards/current', '0.1.0-aa'), f(rev, 'x')]), /one line/);
  assert.throws(() => assertSelfRevPlan([f('extensions/v-map-cards/current', '../x\n')]), /one line/);
  assert.throws(() => assertSelfRevPlan([f('v-map/last-good', '0.1.0-aa\n')]), /V's own state/);
  // Other components are not touched by the check.
  assertSelfRevPlan([f('openclaw/dist/current', 'whatever')]);
});

test('promote info: owner, role and root on V; state is refused', () => {
  const vDirs = { 'v-map-cards': `${V_HOME}/v-map-cards`, 'v-map': `${V_HOME}/v-map` };
  assert.deepEqual(selfRevInstallInfo('extensions/v-map-cards/current', vDirs), { component: 'v-map-cards', role: 'pointer', owner: 'openclaw', root: `${V_HOME}/v-map-cards` });
  assert.deepEqual(selfRevInstallInfo('v-map/releases/0.1.0-a/impl/impl.mjs', vDirs), { component: 'v-map', role: 'rev', rev: '0.1.0-a', owner: 'openclaw', root: `${V_HOME}/v-map` });
  assert.equal(selfRevInstallInfo('extensions/wecom-openclaw-plugin/index.js', vDirs), null);
  assert.throws(() => selfRevInstallInfo('v-map/history.log', vDirs), /own state/);
});

// ---- parity -----------------------------------------------------------------------------------

const vDirsAll = { 'v-map-cards': `${V_HOME}/v-map-cards` };
const cardsPair = () => parityPairs({ vDirs: vDirsAll, only: ['v-map-cards'] });
const tree = (o) => new Map(Object.entries(o).map(([k, v]) => [k, v === null ? null : sha(v)]));
const SHELL = { 'index.js': 'shell', 'hotswap-shell.mjs': 'hs', 'surface.json': 's' };
const REV_A = { 'releases/0.1.0-a/impl.mjs': 'A', 'releases/0.1.0-a/surface.json': 's' };
const REV_B = { 'releases/0.1.0-b/impl.mjs': 'B', 'releases/0.1.0-b/surface.json': 's' };
const parity = (v, vlab, pending) => evaluateParity({ pairs: cardsPair(), trees: [{ v: v && tree(v), vlab: vlab && tree(vlab) }], ...(pending ? { pending } : {}) });

test('parity: identical self-rev directories are ALIGNED and report which rev each side runs', () => {
  const both = { ...SHELL, ...REV_A, current: '0.1.0-a\n' };
  const r = parity(both, both);
  assert.equal(r.state, 'ALIGNED');
  assert.deepEqual(r.findings, []);
  assert.deepEqual(r.selfRev, [{ component: 'v-map-cards', v: '0.1.0-a', vlab: '0.1.0-a', vOnly: [], vlabOnly: [], changedRevs: [], problems: [] }]);
});

test('parity: V staged and switched to its own rev -> advisory with the way to bring VLab along, not drift', () => {
  const vlab = { ...SHELL, ...REV_A, current: '0.1.0-a\n' };
  const v = { ...SHELL, ...REV_A, ...REV_B, current: '0.1.0-b\n' };
  const r = parity(v, vlab);
  assert.equal(r.state, 'ALIGNED');
  assert.deepEqual(r.findings.map((f) => [f.kind, f.target, f.selfRev, f.advisory]), [
    ['differs', 'extensions/v-map-cards/current', 'switched', true],
    ['only-on-v', 'extensions/v-map-cards/releases/0.1.0-b/impl.mjs', 'v-staged', true],
    ['only-on-v', 'extensions/v-map-cards/releases/0.1.0-b/surface.json', 'v-staged', true],
  ]);
  assert.deepEqual([r.selfRev[0].v, r.selfRev[0].vlab, r.selfRev[0].vOnly], ['0.1.0-b', '0.1.0-a', ['0.1.0-b']]);
  assert.match(r.selfRev[0].remedy, /capture-v\.mjs.*sync-vlab-from-v\.mjs/s);
});

test('parity: V switched back to a rev both sides have -> advisory; staged-only on V -> advisory', () => {
  const vlab = { ...SHELL, ...REV_A, ...REV_B, current: '0.1.0-b\n' };
  assert.deepEqual(parity({ ...vlab, current: '0.1.0-a\n' }, vlab).findings.map((f) => [f.kind, f.selfRev]), [['differs', 'switched']]);
  const staged = parity({ ...SHELL, ...REV_A, ...REV_B, current: '0.1.0-a\n' }, { ...SHELL, ...REV_A, current: '0.1.0-a\n' });
  assert.equal(staged.state, 'ALIGNED');
  assert(staged.findings.every((f) => f.selfRev === 'v-staged' && f.advisory));
});

test('parity: still drift -- a shell file, a changed file inside a rev both have, a pointer to a missing rev, VLab running a rev V lacks', () => {
  const base = { ...SHELL, ...REV_A, current: '0.1.0-a\n' };
  const shell = parity({ ...base, 'index.js': 'patched' }, base);
  assert.deepEqual([shell.state, shell.findings.map((f) => [f.kind, f.target, f.advisory ?? false])], ['DIVERGED', [['differs', 'extensions/v-map-cards/index.js', false]]]);
  const edited = parity({ ...base, 'releases/0.1.0-a/impl.mjs': 'edited in place' }, base);
  assert.deepEqual([edited.state, edited.findings.map((f) => f.target)], ['DIVERGED', ['extensions/v-map-cards/releases/0.1.0-a/impl.mjs']]);
  assert.deepEqual(edited.selfRev[0].changedRevs, ['0.1.0-a']);
  const dangling = parity({ ...base, current: '0.1.0-zzz\n' }, base);
  assert.equal(dangling.state, 'DIVERGED');
  assert.match(dangling.selfRev[0].problems.join(), /V's current names no rev/);
  const vlabAhead = parity(base, { ...base, ...REV_B, current: '0.1.0-b\n' });
  assert.equal(vlabAhead.state, 'DIVERGED');
  assert.match(vlabAhead.selfRev[0].problems.join(), /VLab runs 0\.1\.0-b, which V does not have/);
  // A rev only VLab has, which VLab does not run: harmless (stage cannot delete it), advisory.
  const stray = parity(base, { ...base, ...REV_B });
  assert.deepEqual([stray.state, stray.findings.map((f) => f.selfRev)], ['ALIGNED', ['vlab-staged', 'vlab-staged']]);
});

test('parity: first install, VLab lacks the plugin entirely -> its shell is drift (sync VLab from V)', () => {
  const r = parity({ ...SHELL, ...REV_A, current: '0.1.0-a\n' }, null);
  assert.equal(r.state, 'DIVERGED');
  assert.deepEqual(r.findings.filter((f) => !f.advisory).map((f) => f.target).sort(), Object.keys(SHELL).map((p) => `extensions/v-map-cards/${p}`).sort());
});

test('parity: a pending release that ships a rev and switches to it is AHEAD, judged strictly', () => {
  const v = { ...SHELL, ...REV_A, current: '0.1.0-a\n' };
  const vlab = { ...v, ...REV_B, current: '0.1.0-b\n' };
  const pending = new Map([
    ['extensions/v-map-cards/current', { plan: 'p', before: sha('0.1.0-a\n'), after: sha('0.1.0-b\n') }],
    ['extensions/v-map-cards/releases/0.1.0-b/impl.mjs', { plan: 'p', before: null, after: sha('B') }],
    ['extensions/v-map-cards/releases/0.1.0-b/surface.json', { plan: 'p', before: null, after: sha('s') }],
  ]);
  const r = parity(v, vlab, pending);
  assert.equal(r.state, 'AHEAD');
  assert(r.findings.every((f) => f.kind === 'pending'));
  assert.deepEqual(r.selfRev[0].problems, []);
});

test('parity: V-side state files never reach the comparison', () => {
  const both = { ...SHELL, ...REV_A, current: '0.1.0-a\n' };
  const r = parity({ ...both, 'history.log': 'v log', '.current.9.tmp': 'x' }, { ...both, 'history.log': 'vlab log' });
  assert.deepEqual([r.state, r.findings], ['ALIGNED', []]);
});

// ---- the release builder -------------------------------------------------------------------------

function built(args) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'self-rev-built-'));
  const res = JSON.parse(execFileSync(process.execPath, [path.join(repo, 'apps/v-map/build.mjs'), dir, ...args], { encoding: 'utf8' }));
  return { rev: res.rev, dir };
}

test('release builder: v-map-cards first release ships shell, one rev and current; targets under extensions/v-map-cards', () => {
  const b = built(['--cards']);
  try {
    const { plan, files } = selfRevRelease({ component: 'v-map-cards', id: 'map-cards-t1', built: b });
    assert.equal(plan.selfRev.rev, b.rev);
    assert.equal(plan.selfRev.switch, true);
    const targets = plan.files.map((f) => f.target);
    assert(targets.includes('extensions/v-map-cards/current'));
    assert(targets.includes('extensions/v-map-cards/index.js'));
    assert(targets.includes(`extensions/v-map-cards/releases/${b.rev}/impl.mjs`), 'card-tool.mjs ships renamed to impl.mjs');
    assert(!targets.some((t) => t.endsWith('card-tool.mjs')));
    assert(plan.files.every((f) => f.before === null && f.source.startsWith('lab/release-files/map-cards-t1/v-map-cards/')));
    assert.equal(files.find((f) => f.rel === 'current').bytes.toString(), `${b.rev}\n`);
  } finally { fs.rmSync(b.dir, { recursive: true, force: true }); }
});

test('release builder: VLab already holds the rev -> only current ships, rev listed as present; --keep-current ships no pointer', () => {
  const b = built(['--cards']);
  try {
    const onVlab = new Map();
    const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else onVlab.set(`extensions/v-map-cards/${path.relative(b.dir, p)}`, sha(fs.readFileSync(p))); } };
    walk(b.dir);
    const oldPointer = sha('0.0.9-old\n');
    const beforeOf = (t) => (t.endsWith('/current') ? oldPointer : onVlab.get(t) ?? null);
    const { plan } = selfRevRelease({ component: 'v-map-cards', id: 'x', built: b, beforeOf });
    assert.deepEqual(plan.files.map((f) => [f.target, f.before]), [['extensions/v-map-cards/current', oldPointer]]);
    assert.deepEqual(plan.selfRev.present, [b.rev]);
    // A new rev staged without switching: no pointer in the release.
    const fresh = selfRevRelease({ component: 'v-map-cards', id: 'y', built: b, keepCurrent: true });
    assert(!fresh.plan.files.some((f) => f.target.endsWith('/current')));
    assert.equal(fresh.plan.selfRev.switch, false);
    // Nothing left to release is an error, not an empty plan.
    assert.throws(() => selfRevRelease({ component: 'v-map-cards', id: 'z', built: b, beforeOf: (t) => onVlab.get(t) ?? null }), /nothing to release/);
  } finally { fs.rmSync(b.dir, { recursive: true, force: true }); }
});

test('release builder: the map root is byte-identical to what release.mjs stage makes on V (deterministic manifest)', async () => {
  const a = built(['--map-root']);
  const { stage } = await import('../../apps/v-map/mcp/release.mjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'self-rev-vmaproot-'));
  try {
    const staged = stage(path.join(repo, 'apps/v-map'), root);
    assert.equal(staged.rev, a.rev);
    const files = (d) => execFileSync('sh', ['-c', `cd "${d}" && find releases -type f | sort | xargs shasum -a 256`], { encoding: 'utf8' });
    assert.equal(files(root), files(a.dir), 'the rev V stages itself and the one a release ships are the same bytes');
    assert.equal(fs.existsSync(path.join(a.dir, 'history.log')), false, "the builder leaves V's state out");
    const { plan } = selfRevRelease({ component: 'v-map', id: 'map-root-t1', built: a });
    assert(plan.files.every((f) => f.target.startsWith('v-map/')));
    assert(plan.files.some((f) => f.target === `v-map/releases/${a.rev}/manifest.json`));
    assert(!plan.files.some((f) => /last-good|history/.test(f.target)));
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(a.dir, 'releases', a.rev, 'manifest.json'), 'utf8'))), ['rev', 'files']);
  } finally {
    fs.rmSync(a.dir, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('VLab runtime path of each self-rev root sits under the shared runtime', () => {
  for (const p of cardsPair()) assert.equal(p.vlab, `${VLAB_RUNTIME}/extensions/v-map-cards`);
});

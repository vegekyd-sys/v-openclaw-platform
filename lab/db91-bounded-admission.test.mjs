// lab/release-files/db91-bounded-admission: make V's restarts stop re-reading the 59 GB makaron agent
// database (2026-12-03 23:50 outage: 8-database full preflight after an unclean exit, 106 min down).
//  1. Bounded crash admission: after an unclean exit on the same kernel boot, a large database whose
//     previous receipt was a full check is admitted on bounded checks with a provisional proof; the
//     full check is owed and runs in the background verifier. A second crash before that check, a
//     reboot, a revocation, a small database or OPENCLAW_DB91_CRASH_ADMISSION=0 keep the full preflight.
//  2. The background verifier no longer re-checks a database whose full check is still current after
//     every Gateway start; owed checks (provisional, missing, revoked, old) still run.
//  3. The verifier's sequential pre-read is skipped for a database that cannot stay in the page cache.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath, pathToFileURL} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const release = path.join(here, 'release-files', 'db91-bounded-admission');
// V's bytes before this change (identical to lab/release-files/db91-lifecycle-proof, PR #655).
const production = path.join(here, 'release-files', 'db91-lifecycle-proof');
const MODULES = ['db91-integrity-bootstrap.mjs', 'db91-restart-carry.mjs', 'db91-integrity-gate.mjs'];
const HASH = (value) => createHash('sha256').update(value).digest('hex');
const linux = fs.existsSync('/proc/sys/kernel/random/boot_id') && fs.existsSync('/proc/self/stat');
if (!linux) test('db91 lifecycle tests need Linux /proc', {skip: 'run on VLab: vlab.mjs candidate --plan lab/candidate/db91-bounded-admission-unit.plan.json'}, () => {});
const ltest = linux ? test : () => {};

function makeDist(source) {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'db91-bounded-dist-'));
  for (const name of MODULES) fs.copyFileSync(path.join(source, name), path.join(dist, name));
  fs.copyFileSync(path.join(release, 'db91-read-ahead.mjs'), path.join(dist, 'db91-read-ahead.mjs'));
  fs.mkdirSync(path.join(dist, 'state'));
  fs.writeFileSync(path.join(dist, 'state', 'openclaw-database-verify.worker.js'), fs.readFileSync(path.join(here, '..', 'experiments', 'db91-integrity-gate', 'fixture-verify-worker.mjs'), 'utf8').replace("from './gate.mjs'", "from '../db91-integrity-gate.mjs'"));
  return dist;
}
const dist = makeDist(release);
const candidate = process.env.VLAB_CANDIDATE_RUNTIME;
for (const name of ['db91-integrity-gate.mjs', 'db91-integrity-bootstrap.mjs']) {
  const source = candidate ? path.join(candidate, 'openclaw/dist', name)
    : path.join(here, 'release-files/db91-profile-boundary', name);
  fs.copyFileSync(source, path.join(dist, name));
}
const prodDist = makeDist(production);
const gate = await import(pathToFileURL(path.join(dist, 'db91-integrity-gate.mjs')).href);
const carry = await import(pathToFileURL(path.join(dist, 'db91-restart-carry.mjs')).href);
const readAhead = await import(pathToFileURL(path.join(dist, 'db91-read-ahead.mjs')).href);

function state(t, {rows = 1} = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'db91-bounded-state-')));
  const file = path.join(root, 'agents', 'makaron', 'agent', 'openclaw-agent.sqlite');
  fs.mkdirSync(path.dirname(file), {recursive: true});
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; CREATE TABLE schema_meta (meta_key TEXT PRIMARY KEY, role TEXT, agent_id TEXT, schema_version INTEGER); CREATE TABLE t (x); CREATE INDEX t_x ON t(x); PRAGMA user_version = 19;");
  db.prepare("INSERT INTO schema_meta VALUES ('primary', 'agent', 'makaron', 19)").run();
  for (let i = 0; i < rows; i++) db.prepare('INSERT INTO t VALUES (?)').run(String(i).padEnd(5000, 'a'));
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  db.close();
  const config = path.join(root, 'openclaw.json');
  fs.writeFileSync(config, JSON.stringify({agents: {entries: {makaron: {agentDir: path.dirname(file)}}}}));
  const counter = path.join(root, 'full-checks.log');
  // The fixture database is tiny; treat it as large unless a test sets the threshold.
  const env = {OPENCLAW_STATE_DIR: root, OPENCLAW_DB91_INTEGRITY_ENABLE: '1', OPENCLAW_DB91_INTEGRITY_STATE_ROOT: root, OPENCLAW_CONFIG_PATH: config, DB91_TEST_COUNTER_FILE: counter, OPENCLAW_DB91_CRASH_ADMISSION_MIN_BYTES: '0'};
  const base = path.join(root, '.db91-integrity');
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  return {root, file, env, base, counter, checks: () => (fs.existsSync(counter) ? fs.readFileSync(counter, 'utf8').trim().split('\n').filter(Boolean).length : 0)};
}
const argv = ['node', '/opt/openclaw/core/dist/index.js', 'gateway', '--port', '22793'];

function bootChild(dir, env, {exit = 'clean'} = {}) {
  const script = `
    const {bootstrapGatewayIntegrity} = await import(${JSON.stringify(pathToFileURL(path.join(dir, 'db91-integrity-bootstrap.mjs')).href)});
    const env = {...process.env};
    const result = await bootstrapGatewayIntegrity({argv: ${JSON.stringify(argv)}, env, distDir: ${JSON.stringify(dir)}});
    (await import('node:fs')).writeSync(1, JSON.stringify({result, epoch: env.OPENCLAW_DB91_INTEGRITY_EPOCH ?? null, dir: env.OPENCLAW_DB91_INTEGRITY_DIR ?? null}));
    ${exit === 'crash' ? "process.kill(process.pid, 'SIGKILL');" : ''}`;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], {env: {...env}, encoding: 'utf8', timeout: 20_000});
  assert.equal(run.error, undefined);
  if (!run.stdout) return {refused: true, stderr: run.stderr};
  return {...JSON.parse(run.stdout), stderr: run.stderr};
}
const receiptOf = (s, boot) => JSON.parse(fs.readFileSync(path.join(boot.dir, HASH(s.file) + '.json'), 'utf8'));
const gateEnv = (boot) => ({OPENCLAW_DB91_INTEGRITY_EPOCH: boot.epoch, OPENCLAW_DB91_INTEGRITY_DIR: boot.dir});

// A lifecycle whose preflight checked makaron in full, then crashed (SIGKILL: no clean-exit.json).
function fullCheckThenCrash(s, dir = dist) {
  const first = bootChild(dir, s.env, {exit: 'crash'});
  assert.match(first.stderr, /full check for 1/);
  assert.equal(receiptOf(s, first).source, 'native-verifier-child');
  return first;
}

// ---------------------------------------------------------------------------------------------- 1

ltest('after a crash on the same boot a large database is admitted on bounded checks, not a full preflight', (t) => {
  const s = state(t);
  const crashed = fullCheckThenCrash(s);
  const checks = s.checks();
  const next = bootChild(dist, s.env);
  assert.match(next.stderr, /clean-restart carry: 1\/1 .*"\*":"previous-exit-not-clean"/);
  assert.match(next.stderr, /bounded crash admission: makaron admitted on bounded checks/);
  assert.match(next.stderr, /admission proofs 1\/1/);
  assert.equal(s.checks(), checks, 'no full check before admission');
  const receipt = receiptOf(s, next);
  assert.equal(receipt.source, gate.PROVISIONAL_SOURCE);
  assert.equal(receipt.provisional, true);
  assert.equal(receipt.checkedAt, receiptOf(s, crashed).checkedAt, 'the age of the last full check is kept, never refreshed');
  assert.equal(receipt.carriedFrom, crashed.epoch);
  // every process of this lifecycle reuses it: no full check on an opening thread
  let full = 0;
  const db = new DatabaseSync(s.file);
  try {gate.verifyCurrentAgentDatabase({db, filename: s.file, agentId: 'makaron', schemaSql: '', options: {}, env: gateEnv(next), verifyFull: () => { full++; }, verifyContracts: () => {}});} finally {db.close();}
  assert.equal(full, 0);
  // and the background verifier owes it a full check
  assert.deepEqual(gate.verificationDue(s.file, {env: gateEnv(next)}), {due: true, reason: 'provisional'});
});

ltest('V\'s current bytes check the same database in full before admission (the 2026-12-03 outage path)', (t) => {
  const s = state(t);
  fullCheckThenCrash(s, prodDist);
  const checks = s.checks();
  const next = bootChild(prodDist, s.env);
  assert.match(next.stderr, /clean-restart carry: 0\/1 .*"\*":"previous-exit-not-clean"/);
  assert.equal(s.checks(), checks + 1);
});

ltest('a second crash before the owed full check completes means a full preflight', (t) => {
  const s = state(t);
  fullCheckThenCrash(s);
  const provisional = bootChild(dist, s.env, {exit: 'crash'});
  assert.equal(receiptOf(s, provisional).provisional, true);
  const checks = s.checks();
  const next = bootChild(dist, s.env);
  assert.match(next.stderr, /clean-restart carry: 0\/1 .*"makaron":"provisional-receipt-after-unclean-exit"/);
  assert.equal(s.checks(), checks + 1);
  assert.equal(receiptOf(s, next).source, 'native-verifier-child', 'the full preflight replaces the provisional proof');
});

ltest('a clean restart before the owed check completes carries the proof as still provisional', (t) => {
  const s = state(t);
  fullCheckThenCrash(s);
  bootChild(dist, s.env); // provisional, then exits cleanly
  const checks = s.checks();
  const next = bootChild(dist, s.env);
  assert.match(next.stderr, /clean-restart carry: 1\/1 /);
  assert.equal(s.checks(), checks);
  assert.equal(receiptOf(s, next).provisional, true);
  assert.equal(gate.verificationDue(s.file, {env: gateEnv(next)}).due, true);
});

ltest('a full check replaces the provisional proof', (t) => {
  const s = state(t);
  fullCheckThenCrash(s);
  const next = bootChild(dist, s.env);
  const env = gateEnv(next);
  const db = new DatabaseSync(s.file, {readOnly: true});
  let proof;
  try {
    const ticket = gate.beginNativeVerification(db, s.file, {env, expectedFileIdentity: gate.captureNativeVerificationFile(s.file, {env})});
    proof = gate.finishNativeVerification(db, s.file, ticket, {env});
  } finally {db.close();}
  assert.equal(gate.publishVerificationProof(proof, s.file, {env}), true);
  assert.equal(receiptOf(s, next).source, 'native-verifier-child');
  assert.equal(receiptOf(s, next).provisional, undefined);
  assert.equal(gate.verificationDue(s.file, {env}).due, false);
});

ltest('small databases, a reboot, a revocation, a changed schema, a truncated file or the off switch keep the full preflight', async (t) => {
  const cases = {
    'below the size threshold': {env: {OPENCLAW_DB91_CRASH_ADMISSION_MIN_BYTES: String(1024 ** 3)}, reason: /"makaron":"previous-exit-not-clean"/},
    'default threshold (1 GiB)': {env: {OPENCLAW_DB91_CRASH_ADMISSION_MIN_BYTES: ''}, reason: /"makaron":"previous-exit-not-clean"/},
    'switched off': {env: {OPENCLAW_DB91_CRASH_ADMISSION: '0'}, reason: /"\*":"previous-exit-not-clean"/},
    'host rebooted': {mutate: (s, crashed) => {
      const file = path.join(crashed.dir, 'lifecycle.json');
      const lifecycle = JSON.parse(fs.readFileSync(file, 'utf8'));
      fs.rmSync(file); fs.writeFileSync(file, JSON.stringify({...lifecycle, bootId: '99999999-2222-3333-4444-555555555555'}), {mode: 0o600});
    }, reason: /"\*":"host-rebooted"/},
    'revoked in the crashed lifecycle': {mutate: (s, crashed) => gate.invalidateVerification(s.file, {env: gateEnv(crashed), reason: 'native-terminal-failure'}), reason: /"makaron":"(no-receipt|receipt-revoked-or-foreign)"/},
    'schema changed': {mutate: (s) => { const db = new DatabaseSync(s.file); db.exec('CREATE TABLE added (y); PRAGMA wal_checkpoint(TRUNCATE)'); db.close(); }, reason: /"makaron":"identity-changed"/},
    // a damaged file is not admitted on bounded checks; the full preflight then refuses admission
    'file truncated': {mutate: (s) => { const size = fs.statSync(s.file).size; fs.truncateSync(s.file, size - 4096 * 2); }, reason: /"makaron":"(bounded-check-failed:file-truncated|file-shrunk)"/, refused: true},
  };
  for (const [name, c] of Object.entries(cases)) {
    await t.test(name, (t) => {
      const s = state(t, {rows: 40});
      const env = {...s.env, ...c.env};
      const crashed = bootChild(dist, env, {exit: 'crash'});
      c.mutate?.(s, crashed);
      const checks = s.checks();
      const next = bootChild(dist, env);
      assert.match(next.stderr, /clean-restart carry: 0\/1 /);
      assert.match(next.stderr, c.reason);
      assert.doesNotMatch(next.stderr, /bounded crash admission/);
      assert.equal(s.checks(), checks + 1, 'checked in full before admission');
      assert.equal(Boolean(next.refused), Boolean(c.refused));
      if (c.refused) assert.match(next.stderr, /DB91 preflight rejected 1 database\(s\); Gateway was not admitted/);
    });
  }
});

ltest('bounded checks refuse a malformed header, an unaligned file and a truncated file with an empty WAL', (t) => {
  const s = state(t, {rows: 200});
  const db = new DatabaseSync(s.file, {readOnly: true});
  try {assert.equal(carry.boundedAdmissionRefusal(db, s.file), null);} finally {db.close();}
  const copy = (mutate) => {
    const file = path.join(s.root, `copy-${Math.random().toString(16).slice(2)}.sqlite`);
    fs.copyFileSync(s.file, file);
    const handle = new DatabaseSync(file, {readOnly: true});
    try {mutate(file); return carry.boundedAdmissionRefusal(handle, file);} finally {handle.close();}
  };
  assert.equal(copy((file) => fs.truncateSync(file, fs.statSync(file).size - 4096)), 'file-truncated');
  assert.equal(copy((file) => fs.truncateSync(file, fs.statSync(file).size - 100)), 'file-not-page-aligned');
  assert.equal(copy((file) => { const fd = fs.openSync(file, 'r+'); fs.writeSync(fd, Buffer.from('NotSQLite'), 0, 9, 0); fs.closeSync(fd); }), 'header-magic');
  // a non-empty WAL may hold the pages a crashed checkpoint had not yet written: the header comparison
  // is not conclusive then (SQLite itself decides, and an error it raises is a refusal, never a throw)
  assert.notEqual(copy((file) => { fs.truncateSync(file, fs.statSync(file).size - 4096); fs.writeFileSync(file + '-wal', Buffer.alloc(32)); }), 'file-truncated');
});

// ---------------------------------------------------------------------------------------------- 2

ltest('the background verifier skips a database whose full check is current and runs owed ones', (t) => {
  const s = state(t);
  const first = bootChild(dist, s.env); // full preflight, exits cleanly
  const next = bootChild(dist, s.env); // carried
  const env = gateEnv(next);
  const checkedAt = receiptOf(s, first).checkedAt;
  assert.equal(receiptOf(s, next).source, 'carried-clean-restart');
  const fresh = gate.verificationDue(s.file, {env});
  assert.equal(fresh.due, false);
  assert.equal(fresh.dueAt, checkedAt + gate.VERIFY_DUE_MS);
  assert.equal(gate.VERIFY_DUE_MS < gate.MAX_AGE_MS, true, 'due before the carry expires');
  assert.equal(gate.verificationDue(s.file, {env, now: checkedAt + gate.VERIFY_DUE_MS}).due, true, 'due at 22 h');
  assert.equal(gate.verificationDue(s.file, {env: {...env, OPENCLAW_DB91_VERIFY_DUE_MS: '1000'}, now: checkedAt + 2000}).due, true);
  assert.deepEqual(gate.verificationDue(s.file, {env: {...env, OPENCLAW_DB91_VERIFY_SKIP_FRESH: '0'}}), {due: true, reason: 'skip-disabled'});
  assert.deepEqual(gate.verificationDue(s.file, {env: {}}), {due: true, reason: 'gate-off'});
  gate.invalidateVerification(s.file, {env, reason: 'test'});
  assert.equal(gate.verificationDue(s.file, {env}).due, true, 'revoked or missing');
});

ltest('the shipped verifier plans by receipt age and keeps the daily cadence', () => {
  // Its behaviour against a real Gateway is in lab/candidate/db91-bounded-admission.mjs.
  const source = fs.readFileSync(path.join(release, 'openclaw-database-verify-a3Yme38Y.js'), 'utf8');
  assert.match(source, /verificationDue as db91VerificationDue \} from "\.\/db91-integrity-gate\.mjs"/);
  assert.match(source, /const plan = db91PlanVerification\(collectOpenClawDatabaseVerifyTargets\(options\)\);/);
  assert.match(source, /target\.kind === "agent" \? db91VerificationDue\(target\.path, \{ now \}\) : \{ due: true \}/, 'only agent databases are deferred');
  assert.match(source, /schedule\(OPENCLAW_DATABASE_VERIFY_INITIAL_DELAY_MS\);/, 'still runs 5 min after start for owed checks');
  assert.match(source, /Math\.min\(OPENCLAW_DATABASE_VERIFY_INTERVAL_MS, Math\.max\(DB91_VERIFY_MIN_DELAY_MS, nextDueAt - now\)\)/, 'never later than daily');
});

// ---------------------------------------------------------------------------------------------- 3

ltest('the pre-read is skipped for a database larger than the memory fraction', async (t) => {
  const s = state(t, {rows: 20000}); // ~100 MB
  const env = {OPENCLAW_DB91_READ_AHEAD_ENABLE: '1', OPENCLAW_DB91_INTEGRITY_STATE_ROOT: s.root};
  const size = fs.statSync(s.file).size;
  const read = await readAhead.readAheadDatabase(s.file, {env, maxBytes: size});
  assert.equal(read.bytes, size);
  assert.deepEqual(await readAhead.readAheadDatabase(s.file, {env, maxBytes: size - 1}), {enabled: true, skippedLarge: true, bytes: 0, ms: 0, maxBytes: size - 1});
  assert.equal(readAhead.readAheadByteLimit({}, 64 * 2 ** 30), 32 * 2 ** 30);
  assert.equal(readAhead.readAheadByteLimit({OPENCLAW_DB91_READ_AHEAD_MAX_MEMORY_FRACTION: '2'}, 64 * 2 ** 30), 128 * 2 ** 30);
  assert.equal(readAhead.readAheadByteLimit({OPENCLAW_DB91_READ_AHEAD_MAX_MEMORY_FRACTION: 'x'}, 64 * 2 ** 30), 32 * 2 ** 30);
});

// ---------------------------------------------------------------------------------------------- unchanged

ltest('clean restarts carry as before and a first boot checks in full', (t) => {
  const s = state(t);
  const a = bootChild(dist, s.env);
  assert.match(a.stderr, /clean-restart carry: 0\/1 .*no-previous-lifecycle/);
  assert.equal(s.checks(), 1);
  const b = bootChild(dist, s.env);
  assert.match(b.stderr, /clean-restart carry: 1\/1 .*\{\}/);
  assert.doesNotMatch(b.stderr, /bounded crash admission/);
  assert.equal(receiptOf(s, b).provisional, undefined);
  assert.equal(s.checks(), 1);
});

// A CLI invoked by a Gateway can inherit its lifecycle even after selecting
// a disposable state root. Only the owning profile may change the fence.
test('profile CLI cannot revoke the parent or publish a foreign receipt', (t) => {
  const parent = state(t);
  const profile = state(t);
  const epoch = '00000000-0000-4000-8000-000000000001';
  const directory = path.join(parent.base, epoch);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const env = { ...parent.env, OPENCLAW_STATE_DIR: parent.root,
    OPENCLAW_DB91_INTEGRITY_EPOCH: epoch, OPENCLAW_DB91_INTEGRITY_DIR: directory };
  const parentDb = new DatabaseSync(parent.file);
  t.after(() => parentDb.close());
  const ticket = gate.beginVerification(parentDb, parent.file, 'makaron', { env });
  gate.recordSuccessfulVerification(parentDb, parent.file, 'makaron', { env, ticket });
  gate.rememberConnection(parentDb, parent.file, { env });
  const snapshot = () => fs.readdirSync(directory).sort().map(name => [name, HASH(fs.readFileSync(path.join(directory, name)))]);
  const before = snapshot();
  assert.equal(before.length, 1);
  const script = `
    const gate = await import(${JSON.stringify(pathToFileURL(path.join(dist, 'db91-integrity-gate.mjs')).href)});
    gate.invalidateAllVerifications({reason: 'exclusive-maintenance'});`;
  const foreign = {...env, ...profile.env, OPENCLAW_STATE_DIR: profile.root};
  // A legitimate proof for the other database must stay in its own lifecycle.
  const profileDir = path.join(profile.base, epoch);
  fs.mkdirSync(profileDir, { recursive: true, mode: 0o700 });
  const isolated = {env: {...foreign, OPENCLAW_DB91_INTEGRITY_DIR: profileDir}};
  const profileDb = new DatabaseSync(profile.file);
  t.after(() => profileDb.close());
  const profileTicket = gate.beginVerification(profileDb, profile.file, 'makaron', isolated);
  const proof = gate.finishVerification(profileDb, profile.file, 'makaron', {...isolated, ticket: profileTicket});
  assert.equal(gate.publishVerificationProof(proof, profile.file, isolated), true);
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], {env: foreign, encoding: 'utf8'});
  assert.equal(child.status, 1);
  assert.match(child.stderr, /DB91 integrity lifecycle does not match/);
  for (const override of [profile.env, {OPENCLAW_STATE_DIR: profile.root}, foreign,
    {OPENCLAW_DB91_INTEGRITY_EPOCH: epoch.replace(/1$/, '2')}]) {
    const options = {env: {...env, ...override}};
    assert.throws(() => gate.invalidateVerification(parent.file, options), /lifecycle does not match/);
    assert.throws(() => gate.publishVerificationProof(proof, profile.file, options), /lifecycle does not match/);
  }
  assert.deepEqual(snapshot(), before);
  gate.assertConnectionUsable(parentDb, parent.file, {env});
  gate.invalidateAllVerifications({env, reason: 'exclusive-maintenance'});
  assert.throws(() => gate.assertConnectionUsable(parentDb, parent.file, {env}), /revoked/);
});

test('gateway rejects a mixed profile before creating a lifecycle or collecting databases', t => {
  const parent = state(t);
  const profile = state(t);
  const epoch = '00000000-0000-4000-8000-000000000001';
  for (const selected of [parent, profile]) {
    const run = bootChild(dist, {...profile.env, OPENCLAW_DB91_INTEGRITY_STATE_ROOT: selected.root,
      OPENCLAW_DB91_INTEGRITY_EPOCH: epoch, OPENCLAW_DB91_INTEGRITY_DIR: path.join(parent.base, epoch),
      OPENCLAW_CONFIG_PATH: path.join(profile.root, 'missing.json')});
    assert.equal(run.refused, true);
    assert.match(run.stderr, /lifecycle does not match/);
    assert.doesNotMatch(run.stderr, /preflight start/);
    assert.equal(fs.existsSync(selected.base), false);
  }
});

ltest('foreign analysis leaves all eight proofs reusable on the next clean restart', t => {
  const parent = state(t);
  const profile = state(t);
  for (let i = 1; i < 8; i++) {
    const agent = 'fixture-' + i;
    const file = path.join(parent.root, 'agents', agent, 'agent', 'openclaw-agent.sqlite');
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.copyFileSync(parent.file, file);
    const db = new DatabaseSync(file);
    try { db.prepare('UPDATE schema_meta SET agent_id=?').run(agent); } finally { db.close(); }
  }
  const first = bootChild(dist, parent.env);
  assert.equal(first.result.admitted, 8);
  assert.equal(parent.checks(), 8);
  const cli = spawnSync(process.execPath, ['--input-type=module', '-e',
    `const gate = await import(${JSON.stringify(pathToFileURL(path.join(dist, 'db91-integrity-gate.mjs')).href)});
     gate.invalidateAllVerifications({reason: 'exclusive-maintenance'});`],
    {env: {...profile.env, ...gateEnv(first)}, encoding: 'utf8'});
  assert.match(cli.stderr, /lifecycle does not match/);
  const child = bootChild(dist, profile.env);
  assert.equal(child.result.admitted, 1);
  assert.equal(profile.checks(), 1);
  const next = bootChild(dist, parent.env);
  assert.equal(next.result.carried, 8);
  assert.equal(next.result.admitted, 8);
  assert.equal(parent.checks(), 8);
  gate.invalidateAllVerifications({env: gateEnv(next), reason: 'exclusive-maintenance'});
  const maintenance = bootChild(dist, parent.env);
  assert.equal(maintenance.result.carried, 0);
  assert.equal(parent.checks(), 16);
});

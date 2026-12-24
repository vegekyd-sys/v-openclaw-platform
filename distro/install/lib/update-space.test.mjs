import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { fingerprint } from './vctl.mjs';

const script = fileURLToPath(new URL('./update-space.py', import.meta.url));
function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'upgrade-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = rel => path.join(root, rel);
  const put = (rel, s) => {
    fs.mkdirSync(path.dirname(file(rel)), { recursive: true });
    fs.writeFileSync(file(rel), s);
  };
  const config = '.openclaw/openclaw.json';
  const db = '.openclaw/agents/a/agent/openclaw-agent.sqlite';
  const media = '.openclaw/workspace/video';
  const info = { openclawSchema: { state: 15, agent: 19 }, upstream: { openclaw: '1' } };
  for (const version of ['old', 'next']) put(version + '/.installed.json', JSON.stringify({ version, ...info }));
  put(config, 'old');
  put(db, 'old db');
  put(db + '-wal', 'old wal');
  put('.openclaw/state/openclaw.sqlite', 'state');
  put(media, 'video');
  put('etc/install.env', 'settings');
  const run = (action, mode = 'compact') => spawnSync('python3', [script, action, mode, file('old'), file('next'), file('out')], {
    env: { ...process.env, V_HOME: root, V_ETC: file('etc') }, encoding: 'utf8'
  });
  return { put, file, run, config, db, media, info };
}

test('compact protects primary SQLite, WAL and settings; config rollback keeps newer data and workspace', t => {
  const { run, file, put, config, db, media } = fixture(t);
  const r = run('save');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.statSync(file('out')).mode & 0o777, 0o700);
  for (const f of [config, db, db + '-wal', '.openclaw/state/openclaw.sqlite', 'etc/install.env'])
    assert.deepEqual(fs.readFileSync(file('out/' + f)), fs.readFileSync(file(f)));
  for (const f of [media, 'state.tar']) assert.equal(fs.existsSync(file('out/' + f)), false);
  put(config, 'new');
  put(db, 'new');
  put(media, 'edited');
  assert.equal(run('restore-config').status, 0);
  assert.equal(fs.readFileSync(file(config), 'utf8'), 'old');
  assert.equal(fs.readFileSync(file(db), 'utf8'), 'new');
  assert.equal(fs.readFileSync(file(media), 'utf8'), 'edited');
  assert.notEqual(run('save').status, 0);
  put('out/' + config, 'damaged');
  assert.notEqual(run('restore-config').status, 0);
});

test('unknown/different schemas and changed upstream never opt in', t => {
  const { run, put, info } = fixture(t);
  for (const delta of [{ openclawSchema: {} }, { openclawSchema: { state: 15, agent: 20 } }, { upstream: { openclaw: '2' } }]) {
    put('next/.installed.json', JSON.stringify({ ...info, ...delta }));
    assert.match(run('check').stderr, /identical known/);
  }
});

test('refuse symlink in selected path before copying', t => {
  const { run, file, db, config } = fixture(t);
  fs.unlinkSync(file(db));
  fs.symlinkSync(file(config), file(db));
  assert.match(run('save').stderr, /symlink/);
  assert.equal(fs.existsSync(file('out')), false);
});

test('full mode budgets both copies; compact does not charge for media', t => {
  const { file, run, media } = fixture(t);
  fs.truncateSync(file(media), 2 ** 42);
  assert.match(run('check', 'full').stderr, /insufficient space/);
  assert.equal(JSON.parse(run('check').stdout).bytes < 1024, true);
});

test('fingerprinting streams the entire large file including last byte', t => {
  const { file, media } = fixture(t);
  fs.truncateSync(file(media), 2 ** 21);
  fs.appendFileSync(file(media), 'last');
  const hash = createHash('sha256').update(fs.readFileSync(file(media))).digest('hex');
  assert.equal(fingerprint(file('.openclaw/workspace'), file('.openclaw')).workspaceFiles.video, hash);
});

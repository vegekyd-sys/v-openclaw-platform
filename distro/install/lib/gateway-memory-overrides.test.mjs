// system.control files made by `systemctl set-property` must not keep overriding the unit's ceiling.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { memoryOverrideFiles, removeGatewayMemoryOverrides } from './gateway-memory-overrides.mjs';

const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'v-mem-ovr-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const put = (dir, name, text) => { const d = path.join(dir, 'openclaw-gateway.service.d'); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, name), text); };

test('only files that set a memory ceiling are considered', (t) => {
  const root = tmp(t);
  put(root, '50-MemoryHigh.conf', '[Service]\nMemoryHigh=26843545600\n');
  put(root, '50-MemoryMax.conf', '[Service]\nMemoryMax=28991029248\n');
  put(root, '50-MemorySwapMax.conf', '[Service]\nMemorySwapMax=0\n');
  put(root, 'unrelated.conf', '[Service]\nCPUQuota=50%\n');
  assert.deepEqual(memoryOverrideFiles(root).map((f) => path.basename(f.file)), ['50-MemoryHigh.conf', '50-MemoryMax.conf']);
  assert.deepEqual(memoryOverrideFiles(path.join(root, 'missing')), []);
});

test('removal backs the files up, deletes them, and is idempotent', (t) => {
  const root = tmp(t);
  const backup = path.join(root, 'backup');
  put(root, '50-MemoryHigh.conf', '# set by systemctl set-property\n[Service]\nMemoryHigh=25G\n');
  put(root, '50-MemoryMax.conf', '[Service]\nMemoryMax=27G\n');
  put(root, '50-MemorySwapMax.conf', '[Service]\nMemorySwapMax=0\n');
  const removed = removeGatewayMemoryOverrides({ root, backupDir: backup });
  assert.equal(removed.length, 2);
  assert.deepEqual(memoryOverrideFiles(root), []);
  assert.ok(fs.existsSync(path.join(root, 'openclaw-gateway.service.d', '50-MemorySwapMax.conf')), 'other properties are left alone');
  assert.match(fs.readFileSync(path.join(backup, '50-MemoryHigh.conf'), 'utf8'), /MemoryHigh=25G/);
  assert.match(fs.readFileSync(path.join(backup, '50-MemoryMax.conf'), 'utf8'), /MemoryMax=27G/);
  assert.deepEqual(removeGatewayMemoryOverrides({ root, backupDir: backup }), []);
});

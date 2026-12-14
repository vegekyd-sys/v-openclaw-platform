// The Gateway's MemoryHigh / MemoryMax (gateway-memory.mjs): 车脉 2026-12-14, one ffmpeg with 33 HEVC
// sources ran a 32G machine out of memory with no ceiling on the Gateway unit; it thrashed for an hour
// instead of the kernel killing the ffmpeg.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { gatewayMemoryLimits, parseMemory } from './gateway-memory.mjs';

const here = path.dirname(new URL(import.meta.url).pathname);
const KB = 1024, GIB = 1024 ** 3;
const gib = (mib) => mib / 1024;

test('车脉 32G machine (MemTotal 32147000 kB): High about 24-25G, Max about 26-27G (78% / 85%)', () => {
  const l = gatewayMemoryLimits(32147000 * KB);
  assert.ok(gib(l.highMiB) > 23.5 && gib(l.highMiB) < 25.5, l.high);
  assert.ok(gib(l.maxMiB) > 26 && gib(l.maxMiB) < 27.5, l.max);
  assert.ok(l.totalMiB - l.maxMiB >= 2048, 'at least 2G left to sshd and the rest');
  assert.match(l.high, /^\d+M$/);
});

test("V's 61G machine lands on V's own drop-ins (MemoryHigh=48G, MemoryMax=52G)", () => {
  const l = gatewayMemoryLimits(64418856 * KB);
  assert.ok(Math.abs(gib(l.highMiB) - 48) < 0.5, l.high);
  assert.ok(Math.abs(gib(l.maxMiB) - 52) < 0.5, l.max);
});

test('small machines: Max keeps 75% for the Gateway (its heap alone is 2G), High stays 1G below Max', () => {
  for (const g of [3.8, 7.7, 15.6]) {
    const l = gatewayMemoryLimits(g * GIB);
    assert.ok(l.maxMiB >= Math.floor(l.totalMiB * 0.75), `${g}G: ${l.max}`);
    assert.ok(l.maxMiB - l.highMiB >= 1024, `${g}G: ${l.high} / ${l.max}`);
    assert.ok(l.maxMiB < l.totalMiB, `${g}G: ${l.max}`);
  }
});

test('install.env overrides: sizes, percentages, infinity', () => {
  const total = 32 * GIB;
  assert.deepEqual(
    (({ high, max }) => ({ high, max }))(gatewayMemoryLimits(total, { V_GATEWAY_MEMORY_HIGH: '20G', V_GATEWAY_MEMORY_MAX: '24G' })),
    { high: '20480M', max: '24576M' },
  );
  assert.equal(gatewayMemoryLimits(total, { V_GATEWAY_MEMORY_MAX: '50%' }).max, '16384M');
  // Only Max given: the default High follows it down.
  assert.equal(gatewayMemoryLimits(total, { V_GATEWAY_MEMORY_MAX: '50%' }).high, '15360M');
  const off = gatewayMemoryLimits(total, { V_GATEWAY_MEMORY_HIGH: 'infinity', V_GATEWAY_MEMORY_MAX: 'infinity' });
  assert.deepEqual([off.high, off.max], ['infinity', 'infinity']);
  assert.equal(parseMemory('26214400K', 32768, 'K'), 25600);
  assert.equal(parseMemory(String(25 * GIB), 32768, 'bytes'), 25600);
});

test('bad overrides fail with the key in the message', () => {
  assert.throws(() => gatewayMemoryLimits(32 * GIB, { V_GATEWAY_MEMORY_MAX: '25GB' }), /V_GATEWAY_MEMORY_MAX=25GB/);
  assert.throws(() => gatewayMemoryLimits(32 * GIB, { V_GATEWAY_MEMORY_HIGH: '0%' }), /V_GATEWAY_MEMORY_HIGH/);
  assert.throws(() => gatewayMemoryLimits(32 * GIB, { V_GATEWAY_MEMORY_MAX: '512M' }), /below 1G/);
  assert.throws(() => gatewayMemoryLimits(32 * GIB, { V_GATEWAY_MEMORY_HIGH: '28G', V_GATEWAY_MEMORY_MAX: '27G' }), /above V_GATEWAY_MEMORY_MAX/);
});

test('the Gateway unit carries the ceiling next to no-swap, OOMPolicy=continue and the delegated memory cgroup', () => {
  const unit = fs.readFileSync(path.join(here, '..', 'systemd', 'openclaw-gateway.service'), 'utf8');
  for (const line of ['MemoryAccounting=true', 'MemoryHigh=@MEMORY_HIGH@', 'MemoryMax=@MEMORY_MAX@', 'MemorySwapMax=0', 'OOMPolicy=continue', 'Delegate=memory']) {
    assert.ok(unit.split('\n').includes(line), line);
  }
  const vctl = fs.readFileSync(path.join(here, 'vctl.mjs'), 'utf8');
  assert.match(vctl, /'@MEMORY_HIGH@'/);
  assert.match(vctl, /'@MEMORY_MAX@'/);
});

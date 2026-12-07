#!/usr/bin/env node
// Capture production V as it is now, every component of
// scripts/lib/runtime-components.mjs that V has, under one release name: the
// capture promote-to-v.mjs makes after an install, for when V changed itself
// (docs/vlab-v-sync-flow.md section 4.5). The everyday case: V staged or
// switched a rev of a component it updates itself (v-map-cards, v-map).
//
//   node scripts/capture-v.mjs --name <v-release-name>
//
// Read-only on V. Writes release/captured/<name>{,.worker,...}/ here, publishes
// their dist/ to the captured-store branch, and prints the rest of the path:
// commit the manifests by PR, install-v-release-drift.sh, sync-vlab-from-v.mjs.

import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { captureRuns, presentCaptureRuns, resolveVDirs } from './lib/runtime-components.mjs';
import { publish as publishCaptures } from './captured-store.mjs';

const args = parseArgs(process.argv.slice(2));
if (!args.name || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(args.name)) {
  console.error('usage: capture-v.mjs --name <v-release-name> [--v-host v]');
  process.exit(2);
}
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const V = args.vHost ?? 'v';
const sq = (s) => `'${String(s).replaceAll("'", `'\\''`)}'`;
const ssh = (script) => execFileSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20', V, script], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

const vCore = /(\/\S+)\/dist\/index\.js/.exec(ssh('systemctl show openclaw-gateway.service -p ExecStart --value'))?.[1];
if (!vCore) { console.error('cannot find V core from ExecStart'); process.exit(1); }
const listV = (glob) => ssh(`sudo sh -c ${sq(`for d in ${glob}; do [ -d "$d" ] && echo "$d"; done; true`)}`).split('\n').filter(Boolean);
const vDirs = resolveVDirs(vCore, listV);
const all = captureRuns(args.name, vDirs);
const runs = presentCaptureRuns(all, (dir) => ssh(`sudo test -d ${sq(dir)} && echo present || echo absent`).trim() === 'present');
for (const r of all) if (!runs.includes(r)) console.log(`not captured: ${r.id} (${r.runtime} is not on V)`);
for (const r of runs) {
  execFileSync('node', [join(repo, 'scripts/capture-production-runtime.mjs'),
    '--host', V, '--release', r.release, '--runtime', r.runtime, ...r.args, '--out', r.out], { cwd: repo, stdio: 'inherit' });
}
const names = runs.map((r) => r.out.replace(/^release\/captured\//, ''));
try {
  publishCaptures(repo, names);
} catch (e) {
  console.error(`captured-store publish failed (${e.message.split('\n')[0]}); finish it with:\n  node scripts/captured-store.mjs publish ${names.join(' ')}`);
}
console.log(`\nCaptured ${names.length} components as ${args.name}. Next:
  1. commit release/captured/${args.name}*/manifest.json by PR to dev (with the source of any rev V built itself)
  2. scripts/install-v-release-drift.sh ${V} ${runs.map((r) => r.manifest).join(' ')}
  3. node scripts/sync-vlab-from-v.mjs --name ${args.name} --owner <o> --apply`);

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i].replace(/^--/, '').replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    const next = argv[i + 1];
    out[key] = next === undefined || next.startsWith('--') ? true : (i += 1, next);
  }
  return out;
}

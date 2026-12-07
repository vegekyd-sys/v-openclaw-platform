#!/usr/bin/env node
// Turn the committed source of a component V updates itself (selfRev in
// scripts/lib/runtime-components.mjs: v-map-cards, v-map) into an ordinary VLab
// release: its builder's output as release files under lab/release-files/<id>/,
// and a plan for `vlab.mjs package`. From there it is the usual path: commit,
// merge to dev, package, stage, deploy, accept, promote-to-v (which captures V,
// installs the drift sentinel's expectations and aligns).
//
//   node scripts/self-rev-release.mjs --component v-map-cards --id map-cards-0-1-0-v1
//   node scripts/self-rev-release.mjs --component v-map --id map-root-v1 --before none
//   node scripts/self-rev-release.mjs --component v-map-cards --id ... --keep-current
//
// The builder (selfRev.build) writes the whole directory, `current` included,
// from this checkout: the source it reads (its script's directory) must be
// committed and clean, so the release files are what the commit builds.
//
//   --before vlab   (default) each target's before-hash from VLab (vlab.mjs read-code);
//                   files VLab already holds byte for byte are left out, and a rev it
//                   already has is listed in plan.selfRev.present.
//   --before none   VLab has none of it yet (the component's first release).
//   --keep-current  ship the new rev without switching to it: no `current` in the
//                   release, so VLab and V keep the rev they run (switch later by hand
//                   or by V itself; parity reports that as a self-rev switch).
//   --plan <file>   where to write the plan (default lab/<id>.plan.json).
//
// It writes files only in this checkout; nothing remote is changed.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { assertSelfRevPlan, byId, selfRevPath } from './lib/runtime-components.mjs';
import { defaultVlabTool } from './lib/vlab-tool.mjs';

const sha = (b) => createHash('sha256').update(b).digest('hex');

/**
 * The release files and plan for one component, from a built directory.
 *   built        { rev, dir }: the builder's output
 *   beforeOf     target -> sha256 | null (VLab's bytes), or null for --before none
 * Returns { plan, files: [{ rel, target, bytes }] } (files: what goes into the release).
 */
export function selfRevRelease({ component, id, built, beforeOf = null, keepCurrent = false }) {
  const c = byId(component);
  assert(c.selfRev, `${component} is not a component V updates itself`);
  const all = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) all.push(relative(built.dir, p));
    }
  };
  walk(built.dir);
  const roles = all.map((rel) => ({ rel, ...selfRevPath(c, rel) }));
  const pointer = roles.find((r) => r.role === 'pointer');
  assert(pointer, `the ${c.id} builder wrote no ${c.selfRev.pointer}`);
  assert.equal(readFileSync(join(built.dir, pointer.rel), 'utf8'), `${built.rev}\n`, `the builder's ${c.selfRev.pointer} must name the rev it built`);
  assert(roles.some((r) => r.role === 'rev' && r.rev === built.rev), `the builder wrote no ${c.selfRev.releases}/${built.rev}/`);
  const revs = [...new Set(roles.filter((r) => r.role === 'rev').map((r) => r.rev))];
  assert.deepEqual(revs, [built.rev], `a release carries one rev; the builder wrote ${revs.join(', ')}`);
  const files = [];
  let present = true;
  for (const r of roles) {
    if (r.role === 'state') continue; // V's own bookkeeping, if a builder left any
    if (r.role === 'pointer' && keepCurrent) continue;
    const bytes = readFileSync(join(built.dir, r.rel));
    const target = `${c.vlab.fixed}/${r.rel}`;
    const before = beforeOf ? beforeOf(target) : null;
    const after = sha(bytes);
    if (r.role === 'rev' && before !== after) present = false;
    if (before === after) continue; // VLab has it already
    files.push({ rel: r.rel, target, bytes, before, after });
  }
  assert(files.length, `VLab already holds every file of ${c.id} ${built.rev}${keepCurrent ? '' : ' and runs it'}: nothing to release`);
  const plan = {
    baseRelease: 'REPLACE_AT_STAGE',
    selfRev: { component: c.id, rev: built.rev, switch: !keepCurrent, ...(present ? { present: [built.rev] } : {}) },
    files: files.map((f) => ({ source: `lab/release-files/${id}/${c.id}/${f.rel}`, target: f.target, before: f.before })),
  };
  // The same check vlab.mjs package runs on the packaged files.
  assertSelfRevPlan(files.map((f) => ({ target: f.target, content: f.bytes.toString('base64') })), plan);
  return { plan, files };
}

function main(argv) {
  const args = parseArgs(argv);
  if (!args.component || !args.id) usage('--component and --id are required');
  if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(args.id)) usage('--id: lowercase letters, digits and dashes (a VLab release id)');
  const before = args.before ?? 'vlab';
  if (!['vlab', 'none'].includes(before)) usage('--before is vlab or none');
  const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const c = byId(args.component);
  if (!c.selfRev?.build) usage(`${args.component} has no selfRev.build`);
  const script = join(repo, c.selfRev.build.script);
  const sourceDir = relative(repo, dirname(script));
  const dirty = execFileSync('git', ['-C', repo, 'status', '--porcelain', '--', sourceDir], { encoding: 'utf8' }).trim();
  if (dirty) fail(`${sourceDir} has uncommitted changes; the release must be what a commit builds:\n${dirty}`);
  const out = join(repo, 'lab/release-files', args.id, c.id);
  if (existsSync(join(repo, 'lab/release-files', args.id))) fail(`lab/release-files/${args.id} exists; release ids are immutable, pick a new one`);

  const work = mkdtempSync(join(tmpdir(), 'self-rev-'));
  try {
    const dir = join(work, 'built');
    const res = JSON.parse(execFileSync(process.execPath, [script, dir, ...c.selfRev.build.args], { encoding: 'utf8' }).trim().split('\n').at(-1));
    let beforeOf = null;
    if (before === 'vlab') {
      const tool = args.vlabTool ?? defaultVlabTool();
      beforeOf = (target) => JSON.parse(execFileSync('node', [tool, 'read-code', '--target', target], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })).sha256 ?? null;
    }
    const { plan, files } = selfRevRelease({ component: c.id, id: args.id, built: { rev: res.rev, dir }, beforeOf, keepCurrent: Boolean(args.keepCurrent) });
    for (const f of files) {
      mkdirSync(dirname(join(out, f.rel)), { recursive: true });
      cpSync(join(dir, f.rel), join(out, f.rel));
    }
    const planPath = resolve(args.plan ?? join(repo, 'lab', `${args.id}.plan.json`));
    writeFileSync(planPath, `${JSON.stringify(plan, null, 2)}\n`);
    console.log(JSON.stringify({ component: c.id, rev: res.rev, switch: plan.selfRev.switch, files: files.length,
      releaseFiles: relative(repo, out), plan: relative(repo, planPath),
      next: 'commit both, merge to dev, then vlab.mjs package --plan <plan> (fill baseRelease), stage, deploy, accept, promote-to-v' }, null, 2));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

function usage(msg) {
  console.error(`${msg}\nusage: self-rev-release.mjs --component <v-map-cards|v-map> --id <release-id> [--before vlab|none] [--keep-current] [--plan <file>]`);
  process.exit(2);
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i].replace(/^--/, '').replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
    const next = argv[i + 1];
    out[key] = next === undefined || next.startsWith('--') ? true : (i += 1, next);
  }
  return out;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));

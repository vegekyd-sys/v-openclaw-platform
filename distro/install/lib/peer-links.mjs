// State that a snapshot restore leaves pointing at the release it rolled back from.
//
// 1. OpenClaw's npm-installed official plugins (feishu, codex, providers under ~/.openclaw/npm, which
//    snapshots leave out and restore carries over) link <package>/node_modules/openclaw to the host
//    package. The newer release's Gateway repointed them at its own core; after a snapshot restore the
//    older Gateway does not repair them (its restored plugin records say nothing changed), so payload
//    verification fails ("missing-openclaw-peer-link") and the Codex harness is unavailable.
//    relinkPeers() repoints them the way OpenClaw's own repair does: every managed package whose
//    package.json declares openclaw (peerDependencies or dependencies) gets node_modules/openclaw ->
//    the real path of the host's core (test machine, 2026-12-01).
// 2. Probe evidence (/var/lib/v-distro/probes) lives outside the state, so after a snapshot restore the
//    records of probes run after the snapshot name sessions that no longer exist, and
//    `probe --check-history` fails although nothing was lost. trimEvidence() moves those records aside.

import fs from 'node:fs';
import path from 'node:path';

/** npm roots OpenClaw manages under the state directory: npm/ itself and each npm/projects/<p>. */
export function npmRoots(stateDir) {
  const npm = path.join(stateDir, 'npm');
  const roots = [];
  if (fs.existsSync(path.join(npm, 'node_modules'))) roots.push(npm);
  const projects = path.join(npm, 'projects');
  if (fs.existsSync(projects)) {
    for (const ent of fs.readdirSync(projects, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (ent.isDirectory() && fs.existsSync(path.join(projects, ent.name, 'node_modules'))) roots.push(path.join(projects, ent.name));
    }
  }
  return roots;
}

/** Packages directly under <root>/node_modules (scoped ones included), as OpenClaw lists them. */
function packageDirs(root) {
  const nm = path.join(root, 'node_modules');
  const out = [];
  for (const ent of fs.readdirSync(nm, { withFileTypes: true })) {
    if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
    if (ent.name.startsWith('@')) {
      for (const s of fs.readdirSync(path.join(nm, ent.name), { withFileTypes: true })) if (s.isDirectory()) out.push(path.join(nm, ent.name, s.name));
    } else out.push(path.join(nm, ent.name));
  }
  return out.sort();
}

function declaresOpenClaw(pkgDir) {
  let m;
  try { m = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8')); } catch { return false; }
  return ['peerDependencies', 'dependencies'].some((k) => typeof m?.[k]?.openclaw === 'string' && m[k].openclaw);
}

const realpath = (p) => { try { return fs.realpathSync(p); } catch { return null; } };

/**
 * Point every managed package's node_modules/openclaw at the host core (or only check, with dryRun).
 * Returns { host, packages, relinked: [{ link, from, to }], problems: [{ link, reason }] }.
 */
export function relinkPeers({ stateDir, hostRoot, owner = null, dryRun = false }) {
  const host = realpath(hostRoot);
  if (!host || !fs.existsSync(path.join(host, 'package.json'))) throw new Error(`host core ${hostRoot} is missing`);
  const report = { host, packages: 0, relinked: [], problems: [] };
  for (const root of npmRoots(stateDir)) {
    for (const pkg of packageDirs(root)) {
      if (!declaresOpenClaw(pkg)) continue;
      report.packages += 1;
      const nm = path.join(pkg, 'node_modules');
      const link = path.join(nm, 'openclaw');
      const cur = realpath(link);
      if (cur === host) continue;
      let st = null;
      try { st = fs.lstatSync(link); } catch { /* missing */ }
      if (st && !st.isSymbolicLink()) { report.problems.push({ link, reason: 'not a symlink; left alone' }); continue; }
      try {
        const nmSt = fs.lstatSync(nm);
        if (!nmSt.isDirectory() || nmSt.isSymbolicLink()) { report.problems.push({ link, reason: `${nm} is not a real directory` }); continue; }
      } catch { /* created below */ }
      const entry = { link, from: st ? fs.readlinkSync(link) : null, to: host };
      if (dryRun) { report.problems.push({ link, reason: cur ? `points to ${cur}` : 'missing' }); continue; }
      fs.mkdirSync(nm, { recursive: true });
      const tmp = `${link}.v-relink-${process.pid}`;
      try { fs.unlinkSync(tmp); } catch { /* none left over */ }
      fs.symlinkSync(host, tmp);
      if (owner) fs.lchownSync(tmp, owner.uid, owner.gid);
      fs.renameSync(tmp, link);
      if (realpath(link) !== host) report.problems.push({ link, reason: 'still wrong after relinking' });
      else report.relinked.push(entry);
    }
  }
  return report;
}

/**
 * Probe records started at or after the snapshot move to <evidence>/after-snapshot/<snapshot name>/.
 * A backup archive (restore-backup --live) passes its own time and a label instead of a snapshot dir.
 */
export function trimEvidence({ evidenceDir, snapshotDir, takenAt: since, label, dryRun = false }) {
  let takenAt = since ? Date.parse(since) : null;
  if (!since) {
    try { takenAt = Date.parse(JSON.parse(fs.readFileSync(path.join(snapshotDir, 'snapshot.json'), 'utf8')).takenAt); } catch { /* older snapshot */ }
    if (!Number.isFinite(takenAt)) takenAt = fs.statSync(path.join(snapshotDir, 'state.tar')).mtimeMs;
  }
  if (!Number.isFinite(takenAt)) throw new Error(`no usable time to trim probe evidence at: ${since}`);
  const moved = [];
  if (!fs.existsSync(evidenceDir)) return { takenAt: new Date(takenAt).toISOString(), moved };
  const aside = path.join(evidenceDir, 'after-snapshot', label ?? path.basename(snapshotDir));
  for (const f of fs.readdirSync(evidenceDir).filter((x) => x.endsWith('.json')).sort()) {
    let rec;
    try { rec = JSON.parse(fs.readFileSync(path.join(evidenceDir, f), 'utf8')); } catch { continue; }
    const started = Date.parse(rec?.startedAt ?? '');
    if (!Number.isFinite(started) || started < takenAt) continue;
    moved.push(f);
    if (!dryRun) {
      fs.mkdirSync(aside, { recursive: true });
      fs.renameSync(path.join(evidenceDir, f), path.join(aside, f));
    }
  }
  return { takenAt: new Date(takenAt).toISOString(), moved, ...(moved.length ? { movedTo: aside } : {}) };
}

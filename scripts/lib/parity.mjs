// The decision part of scripts/vlab-v-parity.mjs, without SSH, so it can be
// tested: given the hashed trees of every pair, which state is VLab in?
//
//   pairs          from runtime-components.mjs parityPairs(); two pairs may
//                  share a prefix (`copy` marks the second VLab copy)
//   trees[i]       { v: Map<path, sha> | null, vlab: Map | null } for pairs[i];
//                  null = directory absent (allowed only for optional pairs)
//   pending        Map<target, { plan, before, after }> from --pending plans
//   pendingSidecars Set of sidecar component ids the pending release installs
//
// A pair with `selfRev` (a component V updates itself: `current` +
// releases/<rev>/, scripts/lib/runtime-components.mjs) is judged per role:
//   shell files, and files of a rev both sides have   byte for byte, as usual
//   a rev only one side has, `current` naming a rev    advisory (selfRev set on
//     that exists                                       the finding): V staged or
//                                                      switched itself, which it
//                                                      may; `selfRevReport` says
//                                                      how to bring VLab along
//   `current` naming a rev that side does not have,   drift (blocking)
//   or VLab running a rev V does not have
import { createHash } from 'node:crypto';
import { isResidue } from './runtime-residue.mjs';
import { byId, selfRevFromPointerSha, selfRevPath } from './runtime-components.mjs';

const sha256 = (s) => createHash('sha256').update(s).digest('hex');

export function evaluateParity({ pairs, trees, pending = new Map(), pendingSidecars = new Set() }) {
  const findings = [];
  const residue = { v: [], vlab: [] };
  const selfRev = [];
  let compared = 0;
  pairs.forEach((pair, i) => {
    const v = trees[i].v ?? new Map();
    const vlab = trees[i].vlab ?? new Map();
    for (const [side, tree] of [['v', v], ['vlab', vlab]]) {
      if (side === 'v' && pair.copy) continue; // V's tree was counted with the first pair
      for (const [path, sha] of tree) if (isResidue(path)) residue[side].push({ target: `${pair.prefix}/${path}`, sha });
    }
    const sidecarPending = pair.kind === 'sidecar' && pendingSidecars.has(pair.component);
    const judge = pair.selfRev ? selfRevJudge(pair, v, vlab, pending) : null;
    if (judge) selfRev.push(judge.report);
    for (const path of [...new Set([...v.keys(), ...vlab.keys()])].sort()) {
      if (isResidue(path)) continue;
      const verdict = judge?.verdict(path);
      if (verdict === 'skip') continue;
      compared += 1;
      const target = `${pair.prefix}/${path}`;
      const vSha = v.get(path) ?? null;
      const vlabSha = vlab.get(path) ?? null;
      // A second VLab copy compared under the same prefix (the Codex plugin the
      // VLab Gateway loads, beside the runtime copy) says which one differs.
      const base = { target, component: pair.component, ...(pair.copy ? { copy: pair.copy } : {}) };
      if (vSha === vlabSha) {
        // The release reached the first copy only: this one still equals V's before-bytes.
        const want = pair.copy ? pending.get(target) : null;
        if (want && want.after != null && vlabSha !== want.after) {
          findings.push({ ...base, kind: 'pending-not-deployed-on-vlab', v: vSha, vlab: vlabSha, expectedV: want.before, expectedVlab: want.after });
        }
        continue;
      }
      if (sidecarPending) {
        findings.push({ ...base, kind: 'pending', plan: `sidecar:${pair.component}` });
        continue;
      }
      const want = pending.get(target);
      if (want) {
        const vOk = vSha === want.before;
        const vlabOk = want.after == null || vlabSha === want.after;
        if (vOk && vlabOk) {
          findings.push({ ...base, kind: 'pending', plan: want.plan });
          continue;
        }
        findings.push({ ...base, kind: vOk ? 'pending-not-deployed-on-vlab' : 'pending-base-moved-on-v',
          v: vSha, vlab: vlabSha, expectedV: want.before, expectedVlab: want.after });
        continue;
      }
      const kind = vSha == null ? 'only-on-vlab' : vlabSha == null ? 'only-on-v' : 'differs';
      // A self-rev difference V is allowed to make carries why (verdict) and is advisory.
      const self = verdict && verdict !== 'strict' ? { selfRev: verdict, advisory: true } : {};
      findings.push({ ...base, kind, v: vSha, vlab: vlabSha, ...(pair.blocking === false ? { advisory: true } : {}), ...self });
    }
  });
  for (const target of pending.keys()) {
    if (!findings.some((f) => f.target === target)) {
      findings.push({ target, kind: 'pending-but-identical', note: 'already on V, or not deployed to VLab' });
    }
  }
  const blocking = findings.filter((f) => f.kind !== 'pending' && !f.advisory);
  const ahead = findings.some((f) => f.kind === 'pending');
  const state = blocking.length ? 'DIVERGED' : ahead ? 'AHEAD' : 'ALIGNED';
  return { state, compared, findings, residue, selfRev };
}

// How each path of a selfRev pair is judged. verdict(path) returns
//   'skip'      V's own state (normally pruned before hashing already)
//   'strict'    compared byte for byte like any other file
//   'v-staged' | 'vlab-staged' | 'switched'   a difference V may make itself (advisory)
function selfRevJudge(pair, v, vlab, pending) {
  const c = byId(pair.selfRev);
  const { pointer, releases } = c.selfRev;
  const revsOf = (tree) => new Set([...tree.keys()].map((p) => selfRevPath(c, p)).filter((r) => r.role === 'rev').map((r) => r.rev));
  const vRevs = revsOf(v);
  const vlabRevs = revsOf(vlab);
  const all = [...new Set([...vRevs, ...vlabRevs])];
  const vCurrent = selfRevFromPointerSha(v.get(pointer), all, sha256);
  const vlabCurrent = selfRevFromPointerSha(vlab.get(pointer), all, sha256);
  const revEqual = (rev) => {
    const files = (tree) => [...tree].filter(([p]) => p.startsWith(`${releases}/${rev}/`)).sort().join('\n');
    return files(v) === files(vlab);
  };
  // The release pending on VLab may ship revs and move `current`: those are judged as pending, strictly.
  const pendingHere = (path) => pending.has(`${pair.prefix}/${path}`);
  const problems = [];
  if (v.has(pointer) && !vCurrent) problems.push(`V's ${pointer} names no rev in ${releases}/`);
  else if (vCurrent && !vRevs.has(vCurrent)) problems.push(`V's ${pointer} names ${vCurrent}, which V does not have`);
  if (vlab.has(pointer) && !vlabCurrent) problems.push(`VLab's ${pointer} names no rev in ${releases}/`);
  else if (vlabCurrent && !vlabRevs.has(vlabCurrent)) problems.push(`VLab's ${pointer} names ${vlabCurrent}, which VLab does not have`);
  // VLab running code V has never had is not something V did; it is VLab ahead without a release.
  if (vlabCurrent && !vRevs.has(vlabCurrent) && !pendingHere(`${pointer}`)) problems.push(`VLab runs ${vlabCurrent}, which V does not have`);

  const verdict = (path) => {
    const r = selfRevPath(c, path);
    if (r.role === 'state') return 'skip';
    if (r.role === 'shell' || pendingHere(path)) return 'strict';
    if (r.role === 'rev') {
      if (vRevs.has(r.rev) && vlabRevs.has(r.rev)) return 'strict'; // immutable: same name, same bytes
      if (vRevs.has(r.rev)) return 'v-staged';
      // Only on VLab: harmless while VLab does not run it.
      return r.rev === vlabCurrent ? 'strict' : 'vlab-staged';
    }
    // The pointer: a switch between revs the switching side has is V's to make.
    return problems.length ? 'strict' : 'switched';
  };
  const vOnly = [...vRevs].filter((r) => !vlabRevs.has(r)).sort();
  const vlabOnly = [...vlabRevs].filter((r) => !vRevs.has(r)).sort();
  const changed = [...vRevs].filter((r) => vlabRevs.has(r) && !revEqual(r)).sort();
  const behind = vCurrent !== vlabCurrent || vOnly.length > 0;
  const report = {
    component: c.id, v: vCurrent, vlab: vlabCurrent, vOnly, vlabOnly, changedRevs: changed, problems,
    ...(behind && !problems.length ? {
      remedy: `V changed ${c.id} itself (${vCurrent !== vlabCurrent ? `current ${vlabCurrent ?? 'none'} -> ${vCurrent ?? 'none'}` : ''}${vOnly.length ? `${vCurrent !== vlabCurrent ? '; ' : ''}staged ${vOnly.join(', ')}` : ''}). ` +
        'Not drift. To bring VLab along: node scripts/capture-v.mjs --name <name> (or the next promote-to-v captures it), ' +
        'merge the capture, then node scripts/sync-vlab-from-v.mjs --name <name> --owner <o> --apply. ' +
        'The source of a rev V built itself reaches git by V\'s own PR (skill v-map-maintainer).',
    } : {}),
  };
  return { verdict, report };
}

export function parseSums(out) {
  const tree = new Map();
  for (const line of out.split('\n')) {
    const m = /^([0-9a-f]{64})\s+\.\/(.+)$/.exec(line);
    if (m) tree.set(m[2], m[1]);
  }
  return tree;
}

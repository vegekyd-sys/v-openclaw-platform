// The components production V runs that the release pipeline knows about, in
// one place. Every tool that maps, captures, compares or describes V's code
// reads this table:
//
//   scripts/promote-to-v.mjs      VLab stage target -> path on V; what to capture; sentinel manifests
//   scripts/vlab-v-parity.mjs     which directory pairs must be byte-identical
//   scripts/sync-vlab-from-v.mjs  which capture in git holds a target's bytes
//   scripts/release-notes.mjs     which captures make up one V release
//   tests/vlab-static.sh          which capture suffixes belong to a release
//
// Adding a component (a new channel plugin, say) is one entry here plus its
// first capture; nothing else should need a hard-coded path.
//
// Kinds:
//   runtime  code under VLab's runtime/ directory. VLab ships it with
//            stage/deploy/rollback; promote-to-v copies the same bytes to V.
//   sidecar  a service or plugin installed outside both runtimes by its own
//            install script from a git commit (scripts/install-desktop-host.sh,
//            scripts/install-secret-entry-host.sh, the v-browser repo). Not
//            stageable, not captured (the commit is the record); parity
//            compares it so that "ALIGNED" also means both hosts run the same
//            sidecar bytes. `install` is what promote-to-v tells you to run.
//            Its directory on each host is `fixed`, or found where the host
//            actually runs it: `loadPath` (the Gateway config's
//            plugins.load.paths, main and Worker) or `unit` + `exec` (the
//            directory systemd's ExecStart runs from). See resolveSidecarDirs.
//
// A component with `blocking: false` is compared and reported but does not
// decide the parity state. Use it while a component is being brought into
// line for the first time, then flip it.
//
// A runtime component with `absentOk: true` is one a release adds as a whole
// new directory (the v-session-relay plugin). Until that release, neither host
// has the directory: parity counts a missing directory as empty (it stays
// blocking: present on one host only is drift), and promote-to-v captures it
// only once V has it.
//
// A runtime component with `selfRev` is one V updates itself, without a release
// and without a restart (docs/self-rev-components.md): a fixed shell plus
//
//   current                one line "<rev>\n", replaced atomically (V's switch)
//   releases/<rev>/...     one directory per rev; never edited once staged
//   state files            V's own bookkeeping (history.log, last-good, temp
//                          files): never released, captured, compared or checked
//
// The release tools treat it like any other runtime component (stage on VLab,
// promote-to-v, capture, parity, the drift sentinel), with three differences:
//   - files are owned by `selfRev.owner` (the Gateway user), writable by that
//     owner only, so V can stage and switch revs itself. Every other component
//     keeps promote-to-v's rule (new files take the owner of the nearest
//     existing ancestor; existing files keep theirs).
//   - a rev V staged or switched to on its own is a legitimate state: parity
//     reports it as advisory with the way to bring it to VLab, and the drift
//     sentinel lists it without alerting. What stays drift: a changed shell
//     file, a changed file inside a rev both sides (or the capture) have, and a
//     `current` naming a rev that is not there.
//   - its release files are built, not hand-copied: `selfRev.build` (a
//     repo-relative script and its arguments; it prints {rev}) produces the
//     whole directory, and scripts/self-rev-release.mjs turns that into
//     lab/release-files/<id>/ and a plan for `vlab.mjs package`.

import assert from 'node:assert/strict';
import { posix } from 'node:path';

export const V_HOME = '/home/openclaw/.openclaw';
export const V_FEISHU = '/opt/openclaw-experiments/worker-visible-progress-v2026.9.1-20260909/feishu';
export const VLAB_RUNTIME = '/srv/vlab-production-mirror/labs/instances/db91-parity/runtime';

const DINGTALK_PLUGIN = 'node_modules/@dingtalk-real-ai/dingtalk-connector';

export const COMPONENTS = [
  {
    id: 'core', kind: 'runtime', label: 'core', suffix: '', blocking: true,
    // Stage target -> [prefix, rest]. Capture and sync cover dist/ only.
    target: /^(openclaw)\/(.+)$/,
    v: { from: 'core' },
    vlab: { fixed: 'openclaw' },
    capture: { sub: 'dist', base: 'npm:openclaw@2026.9.1', upstream: '2026.9.1', sourceCheckout: true },
    syncPrefix: 'openclaw/dist/',
  },
  {
    id: 'worker', kind: 'runtime', label: 'worker', suffix: '.worker', blocking: true,
    target: /^(production-worker)\/(.+)$/,
    v: { from: 'worker' },
    vlab: { fixed: 'production-worker' },
    capture: { base: 'none' },
    syncPrefix: 'production-worker/',
  },
  {
    id: 'feishu', kind: 'runtime', label: 'feishu', suffix: '.feishu', blocking: true,
    target: /^(npm\/projects\/openclaw-feishu-[^/]+\/node_modules\/@openclaw\/feishu)\/(.+)$/,
    // V runs Feishu from an old experiment directory, VLab from its npm project.
    v: { fixed: V_FEISHU },
    vlab: { glob: 'npm/projects/openclaw-feishu-*/node_modules/@openclaw/feishu' },
    capture: { base: 'none', upstream: '@openclaw/feishu 2026.9.1' },
  },
  {
    // The npm-managed Codex plugin (the codex harness: /vcodex, /vds). V has one
    // generation directory; VLab's runtime/npm has the same project (plus a
    // broken older one, g-29d0…, so no glob there). Captured and compared since
    // 2026-10-14; captures before that have no .codex.
    //
    // The shared VLab Gateway does not load the runtime copy: it loads its own
    // install under state/npm (projects/openclaw-codex-8902d781d4, no generation
    // suffix; seen 2026-10-14 in the Gateway's Debugger.scriptParsed list). Only
    // the Worker uses the runtime copy. lab/shared/files.mjs mirrors the two
    // pinned TTFT chunks during stopped cutovers and rollbacks. Other chunks
    // still need a separate sync. gatewayCopy compares both copies and
    // blocks alignment on any drift.
    id: 'codex', kind: 'runtime', label: 'codex', suffix: '.codex', blocking: true,
    target: /^(npm\/projects\/(openclaw-codex-[^/]+)\/node_modules\/@openclaw\/codex)\/(.+)$/,
    v: { glob: `${V_HOME}/npm/projects/openclaw-codex-*/node_modules/@openclaw/codex`, npmSameProject: true },
    vlab: { sameProjectAsV: true, gatewayCopy: '../state/npm/projects/openclaw-codex-*/node_modules/@openclaw/codex' },
    capture: { base: 'none', sudo: true, upstream: '@openclaw/codex 2026.9.1' },
  },
  {
    // npm project name carries a generation hash that changes on reinstall:
    // matched by glob on V, and by VLab's own plugins.load.paths on VLab.
    id: 'dingtalk', kind: 'runtime', label: 'dingtalk', suffix: '.dingtalk', blocking: true,
    target: /^(npm\/projects\/dingtalk-real-ai-dingtalk-connector-[^/]+\/node_modules\/@dingtalk-real-ai\/dingtalk-connector)\/(.+)$/,
    v: { glob: `${V_HOME}/npm/projects/dingtalk-real-ai-dingtalk-connector-*/${DINGTALK_PLUGIN}` },
    vlab: { loadPath: /\/npm\/projects\/(dingtalk-real-ai-dingtalk-connector-[^/]+)\/node_modules\/@dingtalk-real-ai\/dingtalk-connector\/?$/,
      canonical: (vDir) => `npm/projects/${/\/npm\/projects\/([^/]+)\//.exec(vDir)[1]}/${DINGTALK_PLUGIN}` },
    capture: { base: 'none', sudo: true, upstream: '@dingtalk-real-ai/dingtalk-connector (version in package.json)' },
  },
  {
    id: 'wecom', kind: 'runtime', label: 'wecom', suffix: '.wecom', blocking: true,
    target: /^(extensions\/wecom-openclaw-plugin)\/(.+)$/,
    // V also has an unused npm project of an older WeCom plugin (2026.5.7);
    // the one it loads is the extension.
    v: { fixed: `${V_HOME}/extensions/wecom-openclaw-plugin` },
    vlab: { loadPath: /\/extensions\/wecom-openclaw-plugin\/?$/, canonical: () => 'extensions/wecom-openclaw-plugin' },
    capture: { base: 'none', sudo: true, upstream: '@wecom/wecom-openclaw-plugin (version in package.json)' },
  },
  {
    // v-session-relay 2.0 (apps/v-session-relay/plugin; docs/inter-session/design.md
    // §3.10, §11 WP12): the Gateway ledger behind sessions_send. Our own plugin,
    // no upstream package, so every file is captured. On V it sits in the
    // Gateway's auto-discovered extensions directory (like WeCom) and stays
    // inactive there until scripts/configure-v-session-relay.mjs adds it to
    // plugins.allow, plugins.entries and plugins.load.paths. VLab's
    // runtime/extensions is not auto-discovered: only the load path loads it.
    // Neither host has the directory before lab/inter-session.plan.json ships.
    id: 'session-relay', kind: 'runtime', label: 'session-relay', suffix: '.session-relay', blocking: true, absentOk: true,
    target: /^(extensions\/v-session-relay)\/(.+)$/,
    v: { fixed: `${V_HOME}/extensions/v-session-relay` },
    vlab: { fixed: 'extensions/v-session-relay' },
    // Under /home/openclaw/.openclaw: unreadable for the ssh user.
    capture: { base: 'none', sudo: true },
  },
  {
    // v-meeting-bridge (apps/v-meeting-bridge/plugin): V in Feishu meetings. Our own
    // plugin like the session relay: auto-discovered extensions directory on V,
    // inactive until plugins.allow / plugins.entries / plugins.load.paths name it;
    // on VLab only the load path loads it. Absent on both hosts before
    // meeting-bridge-20261118-e.
    id: 'meeting-bridge', kind: 'runtime', label: 'meeting-bridge', suffix: '.meeting-bridge', blocking: true, absentOk: true,
    target: /^(extensions\/v-meeting-bridge)\/(.+)$/,
    v: { fixed: `${V_HOME}/extensions/v-meeting-bridge` },
    vlab: { fixed: 'extensions/v-meeting-bridge' },
    capture: { base: 'none', sudo: true },
  },
  {
    // v-node-tool-guard (apps/v-node-tool-guard/plugin; docs/node-mcp-zero-restart-20261207.md):
    // owner-only node tools. Same layout as the meeting bridge: auto-discovered extensions
    // directory on V, inactive until scripts/configure-v-node-tool-guard.mjs lists it in both
    // configs (inside v-self-restart --while-stopped); on VLab only the load path loads it.
    // Absent on both hosts before #760 ships.
    id: 'node-tool-guard', kind: 'runtime', label: 'node-tool-guard', suffix: '.node-tool-guard', blocking: true, absentOk: true,
    target: /^(extensions\/v-node-tool-guard)\/(.+)$/,
    v: { fixed: `${V_HOME}/extensions/v-node-tool-guard` },
    vlab: { fixed: 'extensions/v-node-tool-guard' },
    capture: { base: 'none', sudo: true },
  },
  {
    // v-map-cards (apps/v-map/cards-plugin + impl/; apps/v-map/README.md): the map_card
    // tool behind the hot-swap shell. On V it sits outside the auto-discovered extensions
    // directory, in the Gateway user's home, so V can stage and switch revs itself
    // (apps/v-map/mcp/release.mjs cards ...); plugins.load.paths of both configs name it.
    // On VLab: runtime/extensions/v-map-cards, loaded only through its load path.
    // Shell: index.js, hotswap-shell.mjs, surface.json, openclaw.plugin.json, package.json.
    // A rev holds card-tool.mjs renamed to impl.mjs, its imports and surface.json
    // (apps/v-map/build.mjs CARDS). history.log is written by `cards switch`.
    id: 'v-map-cards', kind: 'runtime', label: 'v-map-cards', suffix: '.v-map-cards', blocking: true, absentOk: true,
    target: /^(extensions\/v-map-cards)\/(.+)$/,
    v: { fixed: `${V_HOME}/v-map-cards` },
    vlab: { fixed: 'extensions/v-map-cards' },
    capture: { base: 'none', sudo: true },
    selfRev: {
      owner: 'openclaw', pointer: 'current', releases: 'releases',
      state: ['history.log', '.current.*', 'current.*.tmp', 'releases/*.staging-*'],
      build: { script: 'apps/v-map/build.mjs', args: ['--cards'] },
    },
  },
  {
    // The map node's release root (V_MAP_ROOT, ~/.openclaw/v-map): the v_map MCP server
    // (a fixed server.mjs outside this directory, today /opt/v-map/mcp-<rev>) runs the
    // implementation `current` names on every call and falls back to last-good on its own.
    // A rev: impl/*.mjs, surface.json, manifest.json (apps/v-map/mcp/release.mjs stage).
    // last-good and history.log are the server's own state. VLab's shared Gateway has no map
    // node: runtime/v-map is the byte record releases are staged and compared against; the
    // map is exercised in candidates.
    id: 'v-map', kind: 'runtime', label: 'v-map', suffix: '.v-map', blocking: true, absentOk: true,
    target: /^(v-map)\/(.+)$/,
    v: { fixed: `${V_HOME}/v-map` },
    vlab: { fixed: 'v-map' },
    capture: { base: 'none', sudo: true },
    selfRev: {
      owner: 'openclaw', pointer: 'current', releases: 'releases',
      state: ['history.log', 'last-good', 'current.*.tmp', 'last-good.*.tmp', '.current.*', 'releases/*.staging-*'],
      build: { script: 'apps/v-map/build.mjs', args: ['--map-root'] },
    },
  },
  {
    // The Neon ACP backend ships as its own extension. Register both code
    // and manifest files, independently of the Codex and Feishu packages.
    id: 'antigravity', kind: 'runtime', label: 'antigravity', suffix: '.antigravity', blocking: true,
    target: /^(extensions\/v-antigravity)\/(.+)$/,
    v: { fixed: `${V_HOME}/extensions/v-antigravity` },
    vlab: { loadPath: /\/extensions\/v-antigravity\/?$/, canonical: () => 'extensions/v-antigravity' },
    capture: { base: 'none', sudo: true },
  },
  {
    // Blocking since 2026-11-04. It was advisory from 2026-10-05, when V had been
    // installed from a newer commit, and VLab stayed behind for a month: V runs
    // apps/v-desktop-handoff of dev, VLab lacked 9 service files of it.
    id: 'handoff', kind: 'sidecar', label: 'desktop handoff', blocking: true,
    install: 'scripts/install-desktop-host.sh (on V as root, from the same commit)',
    v: { fixed: '/opt/v-desktop-handoff' },
    vlab: { fixed: '/opt/vlab-v-desktop-handoff' },
    // Only what install-desktop-host.sh installs; *.bak-* siblings are not.
    subdirs: ['plugin', 'service', 'desktop'],
  },
  {
    id: 'secret-entry', kind: 'sidecar', label: 'secret entry', blocking: true,
    install: 'scripts/install-secret-entry-host.sh (on V as root, from the same commit)',
    v: { fixed: '/opt/v-secret-entry' },
    vlab: { fixed: '/opt/vlab-v-secret-entry' },
    subdirs: [''],
  },
  {
    // Blocking from its first install: V and VLab must run the same bytes (the handoff
    // sidecar drifted for days as advisory; see PR #323).
    id: 'browser-fill', kind: 'sidecar', label: 'browser fill', blocking: true,
    install: 'scripts/install-browser-fill-host.sh (on V as root, from the same commit)',
    v: { fixed: '/opt/v-browser-fill' },
    vlab: { fixed: '/opt/vlab-v-browser-fill' },
    subdirs: ['plugin'],
  },
  // V Browser (product code in vegekyd-sys/v-browser, docs/v-browser-0.4.7-release-20261001.md,
  // docs/v-browser-0.5.0-release-20261201.md): the Gateway plugin, the
  // multi-device Broker and the Browser Gateway that owns the CDP relays.
  // Blocking since 2026-11-04: advisory from the 2026-10-06 hotfixes on V until
  // VLab was brought to V's bytes, all of which are in vegekyd-sys/v-browser:
  //   plugin   0.4.7-wake-lease-20261006 = main c53bc9e with core/identity.js of
  //            ef0d964 (main later dropped that DM wake-turn fallback for
  //            core/session-actor-memory.js). 0.5.0 (6f985d8, staged on V
  //            2026-12-01, not loaded yet) is plain v-browser source: its
  //            identity.js has no ef0d964 fallback.
  //   Broker   0.5.0 since 2026-12-01 12:43 on V (host change, release dir
  //            /srv/vlab-browser/releases/v-browser-0.5.0-20261201/app via the
  //            drop-in zz-v-browser-050.conf) = broker/ of 6f985d8 without tests,
  //            new file core/device-protocol.js; VLab synced in place 13:13.
  //            Only broker/ is compared: package.json (brokerVersion) and the
  //            Broker's env (identity, pairing page, extension package) are not.
  //            Broker 0.5.1 since 2026-12-02 20:30 on V (device reconnect grace,
  //            v-browser #16 = 8a612da): release dir
  //            /srv/vlab-browser/releases/v-browser-0.5.1-20261202/app via the later
  //            drop-in zz-v-browser-051.conf (ExecStart only; 0.5.0's EnvironmentFile
  //            still applies); rollback = v-production-broker-0.5.1.sh rollback-broker.
  //            Broker 0.5.2 since 2026-12-02 23:24:52 on V (a hello rejected for the
  //            per-person device limit no longer burns the pairing code; a new pairing
  //            replaces the person's longest-offline device, audited device_evicted;
  //            v-browser #17 = f14e4300; broker/server.js sha256 5108dfe6): release dir
  //            /srv/vlab-browser/releases/v-browser-0.5.2-20261202/app via drop-in
  //            zz-v-browser-052.conf (ExecStart + its own EnvironmentFile, which moves
  //            the download to extension 0.3.1, zip sha256 f5b77a24); rollback =
  //            that dir's v-production-broker-0.5.2.sh rollback-broker (back to 0.5.1).
  //            VLab: same bytes since 23:2x, drop-in zzzz-v-browser-release-052.conf
  //            (after zzz-v-browser-release-051.conf), VLab's own node v24.
  //   Browser Gateway relay-server = the 2026-09-05 bundle + scripts/patch-openclaw-
  //            {target-enumeration-resilience, reattach-after-native-detach,
  //            background-without-focus, stale-interception,
  //            stale-interception-fetch-lease, extension-command-timeout}.mjs, in that
  //            order. The last two went on V and VLab on 2026-12-02 (17:18 and
  //            20:30 CST; sha256 07c26738 -> e8b9d847 -> a9d31f99; backups beside the
  //            runtime in relay-fetch-lease-20261202/ and relay-command-timeout-20261202/).
  //            Only V's unit sets OPENCLAW_EXTENSION_COMMAND_TIMEOUT_MS (180000);
  //            VLab's does not, so VLab keeps the 15 s default.
  {
    id: 'v-browser-plugin', kind: 'sidecar', label: 'V Browser plugin', blocking: true,
    // Since 2026-12-02 23:49 (v-browser 0.7.0) V loads the hot-swap shell from the
    // fixed /opt/v-browser/plugin (shell + releases/<rev>/ + current; new revs via
    // v-browser scripts/v-production-plugin-0.7.0.sh publish, no restart). The whole
    // directory is compared, so every installed rev and `current` must match too.
    install: 'v-browser repo: /opt/v-browser/plugin (0.7.0+ shell): new rev = scripts/v-production-plugin-0.7.0.sh publish, no restart; up to 0.6.0: /opt/v-browser/releases/<version>/openclaw-plugin on main and Worker config (Gateway stop/start)',
    v: { loadPath: /\/v-browser\/(?:releases\/[^/]+\/openclaw-plugin|plugin)\/?$/ },
    vlab: { loadPath: /\/v-browser\/(?:releases\/[^/]+\/openclaw-plugin|plugin)\/?$/ },
    subdirs: [''],
  },
  {
    id: 'v-browser-broker', kind: 'sidecar', label: 'V Browser broker', blocking: true,
    install: 'v-browser repo broker/ into the directory v-browser-broker.service runs (restart that unit)',
    // VLab's directory is a full v-browser checkout; its broker/tests are not deployed on V.
    v: { unit: 'v-browser-broker.service', exec: /(\/\S+\/broker)\/main\.mjs\b/ },
    vlab: { unit: 'v-browser-broker.service', exec: /(\/\S+\/broker)\/main\.mjs\b/ },
    subdirs: [''], exclude: ['tests'],
  },
  {
    id: 'v-browser-gateway', kind: 'sidecar', label: 'V Browser Gateway', blocking: true,
    install: 'the dist the openclaw-vlab-browser.service ExecStart runs (restart that unit)',
    v: { unit: 'openclaw-vlab-browser.service', exec: /(\/\S+\/dist)\/index\.js\b/ },
    vlab: { unit: 'openclaw-vlab-browser.service', exec: /(\/\S+\/dist)\/index\.js\b/ },
    subdirs: [''],
  },
];

export const byId = (id) => {
  const c = COMPONENTS.find((x) => x.id === id);
  assert(c, `unknown component ${id}`);
  return c;
};
export const captured = () => COMPONENTS.filter((c) => c.capture);
export const captureSuffixes = () => captured().map((c) => c.suffix).filter(Boolean);

// V-side directory of every runtime component, from the core directory V's
// unit runs and a `list(glob)` that returns the matching paths on V.
export function resolveVDirs(vCore, list, overrides = {}) {
  const out = {};
  for (const c of COMPONENTS) {
    if (overrides[c.id]) { out[c.id] = overrides[c.id]; continue; }
    if (c.v.from === 'core') out[c.id] = vCore;
    else if (c.v.from === 'worker') out[c.id] = vCore.replace(/\/core$/, '/worker');
    else if (c.v.fixed) out[c.id] = c.v.fixed;
    else if (c.v.glob) {
      const hits = list(c.v.glob);
      assert.equal(hits.length, 1, `${c.id}: expected one directory on V for ${c.v.glob}, found ${hits.length}${hits.length ? ': ' + hits.join(', ') : ''}`);
      out[c.id] = hits[0];
    }
  }
  return out;
}

// promote-to-v: where a VLab stage target lives on V. null = no known place.
export function vPathForTarget(target, vDirs, vNpmProjects = `${V_HOME}/npm/projects`) {
  for (const c of COMPONENTS) {
    if (c.kind !== 'runtime') continue;
    const m = c.target.exec(target);
    if (!m) continue;
    const rest = m.at(-1);
    if (c.v.npmSameProject) return `${vNpmProjects}/${m[2]}/node_modules/@openclaw/codex/${rest}`;
    assert(vDirs[c.id], `${c.id}: V directory not resolved`);
    return `${vDirs[c.id]}/${rest}`;
  }
  return null;
}

export const componentOfTarget = (target) => COMPONENTS.find((c) => c.kind === 'runtime' && c.target.test(target)) ?? null;

// promote-to-v / sync: the capture-production-runtime.mjs runs that record
// one V release (<name><suffix> for every captured component).
export function captureRuns(name, vDirs) {
  return captured().map((c) => {
    const dir = vDirs[c.id];
    assert(dir, `${c.id}: V directory not resolved`);
    const args = ['--base', c.capture.base];
    if (c.capture.base === 'none') args.push('--exclude', 'node_modules');
    if (c.capture.upstream) args.push('--upstream', c.capture.upstream);
    if (c.capture.sourceCheckout) args.push('--sourceCheckout', `${dir.replace(/\/core$/, '')}/source`);
    // V's channel plugins live under /home/openclaw/.openclaw, unreadable for the ssh user.
    if (c.capture.sudo) args.push('--sudo');
    // V's own bookkeeping is not part of the release; the manifest records the
    // layout (and which rev `current` named) for the drift sentinel.
    if (c.selfRev) {
      for (const g of c.selfRev.state) args.push('--exclude', g);
      args.push('--self-rev', c.id);
    }
    return { id: c.id, suffix: c.suffix, release: name + c.suffix, runtime: c.capture.sub ? `${dir}/${c.capture.sub}` : dir,
      args, out: `release/captured/${name}${c.suffix}`, manifest: `release/captured/${name}${c.suffix}/manifest.json`,
      ...(c.absentOk ? { optional: true } : {}) };
  });
}

// promote-to-v: the capture runs to do now. An optional run (absentOk: a
// component whose first release has not reached V) is skipped while V has no
// directory for it; capturing a missing directory fails, and would fail every
// promotion before that release.
export function presentCaptureRuns(runs, existsOnV) {
  return runs.filter((r) => !r.optional || existsOnV(r.runtime));
}

// sync-vlab-from-v: the file in git that holds a target's V bytes.
export function captureSourceForTarget(name, target) {
  for (const c of captured()) {
    if (c.syncPrefix) {
      if (target.startsWith(c.syncPrefix)) return `release/captured/${name}${c.suffix}/dist/${target.slice(c.syncPrefix.length)}`;
      continue;
    }
    const m = c.target.exec(target);
    if (m) return `release/captured/${name}${c.suffix}/dist/${m.at(-1)}`;
  }
  return null;
}

// vlab-v-parity: where each non-fixed sidecar lives on each host.
//   loadPaths  { v: { main: [], worker: [] }, vlab: { main, worker } }  plugins.load.paths
//   execStart  { v(unit) -> string, vlab(unit) -> string }              systemctl show -p ExecStart
// Returns { [id]: { v, vlab, notes } }; a side that does not run it is null
// (the pair then counts as absent there).
export function resolveSidecarDirs({ loadPaths, execStart }) {
  const out = {};
  for (const c of COMPONENTS) {
    if (c.kind !== 'sidecar' || (c.v.fixed && c.vlab.fixed)) continue;
    const notes = [];
    const entry = { notes };
    for (const side of ['v', 'vlab']) {
      const loc = c[side];
      if (loc.fixed) { entry[side] = loc.fixed; continue; }
      if (loc.loadPath) {
        const match = (list = []) => [...new Set(list.map((p) => p.replace(/\/$/, '')).filter((p) => loc.loadPath.test(p)))];
        const main = match(loadPaths?.[side]?.main);
        const worker = match(loadPaths?.[side]?.worker);
        assert(main.length <= 1, `${c.id}: ${side} main config loads ${main.length} copies: ${main.join(', ')}`);
        entry[side] = main[0] ?? null;
        // The model runs in the Worker child; a different copy there is drift parity cannot see.
        if (worker.length && worker.join() !== main.join()) notes.push(`${c.id}: ${side} Worker config loads ${worker.join(', ')}, main loads ${main[0] ?? 'nothing'}; only main is compared`);
        continue;
      }
      const exec = execStart?.[side]?.(loc.unit) ?? '';
      entry[side] = loc.exec.exec(exec)?.[1] ?? null;
      entry[`${side}Interpreter`] = /path=(\S+)/.exec(exec)?.[1] ?? null;
    }
    if (entry.vInterpreter && entry.vlabInterpreter && entry.vInterpreter !== entry.vlabInterpreter) {
      notes.push(`${c.id}: V runs it with ${entry.vInterpreter}, VLab with ${entry.vlabInterpreter}`);
    }
    out[c.id] = { v: entry.v ?? null, vlab: entry.vlab ?? null, notes };
  }
  return out;
}

// vlab-v-parity: the directory pairs to compare. `vlab` is resolved by the
// caller: { glob(rel) -> [abs], loadPaths: [abs] } for VLab's runtime and the
// load paths of its Gateway config.
export function parityPairs({ vDirs, vlabRuntime = VLAB_RUNTIME, vlabGlob, vlabLoadPaths = [], sidecarDirs = {}, only } = {}) {
  const pairs = [];
  for (const c of COMPONENTS) {
    if (!c.vlab || (only && !only.includes(c.id))) continue;
    if (c.kind === 'sidecar') {
      const root = (side) => c[side].fixed ?? sidecarDirs[c.id]?.[side] ?? null;
      const at = (dir, sub) => (dir && sub ? `${dir}/${sub}` : dir);
      for (const sub of c.subdirs) {
        pairs.push({ component: c.id, kind: c.kind, blocking: c.blocking, optional: true,
          prefix: `sidecar:${c.id}${sub ? '/' + sub : ''}`,
          v: at(root('v'), sub), vlab: at(root('vlab'), sub),
          ...(c.exclude ? { exclude: c.exclude } : {}) });
      }
      for (const note of sidecarDirs[c.id]?.notes ?? []) pairs.at(-1).note = [pairs.at(-1).note, note].filter(Boolean).join('; ');
      continue;
    }
    const v = vDirs[c.id];
    assert(v, `${c.id}: V directory not resolved`);
    if (c.vlab.fixed) {
      pairs.push({ component: c.id, kind: c.kind, blocking: c.blocking, prefix: c.vlab.fixed, v, vlab: `${vlabRuntime}/${c.vlab.fixed}`,
        ...(c.absentOk ? { optional: true } : {}),
        // State files are not hashed at all (find -prune); parity.mjs judges revs and `current`.
        ...(c.selfRev ? { selfRev: c.id, exclude: c.selfRev.state } : {}) });
    } else if (c.vlab.sameProjectAsV) {
      // Same npm project directory name as V's (the generation suffix included).
      const rel = v.slice(v.indexOf('npm/projects/'));
      pairs.push({ component: c.id, kind: c.kind, blocking: c.blocking, prefix: rel, v, vlab: `${vlabRuntime}/${rel}` });
      if (c.vlab.gatewayCopy) {
        const hits = vlabGlob(c.vlab.gatewayCopy).map((p) => posix.normalize(p));
        assert(hits.length <= 1, `${c.id}: expected at most one ${c.vlab.gatewayCopy} beside ${vlabRuntime}, found ${hits.length}`);
        if (hits.length) {
          pairs.push({ component: c.id, kind: c.kind, blocking: c.blocking, prefix: rel, v, vlab: hits[0], copy: 'vlab-gateway',
            note: `VLab's Gateway loads ${c.id} from ${hits[0]} (the Worker and the release channel use runtime/); both are compared under ${rel}; only the two pinned TTFT chunks are mirrored by the release channel` });
        } else {
          pairs.at(-1).note = `no ${c.vlab.gatewayCopy} on VLab: its Gateway loads ${c.id} from runtime/`;
        }
      }
    } else if (c.vlab.glob) {
      const hits = vlabGlob(c.vlab.glob);
      assert.equal(hits.length, 1, `${c.id}: expected one ${c.vlab.glob} under ${vlabRuntime}, found ${hits.length}`);
      pairs.push({ component: c.id, kind: c.kind, blocking: c.blocking, prefix: hits[0].slice(vlabRuntime.length + 1), v, vlab: hits[0] });
    } else if (c.vlab.loadPath) {
      // What the shared Gateway actually loads. Several DingTalk projects can
      // sit in npm/projects (an old generation is still there); only the
      // load path decides.
      const hits = vlabLoadPaths.map((p) => p.replace(/\/$/, '')).filter((p) => c.vlab.loadPath.test(p));
      assert.equal(hits.length, 1, `${c.id}: expected one plugins.load.paths entry in the VLab config, found ${hits.length}`);
      const inRuntime = hits[0].startsWith(`${vlabRuntime}/`);
      pairs.push({ component: c.id, kind: c.kind, blocking: c.blocking, v, vlab: hits[0],
        prefix: inRuntime ? hits[0].slice(vlabRuntime.length + 1) : c.vlab.canonical(v),
        ...(inRuntime ? {} : { note: `VLab loads ${c.id} from outside runtime/ (${hits[0]}); bytes are compared, but it cannot be staged until scripts/vlab-channel-plugins-prep.mjs has run` }) });
    }
  }
  return pairs;
}

// release-notes: [label, suffix] of every captured component.
export const releaseNoteComponents = () => captured().map((c) => [c.label, c.suffix]);

// release-notes: file changes between two releases, per component. `from` and
// `to` map a label to { files: {path: sha} } or null (no capture of that
// component in that release). Absent in `from` only = first appearance.
export function diffReleaseComponents(from, to, labels) {
  const changes = [];
  const firstSeen = [];
  for (const label of labels) {
    if (!to[label]) continue;
    if (!from[label]) { firstSeen.push(label); continue; }
    const a = from[label].files, b = to[label].files;
    for (const p of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (a[p] === b[p]) continue;
      changes.push({ label, path: p.replace(/^\.\//, ''), before: a[p] ?? null, after: b[p] ?? null });
    }
  }
  return { changes, firstSeen };
}

// ---- self-updating components (selfRev) -----------------------------------------

export const selfRevComponents = () => COMPONENTS.filter((c) => c.selfRev);
// apps/v-map REV and the hot-swap shell's REV_PATTERN accept at most this.
export const SELF_REV = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;

// A state pattern is a path relative to the component root; `*` matches within
// one path segment. The same patterns go to `find -path './<p>' -prune` (where
// `*` also crosses '/', which these patterns never need).
const globRegex = (glob) => new RegExp(`^${glob.split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')}$`);

/**
 * What one file of a selfRev component is. `rel` is relative to the component
 * root ("./" allowed). Returns { role: 'state' | 'pointer' | 'rev' | 'shell', rev? }.
 */
export function selfRevPath(c, rel) {
  const s = c.selfRev;
  assert(s, `${c.id} is not a selfRev component`);
  const p = rel.replace(/^\.\//, '');
  // A pattern names a file or a directory: everything under a matching directory is state too.
  const parts = p.split('/');
  const prefixes = parts.map((_, i) => parts.slice(0, i + 1).join('/'));
  if (s.state.some((g) => prefixes.some((x) => globRegex(g).test(x)))) return { role: 'state' };
  if (p === s.pointer) return { role: 'pointer' };
  const m = new RegExp(`^${s.releases}/([^/]+)/.+$`).exec(p);
  if (m) return { role: 'rev', rev: m[1] };
  return { role: 'shell' };
}

/** The bytes of a pointer file that names `rev`: what the builders and release.mjs write. */
export const selfRevPointerBytes = (rev) => `${rev}\n`;

/**
 * The rev a pointer file names, from its sha256 alone (parity has only hashes):
 * the rev among `revs` whose pointer bytes hash to `sha`. null if none does.
 */
export function selfRevFromPointerSha(sha, revs, hash) {
  if (!sha) return null;
  for (const rev of revs) if (hash(selfRevPointerBytes(rev)) === sha || hash(rev) === sha) return rev;
  return null;
}

/**
 * vlab.mjs package: a release of a selfRev component that moves `current` must
 * name a rev it ships or one the plan says is already on the target
 * (plan.selfRev.present, set by scripts/self-rev-release.mjs when VLab already
 * holds that rev byte for byte). `files` are {target, content (base64)}.
 */
export function assertSelfRevPlan(files, plan = {}) {
  for (const c of selfRevComponents()) {
    const mine = files.filter((f) => c.target.test(f.target));
    if (!mine.length) continue;
    const root = c.vlab.fixed;
    const roles = mine.map((f) => ({ f, ...selfRevPath(c, f.target.slice(root.length + 1)) }));
    const state = roles.filter((r) => r.role === 'state');
    assert(!state.length, `${c.id}: ${state.map((r) => r.f.target).join(', ')} is V's own state, never part of a release`);
    const pointer = roles.find((r) => r.role === 'pointer');
    if (!pointer) continue;
    const text = Buffer.from(pointer.f.content, 'base64').toString('utf8');
    const rev = text.trim();
    assert(SELF_REV.test(rev) && text === selfRevPointerBytes(rev), `${pointer.f.target} must be one line "<rev>\\n", is ${JSON.stringify(text.slice(0, 90))}`);
    const shipped = roles.some((r) => r.role === 'rev' && r.rev === rev);
    const present = [].concat(plan.selfRev?.present ?? []).includes(rev);
    assert(shipped || present, `${pointer.f.target} switches to ${rev}, but the release ships no ${root}/${c.selfRev.releases}/${rev}/ and the plan does not list it as present`);
  }
}

/**
 * promote-to-v: what the V installer must know about a target of a selfRev
 * component (null for any other target): its role, the owner its files and
 * directories get, and the component root on V (directories from the root
 * down are given to that owner too).
 */
export function selfRevInstallInfo(target, vDirs) {
  const c = componentOfTarget(target);
  if (!c?.selfRev) return null;
  const rest = c.target.exec(target).at(-1);
  const { role, rev } = selfRevPath(c, rest);
  assert(role !== 'state', `${target} is V's own state, never part of a release`);
  assert(vDirs[c.id], `${c.id}: V directory not resolved`);
  return { component: c.id, role, ...(rev ? { rev } : {}), owner: c.selfRev.owner, root: vDirs[c.id] };
}

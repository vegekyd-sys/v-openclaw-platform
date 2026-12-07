// The agent administers its own machine as V does: passwordless sudo for the service user (logged),
// and `sudo v-self-restart` (V's scripts/v-self-restart.py, shipped in runtime/ops) as the one way it
// restarts its own Gateway. The Gateway unit's NoNewPrivileges=false is the other half
// (systemd/openclaw-gateway.service). Written by `vctl units`, which every install, update, rollback
// and reconfigure runs; removed by uninstall.sh.
//
// Why: 车脉 2026-12-07. The agent could not change a key: /etc/v/secrets.env is root's, put-secrets and
// reconfigure need root, and the unit's NoNewPrivileges=true blocked sudo outright. V has had both
// since July (/etc/sudoers.d/openclaw-root-maintenance, drop-in 25-v-self-maintenance.conf).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export const ADMIN = {
  sudoers: '/etc/sudoers.d/v-agent-root',
  selfRestart: '/usr/local/sbin/v-self-restart',
  selfRestartState: '/var/lib/v-self-restart',
};

const USER_RE = /^[a-z_][a-z0-9_-]{0,31}$/;

/** V's /etc/sudoers.d/openclaw-root-maintenance, for this machine's service user. */
export function sudoersText(user) {
  if (!USER_RE.test(user)) throw new Error(`bad service user: ${user}`);
  return [
    '# v-distro (vctl units): the agent administers this machine, as V does',
    '# (V: /etc/sudoers.d/openclaw-root-maintenance). sudo I/O is logged for reconstruction.',
    `Defaults:${user} log_output`,
    `${user} ALL=(ALL:ALL) NOPASSWD: ALL`,
    '',
  ].join('\n');
}

const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/**
 * /usr/local/sbin/v-self-restart: V's script with this machine's paths. Every name it uses has a
 * V_SELF_RESTART_* override (docs/v-self-restart.md); the ones that differ from V:
 *  - no second Worker config, and no state-DB cleanup (the unit's ExecStartPre clears Codex leftovers);
 *  - the OpenClaw CLI is runtime/ops/v-openclaw-cli, which needs root to read /etc/v/secrets.env and
 *    then runs as the service user with the Gateway's environment, so RUN_AS is root here;
 *  - the agent id is this release's (components.json agentId).
 * Results go to Feishu through runtime/ops/sentinel.py, the v-distro stand-in for V's sentinel.
 */
export function selfRestartWrapper({ prefix, home, agentId }) {
  if (!/^[A-Za-z0-9_-]+$/.test(agentId)) throw new Error(`bad agent id: ${agentId}`);
  const ops = path.join(prefix, 'current', 'runtime', 'ops');
  const env = {
    UNIT: 'openclaw-gateway.service',
    CONFIG: path.join(home, '.openclaw', 'openclaw.json'),
    WORKER_CONFIG: '',
    // A path that never exists: V's script then skips its own Codex cleanup (an empty value would be
    // passed on as an empty argument and fail). The unit's ExecStartPre does that cleanup on every start.
    STATE_DB: '/nonexistent/v-distro-codex-cleanup-is-ExecStartPre',
    RUN_AS: 'root',
    RUN_AS_HOME: '/root',
    OPENCLAW: path.join(ops, 'v-openclaw-cli'),
    AGENT: agentId,
  };
  return [
    '#!/bin/sh',
    '# v-distro (vctl units): V\'s v-self-restart with this machine\'s paths. The only way the agent',
    '# restarts its own Gateway (TOOLS.md, RUNBOOK 8.7). sudo v-self-restart --help',
    ...Object.entries(env).map(([k, v]) => `export V_SELF_RESTART_${k}=${shq(v)}`),
    // -B: `import sentinel` must not leave __pycache__ in the release (install-release re-verifies it).
    `exec /usr/bin/python3 -B ${shq(path.join(ops, 'v-self-restart.py'))} "$@"`,
    '',
  ].join('\n');
}

function writeIfChanged(file, text, mode) {
  const same = fs.existsSync(file) && fs.readFileSync(file, 'utf8') === text;
  if (!same) {
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, text, { mode });
    fs.chmodSync(tmp, mode);
    return { tmp, changed: true };
  }
  fs.chmodSync(file, mode);
  return { tmp: null, changed: false };
}

/**
 * Write both files. The sudoers file is checked with `visudo -cf` before it replaces the old one: a
 * broken file under /etc/sudoers.d breaks sudo for everyone on the machine.
 * @returns {{sudoers: string, selfRestart: string, changed: string[]}}
 */
export function installAgentAdmin({ user, prefix, home, agentId, root = '', visudo = 'visudo' }) {
  const sudoers = root + ADMIN.sudoers;
  const wrapper = root + ADMIN.selfRestart;
  const changed = [];
  fs.mkdirSync(path.dirname(sudoers), { recursive: true });
  const s = writeIfChanged(sudoers, sudoersText(user), 0o440);
  if (s.tmp) {
    if (visudo) {
      const r = spawnSync(visudo, ['-cf', s.tmp], { encoding: 'utf8' });
      if (r.status !== 0) { fs.rmSync(s.tmp, { force: true }); throw new Error(`visudo rejected ${ADMIN.sudoers}: ${(r.stderr || r.stdout || r.error?.message || '').trim()}`); }
    }
    fs.renameSync(s.tmp, sudoers);
    changed.push(ADMIN.sudoers);
  }
  fs.mkdirSync(path.dirname(wrapper), { recursive: true });
  const w = writeIfChanged(wrapper, selfRestartWrapper({ prefix, home, agentId }), 0o755);
  if (w.tmp) { fs.renameSync(w.tmp, wrapper); changed.push(ADMIN.selfRestart); }
  return { sudoers: ADMIN.sudoers, selfRestart: ADMIN.selfRestart, changed };
}

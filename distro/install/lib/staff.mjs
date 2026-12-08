// Two agents behind one Feishu app (install.env V_DUAL_AGENT=1): the host side of it.
// config/openclaw-config.mjs routes and limits the agents; this file makes the limits real:
//
//  - the staff agent's commands run on a local OpenClaw node host as STAFF.user, who is not root,
//    has no sudo and holds no key: the node connects with its own paired device credential (role
//    node, no operator scopes), never with the Gateway token (pairStaffNode);
//  - that user may enter the Gateway user's home only far enough to reach the staff workspace
//    (read/write) and the global skills (read); every other entry of the state directory loses its
//    "other" bits, and the management workspace is 0700 (staffPermissionCommands);
//  - the management agent's workspace starts as a full copy of the staff workspace (initManagementWorkspace);
//  - each workspace's TOOLS.md gets a short marked section saying which agent it is (roleSection).
//
// As Mirror V runs for Meorient (2026-12-09: node "xiaoao-employee-exec" as vmeorient), except that
// Meorient's node keeps the Gateway token in its environment, which its own commands can read.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// Same values as config/openclaw-config.mjs STAFF and MANAGEMENT_ID (staff.test.mjs keeps them equal).
export const STAFF = Object.freeze({ user: 'v-staff', home: '/home/v-staff', nodeName: 'V staff exec' });
export const MANAGEMENT_ID = 'management';
export const NODE_UNIT = 'v-staff-node.service';
// The ACL keeper starts first: OpenClaw's file tools create files 0600 (staff-acl-watch.py).
export const ACL_UNIT = 'v-staff-acl.service';
export const UNITS = Object.freeze([ACL_UNIT, NODE_UNIT]);
export const ROUTE_LOG = 'agent-route.log';

export const dualEnabled = (env) => String(env?.V_DUAL_AGENT ?? '').trim() === '1';
export const managementWorkspaceOf = (stateDir) => path.join(stateDir, 'workspace-management');
export const nodeStateDir = (staffHome = STAFF.home) => path.join(staffHome, '.openclaw-node');

/**
 * The commands (argv arrays, run as root, in order) that give the staff user exactly its workspace
 * and the global skills. Idempotent. `entries` = names directly under the state directory.
 */
export function staffPermissionCommands({ home, stateDir, workspace, managementWorkspace, staffUser = STAFF.user, gatewayUser, entries }) {
  const u = staffUser;
  const cmds = [
    // Enter, not list: x only on the two directories above the workspace.
    ['setfacl', '-m', `u:${u}:x`, home, stateDir],
    // The workspace both ways; default ACLs so files either side creates stay usable by the other
    // (the Gateway runs with UMask=0077, the node with 0007; a default ACL overrides the umask).
    ['setfacl', '-R', '-m', `u:${u}:rwX,u:${gatewayUser}:rwX`, workspace],
    ['find', workspace, '-type', 'd', '-exec', 'setfacl', '-m', `d:u:${u}:rwX,d:u:${gatewayUser}:rwX`, '{}', '+'],
    // Global skills: read and run, not change.
    ['setfacl', '-R', '-m', `u:${u}:rX`, path.join(stateDir, 'skills')],
    ['find', path.join(stateDir, 'skills'), '-type', 'd', '-exec', 'setfacl', '-m', `d:u:${u}:rX`, '{}', '+'],
  ];
  const keep = new Set([path.basename(workspace), 'skills']);
  for (const name of [...entries].sort()) {
    if (keep.has(name)) continue;
    cmds.push(['chmod', '-R', 'o-rwx', path.join(stateDir, name)]);
  }
  if (managementWorkspace) cmds.push(['chmod', '0700', managementWorkspace]);
  return cmds;
}

/** sha256 of every file under dir (symlinks as their target text), keyed by relative path. */
export function treeHashes(dir) {
  const out = {};
  const walk = (d, rel) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const r = rel ? `${rel}/${ent.name}` : ent.name;
      const p = path.join(d, ent.name);
      if (ent.isSymbolicLink()) out[r] = `link:${fs.readlinkSync(p)}`;
      else if (ent.isDirectory()) walk(p, r);
      else if (ent.isFile()) out[r] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
    }
  };
  walk(dir, '');
  return out;
}

/**
 * First time only: the management workspace is a full copy of the staff workspace (memory, work, state,
 * git history), checked file by file before it is put in place. Later runs leave it alone.
 * copy(src, dst) does the copy (cp -a in vctl; fs.cpSync in tests).
 */
export function initManagementWorkspace({ workspace, managementWorkspace, copy }) {
  if (fs.existsSync(managementWorkspace)) return { created: false };
  const partial = `${managementWorkspace}.partial`;
  fs.rmSync(partial, { recursive: true, force: true });
  copy(workspace, partial);
  const a = treeHashes(workspace);
  const b = treeHashes(partial);
  const differ = Object.keys(a).filter((k) => a[k] !== b[k]);
  // The staff agent may write while the copy runs; files it changed in between are listed, the rest must match.
  const missing = Object.keys(a).filter((k) => !(k in b));
  if (missing.length > Object.keys(a).length * 0.01) {
    fs.rmSync(partial, { recursive: true, force: true });
    throw new Error(`management workspace copy is missing ${missing.length} files (first: ${missing.slice(0, 3).join(', ')})`);
  }
  fs.renameSync(partial, managementWorkspace);
  fs.chmodSync(managementWorkspace, 0o700);
  return { created: true, files: Object.keys(b).length, differedWhileCopying: differ.length };
}

const BEGIN = '<!-- v-dual-agent:begin -->';
const END = '<!-- v-dual-agent:end -->';

/** The marked TOOLS.md section for one side. Names are the display names (V_AGENT_NAME, V_MANAGEMENT_AGENT_NAME). */
export function roleSection(role, { staffName, managementName }) {
  const s = staffName;
  const m = managementName;
  const body = role === 'staff' ? [
    `## 双 Agent：你是员工版「${s}」`,
    '',
    `这台机器上同一个飞书应用后面有两个 Agent：你（「${s}」，给全员用）和「${m}」（只给管理层用）。回复卡片左下角的 Agent 名就是区分。`,
    '',
    `- 你不是 root。你的命令在系统用户 \`${STAFF.user}\` 下运行，没有 sudo，也拿不到这台机器的 key。换 key、重启、装系统软件、改配置，都由「${m}」做；有人要你做，告诉他请管理层找「${m}」。`,
    `- 你看不到「${m}」的记忆和会话，也不要说你能看到。`,
    `- 一个群由哪个 Agent 服务，是管理员定的。有人在群里说「这个群用${m}」，回复：请名单里的管理员私聊「${m}」切换。`,
    '- 不知道、也不要猜公司的财务、薪酬、融资、合同金额；这类问题请对方找管理层。',
  ] : [
    `## 双 Agent：你是管理版「${m}」`,
    '',
    `这台机器上同一个飞书应用后面有两个 Agent：你（「${m}」，只给管理层用）和员工版「${s}」（给全员用）。回复卡片左下角的 Agent 名就是区分。`,
    '',
    '- 谁能用你：主人和 install.env `V_MANAGEMENT_ALLOW_FROM` 里的人（他们的私聊默认就是你），以及 `V_MANAGEMENT_GROUPS` 里的群。',
    `- **跟名单外的人说话时**（例如你被放进了有普通员工的群），不透露财务、薪酬、人事、融资、合同金额等敏感信息，回一句「这个需要管理层私聊」。`,
    `- **切换群**：名单里的人让你把某个群交给你或交回「${s}」时，执行 \`sudo v-ctl agent-route --group <oc_…> --to management|staff --by <他的 open_id>\`（私聊用 \`--dm <ou_…>\`），立即生效；然后在那个群里说一句「本群已改由 X 服务」。名单外的人让你切，拒绝。`,
    `- 你能搜到「${s}」的记忆（memory_search 会带出它的 memory/），能看它的会话（sessions_list / sessions_history）。引用时注明来源，不把它的原文搬进你自己的记忆。`,
    `- 往「${s}」的工作区写东西要显式，先去掉财务和管理层私密内容；不做自动同步。`,
    `- 这台机器的维护（换 key、重启、装软件）由你做，「${s}」没有 root。`,
  ];
  return `${BEGIN}\n${body.join('\n')}\n${END}\n`;
}

/** TOOLS.md text with the section put in (replacing an earlier one), or removed when section is null. */
export function withRoleSection(text, section) {
  const t = text ?? '';
  const i = t.indexOf(BEGIN);
  const j = t.indexOf(END);
  const without = i >= 0 && j > i ? `${t.slice(0, i).replace(/\n+$/, '\n')}${t.slice(j + END.length).replace(/^\n+/, '')}` : t;
  if (!section) return without;
  return `${without.replace(/\n*$/, '\n\n')}${section}`;
}

/** The node host's unit (systemd/staff/v-staff-node.service) with its placeholders filled. */
export function fillUnit(text, vars) {
  let out = text;
  for (const [k, v] of Object.entries(vars)) out = out.split(k).join(v);
  if (/@[A-Z_]+@/.test(out)) throw new Error('unfilled placeholder in the staff node unit');
  return out;
}

/** install.env V_STAFF_ENV_KEYS: the only secrets.env keys the staff node gets (none by default). */
export function staffEnvFile(env, secrets) {
  const keys = String(env?.V_STAFF_ENV_KEYS ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  const bad = keys.filter((k) => !/^[A-Z][A-Z0-9_]*$/.test(k) || /^(OPENCLAW_|CLOUDFLARE_API_TOKEN$|FEISHU_APP_SECRET$)/.test(k));
  if (bad.length) throw new Error(`V_STAFF_ENV_KEYS may not contain ${bad.join(', ')}`);
  const lines = keys.filter((k) => secrets[k]).map((k) => `${k}=${secrets[k]}`);
  return { keys: keys.filter((k) => secrets[k]), missing: keys.filter((k) => !secrets[k]), text: `# v-distro: keys the staff agent's commands may use (V_STAFF_ENV_KEYS). Root only.\n${lines.join('\n')}${lines.length ? '\n' : ''}` };
}

/**
 * install.env after `agent-route`: one group or DM moved to (or away from) the management agent.
 * Returns the new text and whether anything changed. Lists stay comma-separated, order kept.
 */
export function routeEnv(text, { group, dm, to }) {
  if (!['management', 'staff'].includes(to)) throw new Error('--to must be management or staff');
  const key = group ? 'V_MANAGEMENT_GROUPS' : 'V_MANAGEMENT_ALLOW_FROM';
  const id = group || dm;
  if (group && !/^oc_[0-9a-zA-Z]+$/.test(group)) throw new Error('--group must look like oc_...');
  if (dm && !/^ou_[0-9a-zA-Z]+$/.test(dm)) throw new Error('--dm must look like ou_...');
  if (!id || (group && dm)) throw new Error('give exactly one of --group, --dm');
  const lines = text.split('\n');
  const idx = lines.findIndex((l) => l.startsWith(`${key}=`));
  const list = idx >= 0 ? lines[idx].slice(key.length + 1).split(',').map((x) => x.trim()).filter(Boolean) : [];
  const next = to === 'management' ? (list.includes(id) ? list : [...list, id]) : list.filter((x) => x !== id);
  if (next.join(',') === list.join(',')) return { text, changed: false, key };
  const line = `${key}=${next.join(',')}`;
  if (idx >= 0) lines[idx] = line;
  else lines.splice(lines[lines.length - 1] === '' ? lines.length - 1 : lines.length, 0, line);
  return { text: lines.join('\n'), changed: true, key };
}

// Memory limits set with `systemctl set-property` live in /etc/systemd/system.control (or
// /run/systemd/system.control for --runtime), which systemd reads before the unit and its normal
// drop-ins. On 车脉 2026-12-14 V added 25G/27G that way as a stopgap; after this release those files
// would keep overriding the values in the unit. `vctl units` takes them over instead of leaving two
// sources of truth: the files stay, their MemoryHigh/MemoryMax lines become the unit's values.
import fs from 'node:fs';
import path from 'node:path';

const KEYS = ['MemoryHigh', 'MemoryMax'];

/** The drop-in files under a system.control root that set MemoryHigh or MemoryMax. */
export function memoryOverrideFiles(root, unit = 'openclaw-gateway.service') {
  const dir = path.join(root, `${unit}.d`);
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const found = [];
  for (const name of names.sort()) {
    if (!name.endsWith('.conf')) continue;
    const file = path.join(dir, name);
    let text;
    try {
      if (!fs.lstatSync(file).isFile()) continue;
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    if (KEYS.some((k) => new RegExp(`^\\s*${k}\\s*=`, 'm').test(text))) found.push({ file, text });
  }
  return found;
}

/**
 * Rewrite MemoryHigh/MemoryMax in those files to `{ high, max }`. Original files are copied to
 * backupDir first (when given). Returns the files whose bytes changed; idempotent.
 */
export function takeOverGatewayMemoryOverrides({ root, unit = 'openclaw-gateway.service', high, max, backupDir = null }) {
  const values = { MemoryHigh: high, MemoryMax: max };
  const changed = [];
  for (const { file, text } of memoryOverrideFiles(root, unit)) {
    let next = text;
    for (const key of KEYS) {
      if (values[key] == null) continue;
      next = next.replace(new RegExp(`^(\\s*${key}\\s*=).*$`, 'gm'), `$1${values[key]}`);
    }
    if (next === text) continue;
    if (backupDir) {
      fs.mkdirSync(backupDir, { recursive: true });
      fs.writeFileSync(path.join(backupDir, path.basename(file)), text);
    }
    const tmp = `${file}.v-distro-tmp`;
    fs.writeFileSync(tmp, next, { mode: 0o644 });
    fs.renameSync(tmp, file);
    changed.push(file);
  }
  return changed;
}

// Memory limits set with `systemctl set-property` live in /etc/systemd/system.control (or
// /run/systemd/system.control for --runtime), which systemd reads before the unit and its normal
// drop-ins. On 车脉 2026-12-14 V added 25G/27G that way as a stopgap; after this release those files
// would keep overriding the values in the unit. `vctl units` removes them (originals backed up) so the
// unit is the only source of truth, and a rollback to an older unit really has no ceiling again.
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
 * Remove those files, copying each to backupDir first (when given). Returns the files removed;
 * idempotent.
 */
export function removeGatewayMemoryOverrides({ root, unit = 'openclaw-gateway.service', backupDir = null }) {
  const removed = [];
  for (const { file, text } of memoryOverrideFiles(root, unit)) {
    if (backupDir) {
      fs.mkdirSync(backupDir, { recursive: true });
      fs.writeFileSync(path.join(backupDir, path.basename(file)), text);
    }
    fs.rmSync(file, { force: true });
    removed.push(file);
  }
  return removed;
}

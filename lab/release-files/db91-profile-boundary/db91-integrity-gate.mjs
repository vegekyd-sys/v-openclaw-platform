// Reuse an integrity check within ONE trusted Gateway lifecycle, like a live
// connection cache, across its child processes. This is NOT an immutable-file
// certificate: ordinary SQLite transactions may change data after the check.
// Full native migration/repair verification and the daily verifier stay active.
import fs from 'node:fs';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';

export const FORMAT = 'openclaw-db91-integrity-gate-v1';
export const MAX_AGE_MS = 26 * 60 * 60 * 1000;
const HASH = value => createHash('sha256').update(value).digest('hex');
const asString = value => typeof value === 'bigint' ? value.toString() : value;
const stats = {full: 0, reused: 0, restored: 0, failed: 0, published: 0};
const connectionFiles = new WeakMap();
export function getIntegrityGateStats() {return {pid: process.pid, ...stats};}

// Check inherited profile paths before bootstrap can replace the epoch or
// create a new lifecycle, and again at the CLI receipt boundary.
export function assertDb91Profile(env) {
  const root = env.OPENCLAW_DB91_INTEGRITY_STATE_ROOT;
  const state = env.OPENCLAW_STATE_DIR;
  const epoch = env.OPENCLAW_DB91_INTEGRITY_EPOCH;
  const directory = env.OPENCLAW_DB91_INTEGRITY_DIR;
  if (root && state && path.resolve(state) !== path.resolve(root)) {
    throw new Error("DB91 integrity lifecycle does not match the selected state directory");
  }
  if (!epoch && !directory) {
    return null;
  }
  if (!epoch || !/^[a-f0-9-]{32,64}$/.test(epoch) || !directory || !path.isAbsolute(directory)) {
    throw new Error("Invalid DB91 integrity gate configuration");
  }
  const selected = root || state;
  if (
    path.basename(directory) !== epoch ||
    (selected && path.resolve(selected, ".db91-integrity", epoch) !== directory)
  ) {
    throw new Error("DB91 integrity lifecycle does not match the selected state directory");
  }
  return { epoch, directory };
}

function configuration(env = process.env) {
  const profile = assertDb91Profile(env);
  if (!profile) {
    return null;
  }
  const { directory } = profile;
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync(directory) !== directory || (stat.mode & 0o077) || (process.getuid && stat.uid !== process.getuid())) throw new Error('DB91 integrity directory must be private, owned, and nonsymlinked');
  return profile;
}

function paths(cfg, filename) {
  const key = HASH(path.resolve(filename));
  return {receipt: path.join(cfg.directory, key + '.json'), revoked: path.join(cfg.directory, key + '.revoked.json'), global: path.join(cfg.directory, 'global.revoked.json')};
}

function readOwnedJson(filename) {
  let fd;
  try {
    fd = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > 65536 || (stat.mode & 0o077) || (process.getuid && stat.uid !== process.getuid())) return null;
    return JSON.parse(fs.readFileSync(fd, 'utf8'));
  } catch (error) {
    if (['ENOENT', 'ELOOP'].includes(error.code) || error instanceof SyntaxError) return null;
    throw error;
  } finally {if (fd !== undefined) fs.closeSync(fd);}
}

function atomicJson(filename, value) {
  const temporary = filename + '.' + process.pid + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temporary, JSON.stringify(value) + '\n', {mode: 0o600, flag: 'wx'});
    fs.renameSync(temporary, filename);
  } finally {
    try {fs.unlinkSync(temporary);} catch (error) {if (error.code !== 'ENOENT') throw error;}
  }
}

export function readDatabaseIdentity(db, filename, agentId) {
  const normalized = path.resolve(filename);
  const stat = fs.lstatSync(normalized, {bigint: true});
  if (!stat.isFile() || stat.isSymbolicLink() || fs.realpathSync(normalized) !== normalized) throw new Error('DB91 integrity target must be a regular, nonsymlinked database');
  const version = db.prepare('PRAGMA user_version').get().user_version;
  const cookie = db.prepare('PRAGMA schema_version').get().schema_version;
  const owner = db.prepare("SELECT role, agent_id, schema_version FROM schema_meta WHERE meta_key = 'primary'").get();
  if (version !== 19 || owner?.role !== 'agent' || owner?.agent_id !== agentId || owner?.schema_version !== 19) throw new Error('DB91 integrity identity requires current schema and exact agent ownership');
  const schema = db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all();
  return {
    path: normalized, agentId, version, cookie,
    dev: asString(stat.dev), ino: asString(stat.ino), birthtimeNs: asString(stat.birthtimeNs), uid: asString(stat.uid),
    schemaHash: HASH(JSON.stringify(schema))
  };
}

// incremental_vacuum shrinks the file legitimately; SQLite then writes the new page count
// into the header (offset 28, valid while the change counter at 24 equals the one at 92).
export function shrunkBySqlite(filename, size) {
  let fd;
  try {
    fd = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const header = Buffer.alloc(100);
    if (fs.readSync(fd, header, 0, 100, 0) !== 100 || header.toString("latin1", 0, 16) !== "SQLite format 3\u0000") return false;
    const rawPageSize = header.readUInt16BE(16);
    const pageSize = rawPageSize === 1 ? 65536 : rawPageSize;
    if (header.readUInt32BE(24) !== header.readUInt32BE(92)) return false;
    const pages = header.readUInt32BE(28);
    return pages > 0 && pages * pageSize === size;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function sameIdentity(left, right) {return JSON.stringify(left) === JSON.stringify(right);}

function readMarker(filename) {
  const marker = readOwnedJson(filename);
  if (!marker) {
    if (fs.existsSync(filename)) throw new Error('Invalid database verification revocation marker');
    return 'none';
  }
  if (marker.format !== FORMAT || typeof marker.nonce !== 'string') throw new Error('Invalid database verification revocation marker');
  return marker.nonce;
}
function readFence(locations) {return readMarker(locations.revoked) + '|' + readMarker(locations.global);}

export function beginVerification(db, filename, agentId, {env = process.env} = {}) {
  const cfg = configuration(env);
  if (!cfg) return null;
  return {epoch: cfg.epoch, identity: readDatabaseIdentity(db, filename, agentId), minimumFileBytes: fs.statSync(filename).size, fence: readFence(paths(cfg, filename))};
}

// Why a proof (a receipt, or this lifecycle's admission record) cannot stand for a full check of
// filename right now; 'reusable' when it can. One rule for both, so neither is weaker.
function proofRejection(proof, cfg, fence, db, filename, agentId, now) {
  if (!proof) return 'no-receipt';
  if (proof.format !== FORMAT || proof.epoch !== cfg.epoch) return 'foreign-epoch';
  if (proof.fence !== fence) return 'revoked';
  if (!Number.isFinite(proof.checkedAt) || proof.checkedAt > now + 30000 || now - proof.checkedAt > MAX_AGE_MS) return 'expired';
  if (!Number.isSafeInteger(proof.minimumFileBytes) || proof.minimumFileBytes < 0) return 'invalid';
  const size = fs.statSync(filename).size;
  if (size < proof.minimumFileBytes && !shrunkBySqlite(filename, size)) return 'file-shrunk';
  return sameIdentity(proof.identity, readDatabaseIdentity(db, filename, agentId)) ? 'reusable' : 'identity-changed';
}

export function explainReusableVerification(db, filename, agentId, {env = process.env, now = Date.now()} = {}) {
  const cfg = configuration(env);
  if (!cfg) return 'gate-off';
  const locations = paths(cfg, filename);
  return proofRejection(readOwnedJson(locations.receipt), cfg, readFence(locations), db, filename, agentId, now);
}

export function readReusableVerification(db, filename, agentId, options = {}) {
  return explainReusableVerification(db, filename, agentId, options) === 'reusable';
}

// The admission record: the proofs on which this lifecycle's Gateway was admitted (full preflight or
// clean-restart carry), written once by the bootstrap and never rewritten. Receipts are a mutable cache
// of the same proofs; if a receipt is missing, the admission proof is checked by exactly the receipt
// rules above (same epoch, same fence -- so any revocation since admission still wins -- age, size and
// file identity now) and, when it holds, published again as the receipt. Without this, a missing
// receipt made the first open of a large database re-check it in full on the opening thread: on
// 2026-11-26 the Gateway main thread spent 22.7 min on makaron after a full preflight had passed.
export const ADMISSION_FORMAT = 'openclaw-db91-admission-v1';
const ADMISSION = 'admission.json';

export function publishAdmission(proofs, {env = process.env, now = Date.now()} = {}) {
  const cfg = configuration(env);
  if (!cfg) return 0;
  const databases = {};
  for (const proof of proofs) {
    if (!proof || proof.format !== FORMAT || proof.epoch !== cfg.epoch || typeof proof.identity?.path !== 'string') continue;
    databases[HASH(path.resolve(proof.identity.path))] = proof;
  }
  const filename = path.join(cfg.directory, ADMISSION);
  const temporary = filename + '.' + process.pid + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temporary, JSON.stringify({format: ADMISSION_FORMAT, epoch: cfg.epoch, pid: process.pid, admittedAt: now, databases}) + '\n', {mode: 0o600, flag: 'wx'});
    fs.linkSync(temporary, filename); // never replaces an existing record
  } finally {
    try {fs.unlinkSync(temporary);} catch (error) {if (error.code !== 'ENOENT') throw error;}
  }
  return Object.keys(databases).length;
}

function readAdmissionProof(cfg, filename) {
  const record = readOwnedJson(path.join(cfg.directory, ADMISSION));
  if (record?.format !== ADMISSION_FORMAT || record.epoch !== cfg.epoch || typeof record.databases !== 'object' || !record.databases) return null;
  return record.databases[HASH(path.resolve(filename))] ?? null;
}

// Republish this lifecycle's admission proof for filename when it still holds; returns the outcome.
export function restoreAdmittedVerification(db, filename, agentId, {env = process.env, now = Date.now()} = {}) {
  const cfg = configuration(env);
  if (!cfg) return 'gate-off';
  const locations = paths(cfg, filename);
  const proof = readAdmissionProof(cfg, filename);
  const outcome = proof ? proofRejection(proof, cfg, readFence(locations), db, filename, agentId, now) : 'not-admitted';
  if (outcome !== 'reusable') return outcome;
  publishVerificationProof(proof, filename, {env, now});
  return 'restored';
}

export function recordSuccessfulVerification(db, filename, agentId, {env = process.env, now = Date.now(), source = 'native-full-open', ticket} = {}) {
  const proof = finishVerification(db, filename, agentId, {env, now, source, ticket});
  return proof ? publishVerificationProof(proof, filename, {env}) : false;
}

export function finishVerification(db, filename, agentId, {env = process.env, now = Date.now(), source = 'native-full-open', ticket} = {}) {
  const cfg = configuration(env);
  if (!cfg) return null;
  const locations = paths(cfg, filename);
  const identity = readDatabaseIdentity(db, filename, agentId);
  if (!ticket || ticket.epoch !== cfg.epoch || !sameIdentity(ticket.identity, identity) || ticket.fence !== readFence(locations)) return null;
  return {format: FORMAT, epoch: cfg.epoch, identity, minimumFileBytes: ticket.minimumFileBytes, fence: ticket.fence, checkedAt: now, source};
}

export function publishVerificationProof(proof, filename, {env = process.env, now = Date.now()} = {}) {
  const cfg = configuration(env);
  if (!cfg || !proof || proof.format !== FORMAT || proof.epoch !== cfg.epoch || proof.identity?.path !== path.resolve(filename) || proof.identity?.version !== 19 || typeof proof.identity?.agentId !== 'string' || !/^[a-f0-9]{64}$/.test(proof.identity?.schemaHash ?? '') || !Number.isSafeInteger(proof.minimumFileBytes) || proof.minimumFileBytes < 0 || !Number.isFinite(proof.checkedAt) || proof.checkedAt > now + 30000 || now - proof.checkedAt > MAX_AGE_MS) return false;
  const locations = paths(cfg, filename);
  if (proof.fence !== readFence(locations)) return false;
  const current = readOwnedJson(locations.receipt);
  if (current?.epoch === cfg.epoch && current?.fence === proof.fence && current.checkedAt > proof.checkedAt) return false;
  atomicJson(locations.receipt, proof);
  stats.published++;
  // Never delete a revocation marker. A concurrent new invalidation wins even
  // if it lands between the comparison above and this atomic receipt publish.
  return true;
}

// A database admitted after an unclean exit with bounded checks only (db91-restart-carry.mjs) holds a
// provisional proof: this lifecycle's processes reuse it, like any receipt, so no opening thread checks
// the file in full, but it still owes a full check. The background verifier runs that check first; its
// result replaces the provisional proof. A provisional proof is never carried across another crash.
export const PROVISIONAL_SOURCE = 'bounded-crash-admission';
export const isProvisionalProof = proof => proof?.provisional === true || proof?.source === PROVISIONAL_SOURCE;

// The background verifier (openclaw-database-verify) re-checks every database 5 min after each Gateway
// start and then daily. A database whose current receipt is a full check younger than dueMs does not need
// that post-start scan (on V: 59 GB, 30-70 min of disk reads and a flushed page cache after every
// restart); it is checked once its receipt reaches dueMs, so every database is still fully checked at
// least daily and its receipt stays inside MAX_AGE_MS for the next restart's carry.
export const VERIFY_DUE_MS = 22 * 60 * 60 * 1000;
export function verificationDue(filename, {env = process.env, now = Date.now()} = {}) {
  const dueMs = Number(env.OPENCLAW_DB91_VERIFY_DUE_MS) || VERIFY_DUE_MS;
  if (env.OPENCLAW_DB91_VERIFY_SKIP_FRESH === '0') return {due: true, reason: 'skip-disabled'};
  try {
    const cfg = configuration(env);
    if (!cfg) return {due: true, reason: 'gate-off'};
    const locations = paths(cfg, filename);
    const receipt = readOwnedJson(locations.receipt);
    if (!receipt || receipt.format !== FORMAT || receipt.epoch !== cfg.epoch) return {due: true, reason: 'no-receipt'};
    if (receipt.fence !== readFence(locations)) return {due: true, reason: 'revoked'};
    if (isProvisionalProof(receipt)) return {due: true, reason: 'provisional'};
    if (!Number.isFinite(receipt.checkedAt) || receipt.checkedAt > now + 30000) return {due: true, reason: 'invalid'};
    const dueAt = receipt.checkedAt + Math.min(dueMs, MAX_AGE_MS);
    return now >= dueAt ? {due: true, reason: 'expired', checkedAt: receipt.checkedAt} : {due: false, dueAt, checkedAt: receipt.checkedAt, source: receipt.source};
  } catch {return {due: true, reason: 'unreadable'};}
}

// Optional hooks for the existing native read-only verification child. Fail to
// cache on incompatible metadata; never change the child's full-check result.
export function captureNativeVerificationFile(filename, {env = process.env} = {}) {
  if (!configuration(env)) return null;
  try {if (fs.realpathSync(filename) !== path.resolve(filename)) return null; return fileIdentity(filename);} catch {return null;}
}

export function beginNativeVerification(db, filename, {env = process.env, expectedFileIdentity} = {}) {
  if (!configuration(env)) return null;
  try {
    // Capture before open, compare after open: a replacement in that interval
    // must not certify a new path using a handle to the old inode.
    if (!expectedFileIdentity || expectedFileIdentity !== fileIdentity(filename)) return null;
    const owner = db.prepare("SELECT role, agent_id, schema_version FROM schema_meta WHERE meta_key = 'primary'").get();
    if (owner?.role !== 'agent' || owner.schema_version !== 19 || typeof owner.agent_id !== 'string') return null;
    return beginVerification(db, filename, owner.agent_id, {env});
  } catch {return null;}
}

export function finishNativeVerification(db, filename, ticket, {env = process.env} = {}) {
  if (!ticket) return null;
  try {return finishVerification(db, filename, ticket.identity.agentId, {env, ticket, source: 'native-verifier-child'});} catch {return null;}
}

export function invalidateVerification(filename, {env = process.env, reason = 'lifecycle-invalidated'} = {}) {
  const cfg = configuration(env);
  if (!cfg) return;
  const locations = paths(cfg, filename);
  // Revocation must become visible before deleting a successful receipt.
  atomicJson(locations.revoked, {format: FORMAT, epoch: cfg.epoch, nonce: randomUUID(), at: Date.now(), reason});
  try {fs.unlinkSync(locations.receipt);} catch (error) {if (error.code !== 'ENOENT') throw error;}
}

export function invalidateAllVerifications({env = process.env, reason = 'maintenance'} = {}) {
  const cfg = configuration(env);
  if (!cfg) return;
  atomicJson(path.join(cfg.directory, 'global.revoked.json'), {format: FORMAT, epoch: cfg.epoch, nonce: randomUUID(), at: Date.now(), reason});
}

export function assertNotRevoked(filename, {env = process.env} = {}) {
  const cfg = configuration(env);
  if (!cfg) return;
  const locations = paths(cfg, filename);
  const fence = readFence(locations);
  const receipt = readOwnedJson(locations.receipt);
  if (fence !== 'none|none' && (!receipt || receipt.epoch !== cfg.epoch || receipt.fence !== fence)) {
    const error = new Error('Database verification was revoked; close and revalidate before using this cached connection');
    error.name = 'DB91IntegrityVerificationRevokedError';
    throw error;
  }
}

function fileIdentity(filename) {
  const stat = fs.lstatSync(filename, {bigint: true});
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('DB91 cached connection path is no longer a regular database');
  return [stat.dev, stat.ino, stat.birthtimeNs].map(String).join(':');
}

export function rememberConnection(db, filename, {env = process.env} = {}) {
  if (configuration(env)) connectionFiles.set(db, fileIdentity(filename));
}

export function assertConnectionUsable(db, filename, {env = process.env} = {}) {
  if (!configuration(env)) return;
  assertNotRevoked(filename, {env});
  if (connectionFiles.get(db) !== fileIdentity(filename)) {
    const error = new Error('Database file was replaced after this connection opened; close and revalidate before reuse');
    error.name = 'DB91IntegrityConnectionReplacedError';
    throw error;
  }
}

function isTransientStorageError(error) {
  let current = error;
  for (let depth = 0; current && depth < 4; depth++, current = current.cause) {
    if (['SQLITE_BUSY', 'SQLITE_LOCKED'].includes(current.code)) return true;
    if (Number.isInteger(current.errcode) && [5, 6].includes(current.errcode & 255)) return true;
    if (current.name === 'AbortError') return true;
  }
  return false;
}

export function verifyCurrentAgentDatabase({db, filename, agentId, schemaSql, options, verifyFull, verifyContracts, env = process.env}) {
  if (!configuration(env)) return verifyFull(db, filename, schemaSql, options);
  try {
    const reuse = explainReusableVerification(db, filename, agentId, {env});
    if (reuse === 'reusable') {
      // Native repair still performs full integrity verification if an index
      // actually requires repair. Never refresh checkedAt on a cache hit.
      stats.reused++;
      return verifyContracts(db, filename, schemaSql, {...options, verifyPhysicalIntegrity: false});
    }
    // A receipt that is merely missing is replaced from this lifecycle's admission proof under the
    // same rules; a revoked, expired, replaced or unexplainedly shrunk database is checked in full.
    const restored = reuse === 'no-receipt' ? restoreAdmittedVerification(db, filename, agentId, {env}) : reuse;
    if (restored === 'restored') {
      stats.restored++;
      console.error(`[db91-integrity] ${agentId}: receipt missing in this lifecycle; restored from its admission check (pid ${process.pid})`);
      return verifyContracts(db, filename, schemaSql, {...options, verifyPhysicalIntegrity: false});
    }
    const started = Date.now();
    console.error(`[db91-integrity] ${agentId}: full check on pid ${process.pid} (${reuse}${restored !== reuse ? `, admission ${restored}` : ''})`);
    const ticket = beginVerification(db, filename, agentId, {env});
    stats.full++;
    const result = verifyFull(db, filename, schemaSql, options);
    recordSuccessfulVerification(db, filename, agentId, {env, ticket});
    console.error(`[db91-integrity] ${agentId}: full check passed in ${Date.now() - started}ms`);
    return result;
  } catch (error) {
    stats.failed++;
    // Preserve the original failure. Revocation is additional cross-process
    // protection, not a replacement for native quarantine/terminal latches.
    if (!isTransientStorageError(error)) try {invalidateVerification(filename, {env, reason: 'verification-failed'});} catch {}
    throw error;
  }
}

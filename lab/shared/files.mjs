import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
export const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export const read = p => JSON.parse(fs.readFileSync(p, 'utf8'));
export function save(p, value) {
  fs.mkdirSync(path.dirname(p), {recursive:true, mode:0o700});
  fs.writeFileSync(p, JSON.stringify(value,null,2)+'\n', {flag:'wx',mode:0o600});
}
export function replace(p, value) {
  const tmp=p+'.'+process.pid+'.tmp'; save(tmp,value); fs.renameSync(tmp,p);
}
export function name(s) { assert(/^[a-z0-9][a-z0-9-]{0,79}$/.test(s??''),'Invalid name'); return s; }
export function relative(s) {
  assert(typeof s==='string' && s.length>0 && !s.includes('\\') && !s.includes('\0') && !path.isAbsolute(s));
  assert(s.split('/').every(x=>x && x!=='.' && x!=='..'), 'Invalid relative path'); return s;
}
// Roots of components V updates itself (selfRev in scripts/lib/runtime-components.mjs,
// docs/self-rev-components.md): their one extensionless file is the `current` pointer.
// This file is deployed to VLab on its own, so the list is repeated here; a test keeps
// it equal to the component table.
export const SELF_REV_ROOTS=['extensions/v-map-cards','v-map'];
export function target(root, rel) {
  relative(rel);
  assert(/^(openclaw|production-worker|worker|npm|extensions|codex-code-mode-host|codex-progress-[\w.-]+|v-map)\//.test(rel),'Not a runtime code target');
  assert(!/(^|\/)(\.env[^/]*|\.npmrc|auth[^/]*\.json|credentials[^/]*)(\/|$)/i.test(rel),'State or credential target');
  // openclaw/dist is compiled code only: its config/sessions/*.js and browser/*.js
  // are modules (#360's reconcile worker), not session or browser state.
  assert(/^openclaw\/dist\//.test(rel)||!/(^|\/)(state|sessions|browser)(\/|$)/i.test(rel),'State or credential target');
  // The Control UI also ships static assets next to its modules: stylesheets and the
  // precompressed .br/.gz copies the Gateway serves (PR #756). Only under control-ui/.
  assert(/\.(js|mjs|cjs|json|wasm|map|node|ts|md)$/.test(rel)||/^openclaw\/dist\/control-ui\/.+\.(css|html|svg|br|gz)$/.test(rel)||
    SELF_REV_ROOTS.some(r=>rel===r+'/current'),'Unsupported code extension');
  const dest=path.join(root,rel); let ancestor=dest;
  while(!fs.existsSync(ancestor)) ancestor=path.dirname(ancestor);
  assert(fs.realpathSync(ancestor)===ancestor,'Symlink target or parent; use canonical runtime path');
  assert(fs.realpathSync(root)===root); return dest;
}
export function hashFile(p) {return fs.existsSync(p)?sha(fs.readFileSync(p)):null;}
export function validateFiles(root, files) {
  assert(Array.isArray(files)&&files.length>0&&files.length<=100,'Use 1..100 changed files');
  const seen=new Set(); let bytes=0;
  for(const f of files) {
    target(root,f.target); assert(!seen.has(f.target),'Duplicate target');seen.add(f.target);
    assert(f.before===null||/^[a-f0-9]{64}$/.test(f.before),'Invalid before hash');
    const content=Buffer.from(f.content,'base64');bytes+=content.length;
    assert(content.toString('base64')===f.content&&sha(content)===f.after,'Payload hash mismatch');
  }
  assert(bytes<=64*1024**2,'Release payload exceeds 64 MiB');
}
// The shared Gateway loads two managed Codex chunks from a different npm
// installation than its Workers. Keep the mirror fixed in code: a manifest
// cannot supply a second destination, create state files, or follow a link.
const workerCodex='npm/projects/openclaw-codex-8902d781d4__openclaw-generation__g-b42d646e5561ece2/node_modules/@openclaw/codex/dist/';
const gatewayCodex='npm/projects/openclaw-codex-8902d781d4/node_modules/@openclaw/codex/dist/';
const codexMirrors=new Map(['run-attempt-D1hJO4fX.js','harness-DXVZ5II5.js'].map(file=>[workerCodex+file,gatewayCodex+file]));
function codeTargets(root,f) {
  const main=target(root,f.target);
  const mirror=codexMirrors.get(f.target);
  if(!mirror)return [main];
  assert.equal(path.basename(root),'runtime','Expected shared runtime root');
  assert(f.before && f.after,'Managed Codex chunks must already exist');
  const copy=target(path.join(path.dirname(root),'state'),mirror);
  for(const p of [main,copy])assert(fs.lstatSync(p).isFile(),'Expected a regular Codex chunk');
  return [main,copy];
}
export function assertVersion(root, files, side) {
  for(const f of files)for(const p of codeTargets(root,f))
    assert.equal(hashFile(p),f[side],`Runtime drift: ${p}`);
}
// A release may add files in directories the runtime does not have yet (a new
// plugin, extensions/v-session-relay/). They are created like their nearest
// existing ancestor (mode and, as root, owner). target() has already refused a
// symlinked ancestor.
function makeParents(dest) {
  const missing=[];let d=path.dirname(dest);
  while(!fs.existsSync(d)){missing.unshift(d);d=path.dirname(d);}
  const st=fs.statSync(d);
  for(const m of missing){fs.mkdirSync(m,{mode:st.mode&0o777});fs.chmodSync(m,st.mode&0o777);if(process.getuid?.()===0)fs.chownSync(m,st.uid,st.gid);}
}
// Removing an added file again (rollback) removes the directories it leaves
// empty, deepest first, never the top-level runtime directory (extensions/,
// openclaw/, ...). The fingerprint does not see directories; the Gateway's
// plugin discovery does.
function removeEmptyParents(root, rel) {
  const parts=rel.split('/');
  for(let n=parts.length-1;n>1;n--) {
    try{fs.rmdirSync(path.join(root,...parts.slice(0,n)));}
    catch(e){if(e.code==='ENOENT')continue;if(e.code==='ENOTEMPTY'||e.code==='EEXIST')return;throw e;}
  }
}
// Copy-on-write per file. Never modify a hardlinked baseline inode in place.
export function installFiles(root, files, payloadDir, side) {
  for(const [i,f] of files.entries()) {
    for (const dest of codeTargets(root,f)) {
      if(f[side]===null) { if(fs.existsSync(dest)){fs.unlinkSync(dest);removeEmptyParents(root,f.target);} continue; }
      const src=path.join(payloadDir,side,String(i)); assert.equal(hashFile(src),f[side]);
      makeParents(dest);
      let st=fs.statSync(path.dirname(dest)); if(fs.existsSync(dest))st=fs.statSync(dest);
      const tmp=dest+'.vlab-'+process.pid+'.tmp';
      fs.copyFileSync(src,tmp,fs.constants.COPYFILE_EXCL);
      fs.chmodSync(tmp,st.isDirectory()?0o644:st.mode&0o777);
      if(process.getuid?.()===0)fs.chownSync(tmp,st.uid,st.gid);
      fs.renameSync(tmp,dest);
    }
  }
  assertVersion(root,files,side);
}
export function fingerprint(root) {
  const entries=[];
  function walk(dir) {
    for(const e of fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name,'en'))) {
      const p=path.join(dir,e.name),rel=path.relative(root,p);
      if(e.name==='.env'||e.name.startsWith('.env.')||e.name==='.npmrc'||/\.(sqlite|jsonl)$/.test(e.name))continue;
      if(e.isDirectory())walk(p);
      else if(e.isSymbolicLink())entries.push([rel,'link',fs.readlinkSync(p)]);
      else if(e.isFile())entries.push([rel,'file',hashFile(p),fs.statSync(p).mode&0o777]);
      else throw Error('Unexpected non-code file: '+rel);
    }
  }
  walk(root);return {sha256:sha(JSON.stringify(entries)),files:entries.length};
}
export function suspensionReady(s, now=Date.now()) {
  assert(['ready','draining'].includes(s.status)&&s.expiresAtMs>now+5000,'Admission fence not held');
  // OpenClaw 9.1 omits activeCount from the ready status response.
  return s.status==='ready';
}

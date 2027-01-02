// Offline. No target host, gateway credentials, saved sessions or service control.
import test from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { build, inputs, jointRelease, sha } from './restart-reads/build.mjs';
import { observeSqliteReads, checkpointAlreadyEmpty } from './release-files/restart-reads/sqlite-read-witness.mjs';
import { confirmedIdentityPositions, confirmedInventory, createRestartSummary } from './release-files/restart-reads/restart-read-facts.mjs';
import { eligibleFacts, readRelease } from './release-files/restart-reads/restart-read-contract.mjs';
import { largeStateReadBudget } from './release-files/restart-reads/restart-read-ahead.mjs';
import { withStartupReadCache } from './release-files/restart-reads/sqlite-startup-read.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const plan = JSON.parse(fs.readFileSync(path.join(root, 'lab/restart-reads.plan.json'), 'utf8'));
const coreFiles = plan.files.filter(file => file.target.startsWith('openclaw/dist/'));
const destination = 'lab/release-files/restart-reads/';
const base = process.env.RESTART_READ_TEST_DIST;
const source = process.env.RESTART_READ_TEST_SOURCE;
if (base !== undefined || source !== undefined) {
  assert(base && source, 'exact release verification requires both RESTART_READ_TEST_DIST and RESTART_READ_TEST_SOURCE');
}
const read = name => fs.readFileSync(path.join(root, destination, name), 'utf8');
function privateRoot(t) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'restart-reads-')));
  t.after(() => fs.rmSync(tmp, {recursive:true,force:true}));
  return tmp;
}

const proof=JSON.parse(fs.readFileSync(path.join(root,'lab/restart-reads/provenance.json'),'utf8'));
test('candidate provenance binds the controller and the generated plan separately from any live release',()=>{
  assert.equal(proof.status,'local-candidate');
  assert.equal(plan.baseRelease,'REPLACE_AT_STAGE');
  assert.match(proof.source,/^versa:[a-f0-9]{40}$/);
  for (const [relative,digest] of Object.entries(proof.platform)) {
    assert.equal(sha(fs.readFileSync(path.join(root,relative))),digest, relative);
  }
  assert(Object.keys(proof.owners).length>=25);
  for(const [relative,digest] of Object.entries(proof.owners)){
    assert(/^src\/[a-z0-9./-]+\.ts$/.test(relative) && !relative.includes('..'));
    assert.match(digest,/^[a-f0-9]{64}$/);
    if(source)assert.equal(sha(fs.readFileSync(path.join(source,relative))),digest,relative);
  }
});

test('joint upgrade installs the two overlapping files once from the original base',()=>{
  const joint=JSON.parse(fs.readFileSync(path.join(root,'lab/restart-ttft-0102.plan.json'),'utf8'));
  assert.deepEqual(jointRelease(plan.files),joint);
  assert.equal(joint.baseRelease,'neon-in-runtime-0102-v1');
  assert.equal(joint.files.length,55);
  assert.equal(joint.files.filter(f=>f.before===null).length,11);
  const expected=joint.files.map(({target,before,after,source})=>{
    assert.equal(sha(fs.readFileSync(path.join(root,source))),after,source);
    return [target,before,after];
  }).sort();
  // Independently reproduced from the two branches and three-way merge.
  assert.equal(sha(JSON.stringify(expected)),'6c2792db0a59f432673067959cbf566ac3ebea2ebba7cf69ea60cb32c0d14256');
  const changed=structuredClone(plan.files);
  changed.find(f=>f.target.endsWith('/dispatch-from-config-DOJq_7CI.js')).before='0'.repeat(64);
  assert.throws(()=>jointRelease(changed),/intermediate drift/);
  assert.throws(()=>jointRelease([...plan.files,plan.files[0]]),/duplicate target/);
});

test('restart plan names each shipped owner once, pins all old and new bytes and preserves DB91', () => {
  const targets = new Set();
  for (const file of coreFiles) {
    const name = path.basename(file.target);
    assert.equal(file.source, destination + name);
    assert.equal(file.target, 'openclaw/dist/' + name);
    assert(!targets.has(name));
    assert(!name.startsWith('db91-'), 'native admission must remain intact');
    if (file.before === null) assert.match(name,/^(?:sqlite-(?:startup-read|restart-checkpoint|read-witness)|restart-read-[a-z-]+)\.mjs$/);
    else assert.equal(file.before, inputs[name]);
    assert.equal(sha(read(name)), file.after);
    targets.add(name);
  }
  assert.deepEqual([...targets].sort(), fs.readdirSync(path.join(root,destination)).sort());
  const contract = read('restart-read-contract.mjs');
  for (const name of new Set([...Object.keys(inputs), ...targets])) {
    assert(contract.includes(JSON.stringify(name)), 'runtime generation missing ' + name);
  }
  assert.equal(Object.keys(inputs).length, 25);
});

test('only a deferred, single active write can omit speculative reference reads', async t => {
  const code = read('session-accessor-K0XuW6ln.js');
  assert.equal(code.split('}, prewarmLifecycleReferences(params, removals, upserts));').length, 2);
  const source = code.match(/function prewarmLifecycleReferences\([^\n]+\n[\s\S]*?\n\}/)?.[0];
  assert(source);
  const file = path.join(privateRoot(t), 'scoped.mjs');
  fs.writeFileSync(file, 'export default (env) => {\nconst process={env};\n'+source+'\nreturn prewarmLifecycleReferences;\n};\n');
  const {default:evaluate} = await import(pathToFileURL(file).href);
  const want = evaluate({});
  const args = {skipMaintenance:true,activeSessionKey:'only'};
  const write = {sessionKey:'only',buildEntry:()=>null};
  assert.equal(want(args,[],[write]),false);
  assert.equal(evaluate({OPENCLAW_REPLY_SCOPED_READ:'0'})(args,[],[write]),true);
  for (const change of [{skipMaintenance:false},{activeSessionKey:'other'},{includeEntryCounts:true},
    {allowCanonicalRepair:true},{cleanupArchivedTranscripts:{}},{afterUpsertsInTransaction:()=>{}},{onLifecycleCommitted:()=>{}}]) {
    assert.equal(want({...args,...change},[],[write]),true);
  }
  assert.equal(want(args,[{}],[write]),true);
  for (const items of [[],[write,write],[{...write,resetBoundary:{}}],[{...write,requiresRemovalSessionKey:'other'}],[{sessionKey:'only',entry:{}}]]) {
    assert.equal(want(args,[],items),true);
  }
});

test('only exact recovery updates may avoid preparing a deletion, with no change to transfer authority', async t => {
  const code=read('session-accessor-K0XuW6ln.js');
  const guard=code.match(/function prewarmExactSessionReferences\([^\n]+\n[\s\S]*?\n\}/)?.[0];
  const exact=code.match(/async function applySessionEntryExactReplacements\([^\n]+\n[\s\S]*?\n\}/)?.[0];
  const canonical=code.match(/async function applySessionEntryCanonicalReplacements\([^\n]+\n[\s\S]*?\n\}/)?.[0];
  assert(guard && exact && canonical);
  assert(!canonical.includes('prewarmExactSessionReferences'));
  const file=path.join(privateRoot(t),'recovery.mjs');
  fs.writeFileSync(file, [
    'const applySqliteSessionEntryReplacementProjection = (p,normalize,warm=true)=>({warm,entries:normalize(p.input)});',
    'const uniqueStrings=a=>[...new Set(a)];',
    'export default env=>{ const process={env};', guard, exact, canonical,
    'return {exact:applySessionEntryExactReplacements,canonical:applySessionEntryCanonicalReplacements};};',
  ].join('\n'));
  const api=(await import(pathToFileURL(file).href)).default;
  const {exact:replace,canonical:transfer}=api({});
  const input=[{sessionKey:'only',entry:{id:1},previousSessionKeys:['alias']}];
  const target={input,requireWriteSuccess:true,sessionKeys:['only']};
  assert.deepEqual(await replace(target),{warm:false,entries:[{sessionKey:'only',entry:{id:1}}]});
  assert.deepEqual(await transfer(target),{warm:true,entries:input});
  const alias={...target,sessionKeys:undefined,aliasCandidates:()=>assert.fail('selection moved outside writer')};
  assert.equal((await replace(alias)).warm,false);
  const revert=api({OPENCLAW_RECOVERY_SCOPED_READ:'0'});
  for(const p of [target,alias])assert.equal((await revert.exact(p)).warm,true);
  assert.equal((await revert.exact({...target,statuses:['running']})).warm,false);
  assert.equal((await api({OPENCLAW_V_RECOVERY_ALIAS_NARROW:'0'}).exact(alias)).warm,true);
  for(const edit of [{sessionKeys:[]},{sessionKeys:['']},{sessionKeys:[null]},{sessionKeys:['a','b']},
    {aliasCandidates:()=>{}},{sessionKeys:undefined},{sessionKeys:undefined,aliasCandidates:true},
    {skipMaintenance:true},{skipMaintenance:false},{requireWriteSuccess:false},{statuses:[]},{statuses:['done']},
    {assertCommitAllowed:()=>{}},{includeLabelOwners:'label'},{agentId:'other'},{activeSessionKey:'only'}]){
    assert.equal((await replace({...target,...edit})).warm,true);
  }
});

test('packaged plugin cleanup never authorizes a patch from a metadata listing', async t => {
  const code=read('session-accessor-K0XuW6ln.js');
  const source=code.match(/function listPluginHostCleanupCandidates\([^\n]+\n[\s\S]*?\n\}/)?.[0];
  assert(source);
  const file=path.join(privateRoot(t),'cleanup.mjs');
  fs.writeFileSync(file,[
    'export default (args) => {',
    'const process = {env:args.env};',
    'const resolveSqliteScope = q=>q, toDatabaseOptions = q=>q;',
    'const getOpenClawAgentDatabaseIfOpen = ()=>args.store;',
    'const withRestartRead = (_kind,_store,accept,shadow)=>{',
    '  if(args.shadow)shadow.expected={pluginEmpty:true};',
    '  if(args.offered)return accept({pluginEmpty:true});',
    '};',
    'const listSessionEntriesCore = args.list, compareRestartRead = ()=>{};',
    source,
    'return listPluginHostCleanupCandidates(args.options);',
    '};',
  ].join('\n'));
  const {default:run}=await import(pathToFileURL(file).href);
  const full=[{sessionKey:'owned',entry:{pluginExtensions:{test:{}}}}];
  function exercise(options={}) {
    const seen=[];
    const result=run({
      store:{db:{isTransaction:options.transaction===true}},
      options:{pluginId:'test',mode:'plugin-owned-state',...options.action},
      env:{OPENCLAW_DB91_INTEGRITY_EPOCH:'example',...options.env},
      shadow:options.shadow,offered:options.offered,
      list(q){
        seen.push(q.projection??'full');
        if(q.projection!=='list')return full;
        if(options.fail)throw new Error('metadata unavailable');
        return [{sessionKey:'metadata',entry:options.metadata??{}}];
      },
    });
    return [seen,result];
  }
  assert.deepEqual(exercise(),[['list'],[]]);
  assert.deepEqual(exercise({offered:true}),[[],[]]);
  for(const opts of [{shadow:true},{transaction:true},{action:{mode:'promoted-slots'}},
    {action:{sessionEntrySlotKeys:new Set(['slot'])}},{env:{OPENCLAW_DB91_INTEGRITY_EPOCH:''}},
    {env:{OPENCLAW_PLUGIN_CLEANUP_LIST:'0'}}]){
    assert.deepEqual(exercise(opts),[['full'],full]);
  }
  assert.deepEqual(exercise({fail:true}),[['list','full'],full]);
  for(const field of ['pluginExtensions','pluginExtensionSlotKeys','pluginNextTurnInjections']){
    const metadata={[field]:{test:{}}};
    assert.deepEqual(exercise({metadata}),[['list'],[{sessionKey:'metadata',entry:metadata}]]);
  }
});

test('only committed plugin cleanup counts, with full current state and active ownership rechecked', async t => {
  const code=read('session-accessor-K0XuW6ln.js');
  const source=code.match(/async function cleanupPluginHostSessionStore\([^\n]+\n[\s\S]*?\n\}/)?.[0];
  assert(source);
  const file=path.join(privateRoot(t),'writer.mjs');
  fs.writeFileSync(file,[
    'export default async (params, patch) => {',
    'const listPluginHostCleanupCandidates=()=>[{sessionKey:"candidate",entry:{target:true}}];',
    'const hasPluginHostCleanupTarget=e=>e.target===true;',
    'const clearPluginHostCleanupTarget=e=>{delete e.target;};',
    'const isLockedHarnessSessionOwnedByPlugin=e=>!!e.locked;',
    'const shouldSkipPluginHostCleanupStore=()=>false;',
    'const matchesPluginHostCleanupSession=(_key,e)=>!e.changed;',
    'const patchSessionEntryCore=patch;',
    source,
    'return cleanupPluginHostSessionStore(params);',
    '};',
  ].join('\n'));
  const {default:run}=await import(pathToFileURL(file).href);
  for (const reason of ['removed','locked','replaced','cancelled','committed']) {
    let current={target:reason!=='removed',locked:reason==='locked',changed:reason==='replaced',
      skillsSnapshot:{prompt:'keep'},updatedAt:Date.now()+60000};
    const initial=structuredClone(current);
    let active=true,checked=false;
    const count=await run({shouldCleanup:()=>active},async(_scope,change,options)=>{
      const next=change(structuredClone(current));
      active=reason!=='cancelled';
      checked=true;
      options.assertCommitAllowed();
      if(next){
        current=next;
        options.onCommitted(next);
      }
      return current;
    });
    assert(checked);
    const changed=reason==='committed';
    assert.equal(count,changed?1:0);
    if(changed)delete initial.target;
    assert.deepEqual(current,initial);
  }
  const error=new Error('database unavailable');
  await assert.rejects(run({},()=>{throw error;}),e=>e===error);
});

test('an opted-in read window cannot replace the native route or the actual session lookup', () => {
  const entry = 'dispatch-from-config-DOJq_7CI.js';
  const code = read(entry);
  const observed = 'const pause=firstTurnWindow.beforeWrite(()=>resolveRestartTurnRoute(ctx,params),params.replyOptions?.abortSignal);';
  const start = code.indexOf('async function gatherDispatchRequest(');
  const before = code.indexOf('if(firstTurnWindow.active()){',start);
  const after = code.indexOf('const initialSessionStoreEntry = resolveSessionStoreLookup(ctx, cfg);',start);
  assert(0 < start && start < before && before < after);
  assert.equal(code.slice(before,after).trim().replaceAll(/\s+/g,' '),
    'if(firstTurnWindow.active()){ '+observed+' if(pause)await pause; }');
  const original = code.slice(code.indexOf('\n}',code.indexOf('function resolveRestartTurnRoute('))+3,before)
    + code.slice(after);
  assert.equal(sha(original),inputs[entry]);
  const defaults = read('session-stable-reply-mode-B53DWmq1.js');
  assert.equal(defaults.split('params.onModelHarness?.(harness.id)').length,2);
  assert(defaults.includes('if (selectedModelCandidate) return resolveCandidateDefault(selectedModelCandidate, true);'));
  assert.equal(defaults.match(/resolveCandidateDefault\([^;\n]+, true\)/g)?.length,1);
});

test('no Worker scheduling hint is serialized as authorization', () => {
  const signal = read('restart-read-turn.mjs');
  assert(!signal.includes('node:sqlite') && !signal.includes('agent-db-integrity'));
  assert(!signal.includes('session_id') && !signal.includes('sessionKey'));
  const service = read('restart-read-server.mjs');
  assert(service.includes('turn.request(input, socket, authority.unchanged)'));
  assert(service.includes('if (authority.permits(q))'));
  const consumer = read('restart-read-client.mjs');
  assert(consumer.includes('kind === "canonical"') && consumer.includes('response.mode === "full"'));
  assert(consumer.indexOf('firstTurnWindow.register(') > consumer.indexOf('const adopted = runSqliteDeferredTransactionSync'));
});

test('recovery port adds mandatory persistence at exactly five selected writes', () => {
  const name='main-session-restart-recovery--2blnuu5.js';
  let current=read(name);
  for(const site of [
    'await applySessionEntryReplacements({',
    'const admission = await commitMainSessionRecovery({',
    'if (params.reservation) await commitMainSessionRecovery({',
    'if (!await applySessionEntryReplacements({',
    'const marked = await applySessionEntryReplacements({',
  ]){
    const indent=site.startsWith('if (!')?'\t\t':'\t';
    const start='\n'+indent+site+'\n';
    const added=start+indent+'\trequireWriteSuccess: true,\n';
    assert.equal(current.split(added).length,2,site);
    current=current.replace(added,start);
  }
  // The rest of the file, including idempotency, shutdown and error handling,
  // must remain byte-for-byte identical to the released module.
  assert.equal(sha(current),inputs[name]);
  for (const file of ['main-session-restart-dispatch','main-session-restart-recovery-checkpoint']){
    assert(proof.owners['src/agents/main-session-recovery/'+file+'.ts']);
  }
});

test('incompatible release bytes are rejected before loading a source checkout', t => {
  const tmp = privateRoot(t);
  const first = Object.keys(inputs)[0];
  fs.writeFileSync(path.join(tmp, first), 'incompatible release');
  assert.throws(() => build(tmp, tmp), err => err.message.startsWith('release drift: '+first));
});

// The public offline suite never imports a private checkout. Release qualification
// additionally requires the exact dist and source together, and fails on any drift.
if (base && source) {
  test('the pinned source reproduces every staged file byte for byte', () => {
    const sdk = process.env.RESTART_READ_TEST_SDK ?? path.join(source,'extensions/feishu/node_modules/@larksuiteoapi/node-sdk');
    const result = build(base, source, sdk);
    for (const [file, bytes] of result.extra) assert.equal(bytes, fs.readFileSync(path.join(root,file),'utf8'));
    assert.deepEqual(result.files, plan.files);
    for (const file of result.paths) assert(proof.owners["src/"+file+".ts"]);
    for (const [name, code] of result.code) assert.equal(code, read(name));
  });
}

test('release verification rejects drift in the runtime and in its own module', async t => {
  const tmp=privateRoot(t);
  const file=name=>path.join(tmp,name);
  const contract='restart-read-contract.mjs';
  for (const {source} of coreFiles)fs.copyFileSync(path.join(root,source),file(path.basename(source)));
  const unchanged=Object.keys(inputs).filter(name=>!fs.existsSync(file(name)));
  assert.equal(unchanged.length,8);
  for (const name of unchanged) {
    if (base) {
      fs.copyFileSync(path.join(base,name),file(name));
      assert.equal(sha(fs.readFileSync(file(name))),inputs[name]);
    } else {
      fs.writeFileSync(file(name),'// offline fixture for '+name+'\n');
    }
  }
  // The eight unchanged inputs are outside this package. Only the synthetic
  // fixture gets a test pin. Never recompute the expected pin of a real release.
  let contractText=read(contract);
  if (!base) {
    const marker=/const releasePin = "[a-f0-9]{64}";/;
    assert.match(contractText,marker);
    const normalized=contractText.replace(marker,'const releasePin = "unpackaged";');
    fs.writeFileSync(file(contract),normalized);
    const hash=createHash('sha256');
    const names=fs.readdirSync(tmp).sort();
    assert.equal(names.length,36);
    for (const name of names) hash.update(name).update(fs.readFileSync(file(name)));
    contractText=contractText.replace(marker,'const releasePin = "'+hash.digest('hex')+'";');
    fs.writeFileSync(file(contract),contractText);
  }
  const cfg=file('openclaw.json');
  fs.writeFileSync(cfg,'{}',{mode:0o600});
  const {readRelease:release}=await import(file(contract));
  const first=release(tmp);
  assert.match(first,/^[a-f0-9]{64}$/);
  fs.appendFileSync(cfg,'\n');
  assert.notEqual(release(tmp),first);
  for(const name of ['main-session-restart-recovery--2blnuu5.js','db91-integrity-gate.mjs','session-accessor-K0XuW6ln.js','dispatch-from-config-DOJq_7CI.js',
    'session-stable-reply-mode-B53DWmq1.js','abort-primitives--Bw2kolT.js','restart-read-turn.mjs','lifecycle-YRwzpo9_.js',contract]){
    const bytes=fs.readFileSync(file(name));
    fs.appendFileSync(file(name),'\n// drift');
    assert.throws(()=>release(tmp),/release bytes changed/);
    fs.writeFileSync(file(name),bytes);
  }
  fs.writeFileSync(file(contract),contractText.replace(/const releasePin = "[a-f0-9]{64}";/, 'const releasePin = "'+'e'.repeat(64)+'";'));
  assert.throws(()=>release(tmp),/release pin mismatch/);
});

test('unpackaged installation never admits an outside release or an absent configuration',t=>{
  assert.throws(()=>readRelease(privateRoot(t)));
});

test('packaged calls preserve independent integrity and native fallbacks', () => {
  const state = read('openclaw-state-db-Bh3Bq87y.js');
  const tasks = read('task-registry.store.sqlite-paxOzi9K.js');
  const sessions = read('session-accessor-K0XuW6ln.js');
  assert(state.includes('assertSqliteIntegrity('));
  assert(state.includes('warmStateBeforeAdmission('));
  assert(tasks.includes('assertSqliteTableIntegrity(db, path, "task_runs")'));
  assert(tasks.includes('assertSqliteTableIntegrity(db, path, "task_delivery_state")'));
  assert(tasks.includes('OPENCLAW_RESTART_TASK_STREAM'));
  assert.equal((tasks.match(/iterateSqliteQuerySync\(db, query\)/g) ?? []).length,2);
  assert(tasks.includes('runSqliteDeferredTransactionSync(db, () =>'));
  assert(sessions.includes('readNativeSessionIdentityAbsenceRows'));
  assert(sessions.includes('confirmedIdentityPositions'));
  assert(read('restart-read-authority.mjs').includes('carried-clean-restart'));
  assert(read('restart-read-authority.mjs').includes('readReusableAgentDatabaseVerification'));
  assert(read('restart-read-server.mjs').includes('scanCanonicalSqliteSessionEntries'));
  assert(read('restart-read-server.mjs').includes('scanTranscriptIndexPreflight'));
  assert(read('restart-read-server.mjs').includes('readOnly: true'));
  assert(read('sqlite-wal-B8YRh3_y.js').includes('runCheckpoint(mode)'));
  assert(!plan.files.some(f=>/systemd|self-restart\.py|config\.json/.test(f.target)));
});

test('only a live observer can confirm the empty WAL, any subsequent commit poisons it',t=>{
  const file=path.join(privateRoot(t),'fixture.sqlite');
  const writer=new DatabaseSync(file);
  writer.exec('PRAGMA journal_mode=WAL;CREATE TABLE fixture(v);INSERT INTO fixture VALUES(1);PRAGMA wal_checkpoint(TRUNCATE)');
  const observer=new DatabaseSync(file,{readOnly:true});
  try{
    const check=observeSqliteReads(observer,file);
    assert(check.unchanged());
    assert(!checkpointAlreadyEmpty(writer,file,()=>false));
    assert(checkpointAlreadyEmpty(writer,file,()=>true));
    assert(check.unchanged());
    writer.exec('UPDATE fixture SET v=2;UPDATE fixture SET v=1');
    assert(!checkpointAlreadyEmpty(writer,file,()=>true));
    assert(!check.unchanged());
    writer.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    assert(!check.unchanged());
    assert.equal(writer.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    assert.equal(writer.prepare('SELECT v FROM fixture').get().v,1);
  }finally{observer.close();writer.close();}
});

test('packaged pager always restores operator settings, including a throwing verification',()=>{
  const d=new DatabaseSync(':memory:');
  try{
    const current=()=>d.prepare('PRAGMA cache_size').get().cache_size;
    for(const n of [-2000,0,-3051,64]){
      d.exec('PRAGMA cache_size='+n);
      for(const stage of ['placements','placement-changes','state-integrity','task-snapshot']){
        assert.throws(()=>withStartupReadCache(d,stage,()=>{
          if(n!==-2000)assert.equal(current(),n);
          throw new Error('mandatory test failure');
        }),/mandatory test failure/);
        assert.equal(current(),n);
      }
    }
  }finally{d.close();}
  assert(!largeStateReadBudget(1502048256,2**31));
  assert(largeStateReadBudget(1502048256,2**33));
  assert(!largeStateReadBudget(2**31+1,2**34));
});

test('mixed placement evidence never converts an unconfirmed probe into an absence',()=>{
  const s=createRestartSummary(()=>{});
  const rows=Array.from({length:32500},(_,i)=>({sessionKey:'k'+String(i).padStart(6,'0'),sessionId:'id'+i}));
  for(const [i,r] of rows.entries())s.batch.accept(r.sessionKey,r.sessionId,i===8192?{pluginExtensions:{owner:true}}:{});
  const facts=s.finish(390000);
  assert(eligibleFacts(facts));
  assert.equal(facts.pluginEmpty,false);
  assert.deepEqual(confirmedInventory(facts,rows.map(x=>x.sessionKey)),rows.map(x=>x.sessionKey));
  assert.equal(confirmedInventory(facts,['missing']),undefined);
  const probes=rows.slice(4).reverse().concat([rows[10],{sessionId:'id1'},{...rows[2],sessionId:'id44'},{sessionKey:'unknown',sessionId:'unknown'}]);
  const hit=confirmedIdentityPositions(facts,probes);
  assert.equal(hit.size,rows.length-5);
  assert(!hit.has(rows.length-11));
  for(let i=rows.length-4;i<rows.length;i++)assert(!hit.has(i));
  assert.equal(confirmedIdentityPositions({...facts,pairBytes:facts.pairBytes.slice(4)},probes),undefined);
  assert.equal(confirmedIdentityPositions({...facts,pairDigest:'f'.repeat(64)},probes),undefined);
  assert.equal(confirmedIdentityPositions(facts,probes.slice(0,40)),undefined);
});


test('lifecycle skips irrelevant id reads but keeps ownership, age, and the original deletion planner', () => {
  const name='session-accessor.sqlite-lifecycle-state-CrB_K2kA.js';
  const candidate=read(name);
  const suffix='\tconst removedSessionIds =';
  const rest=s=>s.slice(s.indexOf(suffix,s.indexOf('function planSessionLifecycleArtifactCleanup(')));
  // Literal digest of the unmodified deletion planner from the pinned input.
  assert.equal(sha(rest(candidate)), '029e71ce0eeb2142ac8e4989b1a6e023b6ff7cb9a218730b6341bc881fe46308');
  if (base) {
    const original=fs.readFileSync(path.join(base,name),'utf8');
    assert.equal(sha(original),inputs[name]);
    assert(original.includes(suffix));
    assert.equal(rest(candidate),rest(original));
  }
  assert(candidate.includes('readLifecycleCandidateRows(database, params)'));
  assert(candidate.includes('OPENCLAW_LIFECYCLE_KEY_PREFILTER'));
  assert(candidate.includes('eb.fn("instr", ["session_key", eb.val(prefix)])'));
  assert(candidate.includes('sessionKeyBelongsToAgent(row.session_key, params.agentId)'));
  assert(candidate.includes('sessionKeySegmentStartsWith(row.session_key, prefix)'));
  assert(!candidate.includes('SESSION_KEY_QUERY_CHUNK'));
});

test('native ingress waits before the original record and preserves the complete channel owner', () => {
  const entry='lifecycle-YRwzpo9_.js';
  const text=read(entry);
  const header='import {sequenceRestartRecord} from "./dispatch-from-config-DOJq_7CI.js";\n';
  const replacement='recordInboundSession: ownership === "routed-delivery" && params.recordInboundSession === recordInboundSession ? sequenceRestartRecord(params, replyOptions) : params.recordInboundSession,';
  assert(text.startsWith(header));
  assert.equal(text.split(replacement).length,2);
  assert.equal(sha(text.slice(header.length).replace(replacement,'recordInboundSession: params.recordInboundSession,')),inputs[entry]);
  const code=read('dispatch-from-config-DOJq_7CI.js');
  const section=code.slice(code.indexOf('function sequenceRestartRecord('),code.indexOf('function resolveRestartTurnRoute('));
  assert(section.includes('if (!firstTurnWindow.active())'));
  assert(section.includes('joinOnCancel: true'));
  assert(section.indexOf('await pause;')>0 && section.indexOf('await pause;')<section.indexOf('return record(input);'));
  assert.equal(section.split('record(input)').length,2);
  assert(!section.includes('onAdopted')&&!section.includes('session.write'));
});

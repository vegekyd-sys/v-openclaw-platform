// Reproduce the V 2026.9.1 port from pinned release bytes and the tested versa source.
// No application modules are executed during generation.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as prewarm } from './prewarm.mjs';
import { buildFirstTurn } from './first-turn.mjs';

const root=fileURLToPath(new URL('../../',import.meta.url));
export const inputs=JSON.parse(readFileSync(new URL('./inputs.json',import.meta.url),'utf8'));
export const sha=x=>createHash('sha256').update(x).digest('hex');
const once=(code,from,to)=>{
  assert.equal(code.split(from).length,2,'missing or ambiguous anchor: '+from);
  return code.replace(from,()=>to);
};
function change(code,signature,rewrite){
  const i=code.indexOf(signature), end=code.indexOf('\n}',i)+2;
  assert(i>=0 && end>i && code.indexOf(signature,i+1)<0,'expected one function: '+signature);
  return code.slice(0,i)+rewrite(code.slice(i,end))+code.slice(end);
}

const parts=['infra/sqlite-restart-checkpoint','infra/sqlite-startup-read','infra/sqlite-read-witness',
  ...['ahead','contract','facts','client','authority','server','main','turn'].map(id=>'state/restart-read-'+id)];
const hooks='import {withRestartRead,compareRestartRead} from "./restart-read-client.mjs";\n'+
  'import {traceStartupRead} from "./sqlite-startup-read.mjs";\n';
const cache='import {withStartupReadCache} from "./sqlite-startup-read.mjs";\n';
const output='lab/release-files/restart-reads/';
export function build(dist, source, sdk){
  const code=new Map(), paths=new Set();
  const get=name=>{
    const file=join(resolve(dist),name);
    const s=readFileSync(file,'utf8');
    assert.equal(sha(s),inputs[name],'release drift: '+name);
    return s;
  };
  // Reject a stale base before loading any code from a separate checkout.
  for(const name of Object.keys(inputs))get(name);
  const ts=createRequire(join(resolve(source),'package.json'))('typescript');
  assert.equal(ts.version,'6.0.3');
  const read=file=>{
    paths.add(file);
    return readFileSync(join(source,'src',file+'.ts'),'utf8');
  };
  const emit=(file,functions)=>{
    let text=read(file);
    if(functions){
      const src=ts.createSourceFile('owner.ts',text,ts.ScriptTarget.Latest,true);
      text=functions.map(name=>{
        const nodes=src.statements.filter(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name);
        assert.equal(nodes.length,1,'source function drift: '+name);
        return nodes[0].getText(src).replace(/^export /,'');
      }).join('\n');
    }
    return ts.transpileModule(text,{compilerOptions:{
      target:ts.ScriptTarget.ES2023,module:ts.ModuleKind.ESNext,verbatimModuleSyntax:true,newLine:ts.NewLineKind.LineFeed,
    }}).outputText.replace(/^export \{\};\s*$/m,'').trimEnd()+'\n';
  };
  const legacy=emit('config/sessions/session-workspace-predicate')
    .replace('import { sql } from "kysely";\n','').replace('export const','const')
    .replace('const legacyWorkspacePredicate = \n','const legacyWorkspacePredicate =\n');
  const session=(file,...functions)=>emit('config/sessions/'+file,functions).trimEnd();
  const canonical='session-accessor.sqlite-transcript-state-Cz9g7S9v.js';
  const tx='session-transcript-reconcile-j5qhAafV.js';
  const state='openclaw-state-db-Bh3Bq87y.js';
  const runtimeFiles=[...Object.keys(inputs),...parts.map(file=>basename(file)+'.mjs')].sort();
  for(const file of parts){
    const name=basename(file)+'.mjs';
    let s=emit(file)
      .replaceAll(/from "(?:\.\.\/infra|\.)(\/(?:restart-read-[a-z-]+|sqlite-read-witness|sqlite-startup-read|sqlite-restart-checkpoint))\.js"/g,'from ".$1.mjs"')
      .replaceAll('import { openNodeSqliteDatabase } from "./node-sqlite.js";','import { t as openNodeSqliteDatabase } from "./node-sqlite-CL-d6drd.js";')
      .replaceAll('import { openNodeSqliteDatabase } from "../infra/node-sqlite.js";','import { t as openNodeSqliteDatabase } from "./node-sqlite-CL-d6drd.js";')
      .replaceAll('import { runSqliteDeferredTransactionSync } from "../infra/sqlite-transaction.js";','import { l as runSqliteDeferredTransactionSync } from "./node-sqlite-CL-d6drd.js";')
      .replaceAll('import { readReusableAgentDatabaseVerification } from "./agent-db-integrity-gate.js";','import { readReusableVerification as readReusableAgentDatabaseVerification } from "./db91-integrity-gate.mjs";')
      .replaceAll('import { readHostBootId } from "./agent-db-restart-carry.js";','import { readBootId as readHostBootId } from "./db91-restart-carry.mjs";')
      .replaceAll('import { scanCanonicalSqliteSessionEntries } from "../config/sessions/session-canonical-key.js";',
        'import { g as scanCanonicalSqliteSessionEntries } from "./'+canonical+'";')
      .replaceAll('import { scanTranscriptIndexPreflight } from "../config/sessions/session-transcript-reconcile-preflight.js";',
        'import { scanTranscriptIndexPreflight as scanFile } from "./'+tx+'";\nconst scanTranscriptIndexPreflight=({path},needs)=>scanFile(path,needs,true);');
    if(name==='restart-read-contract.mjs')s=once(s,'const releaseFiles = [];','const releaseFiles = '+JSON.stringify(runtimeFiles)+';');
    assert(!s.includes('from "../')&&!s.includes('from "./agent-db-'),'unresolved import: '+name);
    code.set(name,s);
  }

  for(const v of prewarm()) {
    const name=basename(v.file.target);
    assert.equal(v.file.before,inputs[name]);
    code.set(name,v.code);
  }
  let s=change(get(canonical),'function scanCanonicalSqliteSessionEntries(',()=>
    legacy+session('session-canonical-key','scanCanonicalSqliteSessionEntries')+
    '\nfunction rememberCanonicalRead(database,canonicalMainKey){\n'+
    '\tvalidatedDatabases.add(database.db);\n'+
    '\tif(sharesCanonicalValidationByPath(database))validatedDatabasePaths.set(database.path,canonicalMainKey);\n}\n'+
    session('session-canonical-key','tryPreparedCanonicalRead'));
  s=once(s,'\tscanCanonicalSqliteSessionEntries(database, void 0, mainKey);',[
    '\tconst shadow={}, started=performance.now();',
    '\tif(tryPreparedCanonicalRead(database,mainKey,shadow))return;',
    '\tconst count=scanCanonicalSqliteSessionEntries(database,void 0,mainKey);',
    '\ttraceStartupRead("canonical",started,"native",count);',
    '\tcompareRestartRead("canonical",shadow,f=>f.count===count);',
  ].join('\n'));
  code.set(canonical,hooks+s+'\nexport {tryPreparedCanonicalRead};\n');

  const scope='session-accessor-K0XuW6ln.js';
  s=change(code.get(scope),'function readSessionIdentityAbsenceRows(',()=>
    session('session-accessor.sqlite-entry-availability','readSessionIdentityAbsenceRows','readNativeSessionIdentityAbsenceRows'));
  s=change(s,'async function applySessionEntryExactReplacements(',fn=>
    session('session-accessor.sqlite-replacement-projection','prewarmExactSessionReferences')+'\n'+
    once(fn,'params.statuses?.length !== 1 || params.statuses[0] !== "running" || params.skipMaintenance === false',
      'prewarmExactSessionReferences(params)'));
  s=change(s,'async function applySessionEntryLifecycleMutation(',fn=>
    session('session-accessor.sqlite-projection','prewarmLifecycleReferences')+'\n'+
    once(fn,'\t});\n\tconst committed = preparedWrite.result;',
      '\t}, prewarmLifecycleReferences(params, removals, upserts));\n\tconst committed = preparedWrite.result;'));
  s=change(s,'function listPluginHostCleanupCandidates(',()=>
    session('session-accessor.lifecycle','listPluginHostCleanupCandidates'));
  s=change(s,'async function cleanupPluginHostSessionStore(',()=>
    session('session-accessor.lifecycle','cleanupPluginHostSessionStore'));
  code.set(scope,hooks+'import {confirmedIdentityPositions} from "./restart-read-facts.mjs";\n'+
    'import { u as getOpenClawAgentDatabaseIfOpen } from "./openclaw-agent-db-CUTe8BX6.js";\n'+s);
  const store='session-accessor.sqlite-entry-store-VfW3gyuj.js';
  s=change(code.get(store),'function* iterateSessionEntryKeys(',()=>
    session('session-accessor.sqlite-entry-inventory','iterateSessionEntryKeys').replaceAll('parseSessionEntryRow(','parseSessionEntryJson('));
  code.set(store,hooks+'import {confirmedInventory} from "./restart-read-facts.mjs";\n'+s);

  const health='session-accessor.entry-B8arwR7t.js';
  s=change(get(health),'function readSessionStoreSummaryReadOnly(',fn=>{
    fn=once(fn,'(database) => runSqliteDeferredTransactionSync(database.db, () => {',
      '(database) => {tryPreparedCanonicalRead(database); return runSqliteDeferredTransactionSync(database.db, () => {');
    return once(fn,'}), toDatabaseOptions(resolved));','});}, toDatabaseOptions(resolved));');
  });
  code.set(health,'import { tryPreparedCanonicalRead } from "./'+canonical+'";\n'+s);

  const work='startup-migration-D_mLCQI1.js';
  code.set(work,hooks+legacy+change(get(work),'function listLegacyWorktreeSessionEntries(',()=>
    session('worktree-workspace-migration','listLegacyWorktreeSessionEntries')));
  s=once(get(tx),'scan = await scanTranscriptIndexPreflight(databaseOptions.path, needs);',[
    'const shadow={};',
    '\t\tconst cached=needs?withRestartRead("transcript",databaseOptions,f=>f.ftsRows,shadow):undefined;',
    '\t\tif(cached!==undefined)return false;',
    '\t\tscan=await scanTranscriptIndexPreflight(databaseOptions.path,needs);',
    '\t\ttraceStartupRead("transcript",startedAt,"native",scan.ftsRows);',
    '\t\tcompareRestartRead("transcript",shadow,f=>scan.orphans.length===0&&!scan.needsReconcile&&f.ftsRows===scan.ftsRows);',
  ].join('\n'));
  code.set(tx,hooks+s+'\nexport {scanTranscriptIndexPreflight};\n');
  const lifecycle='session-accessor.sqlite-lifecycle-state-CrB_K2kA.js';
  const lifeSource='session-accessor.sqlite-lifecycle-candidates';
  const life=read('config/sessions/'+lifeSource);
  assert.equal(life.split('const SESSION_KEY_QUERY_CHUNK = 400;').length, 2);
  const readLifecycle=session(lifeSource,'readLifecycleCandidateRows')
    .replaceAll(/\bSESSION_KEY_QUERY_CHUNK\b/g,'400');
  code.set(lifecycle,change(get(lifecycle),'function planSessionLifecycleArtifactCleanup(',fn=>{
    const begin=fn.indexOf('\t// session_key and current_session_id precede entry_json');
    const end=fn.indexOf('\tconst removedSessionIds =');
    assert(begin>=0 && end>begin && fn.slice(begin,end).includes('offset += 400'));
    return readLifecycle+'\n'+fn.slice(0,begin)+
      '\tconst rows = readLifecycleCandidateRows(database, params);\n'+fn.slice(end);
  }));
  const placement='placement-store-CkyLHi6x.js';
  const list='executeSqliteQuerySync(db, query(db).selectFrom("worker_session_placements").selectAll().orderBy("session_id")).rows';
  const changes='read().prepare("SELECT session_id, agent_id, session_key, state, transition_generation, updated_at_ms FROM worker_session_placements ORDER BY session_id").all()';
  s=once(get(placement),'return '+list,'return withStartupReadCache(db,"placements",()=>'+list+')');
  code.set(placement,cache+once(s,'return '+changes,
    'const db=read();return withStartupReadCache(db,"placement-changes",()=>'+changes.replace('read().','db.')+')'));

  const harden='openclaw-agent-db-maintenance-DYSkzMMg.js';
  code.set(harden,once(get(harden),'chmodSync(candidate, OPENCLAW_AGENT_DB_FILE_MODE);',
    'const stat=lstatSync(candidate);\n\t\tif(!stat.isFile()||stat.nlink!==1||stat.uid!==process.getuid?.()||(stat.mode&0o7777)!==OPENCLAW_AGENT_DB_FILE_MODE)chmodSync(candidate, OPENCLAW_AGENT_DB_FILE_MODE);'));
  const wal='sqlite-wal-B8YRh3_y.js';
  code.set(wal,'import {checkpointAlreadyEmpty} from "./sqlite-read-witness.mjs";\n'+
    once(get(wal),'return runCheckpoint(closeOptions?.checkpointMode ?? checkpointMode);',
      'const mode=closeOptions?.checkpointMode??checkpointMode;\n\t\t\tif(mode==="TRUNCATE"&&options.databasePath&&closeOptions?.preparingRestart&&checkpointAlreadyEmpty(db,options.databasePath,closeOptions.preparingRestart))return true;\n\t\t\treturn runCheckpoint(mode);'));
  const agent='openclaw-agent-db-CUTe8BX6.js';
  code.set(agent,'import {withRestartRead} from "./restart-read-client.mjs";\n'+
    once(get(agent),'database.walMaintenance.close(options.eviction ? { checkpointMode: "PASSIVE" } : void 0);',
    'database.walMaintenance.close(options.eviction?{checkpointMode:"PASSIVE"}:process.env.OPENCLAW_DB91_INTEGRITY_EPOCH?{preparingRestart:()=>withRestartRead("checkpoint",database,()=>true)===true}:undefined);'));

  const tasks='task-registry.store.sqlite-paxOzi9K.js';
  s=once(get(tasks),'i as getNodeSqliteKysely, n as executeSqliteQuerySync',
    'i as getNodeSqliteKysely, a as iterateSqliteQuerySync, n as executeSqliteQuerySync');
  assert(get('kysely-sync-DKYGT267.js').includes('iterateSqliteQuerySync as a'));
  for(const fn of ['selectTaskRows','selectTaskDeliveryStateRows','readTaskRegistrySnapshot']){
    s=change(s,'function '+fn+'(',()=>emit('tasks/task-registry.store.sqlite',[fn]).trimEnd());
  }
  code.set(tasks,cache+s);
  const proofFunctions=emit('state/openclaw-state-db-integrity-once',
    ['assertStateDatabaseIntegrityOncePerProcess'])
      .replaceAll('readFileIdentity(', 'readStateFileIdentity(')
      .replaceAll('verified.get(', 'verifiedStateIntegrity.get(')
      .replaceAll('verified.set(', 'verifiedStateIntegrity.set(');
  s=change(get(state),'function assertStateDatabaseIntegrityOncePerProcess(',()=>proofFunctions);
  s=change(s,'function withOpenClawStateStartupCheckpointConnection(',fn=>once(fn,
    'const pathname = resolveDatabasePath(options);',
    'const pathname = resolveDatabasePath(options);\n\tif(env.OPENCLAW_DB91_INTEGRITY_STATE_ROOT&&pathname===path.join(env.OPENCLAW_DB91_INTEGRITY_STATE_ROOT,"state","openclaw.sqlite"))warmStateBeforeAdmission(pathname,env,preReadState);'));
  s=once(s,'preReadState(pathname, env);','warmStateBeforeAdmission(pathname,env,preReadState);');
  // Keep acquisition inside the real open. No preflight/unlock gap and no
  // change to the timeout of ownership, schema work, or the published handle.
  const firstOpen=(file,names)=>emit('state/'+file,names).replace(/^"use strict";\n/,'');
  const workerFunctions=firstOpen('openclaw-state-worker',
    ['workerStateFileIdentity','workerStatePath','openDeferredWorkerState']);
  const writeAccess=firstOpen('openclaw-state-ownership',['acquireWorkerStateCoordinator']);
  const nativeOwner=read('state/openclaw-state-ownership');
  assert(nativeOwner.includes('acquireWorkerStateCoordinator(resolvedPath, options.workerAttempt)'));
  assert(nativeOwner.includes('options.workerAttempt?.verify();'));
  const workerEntry=firstOpen('openclaw-state-db',['prepareDeferredWorkerState']);
  const canonicalOpen=read('state/openclaw-state-db');
  assert(canonicalOpen.includes('databasePath: pathname, busyTimeoutMs, env, workerAttempt'));
  assert(canonicalOpen.includes('failStateOpen({ pathname, error, unpublished, lockFailureReporting, workerAttempt })'));
  assert(read('state/openclaw-state-db-open').includes('!unpublished && workerAttempt?.denied && workerAttempt.denied === error'));
  s=change(s,'function acquireOpenClawStateWriteAccess(',fn=>{
    const acquire='acquireOpenClawStateOwnershipCoordinator(resolvedPath, busyTimeoutMs)';
    const sidecars='quarantineOrphanedSqliteSidecars(resolvedPath);';
    return writeAccess+once(once(fn,acquire,
      'options.workerAttempt ? acquireWorkerStateCoordinator(resolvedPath, options.workerAttempt) : '+acquire),
      sidecars,'options.workerAttempt?.verify();\n\t\t'+sidecars);
  });
  s=change(s,'function openOpenClawStateDatabaseWithBusyTimeout(',fn=>{
    let next=once(fn,'lockFailureReporting = "report")','lockFailureReporting = "report", workerAttempt)');
    next=once(next,'busyTimeoutMs,\n\t\t\tenv\n\t\t}, "fresh state database open"',
      'busyTimeoutMs,\n\t\t\tenv,\n\t\t\tworkerAttempt\n\t\t}, "fresh state database open"');
    const report='if (lockFailureReporting === "report" || !isOpenClawStateWriteContentionError(error))';
    return once(next,report,'if (!unpublished && workerAttempt?.denied && workerAttempt.denied === error) throw error;\n\t\t'+report);
  });
  s='import { setTimeout as sleepForStateOpening } from "node:timers/promises";\n'+
    s+'\n'+workerFunctions+'\nexport '+workerEntry;
  code.set(state,cache+'import {warmStateBeforeAdmission} from "./restart-read-ahead.mjs";\n'+s);
  // The optional timing hint observes only a concrete model selection. Never
  // reuse the observation for the real admission, policy or routing decisions.
  const visible='session-stable-reply-mode-B53DWmq1.js';
  const dispatch='dispatch-from-config-DOJq_7CI.js';
  const route='auto-reply/reply/dispatch-from-config.restart-turn';
  const defaults=read('auto-reply/reply/dispatch-from-config.harness-defaults');
  assert(defaults.includes('params.onModelHarness?.(harness.id)'));
  const gather=read('auto-reply/reply/dispatch-from-config.gather');
  assert(gather.indexOf('firstTurnWindow.beforeWrite(')>0 &&
    gather.indexOf('firstTurnWindow.beforeWrite(')<gather.indexOf('const initialSessionStoreEntry = resolveSessionStoreLookup(ctx, cfg);'));
  assert(get('abort-primitives--Bw2kolT.js').includes('isAbortRequestText as n'));
  s=change(get(visible),'function resolveVisibleRepliesPolicy(',fn=>once(fn,
    'turnModelOverride: params.turnModelOverride','turnModelOverride: params.turnModelOverride, onModelHarness: params.onModelHarness'));
  s=once(s,'const resolveCandidateDefault = (candidate) => {','const resolveCandidateDefault = (candidate, selected=false) => {');
  s=once(s,'return harness.deliveryDefaults?.visibleReplies',
    'if(selected)params.onModelHarness?.(harness.id);\n\t\t\treturn harness.deliveryDefaults?.visibleReplies');
  s=once(s,'return resolveCandidateDefault(selectedModelCandidate);','return resolveCandidateDefault(selectedModelCandidate, true);');
  code.set(visible,s);
  const before='const initialSessionStoreEntry = resolveSessionStoreLookup(ctx, cfg);';
  s=change(get(dispatch),'async function gatherDispatchRequest(',fn=>once(fn,before,
    'if(firstTurnWindow.active()){\n\t\tconst pause=firstTurnWindow.beforeWrite(()=>resolveRestartTurnRoute(ctx,params),params.replyOptions?.abortSignal);\n\t\tif(pause)await pause;\n\t}\n\t'+before));
  code.set(dispatch,'import {firstTurnWindow} from "./restart-read-turn.mjs";\n'+
    'import {n as isAbortRequestText} from "./abort-primitives--Bw2kolT.js";\n'+
    'export {sequenceRestartRecord};\n'+
    emit(route,['sequenceRestartRecord','resolveRestartTurnRoute'])+s);
  // The same runtime already imports the dispatch owner for the outcome sink.
  // Wrap only the native, routed recorder. All admission, custody, fallback,
  // metadata and route updates are still invoked by the original functions.
  const inbound='lifecycle-YRwzpo9_.js';
  const owner=read('channels/turn/lifecycle');
  assert(owner.includes('ownership === "routed-delivery" && params.recordInboundSession === recordInboundSession') &&
    owner.includes('sequenceRestartRecord(params, replyOptions)'));
  const entry=get(inbound);
  assert(entry.includes('withDispatchProcessedOutcomeSink } from "./'+dispatch+'";'));
  assert(entry.includes('await params.recordInboundSession({'));
  assert(entry.includes('const [params, ownership] = args;'));
  const recorder='recordInboundSession: params.recordInboundSession,';
  s=once(entry,recorder,'recordInboundSession: ownership === "routed-delivery" && params.recordInboundSession === recordInboundSession ? sequenceRestartRecord(params, replyOptions) : params.recordInboundSession,');
  code.set(inbound,'import {sequenceRestartRecord} from "./'+dispatch+'";\n'+s);
  // The release has two inlined branches. Bind every ported change to its
  // exact owner and call site. The guard still rejects changed/stale claims.
  const recover='main-session-restart-recovery--2blnuu5.js';
  const resume=read('agents/main-session-recovery/main-session-restart-dispatch');
  const settle=read('agents/main-session-recovery/main-session-restart-recovery-checkpoint');
  let recovery=get(recover);
  for(const [owner,sourceLine,releaseLine] of [
    [resume,'  await applySessionEntryReplacements({','\tawait applySessionEntryReplacements({'],
    [resume,'  const admission = await commitMainSessionRecovery({','\tconst admission = await commitMainSessionRecovery({'],
    [resume,'    await commitMainSessionRecovery({','\tif (params.reservation) await commitMainSessionRecovery({'],
    [resume,'    const recoveryStatePrepared = await applySessionEntryReplacements({','\t\tif (!await applySessionEntryReplacements({'],
    [settle,'  const marked = await applySessionEntryReplacements({','\tconst marked = await applySessionEntryReplacements({'],
  ]){
    const required='requireWriteSuccess: true,';
    const after=owner.split('\n'+sourceLine+'\n');
    assert(after.length===2 && after[1].trimStart().startsWith(required),'recovery write policy drift: '+sourceLine);
    const anchor='\n'+releaseLine+'\n';
    const indent=releaseLine.slice(0,releaseLine.length-releaseLine.trimStart().length);
    recovery=once(recovery,anchor,anchor+indent+'\t'+required+'\n');
  }
  code.set(recover,recovery);
  const pin=createHash('sha256');
  for(const name of runtimeFiles)pin.update(name).update(code.get(name)??get(name));
  const contract='restart-read-contract.mjs';
  code.set(contract,once(code.get(contract),'const releasePin = "unpackaged";',
    'const releasePin = "'+pin.digest("hex")+'";'));
  const files=[...code].map(([name,bytes])=>({source:output+name,target:'openclaw/dist/'+name,
    before:inputs[name]??null,after:sha(bytes)}));
  const turn=buildFirstTurn({root,sdk,state});
  return {files:[...files,...turn.files],code,extra:turn.extra,paths:[...paths].sort()};
}
// #893 and restart have two shared targets. Stage once, directly from the
// old Gateway to the recomposed bytes. Never install the intermediate layer.
export function jointRelease(restart) {
  const first=JSON.parse(readFileSync(join(root,'lab/gateway-ttft-0102.plan.json'),'utf8'));
  const files=new Map();
  const shared=[];
  for(const part of [first.files,restart]){
    const seen=new Set();
    for(const f of part){
      assert(!seen.has(f.target),'duplicate target: '+f.target);
      seen.add(f.target);
      const old=files.get(f.target);
      if(old){
        assert.equal(f.before,old.after,'intermediate drift: '+f.target);
        shared.push(f.target);
      }
      files.set(f.target,old?{...f,before:old.before}:f);
    }
  }
  assert.deepEqual(shared.sort(),[
    'openclaw/dist/dispatch-from-config-DOJq_7CI.js',
    'openclaw/dist/session-accessor-K0XuW6ln.js',
  ]);
  return {baseRelease:first.baseRelease,files:[...files.values()]};
}

if(process.argv[1] && fileURLToPath(import.meta.url)===resolve(process.argv[1])){
  const [dist,source,sdk]=process.argv.slice(2);
  assert(dist&&source&&sdk,'usage: node lab/restart-reads/build.mjs dist-dir versa-checkout feishu-node-sdk-1.73.0-dir');
  const {files,code,extra}=build(dist,source,sdk);
  for(const f of files){
    const file=join(root,f.source);
    mkdirSync(join(file,'..'),{recursive:true});
    writeFileSync(file,extra.get(f.source)??code.get(basename(f.target)));
  }
  writeFileSync(join(root,'lab/restart-reads.plan.json'),JSON.stringify({baseRelease:'REPLACE_AT_STAGE',files},null,2)+'\n');
  const joint=jointRelease(files);
  writeFileSync(join(root,'lab/restart-ttft-0102.plan.json'),JSON.stringify(joint,null,2)+'\n');
  console.log('Restart layer',files.length,'joint release',joint.files.length);
}

// Run with the installed Node 22: node db-parity.mjs /path/to/isolated/release
// No gateway, actual customer DB, sign-in or network required.
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
const base=resolve(process.argv[2]);
const dist=join(base,'core/dist');
const {D:read}=await import(join(dist,'session-accessor.sqlite-transcript-state-Cz9g7S9v.js'));
const {a:drop}=await import(join(dist,'session-transcript-index-9itOio9h.js'));
const {readAheadByteLimit,readAheadDatabase}=await import(join(dist,'db91-read-ahead.mjs'));
const {retainRuntimeChoices}=await import(join(base,'install/lib/vctl.mjs'));
const {createConfig}=await import(join(base,'config/openclaw-config.mjs'));
const db=new DatabaseSync(':memory:');
db.exec("create table session_nodes(session_key text primary key,status text, entry_json text);create table session_transcript_index_state(session_id text primary key);create table session_transcript_active_events(session_id text);begin");
const put=db.prepare("insert into session_nodes values(?, 'active',?)");
const keys=Array.from({length:34000},(_,i)=>'agent:main:key'+i);
for(const [i,k] of keys.entries()) put.run(k,JSON.stringify({sessionId:'sess'+i,updatedAt:i+1}));
db.exec('commit');
const got=read({db},['active'],[...keys,keys[0]]);
assert.equal(got.length,keys.length);
assert.deepEqual(got.map(r=>r.sessionKey),keys.toSorted((a,b)=>a.localeCompare(b)));
console.log('SQLite 34000 distinct session keys, ordered and deduped');
drop(db,'missing');
db.exec("create virtual table session_transcript_fts using fts5(session_id unindexed,text);insert into session_transcript_fts values('remove','alpha'),('keep','beta');insert into session_transcript_index_state values('remove'),('keep')");
drop(db,'remove');
assert.deepEqual(db.prepare("select session_id from session_transcript_fts").all().map(r=>r.session_id),['keep']);
db.close();
console.log('FTS: missing index bypass + exact deletion');
const scratch=mkdtempSync(join(tmpdir(),'db91-test-'));
try {
const file=join(scratch,'agents/test.sqlite');
mkdirSync(join(scratch,'agents'));
writeFileSync(file,Buffer.alloc(2048));
const env={OPENCLAW_DB91_READ_AHEAD_ENABLE:'1',OPENCLAW_DB91_INTEGRITY_STATE_ROOT:scratch};
assert.equal(readAheadByteLimit(env,2048),1024);
assert((await readAheadDatabase(file,{env,minBytes:1,maxBytes:1024})).skippedLarge);
assert.equal((await readAheadDatabase(file,{env,minBytes:1,maxBytes:4096})).bytes,2048);
console.log('DB91 oversize skip + small pre-read');
const cfg=createConfig({profile:'standalone',workspace:scratch,stateDir:scratch,releaseDir:base,env:{V_OWNER_NAME:'test'},codexCommand:'/opt/v/tools/codex/bin/codex'});
const prior={model:{primary:'deepseek/vds-deepseek-flash',fallbacks:['openai/gpt-6.3-astra']},maxConcurrent:45,subagents:{maxConcurrent:45}};
retainRuntimeChoices(cfg,{agents:{defaults:prior}});
const result=cfg.agents.defaults;
assert.deepEqual(result.model,prior.model);
assert.equal(result.maxConcurrent,45);assert.equal(result.subagents.maxConcurrent,45);
assert(result.modelPolicy.allow.includes(prior.model.fallbacks[0]));
console.log('45/45 + vds to Astra preserved');
} finally {rmSync(scratch,{recursive:true,force:true});}

import assert from 'node:assert/strict';
import test from 'node:test';
import {executeSessionTaskConsult} from './session-task-lifecycle.mjs';
import {observeEmbeddedTask,presentNativeVoiceTask} from './feishu-task-presentation-runtime.mjs';
const HOST=Symbol.for('openclaw.v.sessionRelay.host');
test('direct SDK source closes batches and returns real continuation even with Feishu presentation disabled',async()=>{
 let resolve;const promise=new Promise(ok=>resolve=ok);const ended=[];let watched;
 globalThis[HOST]={engine:{finishExternalRun:async(...p)=>ended.push(p),watchRequesterRun:(runId,o)=>{watched={runId,o};return{promise};}}};
 try {
  let done=false;
  const result=presentNativeVoiceTask({sessionKey:'source',onRunStarted:()=>{}},async p=>{
   p.onRunStarted({runId:'source-run',sessionId:'session-id'});
   await observeEmbeddedTask({runId:'source-run'},async()=>({meta:{},payloads:[{text:'accepted'}]}));
   return{text:'accepted'};
  },'work');result.then(()=>done=true);
  await new Promise(r=>setImmediate(r));assert.equal(done,false);assert.deepEqual(ended,[['source-run','ok']]);
  assert.equal(watched.runId,'source-run');assert.equal(watched.o.sessionId,'session-id');
  resolve({runId:'wake-run',payloads:[{text:'Actual command output 9999'}]});
  assert.equal((await result).text,'Actual command output 9999');
 }finally{delete globalThis[HOST];}
});
test('failure and aborted embedded results retain terminal classification without a presentation',async()=>{
 const ended=[];globalThis[HOST]={engine:{finishExternalRun:async(...p)=>ended.push(p)}};
 try{
  await observeEmbeddedTask({runId:'aborted'},async()=>({meta:{aborted:true}}));
  await assert.rejects(observeEmbeddedTask({runId:'error'},async()=>{throw Error('model error');}),/model error/);
  assert.deepEqual(ended,[['aborted','aborted'],['error','error']]);
  assert.deepEqual(await executeSessionTaskConsult({},async()=>({text:'ordinary'})),{text:'ordinary'});
 }finally{delete globalThis[HOST];}
});

const group = 'agent:demo:feishu:group:oc_example';
function voiceFixture(overrides = {}) {
  const reads = [], runs = [], selections = [];
  let stored = { sessionId: 'one' };
  const agentRuntime = {
    session: { getSessionEntry(q) { reads.push(q); return stored; } },
    runEmbeddedAgent: async run => { runs.push(run); return { text: 'done' }; },
  };
  const params = { cfg: {}, agentId: 'demo', sessionKey: group, runIdPrefix: 'voice-product-task', agentRuntime, ...overrides };
  const {sessionKey, agentId} = params;
  const target = { sessionKey, agentId, sessionId: 'one', storePath: 'store' };
  const run = { sessionKey, agentId, sessionId: 'one', sessionTarget: target, thinkLevel: 'medium', toolAuthorityFingerprint: 'owner' };
  const sdk = async () => ({
    isModelSelectionLocked: entry => entry.modelSelectionLocked === true,
    resolveSessionModelRef(cfg, entry, agent) {
      assert.equal(cfg, params.cfg);
      assert.equal(agent, agentId);
      selections.push(entry);
      if (!entry.modelOverride) return {provider:'agent-provider',model:'agent-default'};
      return { provider: entry.providerOverride, model: 'resolved-' + entry.modelOverride };
    },
  });
  const consult = (fn = p => p.agentRuntime.runEmbeddedAgent(run)) => executeSessionTaskConsult(params, fn, sdk);
  return { runs, reads, selections, run, params, consult, set(entry) { stored = entry; } };
}
test('each new Voice delegation reads its own admitted selection and keeps the same execution owner', async () => {
  const f = voiceFixture({voiceActor:{sessionKey:group}});
  const first = {sessionId:'one', providerOverride:'p', modelOverride:'a', thinkingLevel:'low', fastMode:false, agentRuntimeOverride:'custom'};
  f.set(first);
  await f.consult(async p => {
    await p.agentRuntime.runEmbeddedAgent(f.run);
    f.set({...first,providerOverride:'q',modelOverride:'b',thinkingLevel:'off',fastMode:'auto',agentRuntimeOverride:undefined,agentHarnessId:'old'});
    return p.agentRuntime.runEmbeddedAgent({...f.run,runId:'retry'});
  });
  await f.consult();
  f.set({sessionId:'one',model:'last',modelProvider:'fallback',agentHarnessId:'historical'});
  await f.consult();
  assert.deepEqual(f.runs.map(r => [r.provider,r.model,r.thinkLevel,r.fastMode,r.agentHarnessRuntimeOverride]), [
    ['p','resolved-a','low',false,'custom'],['p','resolved-a','low',false,'custom'],
    ['q','resolved-b','off','auto',undefined],['agent-provider','agent-default','medium',undefined,undefined],
  ]);
  assert.equal(f.selections.length,3);
  assert.deepEqual(f.reads,Array(4).fill({agentId:'demo',sessionKey:group,storePath:'store',readConsistency:'latest'}));
  for (const run of f.runs) {
    assert.equal(run.toolAuthorityFingerprint,'owner');
    assert.equal(run.sessionTarget,f.run.sessionTarget);
  }
  assert.equal(f.run.model,undefined);
});
test('native consult and direct Voice use the same selector, without changing configured provider routes or Public calls', async () => {
  for (const runIdPrefix of ['talk-realtime-consult','talk-realtime-relay-consult','voice-product-task']) {
    const f = voiceFixture({runIdPrefix,sessionKey:'agent:demo:feishu:direct:ou_example'});
    f.set({sessionId:'one',modelOverride:'a',providerOverride:'p'});
    await f.consult();
    assert.equal(f.runs[0].model,'resolved-a');
  }
  for (const overrides of [{sessionKey:'agent:demo:feishu:direct:ou_voicepublic123'}, {sessionKey:'agent:demo:explicit:other'},
      {runIdPrefix:'unrelated'}, {provider:'p',model:'explicit'}]) {
    const f = voiceFixture(overrides);
    await f.consult(p => {
      assert.equal(p.agentRuntime,f.params.agentRuntime);
      return {text:'untouched'};
    });
    assert.equal(f.reads.length,0);
  }
});
test('a subagent cannot inherit the parent selection; a rotated, locked or misbound session cannot start', async () => {
  const f = voiceFixture();
  const child = {...f.run,sessionKey:'child',sessionTarget:{sessionKey:'child'},model:'own'};
  await f.consult(p => p.agentRuntime.runEmbeddedAgent(child));
  assert.equal(f.runs[0],child);
  assert.equal(f.reads.length,0);
  for (const entry of [undefined,{sessionId:'two'},{sessionId:'one',modelSelectionLocked:true}]) {
    f.set(entry);
    await assert.rejects(f.consult(),/no longer available/);
  }
  await assert.rejects(voiceFixture({voiceActor:{sessionKey:'elsewhere'}}).consult(),/does not match/);
  assert.equal(f.runs.length,1);
});
test('the admitted target, session id and store survive re-entry; aborted work never reaches execution', async () => {
  for (const change of [{sessionId:'two'},{storePath:'elsewhere'},{agentId:'other'},{sessionKey:'different'}]) {
    const f = voiceFixture();
    await assert.rejects(f.consult(async p => {
      await p.agentRuntime.runEmbeddedAgent(f.run);
      return p.agentRuntime.runEmbeddedAgent({...f.run,sessionTarget:{...f.run.sessionTarget,...change}});
    }),/target changed/);
    assert.equal(f.runs.length,1);
  }
  const f = voiceFixture();
  await assert.rejects(f.consult(p => p.agentRuntime.runEmbeddedAgent({...f.run,abortSignal:AbortSignal.abort()})),{name:'AbortError'});
  assert.equal(f.runs.length,0);
});

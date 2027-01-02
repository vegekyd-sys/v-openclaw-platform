// Ordinary CI proves the bytes, negative paths, and event order without a
// dependency install. Release qualification also runs the real SDK on loopback.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { sha } from './build.mjs';
import { entries, listenOnOpen, prepareBeforeCommand, sdkRoot } from './first-turn.mjs';

const root=fileURLToPath(new URL('../../',import.meta.url));
const read=rel=>fs.readFileSync(path.join(root,rel),'utf8');
const plan=JSON.parse(read('lab/restart-reads.plan.json'));
const prefix='lab/release-files/restart-first-turn/';
const state='openclaw-state-db-Bh3Bq87y.js';

function temp(t){
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'restart-turn-')));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}

test('the exact plan also carries one adapter and both versioned Feishu SDK entries',()=>{
  const others=plan.files.filter(f=>!f.target.startsWith('openclaw/dist/'));
  assert.deepEqual(others.map(f=>f.target),['production-worker/worker.mjs',sdkRoot+'lib/index.js',sdkRoot+'es/index.js']);
  assert.equal(plan.files.length,new Set(plan.files.map(f=>f.target)).size);
  for(const file of others)assert.equal(sha(read(file.source)),file.after);
  const before=read('lab/release-files/worker-late-ack/worker.mjs');
  assert.equal(sha(before),others[0].before);
  assert.equal(prepareBeforeCommand(before,state),read(prefix+'worker.mjs'));
  assert.throws(()=>prepareBeforeCommand(before+'\n',state),/drift/);
  assert(read('lab/release-files/restart-reads/'+state).includes('export function prepareDeferredWorkerState(signal)'));
});

for(const [mode,hash] of Object.entries(entries)){
  test('SDK '+mode+' registers one listener synchronously, preserving every other byte',()=>{
    const f=plan.files.find(file=>file.target===sdkRoot+mode+'/index.js');
    assert.equal(f.source,prefix+mode+'/index.js');
    assert.equal(f.before,hash);
    const text=read(f.source);
    const listen='                this.communicate();\n';
    const after='                    return { ok: false, retryable: true };\n                return { ok: true };';
    assert.equal(text.split(listen).length,2);
    assert(text.includes('                this.wsConfig.setWSInstance(wsInstance);\n'+listen+'                this.pingLoop();'));
    const original=text.replace(listen,'').replace(after,after.replace('                return { ok: true };',listen+'                return { ok: true };'));
    assert.equal(sha(original),hash);
    assert.equal(listenOnOpen(original,mode),text);
    assert.throws(()=>listenOnOpen(text,mode),/drift/);
  });
}

test('only a deferred first open waits, before any command or lease, and no failure replays it',async t=>{
  const dir=temp(t);
  const worker=read(prefix+'worker.mjs');
  const start=worker.indexOf('  if (runtimePrewarm.status === "deferred-to-normal-turn"');
  const end=worker.indexOf('  const agentRuntime = await loadAgentRuntime();',start);
  assert(start>worker.indexOf('async function runAgent('));
  assert(end>start && end<worker.indexOf('ocFirsttextWorkerMark("worker-prepared-runtime-enter"'));
  assert.equal(worker.split('await state.prepareDeferredWorkerState(').length,2);
  fs.writeFileSync(path.join(dir,state),'export async function prepareDeferredWorkerState(signal) { return signal.prepare(); }');
  fs.writeFileSync(path.join(dir,'package.json'),'{"type":"module"}');
  const runner=path.join(dir,'case.mjs');
  fs.writeFileSync(runner,[
    'import { pathToFileURL } from "node:url";',
    'export async function run(runtimePrewarm,abortSignal,configuredAgentRuntimePath,execute){',
    worker.slice(start,end),
    '  return execute();',
    '}',
  ].join('\n'));
  const {run}=await import(pathToFileURL(runner));
  for(const [status,errorCategory,wait] of [
    ['ready','contention',false],['disabled',undefined,false],
    ['deferred-to-normal-turn','other',false],['deferred-to-normal-turn','abort',true],
    ['deferred-to-normal-turn','contention',true],
  ]){
    for(const mode of ['success','deny','abort','failed-command']){
      const abort=new AbortController();
      let opens=0,commands=0;
      abort.signal.prepare=()=>{
        opens++;
        if(mode==='deny')throw Error('state unavailable');
        if(mode==='abort')abort.abort();
      };
      const pending=run({status,errorCategory},abort.signal,()=>path.join(dir,'plugin-sdk/agent-runtime.js'),()=>{
        commands++;
        if(mode==='failed-command')throw Error('command failure');
      });
      if(wait && mode==='deny')await assert.rejects(pending,/state unavailable/);
      else if(wait && mode==='abort')await assert.rejects(pending,{name:'AbortError'});
      else if(mode==='failed-command')await assert.rejects(pending,/command failure/);
      else await pending;
      assert.equal(opens,Number(wait));
      assert.equal(commands,Number(!wait || mode==='success' || mode==='failed-command'));
    }
  }
});

const source=process.env.RESTART_READ_TEST_SOURCE;
const sdk=process.env.RESTART_READ_TEST_SDK ?? (source&&path.join(source,'extensions/feishu/node_modules/@larksuiteoapi/node-sdk'));
if(sdk) for(const together of [true,false]){
  test('real Feishu SDK dispatch and ACK on initial connect and reconnect, joined='+together,async t=>{
    const dir=temp(t);
    const installed=fs.realpathSync(sdk);
    const local=createRequire(path.join(installed,'package.json'));
    const {WebSocketServer}=local('ws');
    const deps=path.join(dir,'node_modules');
    fs.mkdirSync(deps);
    for(const name of Object.keys(local('./package.json').dependencies)){
      assert(/^[a-z][a-z0-9.-]+$/.test(name));
      const folder=local.resolve.paths(name).map(entry=>path.join(entry,name)).find(file=>fs.existsSync(path.join(file,'package.json')));
      assert(folder,name);
      fs.symlinkSync(fs.realpathSync(folder),path.join(deps,name),'junction');
    }
    const runtime=path.join(dir,'sdk.cjs');
    fs.copyFileSync(path.join(root,prefix+'lib/index.js'),runtime);
    const {WSClient}=createRequire(runtime)(runtime);
    // The SDK configures protobufjs for numeric IDs on import. Construct
    // the peer codec afterwards, so both ends use its final Long setting.
    const Frame=local('protobufjs').parse('syntax="proto2";message Header {required string key=1; required string value=2;} message Frame { required uint64 SeqID=1;required uint64 LogID=2;required int32 service=3;required int32 method=4;repeated Header headers=5;optional bytes payload=8;}').root.lookupType('Frame');
    const server=http.createServer();
    const wss=new WebSocketServer({noServer:true,perMessageDeflate:false});
    const events=[],acks=[],errors=[],ready=[];
    let opens=0;
    server.on('upgrade',(req,socket,head)=>{
      if(together)socket.cork();
      wss.handleUpgrade(req,socket,head,client=>{
        const nth=++opens;
        client.on('message',raw=>{
          const frame=Frame.decode(raw);
          if(frame.method===1)acks.push([frame.headers.find(h=>h.key==='message_id')?.value,JSON.parse(Buffer.from(frame.payload).toString()).code]);
        });
        const send=i=>{
          const id=nth+'-'+i;
          const headers=Object.entries({type:'event',message_id:id,trace_id:'trace-'+id,seq:'0',sum:'1'}).map(([key,value])=>({key,value}));
          client.send(Frame.encode({SeqID:i,LogID:i,service:9,method:1,headers,payload:Buffer.from(JSON.stringify({id}))}).finish());
        };
        if(together){send(1);socket.uncork();}
        else setTimeout(()=>send(1),20);
        setTimeout(()=>send(2),55);
      });
    });
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const client=new WSClient({
      appId:'cli_'+'0'.repeat(16),appSecret:'loopback',autoReconnect:true,
      logger:new Proxy({},{get:()=>()=>{}}),
      onReady:()=>ready.push('ready'),onReconnected:()=>ready.push('again'),onError:()=>errors.push('ws'),
    });
    t.after(async()=>{
      client.close({force:true});
      for(const socket of wss.clients)socket.terminate();
      wss.close();
      await new Promise(resolve=>server.close(resolve));
    });
    client.pullConnectConfig=async()=>{
      client.wsConfig.updateWs({connectUrl:'ws://127.0.0.1:'+server.address().port+'/test',deviceId:'local',serviceId:'9',autoReconnect:true,reconnectNonce:0,reconnectInterval:60,reconnectCount:1,pingInterval:15000});
      return {ok:true};
    };
    await client.start({eventDispatcher:{async invoke({id}){events.push(id);}}});
    for(const nth of [1,2,3]){
      const until=performance.now()+5000;
      while(!acks.some(([id])=>id===nth+'-2')&&performance.now()<until)await sleep(10);
      assert.equal(events.length,2*nth);
      assert.equal(acks.length,2*nth);
      assert.equal(client.wsConfig.getWSInstance().listenerCount('message'),1);
      assert.equal(wss.clients.size,1);
      if(nth<3)[...wss.clients][0].close(1000);
    }
    const expected=['1-1','1-2','2-1','2-2','3-1','3-2'];
    assert.deepEqual(events,expected);
    assert.deepEqual(acks,expected.map(id=>[id,200]));
    assert.deepEqual(ready,['ready','again','again']);
    assert.deepEqual(errors,[]);
  });
}

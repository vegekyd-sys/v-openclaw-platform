// Candidate acceptance for relay-cron-requester: a cron run's sessions_send and a voice consult's
// sessions_send open a task the same way a Feishu chat does, tagged with where they came from.
//   CRON  an isolated cron run (stream job shaped like V's X @ watcher, owner = Candidate group) sends
//         to the task room: the room's anchor says 「来自 X」, the result wakes the owner group, and
//         nothing ever starts in the ended cron run.
//   VOICE a voice consult (runId voice-product-task:…) sends to the room: the anchor says 「来自语音」
//         and the caller still gets the target's real output.
//   FEISHU a DM sends to the room: the anchor has no origin line and the result wakes the DM (unchanged).
//   CRON without a chat: the relay answers fallback; the core keeps its v2 cron send (no ledger send, no anchor).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {prepareCandidate,DM_CHAT,GROUP_B,CHAT_NAMES,dmKey,groupKey,until,sha256,redact} from './bound-task-support.mjs';

const ROOM='oc_00000000000000000000000000000004';
CHAT_NAMES[ROOM]='Candidate task room';
const roomKey=groupKey(ROOM),ownerKey=groupKey(GROUP_B);
const tagOf=p=>`${p}${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
const text=m=>JSON.stringify(m);

test('cron, voice and Feishu requesters open tasks tagged with their origin', {timeout:1_500_000}, async t=>{
  let c; t.after(async()=>c?.stop());
  c=await prepareCandidate({harness:process.env.BOUND_TASK_HARNESS??'worker',maxWorkers:3,registerCleanup:fn=>t.after(fn)});
  const file=path.join(c.dist,'realtime-session-harness-CEO5kVAJ.js'),before=fs.readFileSync(file,'utf8');
  fs.writeFileSync(file,before+'\nexport {consultRealtimeVoiceAgent as candidateConsult};\n');
  const proof={harness:c.harness,allowance:{before:sha256(before),after:sha256(fs.readFileSync(file)),purpose:'export exact consult SDK for private backend-only acceptance'},spawnTool:sha256(fs.readFileSync(path.join(c.dist,'sessions-spawn-tool-1FQMTkIo.js'))),checks:{}};
  const ledgerDir=path.join(c.stateDir,'v-session-relay','v2');
  const read=sub=>{const d=path.join(ledgerDir,sub);return fs.existsSync(d)?fs.readdirSync(d).filter(n=>n.endsWith('.json')).map(n=>{try{return JSON.parse(fs.readFileSync(path.join(d,n),'utf8'));}catch{return null;}}).filter(Boolean):[];};
  const sends=()=>read('sends'),batch=id=>read('batches').find(b=>b.batchId===id)??null;
  const anchorOf=s=>c.fake.list(ROOM).find(m=>text(m).includes(`#${s.code}`));
  const step=(name,o)=>{proof.checks[name]={...(proof.checks[name]??{}),...o};console.error(`[relay-cron-origin] ${name} ${redact(JSON.stringify(o)).slice(0,400)}`);};
  try {
    await c.start({timeoutMs:180_000});
    for(const[chatId,chatType]of[[DM_CHAT,'p2p'],[GROUP_B,'group'],[ROOM,'group']]){
      const m=c.fake.post({receive_id:chatId,msg_type:'text',content:JSON.stringify({text:'init'})});
      await c.inject({chatId,chatType,messageId:m.message_id,mentionBot:chatType==='group',text:'只回复 RELAY_ORIGIN_INIT，不调用工具。'});
      await until(()=>c.fake.list(chatId).some(x=>x.msg_type==='interactive'&&text(x).includes('RELAY_ORIGIN_INIT')),{timeoutMs:180_000,label:`init ${chatId}`});
    }
    const task=tag=>`调用 exec 执行 sleep 2; printf '${tag}_'; date +%s，然后回复命令实际输出全文。`;

    // ---- CRON: an isolated run of a stream job shaped like V's X watcher, owner = Candidate group
    {
      const tag=tagOf('CRONX'),since=Date.now();
      const base={name:'X @ 回复｜candidate',agentId:'makaron',enabled:true,sessionTarget:'isolated',wakeMode:'now',
        owner:{agentId:'makaron',sessionKey:ownerKey,accountId:'default'},delivery:{mode:'none'},
        payload:{kind:'agentTurn',timeoutSeconds:300,toolsAllow:['*'],message:`这是隔离候选里的定时任务验收。只调用一次 sessions_send：sessionKey=${roomKey}，timeoutSeconds=0，message 为「${task(tag)}」。受理后立刻结束本轮，只回复「已交出」，不要等待或代替对方执行。`}};
      let job,schedule='stream';
      try { job=await c.rpc('cron.add',{...base,schedule:{kind:'stream',command:['/bin/true','x-mention-bridge','watch'],mode:'match',match:'^X_(MENTION|ALERT)',batchMs:1000}}); }
      catch(e){ schedule=`at (stream refused: ${String(e.message).slice(0,120)})`; job=await c.rpc('cron.add',{...base,schedule:{kind:'at',at:new Date(Date.now()+86_400_000).toISOString()}}); }
      const jobId=job.id??job.job?.id; assert(jobId,'cron.add returned a job id: '+text(job).slice(0,300));
      const got=await c.rpc('cron.get',{id:jobId});
      step('cron',{schedule,jobId,owner:(got.job??got).owner});
      const run=await c.rpc('cron.run',{id:jobId,mode:'force'},120_000);
      step('cron',{run:text(run).slice(0,300)});
      const s=await until(()=>sends().find(x=>x.createdAt>=since&&x.requester?.origin?.kind==='cron'),{timeoutMs:300_000,label:'cron send accepted by the relay'});
      assert.equal(s.requester.sessionKey,ownerKey,'cron send is made on behalf of the owner chat');
      assert.match(s.requester.origin.sessionKey,new RegExp(`^agent:makaron:cron:${jobId}:run:`),'origin keeps the cron run key');
      assert.equal(s.target.sessionKey,roomKey);
      const anchor=await until(()=>anchorOf(s),{timeoutMs:60_000,label:'room anchor'});
      const expectTag=schedule==='stream'?'来自 X':'来自定时任务「X @ 回复」';
      assert(text(anchor).includes(expectTag),`room anchor carries ${expectTag}: ${text(anchor).slice(0,400)}`);
      assert(text(anchor).includes('Candidate group'),'room anchor names the owner chat as the requester');
      const token=await until(async()=>{const h=await c.rpc('chat.history',{sessionKey:roomKey,limit:80});return text(h.messages).match(new RegExp(tag+'_\\d{10}'))?.[0];},{timeoutMs:300_000,label:'target real output'});
      await until(()=>c.fake.list(GROUP_B).some(m=>text(m).includes(token)),{timeoutMs:420_000,label:'result reported in the owner group'});
      const handback=c.fake.list(GROUP_B).find(m=>text(m).includes('↩️')&&text(m).includes(`#${s.code}`));
      const b=batch(read('sends').find(x=>x.sendId===s.sendId).batchId);
      assert.equal(b?.requester?.sessionKey,ownerKey,'wake goes to the owner chat');
      const runHist=await c.rpc('chat.history',{sessionKey:s.requester.origin.sessionKey,limit:80});
      const runUsers=(runHist.messages??[]).filter(m=>m.role==='user');
      assert(!text(runHist.messages).includes('[会话协作结果]'),'nothing is woken in the ended cron run');
      step('cron',{ok:true,code:s.code,token,anchorHasTag:true,handback:Boolean(handback),batchPhase:b.phase,cronRunUserTurns:runUsers.length,anchor:text(anchor).slice(0,300)});
    }

    // ---- VOICE: a voice consult (runId voice-product-task:…) from the DM
    {
      const tag=tagOf('VOICE'),since=Date.now();
      const question=`隔离候选的语音交办验收。仅调用一次 sessions_send，sessionKey=${roomKey}，timeoutSeconds=0，任务正文为：${task(tag)}你不要代替目标执行或猜测结果。派发受理后先结束当前回合；结果回源后再汇报命令实际输出全文。`;
      const r=await c.rpc('candidate.boundTask',{op:'native',direct:true,continuation:true,sessionKey:dmKey(),text:question},300_000);
      const s=sends().find(x=>x.createdAt>=since&&x.target?.sessionKey===roomKey);
      assert(s,'voice send accepted by the relay');
      assert.equal(s.requester.origin?.kind,'voice');
      assert.equal(s.requester.sessionKey,dmKey(),'voice result goes back to the voice session itself');
      const anchor=await until(()=>anchorOf(s),{timeoutMs:60_000,label:'voice room anchor'});
      assert(text(anchor).includes('来自语音'),'room anchor carries 来自语音');
      const token=r.result.text.match(new RegExp(tag+'_\\d{10}'))?.[0];
      assert(token,'voice caller receives the target real output: '+r.result.text);
      step('voice',{ok:true,code:s.code,token,runId:s.requester.runId,anchor:text(anchor).slice(0,300)});
    }

    // ---- FEISHU regression: a DM's send is unchanged (no origin line, result back in the DM)
    {
      const tag=tagOf('FEISHU'),since=Date.now();
      const m=c.fake.post({receive_id:DM_CHAT,msg_type:'text',content:JSON.stringify({text:'go'})});
      await c.inject({chatId:DM_CHAT,chatType:'p2p',messageId:m.message_id,text:`只调用一次 sessions_send：sessionKey=${roomKey}，timeoutSeconds=0，message 为「${task(tag)}」。受理后结束本轮，结果回来后汇报命令实际输出全文。`});
      const s=await until(()=>sends().find(x=>x.createdAt>=since&&x.target?.sessionKey===roomKey),{timeoutMs:300_000,label:'Feishu send accepted'});
      assert.equal(s.requester.origin,undefined,'a chat request has no origin');
      assert.equal(s.requester.sessionKey,dmKey());
      const anchor=await until(()=>anchorOf(s),{timeoutMs:60_000,label:'Feishu room anchor'});
      assert(!/来自 X|来自语音|来自定时任务/u.test(text(anchor)),'no origin line on a chat request');
      const token=await until(async()=>{const h=await c.rpc('chat.history',{sessionKey:roomKey,limit:120});return text(h.messages).match(new RegExp(tag+'_\\d{10}'))?.[0];},{timeoutMs:300_000,label:'Feishu target output'});
      await until(()=>c.fake.list(DM_CHAT).some(x=>text(x).includes(token)),{timeoutMs:420_000,label:'Feishu result in the DM'});
      step('feishu',{ok:true,code:s.code,token,anchor:text(anchor).slice(0,300)});
    }
    // ---- CRON without a chat: unchanged, the relay answers fallback and the core keeps its v2 cron send
    {
      const tag=tagOf('CRONV2'),since=Date.now();
      const job=await c.rpc('cron.add',{name:'candidate job without a chat',agentId:'makaron',enabled:true,sessionTarget:'isolated',wakeMode:'now',delivery:{mode:'none'},
        schedule:{kind:'at',at:new Date(Date.now()+86_400_000).toISOString()},
        payload:{kind:'agentTurn',timeoutSeconds:300,toolsAllow:['*'],message:`这是隔离候选里的定时任务回归。只调用一次 sessions_send：sessionKey=${roomKey}，timeoutSeconds=0，message 为「${task(tag)}」。受理后立刻结束本轮，只回复「已交出」。`}});
      const jobId=job.id??job.job?.id;
      await c.rpc('cron.run',{id:jobId,mode:'force'},120_000);
      const token=await until(async()=>{const h=await c.rpc('chat.history',{sessionKey:roomKey,limit:160});return text(h.messages).match(new RegExp(tag+'_\\d{10}'))?.[0];},{timeoutMs:300_000,label:'v2 cron send reached the room'});
      const relayed=sends().filter(x=>x.createdAt>=since);
      assert.equal(relayed.length,0,'no relay send for a cron job without a chat');
      const roomSince=c.fake.list(ROOM).filter(m=>Number(m.create_time)>=since);
      step('cronNoChat',{roomMessages:roomSince.map(m=>({type:m.msg_type,sender:m.sender?.sender_type,body:String(m.body?.content??'').slice(0,240)}))});
      assert(!roomSince.some(m=>/的请求 #[A-Z0-9]{4}/u.test(text(m))),'no relay anchor in the room');
      step('cronNoChat',{ok:true,jobId,token,relaySends:relayed.length});
    }
    assert.equal(c.fake.unimplemented.length,0,'mock Feishu saw no unimplemented call');
    proof.ok=true;
  } catch(error){ proof.ok=false;proof.error=redact(error.stack);proof.gatewayTail=redact(c.lines.slice(-40).map(x=>x.line).join('\n')); throw error; }
  finally { fs.writeFileSync(path.join(c.data,'relay-cron-origin-result.json'),JSON.stringify(proof,null,2)); console.log(JSON.stringify(proof)); }
});

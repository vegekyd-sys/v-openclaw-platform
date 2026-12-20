// Temporary VLab candidate ingress. It never registers a second Feishu receiver,
// changes the shared bot, or trusts a sender / destination supplied by a model.
import assert from 'node:assert/strict';
import {createIntake,createSelector,digest} from './iphone-owner-intent.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';

export function receipt(outcome) {
  const detail = String(outcome.result || outcome.message || '')
    .replace(/^answer \([a-z_]+\):\s*/iu,'')
    .replace(/^部分操作可能已生效，请先核对，避免重复执行。/u,'')
    .replace(/^Poki 未确认任务完成。/u,'')
    .replace(/https?:\/\/\S+|(?:ou|oc|om|cli)_[A-Za-z0-9_-]+|[A-Za-z0-9_-]{34,}/giu,'[隐藏]')
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+/gu,' ')
    .replace(/\s+/gu,' ').trim().slice(0,360);
  switch (outcome.status) {
    case 'done': return detail || '手机上做好了。';
    case 'busy': return '手机还在处理上一件事，这次没开始。';
    case 'offline': return '没连上你的 iPhone。打开 Poki 连上后，再告诉我一次。';
    case 'unavailable': return '手机暂时不能接任务，这次没有开始。';
    case 'cancelled': return '已停止等待，之前的操作可能仍然有效。';
    case 'still_working': return '手机还在处理，先别重复提交。';
    case 'not_done':
    case 'failed':
      return detail ? detail+'\n还没确认全部完成，先别重复操作。' : '手机没有确认操作完成，请先看一下手机。';
    default: return '手机暂时没有回音，可能已经操作过了。先别重复提交。';
  }
}

async function main(){
  process.umask(0o077);
  const env=process.env, probe=process.argv[2]==='--probe';
  assert(probe || process.argv[2]==='--serve'&&env.IPH_OWNER_INBOX==='1');
  const rules=JSON.parse(fs.readFileSync(env.IPH_DM_RULES));
  const {owner,chat}=rules;
  const select=createSelector({apiKey:env.DEEPSEEK_API_KEY});
  assert(/^ou_[a-z0-9]+$/iu.test(owner)&&/^oc_[a-z0-9]+$/iu.test(chat));
  const root=env.IPH_CONTROL_DIR;
  const read=name=>JSON.parse(fs.readFileSync(path.join(root,name)));
  const conf=read('voice-gateway.private.json'),start=read('status.json');
  assert(conf.ownerSession==='agent:makaron:feishu:direct:'+owner);
  assert(start.gateway.alive&&start.node.tools.includes('iphone_ask_poki')&&!([24993,18789].includes(conf.gateway.port)));
  const f=JSON.parse(fs.readFileSync(env.IPH_LAB_CONFIG)).channels.feishu;
  assert(f.appId&&f.appSecret&&(!f.domain||f.domain==='feishu'));
  const base='https://open.feishu.cn/open-apis/';
  let token,expires=0;
  const call=async(endpoint,payload)=>{
    const r=await fetch(base+endpoint,{method:payload?'POST':'GET',redirect:'error',headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})},body:payload?JSON.stringify(payload):undefined,signal:AbortSignal.timeout(10000)});
    const a=await r.json();
    if(a.code!==0||!r.ok)throw Object.assign(Error('Feishu request failed'),{code:'FEISHU_'+Number(a.code)});
    return a;
  };
  const auth=async()=>{
    if(token&&Date.now()<expires)return;
    token=null;
    const a=await call('auth/v3/tenant_access_token/internal',{app_id:f.appId,app_secret:f.appSecret});
    token=a.tenant_access_token;
    expires=Date.now()+Math.max(5,Number(a.expire)-180)*1000;
    assert(token&&(await call('bot/v3/info')).bot?.app_name==='V - Lab');
  };
  const since=Date.now();
  const list=async()=>{
    await auth();
    const q=new URLSearchParams({container_id_type:'chat',container_id:chat,sort_type:'ByCreateTimeDesc',page_size:'18',start_time:String(Math.floor(Math.max(since,Date.now()-60000)/1000))});
    return (await call('im/v1/messages?'+q)).data.items??[];
  };
  const fetchOne=async id=>(await call('im/v1/messages/'+id)).data.items[0];
  const {connectGatewayClient}=await import(pathToFileURL(path.join(env.IPH_VOICE_DIR,'lib/gateway-client.mjs')));
  const {createIphoneCaller,gatewayInvoke}=await import(pathToFileURL(path.join(env.IPH_VOICE_DIR,'lib/iphone/worker.mjs')));
  const gateway=await connectGatewayClient({url:'ws://127.0.0.1:'+conf.gateway.port,token:conf.gateway.auth.token,caps:['voice-direct-tools','tool-events'],subscribeSessions:false});
  const invoke=gatewayInvoke({gateway,agentId:'makaron',sessionKey:conf.ownerSession});
  const safe=()=>{const s=read('status.json');return s.gateway.pid===start.gateway.pid&&s.gateway.alive&&s.node.tools.includes('iphone_ask_poki')&&Date.now()-Date.parse(s.at)<30000&&read('voice-gateway.private.json').gateway.auth.token===conf.gateway.auth.token};
  const log=(type,data={})=>console.log(JSON.stringify({at:new Date().toISOString(),type,...data}));
  const marker=path.join(root,'owner-dm');
  fs.mkdirSync(marker,{recursive:true,mode:0o700});
  let stopping=false;
  try{
    await list();
    const result=await invoke({check:true,taskId:'tunissuedcheck001'});
    assert(result.state==='lost');
    log('owner.dm.ready',{probe,confirmedGateway:true,botVerified:true});
    if(probe)return;
    for(const sig of ['SIGTERM','SIGINT'])process.on(sig,()=>{stopping=true;});
    const intake=createIntake({
      rules:{owner,chat,since}, fetchOne, select,
      claimed:hash=>fs.existsSync(path.join(marker,hash)), live:()=>!stopping&&safe()
    });
    const run=async cmd=>{
      const mark=path.join(marker,cmd.hash);
      if(stopping||!safe())return;
      // Only claim after the re-read. Another process may have won since then.
      try{fs.writeFileSync(mark,String(Date.now()),{flag:'wx',mode:0o600});}
      catch(error){if(error.code==='EEXIST')return;throw error}
      const trace=cmd.hash.slice(0,10);
      log('owner.dm.receive',{trace,lag:Date.now()-cmd.stamp});
      const caller=createIphoneCaller({checkEveryMs:1300,record:event=>log('owner.dm.dispatch',{trace,status:event.status,...event.timing})});
      const outcome=await caller.run({task:cmd.task},{invoke});
      const text=receipt(outcome);
      if(!safe()||stopping)return;
      await auth();
      const again=await fetchOne(cmd.id);
      if(again?.chat_id!==chat||again?.sender?.id!==owner||again.deleted||again.updated||again.message_id!==cmd.id||again.sender?.sender_type!=='user'||digest(JSON.stringify([again.msg_type,again.body?.content,Number(again.create_time)]))!==cmd.fingerprint)return;
      const sent=(await call('im/v1/messages/'+cmd.id+'/reply',{msg_type:'text',content:JSON.stringify({text}),uuid:digest('poki-private-reply-'+cmd.id).slice(0,40)})).data;
      const visible=await fetchOne(sent.message_id);
      assert(visible.chat_id===chat && visible.sender?.sender_type==='app' && visible.parent_id===cmd.id && JSON.parse(visible.body.content).text===text);
      log('owner.dm.visible',{trace,status:outcome.status,totalMs:Number(visible.create_time)-cmd.stamp});
    };
    while(!stopping&&safe()){
      try{
        const rows=await list();
        for(const m of rows.reverse()){
          try{
            const cmd=await intake(m);
            if(cmd&&!stopping)await run(cmd);
          }catch(err){log('owner.dm.skipped',{code:err.code??err.name})}
        }
      }catch(err){log('owner.dm.error',{code:err.code??err.name});await delay(8000)}
      if(!stopping)await delay(read('status.json').phone.connected?2400:14000);
    }
  }finally{gateway.stop()}
}
if (process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
 main().catch(error=>{console.error('dm failed',error.code??error.name, String(error.stack??'').split('\n').find(l=>l.includes('iphone-owner-dm.mjs:'))?.match(/:\d+:\d+/)?.[0]??'');process.exitCode=1});

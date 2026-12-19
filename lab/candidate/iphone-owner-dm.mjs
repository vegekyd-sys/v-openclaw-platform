// Temporary VLab candidate ingress. It never registers a second Feishu receiver,
// changes the shared bot, or trusts a sender / destination supplied by a model.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';

const digest=value=>createHash('sha256').update(value).digest('hex');
export function readCommand(message,{owner,chat,since,now=Date.now()}){
  if (!owner || !chat || !Number.isFinite(since) || !message || message.chat_id!==chat ||
      message.sender?.id!==owner || message.sender?.sender_type!=='user' || message.msg_type!=='text' ||
      !/^om_[A-Za-z0-9_]{8,100}$/.test(message.message_id) || message.deleted || message.updated ||
      message.parent_id || message.root_id || message.thread_id || message.mentions?.length) return null;
  const stamp=Number(message.create_time);
  if (!Number.isFinite(stamp)||stamp<since||now-stamp>60_000||stamp-now>3000) return null;
  let text;
  try{text=JSON.parse(message.body.content).text}catch{return null}
  if(typeof text!=='string'||text.length>480)return null;
  const task=/^(?:手机测试|\/poki)(?:[ \t]+|[：:])[ \t]*(.+)$/iu.exec(text)?.[1]?.trim();
  if(!task||task.length>430||/[\u0000-\u001f\u007f]/u.test(task))return null;
  return {task,id:message.message_id,hash:digest(message.message_id),stamp};
}

export function receipt(outcome,elapsed){
  const tag=outcome.status==='done'?'已完成':outcome.status==='offline'?'未连接':outcome.status==='busy'?'忙碌，未提交':'未确认完成';
  const summary=String(outcome.result||outcome.message||'暂未收到结果，请勿重复提交。')
    .replace(/https?:\/\/\S+|(?:ou|oc|om|cli)_[A-Za-z0-9_-]+|[A-Za-z0-9_-]{34,}/giu,'[隐藏]')
    .replace(/\s+/gu,' ').trim().slice(0,290);
  return 'Poki 真机测试 · '+tag+' · '+(elapsed/1000).toFixed(1)+' 秒\n'+summary;
}

async function main(){
  process.umask(0o077);
  const env=process.env, probe=process.argv[2]==='--probe';
  assert(probe || process.argv[2]==='--serve'&&env.IPH_OWNER_INBOX==='1');
  const rules=JSON.parse(fs.readFileSync(env.IPH_DM_RULES));
  const {owner,chat}=rules;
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
    const run=async cmd=>{
      const mark=path.join(marker,cmd.hash);
      if(fs.existsSync(mark))return;
      const message=await fetchOne(cmd.id);
      const verified=readCommand(message,{owner,chat,since});
      if(!verified||verified.id!==cmd.id||verified.task!==cmd.task||!safe())return;
      fs.writeFileSync(mark,String(Date.now()),{flag:'wx',mode:0o600});
      const trace=cmd.hash.slice(0,10);
      log('owner.dm.receive',{trace,lag:Date.now()-cmd.stamp});
      const before=Date.now();
      const caller=createIphoneCaller({checkEveryMs:1300,record:event=>log('owner.dm.dispatch',{trace,status:event.status,...event.timing})});
      const outcome=await caller.run({task:cmd.task},{invoke});
      const text=receipt(outcome,Date.now()-before);
      if(!safe()||stopping)return;
      await auth();
      const again=await fetchOne(cmd.id);
      if(again?.chat_id!==chat||again?.sender?.id!==owner||again.deleted||again.updated||again.body?.content!==message.body.content)return;
      const sent=(await call('im/v1/messages/'+cmd.id+'/reply',{msg_type:'text',content:JSON.stringify({text}),uuid:digest('poki-private-reply-'+cmd.id).slice(0,40)})).data;
      const visible=await fetchOne(sent.message_id);
      assert(visible.chat_id===chat && visible.sender?.sender_type==='app' && visible.parent_id===cmd.id && JSON.parse(visible.body.content).text===text);
      log('owner.dm.visible',{trace,status:outcome.status,totalMs:Number(visible.create_time)-cmd.stamp});
    };
    while(!stopping&&safe()){
      try{
        const rows=await list();
        for(const m of rows.reverse()){
          const cmd=readCommand(m,{owner,chat,since});
          if(!cmd||fs.existsSync(path.join(marker,cmd.hash))||stopping)continue;
          await run(cmd);
        }
      }catch(err){log('owner.dm.error',{code:err.code??err.name});await delay(8000)}
      if(!stopping)await delay(read('status.json').phone.connected?4300:22000);
    }
  }finally{gateway.stop()}
}
if (process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
 main().catch(error=>{console.error('dm failed',error.code??error.name, String(error.stack??'').split('\n').find(l=>l.includes('iphone-owner-dm.mjs:'))?.match(/:\d+:\d+/)?.[0]??'');process.exitCode=1});

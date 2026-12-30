// Private OpenClaw project host. One inherited IPC pipe, no listener or
// browser-facing RPC. Policy and program mounts live with OpenClaw. The
// shared Gateway is queried read-only and never gains a new device.
import {join} from 'node:path';
import {readFile} from 'node:fs/promises';
import {installedDevice} from './installed.mjs';
import {mounts,programs,launch} from './programs.mjs';
import {unknown} from './intents.mjs';

export function livePermission(client,sessionKey) {
  const agentId='makaron';
  return async function admit(name,device) {
    if (!device) return false;
    const [tools,skills]=await Promise.all([
      client.request('tools.effective',{agentId,sessionKey},{timeoutMs:12000}),
      device.skills && client.request('skills.status',{agentId},{timeoutMs:6000})
    ]);
    if (tools.agentId!==agentId || device.skills && (skills?.agentId!==agentId || !skills.skills.some(s=>
      device.skills.includes(s.name) && s.eligible && s.modelVisible && !s.disabled &&
      !s.blockedByAllowlist && !s.blockedByAgentFilter))) return false;
    const list=tools.groups.flatMap(g=>g.tools);
    return ['exec','process'].every(id=>{
      const hits=list.filter(tool=>tool.id===id);
      return hits.length===1 && hits[0].source==='core' && !hits[0].pluginId;
    });
  };
}

async function boot({token,sessionKey}) {
  const {CREDENTIALS_DIRECTORY:creds,STATE_DIRECTORY:home,RUNTIME_DIRECTORY:runtime}=process.env;
  const profile=JSON.parse(await readFile(join(creds,'programs.json'),'utf8'));
  if (!token || !/^voice-d-[a-z0-9-]{1,18}$/u.test(profile.project) ||
      home!=='/var/lib/'+profile.project+'-web' || runtime!=='/run/'+profile.project+'-web' ||
      sessionKey!==profile.sessionKey || !sessionKey.startsWith('agent:makaron:explicit:vlab-dev-'+profile.project+'-'))
    throw Error('Invalid device');
  const devices=await mounts(profile.bindings);
  const state=join(home,'project-device');
  const {connectGatewayClient}=await import(join(process.cwd(),'lib/gateway-client.mjs'));
  const client=await connectGatewayClient({url:'ws://127.0.0.1:24993',token,scopes:['operator.read'],caps:[],subscribeSessions:false});
  const admit=livePermission(client,sessionKey);
  const send=value=>{if(process.connected)process.send(value,()=>{});};
  // The existing trusted visual renderer is a separate typed application,
  // not a fallback handler for otherwise unknown CLI commands.
  const {visualRenderer}=await import(join(process.cwd(),'scripts/candidate/vlab-commands.mjs'));
  const fast=await visualRenderer({devices,launch,admit,notify:(id,progress)=>send({id,progress})});
  const execute=programs({devices,state,admit,fast,projectRoot:runtime});
  const invoke=await installedDevice({sessionKey,execute,dist:'/opt/voice-vlab/node_modules/openclaw/dist',state:join(runtime,'device-claw')});
  const inventory=await invoke({});
  if (!inventory.ok) throw Error('Native registration unavailable');
  const calls=new Map();
  process.on('message',async ({id,body,cancel})=>{
    if (cancel) {calls.get(id)?.abort();return;}
    if (!body || calls.has(id)) return;
    const control=new AbortController();
    calls.set(id,control);
    try {
      if (body.visual) body.visual.id=id;
      const response=await invoke(body,control.signal);
      send({id,response});
    } catch {send({id,response:unknown});}
    finally {calls.delete(id);}
  });
  send({ready:true,programs:inventory.programs,visual:Boolean(fast?.catalog)});
}
if (process.send) {
  process.once('disconnect',()=>process.exit(0));
  process.once('message',config=>boot(config).catch(e=>{
    console.error('Project device unavailable',e.code??e.name);
    process.exit(1);
  }));
}

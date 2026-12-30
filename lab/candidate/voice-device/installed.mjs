import {mkdir,readFile,readdir,writeFile} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';

// Use the installed Gateway dispatcher, including session selection, native
// resolver, operator policy, before_tool_call and approval. No shared mutable
// Gateway state, special caps, sender override, or direct fallback on failure.
export async function installedDevice({dist,state,sessionKey,execute}) {
  const symbol=Symbol.for('versa.project.device');
  if (globalThis[symbol] || !/^agent:makaron:explicit:vlab-dev-voice-d-[a-z0-9-]{1,60}$/u.test(sessionKey) ||
      !state || !dist || resolve(state)!==state || state===process.env.VLAB_SHARED_STATE_DIR)
    throw Error('Expected private project worker');
  const agentId='makaron';
  const workspace=join(state,'empty');
  const plugin=join(dirname(fileURLToPath(import.meta.url)),'plugin');
  const cfg={
    agents:{entries:{[agentId]:{workspace,agentDir:join(state,'agent')}}},
    gateway:{mode:'local',bind:'loopback'},
    tools:{allow:['project_device']},
    plugins:{enabled:true,allow:['v-project-device'],load:{paths:[plugin]},
      slots:{memory:'none'},entries:{'v-project-device':{enabled:true}}}
  };
  await mkdir(workspace,{recursive:true,mode:0o700});
  process.env.OPENCLAW_STATE_DIR=state;
  process.env.OPENCLAW_CONFIG_PATH=join(state,'project.json');
  await writeFile(process.env.OPENCLAW_CONFIG_PATH,JSON.stringify(cfg),{mode:0o600});
  Object.defineProperty(globalThis,symbol,{value:Object.freeze({agentId,sessionKey,execute})});
  const paths=(await readdir(dist)).filter(s=>/^tools-invoke-shared-[\w-]+\.js$/u.test(s));
  if (paths.length!==1) throw Error('Check OpenClaw dispatcher');
  const file=join(dist,paths[0]);
  const name=(await readFile(file,'utf8')).match(/\binvokeGatewayTool as (\w+)\b/u)?.[1];
  const invoke=(await import(file))[name];
  if (typeof invoke!=='function') throw Error('Missing OpenClaw dispatcher');
  return async function request(args,signal,key=sessionKey) {
    const result=await invoke({cfg,signal,senderIsOwner:false,operatorScopes:['operator.read','operator.write'],
      clientCaps:[],conversationReadOrigin:'delegated',toolCallIdPrefix:'project',
      input:{agentId,sessionKey:key,name:'project_device',args,idempotencyKey:randomUUID()}});
    if (!result?.ok || result.toolName!=='project_device' || !result.result?.details)
      return {ok:false,status:result?.error?.requiresApproval?'approval':'denied',reason:result?.error?.type};
    return result.result.details;
  };
}

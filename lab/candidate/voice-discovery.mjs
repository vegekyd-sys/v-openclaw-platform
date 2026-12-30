// Candidate diagnostics, run with vlab.mjs candidate. An inventory lookup never
// invokes a tool. Keep session data, descriptions, defaults, credentials and
// account settings out of the output. Only tools.invoke can authorize a call.
import {existsSync,readFileSync,readdirSync} from 'node:fs';
import {basename,dirname,join,resolve,sep} from 'node:path';
import {pathToFileURL} from 'node:url';
import {gzipSync} from 'node:zlib';

const ident=/^[a-zA-Z][a-zA-Z0-9_.-]{0,78}$/u;
function signature(schema) {
  const keys=Object.keys(schema?.properties??{}).filter(k=>ident.test(k));
  const required=new Set(schema?.required??[]);
  const fields=keys.map(name=>{
    const value=schema.properties[name];
    const options=value?.enum??value?.anyOf?.map(x=>x?.const);
    const type=options?.length && options.length<=12 && options.every(x=>typeof x==='string' && ident.test(x))
      ? options.join('|') : ['string','number','integer','boolean','object','array'].includes(value?.type) ? value.type : 'json';
    return name+(required.has(name)?'':'?')+'='+type;
  });
  return fields.sort((a,b)=>Number(a.includes('?'))-Number(b.includes('?'))).join(', ').slice(0,900);
}

export function inspectTools({ids,sessionKey,cfg,resolveTools,core,workspace}) {
  if(!Array.isArray(ids) || !ids.length || ids.length>2048 || new Set(ids).size!==ids.length ||
     !ids.every(id=>typeof id==='string' && ident.test(id)) ||
     !/^agent:makaron:explicit:vlab-dev-voice-d-[a-z0-9-]+$/u.test(sessionKey)) throw Error('Invalid D inventory');
  // Match an ordinary, delegated CLI connection. No owner bit, channel
  // identity, device capabilities, approvals or admin privileges.
  const base={cfg,agentId:'makaron',sessionKey,senderIsOwner:false,clientCaps:[],
    conversationReadOrigin:'delegated',allowGatewaySubagentBinding:true,allowMediaInvokeCommands:true,
    surface:'http',mediatedToolNames:[]};
  const entries=[];
  for (const name of ids) {
    // tools-invoke-shared asks for plugins by name and first tries the
    // core-only surface for known core tools, then retries resolution.
    const known=core(name);
    const lookup=disablePluginTools=>{
      const result=resolveTools({...base,disablePluginTools,gatewayRequestedTools:known?[]:[name]});
      if(result.agentId!==base.agentId || resolve(result.workspaceDir)!==resolve(workspace))
        throw Error('Mismatched resolver context');
      return result.tools.filter(t=>t.name===name);
    };
    let selected=lookup(known);
    if(known && !selected.length) selected=lookup(false);
    const [tool]=selected;
    const resolved=selected.length===1 && typeof tool.execute==='function';
    entries.push({name,resolved,...(resolved && {args:signature(tool.parameters)})});
  }
  return {version:1,entries};
}

async function inspectCandidate(env) {
  const {VLAB_CANDIDATE_RUNTIME:runtime,OPENCLAW_STATE_DIR:state,OPENCLAW_CONFIG_PATH:file,
    VLAB_CANDIDATE_DATA:data,VLAB_SHARED_CONFIG_PATH:sharedFile,VLAB_SHARED_STATE_DIR:sharedState}=env;
  if(!runtime||!state||!file||!data||!sharedFile||!sharedState||state===sharedState||file===sharedFile)
    throw Error('Run inside an isolated VLab candidate');
  const {sessionKey,ids,nodes=[]}=JSON.parse(readFileSync(process.argv[2],'utf8'));
  const cfg=JSON.parse(readFileSync(file,'utf8'));
  const workspace=cfg.agents.entries.makaron.workspace;
  if(!resolve(workspace).startsWith(resolve(data)+sep) || cfg.gateway.port===24993)
    throw Error('Shared workspace or port');
  // The candidate runner does not copy plugin mounts below the shared
  // state directory. Use the packaged copy only for byte-identical code.
  if (cfg.plugins?.load?.paths) cfg.plugins.load.paths=cfg.plugins.load.paths.map(path=>{
    if (dirname(path)!==state || existsSync(join(path,'openclaw.plugin.json'))) return path;
    const folder=basename(path);
    const copy=join(runtime,'extensions',folder);
    const files=['openclaw.plugin.json','package.json','index.js','surface.json','hotswap-shell.mjs'];
    return files.every(name=>existsSync(join(copy,name)) && existsSync(join(sharedState,folder,name)) &&
      readFileSync(join(copy,name)).equals(readFileSync(join(sharedState,folder,name)))) ? copy : path;
  });
  const dist=join(runtime,'openclaw','dist');
  const native=async (stem,symbol)=>{
    const matches=readdirSync(dist).filter(f=>f.startsWith(stem+'-') && f.endsWith('.js') &&
      readFileSync(join(dist,f),'utf8').includes(symbol+' as '));
    if(matches.length!==1) throw Error('Verify installed '+stem);
    const path=join(dist,matches[0]);
    const key=readFileSync(path,'utf8').match(new RegExp('\\b'+symbol+' as (\\w+)\\b','u'))?.[1];
    const fn=(await import(path))[key];
    if(typeof fn!=='function')throw Error('Unknown OpenClaw export');
    return fn;
  };
  // A candidate has no resident node registry. Replay only the live public
  // descriptors (no device identifier, transport, account or node call).
  if(nodes.length) {
    const register=await native('node-plugin-tool-snapshot','replaceConnectedNodePluginTools');
    const normalize=await native('node-plugin-tool-snapshot','normalizeNodePluginToolDescriptors');
    for(const [i,tools] of nodes.entries()) {
      const nodeId='preview-'+i;
      const entries=normalize({nodeId,tools,allowedCommands:tools.map(t=>t.command),registeredDescriptors:new Map()});
      register({nodeId,tools:entries});
    }
  }
  const resolveTools=await native('tool-resolution','resolveGatewayScopedTools');
  const core=await native('tool-catalog','isKnownCoreToolId');
  const report=inspectTools({ids,sessionKey,cfg,resolveTools,core,workspace});
  // Frame a compact payload independently of diagnostic messages from the plugins.
  const encoded=gzipSync(Buffer.from(JSON.stringify(report))).toString('base64');
  console.log('VLAB_TOOL_HINTS '+encoded);
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) await inspectCandidate(process.env);

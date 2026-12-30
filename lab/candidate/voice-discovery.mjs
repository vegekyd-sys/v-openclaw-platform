// Candidate diagnostics, run with vlab.mjs candidate. An inventory lookup never
// invokes a tool. Keep session data, descriptions, defaults, credentials and
// account settings out of the output. Only tools.invoke can authorize a call.
import {existsSync,readFileSync,readdirSync} from 'node:fs';
import {basename,dirname,join,resolve,sep} from 'node:path';
import {pathToFileURL} from 'node:url';
import {gzipSync} from 'node:zlib';

const ident=/^[a-zA-Z][a-zA-Z0-9_.-]{0,78}$/u;
// Include one layer of item shapes (for example edits in a batch). Allow
// names and types only; do not serialize descriptions, defaults or examples.
function fieldType(value,depth) {
  const options=value?.enum??value?.anyOf?.map(x=>x?.const);
  if (options?.length && options.length<=12 && options.every(x=>typeof x==='string' && ident.test(x)))
    return options.join('|');
  if (depth===0 && value?.type==='array' && value.items)
    return '['+fieldType(value.items,1)+']';
  if (depth<2 && value?.properties) return '{'+signature(value,2)+'}';
  return ['string','number','integer','boolean','object','array'].includes(value?.type) ? value.type : 'json';
}
function signature(schema,depth=0) {
  const required=new Set(schema?.required??[]);
  return Object.keys(schema?.properties??{}).filter(k=>ident.test(k))
    .sort((a,b)=>Number(required.has(b))-Number(required.has(a)))
    .map(name=>name+(required.has(name)?'':'?')+'='+fieldType(schema.properties[name],depth))
    .join(', ').slice(0,900);
}

export function inspectTools({ids,sessionKey,cfg,createTools,workspace}) {
  if(!Array.isArray(ids) || !ids.length || ids.length>2048 || new Set(ids).size!==ids.length ||
     !ids.every(id=>typeof id==='string' && ident.test(id)) ||
     !/^agent:makaron:explicit:vlab-dev-voice-d-[a-z0-9-]+$/u.test(sessionKey)) throw Error('Invalid D inventory');
  if (!workspace || workspace!==cfg.agents.entries.makaron.workspace) throw Error('Wrong preview context');
  // Use the same schema factory as tools.effective. The snapshot supplies
  // argument hints only. A missing schema says nothing about availability.
  const tools=createTools({config:cfg,agentId:'makaron',sessionKey,workspaceDir:workspace,
    agentDir:cfg.agents.entries.makaron.agentDir,allowGatewaySubagentBinding:true});
  const entries=[];
  for (const name of ids) {
    const hits=tools.filter(t=>t.name===name);
    if (hits.length===1 && hits[0].parameters)
      entries.push({name,args:signature(hits[0].parameters)});
  }
  return {version:2,entries};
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
  const createTools=await native('agent-tools','createOpenClawCodingTools');
  const report=inspectTools({ids,sessionKey,cfg,createTools,workspace});
  // Frame a compact payload independently of diagnostic messages from the plugins.
  const encoded=gzipSync(Buffer.from(JSON.stringify(report))).toString('base64');
  console.log('VLAB_TOOL_HINTS '+encoded);
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) await inspectCandidate(process.env);

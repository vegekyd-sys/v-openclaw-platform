// Stitch the reviewed TypeScript into DB91's deployed chunk boundaries.
// node lab/build-voice-x-admission.mjs /path/to/base /path/to/openclaw-versa
// base contains core/dist/{files} at the hashes in the isolated candidate plan.
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {stripTypeScriptTypes} from 'node:module';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';

const repo=dirname(dirname(fileURLToPath(import.meta.url)));
const read=path=>readFileSync(path,'utf8');
const sha=s=>createHash('sha256').update(s).digest('hex');
const plan=JSON.parse(read(join(repo,'lab/candidate/voice-x-admission.fixed.plan.json')));
function between(source, start, end) {
  const at=source.indexOf(start);
  const to=end?source.indexOf(end,at+start.length):source.length;
  if (at<0||to<=at) throw Error('Source drift: '+start);
  return source.slice(at,to).trimEnd();
}
function once(s,key,insert) {
  if(s.split(key).length!==2)throw Error('Runtime drift: '+key);
  return s.replace(key,()=>insert);
}
const transpile=code=>stripTypeScriptTypes(code,{mode:'strip'}).replace(/[ \t]+$/gmu,'');
const marker='// v-workspace-admission-1\n';

export function build(base,versa) {
  const source=name=>read(join(versa,'src',name+'.ts'));
  const invoke=source('gateway/tools-invoke-shared');
  const eligibility=between(invoke,'function isWorkspaceOperator(', 'async function invokeGatewayToolWithSignal(');
  const authorization=between(invoke,'const workspace = isWorkspaceOperator(params);','const resolveTools =');
  const resolver=between(invoke,'let { agentId, tools, workspaceDir } =','const requestedAgentId = normalizeOptionalString(params.input.agentId);');
  const run=between(invoke,'const result = instance','return {\n      ok: true,');
  const hooks=between(invoke,'...(workspace && { requester:', 'loopDetection:');
  const workspace=between(source('gateway/tool-resolution'),'export async function resolveVoiceWorkspaceTools(');
  const registry=between(source('agents/bash-process-registry'),'export function backgroundExecSettlement(', '/** Joins registered exec cleanup');
  const patches={
    'bash-process-registry-BIq3VUFD.js':s=>s+'\n'+marker+transpile(registry)+'\n',
    'tool-resolution-Con11qMn.js':s=>s+'\n'+marker+
      'import { realpath } from "node:fs/promises";\n'+
      'import { f as stringifyRouteThreadId } from "./channel-route--2in3Ckg.js";\n'+
      'import { f as sessionDeliveryOrigin, n as deliveryContextFromSession } from "./delivery-context.shared-DlcU69m_.js";\n'+
      'import { n as resolveSessionModelRef } from "./session-model-ref-D-J6mcaq.js";\n'+
      transpile(once(once(workspace,'import("../agents/sandbox.js")','import("./context-CTkU5pfN.js")'),').resolveSandboxContext(',').n('))+'\n',
    'tools-invoke-shared-CjpflNGO.js':s=>{
      s=once(s,'// v-voice-direct-coding-tools-v1',authorization+'\n\t// v-voice-direct-coding-tools-v1');
      s=once(s,between(s,'let { agentId, tools, workspaceDir } =','const requestedAgentId = normalizeOptionalString(params.input.agentId);'),resolver);
      s=once(s,'loopDetection: resolveToolLoopDetectionConfig(',hooks+'\n\t\t\t\tloopDetection: resolveToolLoopDetectionConfig(');
      s=once(s,between(s,'const result = authenticatedUserProfile ?', 'return {\n\t\t\tok: true,'),run);
      return marker+
        'import { randomUUID } from "node:crypto";\n'+
        'import { r as createOperationalRunInstanceRef, a as prepareAgentRunAdmission, s as resolveAdmittedRunActiveAssertion } from "./admitted-run-context-DO5gB_Jz.js";\n'+
        'import { backgroundExecSettlement } from "./bash-process-registry-BIq3VUFD.js";\n'+
        'import { resolveVoiceWorkspaceTools } from "./tool-resolution-Con11qMn.js";\n'+
        transpile(eligibility)+'\n'+s;
    },
  };
  for (const row of plan.files) {
    const name=row.target.split('/').at(-1);
    const src=read(join(base,'core/dist',name));
    if(sha(src)!==row.before)throw Error('Unexpected base '+name);
    const result=patches[name](src);
    const file=join(repo,row.source);
    mkdirSync(dirname(file),{recursive:true});
    writeFileSync(file,result);
    console.log(name,sha(result));
  }
  writeFileSync(join(repo,'lab/voice-x-admission.plan.json'),JSON.stringify({baseRelease:'REPLACE_AT_STAGE',files:plan.files},null,2)+'\n');
}
if(process.argv[1]===fileURLToPath(import.meta.url))build(...process.argv.slice(2));

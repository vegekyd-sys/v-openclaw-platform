// The production Feishu extension has a private npm installation, independent
// of the OpenClaw workspace's pnpm lockfile. Match both of its entry points.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const read=file=>readFileSync(file,'utf8');
const output='lab/release-files/restart-first-turn/';
export const sdkRoot='npm/projects/openclaw-feishu-dc69f44688__openclaw-generation__g-f7df18f5e5ab9a05/node_modules/@openclaw/feishu/node_modules/@larksuiteoapi/node-sdk/';
export const entries={
  lib:'f44d1f5bdef82551e9a5b5d792dc2bfb6d4f588d0eb47a0eafbee29b1a5b5f17',
  es:'4c62b4e66405193f1d412e3e84e0387a282260f62ecbebac4aa1b6fa0a545b27',
};
const worker='bff93f8fc76004ad4d734f820694b89924c76c4a82a2b31ff06079b9d7edabee';

function once(text,from,to) {
  assert.equal(text.split(from).length,2,'missing or ambiguous anchor: '+from);
  return text.replace(from,()=>to);
}

export function listenOnOpen(before,mode) {
  assert.equal(sha(before),entries[mode],'Feishu SDK drift: '+mode);
  const save='                this.wsConfig.setWSInstance(wsInstance);\n';
  const listen='                this.communicate();\n';
  // "ws" may deliver a frame buffered with HTTP 101 before the continuation
  // of await connect(). Register synchronously, exactly once per socket.
  return once(once(before,listen,''),save,save+listen);
}

export function prepareBeforeCommand(before,state) {
  assert.equal(sha(before),worker,'Worker adapter drift');
  const start='  const attemptStartedAt = Date.now();\n  const agentRuntime = await loadAgentRuntime();';
  // Do this before acquiring model/plugin leases or submitting a command.
  // A deferred prewarm remains deferred in the original readiness evidence.
  const guard=[
    '  if (runtimePrewarm.status === "deferred-to-normal-turn" &&',
    '      (runtimePrewarm.errorCategory === "abort" || runtimePrewarm.errorCategory === "contention")) {',
    '    abortSignal.throwIfAborted();',
    '    const state = await import(new URL("../'+state+'", pathToFileURL(configuredAgentRuntimePath())).href);',
    '    const opened = await state.prepareDeferredWorkerState(abortSignal);',
    '    if (opened) {',
    '      process.stderr.write("[worker-state-open] " + JSON.stringify({ pid: process.pid, ...opened }) + "\\n");',
    '    }',
    '    abortSignal.throwIfAborted();',
    '  }',
  ].join('\n');
  return once(before,start,'  const attemptStartedAt = Date.now();\n'+guard+'\n  const agentRuntime = await loadAgentRuntime();');
}

export function buildFirstTurn({root,sdk,state}) {
  const extra=new Map();
  const files=[];
  const add=(file,target,before,value)=>{
    const source=output+file;
    extra.set(source,value);
    files.push({source,target,before,after:sha(value)});
  };
  const adapter=read(join(root,'lab/release-files/worker-late-ack/worker.mjs'));
  add('worker.mjs','production-worker/worker.mjs',worker,prepareBeforeCommand(adapter,state));
  const meta=JSON.parse(read(join(sdk,'package.json')));
  assert.equal(meta.name,'@larksuiteoapi/node-sdk');
  assert.equal(meta.version,'1.73.0');
  assert.equal(meta.main,'./lib/index.js');
  assert.equal(meta.module,'./es/index.js');
  for(const [mode,hash] of Object.entries(entries)){
    const name=mode+'/index.js';
    add(name,sdkRoot+name,hash,listenOnOpen(read(join(sdk,name)),mode));
  }
  return {files,extra};
}

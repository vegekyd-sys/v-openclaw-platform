import assert from 'node:assert/strict';
import {join} from 'node:path';
import {installedDevice} from './installed.mjs';
const {VLAB_CANDIDATE_RUNTIME:runtime,VLAB_CANDIDATE_DATA:data}=process.env;
if (!runtime || !data) throw Error('Run vlab candidate');
const key='agent:makaron:explicit:vlab-dev-voice-d-smoke';
let count=0;
const invoke=await installedDevice({dist:join(runtime,'openclaw','dist'),
  state:process.env.OPENCLAW_STATE_DIR,sessionKey:key,execute:async args=>{count++;return {ok:true,size:args.argv.length};}});
const first=await invoke({argv:['demo','--help']});
const other=await invoke({argv:['demo','--help']},undefined,key+'-other');
console.log('project worker',first,other,count);
assert.equal(first.size,2);
assert.equal(other.ok,false);
assert.equal(count,1);
process.exit(0);

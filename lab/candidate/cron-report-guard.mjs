import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const dist = path.join(process.env.VLAB_CANDIDATE_RUNTIME, 'openclaw/dist');
const here = process.cwd();
const sandbox = fs.mkdtempSync(path.join(here, 'report-fixture-'));
assert(process.env.OPENCLAW_STATE_DIR.startsWith(process.env.VLAB_CANDIDATE_DATA+'/'));
process.env.OPENCLAW_CONFIG_PATH = path.join(sandbox, 'config.json');
fs.writeFileSync(process.env.OPENCLAW_CONFIG_PATH, '{}');
const source = fs.readdirSync(dist).filter(n=>n.endsWith('.js')).find(n=>
  fs.readFileSync(path.join(dist,n),'utf8').includes('function createCronScriptRuntime('));
assert(source, 'candidate must contain the native cron trigger runtime');
const entry = path.join(dist, 'report-guard-test.js');
fs.writeFileSync(entry, fs.readFileSync(path.join(dist,source),'utf8')+
  '\nexport {createCronScriptRuntime as testRuntime};\n', {flag:'wx'});
const {testRuntime} = await import(entry);
const evaluate = testRuntime({config:{
  agents:{defaults:{workspace:sandbox}},plugins:{enabled:false},
  tools:{exec:{host:'gateway',security:'full',ask:'off'}}
}}).evaluateTrigger;
const jobId='a'.repeat(8)+'-1111-1111-1111-111111111111', chat='oc_'+'a'.repeat(32);
const template=execFileSync('python3',['-B','scripts/v-cron-report/guard.py',jobId,chat,'--render'],{encoding:'utf8'});
for(const [output, expected] of [['fire',true],['confirmed',false],['review',null]]) {
  const home=path.join(sandbox,output);
  const guard=path.join(here,'scripts/v-cron-report/guard.py');
  assert([home,guard].every(p=>/^[/A-Za-z0-9_.-]+$/.test(p)));
  execFileSync('python3',['-B','-c',
    'import sys, test_guard; test_guard.candidate_fixture(*sys.argv[1:])',home,output],
    {cwd:path.dirname(guard)});
  const script=template.replace('python3 -I -B /opt/v-cron-report/guard.py',
    'HOME='+home+' python3 -I -B '+guard);
  assert(script.includes(home) && !script.includes('/opt/v-cron-report'));
  const result=await evaluate({jobId,agentId:'test',script,state:null,toolsAllow:['exec','process','read','write','message'],
    scheduledToolPolicy:{version:1,mode:'trusted'}});
  console.log(output,result.kind,result.fire,result.code);
  if(expected===null) {
    assert.equal(result.kind,'error');
    assert.match(result.error,/Daily report delivery needs review/);
  }
  else assert.deepEqual(result,{kind:'evaluated',fire:expected});
}
execFileSync('python3',['-B','scripts/v-cron-report/test_guard.py'],{stdio:'inherit'});

import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,randomUUID,verify} from 'node:crypto';
import {mkdtempSync,writeFileSync,rmSync,chmodSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {personalRequests} from '../lib/personal-request.mjs';
import {createPokiWorker} from '../lib/worker.mjs';

test('only private, owned request keys produce a task- and session-bound proof', t => {
  assert.equal(personalRequests(),null);
  const dir=mkdtempSync(join(tmpdir(),'owner-request-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'authority');
  const {privateKey, publicKey}=generateKeyPairSync('ed25519');
  writeFileSync(file,privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});
  const issue=personalRequests(file);
  const task='打开系统计算器，计算 263 × 37。', session=randomUUID();
  const issue1=issue(session,task);
  const valid=(s,v)=>verify(null,Buffer.from(['poki.personal-v.1',s,issue1.at,issue1.id,v].join('\n')),publicKey,Buffer.from(issue1.signature,'base64'));
  assert.equal(valid(session,task), true);
  assert.equal(valid(randomUUID(),task), false);
  assert.equal(valid(session,task+'x'), false);
  assert.notEqual(issue(session,task).id,issue1.id);
  assert.throws(()=>issue('',task)); assert.throws(()=>issue(session,''));
  symlinkSync(file,join(dir,'link')); assert.throws(()=>personalRequests(join(dir,'link')));
  chmodSync(file,0o644);assert.throws(()=>personalRequests(file));
});

test('the owner is warned if the phone cannot confirm that it re-locked',async()=>{
  for(const [lock, expect] of [['relocked','done'],['unconfirmed','not_done']]){
    const relay={connected:()=>true,async callTool(){return {content:[{type:'text',text:'result: done: ok\nanswer (field): 1872\npersonal-v-lock: '+lock}]}}};
    const output=await createPokiWorker({relay,label:'example'}).run('task',{task:'计算'});
    assert.equal(output.status,expect);
    assert.match(output.message??output.result,/1872/);
    if(lock==='unconfirmed')assert.match(output.message,/重新锁屏/);
  }
});

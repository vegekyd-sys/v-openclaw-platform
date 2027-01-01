import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {basename} from 'node:path';
const repo=new URL('../',import.meta.url);
const read=name=>readFileSync(new URL(name,repo));
const files=JSON.parse(read('lab/voice-x-admission.plan.json')).files;
const verified=new Map([
  ['tools-invoke-shared-CjpflNGO.js','91e2065485ceba943b24a7e907053242db395cad23de9ea31a7d6b44ad01d3dd'],
  ['bash-process-registry-BIq3VUFD.js','85394a79ace0ecd40aac2513fc61441f4de05579bd9800460d31190e83b9eb5f'],
  ['tool-resolution-Con11qMn.js','5dc77d0ff784aef5933a98bb7d79b6e8e7b3b5a80f9d76d1201c8543ceeae7ed'],
]);
test('shared rollout uses only the three chunks exercised by the isolated Gateway',()=>{
  assert.deepEqual(files,JSON.parse(read('lab/candidate/voice-x-admission.fixed.plan.json')).files);
  assert.equal(files.length,verified.size);
  assert.equal(new Set(files.map(row=>row.target)).size,verified.size);
  for (const {source,target,before} of files) {
    const name=basename(target);
    assert.equal(target,'openclaw/dist/'+name);
    assert.equal(source,'lab/release-files/voice-x-admission/'+name);
    assert.match(before,/^[0-9a-f]{64}$/u);
    assert.equal(createHash('sha256').update(read(source)).digest('hex'),verified.get(name));
    execFileSync(process.execPath,['--check',source],{cwd:repo});
  }
});

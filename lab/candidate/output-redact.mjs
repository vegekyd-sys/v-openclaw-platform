import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { patch, name, hash, before } from '../patch-output-redact.mjs';

const dist = path.join(process.env.VLAB_CANDIDATE_RUNTIME,'openclaw/dist');
const file = path.join(dist,name);
const source = fs.readFileSync(file,'utf8');
assert.equal(hash(source),before);
const updated = patch(source);
assert.equal(hash(updated),"27cbddcc699ecd69bf30932e7de1ae29152911f1335f633006c3111001900383");
function filter(s) {
  const inv = s.match(/const FORM_BODY_KEY_INVISIBLE_CHARS = String.raw`([^`]+)`/)[1];
  const forms = s.slice(s.indexOf('const DEFAULT_REDACT_PREFILTER_SOURCES'),s.indexOf('const DEFAULT_REDACT_PREFILTER_RE')).split('\n').filter(x=>x.includes('String.raw')).slice(-2);
  return new RegExp(forms.map(x=>x.split('`')[1].replaceAll('${FORM_BODY_KEY_INVISIBLE_CHARS}',inv)).join('|'),'iu');
}
const a=filter(source),b=filter(updated);
let seed=1357;
const random=n=> (seed=(Math.imul(seed,1664525)+1013904223)>>>0)%n;
const chars=Array.from("Xy_-.0A+%f1? =&\r\n\t\u200b\u3164\u{E0001}Kſ汉");
for(let i=0;i<20000;i++){
 const str=Array.from({length:random(60)},()=>chars[random(chars.length)]).join('')+'=';
 assert.equal(b.test(str),a.test(str));
}
for(const s of ['a%41=', 'x+z=', 'a\nb=', 'a+\u200bc+=','a+b-=','%23%41=','++=','x===','%0=','+\n=']) assert.equal(b.test(s),a.test(s));
const moduleName='session-accessor.sqlite-transcript-store-DV0WFe1a.js';
const {c:old}=await import(path.join(dist,moduleName));
const modifiedFile=path.join(dist,'output-redact-candidate.js');
fs.writeFileSync(modifiedFile,updated,{flag:'wx'});
const target=path.join(dist,moduleName);
const alt=path.join(dist,'output-store-candidate.js');
const original=fs.readFileSync(target,'utf8');
assert(original.includes(name));
fs.writeFileSync(alt,original.replaceAll(name,'output-redact-candidate.js'),{flag:'wx'});
const {c:fast}=await import(alt);
function fixture(s) {return {role:'toolResult',toolName:'exec',content:[{type:'text',text:s.slice(0,10000)}],details:{aggregated:s}}}
const marker='demo'+'VALUE'.repeat(5);
for (const k of ['password','access_token','api_key','to%6ben','to+ken','to\u200bken','plain']) {
 const m=fixture(k+'='+marker);
 const r=fast(structuredClone(m),{});
 assert.deepEqual(r,old(structuredClone(m),{}));
 if(['password','access_token','api_key'].includes(k)) assert(!r.details.aggregated.includes(marker));
}
const make=n=>Array.from({length:n},(_,i)=>'x'+(10000+i)+'-xx-xxxxx.jpg').join('\n');
function bench(fn,n){
 const msg=fixture(make(n)), start=performance.now();
 assert.deepEqual(fn(msg,{}),msg);
 return Math.round((performance.now()-start)*10)/10
}
const oldMs=bench(old,10000), newMs=bench(fast,10000);
console.log(JSON.stringify({oldMs,newMs,ratio:oldMs/newMs,after:hash(updated),differential:20000}));
assert(newMs<oldMs/5);
assert(newMs<500);
const tail=fixture(make(10000)+'\npassword='+marker);
assert(!fast(tail,{}).details.aggregated.includes(marker));

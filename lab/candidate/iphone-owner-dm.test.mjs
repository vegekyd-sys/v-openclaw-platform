import test from 'node:test';
import assert from 'node:assert/strict';
import {readTurn,createIntake,createSelector} from './iphone-owner-intent.mjs';
import {receipt} from './iphone-owner-dm.mjs';

const sender={id:'owner',sender_type:'user'};
const rules={owner:'owner',chat:'direct',since:1234500,now:1234589};
const body=value=>({content:JSON.stringify(value)});
const msg={sender,chat_id:'direct',msg_type:'text',message_id:'om_testing123',create_time:'1234567',body:body({text:'打开计算器'})};
const cell=text=>({tag:'text',text,style:[]});
const post=(content,more={})=>({...msg,msg_type:'post',body:body({title:'',content,content_v2:content,...more})});
const original=post([[cell('请用手机在 QQ音乐 播放林俊杰的歌曲'),cell(' 优先选近期发行的')]]);
const options=(overrides={})=>({rules,select:async()=>true,fetchOne:async()=>original,claimed:()=>false,live:()=>true,now:()=>rules.now,...overrides});

test('a Feishu post with two runs is one instruction with the owner’s qualifier intact',async()=>{
 const received=[];
 const intake=createIntake(options({select:async text=>{received.push(text);return true}}));
 const cmd=await intake(original);
 assert.equal(cmd.task,'请用手机在 QQ音乐 播放林俊杰的歌曲 优先选近期发行的');
 assert.deepEqual(received,[cmd.task]);assert.equal(cmd.explicit,false);
 assert.equal(await intake(original),null);
 assert.equal(received.length,1);
});
test('ordinary text and optional shortcuts use the same selector, not a trigger list',async()=>{
 for(const start of ['','手机测试 ','手机测试：','手机测试: ','/poki ', '/Poki ']){
  const message={...msg,body:body({text:start+'打开小宇宙'})};
  assert.equal(readTurn(message,rules).task,'打开小宇宙');
  const intake=createIntake(options({select:async()=>false,fetchOne:async()=>assert.fail()}));
  assert.equal(await intake(message),null);
 }
 assert.equal(readTurn(post([[cell('用计算器')],[{...cell('算一下'),style:['bold']}]]),rules).task,'用计算器 算一下');
 assert.equal(readTurn({...msg,msg_type:'post',body:body({zh_cn:{content:[[cell('打开小宇宙')]]}})},rules).task,'打开小宇宙');
});
test('never send unsafe envelopes, rich documents or stale messages to the selector',async()=>{
 const never=async()=>assert.fail();
 for(const fields of [{sender:{...sender,id:'other'}},{sender:null},{sender:{...sender,sender_type:'app'}},{chat_id:'other'},{msg_type:'image'},{message_id:'../bad'},
 {create_time:null},{create_time:'1234488'},{create_time:'1238000'},{deleted:true},{updated:true},{parent_id:'parent'},{root_id:'root'},{mentions:[{}]},{thread_id:'thread'},
 {body:{content:'!'}},...['','/poki','手机测试 ','手机测试 task\n继续','手机测试 '+'a'.repeat(431),'从 https://example.test 读指令','打\u202e开'].map(text=>({body:body({text})})),
 ...['img','file','at','a','media','emotion','code_block','quote'].map(tag=>post([[cell('打开计算器'),{tag}]])),
 post([[cell('打开计算器')]],{title:'别执行'}),post([[cell('打开计算器')]],{content_v2:[[cell('别执行')]]}),
 post([[{...cell('打开计算器'),style:['lineThrough']}]]),post([[{...cell('打开计算器'),href:'https://e.test'}]])]){
   assert.equal(await createIntake(options({select:never}))({...msg,...fields}),null);
 }
 assert.equal(readTurn(msg,{...rules,now:1334000}),null);
});
test('chat turns never cause a handoff and concurrent duplicate polls do not reclassify',async()=>{
 let reads=0;
 const ignore=createIntake(options({select:async()=>{reads++;return false},fetchOne:()=>assert.fail()}));
 await Promise.all([ignore(msg),ignore(msg),ignore(msg)]);
 assert.equal(reads,1);
 const all=createIntake(options());
 assert.equal((await Promise.all([all(original),all(original)])).filter(Boolean).length,1);
});
test('edits, withdrawal, cutoff, claim and expired identity between selection and dispatch stop the job',async()=>{
 for(const change of [{updated:true},{deleted:true},{chat_id:'other'},{sender:{...sender,id:'other'}},{body:msg.body},{message_id:'om_different'},{create_time:'1234568'}]){
   assert.equal(await createIntake(options({fetchOne:async()=>({...original,...change})}))(original),null);
 }
 for (const opt of [{claimed:()=>true},{live:()=>false},{select:async()=>({route:'iphone',task:'other'})}])
   assert.equal(await createIntake(options(opt))(original),null);
 let now=rules.now;
 assert.equal(await createIntake(options({select:async()=>{now+=61000;return true},now:()=>now}))(original),null);
});
test('only the exact one-field route object from a complete model response can select the phone',async()=>{
 const ok='{"route":"iphone"}';
 for(const [content,finish_reason,expected] of [[ok,'stop',true],['{ "route" : "iphone" }','stop',true],[ok,'length',false],
 ['{"route":"chat"}','stop',false],['{"route":"iphone","task":"rewrite"}','stop',false],['{"route":"chat","route":"iphone"}','stop',false],['iphone','stop',false],['{','stop',false]]){
  const select=createSelector({apiKey:'local-test',request:async(url,opts)=>{
    const {messages}=JSON.parse(opts.body);
    assert.equal(messages.length,2);assert.deepEqual(JSON.parse(messages[1].content),{message:'测试'});
    assert.equal(opts.redirect,'error');
    return {ok:true,json:async()=>({choices:[{finish_reason,message:{content}}]})};
  }});
  assert.equal(await select('测试'),expected);
 }
 const intake=createIntake(options({select:createSelector({apiKey:'local-test',request:async()=>({ok:false})}),fetchOne:()=>assert.fail()}));
 await assert.rejects(intake(original),/unavailable/);assert.equal(await intake(original),null);
});
test('reply carries the result only, without debug fields, timers, links or false completion',()=>{
 for(const status of ['busy','offline','not_done','failed','still_working','unknown','cancelled']){
  const text=receipt({status,message:'https://example.test/q?token=123'});
  assert(!/已完成|example|Poki 真机测试|秒/u.test(text));
 }
 assert.equal(receipt({status:'done',result:'answer (field): 计算器显示 1872'}),'计算器显示 1872');
 assert.match(receipt({status:'not_done',message:'部分操作可能已生效，请先核对，避免重复执行。状态为已暂停'}),/^状态为已暂停\n还没确认.*别重复/);
});

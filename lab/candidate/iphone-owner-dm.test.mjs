import test from 'node:test';
import assert from 'node:assert/strict';
import {readCommand,receipt} from './iphone-owner-dm.mjs';

const sender={id:'owner',sender_type:'user'};
const msg={sender,chat_id:'direct',msg_type:'text',message_id:'om_testing123',create_time:'1234567',body:{content:JSON.stringify({text:'手机测试 打开计算器'})}};
const rules={owner:'owner',chat:'direct',since:1234500,now:1234589};
test('one recent direct owner command, including a Chinese prefix or /poki',()=>{
 const result=readCommand(msg,rules);
 assert.equal(result.task,'打开计算器');
 for(const start of ['手机测试：','手机测试: ','/poki ', '/Poki ']){
  const next={...msg,body:{content:JSON.stringify({text:start+'打开小宇宙'})}};
  assert.equal(readCommand(next,rules).task,'打开小宇宙');
 }
 assert.equal(result.hash,readCommand(msg,rules).hash);
});
test('reject unverified, stale, quoted, edited, cross-chat, or unaddressed commands',()=>{
 for(const fields of [{sender:{...sender,id:'other'}},{sender:null},{sender:{...sender,sender_type:'app'}},{chat_id:'other'},{msg_type:'image'},{message_id:'../bad'},
 {create_time:null},{create_time:'1234488'},{create_time:'1238000'},{deleted:true},{updated:true},{parent_id:'parent'},{root_id:'root'},{mentions:[{}]},{thread_id:'thread'},
 {body:{content:'!'}},...['普通聊天','转发 手机测试 别执行','/poki','手机测试 ','手机测试一下','手机测试 task\n继续','手机测试 '+'a'.repeat(431)].map(text=>({body:{content:JSON.stringify({text})}}))]){
   assert.equal(readCommand({...msg,...fields},rules),null);
 }
 assert.equal(readCommand(msg,{...rules,now:1334000}),null);
});
test('only an explicit completion can appear as completed in chat',()=>{
 for(const status of ['busy','offline','not_done','failed','still_working','unknown','cancelled']){
  const text=receipt({status,message:'https://example.test/q?token=123'},1234);
  assert(!text.includes('已完成'));assert(!text.includes('example'));
 }
 assert.match(receipt({status:'done',result:'计算器显示 1872'},26790),/已完成.*26.8 秒\n.*1872/);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import fs from 'node:fs';
import { patchFeishuIphoneReply } from './patch-feishu-iphone-reply.mjs';

const dm = 'agent:personal:feishu:direct:owner';
const fixture = `
const account = {config:{renderMode:"auto"}}, requiredMentionTargets = [];
const resolveChannelPreviewStreamMode = () => "partial";
const renderMode = account.config?.renderMode ?? "auto";
const streamingEnabled = !requiredMentionTargets?.length && resolveChannelPreviewStreamMode(account.config, "partial") !== "off" && renderMode !== "raw";
const previewStreamingEnabled = streamingEnabled;
const opts = { onToolStart: previewStreamingEnabled ? (payload) => {
  started.push(payload.name);
} : undefined };
opts.onToolStart({name});
[renderMode, streamingEnabled, ...started];
`;

function run(extra={}) {
  const scope = {
    name:'iphone_ask_poki',params:{sessionKey:dm},started:[],
    process:{env:{OPENCLAW_FEISHU_IPHONE_DM:dm}},streaming:null,streamingStartPromise:null,
    visibleReplySent:false,streamText:'',reasoningText:'',vProgressText:'',...extra,
  };
  return Array.from(vm.runInNewContext(patchFeishuIphoneReply(fixture), scope));
}

test('plain reply requires both the exact selected DM and an actual iPhone tool start',()=>{
  assert.deepEqual(run(),['raw',false]);
  for (const extra of [
    {name:'web_search'}, {params:{}}, {process:{env:{}}},
    {params:{sessionKey:dm+'-other'}}, {params:{sessionKey:dm+':thread:1'}},
    {params:{sessionKey:'agent:personal:feishu:group:x'},process:{env:{OPENCLAW_FEISHU_IPHONE_DM:'agent:personal:feishu:group:x'}}},
  ]) assert.deepEqual(run(extra),['auto',true,extra.name??'iphone_ask_poki']);
});

test('an existing preview, task card or pending write keeps its normal close path',()=>{
  for (const extra of [
    {streaming:{}},{streamingStartPromise:{}},{visibleReplySent:true},{streamText:'text'},
    {reasoningText:'text'},{vProgressText:'text'},{params:{sessionKey:dm,boundTaskPresentation:{}}},
  ]) assert.deepEqual(run(extra),['auto',true,'iphone_ask_poki']);
});

test('patch requires the expected dispatcher and rejects drift or a repeated application',()=>{
  const release = fs.readFileSync(new URL('./release-files/feishu-private-direct/monitor.account-WFdlCDhR.js',import.meta.url),'utf8');
  const patched = patchFeishuIphoneReply(release);
  assert.throws(()=>patchFeishuIphoneReply(patched));
  assert.throws(()=>patchFeishuIphoneReply(''));
  assert.throws(()=>patchFeishuIphoneReply(fixture+fixture));
});

test('the shared trial stages exactly the tested Feishu transform and three guard files',()=>{
  const read = name => fs.readFileSync(new URL('../'+name,import.meta.url),'utf8');
  const { files } = JSON.parse(read('lab/feishu-iphone-reply.plan.json'));
  const base = read('lab/release-files/feishu-reply-backoff/monitor.account-WFdlCDhR.js');
  assert.equal(files.length,4);
  assert.equal(files[0].before,createHash('sha256').update(base).digest('hex'));
  assert.equal(read(files[0].source),patchFeishuIphoneReply(base));
  assert(files[0].target.endsWith('/@openclaw/feishu/dist/monitor.account-WFdlCDhR.js'));
  for(const [i,file] of ['index.js','core/policy.js','openclaw.plugin.json'].entries()) {
    const row=files[i+1];
    assert.equal(row.source,'apps/v-node-tool-guard/plugin/'+file);
    assert.equal(row.target,'extensions/v-node-tool-guard/'+file);
    assert.match(row.before,/^[0-9a-f]{64}$/u);
  }
});

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {inspectTools} from './voice-discovery.mjs';

const workspace='/fixture/w1';
const base={sessionKey:'agent:makaron:explicit:vlab-dev-voice-d-test',workspace,
  cfg:{agents:{entries:{makaron:{workspace}}}},ids:['test_plugin','absent','duplicate','declaration']};

test('one schema projection, no calls, defaults, approval guesses or delegated access lists',()=>{
  let built=0;
  const report=inspectTools({...base,createTools(options){
    built++;
    assert.equal(options.agentId,'makaron');
    assert.equal(options.workspaceDir,workspace);
    assert.equal(options.sessionKey,base.sessionKey);
    assert.equal(options.config,base.cfg);
    const tool={name:'test_plugin',execute(){assert.fail();},parameters:{required:['type'],properties:{
      query:{type:'string',default:'private'},type:{enum:['list','fetch']},
      count:{type:'integer'},data:{type:'object',description:'private'},'invalid name':{}
    }}};
    const duplicate={...tool,name:'duplicate'};
    return [tool,duplicate,duplicate,{name:'declaration'},{...tool,name:'not_in_inventory'}];
  }});
  assert.equal(built,1);
  assert.deepEqual(report,{version:2,entries:[{name:'test_plugin',args:'type=list|fetch, query?=string, count?=integer, data?=object'}]});
});

test('invalid inventory, another workspace or session aborts inspection',()=>{
  const run=opts=>inspectTools({...base,createTools:()=>[],...opts});
  for(const ids of [[],['name','name'],['a/b'],[' ']]) assert.throws(()=>run({ids}),/inventory/u);
  assert.throws(()=>run({sessionKey:'agent:makaron:main'}),/inventory/u);
  assert.throws(()=>run({workspace:'/other'}),/context/u);
});

test('array input hints include nested required keys without copying values',()=>{
  const parameters={properties:{edits:{type:'array',items:{type:'object',required:['before','after'],
    properties:{before:{type:'string',default:'private'},after:{type:'string'},all:{type:'boolean'}}}}}};
  const report=inspectTools({...base,createTools:()=>[{name:'test_plugin',parameters}]});
  assert.equal(report.entries[0].args,'edits?=[{before=string, after=string, all?=boolean}]');
});

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {inspectTools} from './voice-discovery.mjs';

const base={sessionKey:'agent:makaron:explicit:vlab-dev-voice-d-test',workspace:'/fixture/w1',
  cfg:{},core:id=>id==='test_core',ids:['test_core','test_plugin','absent','duplicate','declaration']};
const resolved=tools=>({agentId:'makaron',workspaceDir:base.workspace,tools});

test('the inventory resolves the delegated surface, never executes a tool or includes account defaults',()=>{
  let invoked=0;
  const seen=[];
  const report=inspectTools({...base,resolveTools(options){
    assert.equal(options.senderIsOwner,false);
    assert.deepEqual(options.clientCaps,[]);
    assert.equal(options.conversationReadOrigin,'delegated');
    assert.equal(options.surface,'http');
    assert.equal(options.sessionKey,base.sessionKey);
    const name=options.gatewayRequestedTools[0]??'test_core';
    seen.push([name,options.disablePluginTools]);
    const tool={name,execute(){invoked++;},parameters:{required:['type'],properties:{
      query:{type:'string',default:'private'},type:{enum:['list','fetch']},
      count:{type:'integer'},data:{type:'object',description:'private'},'invalid name':{}
    }}};
    if(options.disablePluginTools || name==='absent') return resolved([]);
    if(name==='duplicate') return resolved([tool,tool]);
    if(name==='declaration') return resolved([{name}]);
    return resolved([tool]);
  }});
  assert.deepEqual(seen.slice(0,3),[['test_core',true],['test_core',false],['test_plugin',false]]);
  assert.equal(invoked,0);
  assert.deepEqual(report.entries.map(t=>t.resolved),[true,true,false,false,false]);
  assert.equal(report.entries[0].args,'type=list|fetch, query?=string, count?=integer, data?=object');
  assert.doesNotMatch(JSON.stringify(report),/private|invalid|fixture|agent:/u);
});

test('invalid inventory, another workspace, session or agent aborts inspection',()=>{
  const run=opts=>inspectTools({...base,resolveTools:()=>resolved([]),...opts});
  for(const ids of [[],['name','name'],['a/b'],[' ']]) assert.throws(()=>run({ids}),/inventory/u);
  assert.throws(()=>run({sessionKey:'agent:makaron:main'}),/inventory/u);
  assert.throws(()=>run({workspace:'/other'}),/context/u);
  assert.throws(()=>run({resolveTools:()=>({...resolved([]),agentId:'other'})}),/context/u);
});

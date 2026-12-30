import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,realpath,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {intents} from './intents.mjs';
import {permitted,programs,launch,mounts} from './programs.mjs';
import {projectOutput} from './artifacts.mjs';
import {verifiedLauncher} from './vlab-receipts.mjs';
import {ownerCommandServer,peer} from './vlab-commands.mjs';
import {livePermission} from './worker.mjs';

const testDir=async t=>{
  const root=await mkdtemp(join(tmpdir(),'vd-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  return realpath(root);
};
const signal=()=>AbortSignal.timeout(5000);
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
const content='A report\n![Chart](image:Chart)';

test('a new installed CLI subcommand works without a rule or shell, and reads only its own files',async t=>{
  const root=await testDir(t);
  const entry=join(root,'print.mjs');
  await writeFile(entry,[
    'import {readFileSync} from "node:fs";',
    'let blocked=false;try{readFileSync("/etc/hosts")}catch(e){blocked=e.code==="ERR_ACCESS_DENIED";}',
    'console.log(JSON.stringify([process.argv.slice(2),blocked,!process.env.CREDENTIALS_DIRECTORY]))'
  ].join('\n'));
  const args=['new-tool','emerge','draw','--future-option','value with $expansion; & pipe'];
  const bindings=[{program:'/usr/bin/new-tool',entry,root,usage:'print'}];
  const devices=await mounts(bindings);
  await assert.rejects(mounts([...bindings,...bindings]));
  await assert.rejects(mounts([{...bindings[0],rules:[]}]));
  const cli=programs({devices,state:root,admit:async()=>true,run:launch});
  const first=await cli({argv:args,scope:randomUUID()},signal());
  assert.equal(first.ok,true);
  assert.deepEqual(JSON.parse(first.result),[args.slice(1),true,true]);
  for (const arg of ['--account','--host=localhost','--config','--token','~/input','../p','file:///a','/etc/hosts','--out=/etc/a','@/etc/hosts','--env'])
    assert.equal(permitted([...args,arg]),false,arg);
});

test('a withdrawn exec or device grant is rechecked at dispatch, independent of a warm directory',async t=>{
  let enabled=true,tool=true,launches=0;
  const session='example';
  const admit=livePermission({async request(name,params){
    if(name==='tools.effective') {
      assert.equal(params.sessionKey,session);
      return {agentId:'makaron',groups:[{tools:(tool?['exec','process']:['exec']).map(id=>({id,source:'core'}))}]};
    }
    return {agentId:'makaron',skills:[{name:'layout',eligible:enabled,modelVisible:true}]};
  }},session);
  const execute=programs({devices:new Map([['printer',{usage:'print',skills:['layout']}]]),
    state:await testDir(t),admit,run:async()=>{launches++;return {ok:true,output:'help'};}});
  const request=()=>execute({argv:['printer','--help'],scope:randomUUID()},signal());
  assert.equal((await execute({})).programs.length,1);
  assert.equal((await request()).ok,true);
  enabled=false;assert.equal((await request()).status,'denied');
  enabled=true;tool=false;assert.equal((await request()).status,'denied');
  assert.equal(launches,1);
});

test('one confirmed operation survives rewritten arguments, concurrent calls and process replacement',async t=>{
  const state=await testDir(t),scope=randomUUID();
  let count=0;
  const create=()=>programs({devices:new Map([['render',{}]]),state,admit:async()=>true,
    run:async()=>({ok:true,output:'receipt '+ ++count})});
  const submit=(cli,text,key=scope)=>cli({scope:key,argv:['render','draft','build','--title',text]},signal());
  const worker=create();
  const [one,two]=await Promise.all([submit(worker,'one'),submit(worker,'two')]);
  assert.equal(one.result,two.result);assert.equal(two.reused,true);
  assert.equal((await submit(create(),'three')).result,one.result);
  assert.equal(count,1);
  await submit(worker,'four',randomUUID());
  assert.equal(count,2);
  const once=intents(state);
  const lost=await once(scope,'lost',()=>{throw Error();});
  assert.equal(lost.status,'unknown');
  assert.equal((await intents(state)(scope,'lost',()=>assert.fail())).status,'unknown');
  await once(scope,'safe',()=>({submission:'not-submitted'}));
  assert.equal((await once(scope,'safe',()=>({ok:true}))).ok,true);
});

test('an output URL becomes a content-bound asset, never a signed link or a path in the model',async t=>{
  const dir=await testDir(t);
  const url='https://example.com/object.png?opaque=private';
  const r=await projectOutput({dir,output:'Ready '+url,argv:[],fetch:async u=>{assert.equal(u,url);return png;}});
  assert.doesNotMatch(JSON.stringify(r),/https|opaque|private/);
  assert.deepEqual(await readFile(join(dir,r.artifacts[0].id)),png);
  const wrong=await projectOutput({dir,output:'Ready '+url,argv:[],fetch:async()=>Buffer.from('<html>')});
  assert.equal(wrong.incomplete,true);assert.equal(wrong.artifacts,undefined);
  const echo=await projectOutput({dir,output:'Ready '+url,argv:[url],fetch:()=>assert.fail()});
  assert.equal(echo.artifacts,undefined);
});

const publish=body=>({argv:['publisher','publish','--title','Report','--input',body]});
async function setup(t) {
  const root=await mkdtemp(join(tmpdir(),'vp-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const program=join(root,'publisher'),socket=join(root,'x.sock');
  await writeFile(program,'',{mode:0o700});
  const p={program,usage:'Make a report',rules:[{
    prefix:['publish'],flags:{'--title':'text','--input':'illustrated'},required:['--title','--input'],fixed:{'--as':'test'},
    write:true,identity:'test',returns:['link'],requiredReturns:['link'],
    verify:{domain:'example.org',prefix:'/report/',url:'link',id:'id',read:['inspect','$id'],content:'body',title:'--title',titlePath:'title'}
  }]};
  const state={admitted:true,read:true,received:[],reads:0,lookups:0};
  const launcher=verifiedLauncher({dir:root,admit:async b=>b===p && state.admitted,
    async execute(args,_,input,cwd){
      if (args[0]==='inspect') {
        state.reads++;
        assert.deepEqual(args,['inspect','fresh']);
        return {ok:true,raw:{identity:'test',id:'fresh',title:'Report',body:'<p>A report</p>'+(state.read?'<img src="resource_123"/>':'')}};
      }
      state.received.push(input);
      assert.equal(input,'A report\n![Chart](@./asset-1.png)');
      assert.deepEqual(await readFile(join(cwd,'asset-1.png')),png);
      return {ok:true,raw:{identity:'test',link:'https://example.org/report/fresh',id:'fresh',unrelated:'hidden'}};
    }});
  const server=await ownerCommandServer(p,launcher);
  await new Promise((done,fail)=>server.once('error',fail).listen(socket,done));
  t.after(()=>server.close());
  const scope=randomUUID();
  const run=(body,files=[])=>peer(socket,{...body,scope,attachments:files},signal());
  return {run,state,root,p,launcher};
}
test('a peer accepts only its own identity, files, and write grant, even after a lost response',async t=>{
  const {run,state,root}=await setup(t);
  const request=publish(content);
  assert.deepEqual((await run(request)).attachments,['image:Chart']);
  assert.equal(state.received.length,0);
  const files=[png.toString('base64')];
  const first=await run(request,files);
  assert.equal(first.ok,true);
  assert.equal(first.proof.pictures,1);
  const retry=await run(publish('Changed '+content),files);
  assert.equal(retry.reused,true);
  assert.deepEqual(retry.result,first.result);
  assert.equal((await run({argv:[...request.argv,'--as','admin']},files)).ok,false);
  assert.equal((await run({argv:['publisher','inspect','older']})).ok,false);
  assert.equal((await run(request,['bad'])).ok,false);
  assert.deepEqual([state.received.length,state.reads],[1,1]);
  assert.equal((await readdir(root)).some(n=>n.startsWith('input-')),false);
  assert.doesNotMatch(JSON.stringify(first),/iVBOR|resource_123|Chart|hidden|@\.\/asset/);
});
test('a partial peer readback still occupies the original write',async t=>{
  const {run,state}=await setup(t);
  state.read=false;
  for (let i=0;i<2;i++) assert.equal((await run(publish(content),[png.toString('base64')])).status,'partial');
  assert.equal(state.received.length,1);
});
test('only the returned identifier can be verified, with a durable intent scoped to this call',async t=>{
  const {state,p,launcher}=await setup(t);
  const go=id=>launcher(p,{args:['publish','--title','Report'],body:content,files:[png.toString('base64')]},signal(),false,p.rules[0],id);
  await Promise.all([go('a'),go('a')]);
  await go('a');
  assert.equal(state.received.length,1);
  state.admitted=false;
  assert.equal((await go('a')).ok,false);
  state.admitted=true;
  await go('b');
  assert.equal(state.received.length,2);
});

test('an optional canvas presentation never filters another operation of the same device',async t=>{
  let count=0;
  const execute=programs({state:await testDir(t),devices:new Map([['printer',{}]]),
    fast:{name:'printer',canDisplay:argv=>argv[1]==='picture'},
    admit:async()=>true,run:async()=>{count++;return {ok:true,output:'ok'};}});
  const run=key=>execute({scope:randomUUID(),argv:['printer',key]},signal());
  assert.equal((await run('picture')).presentation,'canvas');
  assert.equal(count,0);
  assert.equal((await run('new-operation')).result,'ok');
  assert.equal(count,1);
});

test('only the paired user can receive a project export, with one receipt across retries',async t=>{
  const {root,p}=await setup(t);
  const {mkdir,symlink,link}=await import('node:fs/promises');
  const socket=join(root,'self.sock'), scope=randomUUID();
  const delivery={prefix:['im','send'],skill:'messages'};
  const file=join(root,'work','demo.htm');
  await mkdir(join(root,'work'));
  await writeFile(file,'<h1>Hi</h1>');
  await symlink(file,join(root,'work','alias.html'));
  let eligible=true,connected=true,mode='success',calls=0;
  const owner={...p,delivery};
  const runner=verifiedLauncher({dir:root,admit:async b=>b===owner && connected,
    account:async()=>'ou_pinnedaccount',
    async execute(args,_,input,cwd){
      calls++;
      assert.deepEqual(args.slice(0,6),['im','send','--as','user','--user-id','ou_pinnedaccount']);
      assert.equal(args[8],'--idempotency-key');
      assert.match(args[9],/^[a-f0-9]{48}$/u);
      if (args[6]==='--file') {
        assert.equal(args[7],'./demo.htm');
        assert.equal(await readFile(join(cwd,args[7]),'utf8'),'<h1>Hi</h1>');
      } else assert.deepEqual(args.slice(6,8),['--text','hello']);
      return {ok:true,raw:{ok:true,identity:'user',dry_run:mode==='dry',data:{message_id:'om_confirmed'}}};
    }});
  const server=ownerCommandServer(owner,runner);
  await new Promise((done,fail)=>server.once('error',fail).listen(socket,done));
  t.after(()=>server.close());
  const device={socket,delivery,skills:['write','messages']};
  const execute=programs({devices:new Map([['publisher',device]]),state:root,projectRoot:root,
    admit:async(_,binding)=>eligible && binding.skills.join()==='messages'});
  const send=(path,who='self',key=scope,extra=[])=>execute({
    argv:['publisher','im','send','--user-id',who,...(path?['--file',path]:['--text','hello']),...extra],scope:key},signal());
  for (const path of ['/etc/passwd','work/../outside.txt','work/alias.html','work/.env','https://example.com/doc.txt','work/none.txt'])
    assert.equal((await send(path)).submission,'not-submitted');
  await link(file,join(root,'hard'));
  assert.equal((await send('work/demo.htm')).submission,'not-submitted');
  await rm(join(root,'hard'));
  assert.equal((await send(null,'other')).ok,false);
  assert.equal((await send(null,'self',scope,['--chat-id','other'])).ok,false);
  assert.equal((await peer(socket,{scope,argv:['publisher','im','send','--user-id','self','--text','hi']},signal())).ok,false);
  assert.equal((await peer(socket,{scope,delivery:true,argv:['publisher','im','send','--user-id','other','--text','hi']},signal())).ok,false);
  eligible=false;assert.equal((await send('work/demo.htm')).status,'denied');
  eligible=true;connected=false;assert.equal((await send(null)).status,'offline');
  connected=true;assert.equal(calls,0);
  const [a,b]=await Promise.all([send('work/demo.htm'),send('/workspace/work/demo.htm')]);
  assert.equal(a.ok,true);assert.equal(b.ok,true);assert.equal(calls,1);
  assert.equal(a.proof.message,true);
  assert.equal(a.result.kind,'file');
  assert.doesNotMatch(JSON.stringify(a),/ou_|om_|demo|<h1>/u);
  assert.equal((await send(null,'self',randomUUID())).result.kind,'text');
  const other=randomUUID();mode='dry';
  assert.equal((await send(null,'self',other)).status,'unknown');
  assert.equal((await send(null,'self',other)).reused,true);
  assert.equal(calls,3);
  assert.equal((await readdir(root)).some(n=>n.startsWith('out-')),false);
});

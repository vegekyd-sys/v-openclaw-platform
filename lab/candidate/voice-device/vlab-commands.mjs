// A peer owns its account permissions and its own receipt journal. No local program uses this adapter.
import {createServer,request} from 'node:http';
import {matches,invalidDelivery} from './delivery.mjs';
import {basename} from 'node:path';
import {summary} from './text.mjs';
import {illustrated,wireLimit} from './vlab-attachments.mjs';
const bad={ok:false,status:'not-started',error:'命令未提交。照本次目录里的 argv 用法调用，不能改账号、指定文件或另开终端。'};
const unknown={ok:false,status:'unknown',error:'没有取得可核验的回执，不能当作已完成或重新提交。'};
const denied={ok:false,status:'denied',error:'服务拒绝了本次请求，未确认完成。不能换账号重试。'};
const id=/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,89}$/u;
const text=value=>typeof value==='string' && !!value.trim() && value.length<=12000 && !value.includes('\0');
const data=value=>text(value) && !/^\s*[-@]/u.test(value);
const kinds={
  id:s=>id.test(s),
  number:s=>/^\d{1,5}$/u.test(s),
  text:s=>data(s) && s.length<=160 && !/[\r\n<>]/u.test(s),
  // No file references, arbitrary embeds, callbacks or mentions.
  markdown:s=>text(s) && !/[<>!＠@]|(?:file|data|javascript):/iu.test(s),
  illustrated:s=>text(s) && Boolean(illustrated(s))
};
function parse(rule,argv) {
  const args=[...rule.prefix],values=new Map();
  let body;
  const spec=rule.flags??{},fixed=rule.fixed??{};
  const seen=new Set();
  for (let i=args.length;i<argv.length;i+=2) {
    const flag=argv[i],value=argv[i+1];
    if (seen.has(flag)) return;
    seen.add(flag);
    if (rule.switches?.includes(flag)) { i--;continue; }
    if (!value) return;
    if (Object.hasOwn(fixed,flag)) {
      if (fixed[flag]!==value) return;
      continue;
    }
    if (!Object.hasOwn(spec,flag)) return;
    const type=spec[flag];
    if (!Object.hasOwn(kinds,type) || !kinds[type](value)) return;
    if (type==='markdown' || type==='illustrated') {
      if (body!==undefined) return;
      body=value;values.set(flag,'-');
    } else values.set(flag,value);
  }
  if (rule.required?.some(flag=>!seen.has(flag))) return;
  // The grant defines the order. Spelling out implicit flags or moving
  // options around must not turn a retry into a second write.
  for (const flag of Object.keys(spec)) if (values.has(flag)) args.push(flag,values.get(flag));
  return {args:[...args,...Object.entries(fixed).flat(),...rule.switches??[]],body};
}

function describe(rule) {
  const flags=Object.entries(rule.flags??{}).map(([k,v])=>{
    const option=k+' '+(v==='illustrated'?'Markdown（原图优先 ![说明](https://图片直链)，缺来源可用 ![说明](image:图片关键词)，最多 6 张）':v);
    return rule.required?.includes(k)?option:'['+option+']';
  });
  return [...rule.prefix,...flags,...(rule.switches??[]).map(k=>'['+k+']')].join(' ');
}

// Only the account holder's host knows its grant. Return a typed request
// for attachments before any write. Do not fetch remote files on this host.
export function ownerCommandServer(grant,launch) {
  if (grant.socket || grant.credential || !grant.rules?.length ||
      grant.rules.some(r=>r.handler || !r.write || !r.identity || !r.requiredReturns?.length || !r.verify) ||
      typeof launch!=='function') throw Error('Missing owner grant');
  const name=basename(grant.program);
  const usage=grant.rules.map(describe);
  if (grant.delivery) usage.push([...grant.delivery.prefix,'--user-id self (--text 文本 | --file work/文件名)'].join(' '));
  async function run({argv,scope,attachments=[],data,delivery}) {
    if (!Array.isArray(argv) || argv[0]!==name || !argv.every(text) || JSON.stringify(argv).length>16000 ||
        typeof scope!=='string' || !/^[a-f0-9-]{36}$/u.test(scope) ||
        !Array.isArray(attachments) || attachments.some(f=>typeof f!=='string')) throw Error();
    const args=argv.slice(1);
    if (args.at(-1)==='--help') return {ok:true,result:{usage:grant.usage,syntax:usage}};
    if (matches(grant.delivery?.prefix,args)) {
      if (delivery!==true || attachments.length || !launch.sendSelf) return invalidDelivery;
      return launch.sendSelf(grant,{args,scope,data},AbortSignal.timeout(48000));
    }
    if (delivery!==undefined || data!==undefined) return invalidDelivery;
    const rule=grant.rules.find(r=>r.prefix.every((part,i)=>args[i]===part));
    const payload=rule && parse(rule,args);
    if (!payload) return {...bad,submission:'not-submitted',retryable:true,syntax:usage};
    const refs=payload.body && Object.values(rule.flags??{}).includes('illustrated')?illustrated(payload.body):[];
    if (refs.length && !attachments.length) return {ok:false,attachments:refs,submission:'not-submitted'};
    if (attachments.length!==refs.length) return bad;
    const r=await launch(grant,{...payload,files:attachments},AbortSignal.timeout(48000),false,rule,scope);
    if (r.status==='offline') return {ok:false,status:'offline',submission:'not-submitted'};
    if (r.status==='not-started') return {...bad,submission:'not-submitted',retryable:true};
    if (r.status==='denied') return denied;
    if ((!r.ok && r.status!=='partial') || !r.result || Object.keys(r.result).some(k=>!rule.returns.includes(k)) ||
        !rule.requiredReturns.every(k=>r.result[k]) || !summary(JSON.stringify(r.result))) return unknown;
    const result={result:r.result,...(r.reused && {reused:true,notice:r.notice})};
    if (r.status==='partial') return {ok:false,status:'partial',...result,error:'已有结果，内容未完全核实。不要重建。'};
    if (!r.proof?.verified || !r.proof.text || r.proof.pictures!==r.proof.expected) return unknown;
    return {ok:true,...result,proof:{text:true,pictures:r.proof.pictures}};
  }
  return createServer(async(req,res)=>{
    try {
      if (req.method!=='POST' || req.url!=='/') throw Error();
      let body='';
      for await (const buf of req.setEncoding('utf8')) {
        body+=buf;
        if (body.length>wireLimit) throw Error();
      }
      res.end(JSON.stringify(await run(JSON.parse(body))));
    } catch {res.writeHead(400).end();}
  });
}

export function peer(socketPath,body,signal) {
  const offline={ok:false,status:'offline',submission:'not-submitted',error:'授权设备未连接，未提交。'};
  return new Promise(resolve=>{
    let connected=false;
    const req=request({method:'POST',socketPath,path:'/',agent:false,
      signal:AbortSignal.any([signal,AbortSignal.timeout(52000)])},async res=>{
      try {
        if (res.statusCode!==200) throw Error();
        let data='';
        for await (const buf of res.setEncoding('utf8')) {
          data+=buf;
          if (data.length>20000) throw Error();
        }
        const r=JSON.parse(data);
        resolve(typeof r.ok==='boolean' && summary(data) ? r : unknown);
      } catch {resolve(unknown);}
    });
    req.on('socket',s=>s.once('connect',()=>{connected=true;}));
    req.on('error',()=>resolve(connected?unknown:offline));
    req.end(JSON.stringify(body));
  });
}

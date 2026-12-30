import {execFile} from 'node:child_process';
import {join,basename,dirname,resolve,sep} from 'node:path';
import {access,readFile,mkdtemp,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {matches,selection,snapshot,missingFile,invalidDelivery} from './delivery.mjs';
import {peer} from './vlab-commands.mjs';
import {intents,unknown} from './intents.mjs';
import {projectOutput} from './artifacts.mjs';
import {summary} from './text.mjs';

const denied={ok:false,status:'denied',error:'当前 OpenClaw 会话或设备账号没有这项权限。'};
const invalid={ok:false,status:'not-started',submission:'not-submitted',retryable:true,
  error:'尚未提交。按程序自己的 --help 提供 argv，不指定账号、凭据、服务端点或主机路径。'};
const token=/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,89}$/u;
const valid=s=>typeof s==='string' && s.length>0 && s.length<=12000 && !s.includes('\0');
// These are account/transport controls, not a list of business verbs.
// A newly installed CLI is callable without publishing a grammar to Voice.
const control=/^--?(?:as|admin|auth|account|api-?key|token|secret|password|profile|config|endpoint|proxy|base-?url|server|host|headers?|cookie|cwd|env|exec|shell|plugin|credential|debug|verbose|trace)(?:=|$)/iu;
const management=/^(?:auth|login|logout|admin|config|whoami|account|token|install|update|upgrade|uninstall)$/iu;
const localPath=/(?:^|=)(?:\/|~[\/\\]|@|\.{1,2}\/|file:|data:)|(?:^|\/)\.\.(?:\/|$)/iu;

export function permitted(argv) {
  if (!Array.isArray(argv) || argv.length<2 || argv.length>64 || !argv.every(valid) ||
      JSON.stringify(argv).length>16000 || !token.test(argv[0])) return false;
  const args=argv.slice(1);
  if (args.at(-1)==='--help') return args.slice(0,-1).every(a=>/^[+a-zA-Z][\w-]{0,50}$/u.test(a));
  return !args.some((a,i)=>control.test(a) || localPath.test(a) || i<2 && management.test(a) ||
    /^(?:--help|-h)$/u.test(a));
}

// The child sees the installed code and a new disposable working directory.
// The OpenClaw connection, the workspace, SSH, other programs, the calling
// process and other account files are never passed through.
export async function launch(binding,args,signal) {
  const help=args.at(-1)==='--help';
  const home=await mkdtemp(join(tmpdir(),'project-device-'));
  try {
    const env={LANG:'C.UTF-8',HOME:home,TMPDIR:home,PATH:dirname(process.execPath),...binding.env};
    let credential;
    if (!help && binding.credential) {
      const {source,variable}=binding.credential;
      credential=(await readFile(join(process.env.CREDENTIALS_DIRECTORY,source),'utf8')).trim();
      if (!credential) return denied;
      env[variable]=credential;
    }
    signal.throwIfAborted();
    const options=['--permission','--allow-fs-read='+binding.root,'--allow-fs-read='+home,'--allow-fs-write='+home];
    const result=await new Promise(resolve=>{
      const child=execFile(process.execPath,[...options,binding.entry,...args],{cwd:home,env,signal,
        timeout:help?8000:645000,maxBuffer:512*1024,killSignal:'SIGKILL'},(error,out,stderr)=>{
        const output=out || (help?stderr:'');
        if (credential && output.includes(credential)) return resolve(unknown);
        if (error || !output.trim()) {
          // Only an unambiguous local CLI usage failure permits correction.
          if (!error?.killed && error?.code===1 && /^usage: /iu.test(stderr.trim()))
            return resolve({...invalid,usage:summary(stderr)});
          return resolve(unknown);
        }
        resolve({ok:true,output});
      });
      child.stdin.end();
    });
    return result;
  } finally {await rm(home,{force:true,recursive:true});}
}

export async function mounts(bindings) {
  const devices=new Map();
  for (const item of bindings) {
    const name=basename(item.program);
    if (!token.test(name) || devices.has(name) || item.rules || !item.usage || !summary(item.usage)) throw Error('Invalid device');
    if (item.delivery && (!item.socket || !item.skills?.includes(item.delivery.skill) ||
        !token.test(item.delivery.skill) || !Array.isArray(item.delivery.prefix) || !item.delivery.prefix.length ||
        !item.delivery.prefix.every(s=>typeof s==='string' && /^\+?[a-z][\w-]*$/iu.test(s))))
      throw Error('Invalid delivery binding');
    if (item.socket) {
      if (item.credential || item.env || !item.socket.startsWith(process.env.RUNTIME_DIRECTORY+sep) ||
          resolve(item.socket)!==item.socket || !item.socket.endsWith('.sock')) throw Error('Invalid device socket');
    } else {
      const {entry,root,credential}=item;
      if (await realpath(root)!==root || root==='/' || await realpath(entry)!==entry || !entry.startsWith(root+sep) ||
          !/\.m?js$/u.test(entry) || credential && (!token.test(credential.source) ||
          !/^[A-Z][A-Z_\d]+_(?:TOKEN|KEY)$/u.test(credential.variable))) throw Error('Invalid device mount');
      await access(entry);
    }
    devices.set(name,item);
  }
  return devices;
}

export function programs({devices,state,admit,run=launch,fast,projectRoot}) {
  const once=intents(join(state,'intents'));
  const list=()=>[...devices].map(([program,b])=>({program,usage:b.usage,skills:b.skills,peer:Boolean(b.socket)}));
  return async function execute({argv,scope,attachments,visual},signal) {
    if (!argv && !visual) return {ok:true,programs:list()};
    if (typeof scope!=='string' || !/^[a-f0-9-]{36}$/u.test(scope)) return denied;
    if (visual) {
      if (argv || !fast || !await admit(fast.name,devices.get(fast.name))) return denied;
      return fast.execute(scope,visual,signal);
    }
    if (!Array.isArray(argv) || typeof argv[0]!=='string') return invalid;
    const [name,...args]=argv;
    const device=devices.get(name);
    if (!device) return denied;
    if (device.socket && matches(device.delivery?.prefix,args) && args.at(-1)!=='--help') {
      const choice=selection(args.slice(device.delivery.prefix.length));
      if (!choice || attachments!==undefined) return invalidDelivery;
      const grant={...device,skills:[device.delivery.skill]};
      if (!device.skills?.includes(device.delivery.skill) || !await admit(name,grant)) return denied;
      const data=await snapshot(projectRoot,choice).catch(()=>undefined);
      if (choice.name && !data) return missingFile;
      if (choice.name && !await admit(name,grant)) return denied;
      return peer(device.socket,{argv,scope,delivery:true,data},signal);
    }
    const grant=device.delivery && args.at(-1)!=='--help'
      ? {...device,skills:device.skills.filter(s=>s!==device.delivery.skill)} : device;
    if (!await admit(name,grant)) return denied;
    if (device.socket) return peer(device.socket,{argv,scope,attachments},signal);
    if (attachments || !permitted(argv)) return invalid;
    const help=args.at(-1)==='--help';
    // A compatible visual may ask the phone to bind the caller's media
    // references first. This is not an execution or a CLI allowlist.
    if (!help && name===fast?.name && fast.canDisplay(argv))
      return {ok:false,presentation:'canvas',submission:'not-submitted'};
    const start=async()=>{
      const r=await run(device,args,signal);
      if (!r.ok) return r;
      if (help) return {ok:true,result:r.output.split('\n').map(summary).join('\n').trim().slice(0,5800)};
      return projectOutput({output:r.output,dir:join(state,'assets'),argv});
    };
    if (help) return start();
    // Take the CLI command path, never a generated title, prompt, flag value
    // or current ASR turn. Keep a second human order distinct via its scope.
    const path=[name,args[0]];
    if (/^[a-z][a-z_-]{0,42}$/u.test(args[1]??'')) path.push(args[1]);
    return once(scope,path,start);
  };
}

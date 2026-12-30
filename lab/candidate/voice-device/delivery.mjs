// Paired-account delivery. Neither the model nor the project can provide a
// recipient ID, host file name, sender identity or a credential. No account
// or project mounts are required for a peer which has not opted in.
import {constants as fs} from 'node:fs';
import {open,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {unknown} from './intents.mjs';
import {summary} from './text.mjs';

const maxBytes=6*1024*1024;
const invalid={ok:false,status:'not-started',submission:'not-submitted',retryable:true,
  error:'未提交。仅支持本人明确要求的私信。用 --user-id self，另选 --text 纯文本或 --file work/文件名（或 widgets/文件名）。'};
const fileName=/^[\p{L}\p{N}_][\p{L}\p{N}_ .()-]{0,112}\.[a-z0-9]{1,12}$/iu;
export function selection(args) {
  if (args.length!==4 || !['--user-id', '--file','--text'].includes(args[0])) return;
  const [to,id,kind,value]=args[0]==='--user-id'?args:args.slice(2).concat(args.slice(0,2));
  if (to!=='--user-id' || id!=='self' || typeof value!=='string' || !summary(value)) return;
  if (kind==='--text' && !/^\s*[-@]|<at\b|\0/iu.test(value) && value.length<=4000) return {text:value};
  if (kind!=='--file') return;
  const parts=value.replace(/^(?:\/workspace\/|\.\/)/u,'').split('/');
  const [folder,name]=parts;
  if (parts.length===2 && ['work','widgets'].includes(folder) && fileName.test(name)) return {folder,name};
}

// Roots are fixed read-only work and published widgets mounts, never paths
// relative to the CLI's login directory. Limit the read even for a racing writer.
export async function snapshot(root,choice) {
  if (!root || !choice?.name) return;
  const f=await open(join(root,choice.folder,choice.name),fs.O_RDONLY|fs.O_NOFOLLOW|fs.O_NONBLOCK);
  try {
    const a=await f.stat();
    if (!a.isFile() || a.nlink!==1 || !a.size || a.size>maxBytes) return;
    const bytes=Buffer.alloc(a.size);
    if ((await f.read(bytes,0,a.size,0)).bytesRead!==a.size) return;
    const b=await f.stat();
    if (a.size===b.size && a.ctimeMs===b.ctimeMs && b.nlink===1) return bytes.toString('base64');
  } finally { await f.close(); }
}

export const missingFile={...invalid,error:'未提交。请确认 work/ 或 widgets/ 下的文件名，文件须为普通文件且不超过 6 MiB。'};
export const invalidDelivery=invalid;
export function matches(prefix,args) {
  return Array.isArray(prefix) && prefix.length>0 && prefix.every((v,i)=>args[i]===v);
}

// A self destination is resolved only on the account holder's machine.
// A dropped reply or an interrupted turn cannot mint a second send.
export async function deliver({binding,scope,args,data,signal,dir,once,execute,account}) {
  if (!account) return invalid;
  const choice=selection(args.slice(binding.delivery.prefix.length));
  if (!choice || Boolean(choice.name)!==(data!==undefined)) return invalid;
  const user=await account(binding,signal);
  if (typeof user!=='string' || !/^[a-z0-9_-]{6,128}$/iu.test(user)) return {ok:false,status:'offline',submission:'not-submitted'};
  const fixed=[...binding.delivery.prefix,'--as','user','--user-id',user];
  const key=createHash('sha256').update(JSON.stringify([scope,fixed])).digest('hex').slice(0,48);
  const cwd=await mkdtemp(join(dir,'out-'));
  try {
    if (choice.name) {
      if (typeof data!=='string' || !data.length || data.length>maxBytes*4/3) return missingFile;
      const bytes=Buffer.from(data,'base64');
      if (bytes.toString('base64')!==data) return missingFile;
      // Never let the CLI reinterpret a file key, URL or host-relative path.
      await writeFile(join(cwd,choice.name),bytes,{flag:'wx',mode:0o600});
      fixed.push('--file','./'+choice.name);
    } else fixed.push('--text',choice.text);
    signal.throwIfAborted();
    return await once(scope,[binding.program,binding.delivery.prefix],async()=>{
      const r=await execute([...fixed,'--idempotency-key',key],signal,'',cwd);
      if (r.status==='denied') return {ok:false,status:'denied',error:'设备账号请求被拒，未确认投递。'};
      const raw=r.raw, msg=raw?.data?.message_id;
      if (!r.ok || raw?.ok!==true || raw.identity!=='user' || raw.dry_run ||
          typeof msg!=='string' || !/^[a-z0-9_-]{6,128}$/iu.test(msg)) return unknown;
      return {ok:true,result:{sent:true,to:'self',kind:choice.name?'file':'text'},
        proof:{message:true,receipt:createHash('sha256').update(msg).digest('hex').slice(0,12)}};
    });
  } finally {await rm(cwd,{recursive:true,force:true});}
}

// Files admitted here are opaque output from a provisioned program. Only the
// project gets the bytes. Never put signed URLs, bearer tokens or binary data
// in dialogue, HTML, receipts or the shared workspace.
import {get} from 'node:https';
import {mkdir,writeFile,rename,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {imageAddress} from './vlab-attachments.mjs';
import {summary} from './text.mjs';

const limit=24*1024*1024;
function detect(b) {
  if (b.length<32 || b.length>limit) return;
  if (b.toString('ascii',0,3)==='ID3' || b[0]===255 && (b[1]&0xfe)===0xfa) return 'mp3';
  if (b.toString('ascii',0,4)==='OggS') return 'ogg';
  if (b.toString('ascii',0,4)==='RIFF') {
    const kind=b.toString('ascii',8,12);
    if (kind==='WAVE') return 'wav';
    if (kind==='WEBP') return 'webp';
  }
  if (b.readUInt32BE(0)===0x89504e47 && b.readUInt32BE(4)===0x0d0a1a0a) return 'png';
  if (b[0]===255 && b[1]===216 && b[2]===255) return 'jpg';
  if (b.toString('ascii',4,8)==='ftyp') return b.toString('ascii',8,11)==='M4A'?'m4a':'mp4';
}

async function download(value,signal,hops=0) {
  const {url,address}=await imageAddress(value);
  const response=await new Promise((resolve,reject)=>get(url,{signal,agent:false,family:4,
    headers:{accept:'audio/*,video/*,image/*'},lookup:(_,options,cb)=>cb(null,address,4)
  },resolve).on('error',reject));
  try {
    if (response.statusCode>=300 && response.statusCode<400 && hops<2 && response.headers.location)
      return download(new URL(response.headers.location,url).href,signal,hops+1);
    if (response.statusCode!==200 || Number(response.headers['content-length'])>limit ||
      !/^(?:audio\/|image\/|video\/|application\/octet-stream)/iu.test(response.headers['content-type']??'')) throw Error();
    const chunks=[];
    let n=0;
    for await (const b of response) {
      if ((n+=b.length)>limit) throw Error();
      chunks.push(b);
    }
    return Buffer.concat(chunks);
  } finally {response.destroy();}
}

export async function storeArtifact(dir,bytes) {
  const ext=detect(bytes);
  if (!ext) throw Error('Unsupported media');
  const id=createHash('sha256').update(bytes).digest('hex').slice(0,32)+'.'+ext;
  await mkdir(dir,{recursive:true,mode:0o700});
  const file=join(dir,'.'+randomUUID());
  try {
    await writeFile(file,bytes,{mode:0o600,flag:'wx'});
    await rename(file,join(dir,id));
  } finally {await rm(file,{force:true});}
  return {id,bytes:bytes.length};
}

export async function projectOutput({dir,output,argv,fetch=download}) {
  const links=[...new Set(output.match(/https:\/\/[^\s"'<>\\)]+/gu))];
  const candidates=links.filter(str=>{
    try {
      const url=new URL(str);
      return !argv.some(v=>v.includes(str)) &&
        /\.(?:mp3|ogg|wav|m4a|mp4|png|jpe?g|webp)$/iu.test(url.pathname);
    } catch {return false;}
  }).slice(0,4);
  const files=new Map();
  await Promise.all(candidates.map(async link=>{
    try {
      const file=await storeArtifact(dir,await fetch(link,AbortSignal.timeout(18000)));
      files.set(link,file);
    } catch { /* Result may be recoverable by task ID. Never resubmit. */ }
  }));
  const result=output.replace(/https?:\/\/[^\s"'<>\\)]+/gu,s=>files.get(s)?.id??'[外部链接已隐藏]')
    .replaceAll(/\x1B\[[0-9;]*m/gu,'').replaceAll(/[\x00-\x08\x0b-\x1F]/gu,' ').trim();
  const artifacts=candidates.map(x=>files.get(x)).filter(Boolean);
  if(!summary(result)) return {ok:false,status:'unknown'};
  return {ok:true,result:result.slice(0,4800),...(artifacts.length && {artifacts,
      usage:'可用 show_app 的 asset 填文件 id，按 title 或 path 嵌入已有互动页，保留原程序。'}),
    ...(candidates.length>artifacts.length && {incomplete:true,notice:'部分输出未取到，勿重新生成。'})};
}

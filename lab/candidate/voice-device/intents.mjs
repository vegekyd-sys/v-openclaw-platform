import {createHash,randomUUID} from 'node:crypto';
import {mkdir,writeFile,readFile,rename,unlink} from 'node:fs/promises';
import {join} from 'node:path';

export const unknown={ok:false,status:'unknown',error:'结果待核实。保留这次提交，不要重新执行。'};
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const reused=value=>({...value,reused:true,notice:'这是同一委托的原回执，未再次执行，改写参数不会更新已提交的内容。'});

// The owner of the side effect records intent before I/O. Wording, tool
// call id and ASR turn are deliberately absent from the operation key.
// A different device, task or independent operation gets a separate lane.
export function intents(dir) {
  const active=new Map();
  async function execute(id,launch) {
    await mkdir(dir,{recursive:true,mode:0o700});
    const file=join(dir,id+'.json');
    try {
      await writeFile(file,'{}',{flag:'wx',mode:0o600,flush:true});
    } catch(e) {
      if (e.code!=='EEXIST') throw e;
      return reused(JSON.parse(await readFile(file,'utf8')).receipt??unknown);
    }
    const receipt=await launch();
    if (receipt?.submission==='not-submitted') {
      await unlink(file);
      return receipt;
    }
    const temp=file+'.'+randomUUID();
    await writeFile(temp,JSON.stringify({at:Date.now(),receipt}),{flag:'wx',mode:0o600,flush:true});
    await rename(temp,file);
    return receipt;
  }
  return (scope,operation,launch)=>{
    const id=hash([scope,operation]);
    if (active.has(id)) return active.get(id).then(reused);
    const task=execute(id,launch).catch(()=>unknown).finally(()=>active.delete(id));
    active.set(id,task);
    return task;
  };
}

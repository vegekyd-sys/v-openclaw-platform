// Eviction is limited to the synthetic database of this one private run.
// Check residency with mincore instead of assuming fadvise was effective.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { join } from "node:path";

const script = String.raw`
import os,sys,stat,ctypes,mmap,json
file=sys.argv[1]
fd=os.open(file,os.O_RDONLY | os.O_NOFOLLOW)
st=os.fstat(fd)
assert stat.S_ISREG(st.st_mode) and st.st_nlink==1 and st.st_uid==os.getuid()
assert 1024*1024 <= st.st_size <= 4*1024**3
os.fsync(fd)
os.posix_fadvise(fd,0,0,os.POSIX_FADV_DONTNEED)
n=(st.st_size+mmap.PAGESIZE-1)//mmap.PAGESIZE
out=(ctypes.c_ubyte*n)()
mincore=ctypes.CDLL(None,use_errno=True).mincore
mincore.argtypes=[ctypes.c_void_p,ctypes.c_size_t,ctypes.POINTER(ctypes.c_ubyte)]
with mmap.mmap(fd,0,access=mmap.ACCESS_COPY) as region:
    assert mincore(ctypes.addressof(ctypes.c_char.from_buffer(region)),st.st_size,out)==0
os.close(fd)
try: wal=os.lstat(file+'-wal').st_size
except FileNotFoundError: wal=0
print(json.dumps(dict(pages=n,resident=sum(x&1 for x in out),wal=wal)))
`;
export function evictSyntheticPages(c) {
  assert(c.fake && c.platformMode === "mock");
  const id = process.env.VLAB_CANDIDATE_ID;
  assert.match(id, /^candidate-[a-f0-9-]{36}$/u);
  assert.equal(process.env.COLD_HINT, "1");
  const tail = "agents/makaron/agent/openclaw-agent.sqlite";
  const file = join(c.stateDir, tail);
  assert.equal(
    realpathSync(file),
    join("/srv/vlab-production-mirror/labs/candidate-tests/runs", id, "data/state", tail),
  );
  return JSON.parse(
    execFileSync("python3", ["-c", script, file], { encoding: "utf8", timeout: 30000 }),
  );
}

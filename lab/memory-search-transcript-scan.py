#!/usr/bin/env python3
# Passive memory_search latency from V's transcripts (2026-12-01).
#
# Every memory_search tool result in the agent DB carries details.debug {searchMs, toolMs,
# searchWindow, degraded, ...}. This reads the last DAYS of events of each session newest-first,
# read-only, throttled to RATE_MB/s, and prints one JSON line per memory_search result.
#
#   scp lab/memory-search-transcript-scan.py v:/var/tmp/
#   ssh v 'RATE_MB=15 sudo -n -u openclaw --preserve-env=RATE_MB nice -n19 ionice -c3 \
#     python3 /var/tmp/memory-search-transcript-scan.py 14 main > /var/tmp/ms.jsonl'
#
# mode "main" = every session except agent:makaron:subagent:* (Night Shift), "sub" = only those.
# transcript_events.created_at is stored after event_json, so even the time cut-off reads whole
# rows: 14 days of non-subagent sessions on 2026-12-01 was 1.33 GB (89 s at 15 MB/s). Do not
# estimate sizes with octet_length(): it reads the overflow pages too.
import json, os, sqlite3, sys, time

DB="/home/openclaw/.openclaw/agents/makaron/agent/openclaw-agent.sqlite"
days=float(sys.argv[1]); mode=sys.argv[2]  # mode: main|sub
RATE=float(os.environ.get("RATE_MB","15"))*1e6
c=sqlite3.connect(f"file:{DB}?mode=ro",uri=True); c.execute("pragma query_only=1")
now=int(time.time()*1000); cut=now-int(days*86400e3)
q="select session_id, session_key, coalesce(channel,''), coalesce(agent_harness_id,''), coalesce(model,'') from session_windows where updated_at>? "
q+= "and session_key not like 'agent:makaron:subagent:%'" if mode=="main" else "and session_key like 'agent:makaron:subagent:%'"
sess=list(c.execute(q,(cut,)))
t0=time.time(); total=0; calls={}
out=sys.stdout
def ts(e):
  t=e.get("timestamp") or (e.get("message") or {}).get("timestamp")
  return t
for sid,key,ch,h,model in sess:
  for seq,ca,ln,js in c.execute("select seq,created_at,length(CAST(event_json AS BLOB)),CASE WHEN instr(event_json,'memory_search')>0 THEN event_json END from transcript_events where session_id=? order by seq desc",(sid,)):
    total+=ln
    if ca<cut: break
    if js:
      try: e=json.loads(js)
      except Exception: continue
      m=e.get("message") or {}
      role=m.get("role")
      if role=="assistant":
        for b in m.get("content") or []:
          if isinstance(b,dict) and b.get("type") in("toolCall","tool_use") and "memory_search" in str(b.get("name","")):
            calls[b.get("id")]=(ts(e),ca)
      elif role=="toolResult" and "memory_search" in str(m.get("toolName","")):
        rec={"sid":sid[:8],"key":key[:60],"ch":ch,"h":h,"model":model,"seq":seq,"ca":ca,"ts":ts(e),"tool":m.get("toolName"),"id":m.get("toolCallId"),"err":m.get("isError")}
        det=m.get("details")
        if isinstance(det,dict):
          rec["debug"]=det.get("debug"); rec["degraded"]=det.get("degraded"); rec["nres"]=len(det.get("results") or []) if isinstance(det.get("results"),list) else None
          for k in("error","code","action","disabled","unavailable","warning"):
            if k in det: rec[k]=str(det[k])[:200]
        else:
          txt=json.dumps(m.get("content"))[:4000]
          rec["txt"]=txt
        out.write(json.dumps(rec,ensure_ascii=False)+"\n")
    el=time.time()-t0
    if total/RATE>el: time.sleep(total/RATE-el)
out.write(json.dumps({"calls":{k:v for k,v in calls.items()}})+"\n")
sys.stderr.write(f"sessions={len(sess)} bytes={total/1e6:.0f}MB secs={time.time()-t0:.0f}\n")

#!/usr/bin/env python3
"""Sequential latency benchmark: DeepSeek official vs Volcengine Ark DeepSeek.

Keys are read from stdin as KEY=VALUE lines (DEEPSEEK_API_KEY, ARK_API_KEY),
never from argv or files in the repo. One request at a time; no concurrency.

usage: (key lines) | python3 bench.py --label v --out results.jsonl \
          --long long-prompt.txt [--reps 5] [--providers ds,ark-sh,ark-bj] [--cases ...]
"""
import argparse, http.client, json, os, ssl, sys, time, uuid
from urllib.parse import urlparse

PROVIDERS = {
    "ds": ("https://api.deepseek.com/v1", "DEEPSEEK_API_KEY", "deepseek-flash"),
    "ark-sh": ("https://ark.cn-shanghai.volces.com/api/v3", "ARK_API_KEY", "deepseek-v4-1-flash-261017"),
    "ark-bj": ("https://ark.cn-beijing.volces.com/api/v3", "ARK_API_KEY", "deepseek-v4-1-flash-261017"),
}

TOOLS_CHAT = [
    {"type": "function", "function": {"name": "get_weather", "description": "Get current weather for a city",
     "parameters": {"type": "object", "properties": {"city": {"type": "string"}}, "required": ["city"]}}},
    {"type": "function", "function": {"name": "search_files", "description": "Search workspace files by keyword",
     "parameters": {"type": "object", "properties": {"query": {"type": "string"}, "limit": {"type": "integer"}}, "required": ["query"]}}},
]
TOOLS_RESP = [{"type": "function", **t["function"]} for t in TOOLS_CHAT]

TOOL_Q = "上海和新加坡现在天气怎样？请先调用工具查询，不要猜。"
SHORT_Q = "用一句话介绍你自己。"
REASON_Q = "一个篮子里有 5 个苹果，拿走 2 个，又放回 1 个，再拿走一半（向下取整）。最后篮子里有几个？只给出数字和一句解释。"
GEN_Q = "写一篇约 800 字的中文短文，介绍新加坡的公共交通系统。直接写正文。"
LONG_Q = "\n\n---\n根据上面的文档，用不超过 100 字总结其中最重要的三个工程教训。"


def chat_body(model, case, long_text, nonce):
    think = case.endswith("_high")
    if case.startswith("short"):
        msgs = [{"role": "user", "content": SHORT_Q if not think else REASON_Q}]
        mt = 2000
    elif case.startswith("tool"):
        msgs = [{"role": "user", "content": TOOL_Q}]
        mt = 2000
    elif case.startswith("gen"):
        msgs = [{"role": "user", "content": GEN_Q}]
        mt = 2500
    elif case.startswith("long"):
        msgs = [{"role": "system", "content": f"run {nonce}. 你是一个严谨的工程助理。"},
                {"role": "user", "content": long_text + LONG_Q}]
        mt = 3000
    else:
        raise ValueError(case)
    b = {"model": model, "messages": msgs, "stream": True,
         "stream_options": {"include_usage": True}, "max_tokens": mt,
         "thinking": {"type": "enabled" if think else "disabled"}}
    if think:
        b["reasoning_effort"] = "high"
    if case.startswith("tool"):
        b["tools"] = TOOLS_CHAT
    return "/chat/completions", b


def resp_body(model, case, long_text, nonce):
    if case == "resp_high":
        inp, tools = REASON_Q, None
    elif case == "resp_tool_high":
        inp, tools = TOOL_Q, TOOLS_RESP
    else:
        raise ValueError(case)
    b = {"model": model, "input": [{"role": "user", "content": [{"type": "input_text", "text": inp}]}],
         "stream": True, "reasoning": {"effort": "high"}, "max_output_tokens": 3000}
    if tools:
        b["tools"] = tools
    return "/responses", b


def run_one(provider, keys, case, long_text, nonce, timeout):
    base, keyname, model = PROVIDERS[provider]
    u = urlparse(base)
    path, body = (resp_body if case.startswith("resp") else chat_body)(model, case, long_text, nonce)
    data = json.dumps(body, ensure_ascii=False).encode()
    rec = {"provider": provider, "model": model, "case": case, "req_bytes": len(data), "ts": time.time()}
    t0 = time.perf_counter()
    conn = http.client.HTTPSConnection(u.hostname, 443, timeout=timeout, context=ssl.create_default_context())
    try:
        conn.connect()
        rec["connect_s"] = time.perf_counter() - t0
        t1 = time.perf_counter()
        conn.request("POST", u.path + path, body=data, headers={
            "Authorization": "Bearer " + keys[keyname], "Content-Type": "application/json",
            "Accept": "text/event-stream"})
        resp = conn.getresponse()
        rec["status"] = resp.status
        rec["headers_s"] = time.perf_counter() - t1
        rl = {k: v for k, v in resp.getheaders() if "ratelimit" in k.lower()}
        if rl:
            rec["ratelimit"] = rl
        if resp.status != 200:
            rec["error"] = resp.read(600).decode("utf-8", "replace")
            return rec
        first_any = first_content = first_reason = None
        content_chars = reason_chars = 0
        tool_calls = {}
        usage = None
        events = set()
        buf = b""
        while True:
            line = resp.readline()
            if not line:
                break
            line = line.strip()
            if not line.startswith(b"data:"):
                continue
            payload = line[5:].strip()
            if payload == b"[DONE]":
                break
            try:
                ev = json.loads(payload)
            except Exception:
                continue
            now = time.perf_counter() - t1
            if case.startswith("resp"):
                ty = ev.get("type", "")
                events.add(ty)
                if ty.endswith(".delta"):
                    first_any = first_any or now
                    d = ev.get("delta") or ""
                    if "reasoning" in ty:
                        first_reason = first_reason or now
                        reason_chars += len(d)
                    else:
                        first_content = first_content or now
                        content_chars += len(d)
                if ty == "response.output_item.done" and (ev.get("item") or {}).get("type") == "function_call":
                    it = ev["item"]
                    tool_calls[it.get("call_id") or it.get("id")] = {"name": it.get("name"), "args": it.get("arguments", "")}
                if ty in ("response.completed", "response.incomplete", "response.failed"):
                    r = ev.get("response") or {}
                    usage = r.get("usage")
                    rec["final_status"] = r.get("status")
                    if r.get("error"):
                        rec["error"] = json.dumps(r.get("error"))[:400]
            else:
                if ev.get("usage"):
                    usage = ev["usage"]
                for ch in ev.get("choices") or []:
                    d = ch.get("delta") or {}
                    if d.get("reasoning_content"):
                        first_any = first_any or now
                        first_reason = first_reason or now
                        reason_chars += len(d["reasoning_content"])
                    if d.get("content"):
                        first_any = first_any or now
                        first_content = first_content or now
                        content_chars += len(d["content"])
                    for tc in d.get("tool_calls") or []:
                        first_any = first_any or now
                        first_content = first_content or now
                        slot = tool_calls.setdefault(tc.get("index", 0), {"name": None, "args": ""})
                        fn = tc.get("function") or {}
                        if fn.get("name"):
                            slot["name"] = fn["name"]
                        slot["args"] += fn.get("arguments") or ""
                    if ch.get("finish_reason"):
                        rec["finish_reason"] = ch["finish_reason"]
        t_end = time.perf_counter() - t1
        rec.update({"first_any_s": first_any, "first_content_s": first_content, "first_reason_s": first_reason,
                    "total_s": t_end, "content_chars": content_chars, "reason_chars": reason_chars, "usage": usage})
        if events:
            rec["events"] = sorted(events)
        if tool_calls:
            out = []
            for v in tool_calls.values():
                try:
                    json.loads(v["args"] or "{}")
                    ok = True
                except Exception:
                    ok = False
                out.append({"name": v["name"], "args_json_ok": ok})
            rec["tool_calls"] = out
        if usage:
            out_tok = usage.get("completion_tokens") or usage.get("output_tokens")
            if out_tok and first_any and t_end > first_any:
                rec["out_tok_per_s"] = out_tok / (t_end - first_any)
    except Exception as e:
        rec["error"] = f"{type(e).__name__}: {e}"
        rec["total_s"] = time.perf_counter() - t0
    finally:
        try:
            conn.close()
        except Exception:
            pass
    return rec


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--label", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--long", required=True)
    ap.add_argument("--reps", type=int, default=5)
    ap.add_argument("--long-reps", type=int, default=3)
    ap.add_argument("--providers", default="ds,ark-sh,ark-bj")
    ap.add_argument("--cases", default="short_off,short_high,tool_high,gen_off,resp_high,resp_tool_high,long")
    ap.add_argument("--timeout", type=float, default=300)
    ap.add_argument("--pause", type=float, default=1.0)
    a = ap.parse_args()
    keys = {}
    for line in sys.stdin:
        line = line.strip()
        if "=" in line:
            k, v = line.split("=", 1)
            keys[k.strip()] = v.strip().strip('"').strip("'")
    long_text = open(a.long, encoding="utf-8").read()
    provs = a.providers.split(",")
    cases = a.cases.split(",")
    with open(a.out, "a") as f:
        def emit(r):
            r["label"] = a.label
            f.write(json.dumps(r, ensure_ascii=False) + "\n")
            f.flush()
            print(f"{r['provider']:7s} {r['case']:15s} st={r.get('status')} conn={r.get('connect_s', 0):.2f} "
                  f"any={r.get('first_any_s')} vis={r.get('first_content_s')} tot={r.get('total_s', 0):.2f} "
                  f"tps={r.get('out_tok_per_s')} err={(r.get('error') or '')[:120]}", flush=True)
        for rep in range(a.reps):
            for case in cases:
                if case == "long":
                    if rep >= a.long_reps:
                        continue
                    for p in provs:
                        nonce = uuid.uuid4().hex
                        r = run_one(p, keys, "long_cold_high", long_text, nonce, a.timeout); r["rep"] = rep; emit(r)
                        time.sleep(a.pause)
                        r = run_one(p, keys, "long_warm_high", long_text, nonce, a.timeout); r["rep"] = rep; emit(r)
                        time.sleep(a.pause)
                    continue
                for p in provs:
                    r = run_one(p, keys, case, long_text, None, a.timeout); r["rep"] = rep; emit(r)
                    time.sleep(a.pause)


if __name__ == "__main__":
    main()

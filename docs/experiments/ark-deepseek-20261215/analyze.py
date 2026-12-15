#!/usr/bin/env python3
"""Summarise bench.py jsonl: per label/provider/case p50/p90 of latency, tok/s, errors.

TTFT  = connect + first streamed token of any kind (reasoning or text), fresh TLS connection.
Vis   = connect + first visible output (text or tool-call delta).
Req   = first token measured from request send (excludes TCP+TLS; ~ a pooled keep-alive connection).
"""
import json, sys
from collections import defaultdict


def pct(xs, p):
    xs = sorted(x for x in xs if x is not None)
    if not xs:
        return None
    k = (len(xs) - 1) * p
    lo, hi = int(k), min(int(k) + 1, len(xs) - 1)
    return xs[lo] + (xs[hi] - xs[lo]) * (k - lo)


def f(x, d=2):
    return "-" if x is None else f"{x:.{d}f}"


rows = defaultdict(list)
def records(path):
    if path.endswith(".json"):  # raw.evidence.json: {run: [records]}
        for recs in json.load(open(path)).values():
            yield from recs
    else:
        for line in open(path):
            yield json.loads(line)


for path in sys.argv[1:]:
    for r in records(path):
        rows[(r["label"], r["case"], r["provider"])].append(r)

print("| 位置 | 场景 | 提供方 | n | 错误 | TTFT p50 | TTFT p90 | 首个可见 p50 | 首个可见 p90 | 首 token(不含建连) p50 | 建连 p50 | 总耗时 p50 | 输出 tok/s p50 | 缓存命中 |")
print("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|")
for (label, case, prov), rs in sorted(rows.items()):
    ok = [r for r in rs if r.get("status") == 200 and not r.get("error") and r.get("first_any_s")]
    err = len(rs) - len(ok)
    ttft = [r["connect_s"] + r["first_any_s"] for r in ok]
    vis = [r["connect_s"] + r["first_content_s"] for r in ok if r.get("first_content_s")]
    req = [r["first_any_s"] for r in ok]
    conn = [r.get("connect_s") for r in ok]
    tot = [r["connect_s"] + r["total_s"] for r in ok]
    tps = [r.get("out_tok_per_s") for r in ok if r.get("out_tok_per_s") and r["out_tok_per_s"] < 5000]
    cached = []
    for r in ok:
        u = r.get("usage") or {}
        it = u.get("prompt_tokens") or u.get("input_tokens")
        ct = ((u.get("prompt_tokens_details") or u.get("input_tokens_details") or {}).get("cached_tokens"))
        if it and ct is not None and it > 1000:
            cached.append(ct / it)
    c = f"{100 * pct(cached, .5):.0f}%" if cached else ""
    print(f"| {label} | {case} | {prov} | {len(rs)} | {err} | {f(pct(ttft,.5))} | {f(pct(ttft,.9))} | {f(pct(vis,.5))} | {f(pct(vis,.9))} | "
          f"{f(pct(req,.5))} | {f(pct(conn,.5))} | {f(pct(tot,.5))} | {f(pct(tps,.5),0)} | {c} |")
    for r in rs:
        if r not in ok:
            print(f"|  |  | ↳ 失败 rep{r.get('rep')} |  | {str(r.get('status'))} {(r.get('error') or '')[:90]} | | | | | | | {f(r.get('total_s'))} | | |")

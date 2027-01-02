"""Check the public dashboard, without any publishing credentials or private data."""
import argparse
import gzip
import io
import json
import re
import time
from pathlib import Path
from urllib.request import Request, urlopen


def fetch(url, method):
    return urlopen(Request(url, method=method, headers={
        "User-Agent": "V-Usage-Health/1.0", "Cache-Control": "no-cache",
    }), timeout=12)


def check(host, max_age, now=None):
    base = f"https://{host}/usage/"
    with fetch(base + "home.gz", "GET") as response:
        raw = response.read(2 * 1024 * 1024)
    with gzip.GzipFile(fileobj=io.BytesIO(raw)) as source:
        home = json.loads(source.read(16 * 1024 * 1024))
    end, version = home["end"], home["version"]
    if type(end) is not int or not re.fullmatch(f"{end}-[0-9a-f]{{16}}", version):
        raise ValueError("invalid dashboard version")
    age = int(time.time() if now is None else now) - end
    if not -60 <= age <= max_age:
        raise ValueError(f"public usage data stale or clock skew: age={age}s end={end}")
    with fetch(base + "datasets/" + version + ".gz", "HEAD") as response:
        if response.status != 200 or int(response.headers.get("Content-Length", 0)) <= 0:
            raise ValueError("dashboard detail snapshot unavailable")
    return {"end": end, "age": age, "version": version}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("host")
    parser.add_argument("max_age", type=int)
    parser.add_argument("receipt", type=Path)
    args = parser.parse_args()
    result = check(args.host, args.max_age)
    tmp = args.receipt.with_suffix(".tmp")
    tmp.write_text(json.dumps(result))
    tmp.replace(args.receipt)
    print(json.dumps(result))

"""Refresh the private rolling snapshot and publish it to R2.

Two ways to get the snapshot:
  --stage DIR   local mode: the collector (local_snapshot.py, on the OpenClaw host itself) left
                DIR/snapshot.gz; take it when it is newer. This is how V and installed Mirror V run.
  (no --stage)  the older SSH mode from the collection Mac (remote_snapshot.py), collecting when the
                published data is older than --max-age-hours.
"""
import argparse
import fcntl
import gzip
import json
from pathlib import Path
import subprocess
import tempfile
import time

from server import HERE, Snapshot


def read_snapshot(path):
    with gzip.open(path, "rt") as source:
        return json.load(source)


def staged(state, stage):
    """Adopt the collector's snapshot when it is newer than the current one."""
    try:
        data = read_snapshot(stage / "snapshot.gz")
    except FileNotFoundError:
        return False
    if not (isinstance(data.get("rows"), list) and isinstance(data.get("end"), int)
            and isinstance(data.get("start"), int) and isinstance(data.get("names"), dict)):
        raise ValueError("staged snapshot failed validation")
    current = read_snapshot(state.file)["end"] if state.file.exists() else 0
    if data["end"] <= current:
        return False
    state.adopt(data)
    return True


def sync(directory, force=False, stage=None, publish=True, max_age=6 * 3600):
    state = Snapshot(directory, 30)
    with (directory / "sync.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        receipt = directory / "published-public.json"
        # A previous upload may have failed after a successful collection.
        # Publish that current snapshot on retry without collecting a second time.
        def snapshot_end():
            if not state.file.exists():
                return 0
            return read_snapshot(state.file)["end"]
        previous = json.loads(receipt.read_text())["end"] if receipt.exists() else 0
        if stage is not None:
            staged(state, stage)
        else:
            end = snapshot_end()
            if force or not end or end < previous or (end == previous and time.time() - end >= max_age - 60):
                state.refresh(background=False)
                if state.error:
                    raise RuntimeError(state.error)
        end = snapshot_end()
        if not publish or not end or end == previous:
            return
        if not read_snapshot(state.file)["rows"]:
            print("no usage recorded in the window yet; nothing to publish", flush=True)
            return
        subprocess.run(["node", str(HERE / "edge/publish.mjs"), "publish", str(directory)], check=True)
        with tempfile.NamedTemporaryFile("w", dir=directory, delete=False) as out:
            json.dump({"end": end, "publishedAt": int(time.time())}, out)
        Path(out.name).replace(receipt)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--data", type=Path, required=True)
    parser.add_argument("--force", action="store_true")
    parser.add_argument("--stage", type=Path, help="local mode: the collector's output directory")
    parser.add_argument("--no-publish", action="store_true", help="keep the snapshot here only")
    parser.add_argument("--max-age-hours", type=float, default=6, help="SSH mode: collect when older")
    args = parser.parse_args()
    sync(args.data.resolve(), args.force, args.stage and args.stage.resolve(), not args.no_publish,
         args.max_age_hours * 3600)

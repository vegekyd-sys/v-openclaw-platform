"""Offline upgrade checkpoints. Compact checkpoints never go to legacy restore."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tempfile

MIB = 1024 ** 2
RESERVE = 1024 * MIB
CONFIG = ".openclaw/openclaw.json"


def regular(p):
    # Don't follow an agent-controlled symlink out of its state tree as root.
    if p.is_symlink():
        raise ValueError(f"symlink not allowed: {p}")
    if not p.exists():
        return False
    if not p.is_file():
        raise ValueError(f"not a regular file: {p}")
    return True


def compatible(old, new):
    a = old.get("openclawSchema")
    if not (isinstance(a, dict) and all(type(a.get(k)) is int and a[k] > 0 for k in ("agent", "state"))
            and a == new.get("openclawSchema")
            and old.get("upstream", {}).get("openclaw")
            and old["upstream"]["openclaw"] == new.get("upstream", {}).get("openclaw")):
        raise ValueError("compact update requires identical known database schemas and OpenClaw version")


def inputs(home, etc):
    root = home / ".openclaw"
    files = {}
    for rel in (CONFIG, ".openclaw/v-capabilities.json", ".openclaw/node-cua/openclaw.json",
                ".claude/settings.json", ".npmrc"):
        files[rel] = home / rel
    for name in ("install.env", "secrets.env"):
        files["etc/" + name] = etc / name
    agents = root / "agents"
    if agents.is_symlink():
        raise ValueError("unexpected agents symlink")
    databases = [root / "state/openclaw.sqlite"]
    if agents.is_dir():
        databases.extend(d / "agent/openclaw-agent.sqlite" for d in agents.iterdir() if d.is_dir())
    for db in databases:
        for suffix in ("", "-wal", "-journal"):
            p = Path(str(db) + suffix)
            files[str(p.relative_to(home))] = p
    selected = {}
    for key, p in files.items():
        if p.parent.resolve() != p.parent:
            raise ValueError(f"unexpected symlink in {p.parent}")
        if regular(p):
            selected[key] = p
    if CONFIG not in selected:
        raise ValueError("no live configuration to protect")
    return selected


def require_space(available, saved, restore, same, free_state):
    needed = saved + (restore if same else 0) + RESERVE
    if available < needed or (not same and free_state < restore + RESERVE):
        raise ValueError(f"insufficient space before switch: backupFree={available} backupNeed={needed} "
                         f"stateFree={free_state} restore={restore}")
    return needed


def preflight(home, etc, dest, compact):
    state = home / ".openclaw"
    if not state.is_dir() or state.is_symlink() or dest.exists() or dest.is_symlink():
        raise ValueError("missing state, unsafe path or checkpoint already exists")
    dest.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    if compact:
        size = sum(p.stat().st_size for p in inputs(home, etc).values())
        saved, restore = size + 16 * MIB, 0  # code rollback keeps live databases in place
    else:
        # Upper estimate, including disposable paths, tar headers and filesystem rounding.
        size = int(subprocess.check_output(["du", "-sb", "--", state]).split()[0])
        saved = restore = size + size // 20
    same = state.stat().st_dev == dest.parent.stat().st_dev
    free = shutil.disk_usage(dest.parent).free
    needed = require_space(free, saved, restore, same, shutil.disk_usage(state).free)
    print(json.dumps(dict(step="space-check", compact=compact, sameDevice=same, bytes=size,
                          backupNeed=needed, backupFree=free)))


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def checkpoint(home, etc, dest, old, new):
    preflight(home, etc, dest, True)
    paths = inputs(home, etc)
    tmp = Path(tempfile.mkdtemp(dir=dest.parent, prefix=".compact-"))
    try:
        hashes = {}
        for key, p in paths.items():
            target = tmp / key
            target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            shutil.copyfile(p, target, follow_symlinks=False)
            if not regular(target):
                raise ValueError(f"unexpected copy type: {key}")
            checksum = digest(target)
            if digest(p) != checksum:
                raise ValueError(f"checkpoint copy differs: {key}")
            hashes[key] = checksum
        if paths != inputs(home, etc):
            raise ValueError("database files changed during checkpoint")
        (tmp / "compact.json").write_text(json.dumps(dict(version=1, previous=old, target=new,
                                                          files=hashes)) + "\n")
        tmp.rename(dest)
    except BaseException:
        shutil.rmtree(tmp)
        raise
    print(json.dumps(dict(step="compact-checkpoint", files=len(paths), directory=str(dest))))


def restore_config(home, dest, old, new):
    # Never replace the live databases, sessions or workspace on a code rollback.
    meta = json.loads((dest / "compact.json").read_text())
    src, live = dest / CONFIG, home / CONFIG
    if (meta["version"], meta["previous"], meta["target"]) != (1, old, new) or digest(src) != meta["files"][CONFIG]:
        raise ValueError("wrong checkpoint or invalid config checksum")
    if live.parent.resolve() != live.parent or not regular(live):
        raise ValueError("unsafe config path")
    owner = live.parent.stat()
    with tempfile.TemporaryDirectory(dir=live.parent) as stage:
        p = Path(stage) / "config"
        shutil.copyfile(src, p)
        p.chmod(0o600)
        os.chown(p, owner.st_uid, owner.st_gid)
        p.replace(live)


def main():
    action, mode, current, target, directory = sys.argv[1:]
    home = Path(os.environ.get("V_HOME", "/home/openclaw"))
    etc = Path(os.environ.get("V_ETC", "/etc/v"))
    dest = Path(directory)
    if mode not in ("full", "compact"):
        raise ValueError("invalid update mode")
    if mode == "compact":
        old, new = [json.loads((Path(d) / ".installed.json").read_text()) for d in (current, target)]
        compatible(old, new)
        if action == "save":
            return checkpoint(home, etc, dest, old["version"], new["version"])
        if action == "restore-config":
            return restore_config(home, dest, old["version"], new["version"])
    if action != "check":
        raise ValueError("invalid action")
    preflight(home, etc, dest, mode == "compact")


if __name__ == "__main__":
    os.umask(0o077)
    try:
        main()
    except (ValueError, OSError, KeyError, subprocess.CalledProcessError) as exc:
        sys.exit(f"update-space: {exc}")

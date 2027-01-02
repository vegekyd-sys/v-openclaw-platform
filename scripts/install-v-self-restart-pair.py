"""Install a controller and query helper via one versioned pointer, without restarting V."""
import contextlib
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import stat
import subprocess
import sys
import tempfile


FILES = {"self-restart.py": 0o755, "self-restart-gateway.mjs": 0o644}
CURRENT = ".self-restart-current"
PREFIX = ".self-restart-pair-"


def digest(data):
    return hashlib.sha256(data).hexdigest()


def read_regular(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= 1024 * 1024:
            raise ValueError("unexpected staged file type or size")
        data = stream.read(info.st_size)
        if len(data) != info.st_size:
            raise ValueError("short read")
        return data


def verify(directory, expected):
    for name, mode in FILES.items():
        path = directory / name
        info = path.lstat()
        if (info.st_uid != os.geteuid() or stat.S_IMODE(info.st_mode) != mode
                or digest(read_regular(path)) != expected[name]):
            raise ValueError("restart pair mismatch: " + name)


def generation(root, stage, expected):
    # Keep each controller beside its own helper, including for an old invocation.
    dest = Path(tempfile.mkdtemp(prefix=PREFIX, dir=root))
    try:
        for name, mode in FILES.items():
            data = read_regular(stage / name)
            if digest(data) != expected[name]:
                raise ValueError("source digest mismatch: " + name)
            with (dest / name).open("xb") as stream:
                stream.write(data)
                stream.flush()
                os.fchmod(stream.fileno(), mode)
                os.fsync(stream.fileno())
        with (dest / "pair.json").open("x") as stream:
            json.dump(expected, stream, sort_keys=True)
            stream.flush()
            os.fsync(stream.fileno())
        (dest / "sentinel.py").symlink_to("../sentinel.py")
        verify(dest, expected)
        dest.chmod(0o755)  # unprivileged cleanup also runs this controller
    except BaseException:
        shutil.rmtree(dest)
        raise
    return dest


def replace_link(path, target):
    tmp = path.with_name(".self-restart-link-" + secrets.token_hex(12))
    tmp.symlink_to(target)
    try:
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def check(cli):
    subprocess.run([sys.executable, "-IB", str(cli), "--check", "--reason", "install-check",
                    "--requested-by", "install-v-self-restart.sh"], check=True, timeout=60,
                   env={"PATH": "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
                        "LANG": "C.UTF-8"}, stdin=subprocess.DEVNULL)


def install(root, cli, stage, expected):
    if set(expected) != set(FILES) or not (root / "sentinel.py").is_file():
        raise ValueError("sentinel and both files are required")
    for directory in (root, cli.parent):
        info = directory.lstat()
        if (not stat.S_ISDIR(info.st_mode) or directory.resolve() != directory
                or info.st_uid != os.geteuid() or info.st_mode & 0o022):
            raise ValueError("unsafe installation directory")
    with contextlib.ExitStack() as unlock:
        fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY)
        unlock.callback(os.close, fd)
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        controller = root / "self-restart.py"
        current = root / CURRENT
        if os.path.lexists(cli) and (not cli.is_symlink() or os.readlink(cli) != str(controller)):
            raise ValueError("unrecognized CLI entry")
        aliases = {root / name: CURRENT + "/" + name for name in FILES}
        previous = None
        legacy = False
        if os.path.lexists(current):
            target = os.readlink(current)
            if not re.fullmatch(re.escape(PREFIX) + r"[A-Za-z0-9_-]+", target):
                raise ValueError("unrecognized current pointer")
            previous = root / target
            if previous.resolve() != previous or any(os.readlink(p) != link for p, link in aliases.items()):
                raise ValueError("unrecognized pair layout")
            info = previous.stat()
            if info.st_uid != os.geteuid() or info.st_mode & 0o022:
                raise ValueError("unsafe current pair directory")
            old = json.loads(read_regular(previous / "pair.json"))
            if set(old) != set(FILES):
                raise ValueError("incomplete current pair")
            verify(previous, old)
        elif any(os.path.lexists(p) for p in aliases):
            # First upgrade. Save both regular files before changing either path.
            old = {n: digest(read_regular(root / n)) for n in FILES}
            verify(root, old)
            previous = generation(root, root, old)
            legacy = True
        new = generation(root, stage, expected)
        check(new / "self-restart.py")
        verify(new, expected)
        with contextlib.ExitStack() as rollback:
            if legacy or previous is None:
                # During conversion both old aliases still resolve to the old bytes.
                if legacy:
                    replace_link(current, previous.name)
                    rollback.callback(current.unlink, missing_ok=True)
                for path, link in aliases.items():
                    replace_link(path, link)
                    if legacy:
                        rollback.callback(os.replace, previous / path.name, path)
                    else:
                        rollback.callback(path.unlink, missing_ok=True)
            replace_link(current, new.name)
            if previous:
                rollback.callback(replace_link, current, previous.name)
            else:
                rollback.callback(current.unlink, missing_ok=True)
            if not cli.is_symlink():
                replace_link(cli, str(controller))
                rollback.callback(cli.unlink, missing_ok=True)
            if cli.resolve(strict=True) != new / controller.name:
                raise ValueError("unexpected CLI target")
            check(cli)
            verify(current, expected)
            for path in aliases:
                if path.resolve(strict=True) != new / path.name:
                    raise ValueError("inconsistent installed pair")
            os.fsync(fd)
            rollback.pop_all()
        return new, previous


if __name__ == "__main__":
    if os.geteuid() != 0 or len(sys.argv) != 4:
        raise SystemExit("expected staged directory and two digests, as root")
    state = Path("/var/lib/v-self-restart")
    state.mkdir(mode=0o700, exist_ok=True)
    if state.is_symlink() or state.stat().st_uid != 0 or state.stat().st_mode & 0o077:
        raise SystemExit("unsafe restart state directory")
    wanted = dict(zip(FILES, sys.argv[2:]))
    active, prior = install(Path("/opt/v-sentinel"), Path("/usr/local/sbin/v-self-restart"),
                            Path(sys.argv[1]), wanted)
    print("Pair verified", active.name, "previous", prior.name if prior else "none")
    for filename, value in wanted.items():
        print(value, filename)

#!/usr/bin/python3
"""Opt-in V sidecar for a delegated system gateway. Does not restart the gateway."""
import argparse
import fcntl
import os
from pathlib import Path
import subprocess
import time

HERE = Path(__file__).resolve().parent
SOURCE = HERE.parents[1] / 'runtime/ops/v-agent-shell-cgroup.py'
UNIT = 'v-agent-shell-cgroup.service'
UNIT_FILE = Path('/etc/systemd/system') / UNIT
PROGRAM = Path('/opt/v-ops/agent-shell-cgroup.py')
SERVICE = Path('/sys/fs/cgroup/system.slice/openclaw-gateway.service')
SHELL = SERVICE / 'agent-shell'
PATHS = ('/home/openclaw/.openclaw', '/tmp')
LIMITS = {'memory.high': str(12 * 1024**3), 'memory.max': 'max', 'pids.max': '10240'}


def run(*args):
    return subprocess.check_output(['systemctl', *args], text=True).strip()


def require(condition, why):
    if not condition:
        raise RuntimeError(why)


def disk(path):
    dev = os.stat(path).st_dev
    block = Path(f'/sys/dev/block/{os.major(dev)}:{os.minor(dev)}').resolve(strict=True)
    if (block / 'partition').exists():
        block = block.parent
    return (block / 'dev').read_text().strip()


def read(group, name):
    return (group / name).read_text().strip()


def foreground():
    pid = run('show', SERVICE.name, '-p', 'MainPID', '--value')
    require(pid != '0' and pid in read(SERVICE / 'foreground', 'cgroup.procs').split(),
            'gateway must be running in foreground')
    return pid


def verify():
    require(run('is-active', UNIT) == 'active' and run('is-enabled', UNIT) == 'enabled',
            'sidecar not active and enabled')
    for name, value in LIMITS.items():
        require(read(SHELL, name) == value, f'wrong agent-shell {name}')
    rows = [line.split() for line in read(SHELL, 'io.max').splitlines()]
    budgets = {d: set(fields) for d, *fields in rows}
    for device in sorted(set(map(disk, PATHS))):
        require({'rbps=83886080', 'wbps=83886080'} <= budgets.get(device, set()),
                f'wrong agent-shell IO for {device}')
    print('verified', foreground(), 'disks', sorted(budgets), 'members', len(read(SHELL, 'cgroup.procs').split()))


def unlimit():
    # Existing commands may still be alive. Do not signal or move them.
    if SHELL.is_dir():
        for name in ('memory.high', 'pids.max'):
            if (SHELL / name).exists():
                (SHELL / name).write_text('max')
        if (SHELL / 'io.max').exists():
            for line in read(SHELL, 'io.max').splitlines():
                (SHELL / 'io.max').write_text(line.split()[0] + ' rbps=max wbps=max')


def remove():
    run('disable', '--now', UNIT)
    unlimit()
    UNIT_FILE.unlink()
    PROGRAM.unlink()
    run('daemon-reload')


def manage(action):
    if action == 'check':
        return verify()
    present = run('show', UNIT, '-p', 'LoadState', '--value') != 'not-found'
    if present:
        require(UNIT_FILE.read_bytes() == (HERE / UNIT).read_bytes()
                and PROGRAM.read_bytes() == SOURCE.read_bytes()
                and not run('show', UNIT, '-p', 'DropInPaths', '--value'),
                'foreign installation; refusing to replace or remove')
        return remove() if action == 'disable' else verify()
    require(action == 'enable', 'not installed')
    pid = foreground()
    require(SERVICE.owner() == 'openclaw' and not read(SERVICE, 'cgroup.procs')
            and {'memory', 'pids', 'io'} <= set(read(SERVICE, 'cgroup.controllers').split()),
            'need delegated memory/io/pids and empty service root')
    list(map(disk, PATHS))
    require(not any(os.path.lexists(p) for p in (PROGRAM, UNIT_FILE, Path(str(UNIT_FILE)+'.d'))),
            'existing sidecar files')
    require(not SHELL.exists() or (read(SHELL, 'memory.high') == read(SHELL, 'pids.max') == 'max'
            and read(SHELL, 'memory.max') == 'max' and not read(SHELL, 'io.max')),
            'existing agent-shell limits')
    if not PROGRAM.parent.exists():
        PROGRAM.parent.mkdir(mode=0o755)
        # Do not inherit the SSH staging umask (often 077) for the service dir.
        # Never relax permissions on an existing operator-owned directory.
        PROGRAM.parent.chmod(0o755)
    require(not PROGRAM.parent.is_symlink() and PROGRAM.parent.stat().st_uid == 0
            and not PROGRAM.parent.stat().st_mode & 0o022, 'unsafe ops directory')
    subprocess.run(['runuser', '-u', 'openclaw', '--', '/usr/bin/test', '-x',
                    str(PROGRAM.parent)], check=True)
    try:
        for src, dst in ((SOURCE, PROGRAM), (HERE / UNIT, UNIT_FILE)):
            with dst.open('xb') as out:
                out.write(src.read_bytes())
            dst.chmod(0o644)
        run('daemon-reload')
        run('enable', '--now', UNIT)
        for i in range(10):
            time.sleep(0.5)
            try:
                verify()
                require(foreground() == pid, 'gateway changed')
                return
            except (RuntimeError, FileNotFoundError, subprocess.CalledProcessError):
                if i == 9:
                    raise
    except BaseException:
        if UNIT_FILE.exists():
            subprocess.run(['systemctl', 'disable', '--now', UNIT], check=False)
        unlimit()
        UNIT_FILE.unlink(missing_ok=True)
        PROGRAM.unlink(missing_ok=True)
        run('daemon-reload')
        raise


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=('enable', 'disable', 'check'))
    with open('/run/v-agent-shell-cgroup.lock', 'a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        manage(parser.parse_args().action)

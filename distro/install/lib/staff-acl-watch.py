#!/usr/bin/env python3
"""Keep the staff workspace usable by both users (V_DUAL_AGENT=1; v-distro staff.mjs).

The Gateway (user openclaw) and the staff agent's exec node (user v-staff) share one workspace through
ACLs. OpenClaw's own file tools create files with mode 0600, and with an ACL the group bits of the mode
are the ACL mask, so v-staff loses its access to every file the agent's write/edit/apply_patch tools
create (test host, 2026-12-09). This watches the workspace (inotify, recursive) and, for each new or
moved-in file or directory, sets both users' entries and recomputes the mask, as `setfacl -m` does.

  staff-acl-watch.py <workspace> <gateway-user> <staff-user>

Runs as root. Never follows symlinks and never leaves the workspace. Prints one line per minute with counts.
"""
import ctypes
import ctypes.util
import os
import struct
import subprocess
import sys
import time

IN_CREATE, IN_MOVED_TO, IN_CLOSE_WRITE = 0x100, 0x80, 0x8
IN_ISDIR, IN_Q_OVERFLOW, IN_IGNORED = 0x40000000, 0x4000, 0x8000
IN_DONT_FOLLOW, IN_ONLYDIR = 0x2000000, 0x1000000
MASK = IN_CREATE | IN_MOVED_TO | IN_CLOSE_WRITE | IN_DONT_FOLLOW | IN_ONLYDIR

libc = ctypes.CDLL(ctypes.util.find_library("c"), use_errno=True)


def main():
    root, gw, staff = os.path.realpath(sys.argv[1]), sys.argv[2], sys.argv[3]
    entries = f"u:{staff}:rwX,u:{gw}:rwX"
    fd = libc.inotify_init1(os.O_CLOEXEC)
    if fd < 0:
        sys.exit(f"inotify_init1 failed: errno {ctypes.get_errno()}")
    wd_path = {}

    def watch(d):
        wd = libc.inotify_add_watch(fd, d.encode(), MASK)
        if wd >= 0:
            wd_path[wd] = d

    def fix(p, is_dir):
        if os.path.islink(p) or not os.path.realpath(p).startswith(root + os.sep):
            return False
        args = ["setfacl", "-m", entries + (f",d:{entries.replace(',', ',d:')}" if is_dir else ""), p]
        return subprocess.run(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0

    def walk(d):
        for cur, dirs, files in os.walk(d, followlinks=False):
            watch(cur)
            fix(cur, True)
            for f in files:
                fix(os.path.join(cur, f), False)

    walk(root)
    print(f"watching {len(wd_path)} directories under {root}", flush=True)
    fixed, last = 0, time.time()
    buf = os.fdopen(fd, "rb", buffering=0)
    while True:
        data = buf.read(65536)
        i = 0
        while i < len(data):
            wd, mask, _cookie, size = struct.unpack_from("iIII", data, i)
            name = data[i + 16:i + 16 + size].rstrip(b"\0").decode(errors="surrogateescape")
            i += 16 + size
            if mask & IN_Q_OVERFLOW:
                walk(root)
                continue
            if mask & IN_IGNORED:
                wd_path.pop(wd, None)
                continue
            base = wd_path.get(wd)
            if not base or not name:
                continue
            p = os.path.join(base, name)
            if mask & IN_ISDIR:
                if mask & (IN_CREATE | IN_MOVED_TO):
                    walk(p)
                    fixed += 1
            elif fix(p, False):
                fixed += 1
        if time.time() - last > 60:
            print(f"fixed {fixed}, watching {len(wd_path)}", flush=True)
            fixed, last = 0, time.time()


if __name__ == "__main__":
    main()

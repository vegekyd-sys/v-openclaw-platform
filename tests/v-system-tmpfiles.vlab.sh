#!/usr/bin/env bash
# Linux candidate only. Route the installer into a disposable fixture.
set -euo pipefail
root=$(mktemp -d "$PWD/tmpfiles-test.XXXXXXXX")
trap 'rm -rf -- "$root"' EXIT
export root
mkdir -p "$root"/{bin,etc/tmpfiles.d,var/lib/v-storage-governance,tmp/openclaw/downloads}
file=$root/etc/tmpfiles.d/tmp.conf
printf '# keep comments\nD /tmp 1777 root root 3d\n' > "$file"
cp "$file" "$root/original"
echo 'd /tmp/openclaw/downloads 0700 - - 2d' > "$root/etc/tmpfiles.d/openclaw-storage.conf"
# No SSH, sudo, mount, or access to the host policy.
cat > "$root/bin/ssh" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
[[ $1 == fixture && $2 == sudo && $3 == -n && $4 == bash && $5 == -s ]]
shift 5
# Refuse any unredirected install path if the installer changes.
sed -e "s|^file=/etc/|file=$root/etc/|" \
    -e "s|mktemp -d /var/|mktemp -d $root/var/|" \
    -e "s|systemd-tmpfiles --cat-config|systemd-tmpfiles --root=$root --cat-config|" > "$root/remote"
if grep -Eq '(^|[= ])/((etc|var)/)' "$root/remote"; then exit 2; fi
bash -s "$@" < "$root/remote"
MOCK
chmod +x "$root/bin/ssh"
export PATH="$root/bin:$PATH"
install_tmp() { bash scripts/install-v-storage-governance.sh fixture --system-tmp "$@"; }
install_tmp
cmp "$root/original" "$file"
echo 'D /tmp 1777 root root 7d' > "$file"
if install_tmp --apply; then exit 1; fi
grep -qx 'D /tmp 1777 root root 7d' "$file"
cp "$root/original" "$file"
echo 'e /tmp - - - 1d' > "$root/etc/tmpfiles.d/conflict.conf"
if install_tmp --apply; then exit 1; fi
cmp "$root/original" "$file"
rm "$root/etc/tmpfiles.d/conflict.conf"
install_tmp --apply
install_tmp --apply
cmp "$root/original" "$root"/var/lib/v-storage-governance/previous-tmp.*/tmp.conf
grep -qx '# keep comments' "$file"
grep -qx 'D /tmp 1777 root root cmBM:3d' "$file"
cp "$file" "$root/installed"
# Scale only the fixture age to seconds. Test real systemd including subrule precedence.
cd "$root/tmp"
mkdir -p openclaw-state-locks-1002 .v-desktop-99/runtime openclaw/.chromium \
  playwright_chromiumdev_profile-test drive-test .com.google.Chrome.test
protected=(openclaw-state-locks-1002/gateway.lock.sqlite job.lock .v-desktop-99/runtime/bus \
  openclaw/.chromium/fontcache xq-weekly-sync.log playwright_chromiumdev_profile-test/db \
  drive-test/db .com.google.Chrome.test/db)
touch reread untouched openclaw/downloads/child unrelated.log "${protected[@]}"
for path in "${protected[@]}" reread unrelated.log; do echo payload > "$path"; done
# Compare #814 and the guarded rule with POSIX record locks held throughout.
echo payload > unprotected.sqlite
sleep 4
# Read normally. touch -a changes ctime as well, masking the regression.
for path in "${protected[@]}" reread unrelated.log unprotected.sqlite; do
  cat "$path" > /dev/null
  [[ $(stat -c %X "$path") -gt $(stat -c %Z "$path") ]]
done
stat -c 'atime=%X ctime=%Z' reread
[[ $(stat -c %X reread) -gt $(stat -c %Z reread) ]]
touch -m -d 2020-01-01 fresh-extract
touch new
sed 's/ 3d$/ 3s/' "$root/original" > "$file"
systemd-tmpfiles --root="$root" --clean
ls -1
[[ -e reread && ! -e untouched && -e openclaw/downloads/child ]]
sed 's/:3d$/:3s/' "$root/installed" > "$file"
python3 - "$root" <<'CHECK'
import fcntl, os, subprocess, sys
lock = "openclaw-state-locks-1002/gateway.lock.sqlite"
with open(lock, "r+") as live, open("unprotected.sqlite", "r+") as control:
    for f in (live, control):
        fcntl.lockf(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
    subprocess.run(["systemd-tmpfiles", "--root=" + sys.argv[1], "--clean"], check=True)
    assert os.fstat(control.fileno()).st_nlink == 0, "unprotected POSIX lock survived"
    assert os.path.samestat(os.stat(lock), os.fstat(live.fileno()))
    print("PASS control unlinked despite POSIX lock, protected inode unchanged")
CHECK
ls -1
for path in "${protected[@]}"; do [[ -e $path ]] || { echo "missing: $path"; exit 1; }; done
[[ ! -e unrelated.log && ! -e reread && -e fresh-extract && -e new && -e openclaw/downloads/child ]]
# Make the post-install effective-rule check fail and require restoration.
cd "$root/.."
cp "$root/original" "$file"
export TMPFILES_BIN=$(command -v systemd-tmpfiles)
cat > "$root/bin/systemd-tmpfiles" <<'FAIL'
#!/usr/bin/env bash
if [[ $* == *--cat-config* ]] && grep -q cmBM "$root/etc/tmpfiles.d/tmp.conf"; then
  echo 'e /tmp - - - 1d'
else
  exec "$TMPFILES_BIN" "$@"
fi
FAIL
chmod +x "$root/bin/systemd-tmpfiles"
if install_tmp --apply; then exit 1; fi
cmp "$root/original" "$file"
echo 'PASS installer guards, rollback copy, atime, ctime and child policy'

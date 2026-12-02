#!/usr/bin/env bash
# Root-only integration test for scripts/v-storage/bind_move.py on a scratch Linux host
# (vlab91), never on V: a loop-mounted ext4 file plays the data disk.
#
#   scp scripts/v-storage/bind_move.py tests/v-bind-move.integration.sh host:/tmp/x/
#   ssh host 'sudo bash /tmp/x/v-bind-move.integration.sh /tmp/x/bind_move.py'
#
# Checks: copy + cutover keep content, hard links, symlinks, ACL-free modes and the
# immutable flag; a writer running through the cutover loses nothing; the path is then on
# the "data disk" with the same realpath; fstab gets exactly one marked entry; rollback
# brings the original back with what was written after the cutover; if the disk is not
# mounted, writes to the path fail instead of landing on the system disk.
set -euo pipefail
tool=${1:?path to bind_move.py}
T=$(mktemp -d /var/tmp/v-bind-move-test.XXXXXX)
fail() { echo "FAIL: $*" >&2; exit 1; }
cleanup() {
  set +e
  for m in "$T/src/data" "$T/disk1"; do mountpoint -q "$m" && umount "$m"; done
  chattr -R -i "$T" 2>/dev/null
  [ -n "${loop:-}" ] && losetup -d "$loop" 2>/dev/null
  rm -rf "$T"
  return 0
}
trap 'kill $writer 2>/dev/null || true; cleanup' EXIT
writer=

truncate -s 512M "$T/disk.img"
mkfs.ext4 -q -F "$T/disk.img"
mkdir -p "$T/disk1" "$T/src/data/sub" "$T/trash" "$T/state" "$T/archive"
chmod 0755 "$T" "$T/src"
loop=$(losetup -f --show "$T/disk.img")
mount "$loop" "$T/disk1"
echo 'UUID=x / ext4 defaults 0 1' > "$T/fstab"
cat > "$T/policy.json" <<EOF
{"binds": {"dest_root": "$T/disk1/openclaw/t0", "trash_root": "$T/trash",
 "items": [{"name": "data", "path": "$T/src/data", "user": "nobody"}]}}
EOF
export V_STORAGE_POLICY=$T/policy.json V_BIND_STATE_DIR=$T/state V_BIND_FSTAB=$T/fstab \
  V_ARCHIVE_LOCK=$T/archive/lock V_ARCHIVE_RECEIPTS=$T/archive/receipts.jsonl \
  V_BIND_DISK_ROOT=$T/disk1 V_BIND_NO_SYSTEMD=1
run() { python3 "$tool" "$@"; }

# content: files, a hard link, a symlink, an immutable file, a file with a space
for i in $(seq 1 200); do head -c $((RANDOM * 3)) /dev/urandom > "$T/src/data/sub/f$i"; done
ln "$T/src/data/sub/f1" "$T/src/data/hard"
ln -s sub/f2 "$T/src/data/link"
echo keep > "$T/src/data/locked"
echo x > "$T/src/data/with space"
chown -R nobody "$T/src/data"
chattr +i "$T/src/data/locked"
chmod 0750 "$T/src/data"
before=$(cd "$T/src/data" && find . -type f -exec sha256sum {} + | sort)

run plan data
run copy data
[ "$(run status | awk '{print $2}')" = copied ] || fail "state after copy"

# a cutover whose verification fails must put everything back
if V_BIND_TEST_FAIL_VERIFY=1 run cutover data; then fail "cutover passed despite a failed verification"; fi
mountpoint -q "$T/src/data" && fail "still mounted after a failed cutover"
[ "$(stat -c %d "$T/src/data")" = "$(stat -c %d /var/tmp)" ] || fail "failed cutover left the path off the system disk"
[ "$(cd "$T/src/data" && find . -type f -exec sha256sum {} + | sort)" = "$before" ] || fail "failed cutover changed content"
grep -q v-bind-move "$T/fstab" && fail "failed cutover left an fstab entry"
[ -z "$(ls -A "$T/trash"/*/ 2>/dev/null)" ] || fail "failed cutover left the original in the trash"
[ "$(run status | awk '{print $2}')" = copied ] || fail "state after a failed cutover"

# a writer keeps creating files through the cutover
( for i in $(seq 1 300); do echo "$i" > "$T/src/data/w$i" 2>/dev/null && echo "$i" >> "$T/written"; sleep 0.01; done ) &
writer=$!
sleep 0.5
V_BIND_HOLD_TRIES=20 V_BIND_HOLD_INTERVAL=0.2 run cutover data || fail "cutover"
wait $writer || true
mountpoint -q "$T/src/data" || fail "not mounted"
[ "$(stat -c %d "$T/src/data")" = "$(stat -c %d "$T/disk1")" ] || fail "path not on the data disk"
[ "$(realpath "$T/src/data/sub/f3")" = "$T/src/data/sub/f3" ] || fail "realpath changed"
[ "$(stat -c %a "$T/src/data")" = 750 ] || fail "mode not kept"
lsattr "$T/src/data/locked" | grep -qE '^....i' || fail "immutable flag lost"
[ "$(stat -c %i "$T/src/data/hard")" = "$(stat -c %i "$T/src/data/sub/f1")" ] || fail "hard link lost"
[ "$(readlink "$T/src/data/link")" = sub/f2 ] || fail "symlink changed"
after=$(cd "$T/src/data" && find . -type f ! -name 'w[0-9]*' -exec sha256sum {} + | sort)
[ "$before" = "$after" ] || { diff <(echo "$before") <(echo "$after") | head; fail "content differs after cutover"; }
run verify data >/dev/null || fail "verify (reconciles late writes)"
while read -r i; do [ -f "$T/src/data/w$i" ] || fail "acknowledged write w$i lost"; done < "$T/written"
echo "writer: $(wc -l < "$T/written")/300 writes acknowledged, all present"
run verify data >/dev/null || fail "verify"
[ "$(grep -c "^$T/disk1/openclaw/t0/data " "$T/fstab")" = 1 ] || fail "fstab entry"
grep -q '^# v-bind-move:data$' "$T/fstab" || fail "fstab marker"
grep -q '"category": "bind:data"' "$T/archive/receipts.jsonl" || fail "receipt"
runuser -u nobody -- sh -c "echo n > '$T/src/data/by-nobody'" || fail "owner cannot write"

# rollback keeps what was written after the cutover
echo late > "$T/src/data/after-cutover"
run rollback data
mountpoint -q "$T/src/data" && fail "still mounted after rollback"
[ "$(cat "$T/src/data/after-cutover")" = late ] || fail "post-cutover write lost in rollback"
grep -q v-bind-move "$T/fstab" && fail "fstab not cleaned"
[ "$(stat -c %d "$T/src/data")" = "$(stat -c %d /var/tmp)" ] || fail "rollback not on system disk"

# cut over again, then simulate a boot without the data disk
run copy data >/dev/null
run cutover data >/dev/null || fail "second cutover"
umount "$T/src/data"
if echo y > "$T/src/data/should-fail" 2>/dev/null; then fail "write to the bare mount point succeeded"; fi
mount --bind "$T/disk1/openclaw/t0/data" "$T/src/data"
[ "$(cat "$T/src/data/after-cutover")" = late ] || fail "data after remount"
echo "PASS v-bind-move integration"

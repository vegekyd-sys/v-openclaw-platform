#!/usr/bin/env bash
# Root-only integration test for scripts/v-storage/bind_move.py on a scratch Linux host
# (vlab91), never on V: a loop-mounted ext4 file plays the data disk.
#
#   scp scripts/v-storage/{bind_move,archive,cos}.py tests/v-bind-move.integration.sh host:/tmp/x/
#   ssh host 'sudo bash /tmp/x/v-bind-move.integration.sh /tmp/x/bind_move.py'
#
# Checks: copy + cutover keep content, hard links, symlinks, ACL-free modes and the
# immutable flag; a writer running through the cutover loses nothing; the path is then on
# the "data disk" with the same realpath; fstab gets exactly one marked entry; rollback
# brings the original back with what was written after the cutover; if the disk is not
# mounted, writes to the path fail instead of landing on the system disk. adopt takes over a
# bind mount made by hand (the 2026-12-14 batch) without touching data; v-archive's bind-t1
# category (archive.py next to bind_move.py) moves an old Codex month, skips it while a
# process holds a file in it, and deletes the original on a later run only after verifying
# again.
set -euo pipefail
tool=${1:?path to bind_move.py}
T=$(mktemp -d /var/tmp/v-bind-move-test.XXXXXX)
fail() { echo "FAIL: $*" >&2; exit 1; }
cleanup() {
  set +e
  for m in "$T/src/data" "$T/src/hand" "$T/sessions/2026/05" "$T/disk1"; do mountpoint -q "$m" && umount "$m"; done
  chattr -R -i "$T" 2>/dev/null
  [ -n "${loop:-}" ] && losetup -d "$loop" 2>/dev/null
  rm -rf "$T"
  return 0
}
trap 'kill $writer $holder 2>/dev/null || true; cleanup' EXIT
holder=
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
# purge: the original leaves the trash only through a clean verify, never with protected files
purge() { python3 - "$tool" <<'PY'
import importlib.util, os, sys
spec = importlib.util.spec_from_file_location("bind_move", sys.argv[1]); B = importlib.util.module_from_spec(spec); spec.loader.exec_module(B)
_, items = B.load_binds()
freed = B.purge_trash(items["data"], 0)
assert freed and freed > 0, freed
assert "trashPurgedAt" in B.load_state()["data"]
PY
}
if purge 2>/dev/null; then fail "purged an original holding an immutable file"; fi
[ -f "$T/trash/$(TZ=Asia/Shanghai date +%Y%m%d)/data/locked" ] || fail "refused purge removed something"
chattr -i "$T/trash/$(TZ=Asia/Shanghai date +%Y%m%d)/data/locked" "$T/src/data/locked"
purge || fail "purge_trash"
[ -z "$(ls -A "$T/trash"/*/ 2>/dev/null)" ] || fail "original still in the trash after purge"
[ "$(cat "$T/src/data/after-cutover")" = late ] || fail "data lost by purge"
run verify data >/dev/null || fail "verify after purge (mount only)"

# adopt: a bind mount made by hand, the way the 2026-12-14 batch did it
mkdir -p "$T/src/hand" "$T/disk1/openclaw/t0/rootmove"
echo h > "$T/src/hand/file"; chown -R nobody "$T/src/hand"
rsync -aHAX "$T/src/hand/" "$T/disk1/openclaw/t0/rootmove/src_hand/"
rm -rf "$T/src/hand"; mkdir "$T/src/hand"; chown nobody "$T/src/hand"
touch "$T/src/hand/hidden-on-root"
mount --bind "$T/disk1/openclaw/t0/rootmove/src_hand" "$T/src/hand"
echo "$T/disk1/openclaw/t0/rootmove/src_hand $T/src/hand none bind,nofail,x-systemd.requires-mounts-for=$T/disk1 0 0" >> "$T/fstab"
cat > "$T/policy.json" <<POLICY
{"binds": {"dest_root": "$T/disk1/openclaw/t0", "trash_root": "$T/trash",
 "items": [{"name": "data", "path": "$T/src/data", "user": "nobody"},
           {"name": "hand", "path": "$T/src/hand", "dest": "rootmove/src_hand", "user": "nobody"}]}}
POLICY
cp "$T/fstab" "$T/fstab.before-adopt"
if run adopt hand; then fail "adopt accepted a mount point that hides data on the system disk"; fi
cmp -s "$T/fstab" "$T/fstab.before-adopt" || fail "refused adopt changed fstab"
umount "$T/src/hand"; rm "$T/src/hand/hidden-on-root"; mount --bind "$T/disk1/openclaw/t0/rootmove/src_hand" "$T/src/hand"
run adopt hand || fail "adopt"
run adopt hand >/dev/null || fail "adopt is not repeatable"
[ "$(grep -c '^# v-bind-move:hand$' "$T/fstab")" = 1 ] || fail "adopt marker"
[ "$(grep -A1 '^# v-bind-move:hand$' "$T/fstab" | tail -1)" = "$T/disk1/openclaw/t0/rootmove/src_hand $T/src/hand none bind,nofail,x-systemd.requires-mounts-for=$T/disk1 0 0" ] || fail "marker is not right above the entry"
[ "$(cat "$T/src/hand/file")" = h ] || fail "adopt touched data"
run verify hand >/dev/null || fail "verify after adopt"
umount "$T/src/hand"
lsattr -d "$T/src/hand" | grep -qE '^....i' || fail "adopt did not make the bare mount point immutable"
if echo y > "$T/src/hand/should-fail" 2>/dev/null; then fail "write to the adopted bare mount point succeeded"; fi
mount --bind "$T/disk1/openclaw/t0/rootmove/src_hand" "$T/src/hand"

# v-archive bind-t1: an old Codex month moves under the same path; the original goes on a later run
archive=$(dirname "$tool")/archive.py
mkdir -p "$T/sessions/2026/05/31" "$T/sessions/2026/12/01" "$T/var-archive"
head -c 200000 /dev/urandom > "$T/sessions/2026/05/31/rollout-a.jsonl"
echo now > "$T/sessions/2026/12/01/rollout-b.jsonl"
chown -R nobody "$T/sessions"
sum5=$(sha256sum < "$T/sessions/2026/05/31/rollout-a.jsonl")
bindt1() { V_ARCHIVE_STATE_DIR=$T/var-archive python3 - "$archive" "$T" "$1" <<'PY'
import importlib.util, json, sys, time
spec = importlib.util.spec_from_file_location("archive", sys.argv[1]); A = importlib.util.module_from_spec(spec); spec.loader.exec_module(A)
cat = {"name": "codex-sessions", "root": sys.argv[2] + "/sessions", "action": "bind-t1", "group": "month-dir", "min_age_days": 3, "min_bytes": 0, "user": "nobody"}
r = A.run(dict(A.DEFAULTS, bucket="unused", cool_hours=float(sys.argv[3]), categories=[cat]), time.time())
print(json.dumps(r)); sys.exit(1 if r["errors"] else 0)
PY
}
# a process holding a file in May keeps it where it is
sleep 600 < "$T/sessions/2026/05/31/rollout-a.jsonl" & holder=$!
out=$(bindt1 24) || fail "bind-t1 run while held: $out"
echo "$out" | grep -q 'codex-sessions:2026-05: held open' || fail "a held month was not skipped: $out"
mountpoint -q "$T/sessions/2026/05" && fail "a held month was moved"
kill $holder; wait $holder 2>/dev/null || true
out=$(bindt1 24) || fail "bind-t1 run: $out"
echo "$out" | grep -q '"codex-sessions:2026-05: bound' || fail "May was not bound: $out"
echo "$out" | grep -q '2026-12' && fail "the current month was touched: $out"
mountpoint -q "$T/sessions/2026/05" || fail "May not mounted"
mountpoint -q "$T/sessions/2026/12" && fail "December mounted"
[ "$(stat -c %d "$T/sessions/2026/05")" = "$(stat -c %d "$T/disk1")" ] || fail "May not on the data disk"
[ "$(sha256sum < "$T/sessions/2026/05/31/rollout-a.jsonl")" = "$sum5" ] || fail "May content"
grep -q '^# v-bind-move:codex-sessions-2026-05$' "$T/fstab" || fail "bind-t1 fstab marker"
day=$(TZ=Asia/Shanghai date +%Y%m%d)
[ -d "$T/trash/$day/codex-sessions-2026-05" ] || fail "original not kept in the trash before the cool-off"
out=$(bindt1 0) || fail "bind-t1 purge run: $out"
echo "$out" | grep -q 'codex-sessions-2026-05 original' || fail "original not purged after the cool-off: $out"
[ -e "$T/trash/$day/codex-sessions-2026-05" ] && fail "original still in the trash"
[ "$(sha256sum < "$T/sessions/2026/05/31/rollout-a.jsonl")" = "$sum5" ] || fail "May content after purge"
run verify codex-sessions-2026-05 >/dev/null || fail "bind_move verify knows the v-archive month (from state)"
run status | grep -q '^codex-sessions-2026-05 live' || fail "status lists the v-archive month"

echo "PASS v-bind-move integration"

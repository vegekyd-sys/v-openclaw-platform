#!/bin/bash
# Run only on a locked test host. No change to the resident gateway or its unit.
set -euo pipefail
test "$(id -u)" = 0 && test -d /root/distro-test.lock
pkg=${1:?extracted v-distro directory}
sandbox=$(mktemp -d /run/v-shell-test.XXXXXXXX)
name=${sandbox##*/}
unit=$name.service
root=/sys/fs/cgroup/system.slice/$unit
main=$(systemctl show openclaw-gateway -p MainPID --value)
admin=(python3 -I "$sandbox/install/agent-shell/manage.py")
cleanup() {
  if test -e "/etc/systemd/system/$name-guard.service"; then "${admin[@]}" disable; fi
  systemctl stop "$unit" || :
  rm -rf -- "$sandbox"
  if [[ -n ${probe:-} ]]; then rm -rf -- "$probe"; fi
}
trap cleanup EXIT
chmod 755 "$sandbox"
mkdir -p "$sandbox/runtime/ops" "$sandbox/install/agent-shell"
cp "$pkg/runtime/ops/v-agent-shell-cgroup.py" "$sandbox/runtime/ops/"
# Namespace only the gateway, unit name and installed path. Use real delegated controllers.
for file in manage.py v-agent-shell-cgroup.service; do
  sed -e "s/openclaw-gateway/$name/g" -e "s/v-agent-shell-cgroup.service/$name-guard.service/g" \
      -e "s|/opt/v-ops|$sandbox/ops|g" "$pkg/install/agent-shell/$file" \
      >"$sandbox/install/agent-shell/${file/v-agent-shell-cgroup.service/$name-guard.service}"
done
probe=$(mktemp -d /var/tmp/v-shell-io.XXXXXXXX)
chown openclaw "$probe"
ln -s "$probe" "$sandbox/probe"
cat >"$sandbox/job.cjs" <<'NODE'
const cp = require('node:child_process');
const dir = __dirname + '/probe';
process.on('SIGWINCH', () => cp.spawn('/bin/bash', ['--noprofile','--norc','-c', `
  set -eu
  cd "${dir}"
  sleep 2
  cat /proc/self/cgroup > group
  dd if=/dev/zero of=data bs=1M count=96 oflag=direct 2>write
  dd if=data of=/dev/null bs=1M iflag=direct 2>read
  touch done
`]));
const spawn = () => cp.spawn('/bin/bash', ['--noprofile','--norc','-c',
    'sleep 120 & wait # synthetic-argument-canary']);
spawn();
process.on('SIGUSR2', spawn);
setInterval(()=>{}, 1000);
NODE
systemd-run --unit="$unit" -p User=openclaw -p Delegate=memory -p DelegateSubgroup=foreground \
  -p MemoryMax=27G -p MemoryHigh=infinity /opt/v/node/current/bin/node "$sandbox/job.cjs"
sleep 1
pid=$(systemctl show "$unit" -p MainPID --value)
umask 077
test "$(wc -l <"$root/foreground/cgroup.procs")" -ge 3
"${admin[@]}" enable
"${admin[@]}" enable
check() {
  for attempt in {1..12}; do
    if test -f "$root/agent-shell/cgroup.procs" && test "$(wc -l <"$root/agent-shell/cgroup.procs")" -ge "$1"; then break; fi
    sleep .5
  done
  "${admin[@]}" check
  test "$(wc -l <"$root/agent-shell/cgroup.procs")" -ge "$1"
  test "$(cat "$root/foreground/cgroup.procs")" = "$pid"
  test "$(cat "$root/memory.max")" = 28991029248
  test "$(cat "$root/foreground/memory.high")" = max
  test -z "$(cat "$root/foreground/io.max")"
  cat "$root/agent-shell/io.max"
}
check 2
kill -USR2 "$pid"
check 4
kill -WINCH "$pid"
for attempt in {1..30}; do test ! -f "$probe/done" || break; sleep .5; done
test -f "$probe/done"
grep -F "/$unit/agent-shell" "$probe/group"
tail -n1 "$probe/write" "$probe/read"
awk '/copied/ { if ($(NF-3) < 0.9) exit 1; n++ } END { if(n != 2) exit 1 }' "$probe/write" "$probe/read"
systemctl restart "$unit"
pid=$(systemctl show "$unit" -p MainPID --value)
check 2
if journalctl -u "$name-guard" --no-pager | grep -F synthetic-argument-canary; then exit 1; fi
"${admin[@]}" disable
test "$(cat "$root/agent-shell/memory.high")" = max
test "$(cat "$root/agent-shell/pids.max")" = max
test -z "$(cat "$root/agent-shell/io.max")"
test "$(systemctl show "$unit" -p MainPID --value)" = "$pid"
test "$(systemctl show openclaw-gateway -p MainPID --value)" = "$main"
echo 'PASS: startup, idempotence, live migration, gateway restart, log privacy, rollback, resident PID'

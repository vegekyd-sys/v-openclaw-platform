#!/usr/bin/env bash
# Install ops/v-storage-governance on V (the daily 04:00 snapshot and package-cache retention).
#
#   scripts/install-v-storage-governance.sh v            # plan: show the diff against V, run --audit
#   scripts/install-v-storage-governance.sh v --apply    # install, keep the old copy, run --audit
#
#   scripts/install-v-storage-governance.sh v --system-tmp [--apply]  # host /tmp only
#
# --apply copies the old files to /var/lib/v-storage-governance/previous-<ts>/ first, so
#   sudo cp -a /var/lib/v-storage-governance/previous-<ts>/lib/. /usr/local/lib/v-storage-governance/
# puts them back. It never deletes anything itself and never starts the service:
# the next 04:00 timer run is the first one that applies. --audit is read-only.
#
# It also installs /etc/tmpfiles.d/v-workspace-tmp.conf (14-day cleanup of the agent
# workspace tmp/, run by the stock systemd-tmpfiles-clean.timer at 22:52) and prints
# what that rule would remove today. Remove the file to turn the rule off.
set -euo pipefail

host=${1:?usage: install-v-storage-governance.sh <ssh-host> [--system-tmp] [--apply]}
apply=${2:-}
repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
src="$repo_root/ops/v-storage-governance"
lib=/usr/local/lib/v-storage-governance
unit=/etc/systemd/system/v-storage-governance.service
tmpfiles=/etc/tmpfiles.d/v-workspace-tmp.conf
wstmp=/home/openclaw/makaron-openclaw/.openclaw-local/workspace/tmp

# Host /tmp has a separate approval boundary. Never change it on a normal --apply.
# This mode skips the workspace scan and the rest of the governance install.
if [[ $apply == --system-tmp ]]; then
  mode=${3:---plan}
  [[ $# -le 3 && ( $mode == --plan || $mode == --apply ) ]] || exit 2
  policy=$(grep -Ev '^[[:space:]]*(#|$)' "$src/tmpfiles/tmp.conf")
  [[ ${policy%%$'\n'*} == 'D /tmp 1777 root root cmBM:3d' ]] || exit 2
  grep -Fxq 'x /tmp/openclaw-state-locks-*' <<<"$policy" || exit 2
  encoded=$(printf '%s' "$policy" | base64 | tr -d '\n')
  ssh "$host" sudo -n bash -s -- "$mode" "$encoded" <<'REMOTE'
set -euo pipefail
file=/etc/tmpfiles.d/tmp.conf
old='D /tmp 1777 root root 3d'
new=$(printf '%s' "$2" | base64 -d)
[[ -f $file && ! -L $file ]] || exit 1
# Reject a changed local override or another effective rule for the same path.
rules() {
  systemd-tmpfiles --cat-config | awk -v policy="$new" '
    BEGIN {
      n=split(policy, lines, "\n")
      for (i=1; i<=n; ++i) { split(lines[i], fields, " "); paths[fields[2]]=1 }
    }
    $1 !~ /^#/ && ($2 in paths) { $1=$1; print }'
}
current=$(grep -Ev '^[[:space:]]*(#|$)' "$file")
if [[ $current != "$(rules)" || ( $current != "$old" && $current != "$new" ) ]]; then
  echo 'Unexpected /tmp policy. Review tmpfiles.d before proceeding.' >&2
  exit 1
fi
if [[ $current == "$new" ]]; then echo "Already configured: $new"; exit 0; fi
printf '%s\n' "- $old"
printf '%s\n' "$new" | sed 's/^/+ /'
[[ $1 == --apply ]] || exit 0
[[ $(systemd-tmpfiles --version | awk 'NR==1 {print $2}') -ge 255 ]] || exit 1
backup=$(mktemp -d /var/lib/v-storage-governance/previous-tmp.XXXXXXXX)
cp -a "$file" "$backup/"
echo "Backup: $backup/tmp.conf"
stage=$(mktemp "$file.XXXXXXXX")
trap 'rm -f -- "$stage"' EXIT
awk -v old="$old" '$0 != old' "$backup/tmp.conf" > "$stage"
printf '\n%s\n' "$new" >> "$stage"
chmod 0644 "$stage"
cmp -s "$file" "$backup/tmp.conf"
mv -fT "$stage" "$file"
if [[ $(rules) != "$new" ]]; then
  cp -a "$backup/tmp.conf" "$file"
  echo 'Effective /tmp rule mismatch. Restored previous file.' >&2
  exit 1
fi
echo "Installed: $new"
REMOTE
  exit 0
fi
[[ $# -le 2 && ( -z $apply || $apply == --apply ) ]] || exit 2

stage=$(ssh "$host" 'mktemp -d')
trap 'ssh "$host" "rm -rf -- $stage"' EXIT
scp -q "$src"/core.mjs "$src"/maintain.mjs "$src"/package-cache.mjs "$src"/policy.json \
  "$src"/systemd/v-storage-governance.service "$src"/tmpfiles/v-workspace-tmp.conf "$host:$stage/"

ssh "$host" bash -s -- "$stage" "$lib" "$unit" "$tmpfiles" "$wstmp" <<'REMOTE'
stage=$1 lib=$2 unit=$3 tmpfiles=$4 wstmp=$5
for f in core.mjs maintain.mjs package-cache.mjs policy.json; do sudo diff -u "$lib/$f" "$stage/$f" || true; done
sudo diff -u "$unit" "$stage/v-storage-governance.service" || true
if [ -e "$tmpfiles" ]; then sudo diff -u "$tmpfiles" "$stage/v-workspace-tmp.conf" || true; else echo "(new) $tmpfiles"; fi
# What the tmpfiles rule would remove today: files whose mtime and ctime are both 14+ days old.
sudo ionice -c3 nice -n19 find "$wstmp" -xdev -type f -mtime +14 -ctime +14 -printf '%s\n' |
  awk '{s+=$1;n++} END{printf "tmpfiles rule would remove %d files, %.2f GB today\n",n,s/1e9}'
REMOTE

if [ "$apply" = "--apply" ]; then
  ssh "$host" bash -s -- "$stage" "$lib" "$unit" "$tmpfiles" "$wstmp" <<'REMOTE'
set -euo pipefail
stage=$1 lib=$2 unit=$3 tmpfiles=$4 wstmp=$5
prev=/var/lib/v-storage-governance/previous-$(date +%Y%m%dT%H%M%S)
sudo install -d -m 0700 "$prev/lib"
sudo cp -a "$lib/." "$prev/lib/"
sudo cp -a "$unit" "$prev/"
if [ -e "$tmpfiles" ]; then sudo cp -a "$tmpfiles" "$prev/"; fi
for f in core.mjs maintain.mjs package-cache.mjs policy.json; do sudo install -m 0644 -o root -g root "$stage/$f" "$lib/$f"; done
sudo install -m 0644 -o root -g root "$stage/v-storage-governance.service" "$unit"
sudo install -m 0644 -o root -g root "$stage/v-workspace-tmp.conf" "$tmpfiles"
sudo systemctl daemon-reload
# The rule must be the one systemd-tmpfiles actually resolves for that path.
sudo systemd-tmpfiles --cat-config | grep -F -- "$wstmp" | grep -q 'cmBM:14d'
echo "installed, previous copy in $prev"
REMOTE
  run=$lib/maintain.mjs
else
  # Plan mode: audit the staged copy, not the installed one.
  run=$stage/maintain.mjs
fi

# Read-only: lists what the next run would remove; deletes nothing.
ssh "$host" "sudo ionice -c3 nice -n19 /opt/node-v22.23.1/bin/node $run --audit" | /usr/bin/env node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const r=JSON.parse(s);
const sum=r.actions.reduce((n,a)=>n+a.bytes,0);
console.log(JSON.stringify({level:r.level,error:r.error,wouldRemove:r.actions.length,wouldRemoveGB:+(sum/1e9).toFixed(2),
skipped:r.skipped.reduce((m,x)=>(m[x.reason]=(m[x.reason]||0)+1,m),{})},null,1));});'

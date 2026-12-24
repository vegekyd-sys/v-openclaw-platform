#!/usr/bin/env bash
# Go back to the previous release (/opt/v/previous).
#
#   sudo /opt/v/current/install/rollback.sh [--restore-state DIR | --latest-snapshot]
#
# Same OpenClaw schema on both releases: code only, conversations since the
# update are kept. Different schema: refused unless a state snapshot is given,
# because the newer release may have migrated the databases.
set -euo pipefail
PREFIX="${V_PREFIX:-/opt/v}"
RESTORE=""
while [ $# -gt 0 ]; do
  case "$1" in
    --restore-state) RESTORE="$2"; shift 2 ;;
    --latest-snapshot) RESTORE="$(ls -1d /var/backups/v/[0-9]*/ 2>/dev/null | sort | tail -1 || :)"
      RESTORE="${RESTORE%/}"
      [ -n "$RESTORE" ] || { echo "no full snapshot; use plain rollback.sh for compact updates" >&2; exit 1; }
      for dir in /var/backups/v/compact/[0-9]*/; do
        [ -d "$dir" ] || continue
        if [[ "$(basename "$dir")" > "$(basename "$RESTORE")" ]]; then
          echo "newer compact checkpoint exists; refusing stale full restore, use plain rollback.sh" >&2
          exit 1
        fi
      done
      shift ;;
    -h|--help) sed -n '2,9p' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
done
die() { echo "rollback: $*" >&2; exit 1; }
[ "$(id -u)" -eq 0 ] || die "run as root (sudo)"
. "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/lib/inside-gateway.sh"
v_refuse_inside_gateway rollback "$(readlink -f "${BASH_SOURCE[0]}")${RESTORE:+ --restore-state $RESTORE}"
NODE="$PREFIX/node/current/bin/node"
# This script's own release (resolved now: the current symlink moves below).
SELF_VCTL="$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/lib/vctl.mjs"
CHECK="$("$NODE" "$PREFIX/current/install/lib/vctl.mjs" rollback-check)"
echo "$CHECK"
PREV="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["previous"])' "$CHECK")"
CODE_ONLY="$(python3 -c 'import json,sys; print(int(json.loads(sys.argv[1])["codeOnly"]))' "$CHECK")"
if [ "$CODE_ONLY" -eq 0 ] && [ -z "$RESTORE" ]; then
  die "the two releases use different OpenClaw schemas; pass --restore-state <snapshot> (see /var/backups/v)"
fi
if [ -n "$RESTORE" ] && [ ! -f "$RESTORE/state.tar" ]; then
  die "not a full state snapshot; for a compact update use rollback.sh without --restore-state"
fi
systemctl stop v-memory-indexer.service 2>/dev/null || true
systemctl stop openclaw-gateway.service
FP="/var/lib/v-distro/rollback-fingerprint.json"
"$NODE" "$SELF_VCTL" fingerprint "$FP"
"$NODE" "$PREFIX/releases/$PREV/install/lib/vctl.mjs" switch "$PREV"
VCTL=("$NODE" "$PREFIX/current/install/lib/vctl.mjs")
[ -z "$RESTORE" ] || "${VCTL[@]}" restore "$RESTORE"
# Probes run after the snapshot name sessions the snapshot does not have: move their records aside.
[ -z "$RESTORE" ] || "$NODE" "$SELF_VCTL" evidence-trim "$RESTORE"
"$NODE" "$SELF_VCTL" rollback-configure
"${VCTL[@]}" units
# OpenClaw's npm plugins (feishu, codex, providers) link node_modules/openclaw to a release's core and are
# not in snapshots; after a restore the older Gateway does not repoint them, and Codex is then unavailable.
"$NODE" "$SELF_VCTL" peer-links
ln -sfn "$PREFIX/current/install/v-ctl" /usr/local/bin/v-ctl
# Before the Gateway starts: once it runs, the Agent's background work writes the workspace (update.sh).
# A loss is reported at the end; the Gateway still comes back on the release rolled back to.
FP_OK=1
[ -n "$RESTORE" ] || "$NODE" "$SELF_VCTL" fingerprint --compare "$FP" || FP_OK=0
systemctl start openclaw-gateway.service
"${VCTL[@]}" health --deadline-ms 600000
"$NODE" "$SELF_VCTL" overlay-plugins --restart
"$NODE" "$SELF_VCTL" peer-links --dry-run
"${VCTL[@]}" probe --check-history --history-only
# One real turn on the release rolled back to (the history check alone passed with Codex unavailable).
PROBE_OK=1; "${VCTL[@]}" probe || PROBE_OK=0
[ -n "$RESTORE" ] || "$NODE" "$SELF_VCTL" fingerprint --compare "$FP" --running || FP_OK=0
# The workspace's system files go back with the code (the newer vctl knows how; the older may not).
"$NODE" "$SELF_VCTL" workspace-update --target "$PREFIX/current" || echo "warning: workspace not rolled back; run: v-ctl workspace-update" >&2
"${VCTL[@]}" desktop-services 2>/dev/null || "$NODE" "$SELF_VCTL" desktop-services || true
# The staff exec node (V_DUAL_AGENT=1) follows the code: a release without it runs one agent, so the node goes.
if [ -d "$PREFIX/current/install/systemd/staff" ]; then "${VCTL[@]}" staff-services || echo "warning: staff exec node not brought in line; run: v-ctl staff-services" >&2
elif [ -f /etc/systemd/system/v-staff-node.service ]; then
  for u in v-staff-node.service v-staff-acl.service; do systemctl disable -q --now "$u" || true; rm -f "/etc/systemd/system/$u"; done; systemctl daemon-reload
fi
# V Browser follows the code: the older release's own (installed into it if needed), or removed when it has none.
"${VCTL[@]}" vbrowser-services 2>/dev/null || "$NODE" "$SELF_VCTL" vbrowser-services || echo "warning: V Browser not brought in line; run: v-ctl vbrowser-services" >&2
systemctl start v-memory-indexer.service || true
# The usage page follows the code: the older release's own, or its units removed (data kept) when it has none.
"${VCTL[@]}" usage-services 2>/dev/null || "$NODE" "$SELF_VCTL" usage-services || echo "warning: usage page not brought in line; run: v-ctl usage-services" >&2
"${VCTL[@]}" status
[ "$FP_OK" -eq 1 ] || die "rolled back to $PREV, but workspace files or databases changed: see fingerprint-compare above (before: $FP)"
[ "$PROBE_OK" -eq 1 ] || die "rolled back to $PREV, but the probe turn failed: journalctl -u openclaw-gateway --since -10min"
echo "rolled back to $PREV"

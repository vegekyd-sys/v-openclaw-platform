#!/usr/bin/env bash
# Update an installed V to this package (run from the NEW package, unpacked).
#
#   sudo v-distro-<new>/install/update.sh [--registry URL] [--kit DIR] [--env-file FILE] [--probe] [--compact] [--no-auto-rollback]
#
# --registry defaults to install.env V_NPM_REGISTRY (set by install.sh --registry). --kit: the new
# package's deployment kit (distro/build/offline-kit.sh); without it, the kit recorded at install
# time (V_KIT_DIR) is used if it is still there (its skills may then be older than this package's).
#
# --compact: same-schema code upgrades only; keep data in place and checkpoint config + primary SQLite files.
# Order: verify -> install the new release next to the old one (service still up)
# -> stop -> snapshot state to /var/backups/v -> switch current -> regenerate
# config and units -> start -> health -> earlier probe sessions still readable
# (and, with --probe, one new real turn). Any failure after the stop puts the old
# release back (compact: keep live data, restore config only). Workspace, sessions, memory and secrets are kept.
set -euo pipefail
ARGS="$*"
PKG_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PREFIX="${V_PREFIX:-/opt/v}"
REGISTRY="" ENV_FILE="" PROBE=0 AUTO_ROLLBACK=1 SKIP_TOOLS=0 KIT="" MODE=full
while [ $# -gt 0 ]; do
  case "$1" in
    --registry) REGISTRY="$2"; shift 2 ;;
    --kit) KIT="$(cd "$2" && pwd)"; shift 2 ;;
    --env-file) ENV_FILE="$2"; shift 2 ;;
    --compact) MODE=compact; shift ;;
    --probe) PROBE=1; shift ;;
    --skip-tools) SKIP_TOOLS=1; shift ;;
    --no-auto-rollback) AUTO_ROLLBACK=0; shift ;;
    -h|--help) sed -n '2,14p' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
done
say() { printf '\n== %s\n' "$*"; }
die() { echo "update: $*" >&2; exit 1; }
[ "$(id -u)" -eq 0 ] || die "run as root (sudo)"
. "$PKG_DIR/install/lib/inside-gateway.sh"
v_refuse_inside_gateway update "$PKG_DIR/install/update.sh${ARGS:+ $ARGS}"
[ -L "$PREFIX/current" ] || die "no installed V at $PREFIX (use install.sh)"
NODE="$PREFIX/node/current/bin/node"
NEW_VCTL=("$NODE" "$PKG_DIR/install/lib/vctl.mjs")

if [ "$MODE" = compact ]; then
  [ -z "$ENV_FILE$KIT" ] || die "--compact cannot change settings or kit"
  [ "$AUTO_ROLLBACK" -eq 1 ] || die "--compact requires auto rollback"
fi
say "Verify package"
"${NEW_VCTL[@]}" verify "$PKG_DIR"
NEW="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' "$PKG_DIR/manifest.json")"
OLD="$(basename "$(readlink "$PREFIX/current")")"
OLD_PREV="$(readlink "$PREFIX/previous" 2>/dev/null || true)"
[ "$NEW" != "$OLD" ] || die "$NEW is already the current release"
NEED_NODE="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["node"]["version"])' "$PKG_DIR/runtime/tools.json")"
[ -x "$PREFIX/node/v$NEED_NODE/bin/node" ] || die "this package needs Node $NEED_NODE; run its install.sh instead (it keeps state)"

[ -n "$REGISTRY" ] || REGISTRY="$(sed -n 's/^V_NPM_REGISTRY=//p' /etc/v/install.env 2>/dev/null | tail -1)"
. "$PKG_DIR/install/lib/kit.sh"
[ -n "$KIT" ] || KIT="$(v_recorded_kit)"
if [ -n "$KIT" ]; then
  say "Deployment kit"
  v_use_kit "$KIT"
  if [ "$MODE" = full ]; then
    sed -i '/^V_KIT_DIR=/d' /etc/v/install.env; echo "V_KIT_DIR=$KIT" >> /etc/v/install.env
  fi
fi

say "Install $NEW next to $OLD (service keeps running)"
args=(install-release "$PKG_DIR")
[ -z "$REGISTRY" ] || args+=(--registry "$REGISTRY")
[ "$SKIP_TOOLS" -eq 0 ] || args+=(--skip-tools)
"${NEW_VCTL[@]}" "${args[@]}"
[ -z "$ENV_FILE" ] || "${NEW_VCTL[@]}" split-env "$ENV_FILE"
if grep -q '^CLOUDFLARE_TUNNEL_TOKEN=.' /etc/v/secrets.env; then
  . "$PKG_DIR/install/lib/cloudflared-package.sh"
  v_cloudflared_package "$PKG_DIR"
fi
if grep -qx 'V_DESKTOP=1' /etc/v/install.env && ! command -v Xtigervnc >/dev/null; then
  say "Desktop packages (V_DESKTOP=1 is new on this machine)"
  . "$PKG_DIR/install/lib/desktop-packages.sh"
  v_desktop_packages
fi
if grep -qx 'V_BROWSER=1' /etc/v/install.env; then
  say "V Browser into $NEW (service keeps running)"
  . "$PKG_DIR/install/lib/vbrowser-packages.sh"
  v_vbrowser_packages
  args=(install-vbrowser --release "$NEW")
  [ -z "$REGISTRY" ] || args+=(--registry "$REGISTRY")
  "${NEW_VCTL[@]}" "${args[@]}"
fi

# Keep partial checkpoints outside the full snapshot namespace (including older rollback.sh).
BASE=/var/backups/v
[ "$MODE" = full ] || BASE="$BASE/compact"
SNAP="$BASE/$(date +%Y%m%d-%H%M%S)-$OLD"
checkpoint() {
  python3 "$PKG_DIR/install/lib/update-space.py" "$1" "$MODE" "$PREFIX/releases/$OLD" "$PREFIX/releases/$NEW" "$SNAP"
}
checkpoint check
say "Wait until no turn or scheduled run is in flight (at most ${V_UPDATE_IDLE_TIMEOUT_S:-900} s)"
IDLE="$("${NEW_VCTL[@]}" wait-idle --timeout-s "${V_UPDATE_IDLE_TIMEOUT_S:-900}" --strict)"
printf '%s\n' "$IDLE"
printf '%s' "$IDLE" | python3 -c 'import json,sys; sys.exit(json.load(sys.stdin).get("idle") is not True)' || die "not confirmed idle; services left running"

# A failed checkpoint/fingerprint must not strand the old service offline.
recover_before_switch() {
  local rc=$?
  trap - EXIT
  if [ "$(basename "$(readlink "$PREFIX/current")")" = "$OLD" ]; then
    echo "update: pre-switch failure; bringing $OLD back" >&2
    systemctl start openclaw-gateway.service || echo "CRITICAL: gateway restart failed" >&2
    if [ "$INDEXER" = active ]; then systemctl start v-memory-indexer.service || echo "indexer restart failed" >&2; fi
  fi
  exit "$rc"
}
say "Stop and snapshot"
INDEXER="$(systemctl is-active v-memory-indexer.service || :)"
trap recover_before_switch EXIT
if [ "$INDEXER" = active ]; then systemctl stop v-memory-indexer.service; fi
systemctl stop openclaw-gateway.service
if [ "$MODE" = compact ]; then
  checkpoint save
else
  "$NODE" "$PREFIX/current/install/lib/vctl.mjs" snapshot "$SNAP"
fi
"${NEW_VCTL[@]}" fingerprint "$SNAP/fingerprint.json"

rollback() {
  set -e
  echo "update: $1; going back to $OLD with the state snapshot $SNAP" >&2
  systemctl stop openclaw-gateway.service
  "$NODE" "$PREFIX/releases/$OLD/install/lib/vctl.mjs" switch "$OLD" || exit 1
  if [ "$MODE" = compact ]; then
    checkpoint restore-config || { echo "CRITICAL: compact config recovery failed; inspect $SNAP" >&2; exit 1; }
  else
    "$NODE" "$PREFIX/current/install/lib/vctl.mjs" restore "$SNAP" || exit 1
    "${NEW_VCTL[@]}" evidence-trim "$SNAP"
  fi
  "${NEW_VCTL[@]}" rollback-configure
  "$NODE" "$PREFIX/current/install/lib/vctl.mjs" units
  "${NEW_VCTL[@]}" peer-links
  systemctl start openclaw-gateway.service
  "$NODE" "$PREFIX/current/install/lib/vctl.mjs" health --deadline-ms 600000
  "${NEW_VCTL[@]}" overlay-plugins --restart
  "$NODE" "$PREFIX/current/install/lib/vctl.mjs" probe --check-history --history-only
  # Releases before the desktop part have no desktop-services; the units they wrote are enough then.
  "$NODE" "$PREFIX/current/install/lib/vctl.mjs" desktop-services 2>/dev/null || true
  # Releases before the dual agent have no staff-services; their units leave the staff node out.
  "$NODE" "$PREFIX/current/install/lib/vctl.mjs" staff-services 2>/dev/null || true
  # A release before V Browser has no vbrowser-services; the new vctl then removes V Browser's units.
  "$NODE" "$PREFIX/current/install/lib/vctl.mjs" vbrowser-services 2>/dev/null || "${NEW_VCTL[@]}" vbrowser-services || true
  # Follow the old workspace policy (compact runs all failure gates before workspace-update).
  "${NEW_VCTL[@]}" workspace-update --target "$PREFIX/current" >/dev/null 2>&1 || true
  # The failed release must not become the rollback target.
  if [ -n "$OLD_PREV" ]; then ln -sfn "$OLD_PREV" "$PREFIX/previous"; else rm -f "$PREFIX/previous"; fi
  systemctl start v-memory-indexer.service || echo "warning: indexer restart failed" >&2
  echo "update: back on $OLD; $NEW stays installed under $PREFIX/releases for inspection" >&2
  exit 1
}
fail() { if [ "$AUTO_ROLLBACK" -eq 1 ]; then rollback "$1"; else die "$1 (no automatic rollback; run rollback.sh --restore-state $SNAP)"; fi; }

say "Switch to $NEW"
"${NEW_VCTL[@]}" switch "$NEW"
trap - EXIT
VCTL=("$NODE" "$PREFIX/current/install/lib/vctl.mjs")
ln -sfn "$PREFIX/current/install/v-ctl" /usr/local/bin/v-ctl || fail "v-ctl link failed"
"${VCTL[@]}" configure || fail "configure failed"
"${VCTL[@]}" units || fail "units failed"
# The npm plugins (feishu, codex, providers) in the state dir still link the old release's core.
"${VCTL[@]}" peer-links || fail "plugins could not be linked to $NEW"
# Nothing above may touch the workspace or the databases; check before the Gateway starts, because once
# it runs the Agent's own background work (cron, meeting follow-up) writes the workspace (车脉 2026-12-08).
"${VCTL[@]}" fingerprint --compare "$SNAP/fingerprint.json" || fail "workspace or databases changed"

say "Start"
systemctl start openclaw-gateway.service || fail "start failed"
"${VCTL[@]}" health --deadline-ms 600000 || fail "not healthy"
"${VCTL[@]}" overlay-plugins --restart || fail "could not lay V's plugin bytes over OpenClaw's install"
# Test hook for the rollback path (distro/build/smoke): pretend the new release is unhealthy.
[ "${V_DISTRO_TEST_FAIL:-}" != health ] || fail "injected failure (V_DISTRO_TEST_FAIL=health)"
"${VCTL[@]}" desktop-services || fail "desktop services did not come back"
"${VCTL[@]}" staff-services || fail "the staff agent's exec node did not come back"
"${VCTL[@]}" vbrowser-services || fail "V Browser did not come back"
"${VCTL[@]}" probe --check-history --history-only || fail "earlier sessions are not readable"
# With the Gateway up: databases still there; workspace files the Agent changed since are only listed.
"${VCTL[@]}" fingerprint --compare "$SNAP/fingerprint.json" --running || fail "databases missing after start"
if [ "$PROBE" -eq 1 ]; then "${VCTL[@]}" probe --check-history || fail "probe failed"; fi
# Then the workspace's system files follow the release (three-way; the owner's files and edits stay).
"${VCTL[@]}" workspace-update || echo "warning: workspace not updated; rerun: v-ctl workspace-update" >&2
systemctl start v-memory-indexer.service || echo "warning: memory indexer did not start" >&2
# A key added or removed since the last configure changes the embedding provider; rebuild the index now.
"${VCTL[@]}" memory-check || echo "warning: memory index not current; rerun: v-ctl memory-check" >&2
"${VCTL[@]}" install-skills || echo "warning: global skills were not all installed; rerun: v-ctl install-skills" >&2
if [ -f /etc/systemd/system/v-cloudflared.service ]; then systemctl enable -q v-cloudflared.service; systemctl restart v-cloudflared.service || echo "warning: Cloudflare tunnel did not start" >&2; fi
# The usage page follows the release (collector code, page re-deployed); turned on here when V_USAGE=1 is new.
"${VCTL[@]}" usage-services || echo "warning: usage page not brought in line; rerun: v-ctl usage-services" >&2
"${VCTL[@]}" status
say "Updated $OLD -> $NEW. $MODE checkpoint kept at $SNAP; rollback.sh goes back."

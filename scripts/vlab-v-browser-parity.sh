#!/usr/bin/env bash
# Bring shared VLab's V Browser stack to the same shape as production V.
#
# V:    Broker (server.js 2544ee7e) -> Browser Gateway relays 127.0.0.1:23901-23916
#       -> nginx facade 100.82.39.107:24901-24916 -> main + Worker config profiles
#       vbrowser-01..16 (cdpUrl with ${V_BROWSER_RELAY_TOKEN}), plugin prefix vbrowser-.
# VLab before this script: old Broker server.js, no facade, no profiles, plugin
# prefix vlab- with auto-acquire on, so a real V Browser turn could not route at all.
#
# Run on the VLab host as root, with the integration lease held:
#   ssh vlab91 'sudo env PLUGIN_TGZ=/tmp/x.tgz SERVER_JS=/tmp/server.js VERSION=0.4.7 bash -s apply' < scripts/vlab-v-browser-parity.sh
#   ssh vlab91 'sudo env BACKUP=<dir> bash -s undo' < scripts/vlab-v-browser-parity.sh
# Neither mode restarts the shared Gateway; do that once, in the same window.
#
# Releases since 0.5.0 (docs/v-browser-0.5.0-release-20261201.md) install the
# way V does (v-browser scripts/v-production-v-browser-0.5.0.sh): a new release
# directory beside the current one, then only a pointer switches (a Broker
# systemd drop-in; plugins.load.paths in main and Worker config), so each step
# has a one-line undo. Same kit, extension package and Broker settings as V; the
# Broker keeps VLab's interpreter, ports, state and token files.
#   KIT  git -C <v-browser> archive --prefix=kit/ <commit> broker openclaw-plugin package.json package-lock.json | gzip -n
#   ZIP  the self-distributed extension package V's Broker serves (store key inside)
#   ssh vlab91 'sudo bash -s release-status' < scripts/vlab-v-browser-parity.sh       # read-only
#   ssh vlab91 'sudo env KIT=/tmp/kit.tgz ZIP=/tmp/ext.zip RELEASE=0.5.0-20261201 [PARTS=plugin] bash -s release-stage' < ...
#   ssh vlab91 'sudo env RELEASE=0.5.0-20261201 bash -s release-broker' < ...   # restarts only the Broker
#   ssh vlab91 'sudo env RELEASE=0.5.0-20261201 bash -s release-plugin' < ...   # shared Gateway stopped
#   undo: release-plugin-undo (Gateway stopped, then start it), release-broker-undo
# PARTS=plugin|broker|both (default both) limits what release-stage creates. For
# 0.5.0 VLab's Broker code was already synced in place to V's bytes on 2026-12-01
# 13:13 (/srv/vlab-browser/app/broker); release-broker then only moves VLab onto
# V's layout and settings (package.json 0.5.0 so it reports brokerVersion 0.5.0,
# extension 0.3.0, identity "V"). Neither changes VLab's Broker code back.
set -euo pipefail
MODE="${1:?apply|undo|release-status|release-stage|release-broker|release-broker-undo|release-plugin|release-plugin-undo}"
INSTANCE=/srv/vlab-production-mirror/labs/instances/db91-parity
CONFIG_DIR=$INSTANCE/state/shared-vlab-20260909-v3
MAIN=$CONFIG_DIR/openclaw.json
WORKER=$CONFIG_DIR/worker-openclaw.json
RELEASES=$INSTANCE/capability-alignment-20260911/plugin-sources/opt/v-browser/releases
BROKER_SERVER=/srv/vlab-browser/app/broker/server.js
RELAY_SECRET=/srv/vlab-browser/state/credentials/browser-extension-relay.secret
RELAY_ENV=/etc/v-browser/extension-relay.env
DROPIN=/etc/systemd/system/openclaw-vlab-production-mirror-v8.service.d/96-v-browser-relay.conf
FACADE_CONF=/etc/v-browser/nginx-cdp-facade.conf
FACADE_UNIT=/etc/systemd/system/v-browser-cdp-facade.service
FACADE_HOST=100.75.190.64
GW_USER=lab-db91-parity

# ---------------------------------------------------------------- releases (0.5.0+)
VLAB_GATEWAY=openclaw-vlab-production-mirror-v8.service
BROKER_ROOT=/srv/vlab-browser
BROKER_STATE=$BROKER_ROOT/state
BROKER_APP_NOW=$BROKER_ROOT/app
BROKER_DROPIN_DIR=/etc/systemd/system/v-browser-broker.service.d
# Sorts after official-fusion.conf (VLab's ports and node 24), which stays.
BROKER_RELEASE_DROPIN=$BROKER_DROPIN_DIR/zz-v-browser-release.conf
PLUGIN_RE='/v-browser/releases/[^/]+/openclaw-plugin/?$'
broker_node() { systemctl show v-browser-broker.service -p ExecStart --value | grep -o 'path=[^ ;]*' | head -1 | cut -d= -f2; }
broker_admin() {
  local port
  port="$(systemctl show v-browser-broker.service -p Environment --value | tr ' ' '\n' | sed -n 's/^V_BROWSER_BROKER_ADMIN_PORT=//p' | tail -1)"
  curl -fsS -m 5 -H "authorization: Bearer $(cat "$BROKER_STATE/broker-admin-token")" "http://127.0.0.1:${port:-23891}$1"
}
# Metadata only (no credential ids, no tokens).
broker_summary() {
  broker_admin /health | python3 -c 'import json,sys; h=json.load(sys.stdin); print(json.dumps({k: h.get(k, "absent") for k in ("brokerVersion","devices","activeRoutes","pendingCommands","deviceProtocols")}))'
}
require_no_routes() {
  local routes
  routes="$(broker_admin /health | python3 -c 'import json,sys; print(json.load(sys.stdin)["activeRoutes"])')"
  [ "$routes" = 0 ] || { echo "a V Browser lease is active on VLab (activeRoutes=$routes); try later" >&2; exit 1; }
}
# The one V Browser plugin path a config loads.
plugin_in() {
  python3 -c 'import json,re,sys; h=[p.rstrip("/") for p in json.load(open(sys.argv[1]))["plugins"]["load"]["paths"] if re.search(sys.argv[2], p)]; assert len(h)==1, h; print(h[0])' "$1" "$PLUGIN_RE"
}
# Replace exactly one plugins.load.paths string; every other byte stays.
switch_plugin_path() {
  python3 - "$1" "$2" "$3" <<'EOF'
import json, os, sys, tempfile
path, old, new = sys.argv[1:]
text = open(path).read()
paths = json.loads(text)["plugins"]["load"]["paths"]
assert paths.count(old) == 1 and new not in paths, f"{path}: expected exactly one {old}"
nxt = text.replace(json.dumps(old), json.dumps(new))
assert text.count(json.dumps(old)) == 1
json.loads(nxt)
st = os.stat(path)
fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path))
with os.fdopen(fd, "w") as f:
    f.write(nxt)
os.chown(tmp, st.st_uid, st.st_gid); os.chmod(tmp, st.st_mode & 0o777)
os.replace(tmp, path)
print("switched", path)
EOF
}
release_dirs() {
  : "${RELEASE:?RELEASE=<version>-<date>, e.g. 0.5.0-20261201}"
  NEW_BROKER=$BROKER_ROOT/releases/v-browser-$RELEASE
  NEW_PLUGIN_ROOT=$RELEASES/$RELEASE
  NEW_PLUGIN=$NEW_PLUGIN_ROOT/openclaw-plugin
}

case "$MODE" in
  release-status)
    systemctl is-active v-browser-broker.service openclaw-vlab-browser.service "$VLAB_GATEWAY" || true
    systemctl show v-browser-broker.service -p ExecStart --value | grep -o '/[^ ]*broker/main.mjs' | head -1
    ls -1 "$BROKER_DROPIN_DIR"
    echo "main config plugin:   $(plugin_in "$MAIN")"
    echo "Worker config plugin: $(plugin_in "$WORKER")"
    broker_summary
    exit 0 ;;

  release-stage)
    release_dirs
    PARTS="${PARTS:-both}"
    case "$PARTS" in plugin|broker|both) ;; *) echo "PARTS=plugin|broker|both" >&2; exit 2 ;; esac
    : "${KIT:?KIT=<kit tgz>}"
    if [ "$PARTS" != plugin ]; then : "${ZIP:?ZIP=<extension package zip>}"; [ ! -e "$NEW_BROKER" ] || { echo "$NEW_BROKER already exists" >&2; exit 1; }; fi
    if [ "$PARTS" != broker ]; then [ ! -e "$NEW_PLUGIN_ROOT" ] || { echo "$NEW_PLUGIN_ROOT already exists" >&2; exit 1; }; fi
    tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
    tar xzf "$KIT" -C "$tmp"
    version="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' "$tmp/kit/package.json")"
    [ "$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' "$tmp/kit/openclaw-plugin/package.json")" = "$version" ] \
      || { echo "kit: Broker and plugin versions differ" >&2; exit 1; }
    [ "${RELEASE%%-*}" = "$version" ] || { echo "RELEASE $RELEASE does not start with the kit version $version" >&2; exit 1; }
    if [ "$PARTS" != plugin ]; then
    ext_version="$(unzip -p "$ZIP" manifest.json | python3 -c 'import json,sys; m=json.load(sys.stdin); assert m.get("key"), "package has no store key"; print(m["version"])')"
    # Broker: the app/ V got (broker/ without tests, package files, ws from the
    # running Broker, the extension package) and V's settings.
    mkdir -p "$NEW_BROKER/app/dist"
    cp -a "$tmp/kit/broker" "$tmp/kit/package.json" "$tmp/kit/package-lock.json" "$NEW_BROKER/app/"
    rm -rf "$NEW_BROKER/app/broker/tests"
    cp -a "$BROKER_APP_NOW/node_modules" "$NEW_BROKER/app/node_modules"
    install -m 0644 "$ZIP" "$NEW_BROKER/app/dist/v-browser-extension-$ext_version.zip"
    cat > "$NEW_BROKER/broker-release.env" <<EOF
# V Browser $version on shared VLab: the values V's Broker runs with. No secrets.
V_BROWSER_EXTENSION_VERSION=$ext_version
V_BROWSER_EXTENSION_PACKAGE_PATH=$NEW_BROKER/app/dist/v-browser-extension-$ext_version.zip
V_BROWSER_AGENT_NAME=V
V_BROWSER_AGENT_AVATAR_URL=/v-browser/assets/v-avatar.jpg
V_BROWSER_PAIR_PAGE_URL=https://vbrowser.tianyi.live/pair
EOF
    chown -R root:vlab-browser "$NEW_BROKER"; chmod -R u=rwX,g=rX,o= "$NEW_BROKER"
    "$(broker_node)" --check "$NEW_BROKER/app/broker/main.mjs"
    fi
    if [ "$PARTS" != broker ]; then
    # Plugin: beside the current one, typebox from it, the shared Gateway's user.
    from="$(plugin_in "$MAIN")"
    mkdir -p "$NEW_PLUGIN_ROOT"
    cp -a "$tmp/kit/openclaw-plugin" "$NEW_PLUGIN"
    rm -rf "$NEW_PLUGIN/tests"
    mkdir -p "$NEW_PLUGIN/node_modules"
    cp -a "$from/node_modules/typebox" "$NEW_PLUGIN/node_modules/typebox"
    chown -R "$GW_USER:$GW_USER" "$NEW_PLUGIN_ROOT"; chmod -R u=rwX,g=rX,o= "$NEW_PLUGIN_ROOT"
    echo "staged $NEW_PLUGIN (plugin loaded now: $from)"
    fi
    echo "release-stage $PARTS done; no service or config changed"
    exit 0 ;;

  release-broker)
    release_dirs
    [ -f "$NEW_BROKER/app/broker/main.mjs" ] || { echo "run release-stage first" >&2; exit 1; }
    [ ! -e "$BROKER_RELEASE_DROPIN" ] || { echo "$BROKER_RELEASE_DROPIN exists: run release-broker-undo first" >&2; exit 1; }
    require_no_routes
    echo "before: $(broker_summary)"
    cp "$BROKER_STATE/broker.json" "$NEW_BROKER/broker.json.before-switch"; chmod 0600 "$NEW_BROKER/broker.json.before-switch"
    printf '[Service]\nWorkingDirectory=%s/app\nExecStart=\nExecStart=%s %s/app/broker/main.mjs\nEnvironmentFile=%s/broker-release.env\n' \
      "$NEW_BROKER" "$(broker_node)" "$NEW_BROKER" "$NEW_BROKER" > "$BROKER_RELEASE_DROPIN"
    chmod 0644 "$BROKER_RELEASE_DROPIN"
    systemctl daemon-reload
    systemctl restart v-browser-broker.service
    sleep 3
    systemctl is-active --quiet v-browser-broker.service
    systemctl show v-browser-broker.service -p ExecStart --value | grep -q "$NEW_BROKER/app/broker/main.mjs"
    echo "after: $(broker_summary)"
    echo "undo: release-broker-undo"
    exit 0 ;;

  release-broker-undo)
    rm -f "$BROKER_RELEASE_DROPIN"
    systemctl daemon-reload
    systemctl restart v-browser-broker.service
    sleep 3
    systemctl show v-browser-broker.service -p ExecStart --value | grep -q "$BROKER_APP_NOW/broker/main.mjs"
    echo "Broker back on $BROKER_APP_NOW: $(broker_summary)"
    exit 0 ;;

  release-plugin)
    # plugins.load.* is a restart-kind change: switch only while the shared
    # Gateway is stopped (idle, lease held), then start it once.
    release_dirs
    [ -d "$NEW_PLUGIN/core" ] || { echo "run release-stage first" >&2; exit 1; }
    ! systemctl is-active --quiet "$VLAB_GATEWAY" || { echo "stop $VLAB_GATEWAY first (idle, lease held), start it after this" >&2; exit 1; }
    from="$(plugin_in "$MAIN")"
    [ "$(plugin_in "$WORKER")" = "$from" ] || { echo "main and Worker config load different V Browser plugins" >&2; exit 1; }
    BACKUP=/srv/vlab-production-mirror/labs/shared-workflow/tmp/v-browser-release-$RELEASE-$(date +%Y%m%dT%H%M%S)
    mkdir -p "$BACKUP"; cp -a "$MAIN" "$BACKUP/openclaw.json"; cp -a "$WORKER" "$BACKUP/worker-openclaw.json"
    echo "$BACKUP" > "$NEW_PLUGIN_ROOT/config-backup.path"
    for cfg in "$MAIN" "$WORKER"; do switch_plugin_path "$cfg" "$from" "$NEW_PLUGIN"; done
    echo "config backup: $BACKUP; now start $VLAB_GATEWAY. Undo (Gateway stopped): release-plugin-undo"
    exit 0 ;;

  release-plugin-undo)
    release_dirs
    ! systemctl is-active --quiet "$VLAB_GATEWAY" || { echo "stop $VLAB_GATEWAY first" >&2; exit 1; }
    BACKUP="$(cat "$NEW_PLUGIN_ROOT/config-backup.path")"
    install -o "$(stat -c %U "$MAIN")" -g "$(stat -c %G "$MAIN")" -m "$(stat -c %a "$MAIN")" "$BACKUP/openclaw.json" "$MAIN"
    install -o "$(stat -c %U "$WORKER")" -g "$(stat -c %G "$WORKER")" -m "$(stat -c %a "$WORKER")" "$BACKUP/worker-openclaw.json" "$WORKER"
    echo "configs restored from $BACKUP; start $VLAB_GATEWAY"
    exit 0 ;;
esac

if [ "$MODE" = undo ]; then
  : "${BACKUP:?BACKUP=<backup dir>}"
  systemctl disable --now v-browser-cdp-facade.service 2>/dev/null || true
  rm -f "$FACADE_UNIT" "$FACADE_CONF" "$DROPIN"
  [ -f "$BACKUP/extension-relay.env.absent" ] && rm -f "$RELAY_ENV"
  install -o "$(stat -c %U "$MAIN")" -g "$(stat -c %G "$MAIN")" -m "$(stat -c %a "$MAIN")" "$BACKUP/openclaw.json" "$MAIN"
  install -o "$(stat -c %U "$WORKER")" -g "$(stat -c %G "$WORKER")" -m "$(stat -c %a "$WORKER")" "$BACKUP/worker-openclaw.json" "$WORKER"
  install -o "$(stat -c %U "$BROKER_SERVER")" -g "$(stat -c %G "$BROKER_SERVER")" -m "$(stat -c %a "$BROKER_SERVER")" "$BACKUP/server.js" "$BROKER_SERVER"
  systemctl daemon-reload
  systemctl restart v-browser-broker.service
  echo "undone from $BACKUP; restart the shared Gateway to finish"
  exit 0
fi

[ "$MODE" = apply ] || { echo "usage: apply|undo" >&2; exit 2; }
: "${PLUGIN_TGZ:?}" "${SERVER_JS:?}" "${VERSION:?}"
[ "$(sha256sum "$SERVER_JS" | cut -c1-16)" = 2544ee7eac297c0b ] || { echo "SERVER_JS is not production's broker server.js" >&2; exit 1; }
STAMP=$(date +%Y%m%dT%H%M%S)
BACKUP=/srv/vlab-production-mirror/labs/shared-workflow/tmp/v-browser-parity-$STAMP
mkdir -p "$BACKUP"
cp -a "$MAIN" "$BACKUP/openclaw.json"
cp -a "$WORKER" "$BACKUP/worker-openclaw.json"
cp -a "$BROKER_SERVER" "$BACKUP/server.js"
[ -f "$RELAY_ENV" ] || touch "$BACKUP/extension-relay.env.absent"

# 1. Broker: production's server.js (the only Broker file that differs).
install -o "$(stat -c %U "$BROKER_SERVER")" -g "$(stat -c %G "$BROKER_SERVER")" -m "$(stat -c %a "$BROKER_SERVER")" "$SERVER_JS" "$BROKER_SERVER"

# 2. Plugin release beside 0.4.6, same owner, typebox copied from 0.4.6.
DEST=$RELEASES/$VERSION/openclaw-plugin
[ ! -e "$DEST" ] || { echo "$DEST already exists" >&2; exit 1; }
mkdir -p "$RELEASES/$VERSION"
tar xzf "$PLUGIN_TGZ" -C "$RELEASES/$VERSION"
rm -rf "$DEST/tests"
mkdir -p "$DEST/node_modules"
cp -a "$RELEASES/0.4.6/openclaw-plugin/node_modules/typebox" "$DEST/node_modules/typebox"
chown -R "$GW_USER:$GW_USER" "$RELEASES/$VERSION"
chmod -R u=rwX,g=rX,o= "$RELEASES/$VERSION"

# 3. Relay token for the shared Gateway (and the Worker children it spawns).
mkdir -p /etc/v-browser
if [ ! -f "$RELAY_ENV" ]; then
  umask 027
  printf 'V_BROWSER_RELAY_TOKEN=%s\n' "$(cat "$RELAY_SECRET")" > "$RELAY_ENV"
  chown root:"$GW_USER" "$RELAY_ENV"; chmod 0640 "$RELAY_ENV"
fi
mkdir -p "$(dirname "$DROPIN")"
printf '[Service]\nEnvironmentFile=%s\n' "$RELAY_ENV" > "$DROPIN"

# 4. Tailnet facade, standalone nginx (the host's default nginx site stays off).
{
  echo "pid /run/v-browser-cdp-facade.pid;"
  echo "error_log /var/log/nginx/v-browser-cdp-facade.error.log;"
  echo "events {}"
  echo "http {"
  echo "  access_log off;"
  for n in $(seq -w 1 16); do
    cat <<EOF
  server {
    listen $FACADE_HOST:249$n;
    location / {
      proxy_pass http://127.0.0.1:239$n;
      proxy_http_version 1.1;
      proxy_set_header Host 127.0.0.1:239$n;
      proxy_set_header Authorization \$http_authorization;
      proxy_set_header Upgrade \$http_upgrade;
      proxy_set_header Connection "upgrade";
      proxy_read_timeout 3600s;
      proxy_send_timeout 3600s;
      sub_filter_types application/json;
      sub_filter 'ws://127.0.0.1:239$n/cdp' 'ws://$FACADE_HOST:249$n/cdp';
      sub_filter_once on;
    }
  }
EOF
  done
  echo "}"
} > "$FACADE_CONF"
nginx -t -c "$FACADE_CONF"
cat > "$FACADE_UNIT" <<EOF
[Unit]
Description=V Browser CDP facade (tailnet -> Browser Gateway relays), mirrors production V
After=network-online.target tailscaled.service
[Service]
ExecStart=/usr/sbin/nginx -c $FACADE_CONF -g 'daemon off;'
ExecReload=/usr/sbin/nginx -c $FACADE_CONF -s reload
Restart=on-failure
[Install]
WantedBy=multi-user.target
EOF

# 5. Config: the same keys production V has, VLab addresses.
python3 - "$MAIN" "$WORKER" "$RELEASES/0.4.6/openclaw-plugin" "$DEST" "$FACADE_HOST" <<'PY'
import json, os, sys, tempfile
main, worker, old, new, host = sys.argv[1:]
for path in (main, worker):
    with open(path) as f:
        c = json.load(f)
    paths = c["plugins"]["load"]["paths"]
    assert paths.count(old) == 1, f"{path}: expected one {old}"
    paths[paths.index(old)] = new
    entry = c["plugins"]["entries"]["v-browser-device"]
    cfg = entry.setdefault("config", {})
    cfg.update({"profilePrefix": "vbrowser-", "autoAcquireSingleDevice": False, "leaseTtlMs": 300000, "pairingTtlMs": 600000})
    cfg.pop("traceLifecycle", None)
    b = c.setdefault("browser", {})
    allowed = b.setdefault("ssrfPolicy", {}).setdefault("allowedHostnames", [])
    for h in (host, "localhost"):
        if h not in allowed:
            allowed.append(h)
    profiles = b.setdefault("profiles", {})
    for n in range(1, 17):
        profiles[f"vbrowser-{n:02d}"] = {"cdpUrl": "http://vbrowser:${V_BROWSER_RELAY_TOKEN}@%s:%d" % (host, 24900 + n), "attachOnly": True}
    st = os.stat(path)
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path))
    with os.fdopen(fd, "w") as f:
        json.dump(c, f, indent=2); f.write("\n")
    os.chown(tmp, st.st_uid, st.st_gid); os.chmod(tmp, st.st_mode & 0o777)
    os.replace(tmp, path)
    print("configured", path)
PY

systemctl daemon-reload
systemctl enable --now v-browser-cdp-facade.service
systemctl restart v-browser-broker.service
echo "backup=$BACKUP"
echo "applied; restart the shared Gateway once to load plugin $VERSION, the relay token and the profiles"

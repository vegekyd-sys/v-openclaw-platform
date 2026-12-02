#!/usr/bin/env bash
# System package for V Browser (V_BROWSER=1), as root: nginx, which runs V Browser's CDP facade with
# its own config and unit (v-browser-cdp-proxy.service), as on V. Sourced by install.sh, update.sh and
# reconfigure.sh; safe to run again.
#
# An nginx already on the machine is used as it is and its own service is not touched. When this
# installs nginx, the package's own nginx.service (the default site on port 80) is kept from starting
# and then disabled: V Browser does not use it.
set -euo pipefail

v_vbrowser_packages() {
  export DEBIAN_FRONTEND=noninteractive
  if ! command -v nginx >/dev/null 2>&1; then
    local own_policy=0 rc=0
    # Keep the package's postinst from starting nginx.service on port 80 (only when no policy is set already).
    if [ ! -e /usr/sbin/policy-rc.d ]; then printf '#!/bin/sh\nexit 101\n' > /usr/sbin/policy-rc.d; chmod 0755 /usr/sbin/policy-rc.d; own_policy=1; fi
    apt-get update -qq || rc=$?
    [ "$rc" -ne 0 ] || apt-get install -y -qq --no-install-recommends nginx >/dev/null || rc=$?
    [ "$own_policy" -eq 0 ] || rm -f /usr/sbin/policy-rc.d
    [ "$rc" -eq 0 ] || { echo "vbrowser: could not install nginx (apt exit $rc)" >&2; return 1; }
    systemctl disable --now nginx.service >/dev/null 2>&1 || true
    mkdir -p /var/lib/v-distro && touch /var/lib/v-distro/vbrowser-installed-nginx
    echo "vbrowser: installed nginx for V Browser's CDP facade; the system nginx.service is disabled (V Browser runs its own unit)"
  fi
  # The facade rewrites the relay's discovery JSON (sub_filter); Ubuntu's nginx has the module built in.
  nginx -V 2>&1 | grep -q -- '--with-http_sub_module' || { echo "vbrowser: this nginx has no http_sub_module (needed for the CDP facade)" >&2; return 1; }
}

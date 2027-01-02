#!/usr/bin/env bash
# Install v-self-restart on V: the one supported way for V to restart its own
# Gateway (optionally with config changes). See docs/v-self-restart.md.
#
#   scripts/install-v-self-restart.sh v
#
# Installs beside the sentinel (it reuses sentinel.py's direct Feishu path for
# results), together with self-restart-gateway.mjs, the read-only Gateway query
# its idle gate and post-restart checks use. Then runs `--check`, which
# validates and changes nothing. Installing does not restart anything.
set -euo pipefail

host=${1:?usage: install-v-self-restart.sh <ssh-host>}
repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)

[[ "$host" =~ ^[[:alnum:]_][[:alnum:]_.@-]*$ ]] || { echo "use an SSH alias" >&2; exit 2; }
scripts="$repo_root/scripts"
controller=$(shasum -a 256 "$scripts/v-self-restart.py" | awk '{print $1}')
helper=$(shasum -a 256 "$scripts/v-self-restart-gateway.mjs" | awk '{print $1}')
[[ "$controller" =~ ^[0-9a-f]{64}$ && "$helper" =~ ^[0-9a-f]{64}$ ]]

stage=$(ssh "$host" 'set -eu; test -f /opt/v-sentinel/sentinel.py; umask 077; mktemp -d /tmp/v-self-restart.XXXXXXXXXX')
[[ "$stage" =~ ^/tmp/v-self-restart\.[A-Za-z0-9]{10}$ ]] || { echo "invalid staging directory" >&2; exit 1; }
cleanup_restart_upload() {
  ssh "$host" "rm -f -- '$stage/self-restart.py' '$stage/self-restart-gateway.mjs' && rmdir -- '$stage'"
}
trap cleanup_restart_upload EXIT
scp -q "$scripts/v-self-restart.py" "$host:$stage/self-restart.py"
scp -q "$scripts/v-self-restart-gateway.mjs" "$host:$stage/self-restart-gateway.mjs"
# The unprivileged upload directory contains data only. The installer travels
# over stdin and validates each digest before running either staged program.
ssh "$host" "sudo -n /usr/bin/python3 -IB - '$stage' '$controller' '$helper'" < "$scripts/install-v-self-restart-pair.py"

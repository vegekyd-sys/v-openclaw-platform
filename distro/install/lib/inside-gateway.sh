# Sourced by reconfigure.sh, update.sh, rollback.sh and uninstall.sh, which all stop the Gateway.
# Started by the agent's own exec (sudo inside the Gateway), the script lives in the Gateway's cgroup:
# stopping the Gateway kills it halfway, with nobody left to start V again (V, 2026-10-06; why V has
# v-self-restart). v_refuse_inside_gateway NAME CMD: refuse, and say how to run CMD from outside.
v_refuse_inside_gateway() {
  grep -qs '/openclaw-gateway\.service' "${V_CGROUP_FILE:-/proc/self/cgroup}" || return 0
  {
    echo "$1: refused: this runs inside the Gateway (the agent's own exec), and it stops the Gateway,"
    echo "which would kill it halfway. Hand it to v-self-restart, which runs outside, waits until you"
    echo "are idle, runs it while the Gateway is stopped, rolls back on failure and reports to the chat:"
    echo "  sudo v-self-restart --reason \"<why>\" --requested-by \"<who asked, where>\" --chat <oc_...> \\"
    echo "    --session-key <this session's key> --while-stopped \"$2\" --while-stopped-timeout 3600"
    echo "Then finish your reply: this turn ends when the Gateway stops. TOOLS.md, RUNBOOK 8.7."
  } >&2
  exit 3
}

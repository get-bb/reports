#!/usr/bin/env bash
set -euo pipefail
repo="${1:?built bb checkout}"
shift
ports=("$@")
[[ "${#ports[@]}" -eq 4 ]]
python3 - "${ports[@]}" <<'PY'
import socket, sys
ports = [int(port) for port in sys.argv[1:]]
assert len(set(ports)) == 4 and all(40000 <= p <= 60000 for p in ports)
held = []
for port in ports:
    fd = socket.socket()
    fd.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    fd.bind(("127.0.0.1", port))
    held.append(fd)
PY

scratch=$(mktemp -d /tmp/bb-instance-check.XXXXXX)
pids=()
cleanup() {
  local status=$?
  trap - EXIT
  if (( status != 0 )); then
    for log in "$scratch/"*.log; do
      if [[ -f "$log" ]]; then tail -15 "$log" >&2; fi
    done
  fi
  for pid in "${pids[@]}"; do kill -TERM "$pid" 2>/dev/null || true; done
  for pid in "${pids[@]}"; do wait "$pid" 2>/dev/null || true; done
  rm -rf -- "$scratch"
}
trap cleanup EXIT
mkdir -p "$scratch/home"
home="$scratch/home"
first="$home/.bb"
second="$scratch/second"
clean=(env -i "PATH=$PATH" "HOME=$home" "XDG_CONFIG_HOME=$home/.config" "XDG_DATA_HOME=$home/.local/share" "BB_TELEMETRY=false" "BB_CLI_ERROR_LOG=0" "NODE_ENV=production")
app="$repo/packages/bb-app/dist/bb-app.js"
cli="$repo/packages/bb-app/dist/bb.js"
printf 'Base: %s / Node: %s / %s\n' "$(git -C "$repo" rev-parse HEAD)" "$(node -v)" "$(uname -sm)"
printf 'Loopback server/daemon ports: first %s/%s; second %s/%s\n' "${ports[@]}"

for target in old new direct inherited matching; do
  mkdir -p "$scratch/$target"
  printf '%s\n' '{"name":"bb-plugin-instance-check","version":"1.0.0","type":"module","bb":{"name":"Instance Check","description":"No-op fixture","branding":{"icon":"Zap"},"server":"server.js"}}' > "$scratch/$target/package.json"
  printf '%s\n' 'export default function plugin() {}' > "$scratch/$target/server.js"
done

start() {
  "${clean[@]}" node "$app" --bundled --data-dir "$1" --server-port "$2" --host-daemon-port "$3" --no-in-app-updates > "$scratch/app-$2.log" 2>&1 &
  pids+=("$!")
}
call() {
  local server_port="$1" daemon_port="$2" data_dir="$3" entry="$4"
  shift 4
  local dir_env=()
  if [[ -n "$data_dir" ]]; then dir_env+=("BB_DATA_DIR=$data_dir"); fi
  "${clean[@]}" "BB_SERVER_URL=http://127.0.0.1:$server_port" "BB_HOST_DAEMON_PORT=$daemon_port" "${dir_env[@]}" node "$entry" "$@"
}
first_cli() { call "${ports[0]}" "${ports[1]}" "$first" "$cli" "$@"; }
second_cli() { call "${ports[2]}" "${ports[3]}" "$second" "$cli" "$@"; }
check_target() { call "${ports[2]}" "${ports[3]}" "" "$cli" "$@"; }
direct_target() { call "${ports[2]}" "${ports[3]}" "" "$repo/packages/bb-app/host-daemon/dist/bb" "$@"; }
inherited_target() { call "${ports[2]}" "${ports[3]}" "$first" "$cli" "$@"; }

start "$first" "${ports[0]}" "${ports[1]}"
start "$second" "${ports[2]}" "${ports[3]}"
host_id() { jq -er 'select(length == 1 and .[0].status == "connected")[0].id'; }
for n in $(seq 1 100); do
  if curl -fsS --max-time 1 "http://127.0.0.1:${ports[0]}/health" >/dev/null 2>&1 &&
     curl -fsS --max-time 1 "http://127.0.0.1:${ports[2]}/health" >/dev/null 2>&1 &&
     first_id=$(first_cli machine list --json 2>/dev/null | host_id) &&
     second_id=$(second_cli machine list --json 2>/dev/null | host_id); then break; fi
  sleep 0.5
done
[[ -n "${first_id:-}" && -n "${second_id:-}" && "$first_id" != "$second_id" ]]
echo 'Both isolated servers have distinct connected machine IDs.'

root_summary() {
  jq -r --arg scratch "$scratch/" '[.plugins[]|select(.id=="instance-check")|.rootDir|ltrimstr($scratch)] | if length==0 then "absent" else .[] end'
}
state() {
  printf 'Registered source: first=%s second=%s\n' "$(first_cli plugin list --json | root_summary)" "$(second_cli plugin list --json | root_summary)"
}
first_cli plugin install "$scratch/old" --yes --json > "$scratch/seed.json"
jq -e '.ok == true and .plugin.id == "instance-check" and .plugin.status == "running"' "$scratch/seed.json" >/dev/null
test "$(first_cli plugin list --json | root_summary)" = old
test "$(second_cli plugin list --json | root_summary)" = absent
echo 'Before testing the URL override:'
state

probe() {
  local stage="$1" status=0
  shift
  "$@" > "$scratch/probe.json" 2> "$scratch/probe.err" || status=$?
  printf '%s: exit=%s ' "$stage" "$status"
  if (( status == 0 )); then
    jq -c 'if type=="array" then {count:length} else {ok, status:.plugin.status} end' "$scratch/probe.json"
  else
    if [[ -s "$scratch/probe.json" ]]; then
      jq -c --arg scratch "$scratch" '..|objects|select(has("message") and (.message|type=="string")) | {code,message:(.message|split($scratch)|join("<scratch>"))}' "$scratch/probe.json"
    else
      sed "s|$scratch|<scratch>|g" "$scratch/probe.err"
    fi
  fi
}
check_case() {
  local label="$1" source="$2"
  shift 2
  probe "$label / machine list" "$@" machine list --json
  test "$(host_id < "$scratch/probe.json")" = "$second_id"
  echo 'Machine list routed to second.'
  probe "$label / plugin install" "$@" plugin install "$scratch/$source" --yes --json
  jq -e '.ok == true and .plugin.status == "running"' "$scratch/probe.json" >/dev/null
  state
  test "$(first_cli plugin list --json | root_summary)" = old
  test "$(second_cli plugin list --json | root_summary)" = "$source"
}

check_case 'URL only (packaged launcher)' new check_target
check_case 'URL only (direct bundled CLI)' direct direct_target
check_case 'URL override with inherited first data dir' inherited inherited_target
check_case 'Matching data directory' matching second_cli
for target in old new direct inherited matching; do test -f "$scratch/$target/server.js"; done
echo 'All fixture source files still exist.'

#!/usr/bin/env bash
set -Eeuo pipefail
# ACS_STARTCLEAN1_BEGIN

BASE="${ACS_INSTALL_ROOT:-$(cd "$(dirname "$0")/.." && pwd)}"
export ACS_INSTALL_ROOT="$BASE"
LAUNCHER="$BASE/launcher/acs_launcher.py"
STOP_TIMEOUT="${ACS_START_STOP_TIMEOUT_SEC:-45}"
PORT="${ACS_PORT:-39999}"

is_launcher_pid() {
  local pid="$1" arg
  [[ "$pid" =~ ^[0-9]+$ ]] || return 1
  [[ -r "/proc/$pid/cmdline" ]] || return 1
  while IFS= read -r -d '' arg; do
    [[ "$arg" == "$LAUNCHER" ]] && return 0
  done < "/proc/$pid/cmdline"
  return 1
}

is_runtime_pid() {
  local pid="$1" cwd arg seen=0
  [[ "$pid" =~ ^[0-9]+$ ]] || return 1
  [[ -r "/proc/$pid/cmdline" ]] || return 1
  cwd="$(readlink -f "/proc/$pid/cwd" 2>/dev/null || true)"
  [[ "$cwd" == "$BASE"/app/releases/* ]] || return 1
  while IFS= read -r -d '' arg; do
    case "$arg" in
      server.js|*/tools/mcs_local_supervisor.py|*/sandboxd/acs_sandboxd.py|tools/mcs_local_supervisor.py|sandboxd/acs_sandboxd.py)
        seen=1
        ;;
    esac
  done < "/proc/$pid/cmdline"
  (( seen == 1 ))
}

collect_pids() {
  local mode="$1" proc pid
  for proc in /proc/[0-9]*; do
    pid="${proc##*/}"
    if [[ "$mode" == launcher ]]; then
      is_launcher_pid "$pid" && printf '%s\n' "$pid"
    else
      is_runtime_pid "$pid" && printf '%s\n' "$pid"
    fi
  done | awk '!seen[$0]++'
}

stop_group() {
  local mode="$1" label="$2" pid alive deadline
  shift 2
  local pids=("$@")
  ((${#pids[@]})) || return 0

  echo "ACS full start: stopping $label: ${pids[*]}"
  for pid in "${pids[@]}"; do
    if [[ "$mode" == launcher ]]; then
      is_launcher_pid "$pid" && kill -TERM "$pid" 2>/dev/null || true
    else
      is_runtime_pid "$pid" && kill -TERM "$pid" 2>/dev/null || true
    fi
  done

  deadline=$((SECONDS + STOP_TIMEOUT))
  while (( SECONDS < deadline )); do
    alive=0
    for pid in "${pids[@]}"; do
      if [[ "$mode" == launcher ]]; then
        is_launcher_pid "$pid" && alive=1 && break
      else
        is_runtime_pid "$pid" && alive=1 && break
      fi
    done
    (( alive == 0 )) && return 0
    sleep 0.25
  done

  echo "ACS full start: forcing stuck $label after ${STOP_TIMEOUT}s" >&2
  for pid in "${pids[@]}"; do
    if [[ "$mode" == launcher ]]; then
      is_launcher_pid "$pid" && kill -KILL "$pid" 2>/dev/null || true
    else
      is_runtime_pid "$pid" && kill -KILL "$pid" 2>/dev/null || true
    fi
  done
  sleep 1
}

mapfile -t LAUNCHER_PIDS < <(collect_pids launcher)
stop_group launcher "previous launcher(s)" "${LAUNCHER_PIDS[@]}"

# A hard-killed/old launcher can leave the supervisor, Node backend or sandboxd
# orphaned. Clean only ACS processes whose cwd is inside this install's release
# tree; never use broad pkill/fuser and never touch research VM qemu processes.
mapfile -t RUNTIME_PIDS < <(collect_pids runtime)
stop_group runtime "orphan runtime process(es)" "${RUNTIME_PIDS[@]}"

python3 - "$PORT" "$STOP_TIMEOUT" <<'PY'
import socket,sys,time
port=int(sys.argv[1]); timeout=max(1.0,float(sys.argv[2]))
deadline=time.time()+timeout
while True:
    s=socket.socket(socket.AF_INET,socket.SOCK_STREAM)
    try:
        s.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1)
        s.bind(('0.0.0.0',port))
        break
    except OSError:
        if time.time()>=deadline:
            raise SystemExit(f'ACS full start: port {port} is still busy after {timeout:g}s')
        time.sleep(0.25)
    finally:
        s.close()
print(f'ACS full start: port {port} is free')
PY

exec python3 "$LAUNCHER"
# ACS_STARTCLEAN1_END

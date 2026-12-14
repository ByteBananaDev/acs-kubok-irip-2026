#!/usr/bin/env bash
set -euo pipefail

[[ ${EUID:-$(id -u)} -eq 0 ]] || { echo "Run as root." >&2; exit 2; }

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CFG="${ACS_FLEET_CONFIG:-/etc/acs-vps/fleet.json}"
PERSIST_DIR="${ACS_FLEET_PERSIST_DIR:-/opt/acs-vps/fleet-update}"
SERVICE="${ACS_FLEET_SERVICE:-acs-fleet-update.service}"
FLEET_USER="${ACS_FLEET_USER:-acs-vps}"
FLEET_GROUP="${ACS_FLEET_GROUP:-acs-vps}"

[[ -f "$SRC/fleet_service.py" ]] || { echo "Missing $SRC/fleet_service.py" >&2; exit 3; }
[[ -f "$SRC/src/services/nodeControl.js" ]] || { echo "Missing Node Control VPS service" >&2; exit 3; }
[[ -f "$CFG" ]] || { echo "Missing fleet config: $CFG" >&2; exit 4; }
getent passwd "$FLEET_USER" >/dev/null || { echo "Missing fleet user: $FLEET_USER" >&2; exit 5; }
getent group "$FLEET_GROUP" >/dev/null || { echo "Missing fleet group: $FLEET_GROUP" >&2; exit 5; }

python3 -m py_compile "$SRC/fleet_service.py"
node --check "$SRC/src/services/nodeControl.js"
node --check "$SRC/src/routes/nodeControl.js"
node --check "$SRC/src/services/researchNodeRegistry.js"

STATE_ROOT="$(python3 - "$CFG" <<'PY'
import json,sys
from pathlib import Path
p=Path(sys.argv[1]); x=json.loads(p.read_text(encoding='utf-8'))
raw=x.get('node_control_root')
if raw:
    print(raw)
else:
    print(str(Path(x['state_db']).parent/'node-control'))
PY
)"

[[ "$STATE_ROOT" = /* ]] || { echo "Node Control state root must be absolute: $STATE_ROOT" >&2; exit 6; }

APP_USER="${ACS_NODE_CONTROL_APP_USER:-}"
if [[ -z "$APP_USER" ]]; then
  PID="$(pgrep -f 'node( .*--no-warnings)? .*server\.js' | head -n1 || true)"
  if [[ -n "$PID" ]]; then
    APP_USER="$(ps -o user= -p "$PID" | xargs || true)"
  fi
fi
if [[ -z "$APP_USER" ]]; then
  APP_USER="$FLEET_USER"
fi
getent passwd "$APP_USER" >/dev/null || { echo "Detected VPS app user does not exist: $APP_USER" >&2; exit 7; }

echo "Fleet service user: $FLEET_USER"
echo "VPS app user:      $APP_USER"
echo "Node Control root: $STATE_ROOT"

if [[ "$APP_USER" != "root" && "$APP_USER" != "$FLEET_USER" ]]; then
  usermod -a -G "$FLEET_GROUP" "$APP_USER"
  echo "Added $APP_USER to group $FLEET_GROUP."
fi

install -d -o "$FLEET_USER" -g "$FLEET_GROUP" -m 2770 "$STATE_ROOT"
install -d -o "$FLEET_USER" -g "$FLEET_GROUP" -m 2770 "$STATE_ROOT/reports" "$STATE_ROOT/desired"
install -d -o "$FLEET_USER" -g "$FLEET_GROUP" -m 2750 "$STATE_ROOT/credentials" "$STATE_ROOT/auth"

find "$STATE_ROOT/reports" "$STATE_ROOT/desired" -maxdepth 1 -type f -name '*.json' -exec chown "$FLEET_USER:$FLEET_GROUP" {} + -exec chmod 0660 {} + 2>/dev/null || true
find "$STATE_ROOT/credentials" "$STATE_ROOT/auth" -maxdepth 1 -type f -name '*.json' -exec chown "$FLEET_USER:$FLEET_GROUP" {} + -exec chmod 0640 {} + 2>/dev/null || true

install -d -o "$FLEET_USER" -g "$FLEET_GROUP" -m 0750 "$PERSIST_DIR"
STAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP=""
if [[ -f "$PERSIST_DIR/fleet_service.py" ]]; then
  BACKUP="$PERSIST_DIR/fleet_service.py.nodecontrol1-backup-$STAMP"
  cp -a "$PERSIST_DIR/fleet_service.py" "$BACKUP"
  echo "Fleet backup: $BACKUP"
fi

rollback() {
  rc=$?
  if [[ "$rc" -ne 0 && -n "$BACKUP" && -f "$BACKUP" ]]; then
    echo "Bootstrap failed; restoring previous fleet service." >&2
    cp -a "$BACKUP" "$PERSIST_DIR/fleet_service.py"
    systemctl restart "$SERVICE" || true
  fi
  exit "$rc"
}
trap rollback EXIT

install -o "$FLEET_USER" -g "$FLEET_GROUP" -m 0750 "$SRC/fleet_service.py" "$PERSIST_DIR/fleet_service.py"
python3 -m py_compile "$PERSIST_DIR/fleet_service.py"

systemctl restart "$SERVICE"
sleep 1
systemctl is-active --quiet "$SERVICE"
systemctl --no-pager --full status "$SERVICE" | sed -n '1,18p'

# Confirm both processes can reach the shared state root. sudo establishes the
# user's current supplementary groups, so this also validates a newly added
# acs-vps group membership without guessing the MCS launch method.
if [[ "$APP_USER" == "root" ]]; then
  test -r "$STATE_ROOT/credentials"
  T="$STATE_ROOT/desired/.nodecontrol-write-test-$$"; : > "$T"; rm -f "$T"
else
  sudo -u "$APP_USER" test -r "$STATE_ROOT/credentials"
  sudo -u "$APP_USER" bash -c 't="$1/desired/.nodecontrol-write-test-$$"; : > "$t"; rm -f "$t"' _ "$STATE_ROOT"
fi

trap - EXIT

echo
echo "NODECONTROL1 VPS bootstrap: PASS"
echo "Persistent fleet service: $PERSIST_DIR/fleet_service.py"
echo "Shared state:             $STATE_ROOT"
echo "VPS app user:             $APP_USER"
if [[ "$APP_USER" != "root" && "$APP_USER" != "$FLEET_USER" ]]; then
  echo "Restart the VPS/MCS process once so its long-running process receives the new $FLEET_GROUP supplementary group."
fi
echo "Then open: /node-control"

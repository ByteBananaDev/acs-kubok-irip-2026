#!/usr/bin/env bash
# ACS HTTP API full workflow example
# Запуск:
#   chmod +x http_api_curl_full.sh
#   ACS_BASE="https://radio.rtymirea.ru" ACS_USER="admin" ACS_PASS="admin" ./http_api_curl_full.sh
#
# Если пользователь требует 2FA, скрипт сам попросит код из письма/лога.

set -euo pipefail

BASE="${ACS_BASE:-https://radio.rtymirea.ru}"
USER="${ACS_USER:-admin}"
PASS="${ACS_PASS:-admin}"
DEVICE_ID="${ACS_DEVICE_ID:-hub-01}"
COOKIE_FILE="${ACS_COOKIE_FILE:-./acs-cookie.txt}"

need() {
  command -v "$1" >/dev/null 2>&1 || { echo "Не найдена команда: $1" >&2; exit 1; }
}
need curl
need python3

json_get() {
  python3 - "$1" "$2" <<'PY'
import json, sys
body = json.loads(sys.argv[1])
for part in sys.argv[2].split('.'):
    body = body.get(part)
print('' if body is None else body)
PY
}

api() {
  local method="$1"
  local path="$2"
  local data="${3:-}"
  if [[ -n "$data" ]]; then
    curl -sS -b "$COOKIE_FILE" -c "$COOKIE_FILE" -X "$method" "$BASE$path" \
      -H 'Content-Type: application/json' \
      -d "$data"
  else
    curl -sS -b "$COOKIE_FILE" -c "$COOKIE_FILE" -X "$method" "$BASE$path"
  fi
}

login_body=$(python3 - <<PY
import json
print(json.dumps({"username":"$USER", "password":"$PASS"}))
PY
)

echo "== Login to $BASE as $USER"
login_res=$(curl -sS -c "$COOKIE_FILE" -X POST "$BASE/api/login" \
  -H 'Content-Type: application/json' \
  -d "$login_body")
echo "$login_res"

if [[ "$(json_get "$login_res" twofa_required)" == "True" || "$(json_get "$login_res" twofa_required)" == "true" ]]; then
  challenge_id=$(json_get "$login_res" challenge_id)
  echo ""
  echo "2FA required. challenge_id=$challenge_id"
  read -r -p "Введите код из письма/лога: " code
  verify_body=$(python3 - <<PY
import json
print(json.dumps({"challenge_id":"$challenge_id", "code":"$code"}))
PY
)
  verify_res=$(curl -sS -b "$COOKIE_FILE" -c "$COOKIE_FILE" -X POST "$BASE/api/login/verify" \
    -H 'Content-Type: application/json' \
    -d "$verify_body")
  echo "$verify_res"
fi

echo ""
echo "== Current user"
api GET "/api/me" | python3 -m json.tool

echo ""
echo "== System status"
api GET "/api/status" | python3 -m json.tool

echo ""
echo "== Antenna state"
api GET "/api/v1/antenna/state?device_id=$DEVICE_ID" | python3 -m json.tool

echo ""
echo "== Move antenna queued: AZ=120 EL=35"
api POST "/api/v1/antenna/move?device_id=$DEVICE_ID" '{"az":120,"el":35,"mode":"queued"}' | python3 -m json.tool

echo ""
echo "== Queue"
api GET "/api/v1/antenna/queue?device_id=$DEVICE_ID" | python3 -m json.tool

echo ""
echo "== Tracking preview: sun"
api GET "/api/v1/tracking/preview?target_type=sun" | python3 -m json.tool

echo ""
echo "== Scan preview"
api GET "/api/v1/scanning/preview?center_az=180&center_el=35&width=10&height=6&step=2" | python3 -m json.tool

echo ""
echo "== Devices"
api GET "/api/devices/" | python3 -m json.tool

echo ""
echo "== IP cameras"
# Optional: set ACS_CAMERA_URL to add a real camera reachable from hub-01, for example:
# ACS_CAMERA_URL="http://user:pass@192.168.1.50/video" bash http_api_curl_full.sh
if [ -n "${ACS_CAMERA_URL:-}" ]; then
  api PATCH "/api/cameras/" '{"cameras":[{"id":"cam-1","hub_id":"hub-01","title":"Камера антенны","enabled":true,"mode":"mjpeg","url":"'"$ACS_CAMERA_URL"'","note":"настроено из curl"}]}' | python3 -m json.tool
fi
api GET "/api/cameras/" | python3 -m json.tool

echo ""
echo "== Logout"
api POST "/api/logout" | python3 -m json.tool

echo "Done. Cookie file: $COOKIE_FILE"

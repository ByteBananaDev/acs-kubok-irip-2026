#!/usr/bin/env bash
set -euo pipefail

if [[ ${EUID:-$(id -u)} -ne 0 ]]; then
  echo 'Run as root.' >&2
  exit 2
fi

HOST=""
TOKEN=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --host) HOST="${2:-}"; shift 2 ;;
    --token) TOKEN="${2:-}"; shift 2 ;;
    -h|--help)
      echo "Usage: $0 --host <HUB_WIREGUARD_IP> [--token <32+ char secret>]"
      exit 0
      ;;
    *) echo "Unknown argument: $1" >&2; exit 2 ;;
  esac
done

[[ -n "$HOST" ]] || { echo '--host <HUB_WIREGUARD_IP> is required' >&2; exit 2; }
command -v python3 >/dev/null 2>&1 || { echo 'python3 is required' >&2; exit 3; }
command -v docker >/dev/null 2>&1 || { echo 'docker is required' >&2; exit 3; }
command -v systemctl >/dev/null 2>&1 || { echo 'systemd is required' >&2; exit 3; }

ROOT="$(cd "$(dirname "$0")" && pwd)"
[[ -f "$ROOT/research/acs_researchd.py" ]] || {
  echo 'research/acs_researchd.py is missing. Use a packaged HUB release asset, not an incomplete source subset.' >&2
  exit 4
}
[[ -f "$ROOT/config/research.env.example" ]] || { echo 'research env template missing' >&2; exit 4; }
[[ -f "$ROOT/deploy/acs-hub-researchd.service" ]] || { echo 'research systemd unit missing' >&2; exit 4; }

if [[ -z "$TOKEN" ]]; then
  if command -v openssl >/dev/null 2>&1; then
    TOKEN="$(openssl rand -base64 48 | tr -d '\n')"
  else
    TOKEN="$(python3 - <<'PY'
import secrets
print(secrets.token_urlsafe(48))
PY
)"
  fi
fi
[[ ${#TOKEN} -ge 32 ]] || { echo 'Research token must contain at least 32 characters' >&2; exit 5; }

id acs-hub >/dev/null 2>&1 || { echo 'acs-hub user does not exist' >&2; exit 6; }
getent group docker >/dev/null 2>&1 || { echo 'docker group does not exist' >&2; exit 6; }
usermod -aG docker acs-hub

install -d -m 0750 -o acs-hub -g acs-hub /etc/acs-hub
install -d -m 0750 -o acs-hub -g acs-hub /data/acs-hub/datasets /data/acs-hub/research-processors

python3 - "$ROOT/config/research.env.example" /etc/acs-hub/research.env "$HOST" "$TOKEN" <<'PY'
from pathlib import Path
import sys
src, dst, host, token = sys.argv[1:]
text = Path(src).read_text(encoding='utf-8')
text = text.replace('ACS_RESEARCHD_HOST=10.70.0.2', f'ACS_RESEARCHD_HOST={host}')
text = text.replace('ACS_RESEARCH_PROCESSOR_TOKEN=CHANGE-ME-AT-LEAST-32-RANDOM-CHARACTERS', f'ACS_RESEARCH_PROCESSOR_TOKEN={token}')
tmp = Path(dst + '.tmp')
tmp.write_text(text, encoding='utf-8')
tmp.chmod(0o600)
tmp.replace(dst)
PY
chown root:acs-hub /etc/acs-hub/research.env
chmod 0640 /etc/acs-hub/research.env

bash "$ROOT/research/build_image.sh"
install -m 0644 "$ROOT/deploy/acs-hub-researchd.service" /etc/systemd/system/acs-hub-researchd.service
systemctl daemon-reload
systemctl enable acs-hub-researchd.service
systemctl restart acs-hub-researchd.service
sleep 1
systemctl --no-pager --full status acs-hub-researchd.service >/dev/null

python3 - "$HOST" "$TOKEN" <<'PY'
import json, sys, urllib.request
host, token = sys.argv[1:]
r = urllib.request.Request(f'http://{host}:40120/v1/health', headers={'x-acs-research-token': token})
with urllib.request.urlopen(r, timeout=5) as x:
    out = json.load(x)
if out.get('node_role') != 'edge':
    raise SystemExit('Research daemon started with wrong node role')
print(json.dumps(out, indent=2))
PY

echo
echo 'HUB Research Runtime installed and healthy.'
echo 'Register this HUB on the VPS in ACS_RESEARCH_EDGE_ENDPOINTS_JSON.'
echo "Token (store securely): $TOKEN"

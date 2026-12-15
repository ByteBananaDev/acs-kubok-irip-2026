#!/usr/bin/env bash
# B389 · RD450X (rd450x1): what is really deployed + archive facts from the NVR.
# Read-only. NVR credentials are used inside the CLI and never printed.
# Run: sudo bash diag_rd450x.sh [/path/to/acs-security-src]   (src = components/security-ai/security of B389)
set -uo pipefail
src="${1:-/opt/acs-node/camera-current}"
out="/var/lib/acs-security/diag-$(date -u +%Y%m%dT%H%M%SZ)"
install -d -m 0750 -o acs-security -g acs-security "$out"
sec(){ printf '\n===== %s =====\n' "$*"; }
{
sec host;      hostnamectl --static; . /etc/os-release; echo "$PRETTY_NAME"; uname -r
sec cpu-ram;   lscpu | grep -E 'Model name|Socket|Thread|^CPU\(s\)'; free -g
sec disks;     lsblk -o NAME,SIZE,TYPE,MOUNTPOINT,MODEL; df -h / /var/lib /opt 2>/dev/null
sec gpu;       nvidia-smi --query-gpu=index,uuid,name,driver_version,memory.total,memory.used,utilization.gpu --format=csv 2>&1
               nvidia-smi 2>/dev/null | grep -E 'CUDA Version' || true
sec network;   ip -br -4 addr; ip route get 10.12.171.215; wg show 2>/dev/null | grep -E 'interface|endpoint|latest handshake|allowed ips' || true
sec services;  for u in acs-node-security.service acs-security-next.service acs-ch11-audio.service acs-node-camera-bridge.socket acs-node-camera-update.timer; do
                 printf '%-36s %-10s %-10s\n' "$u" "$(systemctl is-enabled $u 2>&1)" "$(systemctl is-active $u 2>&1)"; done
               systemctl list-units 'acs-node-worker@*' 'acs-node-app@*' --no-legend --all
sec code;      readlink -f /opt/acs-node/camera-current; ls -1 /opt/acs-node/camera-releases
               cat /opt/acs-node/camera-current/VERSION.json 2>/dev/null; echo
               systemctl cat acs-security-next.service 2>/dev/null | grep -E 'ExecStart|WorkingDirectory|Environment' || true
               systemctl cat acs-ch11-audio.service 2>/dev/null | grep -E 'ExecStart|WorkingDirectory' || true
               sha256sum /opt/acs-node/camera-current/acs/main.py
               /opt/acs-node/camera-web-venv/bin/python -m pip freeze 2>/dev/null | grep -iE '^(fastapi|uvicorn|starlette|pydantic|av|sherpa|numpy|torch)' || true
sec ports;     ss -ltnp | grep -E ':(8093|18093|8094|18094)\b' || true
sec api;       curl --noproxy '*' -sS -m 3 http://127.0.0.1:8093/api/health; echo
               # 403 here is expected in ACS mode: the panel requires the edge proxy token.
               for p in / /api/info /security /security/ch11 /api/security/v1/ch11/status; do
                 printf '%-34s %s\n' "$p" "$(curl --noproxy '*' -s -o /dev/null -m 3 -w '%{http_code}' http://127.0.0.1:8093$p)"; done
sec nvr-config; f=/etc/acs-node/camera-nvr.json; ls -l "$f"; python3 - "$f" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
print({k: ("***" if k in ("password", "username") else v) for k, v in d.items() if k != "ptz_cameras"})
PY
sec data;      du -sh /var/lib/acs-security /var/lib/acs-node/security-next 2>/dev/null
               ls -l /var/lib/acs-node/security-next/ch11-audio 2>/dev/null | head
} > "$out/system.txt" 2>&1
cd "$src" || exit 1
run(){ sudo -u acs-security env ACS_DATA=/var/lib/acs-security PYTHONDONTWRITEBYTECODE=1 \
        /opt/acs-node/camera-web-venv/bin/python -m acs.archive_cli "$@"; }
run time                                  > "$out/nvr-time.json" 2>&1
run coverage --channel 11 --hours 48      > "$out/ch11-coverage.json" 2>&1
run registry --days 30 --out "$out"       > "$out/registry.log" 2>&1
echo "Готово: $out"; ls -1 "$out"

#!/usr/bin/env bash
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo 'run as root' >&2; exit 2; }

ROOT=/opt/acs-hub
CFG=/etc/acs-hub/hub.json
CURRENT="$(readlink -f "$ROOT/current")"
VERSION="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["version"])' "$CURRENT/VERSION.json")"
[[ "$VERSION" == "1.7.11.23" ]] || { echo "expected HUB 1.7.11.23, got $VERSION" >&2; exit 3; }

STAMP="$(date +%Y%m%d-%H%M%S)"
mkdir -p "$ROOT/launcher/shared"
cp -a "$ROOT/launcher/acs_hub_launcher.py" "$ROOT/launcher/acs_hub_launcher.py.pre-fleetstatus1-$STAMP" 2>/dev/null || true
cp -a "$CURRENT/launcher/acs_hub_launcher.py" "$ROOT/launcher/acs_hub_launcher.py"
cp -a "$CURRENT/launcher/shared/acs_update_client.py" "$ROOT/launcher/shared/acs_update_client.py"
chmod 755 "$ROOT/launcher/acs_hub_launcher.py"
chmod 644 "$ROOT/launcher/shared/acs_update_client.py"

cp -a "$CFG" "$CFG.pre-fleetstatus1-$STAMP"
python3 - "$CFG" <<'PY'
import json,os,sys
p=sys.argv[1]
x=json.load(open(p))
x['update_channel']='stable'
x['auto_update_enabled']=True
x['update_check_seconds']=max(60,int(x.get('update_check_seconds',300)))
t=p+'.tmp'
open(t,'w').write(json.dumps(x,indent=2)+'\n')
os.replace(t,p)
PY

systemctl daemon-reload
systemctl restart acs-hub.service
sleep 2
systemctl --no-pager --full status acs-hub.service | head -30
echo FLEETSTATUS1_HUB_BOOTSTRAP_OK

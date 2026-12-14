#!/usr/bin/env bash
set -euo pipefail

echo "===== LASTTEST32 B285 VPS POST-INSTALL (the HUBLIVE2 FULLSYNC Fleet steps, restarting only on change) ====="
ROOT="${ACS_RELEASE_ROOT:?ACS_RELEASE_ROOT missing}"
SRC="$ROOT/fleet_service.py"
test -f "$SRC"
python3 -m py_compile "$SRC"

# server.js runs this synchronously before ACS listens, and the launcher gives the new release 45 s to answer
# /api/ready. A station coming from 1.7.12.80 gets the FULLSYNC Fleet code here; one that already has it gets no
# copy and no restart, so the cutover is not delayed by services that do not need it.
STAMP="$(date +%Y%m%d-%H%M%S)"
STATE_DIR="${ACS_POST_INSTALL_STATE_DIR:-/var/lib/acs-postinstall/vps}"
STATE="$STATE_DIR/fleet_service.sha256"   # Fleet code the units were last restarted with
WANT="$(sha256sum "$SRC" | cut -d' ' -f1)"
UPDATED=0

put() {  # put DST — replace a persistent copy only when it differs, keeping a backup
  if cmp -s "$SRC" "$1"; then echo "FLEET_CODE_CURRENT=$1"; return 0; fi
  cp -a "$1" "$1.pre-b285-$STAMP"
  install -m 0755 "$SRC" "$1"
  echo "FLEET_CODE_UPDATED=$1"
  UPDATED=1
}

# Older installations keep Fleet outside the versioned ACS tree.
for dst in /opt/acs-vps/fleet-update/fleet_service.py /opt/acs-vps/fleet-wg/fleet_service.py /usr/local/lib/acs/fleet_service.py; do
  if [ -f "$dst" ]; then put "$dst"; fi
done

# If a unit uses another persistent fleet_service.py path, update only approved
# ACS locations. A /current/ path already points at this release and needs no copy.
for unit in acs-fleet-wg.service acs-fleet-update.service; do
  if systemctl list-unit-files "$unit" >/dev/null 2>&1; then
    execline="$(systemctl show -p ExecStart --value "$unit" 2>/dev/null || true)"
    target="$(printf '%s\n' "$execline" | grep -oE '/[^ ;{}]+fleet_service[.]py' | head -1 || true)"
    case "$target" in
      *"/current/"*) echo "FLEET_CODE_RELEASE=$target";;
      /opt/acs-vps/*|/usr/local/lib/acs/*)
        if [ -f "$target" ] && [ "$target" != "$SRC" ]; then put "$target"; fi
        ;;
    esac
  fi
done

HAVE="$(cat "$STATE" 2>/dev/null || true)"
RESTART=0
if [ "$UPDATED" = 1 ] || [ "$HAVE" != "$WANT" ]; then RESTART=1; fi
if [ "$UPDATED" = 1 ]; then systemctl daemon-reload; fi

for unit in acs-fleet-wg.service acs-fleet-update.service; do
  if systemctl list-unit-files "$unit" >/dev/null 2>&1; then
    was="$(systemctl is-active "$unit" 2>/dev/null || true)"
    if [ "$RESTART" = 1 ] || [ "$was" != active ]; then
      systemctl restart "$unit"
      ok=0
      for _ in $(seq 1 40); do
        if systemctl is-active --quiet "$unit"; then ok=1; break; fi
        sleep .25
      done
      if [ "$ok" != 1 ]; then echo "FLEET_SERVICE_FAILED=$unit" >&2; exit 1; fi
      echo "FLEET_SERVICE_RESTARTED=$unit previous=$was"
    else
      echo "FLEET_SERVICE_OK=$unit (code unchanged, not restarted)"
    fi
  fi
done

# Not fatal: without the note the units are simply restarted again by the next release.
{ mkdir -p "$STATE_DIR" && printf '%s\n' "$WANT" > "$STATE"; } || echo "FLEET_STATE_NOT_SAVED=$STATE" >&2

# ---- B285 NOTFOUND1: one 404 page, also where nginx serves its own error file ----
# A standalone "ACS ERROR INTERFACE" 404 file (installed outside the releases)
# loads assets that are not there and shows up unstyled. Our 404.html is
# self-contained (inline styles and script), so where such a 404 file exists it
# is replaced (backup kept). Other error pages (403/5xx) are left alone.
NF_SRC="$ROOT/public/404.html"
NF_COUNT=0
if [ -f "$NF_SRC" ]; then
  for dir in /etc/nginx /var/www /usr/share/nginx /srv /opt/acs-vps /var/lib/acs-vps; do
    [ -d "$dir" ] || continue
    while IFS= read -r f; do
      [ -f "$f" ] || continue
      case "$f" in */releases/*|*/current/*|*/node_modules/*) continue;; esac
      if grep -qE 'HTTP 404|Ошибка 404|404 Not Found' "$f"; then
        cmp -s "$NF_SRC" "$f" && continue
        cp -a "$f" "$f.pre-b285-$STAMP" && install -m 0644 "$NF_SRC" "$f" && NF_COUNT=$((NF_COUNT+1)) && echo "NOTFOUND_PAGE_REPLACED=$f"
      fi
    done < <(timeout 20 grep -rlsI --include='*.html' --exclude-dir=releases --exclude-dir=node_modules --exclude-dir=current --exclude-dir=backups -e 'ACS ERROR INTERFACE' -e 'HTTP STATUS PRESERVED' "$dir" 2>/dev/null || true)
  done
fi
echo "NOTFOUND_PAGES_REPLACED=$NF_COUNT"

echo "PERSISTENT_FLEET_COPY_UPDATED=$UPDATED"
echo "SPACE_COMPUTE=NOT_TOUCHED"
echo "HUB_RUNTIME=NOT_TOUCHED"
echo "LASTTEST32_B285_VPS=INSTALLED"

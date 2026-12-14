#!/usr/bin/env bash
# ACS NAS doctor (B387). Run on the HUB as root.
#
#   bash acs_nas_doctor.sh            read-only: finds out why /data/acs-nas is not mounted
#   bash acs_nas_doctor.sh --repair   also does the SAFE steps: mounts the volume with the
#                                     expected UUID (adds the fstab line if it is missing,
#                                     fstab is backed up first) and restarts the NAS and
#                                     Meteor services.
#
# It never formats, never runs fsck/xfs_repair, never changes an fstab line that already
# exists and never mounts a filesystem with another UUID. Those decisions are printed for
# a person to take. Secrets are not printed.
set -u
REPAIR=0
[ "${1:-}" = "--repair" ] && REPAIR=1
[ "$(id -u)" = "0" ] || { echo "Run as root (sudo bash $0 ${1:-})"; exit 2; }

say()  { printf '%s\n' "$*"; }
ok()   { printf '  OK   %s\n' "$*"; }
bad()  { printf '  FAIL %s\n' "$*"; }
note() { printf '  ..   %s\n' "$*"; }
T() { timeout "$@"; }

say "=== ACS NAS doctor $(date -u +%FT%TZ) on $(hostname) $( [ $REPAIR = 1 ] && echo '(REPAIR)' || echo '(read-only)')"

# ---------------------------------------------------------------- 1. what should be mounted
MOUNT="" UUID_WANT=""
for f in /etc/acs-hub/nas.json /etc/acs-nas/config.json; do
  [ -r "$f" ] || continue
  read -r m u < <(python3 - "$f" <<'PY'
import json,sys
d=json.load(open(sys.argv[1]))
print(d.get('data_mount') or d.get('mount') or '-', d.get('expected_uuid') or '-')
PY
)
  say "--- config $f: mount=$m uuid=$u"
  [ -z "$MOUNT" ] && [ "$m" != "-" ] && MOUNT="$m"
  [ -z "$UUID_WANT" ] && [ "$u" != "-" ] && UUID_WANT="$u"
done
MOUNT="${MOUNT:-/data/acs-nas}"
if [ -z "$UUID_WANT" ] || [ "$UUID_WANT" = "REPLACE_WITH_NAS_FILESYSTEM_UUID" ]; then
  bad "no expected NAS UUID in /etc/acs-hub/nas.json or /etc/acs-nas/config.json"
  say "    NAS was never configured on this HUB, or its config was lost. Disks seen:"
  lsblk -o NAME,SIZE,TYPE,FSTYPE,UUID,LABEL,MOUNTPOINT 2>&1 | sed 's/^/    /'
  exit 1
fi

# ---------------------------------------------------------------- 2. is it mounted?
say "--- mount $MOUNT"
CUR_UUID=$(findmnt -n -o UUID --mountpoint "$MOUNT" 2>/dev/null | head -1)
CUR_OPTS=$(findmnt -n -o OPTIONS --mountpoint "$MOUNT" 2>/dev/null | head -1)
if [ -n "$CUR_UUID" ]; then
  if [ "$CUR_UUID" = "$UUID_WANT" ]; then
    ok "mounted, UUID matches ($CUR_UUID)"
    case ",$CUR_OPTS," in *,ro,*) bad "mounted READ-ONLY ($CUR_OPTS): the kernel usually does this after disk/filesystem errors — see the kernel log below";; esac
    df -h "$MOUNT" | sed 's/^/    /'
  else
    bad "mounted, but UUID $CUR_UUID != expected $UUID_WANT — another disk is on $MOUNT; NAS and Meteor refuse it"
  fi
else
  bad "not mounted"
fi

# ---------------------------------------------------------------- 3. is the disk there?
say "--- disk with UUID $UUID_WANT"
DEV=$(blkid -U "$UUID_WANT" 2>/dev/null || true)
if [ -n "$DEV" ]; then
  FSTYPE=$(blkid -o value -s TYPE "$DEV" 2>/dev/null)
  ok "found: $DEV ($FSTYPE, $(lsblk -dn -o SIZE "$DEV" 2>/dev/null | tr -d ' '))"
  PARENT=$(lsblk -no PKNAME "$DEV" 2>/dev/null | head -1)
  [ -n "$PARENT" ] && note "on disk /dev/$PARENT: $(lsblk -dn -o MODEL,SERIAL,TRAN "/dev/$PARENT" 2>/dev/null | xargs)"
else
  bad "no block device has this UUID: the disk is not connected / not powered / dead, or it was re-formatted"
fi
say "    all disks:"
lsblk -o NAME,SIZE,TYPE,FSTYPE,UUID,LABEL,MOUNTPOINT,MODEL 2>&1 | sed 's/^/    /'

# ---------------------------------------------------------------- 4. fstab / systemd
say "--- fstab and the mount unit"
FSTAB_LINE=$(awk -v m="$MOUNT" '$1 !~ /^#/ && $2==m' /etc/fstab 2>/dev/null | head -1)
if [ -n "$FSTAB_LINE" ]; then
  note "fstab: $FSTAB_LINE"
  case "$FSTAB_LINE" in
    *"$UUID_WANT"*) ok "fstab points at the expected UUID";;
    *) bad "fstab line for $MOUNT does not name UUID=$UUID_WANT — review it by hand (the doctor will not change it)";;
  esac
  case "$FSTAB_LINE" in *noauto*) bad "fstab has noauto: it is not mounted at boot";; esac
else
  bad "no fstab line for $MOUNT: nothing mounts it at boot"
fi
UNIT=$(systemd-escape --path --suffix=mount "$MOUNT" 2>/dev/null)
if [ -n "$UNIT" ]; then
  note "$UNIT: $(T 10 systemctl is-active "$UNIT" 2>&1) / $(T 10 systemctl is-enabled "$UNIT" 2>&1)"
  T 10 journalctl -u "$UNIT" -n 8 --no-pager 2>/dev/null | sed 's/^/    /'
fi

# ---------------------------------------------------------------- 5. disk / filesystem health
say "--- kernel log: disk and filesystem errors (last 2 days)"
T 20 journalctl -k --since "-2d" --no-pager 2>/dev/null \
  | grep -Ei "I/O error|blk_update_request|buffer I/O|EXT4-fs (error|warning)|XFS .*(error|corrupt|shutdown)|BTRFS (error|warning)|remount.*read-only|reset (high|super)speed|USB disconnect|ata[0-9.]+: (exception|failed|hard resetting)|medium error|offline device" \
  | tail -n 25 | sed 's/^/    /'
[ "${PIPESTATUS[1]:-1}" = "0" ] || note "no disk errors in the kernel log"
if [ -n "${DEV:-}" ]; then
  case "${FSTYPE:-}" in
    ext2|ext3|ext4)
      STATE=$(T 20 dumpe2fs -h "$DEV" 2>/dev/null | awk -F: '/^Filesystem state/{gsub(/^ +/,"",$2);print $2}')
      [ -n "$STATE" ] && { [ "$STATE" = "clean" ] && ok "ext4 state: clean" || bad "ext4 state: $STATE — needs fsck (unmounted): fsck.ext4 -f $DEV"; } ;;
    xfs)  note "xfs: if mount fails with 'Structure needs cleaning', run (unmounted): xfs_repair $DEV";;
    btrfs) note "btrfs: if mount fails, check: btrfs check --readonly $DEV";;
  esac
  if command -v smartctl >/dev/null && [ -n "${PARENT:-}" ]; then
    say "--- SMART /dev/$PARENT"
    T 30 smartctl -H -A "/dev/$PARENT" 2>&1 | grep -Ei "overall-health|result|Reallocated_Sector|Current_Pending|Offline_Uncorrectable|Power_On_Hours|Temperature_Celsius|Media and Data Integrity|Percentage Used" | sed 's/^/    /'
  else
    note "smartctl not installed (apt install smartmontools) — disk health not checked"
  fi
fi

# ---------------------------------------------------------------- 6. services
say "--- services"
for s in acs-hub-nas-setup.service acs-nas-control.service acs-nas.service acs-nas-trash.timer smbd.service acs-hub-meteor.service; do
  note "$s: $(T 10 systemctl is-active "$s" 2>&1 | head -1) / $(T 10 systemctl is-enabled "$s" 2>&1 | head -1)"
done
H=$(curl -s -m 4 http://127.0.0.1:30445/health 2>/dev/null)
[ -n "$H" ] && ok "NAS web health: $H" || bad "NAS web (127.0.0.1:30445) does not answer"
[ -r /var/lib/acs-hub/nas-integration.json ] && say "    nas-integration: $(python3 -c "import json;d=json.load(open('/var/lib/acs-hub/nas-integration.json'));print({k:d.get(k) for k in ('status','error','reason','at','updated_at','service','mount')})" 2>&1)"
M=$(curl -s -m 6 http://127.0.0.1:1790/status 2>/dev/null | python3 -c "import json,sys;d=json.load(sys.stdin);s=d.get('storage') or {};print({k:s.get(k) for k in ('mounted','ready','reason','recording_to','system_disk_fallback')})" 2>/dev/null)
[ -n "$M" ] && say "    Meteor archive: $M"

# ---------------------------------------------------------------- 7. verdict / repair
say "=== verdict"
if [ -n "$CUR_UUID" ] && [ "$CUR_UUID" = "$UUID_WANT" ]; then
  ok "the NAS volume is mounted. If NAS/Meteor still complain: systemctl restart acs-nas-control acs-nas acs-hub-meteor"
  NEED_MOUNT=0
elif [ -n "$CUR_UUID" ]; then
  bad "a different filesystem is mounted on $MOUNT. Unmount it (umount $MOUNT) after checking what it is; the doctor stops here."
  exit 1
elif [ -z "${DEV:-}" ]; then
  bad "the NAS disk itself is not visible to the HUB. Check its power and cable (USB/SATA), then run this again."
  say "    If the disk was replaced or re-formatted, its UUID changed: the new UUID must be written to"
  say "    /etc/acs-hub/nas.json (expected_uuid) on purpose — NAS refuses unknown disks so it never fills the system disk."
  exit 1
else
  NEED_MOUNT=1
  say "  The disk is there ($DEV) but not mounted."
fi

if [ $REPAIR = 0 ]; then
  [ "$NEED_MOUNT" = 1 ] && say "  Safe repair: bash $0 --repair   (mounts UUID=$UUID_WANT on $MOUNT, restarts NAS and Meteor)"
  exit 0
fi

say "=== repair"
if [ "$NEED_MOUNT" = 1 ]; then
  if [ "${STATE:-clean}" != "clean" ]; then
    bad "filesystem is not clean — run fsck first (see above); not mounting."
    exit 1
  fi
  if [ -z "$FSTAB_LINE" ]; then
    PASS=2; case "$FSTYPE" in xfs|btrfs) PASS=0;; esac
    cp -a /etc/fstab "/etc/fstab.before-acs-nas-doctor-$(date +%Y%m%d-%H%M%S)"
    printf '# ACS NAS data volume (added by acs_nas_doctor.sh)\nUUID=%s %s %s defaults,nofail,x-systemd.device-timeout=30s 0 %s\n' \
      "$UUID_WANT" "$MOUNT" "$FSTYPE" "$PASS" >> /etc/fstab
    ok "fstab line added (backup /etc/fstab.before-acs-nas-doctor-*)"
    T 60 systemctl daemon-reload || bad "systemctl daemon-reload failed/timed out"
  fi
  mkdir -p "$MOUNT"
  T 120 mount "$MOUNT" 2>&1 | sed 's/^/    /'
  CUR_UUID=$(findmnt -n -o UUID --mountpoint "$MOUNT" 2>/dev/null | head -1)
  if [ "$CUR_UUID" != "$UUID_WANT" ]; then
    bad "mount failed — see the message above and the kernel log: dmesg | tail -n 30"
    exit 1
  fi
  ok "mounted $DEV on $MOUNT"
fi
T 30 systemctl reset-failed acs-hub-nas-setup.service acs-nas-control.service acs-nas.service acs-hub-meteor.service 2>/dev/null
T 30 systemctl start --no-block acs-hub-nas-setup.service && ok "acs-hub-nas-setup started (re-checks NAS install and SSO in the background)"
T 60 systemctl restart acs-nas-control.service acs-nas.service && ok "acs-nas restarted" || bad "acs-nas restart failed: journalctl -u acs-nas -n 50"
T 90 systemctl restart acs-hub-meteor.service && ok "acs-hub-meteor restarted (Meteor archive back on $MOUNT)" || bad "acs-hub-meteor restart failed"
sleep 3
H=$(curl -s -m 4 http://127.0.0.1:30445/health 2>/dev/null)
[ -n "$H" ] && ok "NAS web health: $H" || note "NAS web not up yet — it can take up to a minute; check: curl -s http://127.0.0.1:30445/health"
say "=== done"

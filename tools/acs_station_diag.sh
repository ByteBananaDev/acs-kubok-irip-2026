#!/usr/bin/env bash
# ACS station diagnostics (B379). READ-ONLY: changes nothing on the station.
# Run on the VPS as root:  bash acs_station_diag.sh > /tmp/acs-diag.txt 2>&1
# then send /tmp/acs-diag.txt. Secrets (tokens, passwords) are not printed.
set -u
HUB="${ACS_HUB_IP:-10.70.0.3}"
# A failing block prints one short line instead of a traceback.
py() { python3 -c "$1" 2>&1 | grep -vE '^(Traceback|  File|    )' ; }
get() { curl -s -m "${2:-8}" "$1" 2>/dev/null || echo '{"_unreachable": true}'; }

echo "=== $(date -u +%FT%TZ) VPS $(hostname)"
echo "--- VPS update (launcher)"
py "import json
d=json.load(open('/data/acs/update/state.json'))
for k in ('launcher_version','status','current_version','update_channel','auto_update_enabled','failed_version','failed_versions','last_failure','deferred_reasons','last_error'):
    print(k,'=',d.get(k))"

echo "--- HUB Meteor ($HUB:1790)"
get "http://$HUB:1790/status" 10 | py "import json,sys,time
d=json.load(sys.stdin)
if d.get('_unreachable'): print('UNREACHABLE (no answer)'); raise SystemExit
print('version',d.get('version'),'| readiness',d.get('readiness'))
print('plan items',len(d.get('plan') or []),'| plan received',d.get('plan_received_at'))
st=d.get('storage') or {}
# B386: the real storage fields (B379 printed keys that do not exist)
print('archive',{k:st.get(k) for k in ('archive_dir','require_mount','mounted','ready','reason','recording_to','system_disk_fallback','fallback_mode')},'free GiB',round((st.get('free_bytes') or 0)/2**30,1))
for r in d.get('receivers') or []:
    print('receiver',r.get('receiver_id'),r.get('state'),'streaming=',r.get('streaming'),'reason=',r.get('reason'),'hrpt=',r.get('hrpt'))
for p in (d.get('plan') or [])[:6]:
    print('plan',p.get('object_id'),p.get('profile'),p.get('receiver'),'aos',time.strftime('%d.%m %H:%M',time.gmtime(float(p.get('aos',0))/(1000 if float(p.get('aos',0))>1e11 else 1))),'peak',p.get('max_el_deg'),'post',p.get('antenna_post_id'))
for j in (d.get('jobs') or [])[:8]:
    print('job',j.get('object_id'),j.get('profile'),j.get('receiver_id'),j.get('state'),'err=',str(j.get('error') or '')[:120],'gain=',(j.get('gain_staging') or {}).get('final'))
print('calibration',json.dumps(d.get('calibration'),ensure_ascii=False)[:600])"

for P in 1767:pluto_100 1777:pluto_101; do
  port=${P%%:*}; name=${P##*:}
  echo "--- Pluto $name ($HUB:$port)"
  get "http://$HUB:$port/status" 6 | py "import json,sys
d=json.load(sys.stdin)
if d.get('_unreachable'): print('UNREACHABLE (no answer)'); raise SystemExit
t=d.get('tuning') or d.get('backend',{}).get('tuning') or {}
bp=d.get('backend_pluto') or {}
print('receiver',d.get('receiver_id'),'| kind',d.get('backend_kind'),'| connected',d.get('backend_connected'),'| reason',d.get('backend_reason') or d.get('backend_error'))
print('tuning', {k:t.get(k) for k in ('center_hz','sample_rate','gain_db','agc','bandwidth_hz','rx2_gain_db','rx2_agc')})
print('pluto', {k:bp.get(k) for k in ('uri','channels','channels_reason','link_mbit_s','link_overload','link_drops','link_error')})
print('iq bytes/s',d.get('iq_bytes_per_sec'),'| dropped samples',d.get('dropped_samples'),'| dropped frames',d.get('dropped_frames'))"
  get "http://$HUB:$port/spectrum" 6 | py "import json,sys,statistics as s
d=json.load(sys.stdin); b=d.get('bins') or []
if d.get('_unreachable'): print('spectrum: UNREACHABLE'); raise SystemExit
if not b: print('spectrum: NO BINS, stream=',d.get('stream')); raise SystemExit
b=sorted(b); n=len(b); med=b[n//2]
print('spectrum bins',n,'| floor(median) %.1f dB | p99 %.1f | max %.1f | max-floor %.1f dB | stdev %.2f'%(med,b[int(n*.99)],b[-1],b[-1]-med,s.pstdev(b)))
print('  -> flat' if b[-1]-med<3 else '  -> signals above floor')"
done

echo "--- Pluto configs on HUB are read on the HUB (see second block of the instructions)"
echo "=== end"

#!/usr/bin/env bash
set -Eeuo pipefail
# B376: every systemctl call is bounded; a host whose systemd hangs on
# daemon-reload must fail this optional installer, not hang it.
sc(){ timeout --kill-after=5 20 systemctl "$@"; }
if [[ "$(hostname -s)" != rh2288v3-1 ]] && ! ip -o -4 addr show | grep -q ' 10\.70\.0\.2/'; then
    echo 'Security web: this VPS does not host the camera frontend.'
    exit 0
fi
src=$(cd "$(dirname "$0")" && pwd)
dest=/opt/acs-security-web
units=/etc/systemd/system
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
files=(serve.py ui/index.html ui/app.js ui/style.css ui/archive.js)
unitfiles=(acs-security-web.socket acs-security-web.service)
was_enabled=$(sc is-enabled acs-security-web.socket 2>/dev/null || :)
was_listening=$(sc is-active acs-security-web.socket || :)
was_running=$(sc is-active acs-security-web.service || :)
for name in "${files[@]}"; do
    if [[ -f "$dest/$name" ]]; then install -D -m 0644 "$dest/$name" "$tmp/app/$name"; fi
done
for name in "${unitfiles[@]}"; do
    if [[ -f "$units/$name" ]]; then install -D -m 0644 "$units/$name" "$tmp/units/$name"; fi
done
restore(){
    sc stop acs-security-web.socket acs-security-web.service 2>/dev/null || :
    if [[ $was_enabled != enabled ]]; then sc disable acs-security-web.socket 2>/dev/null || :; fi
    for name in "${files[@]}"; do
        if [[ -f "$tmp/app/$name" ]]; then cp -p "$tmp/app/$name" "$dest/$name"; else rm -f "$dest/$name"; fi
    done
    for name in "${unitfiles[@]}"; do
        if [[ -f "$tmp/units/$name" ]]; then cp -p "$tmp/units/$name" "$units/$name"; else rm -f "$units/$name"; fi
    done
    sc daemon-reload
    if [[ $was_listening == active ]]; then sc start acs-security-web.socket; fi
    if [[ $was_running == active ]]; then sc start acs-security-web.service; fi
}
trap 'rc=$?; trap - ERR; restore; exit "$rc"' ERR
install -d -m 0755 "$dest" "$dest/ui"
for name in "${files[@]}"; do install -m 0644 "$src/$name" "$dest/$name"; done
for name in "${unitfiles[@]}"; do install -m 0644 "$src/$name" "$units/$name"; done
sc daemon-reload
sc enable --now acs-security-web.socket
sc restart acs-security-web.service
sc is-active --quiet acs-security-web.socket
sc is-active --quiet acs-security-web.service

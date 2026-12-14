#!/usr/bin/env bash
# Установка или обновление ACS Studie на VPS ACS.
#
#   sudo ./deploy/INSTALL_STUDIE.sh --domain studie.example.ru \
#        [--acs-url https://radio.rtymirea.ru] [--listen 127.0.0.1|10.70.0.2] [--port 40300]
#
# Что делает:
#   - системный пользователь acs-studie, каталоги /opt/acs-studie, /var/lib/acs-studie,
#     /var/log/acs-studie, /etc/acs-studie;
#   - копирует релиз в /opt/acs-studie/releases/<версия>, ставит зависимости,
#     переключает /opt/acs-studie/current, проверяет содержание валидатором;
#   - создаёт /etc/acs-studie/studie.env и секрет входа (если их ещё нет);
#   - ставит и (пере)запускает только acs-studie.service.
# Чего НЕ делает: не трогает сервисы, базу, файлы и окружение ACS, не меняет
# конфигурацию nginx и не получает сертификаты - эти шаги в docs/DEPLOY.md
# выполняются отдельно и осознанно.
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then echo "INSTALL_STUDIE.sh must run as root" >&2; exit 2; fi
SRC="$(cd "$(dirname "$0")/.." && pwd)"
DOMAIN=""; ACS_URL="https://radio.rtymirea.ru"; LISTEN="127.0.0.1"; PORT="40300"
while [ "$#" -gt 0 ]; do
  case "$1" in
    --domain) DOMAIN="${2:-}"; shift 2;;
    --acs-url) ACS_URL="${2:-}"; shift 2;;
    --listen) LISTEN="${2:-}"; shift 2;;
    --port) PORT="${2:-}"; shift 2;;
    *) echo "Unknown argument: $1" >&2; exit 2;;
  esac
done
[ -n "$DOMAIN" ] || { echo "--domain is required (the Studie domain, not the ACS one)" >&2; exit 2; }

NODE="$(command -v node || true)"
[ -n "$NODE" ] || { echo "Node.js >= 22.5 is required" >&2; exit 3; }
"$NODE" -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=5)?0:1)' \
  || { echo "Node.js >= 22.5 is required (node:sqlite); found $("$NODE" -v)" >&2; exit 3; }
[ "$NODE" = /usr/bin/node ] || echo "WARNING: node is $NODE; acs-studie.service uses /usr/bin/node - adjust ExecStart if needed"

VERSION="$("$NODE" -p 'require(process.argv[1]).version' "$SRC/VERSION.json")"
BUILD="$("$NODE" -p 'require(process.argv[1]).build' "$SRC/VERSION.json")"
ROOT=/opt/acs-studie
REL="$ROOT/releases/$VERSION-b$BUILD"

id acs-studie >/dev/null 2>&1 || useradd --system --home-dir /var/lib/acs-studie --shell /usr/sbin/nologin acs-studie
install -d -m 0755 "$ROOT" "$ROOT/releases"
install -d -m 0700 -o acs-studie -g acs-studie /var/lib/acs-studie
install -d -m 0750 -o acs-studie -g acs-studie /var/log/acs-studie
install -d -m 0750 -o root -g acs-studie /etc/acs-studie

rm -rf "$REL.new"
mkdir -p "$REL.new"
( cd "$SRC" && tar --exclude=./node_modules --exclude=./data --exclude=./.env -cf - . ) | ( cd "$REL.new" && tar -xf - )
( cd "$REL.new" && npm ci --omit=dev --no-audit --no-fund --loglevel=error )
"$NODE" --no-warnings "$REL.new/tools/validate_content.js" --content "$REL.new/content"
chown -R root:root "$REL.new"; chmod -R go-w "$REL.new"
rm -rf "$REL"; mv "$REL.new" "$REL"

if [ ! -f /etc/acs-studie/sso-secret ]; then
  umask 077
  head -c 48 /dev/urandom | base64 | tr -d '\n/+=' | head -c 56 > /etc/acs-studie/sso-secret
  chown root:root /etc/acs-studie/sso-secret; chmod 0600 /etc/acs-studie/sso-secret
  NEW_SECRET=1
fi
if [ ! -f /etc/acs-studie/studie.env ]; then
  sed -e "s#^STUDIE_PUBLIC_URL=.*#STUDIE_PUBLIC_URL=https://$DOMAIN#" \
      -e "s#^STUDIE_ACS_PUBLIC_URL=.*#STUDIE_ACS_PUBLIC_URL=$ACS_URL#" \
      -e "s#^STUDIE_HOST=.*#STUDIE_HOST=$LISTEN#" \
      -e "s#^STUDIE_PORT=.*#STUDIE_PORT=$PORT#" "$REL/deploy/studie.env.example" > /etc/acs-studie/studie.env
  if [ "$LISTEN" != "127.0.0.1" ]; then sed -i "s#^STUDIE_TRUST_PROXY=.*#STUDIE_TRUST_PROXY=10.70.0.1#" /etc/acs-studie/studie.env; fi
  chown root:acs-studie /etc/acs-studie/studie.env; chmod 0640 /etc/acs-studie/studie.env
fi

ln -sfn "$REL" "$ROOT/current"
install -m 0644 "$REL/deploy/acs-studie.service" /etc/systemd/system/acs-studie.service
install -m 0644 "$REL/deploy/logrotate-acs-studie" /etc/logrotate.d/acs-studie
systemctl daemon-reload
systemctl enable acs-studie.service >/dev/null
systemctl restart acs-studie.service

HOST="$(sed -n 's/^STUDIE_HOST=//p' /etc/acs-studie/studie.env | tail -1)"; HOST="${HOST:-127.0.0.1}"
PORT_NOW="$(sed -n 's/^STUDIE_PORT=//p' /etc/acs-studie/studie.env | tail -1)"; PORT_NOW="${PORT_NOW:-40300}"
ok=0
for _ in $(seq 1 40); do
  if curl -fsS --max-time 2 "http://$HOST:$PORT_NOW/healthz" >/dev/null 2>&1; then ok=1; break; fi
  sleep 0.5
done
[ "$ok" = 1 ] || { echo "STUDIE_HEALTH=FAILED - journalctl -u acs-studie -n 50" >&2; exit 4; }
echo "STUDIE_RELEASE=$REL"
echo "STUDIE_HEALTH=OK http://$HOST:$PORT_NOW/healthz"
echo "ACS_SERVICES=NOT_TOUCHED NGINX=NOT_TOUCHED"
if [ "${NEW_SECRET:-0}" = 1 ]; then
  echo
  echo "A new sign-in secret was created in /etc/acs-studie/sso-secret."
  echo "Put the same value into the ACS environment (not printed here):"
  echo "  ACS_STUDIE_SSO_ENABLED=1"
  echo "  ACS_STUDIE_PUBLIC_URL=https://$DOMAIN"
  echo "  ACS_STUDIE_SSO_SECRET=<contents of /etc/acs-studie/sso-secret>"
  echo "and restart ACS at an idle moment (see docs/DEPLOY.md)."
fi

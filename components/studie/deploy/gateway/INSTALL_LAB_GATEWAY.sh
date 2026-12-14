#!/usr/bin/env bash
# ACS Studie на шлюзе Selectel: сайт https://lab.rtymirea.ru -> 10.70.0.2:40300 (WireGuard).
#
# Запуск на шлюзе от root, после того как A-запись lab.rtymirea.ru указывает на этот шлюз:
#   sudo ./INSTALL_LAB_GATEWAY.sh                 # проверки + установка
#   sudo ./INSTALL_LAB_GATEWAY.sh --check         # только проверки, ничего не меняет
#   EMAIL=admin@example.ru sudo -E ./INSTALL_LAB_GATEWAY.sh   # почта для Let's Encrypt
#
# Что меняет: только файлы этого сайта (acs-studie-lab) и зоны Studie
# (00-studie-zones.conf), каталог /var/www/letsencrypt и сертификат lab.rtymirea.ru.
# Сайты radio/gpt/node.rtymirea.ru не трогает. Перед каждой перезагрузкой nginx - nginx -t;
# если проверка не прошла, прежние файлы возвращаются и nginx не перезагружается.
# Повторный запуск безопасен.
set -euo pipefail

DOMAIN="${DOMAIN:-lab.rtymirea.ru}"
BACKEND="${BACKEND:-10.70.0.2:40300}"
WEBROOT=/var/www/letsencrypt
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VHOST_SRC="$HERE/lab.rtymirea.ru.conf"
ZONES_SRC="$HERE/../00-studie-zones.conf"
ZONES=/etc/nginx/conf.d/00-studie-zones.conf
CHECK_ONLY=0
[ "${1:-}" = "--check" ] && CHECK_ONLY=1

say() { printf '%s\n' "$*"; }
die() { printf 'ОШИБКА: %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" = 0 ] || die "запустите от root (sudo)"
command -v nginx >/dev/null || die "nginx не найден"
[ -f "$VHOST_SRC" ] || die "нет $VHOST_SRC"
[ -f "$ZONES_SRC" ] || die "нет $ZONES_SRC"
[ "$DOMAIN" = "lab.rtymirea.ru" ] || die "файл сайта написан для lab.rtymirea.ru; для другого домена поправьте его"

if [ -d /etc/nginx/sites-available ] && [ -d /etc/nginx/sites-enabled ]; then
  SITE=/etc/nginx/sites-available/acs-studie-lab
  LINK=/etc/nginx/sites-enabled/acs-studie-lab
else
  SITE=/etc/nginx/conf.d/acs-studie-lab.conf
  LINK=""
fi

# 1. DNS: домен должен указывать на этот шлюз (иначе Let's Encrypt не выдаст сертификат).
DNS_IPS="$({ getent ahostsv4 "$DOMAIN" 2>/dev/null || true; } | awk '{print $1}' | sort -u | tr '\n' ' ')"
MY_IPS=" $(hostname -I 2>/dev/null || true) "
PUBLIC_IP="$(curl -4 -fsS --max-time 5 https://api.ipify.org 2>/dev/null || true)"
[ -n "$PUBLIC_IP" ] && MY_IPS="$MY_IPS$PUBLIC_IP "
DNS_OK=0
for ip in $DNS_IPS; do case "$MY_IPS" in *" $ip "*) DNS_OK=1;; esac; done
say "DNS $DOMAIN -> ${DNS_IPS:-(не найдено)}; адреса шлюза:${MY_IPS}"
[ "$DNS_OK" = 1 ] && say "DNS: OK" || say "DNS: домен пока не указывает на этот шлюз"

# 2. Studie за WireGuard (не обязателен для установки, но без него сайт ответит 502).
if curl --noproxy "*" -fsS --max-time 5 "http://$BACKEND/healthz" >/dev/null 2>&1; then
  say "Studie http://$BACKEND/healthz: OK"
else
  say "Studie http://$BACKEND/healthz: не отвечает (ACS_STUDIE_ENABLED=1 на VPS? порт 40300 открыт для 10.70.0.1?)"
fi

# 3. Сертификат.
CERT="/etc/letsencrypt/live/$DOMAIN/fullchain.pem"
[ -f "$CERT" ] && say "сертификат: есть ($CERT)" || say "сертификат: нет, будет получен через certbot --webroot"

if [ "$CHECK_ONLY" = 1 ]; then say "--check: ничего не изменено"; exit 0; fi
[ "$DNS_OK" = 1 ] || [ "${FORCE:-0}" = 1 ] || die "сначала A-запись $DOMAIN на этот шлюз (или FORCE=1, если адрес за NAT)"
command -v certbot >/dev/null || [ -f "$CERT" ] || die "certbot не найден (apt install certbot)"

BACKUP="$(mktemp -d /tmp/acs-studie-lab.XXXXXX)"
for f in "$SITE" "$ZONES"; do
  if [ -e "$f" ]; then cp -a "$f" "$BACKUP/"; fi
done
restore() {  # вернуть прежние файлы сайта и зон; nginx перечитывает их, только если они проходят nginx -t
  say "$1: возвращаю прежние файлы из $BACKUP"
  if [ -e "$BACKUP/$(basename "$SITE")" ]; then
    cp -a "$BACKUP/$(basename "$SITE")" "$SITE"
  else
    rm -f "$SITE"
    if [ -n "$LINK" ]; then rm -f "$LINK"; fi
  fi
  if [ -e "$BACKUP/$(basename "$ZONES")" ]; then
    cp -a "$BACKUP/$(basename "$ZONES")" "$ZONES"
  elif [ "${ZONES_NEW:-0}" = 1 ]; then
    rm -f "$ZONES"
  fi
  if nginx -t >/dev/null 2>&1; then systemctl reload nginx; fi
  exit 1
}
apply() {  # проверить и перезагрузить nginx, при ошибке - откат
  if nginx -t; then systemctl reload nginx; else restore "nginx -t не прошёл"; fi
}
enable_site() {
  if [ -n "$LINK" ]; then ln -sfn "$SITE" "$LINK"; fi
}

# Зоны ограничения частоты (контекст http); если такие зоны уже объявлены, файл не нужен.
ZONES_NEW=0
if [ ! -e "$ZONES" ]; then
  if grep -rqs "zone=studie_auth:" /etc/nginx/nginx.conf /etc/nginx/conf.d; then
    say "зоны studie_* уже объявлены, $ZONES не ставлю"
  else
    install -m 0644 "$ZONES_SRC" "$ZONES"; ZONES_NEW=1
  fi
fi
mkdir -p "$WEBROOT"

# 4. Нет сертификата: сначала только порт 80 (для проверки Let's Encrypt), потом certbot.
if [ ! -f "$CERT" ]; then
  # только первый server (порт 80: acme-challenge и редирект), без upstream и блока 443
  awk '/^server \{/{n++} n<=1' "$VHOST_SRC" | sed '/^upstream /d' > "$SITE.tmp"
  mv "$SITE.tmp" "$SITE"; chmod 0644 "$SITE"; enable_site; apply
  if [ -n "${EMAIL:-}" ]; then MAIL=(--email "$EMAIL"); else MAIL=(--register-unsafely-without-email); fi
  if ! certbot certonly --webroot -w "$WEBROOT" -d "$DOMAIN" --non-interactive --agree-tos "${MAIL[@]}" \
      --deploy-hook "systemctl reload nginx"; then
    restore "certbot не получил сертификат (DNS ещё не обновился? порт 80 шлюза открыт?)"
  fi
fi

# 5. Полный сайт: TLS и прокси на Studie.
install -m 0644 "$VHOST_SRC" "$SITE"; enable_site; apply

# 6. Проверка снаружи через этот nginx. systemctl reload возвращается сразу, а старые
# процессы nginx (без сайта на 443) ещё несколько мгновений отвечают: до 10 попыток раз в секунду.
CODE=000
for _ in 1 2 3 4 5 6 7 8 9 10; do
  CODE="$(curl --noproxy "*" -sS -o /dev/null -w '%{http_code}' --max-time 10 --resolve "$DOMAIN:443:127.0.0.1" "https://$DOMAIN/healthz" 2>/dev/null || true)"
  [ "$CODE" != "000" ] && break
  sleep 1
done
[ "$CODE" = "000" ] && say "TLS-проверка не прошла: echo | openssl s_client -connect 127.0.0.1:443 -servername $DOMAIN | openssl x509 -noout -subject"
say "https://$DOMAIN/healthz через nginx шлюза: HTTP $CODE (200 - Studie отвечает; 502 - Studie на VPS не запущен или порт закрыт)"
say "Готово. Резервные копии прежних файлов: $BACKUP"

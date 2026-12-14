# ACS Studie: развёртывание на VPS ACS под отдельным доменом (lab.rtymirea.ru)

## Основной способ: вместе с релизом ACS

Studie входит в пакет VPS (`components/studie` вместе со своими `node_modules`) начиная с ACS 1.8.0.0 LASTTEST44 STUDIE1 B297. Лаунчер ACS скачивает и ставит релиз как обычно; `tools/mcs_local_supervisor.py` из релиза запускает Studie третьей службой рядом с ACS и sandboxd. Обновления Studie приходят с обновлениями ACS, отдельно ставить ничего не нужно.

- Studie - отдельный процесс: свой порт (40300), своя база и данные в `$ACS_DATA_DIR/studie` (вне каталогов релизов, обновления их не трогают), своё окружение - только его настройки, без секретов ACS.
- Падение Studie перезапускает только Studie (пауза 2, 5, 15, 60 с); ACS и sandboxd не трогаются. Проверка нового релиза лаунчером смотрит только на ACS, поэтому ошибка в Studie не мешает обновлению ACS.
- Если лаунчер работает от root и есть системный пользователь `acs-studie`, Studie работает от него: базу ACS (0640) и файл ключа входа (0600) он прочитать не может.

### 1. Включить (окружение ACS, например `/data/acs/config/acs.env`)

```
ACS_STUDIE_ENABLED=1
ACS_STUDIE_PUBLIC_URL=https://lab.rtymirea.ru
# по желанию: регистрация на почту МИРЭА с номером студенческого билета
ACS_SELF_REGISTRATION_ENABLED=1
```

Остальное выводится само: Studie слушает там же, где ACS (`ACS_HOST`), на порту 40300 (`ACS_STUDIE_HOST`, `ACS_STUDIE_PORT` - если нужно иначе); адрес ACS для обмена кода - `ACS_HOST:ACS_PORT`; доверенный прокси - `ACS_STUDIE_TRUST_PROXY` или `ACS_TRUST_PROXY`; production - как у ACS. Studie за шлюзом должен доверять X-Forwarded-For только шлюзу: задайте `STUDIE_TRUST_PROXY=10.70.0.1` в `$ACS_DATA_DIR/studie/studie.env` (без настройки в production - один прокси с loopback или частного адреса; `true` значит то же, а не «любая цепочка»). Иначе все клиенты видны как шлюз и делят один лимит частоты (`docs/LAUNCH_CHECKLIST.md`, раздел 4). Ключ входа супервизор при первом запуске создаёт в `$ACS_DATA_DIR/studie/sso-secret` (0600), ACS читает тот же файл. Дополнительные настройки Studie (`STUDIE_*`) можно положить в `$ACS_DATA_DIR/studie/studie.env`.

Для изоляции (если лаунчер работает от root): `sudo useradd --system --no-create-home --shell /usr/sbin/nologin acs-studie`.

Перезапустите ACS из MCSManager в момент без пролётов и сеансов наведения. В консоли появится `ACS supervisor: ...` о запуске Studie; проверка: `curl -fsS http://<ACS_HOST>:40300/healthz`.

### 2. Домен lab.rtymirea.ru и TLS на шлюзе (один раз)

1. DNS: A-запись `lab.rtymirea.ru` на публичный адрес шлюза Selectel - тот же, что у `radio.rtymirea.ru` (`dig +short radio.rtymirea.ru`).
2. На VPS порт Studie открыт только для шлюза (если ещё не так): `sudo ./deploy/studie-ingress-firewall.sh` (по умолчанию `wg-aihub`, `10.70.0.1` → `10.70.0.2:40300`). Проверка со шлюза: `curl -fsS http://10.70.0.2:40300/healthz`.
3. На шлюзе, из каталога `components/studie/deploy/gateway` (скопировать с VPS или из репозитория):

```
sudo ./INSTALL_LAB_GATEWAY.sh --check            # только проверки: DNS, Studie за WireGuard, сертификат
EMAIL=<почта для Let's Encrypt> sudo -E ./INSTALL_LAB_GATEWAY.sh
```

Скрипт ставит только сайт `acs-studie-lab` и зоны `00-studie-zones.conf`, сайты radio/gpt/node не трогает. Если сертификата нет, сначала включает только порт 80, получает сертификат через `certbot --webroot` (`/var/www/letsencrypt`, перезагрузка nginx при продлении), затем ставит сайт с TLS и прокси на `10.70.0.2:40300` (`lab.rtymirea.ru.conf`). Перед каждой перезагрузкой nginx - `nginx -t`; при ошибке прежние файлы возвращаются. В конце - проверка `https://lab.rtymirea.ru/healthz` через nginx шлюза: 200 - Studie отвечает, 502 - Studie на VPS не запущен или порт закрыт.

Пока DNS и сайт на шлюзе не готовы, Studie работает, но снаружи недоступен. Если nginx стоит на самом VPS, вместо шлюза - `deploy/nginx-studie-local.conf.example` (пункт 3 ниже).

## Другой способ: отдельная служба systemd

Если Studie нужно держать вне лаунчера ACS (например, на другой машине), его можно поставить отдельной службой по шагам ниже; тогда в ACS включают только вход: `ACS_STUDIE_SSO_ENABLED=1`, `ACS_STUDIE_PUBLIC_URL`, `ACS_STUDIE_SSO_SECRET` (тот же, что у Studie).

Studie работает на том же VPS, что и ACS (10.70.0.2), но отдельным сервисом. Ничего из этого не перезапускает сервисы ACS, кроме шага 4, который вы выполняете сами в спокойный момент.

## 0. Что нужно

- Node.js ≥ 22.5 (`/usr/bin/node`), `npm`, `curl`.
- Домен для Studie (не поддомен-путь ACS), `lab.rtymirea.ru`, с A-записью на публичный адрес, где работает nginx с TLS.
- ACS с релизом B297 (модуль входа `studie-sso`).

## 1. Какой вариант прокси

По репозиторию и истории развёртывания TLS для `radio.rtymirea.ru` завершает nginx на шлюзе Selectel (10.70.0.1), а ACS работает на 10.70.0.2 за WireGuard. Проверьте на месте:

```
# на VPS ACS
ss -ltnp | grep -E ':(80|443|39999)\b'
ls /etc/nginx/sites-enabled 2>/dev/null
```

- **Вариант 1 - TLS на шлюзе** (443 на VPS не слушается): Studie слушает `10.70.0.2:40300`, порт открыт только для шлюза (`deploy/studie-ingress-firewall.sh`), виртуальный хост ставится на шлюз (`deploy/nginx-studie-gateway.conf.example`).
- **Вариант 2 - nginx на VPS** (443 слушает nginx на VPS): Studie слушает только `127.0.0.1:40300`, виртуальный хост рядом с ACS (`deploy/nginx-studie-local.conf.example`).

## 2. Установка Studie (на VPS ACS)

```
cd <распакованный релиз или checkout>/components/studie
sudo ./deploy/INSTALL_STUDIE.sh --domain lab.rtymirea.ru --acs-url https://radio.rtymirea.ru --listen 127.0.0.1   # вариант 2
sudo ./deploy/INSTALL_STUDIE.sh --domain lab.rtymirea.ru --acs-url https://radio.rtymirea.ru --listen 10.70.0.2   # вариант 1
```

Скрипт создаёт пользователя `acs-studie`, `/opt/acs-studie/releases/<версия>` → `/opt/acs-studie/current`, `/var/lib/acs-studie` (БД, исходники, импорт), `/var/log/acs-studie`, `/etc/acs-studie/studie.env` и секрет входа `/etc/acs-studie/sso-secret` (0600 root, передаётся сервису через `LoadCredential`), ставит `acs-studie.service` и проверяет `/healthz`. Сервисы ACS и nginx он не трогает.

Лимиты сервиса (`deploy/acs-studie.service`): `MemoryHigh=1536M`, `MemoryMax=2G`, `CPUQuota=200%` (два ядра), `TasksMax=256`, куча Node `--max-old-space-size=160` - это потолок, а не резерв: при 100 одновременно работающих студентах пик - около 150 МБ памяти и меньше одного ядра (`docs/LOAD_TEST.md`). Под супервизором ACS этих лимитов нет: Studie - дочерний процесс в том же окружении, что и ACS. `CPUWeight=20`, `IOWeight=20`, `Nice=10` отдают ACS приоритет только когда процессор занят; каталоги ACS недоступны (`InaccessiblePaths`).

Для варианта 1 дополнительно:

```
sudo install -m 0644 /opt/acs-studie/current/deploy/acs-studie-firewall.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now acs-studie-firewall.service
```

## 3. Виртуальный хост и TLS (на машине с nginx)

```
sudo install -m 0644 deploy/00-studie-zones.conf /etc/nginx/conf.d/00-studie-zones.conf
sudo sed 's/studie.example.ru/lab.rtymirea.ru/g' deploy/nginx-studie-<вариант>.conf.example | sudo tee /etc/nginx/sites-available/acs-studie >/dev/null
# сначала только блок :80, чтобы получить сертификат, затем:
sudo certbot certonly --webroot -w /var/www/letsencrypt -d lab.rtymirea.ru
sudo ln -s /etc/nginx/sites-available/acs-studie /etc/nginx/sites-enabled/acs-studie
sudo nginx -t && sudo systemctl reload nginx
```

`reload` nginx не обрывает работающие соединения ACS. Оба примера проверены `nginx -t`.

## 4. Включить вход в ACS

В окружении ACS (persistent env, не в каталоге релиза):

```
ACS_STUDIE_SSO_ENABLED=1
ACS_STUDIE_PUBLIC_URL=https://lab.rtymirea.ru
ACS_STUDIE_SSO_SECRET=<содержимое /etc/acs-studie/sso-secret>
# если ACS слушает только 10.70.0.2, а не loopback:
# ACS_STUDIE_SSO_TOKEN_ALLOWED_IPS=127.0.0.1,::1,10.70.0.2
```

В `/etc/acs-studie/studie.env` при этом: `STUDIE_ACS_INTERNAL_URL=http://127.0.0.1:39999` (или `http://10.70.0.2:39999`). Перезапуск ACS - в момент без сеансов наведения и пролётов. После этого пункт «ACS Studie» в меню ACS ведёт в Studie.

Регистрация студентов (почта МИРЭА) включается там же, в окружении ACS:

```
ACS_SELF_REGISTRATION_ENABLED=1
# по умолчанию edu.mirea.ru,mirea.ru - только точные домены
# ACS_SELF_REGISTRATION_DOMAINS=edu.mirea.ru,mirea.ru
# камеры внутри помещений, скрытые от студентов (пусто - показывать все)
# ACS_STUDENT_HIDDEN_CAMERA_CHANNELS=9,10
```

Нужна рабочая почта ACS (SMTP в настройках ACS): код регистрации и код входа приходят письмом; в production регистрация не работает, пока почта в тестовом режиме. Проверка: `https://radio.rtymirea.ru/register` → почта МИРЭА → код из письма → вход с логином, паролем и кодом → в меню ACS видно «ACS Studie», в Studie - имя студента.

## 5. Проверка

```
curl -fsS http://127.0.0.1:40300/healthz            # {"ok":true,...,"content_errors":0}
curl -sI https://lab.rtymirea.ru/login | grep -i content-security-policy
```

В браузере: `https://lab.rtymirea.ru` → «Войти через ACS» → вход ACS → возврат в Studie с вашим именем.

## Обновление, откат, резервная копия

- Обновление - тот же `INSTALL_STUDIE.sh` из новой версии; перезапускается только `acs-studie`.
- Откат: `ln -sfn /opt/acs-studie/releases/<прошлая> /opt/acs-studie/current && systemctl restart acs-studie`.
- Резервные копии: Studie сам делает снимок базы раз в сутки (последние 14, `<данные>/backups/`), восстановление - `tools/restore_backup.cjs` (`docs/BACKUP.md`). Настройки `/etc/acs-studie` копируйте отдельно.
- Логи: `journalctl -u acs-studie` и `/var/log/acs-studie/studie.log`.
- Перечитать содержание без перезапуска: `systemctl reload acs-studie`.

## Локальный запуск (разработка)

```
cd components/studie
npm install
cat > .env <<'EOF'
STUDIE_PUBLIC_URL=http://127.0.0.1:40300
STUDIE_ACS_PUBLIC_URL=http://127.0.0.1:39999
STUDIE_DEV_LOGIN=1
EOF
npm run dev        # http://127.0.0.1:40300, кнопка «Войти локально»
npm test
```

`STUDIE_DEV_LOGIN` запрещён в production (сервис не стартует). Чтобы проверить настоящий вход, запустите ACS из корня репозитория с `ACS_STUDIE_SSO_ENABLED=1`, `ACS_STUDIE_PUBLIC_URL=http://127.0.0.1:40300`, одинаковым секретом с обеих сторон (`ACS_STUDIE_SSO_SECRET` и `STUDIE_SSO_CLIENT_SECRET`) - так делает `tests/sso_acs.test.cjs`.

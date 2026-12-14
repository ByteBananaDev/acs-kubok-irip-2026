# Сервер орбит на RD450X (ACS B410, B411): перенос карты со Space-PC

Что переезжает: **орбиты для карты** — каталог CelesTrak, расчёт SGP4, положения, трассы, пролёты.
Что остаётся на Space-PC: **приём SDR** (Meteor-M, спектр, записи; RTL-SDR / SDRplay / HackRF по USB) и **запасной
источник орбит**: если сервер орбит пропал, Space Relay сам отдаёт карте орбиты Space-PC.

Карта и сайт ничего не меняют: они, как и раньше, ходят через VPS (Space Relay).

## Как это устроено

```
RD450X: acs-space-orbit (Space Compute, ACS_SPACE_ROLE=orbit) --токен «орбиты»-->  Space Relay (VPS)  --> карта, сайт
Space-PC: Space Compute (как раньше)                           --токен Space-PC-->       ^ SDR и Meteor всегда отсюда
```

- Space Relay принимает два подключения. Какое отдаёт орбиты — файл выбора `orbit-source.json` в папке Relay:
  - `auto` — **по умолчанию с B411**: RD450X, когда он на связи, данные свежие, каталог не меньше 90 % каталога
    Space-PC и последняя сверка в норме (одинаковые элементы: 95 % расхождений ≤ 1 км); иначе — Space-PC.
    Уже работающий RD450X не сбивается перезапуском Space-PC (нет переключений туда-обратно);
  - `orbit` — RD450X всегда, когда он на связи; `legacy` — только Space-PC.
  Если RD450X пропал — орбиты сами идут от Space-PC, пока он не вернётся.
- Координаты станции, сохранённые на Space-PC, Relay передаёт серверу орбит (на случай запросов без координат).
  Ответы `observer` и `capabilities` даёт Space-PC, пока он на связи.
- Раз в минуту Relay сверяет положения одних и тех же объектов на один момент от обоих источников (до 3000 за раз):
  отдельно для одинаковых элементов орбит и для разных (каталог мог обновиться в разное время).
- RD450X берёт каталог напрямую с CelesTrak (не чаще раза в 2 часа на группу), Space-PC — через кэш VPS.

## Адреса: местный IP и домен

RD450X подключается к Relay по списку адресов, по порядку:
1. местный адрес без шифрования — только частные IP: `ws://<IP VPS в сети>:40100/internal/space/uplink`;
2. домен с шифрованием: `wss://<домен VPS>/internal/space/uplink` (нужен блок nginx, см. шаг 2).

Не ответил первый — сразу второй; после обрыва снова с первого.

То же для карты и кластера: на странице «Ключи Unreal» → «Кластер расчётов» — местный адрес и внешний (домен).

## Порядок (один раз)

1. **Обновить ACS до 1.8.1.87 LASTTEST146 (B410).** Fleet обновит Space Relay, HUB — агента на RD450X (1.2.0).
   Проверка на VPS, в папке ACS: `sudo node tools/acs_space_orbit.js status` — «Выбран: Space-PC».
2. **Вход по домену (если RD450X не в сети VPS):** `node tools/acs_space_orbit.js nginx` печатает блок
   `location = /internal/space/uplink {…}` — вставить в `server { … 443 … }` файла nginx ACS,
   `sudo nginx -t && sudo systemctl reload nginx`. Токен проверяет сам Relay.
3. **Файл связи для RD450X** (на VPS):
   `sudo node tools/acs_space_orbit.js link --url ws://<местный IP VPS>:40100/internal/space/uplink --url wss://<домен>/internal/space/uplink --out compute-link.json`
   Перенести файл на RD450X: `sudo install -D -m 0640 compute-link.json /etc/acs-space-orbit/compute-link.json`
   и удалить копию на VPS. В файле — токен сервера орбит (не токен Space-PC).
4. **Ждать до 10 минут:** агент на RD450X (каждые 5 мин) ставит Node.js 24 (`/opt/acs-space-node24`, с nodejs.org,
   по SHASUMS256), сервер орбит (`/opt/acs-space-orbit`), службу `acs-space-orbit` и проверяет её.
   Проверка на RD450X: `cat /var/lib/acs-agent-update/status.json` → `"space_orbit": {"status": "updated"…}`,
   `systemctl status acs-space-orbit`, `curl -s 127.0.0.1:39999/health` → `"role":"orbit"`.
5. **Переключение само (B411, режим `auto`):** через 1–3 минуты после подключения RD450X, когда его каталог полный и
   сверка сошлась. Смотреть: на VPS `sudo node tools/acs_space_orbit.js status` (строка «Сейчас отдаёт» и причина,
   если ещё Space-PC), в ACS — «Ключи Unreal» → «Источник орбит для карты». Ожидаемо: одинаковые элементы —
   расхождение метры, разные элементы — до километров (свежесть каталога).
6. **Вручную, если нужно:** вернуть Space-PC — `… use legacy`; снова автоматически — `… use auto`;
   RD450X без проверок сверки — `… use orbit`.

## Space-PC после переключения

Остаётся как есть: приём SDR и Meteor, и запасные орбиты. Ничего на нём менять не нужно. Выключить его орбиты
совсем можно позже, когда сервер орбит проработает без отказов.

## Что проверено (сборка)

- Space Relay: два подключения, выбор, автоматический возврат на Space-PC, SDR только от Space-PC, сверка, команда
  администратора — тесты `space-relay/tests/`.
- Space Compute в режиме орбит: без радиочастей, отказ SDR-запросов, подключение по второму адресу — тест
  `components/space-compute/tests/orbit_role_b410.test.cjs`.
- Агент: установка из HUB, проверка, откат сломанного выпуска, Node 24 по SHASUMS — `tests/hub/test_space_orbit_b410.py`
  и сквозной прогон (настоящий HUB, агент, служба и Relay).
- Не проверено: живые RD450X, VPS, nginx и Space-PC.

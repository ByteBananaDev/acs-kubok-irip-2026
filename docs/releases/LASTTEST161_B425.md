# ACS 1.8.3.2 LASTTEST161 · B425 CLUSTER3 — расчёты на RD450X с нуля

Канал last-test, prerelease. Основа — опубликованный 1.8.3.1 (B424). Меняется только выпуск кластера внутри HUB.

## Что было (проверка на RD450X 08.12.2026)

На RD450X не стоит ничего из расчётов: нет кластера (`acsc-coordinator`, `acsc-node`, порт 8781 закрыт), нет агента
ACS, сервера орбит и службы карты. celestrak.org с RD450X не открывается (соединение не устанавливается за 10 с).

## Что нового

- **Кластер** (выпуск из `cluster/main`, в HUB — `cluster/acs-cluster-*.tar.gz`):
  - установщик берёт системный Python 3.12/3.13, если `python3.11` в дистрибутиве нет (Ubuntu 24.04 и новее);
  - загрузчик отдаёт свой ключ ACS (`ACS_API_KEY` в `/etc/acs-cluster/grid.env`) **только службе карты** на этой же
    машине — служба берёт группы CelesTrak через ACS (1.8.3.1); celestrak.org ключ не получает никогда.

## Установка расчётов на RD450X (по порядку)

1. **Обновить ACS и HUB до 1.8.3.2.**
2. **Кластер.** Из архива HUB 1.8.3.2 взять `cluster/acs-cluster-<версия>.tar.gz`, перенести на RD450X и:
   ```bash
   tar xzf acs-cluster-<версия>.tar.gz && cd acs-cluster-<версия>
   sudo ACSC_CONTACT=почта@вашего.центра bash ops/install_grid.sh coordinator
   ```
   Затем в `/etc/acs-cluster/grid.env` строка `ACS_API_KEY=<ключ карты уровня «+ кластер»>` и
   `sudo systemctl restart acsc-coordinator acsc-node`.
3. **Агент ACS.** ACS → «Нагрузка» → «+ Подключить ПК»: `10.12.171.220`, пользователь с sudo.
4. **Файл связи** (на VPS, в папке ACS):
   `sudo node tools/acs_space_orbit.js link --url ws://10.70.0.2:40100/internal/space/uplink --url wss://<домен>/internal/space/uplink --out compute-link.json`
   → на RD450X `sudo install -D -m 0640 compute-link.json /etc/acs-space-orbit/compute-link.json`.
5. **До 10 минут:** агент ставит Node.js 24, сервер орбит, службу карты (порт 8790), обновляет кластер из HUB.
6. Проверка — команда проверки расчётов из чата: службы `active`, у загрузок CelesTrak — удачная загрузка, шаги
   расписания публикуются на 8781.

## Проверено

- Кластер: весь набор тестов, в том числе новый (ключ уходит службе карты, запасному адресу — нет).
- Сборка: в HUB новый выпуск кластера с правками установщика и загрузчика; всё из 1.8.3.1 на месте.
- Не проверено: живые RD450X, VPS и CelesTrak.

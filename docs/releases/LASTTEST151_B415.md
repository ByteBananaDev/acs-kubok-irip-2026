# ACS 1.8.1.92 LASTTEST151 · B415 MAPLAUNCHER1 — кнопка «Карта ACS Space» на главной

Основа: опубликованный ACS 1.8.1.91 LASTTEST150 (B414). Меняется только сервер ACS (VPS); HUB, Space Relay, сервер
орбит и server-node — те же, что в B414. Канал last-test, prerelease.

## Что нового

- **Главная страница** (`/`) и **пульт** (`/dashboard`): кнопка «Карта ACS Space ↓».
- `GET /map-launcher` — архив `ACS-Map-Launcher.zip` для Windows:
  - `ACS-MAP-START.bat`, `ACS-MAP-SETTINGS.bat`, `ПРОЧТИ.txt`;
  - лаунчер карты `ACS-MAP-LAUNCHER\acs-map-launcher.js` (из выпуска карты `acs-unreal-v34-src6`, версия 1.2.0+);
  - в его настройках уже вписан адрес этого сервера ACS; ключа в архиве нет.
- Лаунчер в пустой папке сам скачивает карту (`/api/v1/space/client-updates` по ключу карты), ставит и запускает;
  дальше обновляет её при каждом запуске. Серверы и ключи — `ACS-MAP-SETTINGS.bat` до запуска карты.
- `GET /map-launcher.json` — есть ли лаунчер, его версия и размер архива.
- Скачивание без входа: в архиве нет секретов, карта без ключа ничего не получает.

## Как проверить

Открыть главную страницу ACS → «Карта ACS Space ↓» → в архиве `ACS-MAP-LAUNCHER\settings.json` адрес этого сервера.
На ПК с Windows: распаковать, `ACS-MAP-SETTINGS.bat` → ключ, `ACS-MAP-START.bat`.

Не проверено на живом VPS и на Windows.

# ACS 1.8.1.89 LASTTEST148 · B412 MAPUPD1 — обновления карты Unreal через ACS

Основа: опубликованный ACS 1.8.1.88 LASTTEST147 (B411). Меняется только сервер ACS (VPS); HUB, Space Relay и сервер
орбит — те же, что в B411. Канал last-test, prerelease.

## Что нового
- **Выпуски карты для её лаунчера:** `GET /api/v1/space/client-updates?kind=src|portable` — последний выпуск карты
  этого вида; `GET /api/v1/space/client-updates/download/<id>` — сам архив (с докачкой, Range). Ключ — тот же ключ
  Unreal, что у карты (право «space»); ключ без него, без входа или со страницы браузера — отказ.
- ACS берёт выпуски с GitHub своим токеном (`ACS_GITHUB_REPO`, `ACS_GITHUB_TOKEN` в `/etc/acs/acs.env` — те же, что
  у обновлятора VPS); на ПК с картой токенов GitHub нет. Отдаются только архивы карты
  (`ACS_SPACE_UNREAL_V<NN>_SRC.zip`, `ACS_SPACE_UNREAL_V<NN>_PORTABLE_WIN64.zip`) с их `.sha256`.
- Лаунчер карты — в архиве карты `acs-unreal-v34-src3` и новее (`УСТАНОВИТЬ-ЛАУНЧЕР.bat`, потом `ACS-MAP-START.bat`).

## Как проверить
С ключом карты: `curl -H "Authorization: Bearer <ключ>" https://<ACS>/api/v1/space/client-updates?kind=src` →
`latest.tag` = последний выпуск карты (`acs-unreal-v34-src3`). Ответ `client_updates_not_configured` — на VPS не
задан `ACS_GITHUB_REPO`.

Не проверено на живом VPS.

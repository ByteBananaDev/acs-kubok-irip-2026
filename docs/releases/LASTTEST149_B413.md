# ACS 1.8.1.90 LASTTEST149 · B413 MCSNODE1

База: VPS и HUB 1.8.1.89 LASTTEST148 (B412). Код HUB не менялся (только версия). Пакет камер без изменений (0.2.15).
На сайте ничего не меняется.

## Windows-сервер станции как узел Fleet (как hub, worker, space-compute)
- Новый компонент Fleet **server-node** (windows-x86_64): агент ACS и «ACS Fan» (те же файлы, что раздаёт HUB),
  постоянный лаунчер и `INSTALL.cmd`. Выпуск лежит в пакете ВПС (`fleet_seed/server-node/1.8.1.90/`, каналы
  last-test и testing) и как файл релиза GitHub.
- **Регистрация — как у остальных узлов**, на ВПС от root:
  `python3 /data/acs/app/current/tools/fleet_register_node.py --kind server-node --node-id inspur --out /root/inspur-fleet.json`
  Ключ узла — в `fleet.json` ВПС (отпечаток) и в `node-control/auth` (по WireGuard работает сразу, без перезапуска;
  публичный адрес — после `systemctl restart acs-fleet-update`). Повторно тот же узел не регистрируется.
- **На сервере:** распаковать выпуск server-node, положить рядом `fleet.json`, запустить `INSTALL.cmd`
  (администратор): лаунчер и ключ в `C:\ACS-Node` (только SYSTEM и администраторы), проверка ВПС — скачать и
  проверить выпуск, ничего не ставя, — и параметры экземпляра MCSManager.
- **Экземпляр MCSManager:** запуск `cmd.exe /c C:\ACS-Node\launcher\start.cmd`, папка `C:\ACS-Node`, остановка
  `stop`, UTF-8, автозапуск. Дальше лаунчер раз в 5 мин спрашивает ВПС (сначала `http://10.70.0.2:39999`, потом
  `https://radio.rtymirea.ru`); новый выпуск — размер и SHA-256, ZIP только с известными файлами, VERSION.json,
  синтаксис скриптов, `acs-fan.ps1 -SelfTest`; замена с копиями `*.prev`, 90 с проверки, иначе откат (6 ч не
  повторяет). Новый лаунчер — выход 75, `start.cmd` подставляет его (не стартовал — возвращает прежний). Отчёт в
  таблицу Fleet ВПС раз в минуту. Агент и «ACS Fan» — процессы экземпляра; задачи HUB «ACS Agent/Fan/Update»
  держатся отключёнными. Консоль: `status`, `update`, `restart`, `stop` (вентиляторы возвращаются на BMC).

Не проверено: PowerShell-части (лаунчер, INSTALL.cmd) здесь не запускались — проверены по тексту.

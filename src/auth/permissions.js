// src/auth/permissions.js
// Single source of truth for the permission catalog and role presets.

'use strict';

// Full catalog. Adding a new permission? Add it here, then it shows up in UI.
// B377: every permission has a short Russian title (what an admin sees in the
// editor) and a description of what it allows and where. Keys never change:
// they are stored in user_permissions and API key scopes.
const PERMISSIONS = [
  // Антенна
  { key: 'antenna.read',              group: 'antenna', title: 'Видеть антенну', desc: 'Положение, скорость, состояние приводов и концевиков на пульте и в журнале движения.' },
  { key: 'antenna.move.queue',        group: 'antenna', title: 'Наводить антенну (через очередь)', desc: 'Отправлять команды наведения, которые выполняются по очереди после текущей.' },
  { key: 'antenna.move.immediate',    group: 'antenna', title: 'Наводить антенну немедленно', desc: 'Команда наведения сбрасывает очередь и выполняется сразу. Свободное ручное наведение — только с роли «Менеджер».' },
  { key: 'antenna.stop',              group: 'antenna', title: 'Останавливать антенну', desc: 'Стоп, пауза и продолжение движения; подтверждение тревог.' },
  { key: 'antenna.park',              group: 'antenna', title: 'Парковать антенну', desc: 'Отправить антенну в положение парковки.' },
  { key: 'antenna.emergency',         group: 'antenna', title: 'Аварийный стоп', desc: 'Нажать аварийную остановку всех приводов.' },
  { key: 'antenna.emergency.reset',   group: 'antenna', title: 'Снимать аварийный стоп', desc: 'Вернуть антенну в работу после аварийной остановки.' },

  // Камеры
  { key: 'camera.ptz',                group: 'camera', title: 'Поворачивать PTZ-камеры', desc: 'Управлять поворотом и зумом камер. Сами камеры (просмотр, наведение по звёздам) доступны только с роли «Менеджер» и выше, независимо от этого права.' },

  // Миссии
  { key: 'mission.read',              group: 'missions', title: 'Видеть миссии', desc: 'Список миссий и наблюдений, их статус и результаты.' },
  { key: 'mission.write',             group: 'missions', title: 'Создавать миссии', desc: 'Создавать, редактировать и планировать свои миссии.' },
  { key: 'mission.run',               group: 'missions', title: 'Запускать миссии', desc: 'Запускать и останавливать миссии.' },
  { key: 'mission.manage',            group: 'missions', title: 'Управлять чужими миссиями', desc: 'Менять, запускать и отменять миссии других пользователей.' },

  // Сопровождение и сканирование
  { key: 'tracking.read',             group: 'observations', title: 'Видеть сопровождение', desc: 'Текущее сопровождение спутника и его история.' },
  { key: 'tracking.start',            group: 'observations', title: 'Запускать сопровождение', desc: 'Начать сопровождение спутника антенной (в том числе Post2 и Meteor).' },
  { key: 'tracking.stop',             group: 'observations', title: 'Останавливать сопровождение', desc: 'Прервать текущее сопровождение.' },
  { key: 'scanning.read',             group: 'observations', title: 'Видеть сканирование', desc: 'Состояние сканирования неба.' },
  { key: 'scanning.start',            group: 'observations', title: 'Запускать сканирование', desc: 'Начать сканирование неба антенной.' },
  { key: 'scanning.stop',             group: 'observations', title: 'Останавливать сканирование', desc: 'Прервать сканирование.' },

  // SDR
  { key: 'sdr.tune',                  group: 'sdr', title: 'Настраивать приёмники', desc: 'Менять частоту, усиление, ширину полосы и частоту дискретизации SDR на странице «Спектр».' },
  { key: 'sdr.record',                group: 'sdr', title: 'Записывать IQ', desc: 'Запускать запись потока с SDR, в том числе в SDR Лаборатории.' },
  { key: 'sdr.archive.view',          group: 'sdr', title: 'Видеть архив IQ', desc: 'Список записей, дни, блоки и их состояние.' },
  { key: 'sdr.archive.download',      group: 'sdr', title: 'Скачивать архив IQ', desc: 'Скачивать блоки и целые дни записей.' },
  { key: 'sdr.archive.export',        group: 'sdr', title: 'Экспортировать IQ', desc: 'Выгружать записи в форматах SigMF и ci16.' },
  { key: 'sdr.storage.admin',         group: 'sdr', title: 'Настраивать хранилище IQ', desc: 'Пороги заполнения и срок хранения записей.' },
  { key: 'sdr.backup.admin',          group: 'sdr', title: 'Настраивать резервные копии IQ', desc: 'Включать и настраивать резервное копирование записей.' },

  // Расписание и бронь
  { key: 'scheduling.read',           group: 'schedule', title: 'Видеть расписание', desc: 'Запланированные задачи и пролёты.' },
  { key: 'scheduling.write',          group: 'schedule', title: 'Править расписание', desc: 'Создавать и удалять задачи в расписании, правила Meteor.' },
  { key: 'booking.use',               group: 'booking', title: 'Бронировать антенну', desc: 'Бронировать время и управлять антенной в своём слоте.' },
  { key: 'booking.manage',            group: 'booking', title: 'Управлять бронями', desc: 'Видеть и отменять брони других пользователей.' },

  // Настройка оборудования
  { key: 'config.pid',                group: 'config', title: 'Настраивать регуляторы приводов', desc: 'Менять PID-коэффициенты приводов антенны.' },
  { key: 'config.limits',             group: 'config', title: 'Настраивать пределы движения', desc: 'Менять программные пределы по азимуту и углу места.' },
  { key: 'config.calibration',        group: 'config', title: 'Калибровать антенну', desc: 'Запускать и применять калибровку AZ/EL.' },

  // Вычисления
  { key: 'compute.use_remote',        group: 'compute', title: 'Считать на сервере', desc: 'Отправлять расчёты (прогнозы, обработку) на VPS.' },
  { key: 'compute.sandbox.run',       group: 'compute', title: 'Запускать задания в песочнице', desc: 'Изолированные задания на CPU/GPU.' },
  { key: 'compute.workers.manage',    group: 'compute', title: 'Управлять вычислительными узлами', desc: 'Подключать и отключать удалённые вычислительные узлы.' },

  // Узлы и HUB
  { key: 'hub.view',                  group: 'infrastructure', title: 'Видеть узлы', desc: 'Узлы, службы и виртуальные машины на странице «Узлы».' },
  { key: 'hub.control',               group: 'infrastructure', title: 'Управлять службами HUB', desc: 'Запускать, останавливать и перезапускать службы на HUB.' },
  { key: 'hub.storage.view',          group: 'infrastructure', title: 'Видеть хранилище HUB', desc: 'Диски и тома HUB.' },
  { key: 'hub.storage.manage',        group: 'infrastructure', title: 'Настраивать хранилище HUB', desc: 'Менять тома и пути хранения на HUB.' },
  { key: 'hub.dataflow.manage',       group: 'infrastructure', title: 'Управлять маршрутом данных', desc: 'Куда и как HUB передаёт данные.' },
  { key: 'hub.sync.manage',           group: 'infrastructure', title: 'Запускать синхронизацию', desc: 'Ручной запуск синхронизации HUB.' },
  { key: 'hub.files.manage',          group: 'infrastructure', title: 'Управлять файлами HUB', desc: 'Удалять и перемещать файлы на HUB.' },
  { key: 'hub.vm.request',            group: 'infrastructure', title: 'Запрашивать ВМ', desc: 'Подавать заявку на виртуальную машину.' },
  { key: 'hub.vm.approve',            group: 'infrastructure', title: 'Согласовывать ВМ', desc: 'Согласовывать заявки на ВМ; окончательное решение — только суперадминистратор.' },

  // Wi-Fi
  { key: 'wifi.view',                 group: 'network', title: 'Видеть Wi-Fi', desc: 'Шлюзы Wi-Fi, сессии и устройства.' },
  { key: 'wifi.sessions.manage',      group: 'network', title: 'Завершать Wi-Fi-сессии', desc: 'Отключать подключённых пользователей.' },
  { key: 'wifi.devices.manage',       group: 'network', title: 'Блокировать устройства Wi-Fi', desc: 'Блокировать и разблокировать устройства.' },
  { key: 'wifi.codes.manage',         group: 'network', title: 'Выдавать коды Wi-Fi', desc: 'Создавать временные коды доступа.' },
  { key: 'wifi.policies.manage',      group: 'network', title: 'Настраивать правила Wi-Fi', desc: 'Политики доступа и ограничения скорости (QoS).' },
  { key: 'wifi.gateway.manage',       group: 'network', title: 'Управлять шлюзом Wi-Fi', desc: 'Настройка самого шлюза Wi-Fi на HUB.' },

  // Исследования
  { key: 'research.view',             group: 'research', title: 'Видеть «Исследования»', desc: 'Раздел исследований, серверы и доступные данные.' },
  { key: 'research.run',              group: 'research', title: 'Запускать обработчики', desc: 'Запускать Docker-обработчики данных.' },
  { key: 'research.workspace',        group: 'research', title: 'Создавать рабочие среды', desc: 'Изолированные Linux-среды для исследований.' },
  { key: 'research.manage',           group: 'research', title: 'Настраивать исследования', desc: 'Узлы, лимиты, образы и сетевые правила раздела.' },

  // Данные
  { key: 'data.view',                 group: 'data', title: 'Видеть данные', desc: 'Свои данные и данные, которыми с вами поделились.' },
  { key: 'data.create',               group: 'data', title: 'Добавлять данные', desc: 'Загружать и регистрировать свои данные.' },
  { key: 'data.share',                group: 'data', title: 'Делиться данными', desc: 'Открывать свои данные другим пользователям.' },
  { key: 'data.projects',             group: 'data', title: 'Вести проекты', desc: 'Создавать проекты и управлять доступом к ним.' },
  { key: 'stream.consume',            group: 'data', title: 'Подписываться на поток HUB', desc: 'Подключать разрешённые ВМ и скрипты к живому потоку данных HUB.' },

  // Журналы
  { key: 'logs.view',                 group: 'logs', title: 'Видеть журналы', desc: 'Журналы действий и событий. В них есть логины и IP-адреса других пользователей.' },
  { key: 'logs.export',               group: 'logs', title: 'Выгружать журналы', desc: 'Скачивать журналы файлом.' },
  { key: 'predictive.manage',         group: 'logs', title: 'Работать с предупреждениями', desc: 'Подтверждать прогнозные предупреждения и добавлять записи об обслуживании.' },

  // Администрирование
  { key: 'system.health.view',        group: 'admin', title: 'Видеть состояние системы', desc: 'Страница «Состояние»: база, обновления, службы.' },
  { key: 'users.manage',              group: 'admin', title: 'Управлять пользователями', desc: 'Создавать, блокировать пользователей и менять их права (не выше своей роли).' },
  { key: 'apikeys.manage_own',        group: 'admin', title: 'Свои API-ключи', desc: 'Создавать и отзывать собственные API-ключи.' },
  { key: 'apikeys.manage_all',        group: 'admin', title: 'Все API-ключи', desc: 'Видеть и отзывать API-ключи всех пользователей.' },
  { key: 'devices.manage',            group: 'admin', title: 'Управлять устройствами', desc: 'Реестр HUB, приводов и приёмников.' },
  { key: 'keys.manage',               group: 'admin', title: 'Управлять сервисными ключами', desc: 'Реестр сервисных USB-ключей.' },
  { key: 'scripts.manage',            group: 'admin', title: 'Управлять скриптами', desc: 'Скрипты наблюдений: свои, а при роли администратора — все.' },
  { key: 'recovery.mode',             group: 'admin', title: 'Работать в аварийном режиме', desc: 'Действия, когда станция в состоянии FROZEN или FAULT.' },
];

// Group order and titles for the permission editor. Every group used above
// must be listed here (checked by tests), so no permission is ever hidden.
const GROUPS = [
  { key: 'antenna',        title: 'Антенна',                  desc: 'Просмотр и движение антенны, безопасность.' },
  { key: 'camera',         title: 'Камеры',                   desc: 'Камеры станции. Доступны только с роли «Менеджер».' },
  { key: 'missions',       title: 'Миссии',                   desc: 'Наблюдения как единый процесс.' },
  { key: 'observations',   title: 'Сопровождение и сканирование', desc: 'Сопровождение спутников и сканирование неба.' },
  { key: 'sdr',            title: 'SDR и записи',             desc: 'Приёмники, запись IQ и архив.' },
  { key: 'schedule',       title: 'Расписание',               desc: 'Задачи по времени и правила пролётов.' },
  { key: 'booking',        title: 'Бронь антенны',            desc: 'Время на антенне для пользователей.' },
  { key: 'config',         title: 'Настройка оборудования',   desc: 'Приводы, пределы, калибровка.' },
  { key: 'compute',        title: 'Вычисления',               desc: 'Расчёты на сервере и узлах.' },
  { key: 'infrastructure', title: 'Узлы и HUB',               desc: 'Службы, хранилище и ВМ.' },
  { key: 'network',        title: 'Wi-Fi',                    desc: 'Гостевой Wi-Fi станции.' },
  { key: 'research',       title: 'Исследования',             desc: 'Обработчики и рабочие среды.' },
  { key: 'data',           title: 'Данные',                   desc: 'Свои данные, проекты и поток HUB.' },
  { key: 'logs',           title: 'Журналы',                  desc: 'Журналы и прогнозные предупреждения.' },
  { key: 'admin',          title: 'Администрирование',        desc: 'Пользователи, ключи, устройства.' },
];

// Roles (presets) in rank order, with what each one is for.
const ROLES = [
  { key: 'student',    title: 'Студент',            desc: 'Только просмотр: антенна, миссии, расписание, исследования. Без журналов и камер.' },
  { key: 'viewer',     title: 'Наблюдатель',        desc: 'Только просмотр, плюс журналы. Ничего не может менять. Без камер.' },
  { key: 'operator',   title: 'Оператор',           desc: 'Проводит наблюдения: миссии, сопровождение, SDR, запись. Может остановить и запарковать антенну, но не наводить её вручную. Без камер.' },
  { key: 'engineer',   title: 'Инженер',            desc: 'Как оператор, плюс настройка приводов, пределов и калибровка. Без камер.' },
  { key: 'manager',    title: 'Менеджер',           desc: 'Полное управление станцией: ручное наведение, камеры, чужие миссии и брони. Без управления пользователями и серверами.' },
  { key: 'admin',      title: 'Администратор',      desc: 'Все права, включая пользователей, устройства и серверы.' },
  { key: 'superadmin', title: 'Суперадминистратор', desc: 'Все права и старший ранг: окончательные решения, ROOT-ключи, веб камер Security.' },
  { key: 'custom',     title: 'Особая',             desc: 'Набор прав выбран вручную и не совпадает ни с одной ролью.' },
];

const PERMISSION_KEYS = new Set(PERMISSIONS.map(p => p.key));

const PRESETS = {
  // superadmin and admin share the full permission set; they are separated by
  // RANK (see auth/roles.js), not by permissions: superadmin outranks admin,
  // may hold ROOT service keys, and cannot be overridden by an admin.
  superadmin: PERMISSIONS.map(p => p.key),
  admin: PERMISSIONS.map(p => p.key),

  // Operational manager: full station operation without server/user administration.
  // This is an explicit allow-list on purpose. New sensitive permissions are NOT
  // inherited automatically.
  manager: [
    'antenna.read',
    'camera.ptz',
    'antenna.move.queue',
    'antenna.move.immediate',
    'antenna.stop',
    'antenna.park',
    'antenna.emergency',
    'antenna.emergency.reset',

    'mission.read',
    'mission.write',
    'mission.run',
    'mission.manage',

    'tracking.start',
    'tracking.stop',
    'tracking.read',
    'scanning.start',
    'scanning.stop',
    'scanning.read',

    'sdr.tune',
    'sdr.record',
    'sdr.archive.view',
    'sdr.archive.download',
    'sdr.archive.export',

    'scheduling.read',
    'scheduling.write',
    'booking.use',
    'booking.manage',

    'config.pid',
    'config.limits',
    'config.calibration',

    'compute.use_remote',
    'compute.sandbox.run',

    'hub.view',
    'hub.storage.view',
    'hub.vm.request',

    'research.view',
    'research.run',
    'research.workspace',

    'data.view',
    'data.create',
    'data.share',
    'data.projects',
    'stream.consume',

    'logs.view',
    'logs.export',
    'predictive.manage',

    'system.health.view',
    'apikeys.manage_own',
    'scripts.manage',
    'recovery.mode',
  ],

  // Operator runs observations but may NOT hand-drive the dish to arbitrary
  // coordinates (free manual rotation is manager+). Safety commands — stop, park,
  // emergency — stay, so an operator can always halt the antenna.

  engineer: [
    'hub.view',
    'hub.storage.view',
    'hub.vm.request',
    'antenna.read',
    'mission.read',
    'mission.write',
    'mission.run',
    'antenna.stop',
    'antenna.park',
    'antenna.emergency',
    'tracking.start',
    'tracking.stop',
    'tracking.read',
    'scanning.start',
    'scanning.stop',
    'scanning.read',
    'booking.use',
    'sdr.tune',
    'sdr.record',
    'sdr.archive.view',
    'sdr.archive.download',
    'sdr.archive.export',
    'scheduling.read',
    'scheduling.write',
    'compute.use_remote',
    'research.view',
    'research.run',
    'research.workspace',
    'data.view',
    'data.create',
    'data.share',
    'data.projects',
    'stream.consume',
    'logs.view',
    'predictive.manage',
    'apikeys.manage_own',
    'config.pid',
    'config.limits',
    'config.calibration',
  ],

  operator: [
    'hub.view',
    'hub.storage.view',
    'antenna.read',
    'mission.read',
    'mission.write',
    'mission.run',
    'antenna.stop',
    'antenna.park',
    'antenna.emergency',
    'tracking.start',
    'tracking.stop',
    'tracking.read',
    'scanning.start',
    'scanning.stop',
    'scanning.read',
    'booking.use',
    'sdr.tune',
    'sdr.record',
    'sdr.archive.view',
    'sdr.archive.download',
    'sdr.archive.export',
    'scheduling.read',
    'scheduling.write',
    'compute.use_remote',
    'research.view',
    'research.run',
    'data.view',
    'data.create',
    'data.share',
    'data.projects',
    'logs.view',
    'apikeys.manage_own',
  ],

  viewer: [
    'antenna.read',
    'mission.read',
    'tracking.read',
    'scanning.read',
    'scheduling.read',
    'research.view',
    'data.view',
    'logs.view',
  ],

  // STUDIE1 B297: self-registered students - what a viewer sees, without the
  // ACS logs (they carry other users' logins and IP addresses).
  student: [
    'antenna.read',
    'mission.read',
    'tracking.read',
    'scanning.read',
    'scheduling.read',
    'research.view',
    'data.view',
    'sdr.archive.view',   // Кубок ИРИП: see receivers and spectrum
    'sdr.tune',           // Кубок ИРИП: set the frequency (studentAccess still closes start/stop/settings)
  ],

  custom: [],
};

function isValidPermission(key) {
  return PERMISSION_KEYS.has(key);
}

function permissionsForPreset(preset) {
  if (!PRESETS[preset]) return null;
  return [...PRESETS[preset]];
}

function userHasPermission(userPermissions, requiredKey) {
  if (!Array.isArray(userPermissions)) return false;
  return userPermissions.includes(requiredKey);
}

module.exports = {
  PERMISSIONS,
  GROUPS,
  ROLES,
  PRESETS,
  isValidPermission,
  permissionsForPreset,
  userHasPermission,
};

// src/util/actionText.js
// B441 ACTIONTEXT1: the action journal in words. Every row of `actions` / `audit_log` gets
// { text, section, details }: what the person did ("Поворот антенны"), in which part of the site, and the
// particulars (azimuth, whose account, which file) - instead of the internal name "http.post.antenna".
// Old rows are described too; rows written since B441 also carry the route's parameters and the form's
// fields (src/util/actions.js), so even a route without its own record says what was changed.

'use strict';

const SECTIONS = {
  antenna: 'Антенна', 'antenna-admin': 'Антенна', control: 'Антенна', mover: 'Привод антенны', pun9: 'Привод антенны',
  tracking: 'Сопровождение', scanning: 'Сканирование', compute: 'Расчёты', sdr: 'Приёмники', 'sdr-lab': 'Приёмники',
  meteor: 'Метеор', meteor_ai: 'Метеор', 'meteor-ai': 'Метеор', users: 'Пользователи', user: 'Пользователи',
  register: 'Пользователи', apikeys: 'API-ключи', apikey: 'API-ключи', keys: 'Ключи станции', key: 'Ключи станции',
  devices: 'Устройства', device: 'Устройства', config: 'Устройства', hub: 'Устройства', settings: 'Настройки',
  maintenance: 'Настройки', cameras: 'Камеры', camera: 'Камеры', backups: 'Резервные копии', backup: 'Резервные копии',
  bookings: 'Бронирование', booking: 'Бронирование', schedule: 'Расписание', missions: 'Миссии', mission: 'Миссии',
  chat: 'Чат', notices: 'Объявления', notice: 'Объявления', data: 'Данные', datasets: 'Данные', dataset: 'Данные',
  stream: 'Данные', 'hub-files': 'Данные', experiments: 'Эксперименты', experiment: 'Эксперименты',
  scripts: 'Скрипты', script: 'Скрипты', research: 'Скрипты', webadmin: 'Обновления и тесты', updates: 'Обновления и тесты',
  update: 'Обновления и тесты', 'self-update': 'Обновления и тесты', 'node-control': 'Узлы и ВМ', node_control: 'Узлы и ВМ',
  'compute-workers': 'Узлы и ВМ', 'test-streams': 'Узлы и ВМ', wifi: 'Wi‑Fi', fans: 'Серверы', load: 'Серверы',
  'pluto-manager': 'Приёмники', pluto: 'Приёмники', alerts: 'Тревоги', alert: 'Тревоги', predictive: 'Тревоги',
  predict: 'Тревоги', login: 'Вход', logout: 'Вход', '2fa': 'Вход', stepup: 'Вход', change_password: 'Вход',
  'change-password': 'Вход', bootstrap: 'Вход', login_2fa_challenge: 'Вход', login_2fa_delivery_failed: 'Вход',
  login_2fa_delivery_unavailable: 'Вход', space: 'Космос', admin: 'Космос', 'satellite-scout': 'Космос',
  itu_p834: 'Космос', studie_sso: 'Вход', nas_sso: 'Вход', 'studie-sso': 'Вход', 'nas-sso': 'Вход', email_feedback: 'Почта',
};

const ANTENNA = {
  move: 'Поворот антенны', move_relative: 'Поворот антенны на заданный угол', goto_zero: 'Антенна в нулевое положение',
  jog: 'Ручное вращение антенны', move_to: 'Поворот антенны в точку', move_axis_to: 'Поворот одной оси антенны',
  step: 'Шаг антенны', hold: 'Удержание антенны на месте', cancel: 'Отмена движения антенны',
  self_test: 'Самопроверка привода антенны', track_start: 'Начало сопровождения', track_update: 'Новая цель сопровождения',
  track_stop: 'Остановка сопровождения', scan_start: 'Начало сканирования неба', scan_pause: 'Пауза сканирования',
  scan_resume: 'Продолжение сканирования', scan_stop: 'Остановка сканирования', stop: 'Остановка антенны',
  park: 'Парковка антенны', home: 'Антенна в исходное положение', emergency_stop: 'Аварийная остановка антенны',
  emergency_reset: 'Сброс аварийной остановки', pause: 'Пауза очереди команд антенны',
  resume: 'Продолжение очереди команд антенны', clear: 'Очистка очереди команд антенны',
  stop_all: 'Остановка обеих осей', stop_axis: 'Остановка оси', target: 'Поворот антенны',
  braking_parameters: 'Настройка торможения привода', activate_axis: 'Включение оси привода',
  deactivate_axis: 'Выключение оси привода',
};
const RECEIVER = { start: 'Запуск приёмника', stop: 'Остановка приёмника', retry: 'Перезапуск приёмника',
  tune: 'Настройка приёмника', settings: 'Настройки приёмника', record_start: 'Начало записи с приёмника',
  record_stop: 'Остановка записи с приёмника', record_delete: 'Удаление записи приёмника',
  record_download: 'Скачивание записи приёмника' };

const ACTIONS = {
  login: 'Вход на сайт', logout: 'Выход с сайта', change_password: 'Смена пароля',
  login_2fa_challenge: 'Запрошен код входа на почту', login_2fa_delivery_failed: 'Код входа не удалось отправить',
  login_2fa_delivery_unavailable: 'Отправка кода входа недоступна', 'bootstrap.complete': 'Первичная настройка завершена',
  'stepup.verify': 'Подтверждение личности кодом', 'studie_sso.authorize': 'Вход в Studie через ACS',
  'studie_sso.token': 'Studie получил вход через ACS', 'nas_sso.authorize': 'Вход в NAS через ACS',
  'nas_sso.token': 'NAS получил вход через ACS',
  'alert.ack': 'Подтверждение тревоги', 'alert.raise': 'Тревога объявлена вручную',
  'antenna.control.take': 'Взятие управления антенной', 'antenna.control.override': 'Перехват управления антенной',
  'antenna.control.release': 'Передача управления антенной', 'antenna.queue.cancel': 'Удаление команды из очереди антенны',
  'antenna.limit_fault': 'Сработал концевой выключатель антенны',
  'antenna.superadmin.reception_ai': 'Настройка ИИ приёма', 'antenna.superadmin.rotation_policy': 'Изменение правил вращения антенны',
  'apikey.create': 'Создание API-ключа', 'apikey.delete': 'Удаление API-ключа', 'apikey.revoke': 'Отзыв API-ключа',
  'apikey.rotate': 'Перевыпуск API-ключа', 'apikey.update': 'Изменение API-ключа',
  'backup.create': 'Создание резервной копии', 'backup.delete': 'Удаление резервной копии',
  'backup.download': 'Скачивание резервной копии',
  'booking.create': 'Бронирование станции', 'booking.extend': 'Продление бронирования', 'booking.cancel': 'Отмена бронирования',
  'camera.access': 'Доступ к камерам', 'camera.longexp.capture': 'Снимок с длинной выдержкой', 'camera.ptz': 'Поворот камеры',
  'chat.delete': 'Удаление сообщения в чате',
  'compute.test.queue': 'Запуск тестового потока', 'compute.test.cancel': 'Отмена тестового потока',
  'compute.worker.create': 'Добавление вычислителя', 'compute.worker.enable': 'Включение или выключение вычислителя',
  'compute.worker.rotate_token': 'Новый токен вычислителя',
  'control.v2.fault_reset': 'Сброс ошибки привода', 'control.v2.override': 'Ручное вмешательство в работу привода',
  'control.v2.tuning': 'Настройка привода',
  'data.download': 'Скачивание данных', 'data.upload': 'Загрузка файла', 'data.update': 'Изменение описания данных',
  'data.share': 'Открыт доступ к данным', 'data.unshare': 'Закрыт доступ к данным', 'data.mkdir': 'Создание папки на HUB',
  'data.rename': 'Переименование на HUB', 'data.delete': 'Удаление файла на HUB',
  'data.project.create': 'Создание проекта данных', 'data.project.update': 'Изменение проекта данных',
  'data.project.share': 'Открыт доступ к проекту', 'data.project.unshare': 'Закрыт доступ к проекту',
  'dataset.upload': 'Загрузка набора данных', 'dataset.delete': 'Удаление набора данных',
  'stream.register': 'Регистрация потока данных', 'stream.subscribe': 'Подписка на поток данных',
  'stream.unsubscribe': 'Отписка от потока данных',
  'device.create': 'Добавление устройства', 'device.update': 'Изменение устройства', 'device.delete': 'Удаление устройства',
  'device.rotate_key': 'Новый ключ устройства', 'hub.connect': 'HUB подключился к сайту',
  'hub.node_control.bootstrap': 'Первичная настройка узла', email_feedback: 'Ответ по почте',
  'experiment.create': 'Создание эксперимента', 'experiment.acl.update': 'Изменение доступа к эксперименту',
  'experiment.export.zip': 'Выгрузка эксперимента архивом', 'experiment.file.download': 'Скачивание файла эксперимента',
  'fans.set': 'Скорость вентиляторов', 'fans.bmc.enroll': 'Подключение BMC сервера', 'fans.bmc.forget': 'Удаление BMC сервера',
  'fans.wg.scan': 'Поиск серверов в WireGuard', 'fans.wg.remove': 'Удаление сервера WireGuard',
  itu_p834: 'Расчёт по ITU-R P.834',
  'key.create': 'Создание ключа станции', 'key.update': 'Изменение ключа станции', 'key.revoke': 'Отзыв ключа станции',
  'key.unrevoke': 'Возврат ключа станции', 'key.delete': 'Удаление ключа станции',
  'load.host.add': 'Сервер добавлен в мониторинг нагрузки', 'load.host.forget': 'Сервер убран из мониторинга нагрузки',
  'load.host.install': 'Установка агента нагрузки', 'load.host.uninstall': 'Удаление агента нагрузки',
  'load.host.persist': 'Агент нагрузки закреплён', 'load.netdev.add': 'Сетевое устройство добавлено в мониторинг',
  'load.netdev.remove': 'Сетевое устройство убрано из мониторинга',
  'maintenance.on': 'Включён режим обслуживания', 'maintenance.off': 'Выключен режим обслуживания',
  'meteor.start': 'Запуск приёма Метеора', 'meteor.stop': 'Остановка приёма Метеора',
  'meteor.save_rule': 'Сохранение правила приёма Метеора', 'meteor.delete_rule': 'Удаление правила приёма Метеора',
  'meteor.bundle': 'Сборка пакета данных Метеора', 'meteor.calibrate': 'Калибровка Метеора',
  'meteor.iq_download': 'Скачивание IQ-записи Метеора', 'meteor_ai.settings': 'Настройки ИИ Метеора',
  'meteor_ai.history.clear': 'Очистка истории ИИ Метеора', 'meteor_ai.probe': 'Проверка ИИ Метеора',
  'meteor_ai.probe.failed': 'Проверка ИИ Метеора не прошла',
  'mission.create': 'Создание миссии', 'mission.update': 'Изменение миссии', 'mission.plan': 'Планирование миссии',
  'mission.start': 'Запуск миссии', 'mission.cancel': 'Отмена миссии', 'mission.complete': 'Завершение миссии',
  'mission.clone': 'Копирование миссии', 'mission.template.create': 'Создание шаблона миссии',
  'mission.template.delete': 'Удаление шаблона миссии', 'mission.template.from_mission': 'Шаблон из миссии',
  'mover.config.guard': 'Изменение защит привода',
  'node_control.vm.approve': 'Заявка на ВМ одобрена', 'node_control.vm.reject': 'Заявка на ВМ отклонена',
  'notice.create': 'Новое объявление', 'notice.update': 'Изменение объявления', 'notice.delete': 'Удаление объявления',
  'notice.start': 'Объявление: работа начата', 'notice.complete': 'Объявление: выполнено', 'notice.cancel': 'Объявление: отменено',
  'pluto.rename': 'Переименование Pluto', 'pluto.meta': 'Изменение описания Pluto', 'pluto.attr.write': 'Изменение параметра Pluto',
  'pluto.diagnostics': 'Диагностика Pluto', 'pluto.session.start': 'Начало работы с Pluto', 'pluto.session.stop': 'Конец работы с Pluto',
  'pluto.config.propose': 'Предложены настройки Pluto', 'pluto.config.approve': 'Настройки Pluto одобрены',
  'pluto.config.reject': 'Настройки Pluto отклонены',
  'predict.alert.ack': 'Подтверждение прогноза отказа', 'predict.note.create': 'Заметка к прогнозу отказов',
  'scanning.start': 'Начало сканирования', 'scanning.stop': 'Остановка сканирования',
  'schedule.create': 'Новая запись в расписании', 'schedule.cancel': 'Отмена записи в расписании',
  'schedule.delete': 'Удаление записи из расписания',
  'script.create': 'Создание скрипта', 'script.update': 'Изменение скрипта', 'script.delete': 'Удаление скрипта',
  'script.data_settings': 'Настройки данных скрипта', 'script.run': 'Запуск скрипта', 'script.run.resume': 'Продолжение запуска скрипта',
  'sdr.tune': 'Настройка частоты приёмника', 'sdr.profile': 'Смена профиля приёмника', 'sdr.export_sigmf': 'Выгрузка записи в SigMF',
  'sdr.backup.retry': 'Повтор копирования записей приёмника',
  'settings.cameras.update': 'Изменение настроек камер', 'settings.cameras.delete': 'Удаление камеры',
  'settings.mail.update': 'Изменение настроек почты', 'settings.mail.verify': 'Проверка почтового сервера',
  'settings.mail.verify_failed': 'Почтовый сервер не прошёл проверку', 'settings.mail.test': 'Тестовое письмо',
  'settings.mail.test_failed': 'Тестовое письмо не отправлено', 'settings.space_cluster.update': 'Настройки вычислительного кластера',
  'space.observer.confirm': 'Подтверждение координат станции', 'space.preferences.update': 'Настройки карты',
  'space.subscribe': 'Подписка на спутник', 'space.unsubscribe': 'Отписка от спутника',
  'space.upload.start': 'Начало загрузки карты', 'space.upload.finish': 'Карта загружена', 'space.upload.cancel': 'Загрузка карты отменена',
  'tracking.start': 'Начало сопровождения спутника', 'tracking.stop': 'Остановка сопровождения спутника',
  'tracking.point': 'Наведение антенны на спутник', 'tracking.meteor_fallback_recover': 'Возврат к сопровождению Метеора',
  'tracking.post2_mode_changed': 'Режим расписания поста 2', 'tracking.post2_auto_arm': 'Автоматика поста 2 включена',
  'tracking.post2_auto_disarm': 'Автоматика поста 2 выключена', 'tracking.post2_scheduled_start': 'Запуск следующего пролёта (пост 2)',
  'update.check': 'Проверка обновлений', 'updates.plan.create': 'План обновления',
  'user.create': 'Создание пользователя', 'user.update': 'Изменение пользователя', 'user.delete': 'Удаление пользователя',
  'user.reset_password': 'Сброс пароля пользователя', 'user.permissions.set': 'Изменение прав пользователя',
  'user.permissions.grant': 'Выдано право', 'user.permissions.revoke': 'Снято право', 'user.preset.apply': 'Назначение роли',
  'user.self_register': 'Самостоятельная регистрация',
  'webadmin.faulttest.run': 'Тест отказов', 'webadmin.integration.run': 'Интеграционный тест', 'webadmin.staging.run': 'Тест на стенде',
  'webadmin.multihost.run': 'Тест нескольких узлов', 'webadmin.hardening.run': 'Проверка защищённости',
  'webadmin.package.stage': 'Подготовка пакета обновления', 'webadmin.package.delete': 'Удаление пакета обновления',
  'webadmin.summary': 'Сводка веб-админки',
};

// Routes without a record of their own are journalled as http.<method>.<resource> with the route as target
// (src/util/actions.js trackRequest). [method, mount, route, text]
const ROUTES = [
  ['POST', '/api', '/login', 'Вход на сайт'], ['POST', '/api', '/login/verify', 'Вход на сайт по коду'],
  ['POST', '/api', '/logout', 'Выход с сайта'], ['POST', '/api', '/change-password', 'Смена пароля'],
  ['POST', '/api/register', '/', 'Заявка на регистрацию'], ['POST', '/api/register', '/verify', 'Подтверждение регистрации'],
  ['POST', '/api/2fa/step-up', '/start', 'Запрос кода подтверждения'], ['POST', '/api/2fa/step-up', '/verify', 'Подтверждение личности кодом'],
  ['POST', '/api/users', '/', 'Создание пользователя'], ['PATCH', '/api/users', '/:id', 'Изменение пользователя'],
  ['DELETE', '/api/users', '/:id', 'Удаление пользователя'], ['POST', '/api/users', '/:id/reset-password', 'Сброс пароля пользователя'],
  ['PUT', '/api/users', '/:id/permissions', 'Изменение прав пользователя'], ['POST', '/api/users', '/:id/permissions/:key', 'Выдано право'],
  ['DELETE', '/api/users', '/:id/permissions/:key', 'Снято право'], ['POST', '/api/users', '/:id/apply-preset', 'Назначение роли'],
  ['POST', '/api/apikeys', '/', 'Создание API-ключа'], ['PATCH', '/api/apikeys', '/:id', 'Изменение API-ключа'],
  ['POST', '/api/apikeys', '/:id/revoke', 'Отзыв API-ключа'], ['DELETE', '/api/apikeys', '/:id', 'Удаление API-ключа'],
  ['POST', '/api/apikeys', '/:id/rotate', 'Перевыпуск API-ключа'],
  ['POST', '/api/devices', '/', 'Добавление устройства'], ['PATCH', '/api/devices', '/:id', 'Изменение устройства'],
  ['DELETE', '/api/devices', '/:id', 'Удаление устройства'], ['POST', '/api/devices', '/:id/rotate-key', 'Новый ключ устройства'],
  ['PATCH', '/api/settings', '/mail', 'Изменение настроек почты'], ['POST', '/api/settings', '/mail/verify', 'Проверка почтового сервера'],
  ['POST', '/api/settings', '/mail/test', 'Тестовое письмо'], ['PUT', '/api/settings', '/space-cluster', 'Настройки вычислительного кластера'],
  ['POST', '/api/cameras', '/nvr/:channel/ptz', 'Поворот камеры'], ['PATCH', '/api/cameras', '/', 'Изменение настроек камер'],
  ['DELETE', '/api/cameras', '/:id', 'Удаление камеры'], ['POST', '/api/cameras', '/longexp/capture', 'Снимок с длинной выдержкой'],
  ['POST', '/api/v1/maintenance', '/', 'Режим обслуживания'],
  ['POST', '/api/v1/antenna', '/control/take', 'Взятие управления антенной'], ['POST', '/api/v1/antenna', '/control/release', 'Передача управления антенной'],
  ['POST', '/api/v1/antenna', '/move', 'Поворот антенны'], ['POST', '/api/v1/antenna', '/move_relative', 'Поворот антенны на заданный угол'],
  ['POST', '/api/v1/antenna', '/goto_zero', 'Антенна в нулевое положение'], ['POST', '/api/v1/antenna', '/motion/jog', 'Ручное вращение антенны'],
  ['POST', '/api/v1/antenna', '/motion/move_to', 'Поворот антенны в точку'], ['POST', '/api/v1/antenna', '/motion/move_axis_to', 'Поворот одной оси антенны'],
  ['POST', '/api/v1/antenna', '/motion/step', 'Шаг антенны'], ['POST', '/api/v1/antenna', '/motion/hold', 'Удержание антенны на месте'],
  ['POST', '/api/v1/antenna', '/motion/cancel', 'Отмена движения антенны'], ['POST', '/api/v1/antenna', '/motion/self_test', 'Самопроверка привода антенны'],
  ['POST', '/api/v1/antenna', '/motion/track/start', 'Начало сопровождения'], ['POST', '/api/v1/antenna', '/motion/track/update', 'Новая цель сопровождения'],
  ['POST', '/api/v1/antenna', '/motion/track/stop', 'Остановка сопровождения'], ['POST', '/api/v1/antenna', '/motion/scan/start', 'Начало сканирования неба'],
  ['POST', '/api/v1/antenna', '/motion/scan/pause', 'Пауза сканирования'], ['POST', '/api/v1/antenna', '/motion/scan/resume', 'Продолжение сканирования'],
  ['POST', '/api/v1/antenna', '/motion/scan/stop', 'Остановка сканирования'], ['POST', '/api/v1/antenna', '/stop', 'Остановка антенны'],
  ['POST', '/api/v1/antenna', '/park', 'Парковка антенны'], ['POST', '/api/v1/antenna', '/home', 'Антенна в исходное положение'],
  ['POST', '/api/v1/antenna', '/emergency_stop', 'Аварийная остановка антенны'], ['POST', '/api/v1/antenna', '/emergency_reset', 'Сброс аварийной остановки'],
  ['POST', '/api/v1/antenna', '/pause', 'Пауза очереди команд антенны'], ['POST', '/api/v1/antenna', '/resume', 'Продолжение очереди команд антенны'],
  ['POST', '/api/v1/antenna', '/clear', 'Очистка очереди команд антенны'], ['DELETE', '/api/v1/antenna', '/queue/:id', 'Удаление команды из очереди антенны'],
  ['POST', '/api/v1/antenna-admin', '/policy/:deviceId/:postId', 'Изменение правил вращения антенны'],
  ['POST', '/api/v1/antenna-admin', '/ai-reception', 'Настройка ИИ приёма'], ['POST', '/api/v1/antenna-admin', '/ai-reception/preview', 'Проверка настроек ИИ приёма'],
  ['POST', '/api/v2/control', '/tuning', 'Настройка привода'], ['POST', '/api/v2/control', '/take', 'Взятие управления приводом'],
  ['POST', '/api/v2/control', '/release', 'Передача управления приводом'], ['POST', '/api/v2/control', '/move', 'Поворот антенны'],
  ['POST', '/api/v2/control', '/relative', 'Поворот антенны на заданный угол'], ['POST', '/api/v2/control', '/timed', 'Вращение антенны заданное время'],
  ['POST', '/api/v2/control', '/manual', 'Ручное вращение антенны'], ['POST', '/api/v2/control', '/az-travel/reset', 'Сброс выученных упоров по азимуту'],
  ['POST', '/api/v2/control', '/fault-reset', 'Сброс ошибки привода'], ['POST', '/api/v2/control', '/stop-axis', 'Остановка оси'],
  ['POST', '/api/v2/control', '/stop-all', 'Остановка обеих осей'],
  ['PATCH', '/api/v1/mover', '/config', 'Изменение защит привода'], ['POST', '/api/v1/mover', '/control/stop', 'Остановка привода'],
  ['POST', '/api/v1/mover', '/control/jog', 'Ручное вращение (привод)'], ['POST', '/api/v1/mover', '/control/target', 'Поворот антенны (привод)'],
  ['POST', '/api/v1/mover', '/control/step', 'Шаг привода'],
  ['PATCH', '/api/v1/pun9', '/config', 'Изменение защит привода'], ['POST', '/api/v1/pun9', '/control/stop', 'Остановка привода'],
  ['POST', '/api/v1/pun9', '/control/jog', 'Ручное вращение (привод)'], ['POST', '/api/v1/pun9', '/control/target', 'Поворот антенны (привод)'],
  ['POST', '/api/v1/pun9', '/control/step', 'Шаг привода'],
  ['POST', '/api/v1/tracking', '/post2-scheduler/mode', 'Режим расписания поста 2'], ['POST', '/api/v1/tracking', '/post2-scheduler/arm', 'Автоматика поста 2 включена'],
  ['POST', '/api/v1/tracking', '/post2-scheduler/disarm', 'Автоматика поста 2 выключена'], ['POST', '/api/v1/tracking', '/post2-scheduler/start-next', 'Запуск следующего пролёта (пост 2)'],
  ['POST', '/api/v1/tracking', '/meteor-fallback/ai-advice', 'Совет ИИ по сопровождению Метеора'], ['POST', '/api/v1/tracking', '/meteor-fallback/recover', 'Возврат к сопровождению Метеора'],
  ['POST', '/api/v1/tracking', '/point', 'Наведение антенны на спутник'], ['POST', '/api/v1/tracking', '/plan', 'Расчёт пролёта'],
  ['POST', '/api/v1/tracking', '/start', 'Начало сопровождения спутника'], ['POST', '/api/v1/tracking', '/sessions/:id/stop', 'Остановка сопровождения спутника'],
  ['POST', '/api/v1/scanning', '/start', 'Начало сканирования'], ['POST', '/api/v1/scanning', '/sessions/:id/stop', 'Остановка сканирования'],
  ['POST', '/api/v1/compute', '/astronomy', 'Расчёт положения объекта на небе'], ['POST', '/api/v1/compute', '/scan_plan', 'Расчёт сетки сканирования'],
  ['POST', '/api/v1/satellite-scout', '/advice', 'Совет по поиску спутника'],
  ['POST', '/api/v1/sdr', '/tune', 'Настройка частоты приёмника'], ['POST', '/api/v1/sdr', '/profile', 'Смена профиля приёмника'],
  ['POST', '/api/v1/sdr', '/diagnostics', 'Диагностика приёмника'], ['POST', '/api/v1/sdr', '/devices/scan', 'Поиск приёмников'],
  ['POST', '/api/v1/sdr', '/record/start', 'Начало записи с приёмника'], ['POST', '/api/v1/sdr', '/record/stop', 'Остановка записи с приёмника'],
  ['POST', '/api/v1/sdr', '/space/control', 'Управление приёмником'], ['POST', '/api/v1/sdr', '/recordings/export-sigmf', 'Выгрузка записи в SigMF'],
  ['POST', '/api/v1/sdr', '/backup/retry', 'Повтор копирования записей приёмника'],
  ['DELETE', '/api/v1/sdr', '/space-recordings/:rec', 'Удаление записи приёмника'],
  ...Object.entries({ start: 'Запуск приёмника', stop: 'Остановка приёмника', retry: 'Перезапуск приёмника', tune: 'Настройка приёмника',
    settings: 'Настройки приёмника', 'record/start': 'Начало записи с приёмника', 'record/stop': 'Остановка записи с приёмника' })
    .map(([op, text]) => ['POST', '/api/v1/sdr', '/:receiverId([a-z0-9_]{1,32})/' + op, text]),
  ['POST', '/api/v1/sdr-lab', '/:receiver/control', 'Управление приёмником (лаборатория)'], ['POST', '/api/v1/sdr-lab', '/:receiver/manual', 'Ручная настройка приёмника (лаборатория)'],
  ['PUT', '/api/v1/pluto-manager', '/plutos/:pid/name', 'Переименование Pluto'], ['PUT', '/api/v1/pluto-manager', '/plutos/:pid/meta', 'Изменение описания Pluto'],
  ['POST', '/api/v1/pluto-manager', '/plutos/:pid/attrs', 'Изменение параметра Pluto'], ['POST', '/api/v1/pluto-manager', '/plutos/:pid/diagnostics', 'Диагностика Pluto'],
  ['POST', '/api/v1/pluto-manager', '/plutos/:pid/session', 'Начало работы с Pluto'], ['DELETE', '/api/v1/pluto-manager', '/sessions/:sid', 'Конец работы с Pluto'],
  ['POST', '/api/v1/pluto-manager', '/plutos/:pid/proposals', 'Предложены настройки Pluto'],
  ['POST', '/api/v1/pluto-manager', '/plutos/:pid/proposals/:id/:op(approve|reject)', 'Решение по настройкам Pluto'],
  ['POST', '/api/v1/alerts', '/:id/ack', 'Подтверждение тревоги'], ['POST', '/api/v1/alerts', '/', 'Тревога объявлена вручную'],
  ['POST', '/api/v1/predictive', '/alerts/:id/ack', 'Подтверждение прогноза отказа'], ['POST', '/api/v1/predictive', '/notes', 'Заметка к прогнозу отказов'],
  ['POST', '/api/v1/schedule', '/', 'Новая запись в расписании'], ['POST', '/api/v1/schedule', '/:id/cancel', 'Отмена записи в расписании'],
  ['DELETE', '/api/v1/schedule', '/:id', 'Удаление записи из расписания'],
  ['POST', '/api/v1/bookings', '/', 'Бронирование станции'], ['POST', '/api/v1/bookings', '/:id/extend', 'Продление бронирования'],
  ['DELETE', '/api/v1/bookings', '/:id', 'Отмена бронирования'],
  ['POST', '/api/v1/notices', '/', 'Новое объявление'], ['PATCH', '/api/v1/notices', '/:id(\\d+)', 'Изменение объявления'],
  ['DELETE', '/api/v1/notices', '/:id(\\d+)', 'Удаление объявления'], ['POST', '/api/v1/notices', '/:id(\\d+)/start', 'Объявление: работа начата'],
  ['POST', '/api/v1/notices', '/:id(\\d+)/complete', 'Объявление: выполнено'], ['POST', '/api/v1/notices', '/:id(\\d+)/cancel', 'Объявление: отменено'],
  ['POST', '/api/v1/missions', '/templates', 'Создание шаблона миссии'], ['DELETE', '/api/v1/missions', '/templates/:templateId', 'Удаление шаблона миссии'],
  ['POST', '/api/v1/missions', '/', 'Создание миссии'], ['PATCH', '/api/v1/missions', '/:id', 'Изменение миссии'],
  ['POST', '/api/v1/missions', '/:id/plan', 'Планирование миссии'], ['POST', '/api/v1/missions', '/:id/start', 'Запуск миссии'],
  ['POST', '/api/v1/missions', '/:id/cancel', 'Отмена миссии'], ['POST', '/api/v1/missions', '/:id/complete', 'Завершение миссии'],
  ['POST', '/api/v1/missions', '/:id/clone', 'Копирование миссии'], ['POST', '/api/v1/missions', '/:id/template', 'Шаблон из миссии'],
  ['POST', '/api/v1/missions', '/:id/links', 'Ссылка добавлена к миссии'], ['POST', '/api/v1/missions', '/:id/notes', 'Заметка к миссии'],
  ['POST', '/api/v1/chat', '/', 'Сообщение в чате'], ['DELETE', '/api/v1/chat', '/:id', 'Удаление сообщения в чате'],
  ['POST', '/api/v1/backups', '/', 'Создание резервной копии'], ['DELETE', '/api/v1/backups', '/:name', 'Удаление резервной копии'],
  ['POST', '/api/v1/datasets', '/upload', 'Загрузка набора данных'], ['DELETE', '/api/v1/datasets', '/:id', 'Удаление набора данных'],
  ['POST', '/api/v1/data', '/projects', 'Создание проекта данных'], ['PATCH', '/api/v1/data', '/projects/:id', 'Изменение проекта данных'],
  ['PUT', '/api/v1/data', '/projects/:id/share/:userId', 'Открыт доступ к проекту'], ['DELETE', '/api/v1/data', '/projects/:id/share/:userId', 'Закрыт доступ к проекту'],
  ['POST', '/api/v1/data', '/streams', 'Регистрация потока данных'], ['POST', '/api/v1/data', '/streams/subscriptions', 'Подписка на поток данных'],
  ['DELETE', '/api/v1/data', '/streams/subscriptions/:id', 'Отписка от потока данных'], ['PATCH', '/api/v1/data', '/:id', 'Изменение описания данных'],
  ['PUT', '/api/v1/data', '/:id/share/:userId', 'Открыт доступ к данным'], ['DELETE', '/api/v1/data', '/:id/share/:userId', 'Закрыт доступ к данным'],
  ['PUT', '/api/v1/hub-files', '/upload', 'Загрузка файла на HUB'], ['POST', '/api/v1/hub-files', '/', 'Действие с файлом на HUB'],
  ['POST', '/api/v1/experiments', '/', 'Создание эксперимента'], ['PUT', '/api/v1/experiments', '/:id/acl/:userId', 'Изменение доступа к эксперименту'],
  ['POST', '/api/v1/test-streams', '/', 'Запуск тестового потока'], ['POST', '/api/v1/test-streams', '/:id/cancel', 'Отмена тестового потока'],
  ['POST', '/api/v1/scripts', '/', 'Создание скрипта'], ['PATCH', '/api/v1/scripts', '/:id', 'Изменение скрипта'],
  ['PUT', '/api/v1/scripts', '/:id/data-settings', 'Настройки данных скрипта'], ['DELETE', '/api/v1/scripts', '/:id', 'Удаление скрипта'],
  ['POST', '/api/v1/scripts', '/:id/run', 'Запуск скрипта'], ['POST', '/api/v1/scripts', '/runs/:runId/resume', 'Продолжение запуска скрипта'],
  ['POST', '/api/v1/research', '/storage/cleanup', 'Очистка хранилища исследований'], ['POST', '/api/v1/research', '/processors/run', 'Запуск обработки данных'],
  ['POST', '/api/v1/config', '/devices/:deviceId/validate', 'Проверка конфигурации устройства'],
  ['POST', '/api/v1/config', '/devices/:deviceId/draft', 'Черновик конфигурации устройства'],
  ['POST', '/api/v1/config', '/devices/:deviceId/apply', 'Применение конфигурации устройства'],
  ['POST', '/api/v1/config', '/devices/:deviceId/rollback', 'Откат конфигурации устройства'],
  ['POST', '/api/v1/config', '/devices/:deviceId/recovery/backup', 'Резервная копия конфигурации устройства'],
  ['POST', '/api/v1/config', '/devices/:deviceId/recovery/export', 'Выгрузка конфигурации устройства'],
  ['POST', '/api/v1/config', '/devices/:deviceId/recovery/import', 'Загрузка конфигурации устройства'],
  ['POST', '/api/v1/webadmin', '/fault-tests/run', 'Тест отказов'], ['POST', '/api/v1/webadmin', '/integration-tests/run', 'Интеграционный тест'],
  ['POST', '/api/v1/webadmin', '/staging-tests/run', 'Тест на стенде'], ['POST', '/api/v1/webadmin', '/multihost-tests/run', 'Тест нескольких узлов'],
  ['POST', '/api/v1/webadmin', '/hardening-tests/run', 'Проверка защищённости'], ['POST', '/api/v1/webadmin', '/update-control/plans', 'План обновления'],
  ['POST', '/api/v1/webadmin', '/update-control/plans/:id/dispatch', 'Запуск плана обновления'],
  ['POST', '/api/v1/webadmin', '/update-control/plans/:id/cancel', 'Отмена плана обновления'],
  ['POST', '/api/v1/webadmin', '/packages/stage', 'Подготовка пакета обновления'], ['DELETE', '/api/v1/webadmin', '/packages/:id', 'Удаление пакета обновления'],
  ['POST', '/api/v1/self-update', '/check', 'Проверка обновлений'],
  ['POST', '/api/v1/node-control', '/nodes/:id/profile', 'Смена профиля узла'], ['PUT', '/api/v1/node-control', '/nodes/:id/services', 'Изменение служб узла'],
  ['POST', '/api/v1/node-control', '/nodes/:id/services/:component', 'Управление службой узла'],
  ['PUT', '/api/v1/node-control', '/nodes/:id/storage', 'Настройки хранилища узла'], ['PUT', '/api/v1/node-control', '/nodes/:id/data-flow', 'Настройки потока данных узла'],
  ['POST', '/api/v1/node-control', '/nodes/:id/sync-now', 'Синхронизация узла'], ['POST', '/api/v1/node-control', '/nodes/:id/files/list', 'Просмотр файлов узла'],
  ['POST', '/api/v1/node-control', '/nodes/:id/files/', 'Действие с файлами узла'], ['POST', '/api/v1/node-control', '/nodes/:id/probe', 'Проверка узла'],
  ['POST', '/api/v1/node-control', '/nodes/:id/processes/run', 'Запуск процесса на узле'],
  ['POST', '/api/v1/node-control', '/nodes/:id/scripts/:scriptId/run', 'Запуск скрипта на узле'],
  ['POST', '/api/v1/node-control', '/nodes/:id/vm-storage/migrate', 'Перенос хранилища ВМ'],
  ['POST', '/api/v1/node-control', '/nodes/:id/vm-templates/prune', 'Очистка шаблонов ВМ'], ['POST', '/api/v1/node-control', '/nodes/:id/vms', 'Создание ВМ'],
  ['POST', '/api/v1/node-control', '/nodes/:id/vm-requests', 'Заявка на ВМ'],
  ['POST', '/api/v1/node-control', '/vm-requests/:requestId/approve', 'Заявка на ВМ одобрена'],
  ['POST', '/api/v1/node-control', '/vm-requests/:requestId/reject', 'Заявка на ВМ отклонена'],
  ['PATCH', '/api/v1/node-control', '/nodes/:id/vms/:name', 'Изменение ВМ'], ['POST', '/api/v1/node-control', '/nodes/:id/vms/:name/action', 'Управление ВМ'],
  ['POST', '/api/v1/compute-workers', '/', 'Добавление вычислителя'], ['PATCH', '/api/v1/compute-workers', '/:id', 'Изменение вычислителя'],
  ['POST', '/api/v1/compute-workers', '/:id/rotate-token', 'Новый токен вычислителя'],
  ['POST', '/api/v1/keys', '/', 'Создание ключа станции'], ['PATCH', '/api/v1/keys', '/:id', 'Изменение ключа станции'],
  ['POST', '/api/v1/keys', '/:id/revoke', 'Отзыв ключа станции'], ['POST', '/api/v1/keys', '/:id/unrevoke', 'Возврат ключа станции'],
  ['DELETE', '/api/v1/keys', '/:id', 'Удаление ключа станции'],
  ['POST', '/api/v1/fans', '/all', 'Скорость вентиляторов на всех серверах'], ['POST', '/api/v1/fans', '/bmc', 'Подключение BMC сервера'],
  ['POST', '/api/v1/fans', '/bmc/scan', 'Поиск серверов в WireGuard'], ['DELETE', '/api/v1/fans', '/bmc/:id', 'Удаление BMC сервера'],
  ['POST', '/api/v1/fans', '/:id', 'Скорость вентиляторов сервера'],
  ['POST', '/api/v1/load', '/hosts', 'Сервер добавлен в мониторинг нагрузки'], ['POST', '/api/v1/load', '/hosts/:id/:op(install|uninstall|persist)', 'Агент нагрузки на сервере'],
  ['DELETE', '/api/v1/load', '/hosts/:id', 'Сервер убран из мониторинга нагрузки'], ['POST', '/api/v1/load', '/netdevs', 'Сетевое устройство добавлено в мониторинг'],
  ['DELETE', '/api/v1/load', '/netdevs/:id', 'Сетевое устройство убрано из мониторинга'],
  ['PATCH', '/api/v1/meteor-ai', '/settings', 'Настройки ИИ Метеора'], ['DELETE', '/api/v1/meteor-ai', '/history', 'Очистка истории ИИ Метеора'],
  ['POST', '/api/v1/meteor-ai', '/probe', 'Проверка ИИ Метеора'],
  ['POST', '/api/v1/admin/space-upload', '/start', 'Начало загрузки карты'], ['POST', '/api/v1/admin/space-upload', '/chunk', 'Загрузка части карты'],
  ['POST', '/api/v1/admin/space-upload', '/finish', 'Карта загружена'], ['POST', '/api/v1/admin/space-upload', '/cancel', 'Загрузка карты отменена'],
  ['PATCH', '/api/v1/wifi', '/sso-settings', 'Wi‑Fi: настройки входа через ACS'], ['POST', '/api/v1/wifi', '/sessions/:id/terminate', 'Wi‑Fi: сессия завершена'],
  ['POST', '/api/v1/wifi', '/devices/:mac/block', 'Wi‑Fi: устройство заблокировано'], ['POST', '/api/v1/wifi', '/devices/:mac/unblock', 'Wi‑Fi: устройство разблокировано'],
  ['POST', '/api/v1/wifi', '/access-codes', 'Wi‑Fi: создан код гостя'], ['POST', '/api/v1/wifi', '/access-codes/:id/revoke', 'Wi‑Fi: код гостя отозван'],
  ['PATCH', '/api/v1/wifi', '/policies/:id', 'Wi‑Fi: изменена политика доступа'],
];

// The same resource/target the request journal writes (src/util/actions.js trackRequest).
function resourceOf(full) { return /^\/api(?:\/v[12])?\/([a-z][a-z0-9-]{0,63})(?:\/|$)/i.exec(full)?.[1]?.toLowerCase() || null; }
function targetOf(mount, route) {
  const resource = resourceOf(mount + (route === '/' ? '' : route));
  if (!resource) return null;
  if (route && route !== '/') return route.startsWith('/api/') ? route : resource + '/' + route.replace(/^\//, '');
  return resource;
}
const ROUTE_TEXT = new Map();
for (const [method, mount, route, text] of ROUTES) {
  const t = targetOf(mount, route);
  if (t) ROUTE_TEXT.set(method + ' ' + t, text);
}

const METHOD_WORD = { post: 'Действие', put: 'Изменение', patch: 'Изменение', delete: 'Удаление' };

// Names of the fields shown in the particulars; anything else is shown as is (short values only).
const FIELDS = {
  az: ['азимут', '°'], el: ['угол места', '°'], target_az: ['азимут', '°'], target_el: ['угол места', '°'],
  d_az: ['по азимуту', '°'], d_el: ['по углу места', '°'], daz: ['по азимуту', '°'], del: ['по углу места', '°'],
  axis: ['ось'], speed: ['скорость'], direction: ['направление'], duration_s: ['время', ' с'], seconds: ['время', ' с'],
  freq_hz: ['частота', 'hz'], frequency_hz: ['частота', 'hz'], center_hz: ['частота', 'hz'], sample_rate: ['полоса', 'hz'],
  gain: ['усиление', ' дБ'], profile: ['профиль'], mode: ['режим'], satellite: ['спутник'], norad_id: ['NORAD'],
  norad: ['NORAD'], target: ['цель'], username: ['логин'], full_name: ['имя'], email: ['почта'], preset: ['роль'],
  level: ['уровень'], enabled: ['включено'], name: ['название'], title: ['заголовок'], reason: ['причина'],
  message: ['сообщение'], to: ['новое имя'], path: ['путь'], volume: ['диск'], percent: ['скорость, %'], pct: ['скорость, %'],
  servers: ['серверы'], address: ['адрес'], link: ['адрес'], user: ['пользователь BMC'], scope: ['доступ'],
  valid_until: ['действует до', 'time'], expires_at: ['действует до', 'time'], start_at: ['начало', 'time'],
  end_at: ['конец', 'time'], starts_at: ['начало', 'time'], ends_at: ['конец', 'time'], minutes: ['минут'],
  ttl_sec: ['срок', ' с'], from_username: ['у кого'], error: ['ошибка'], version: ['версия'], status: [null],
  command_id: [null], request_id: [null], idempotency_key: [null], session_id: [null], replay: [null], hop: ['где'],
  compatibility: [null], _axis_policy: [null], _post_id: [null], _control_v2: [null], requested_from: [null],
  post_id: ['пост'], delivered: ['письмо отправлено'], test_mode: [null], operator_id: [null], max_bandwidth_mbps: ['скорость, Мбит/с'], bandwidth_mbps: ['скорость, Мбит/с'],
};
const PARAMS = {
  id: '№', mac: 'MAC', userId: 'пользователь', deviceId: 'устройство', postId: 'пост', name: 'имя', key: 'право',
  channel: 'канал', receiver: 'приёмник', receiverId: 'приёмник', pid: 'Pluto', sid: 'сессия', requestId: 'заявка',
  templateId: 'шаблон', component: 'служба', op: 'операция', scriptId: 'скрипт', runId: 'запуск', rec: 'запись',
};
const RESULTS = { denied: 'Отказано', failed: 'Не удалось' };
const VALUES = { queued: 'в очередь', immediate: 'сразу', true: 'да', false: 'нет' };

function fmtValue(v, unit) {
  if (typeof v === 'boolean') return v ? 'да' : 'нет';
  if (unit === 'hz' && Number.isFinite(Number(v))) return (Number(v) / 1e6).toLocaleString('ru-RU', { maximumFractionDigits: 4 }) + ' МГц';
  if (unit === 'time' && Number.isFinite(Number(v))) return new Date(Number(v) * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
  if (typeof v === 'number') return String(Math.round(v * 1000) / 1000) + (unit || '');
  if (Array.isArray(v)) return v.length <= 6 && v.every((x) => typeof x !== 'object') ? v.join(', ') : v.length + ' шт.';
  const s = String(v);
  if (VALUES[s]) return VALUES[s];
  return (s.length > 80 ? s.slice(0, 79) + '…' : s) + (unit && unit !== 'hz' && unit !== 'time' ? unit : '');
}

function payloadParts(payload, out) {
  if (!payload || typeof payload !== 'object') return;
  const flat = { ...payload };
  if (flat.payload && typeof flat.payload === 'object' && !Array.isArray(flat.payload)) { Object.assign(flat, flat.payload); delete flat.payload; }
  if (flat.fields && typeof flat.fields === 'object') { Object.assign(flat, flat.fields); delete flat.fields; }
  delete flat.params; delete flat.route;
  for (const [k, v] of Object.entries(flat)) {
    if (v == null || v === '' || (typeof v === 'object' && !Array.isArray(v))) continue;
    const f = FIELDS[k];
    if (f && f[0] === null) continue;
    if (/pass|secret|token|cookie|otp|hash|private|signature/i.test(k)) continue;
    out.push((f ? f[0] : k) + ': ' + fmtValue(v, f && f[1]));
    if (out.length >= 8) return;
  }
}

function sectionOf(action, target) {
  if (action.startsWith('http.')) return SECTIONS[action.split('.')[2]] || null;
  const parts = action.split('.');
  return SECTIONS[parts[0]] || SECTIONS[action] || null;
}

function textOf(row, method) {
  const action = String(row.action || '');
  if (ACTIONS[action]) return ACTIONS[action];
  if (action.startsWith('http.')) {
    const t = ROUTE_TEXT.get(method.toUpperCase() + ' ' + (row.target_id || ''));
    if (t) return t;
    const section = SECTIONS[action.split('.')[2]];
    return (METHOD_WORD[method] || 'Действие') + (section ? ' в разделе «' + section + '»' : ': ' + (row.target_id || action));
  }
  let m = /^(?:antenna|control\.v2|pun9\.control)\.(?:pun9_)?([a-z_]+)$/.exec(action);
  if (m && ANTENNA[m[1]]) return ANTENNA[m[1]];
  m = /^(?:sdr\.(?:hub|space))\.([a-z_]+)$/.exec(action);
  if (m && RECEIVER[m[1]]) return RECEIVER[m[1]];
  m = /^config\.remote\.(.+?)(\.failed)?$/.exec(action);
  if (m) {
    const t = ROUTE_TEXT.get('POST config/devices/:deviceId/' + m[1].replace(/[._]/g, '/'));
    return (t || 'Конфигурация устройства') + (m[2] ? ' — не удалось' : '');
  }
  if (/^load\.host\./.test(action)) return 'Агент нагрузки на сервере';
  const section = sectionOf(action);
  return section ? section + ': ' + action.split('.').slice(1).join(' ') : action;
}

/**
 * describe(row, users) → { text, section, details, result_text }
 * row: an `actions` row (action, target_type, target_id, payload | payload_json, result) or an `audit_log` row.
 * users: Map id → username, for "whose account" (optional).
 */
function describe(row, users = new Map()) {
  const action = String(row.action || '');
  let payload = row.payload;
  if (payload === undefined && row.payload_json) { try { payload = JSON.parse(row.payload_json); } catch (_) { payload = null; } }
  const method = action.startsWith('http.') ? action.split('.')[1] || 'post' : 'post';
  const parts = [];
  const userName = (id) => users.get(Number(id)) || ('№ ' + id);
  if (row.target_type === 'user' && row.target_id != null && !(payload && payload.username)) parts.push('пользователь: ' + userName(row.target_id));
  const params = payload && payload.params && typeof payload.params === 'object' ? payload.params : null;
  if (params) {
    const userRoute = /^users\//.test(String(row.target_id || ''));
    for (const [k, v] of Object.entries(params)) {
      if (v == null || v === '') continue;
      if ((k === 'id' && userRoute) || k === 'userId') parts.push('пользователь: ' + userName(v));
      else parts.push((PARAMS[k] || k) + (PARAMS[k] === '№' ? ' ' : ': ') + String(v).slice(0, 64));
    }
  } else if (!action.startsWith('http.') && row.target_id != null && row.target_type !== 'user' && row.target_type !== 'api' && row.target_type !== 'system') {
    parts.push(String(row.target_id).slice(0, 80));
  }
  payloadParts(payload, parts);
  if (payload && typeof payload.error === 'string' && !parts.some((p) => p.startsWith('ошибка'))) parts.push('ошибка: ' + payload.error.slice(0, 80));
  return {
    text: textOf(row, method),
    section: sectionOf(action) || 'Прочее',
    details: parts.join(' · '),
    result_text: RESULTS[row.result] || '',
  };
}

function userNames(db) {
  try { return new Map(db.prepare('SELECT id, username FROM users').all().map((u) => [u.id, u.username])); } catch (_) { return new Map(); }
}

module.exports = { describe, userNames, ROUTE_TEXT, ACTIONS, targetOf };

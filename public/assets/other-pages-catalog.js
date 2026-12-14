/* ACS B340 — explicit inventory of UI pages shipped with the VPS package.
 * An entry describes an existing page, not a promise that unfinished source
 * code or uninstalled drafts are remotely accessible. */
(function (global) {
  'use strict';
  const pages = [
    { id:'antenna-journal', title:'Журнал движения антенны', href:'/antenna-motion-journal?post=post2',
      category:'diagnostic', permission:'antenna.read', description:'История AZ/EL, скорости, события и графики для антенны 2,4 м' },
    { id:'antenna-journal-post1', title:'Журнал антенны 3,5 м', href:'/antenna-motion-journal?post=post1',
      category:'diagnostic', permission:'antenna.read', description:'Тот же журнал, но для Post1' },
    { id:'pun9', title:'Пульт Mover / ПК антенны', href:'/pun9',
      category:'legacy', permission:'antenna.read', description:'Отдельная инженерная страница контроллера и диагностики приводов' },
    { id:'predictive', title:'Предиктивное обслуживание', href:'/predictive',
      category:'legacy', permission:'antenna.read', description:'Старая страница состояния и прогнозирования неисправностей' },
    { id:'bookings', title:'Бронирования', href:'/bookings',
      category:'legacy', permission:'scheduling.read', description:'Отдельная страница бронирований, сохранённая для совместимости' },
    { id:'control2', title:'Старый адрес управления', href:'/control2',
      category:'legacy', permission:'antenna.read', description:'Совместимый адрес; перенаправляет на действующий пульт Post2' },
    { id:'compute-workers', title:'Compute Workers', href:'/compute-workers',
      category:'hidden', minRole:'admin', description:'Узлы вычисления и их состояние; инженерная страница' },
    { id:'space-upload', title:'Загрузка на Space', href:'/space-upload',
      category:'hidden', minRole:'admin', description:'Служебная форма загрузки файлов на вычислительный узел' },
    { id:'chat', title:'Встроенный чат', href:'/chat',
      category:'hidden', minRole:'admin', description:'Отдельная страница чата ACS' },
    { id:'space-key', title:'Ключи ACS Space', href:'/space-key',
      category:'hidden', minRole:'admin', description:'Ключи доступа для Unreal/Space Viewer' },
    { id:'research', title:'Research Runtime', href:'/research',
      category:'hidden', minRole:'admin', description:'Инженерная среда запуска исследовательских заданий' },
    { id:'sdr-lab', title:'SDR Лаборатория', href:'/sdr-lab',
      category:'hidden', permission:'sdr.archive.view', description:'Диагностические и лабораторные инструменты SDR' },
    { id:'sdr-archive', title:'Архив IQ', href:'/sdr-archive',
      category:'legacy', permission:'sdr.archive.view', description:'Сохранённая страница архива принятых IQ-записей' },
    { id:'api-docs', title:'Документация API', href:'/api-docs',
      category:'hidden', minRole:'admin', description:'Справка по HTTP API, доступная после авторизации' },
    { id:'python-sdk', title:'Python SDK', href:'/python-sdk',
      category:'hidden', minRole:'admin', description:'Документация клиентского SDK и примеры использования' }
  ];
  global.ACSOtherPagesCatalogB340 = Object.freeze(pages.map(page => Object.freeze(page)));
})(window);

(function(){
  'use strict';
  const SVG={
    missions:'<svg viewBox="0 0 24 24"><path d="M4 5h16v14H4z"/><path d="M8 9h8M8 13h5"/><circle cx="18" cy="17" r="3"/></svg>',
    dashboard:'<svg viewBox="0 0 24 24"><path d="M4 13a8 8 0 0 1 16 0"/><path d="M12 13l4-4"/><path d="M5 19h14"/></svg>',
    schedule:'<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M8 3v4M16 3v4M3 10h18"/></svg>',
    observe:'<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/><circle cx="12" cy="12" r="2"/></svg>',
    control:'<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/></svg>',
    'security-archive':'<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="12" rx="2"/><path d="M10 8.5v5l4-2.5z"/><path d="M7 21h10M12 17v4"/></svg>',
    cameras:'<svg viewBox="0 0 24 24"><rect x="3" y="6" width="14" height="12" rx="2"/><path d="M17 10l4-2v8l-4-2"/><circle cx="10" cy="12" r="3"/></svg>',
    sdr:'<svg viewBox="0 0 24 24"><path d="M4 18V9M8 18V6M12 18V3M16 18v-7M20 18v-4"/></svg>',
    spectrum:'<svg viewBox="0 0 24 24"><path d="M3 17l3-5 3 3 3-9 3 7 3-4 3 8"/><path d="M3 20h18"/></svg>',
    lab:'<svg viewBox="0 0 24 24"><path d="M9 3v5l-4 8a3 3 0 0 0 3 5h8a3 3 0 0 0 3-5l-4-8V3"/><path d="M8 13h8M9 3h6"/></svg>',
    datasets:'<svg viewBox="0 0 24 24"><path d="M3 6h7l2 2h9v11H3z"/><path d="M8 12h8M8 15h6"/></svg>',
    backups:'<svg viewBox="0 0 24 24"><path d="M5 4h12l2 2v14H5z"/><path d="M8 4v6h8V4M8 16h8"/></svg>',
    devices:'<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8M12 17v4"/></svg>',
    users:'<svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3"/><path d="M3 20c0-4 2-6 6-6s6 2 6 6"/><circle cx="17" cy="9" r="2"/><path d="M16 14c3 0 5 2 5 5"/></svg>',
    logs:'<svg viewBox="0 0 24 24"><path d="M5 3h14v18H5z"/><path d="M8 7h8M8 11h8M8 15h5"/></svg>',
    pun9:'<svg viewBox="0 0 24 24"><path d="M4 6h16v12H4z"/><path d="M8 10h8M8 14h5"/></svg>',
    predictive:'<svg viewBox="0 0 24 24"><path d="M3 18l5-5 4 3 7-9"/><path d="M16 7h3v3"/></svg>',
    space:'<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><ellipse cx="12" cy="12" rx="9" ry="4"/><path d="M4 7l16 10M20 7L4 17"/></svg>',
    iqreplay:'<svg viewBox="0 0 24 24"><path d="M3 17l3-5 3 3 3-9 3 7 3-4 3 8M3 20h18"/></svg>',
    meteorhrpt:'<svg viewBox="0 0 24 24"><path d="M4 4a16 16 0 0 0 16 16L4 4ZM11 15l-4 6m8-10 5-7"/><circle cx="20" cy="4" r="1"/></svg>',
    meteor:'<svg viewBox="0 0 24 24"><path d="M4 18c3-6 7-10 16-13"/><path d="M8 19c2-4 5-7 10-9"/><circle cx="18" cy="6" r="2"/><path d="M3 21h18"/></svg>',
    bookings:'<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M8 3v4M16 3v4M7 13l3 3 7-7"/></svg>',
    scripts:'<svg viewBox="0 0 24 24"><path d="M8 5l-5 7 5 7M16 5l5 7-5 7M14 3l-4 18"/></svg>',
    workers:'<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="6" rx="1"/><rect x="3" y="14" width="18" height="6" rx="1"/><path d="M7 7h.01M7 17h.01M11 7h6M11 17h6"/></svg>',
    research:'<svg viewBox="0 0 24 24"><path d="M5 4h14v5H5zM5 15h14v5H5z"/><path d="M8 9v6M16 9v6M12 9v6"/></svg>',
    vps:'<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M8 14h8M8 17h5"/></svg>',
    nodecontrol:'<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="6" rx="1"/><rect x="3" y="14" width="18" height="6" rx="1"/><path d="M8 10v4M16 10v4M7 7h.01M7 17h.01M11 7h6M11 17h6"/></svg>',
    wifi:'<svg viewBox="0 0 24 24"><path d="M3 9c5-4 13-4 18 0M6 13c3.5-3 8.5-3 12 0M9.5 16.5c1.5-1.2 3.5-1.2 5 0"/><circle cx="12" cy="20" r="1"/></svg>',
    nightcam:'<svg viewBox="0 0 24 24"><path d="M20 15.5A8 8 0 1 1 8.5 4 6.5 6.5 0 0 0 20 15.5z"/><path d="M17 3v3M15.5 4.5h3"/></svg>',
    keys:'<svg viewBox="0 0 24 24"><circle cx="8" cy="12" r="4"/><path d="M12 12h9M18 12v3M15 12v2"/></svg>',
    apikeys:'<svg viewBox="0 0 24 24"><path d="M4 7h16v10H4z"/><path d="M8 10h4M8 14h7"/></svg>',
    spacekey:'<svg viewBox="0 0 24 24"><circle cx="8" cy="12" r="4"/><path d="M12 12h9M18 12v3M21 12v2"/></svg>',
    chat:'<svg viewBox="0 0 24 24"><path d="M4 5h16v12H8l-4 4z"/><path d="M8 9h8M8 13h5"/></svg>',
    docs:'<svg viewBox="0 0 24 24"><path d="M5 3h10l4 4v14H5z"/><path d="M15 3v5h5M8 12h8M8 16h6"/></svg>',
    api:'<svg viewBox="0 0 24 24"><path d="M7 7L3 12l4 5M17 7l4 5-4 5M14 4l-4 16"/></svg>',
    sdk:'<svg viewBox="0 0 24 24"><path d="M12 3l8 4-8 4-8-4zM4 12l8 4 8-4M4 17l8 4 8-4"/></svg>',
    settings:'<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9L7 7M17 17l2.1 2.1M19.1 4.9L17 7M7 17l-2.1 2.1"/></svg>',
    webadmin:'<svg viewBox="0 0 24 24"><path d="M4 5h16v14H4z"/><path d="M4 9h16M8 13h3M8 16h6"/></svg>',
    notices:'<svg viewBox="0 0 24 24"><path d="M4 4h16v12H8l-4 4z"/><path d="M8 8h8M8 12h5"/></svg>',
    fans:'<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="2"/><path d="M12 10c0-4 1-7 4-7 2 0 3 2 1 4l-3 3M14 12c4 0 7 1 7 4 0 2-2 3-4 1l-3-3M12 14c0 4-1 7-4 7-2 0-3-2-1-4l3-3M10 12c-4 0-7-1-7-4 0-2 2-3 4-1l3 3"/></svg>',
    inventory:'<svg viewBox="0 0 24 24"><path d="M4 7l8-4 8 4v10l-8 4-8-4z"/><path d="M4 7l8 4 8-4M12 11v10"/></svg>',
    studie:'<svg viewBox="0 0 24 24"><path d="M2 9l10-5 10 5-10 5z"/><path d="M6 11v5c3 2 9 2 12 0v-5M22 9v6"/></svg>',
    otherpages:'<svg viewBox="0 0 24 24"><rect x="3" y="4" width="8" height="7" rx="1"/><rect x="13" y="4" width="8" height="7" rx="1"/><rect x="3" y="13" width="8" height="7" rx="1"/><path d="M13 17h8M17 13v8"/></svg>'
  };
  const groups=[
    {title:'Антенные комплексы',items:[
      {key:'dashboard',label:'Dashboard',href:'/dashboard',show:()=>true},
      {key:'notices',label:'Доска объявлений',href:'/notices',show:()=>true},
      // B391: equipment cards and journal; the API checks the rank again.
      {key:'inventory',label:'Инвентарь',href:'/inventory',show:()=>ACS.atLeast('viewer')},
      {key:'missions',label:'Миссии',href:'/missions',show:()=>ACS.hasPermission('mission.read')},
      {key:'schedule',label:'Расписание и бронирование',href:'/schedule',show:()=>ACS.hasPermission('scheduling.read')||ACS.hasPermission('antenna.read')},
      {key:'control',label:'Управление антеннами',href:'/control-v2',show:()=>ACS.hasPermission('antenna.read')},
      {key:'nightcam',label:'Наведение по звёздам',href:'/nightcam',show:()=>ACS.canViewCameras()},
      {key:'space',label:'ACS Space',href:'/space/',show:()=>true},
      // SPACEKEY2 B312: a read-only key for the ACS Space Unreal viewer, made in one click
      {key:'spacekey',label:'Ключи Unreal',href:'/space-key',show:()=>ACS.hasPermission('apikeys.manage_own')||ACS.hasPermission('apikeys.manage_all')}
    ]},
    {title:'Приём данных',items:[
      {key:'observe',label:'Наблюдения',href:'/observe',show:()=>ACS.hasPermission('antenna.read')},
      {key:'cameras',label:'Камеры',href:'/cameras',show:()=>ACS.canViewCameras()},
      {key:'spectrum',label:'SDR / Спектр',href:'/sdr-analyzer',show:()=>ACS.hasPermission('sdr.archive.view')},
      // B361: standalone lab/scanner folded into unified WebSDR spectra.
      {key:'sdrlab',label:'SDR / Лаборатория',href:'/sdr-analyzer?lab=1',show:()=>ACS.hasPermission('sdr.record')||ACS.atLeast('admin')},
      {key:'sdr',label:'SDR / Архив IQ',href:'/sdr-archive',show:()=>ACS.hasPermission('sdr.archive.view')},
      {key:'meteor',label:'Meteor / пролёты',href:'/space/meteor',show:()=>ACS.hasPermission('sdr.archive.view')},
      {key:'datasets',label:'Данные',href:'/datasets',show:()=>ACS.hasPermission('data.view')||ACS.hasPermission('sdr.archive.view')||ACS.atLeast('superadmin')}
    ]},
    // B389: NVR archive for superadministrators only; the server guards the page too.
    {title:'Безопасность',items:[
      {key:'security-archive',label:'Архив камер',href:'/security-archive',show:()=>ACS.atLeast('superadmin')}
    ]},
    {title:'Облачные вычисления',items:[
      {key:'scripts',label:'Скрипты',href:'/scripts',show:()=>ACS.hasPermission('scripts.manage')},
      {key:'vps',label:'Виртуальные серверы',href:'/vps',show:()=>ACS.atLeast('engineer')&&ACS.hasPermission('hub.vm.request')},
      {key:'research',label:'Research Runtime',href:'/research',show:()=>ACS.atLeast('admin')||ACS.hasPermission('scripts.manage')}
    ]},
    {title:'Система',items:[
      {key:'users',label:'Пользователи',href:'/users',show:()=>ACS.hasPermission('users.manage')},
      {key:'devices',label:'Устройства',href:'/devices',show:()=>ACS.atLeast('admin')&&ACS.hasPermission('devices.manage')},
      {key:'nodecontrol',label:'HUB Control',href:'/node-control',show:()=>ACS.atLeast('admin')&&(ACS.hasPermission('hub.view')||ACS.atLeast('superadmin'))},
      {key:'wifi',label:'Wi‑Fi',href:'/wifi',show:()=>ACS.atLeast('admin')&&(ACS.hasPermission('wifi.view')||ACS.atLeast('superadmin'))},
      {key:'account-activity',label:'Активность учёток',href:'/account-activity',show:()=>ACS.atLeast('superadmin')},
      {key:'logs',label:'Журнал',href:'/logs',show:()=>ACS.atLeast('admin')&&ACS.hasPermission('logs.view')},
      {key:'health',label:'Состояние системы',href:'/admin-health',show:()=>ACS.hasPermission('system.health.view')},
      {key:'antenna-admin',label:'Диагностика антенн',href:'/antenna-admin',show:()=>ACS.atLeast('admin')},
      {key:'load',label:'Нагрузка',href:'/load',show:()=>ACS.atLeast('superadmin')},
      // B406: fan speed of the servers; the server guards the page and the API by rank too.
      {key:'fans',label:'Вентиляторы',href:'/fans',show:()=>ACS.atLeast('admin')},
      {key:'webadmin',label:'Инженерная панель',href:'/webadmin',show:()=>ACS.atLeast('admin')},
      {key:'keys',label:'Сервисные ключи',href:'/keys',show:()=>ACS.atLeast('admin')&&ACS.hasPermission('keys.manage')},
      {key:'apikeys',label:'API-ключи',href:'/apikeys',show:()=>ACS.atLeast('admin')&&(ACS.hasPermission('apikeys.manage_own')||ACS.hasPermission('apikeys.manage_all'))},
      {key:'backups',label:'Бэкапы',href:'/backups',show:()=>ACS.atLeast('admin')}
    ]},
    {title:'Обучение',items:[
      {key:'studie',label:'ACS Studie',href:'/studie',show:()=>true}
    ]},
    {title:'Разработчикам',items:[
      {key:'docs',label:'Документация',href:'/docs',show:()=>true},
      // STUDIE1 B297: closed for the read-only student rank (src/auth/studentAccess.js).
      {key:'api',label:'HTTP API',href:'/api-docs',show:()=>ACS.atLeast('viewer')},
      {key:'sdk',label:'Python SDK',href:'/python-sdk',show:()=>ACS.atLeast('viewer')}
    ]},
    {title:'Дополнительно',items:[
      // OTHERPAGES1 B340: the catalog only lists files deployed with this
      // release. The original page APIs retain their own permission checks.
      {key:'otherpages',label:'Другие страницы',href:'/other-pages',show:()=>ACS.atLeast('admin')}
    ]},
    {title:'Настройки',items:[
      {key:'settings',label:'Персонализация',href:'/settings',show:()=>true},
      {key:'meteor-ai',label:'ИИ Meteor',href:'/meteor-ai',show:()=>ACS.atLeast('admin')}
    ]}
  ];
  // Кубок ИРИП: sections in nav_hidden stay out of the menu (they still open by direct link).
  function navAllowed(i){const h=(ACS.getUser?.()||{}).nav_hidden;return !Array.isArray(h)||!h.includes(i.key);}
  function visibleItems(){return groups.flatMap(g=>g.items.filter(i=>{try{return navAllowed(i)&&i.show()}catch(_){return false}}));}
  function render(opts={}){
    // B277: the theme is the user's choice (theme-boot.js / ACS.applyTheme).
    const active=opts.active||document.body.dataset.acsActive||'';
    const nav=document.getElementById('acsShellNav');
    if(nav){
      nav.innerHTML=groups.map(g=>{
        const items=g.items.filter(i=>{try{return navAllowed(i)&&i.show()}catch(_){return false}});
        if(!items.length)return '';
        return '<div class="nav-group"><div class="nav-group-title">'+g.title+'</div><div class="nav-group-items">'+items.map(i=>'<a class="nav-item '+(i.key===active?'active':'')+'" href="'+i.href+'" data-command-label="'+i.label+'"><span class="nav-icon">'+(SVG[i.key]||SVG.settings)+'</span><span class="nav-label">'+i.label+'</span></a>').join('')+'</div></div>';
      }).join('');
    }
    const u=ACS.getUser&&ACS.getUser();
    const name=u?.full_name||u?.fullName||u?.username||'Пользователь';
    const ROLE_RU={student:'Студент',viewer:'Наблюдатель',operator:'Оператор',engineer:'Инженер',manager:'Менеджер',admin:'Администратор',superadmin:'Суперадмин',custom:'Особая роль'};
    const role=ROLE_RU[u?.preset]||(u?.preset||u?.role||'user').toUpperCase();
    const ini=(name.trim()[0]||'?').toUpperCase();
    const n=document.getElementById('shellUserName'),r=document.getElementById('shellUserRole'),a=document.getElementById('shellUserAvatar');
    if(n)n.textContent=name;if(r)r.textContent=role;if(a)a.textContent=ini;
    const lo=document.getElementById('shellLogout');if(lo&&!lo.dataset.bound){lo.dataset.bound='1';lo.onclick=()=>ACS.logout();}
    if(lo&&!document.getElementById('shellTheme')){const tb=document.createElement('button');tb.type='button';tb.className='side-action theme-toggle';tb.id='shellTheme';tb.setAttribute('data-theme-toggle','');tb.dataset.themeLabel='long';lo.parentNode.insertBefore(tb,lo);ACS.applyTheme?.(document.documentElement.getAttribute('data-theme')==='light'?'light':'dark');}
    installToggle();installPalette();installMissionControl();installMobileTabbar(active);installHaBanner();installNoticeBanner(active);
  }

  // NOTICEBOARD1: technical works on every page. Active works: an amber strip (red when this page's section is
  // affected); works planned within 24 h: a quiet blue strip. "Скрыть" hides the strip until the set of works
  // changes. The sidebar item "Доска объявлений" shows the number of active works.
  let noticeState={active:'',data:null};
  function noticeKey(list){return list.map(n=>n.id+':'+n.status+':'+n.updated_at).join(',');}
  function drawNoticeBanner(){
    const host=document.getElementById('acsNoticeBanner');const d=noticeState.data;if(!host||!d)return;
    const t=d.now||Math.floor(Date.now()/1000);
    const soon=(d.planned||[]).filter(n=>n.planned_start_at&&n.planned_start_at-t<=86400);
    const shown=[...(d.active||[]),...soon];
    const navLink=document.querySelector('#acsShellNav a.nav-item[href="/notices"]');
    if(navLink){let b=navLink.querySelector('.nb-count');const c=(d.active||[]).length;if(c){if(!b){b=document.createElement('span');b.className='nb-count';b.style.cssText='margin-left:auto;min-width:18px;padding:1px 6px;border-radius:999px;background:#d97706;color:#fff;font:700 11px/16px system-ui;text-align:center';navLink.appendChild(b);}b.textContent=String(c);b.title='Идут технические работы: '+c;}else if(b)b.remove();}
    let hidden='';try{hidden=sessionStorage.getItem('acsNoticeHidden')||'';}catch(_){}
    if(!shown.length||noticeState.active==='notices'||hidden===noticeKey(shown)){host.style.display='none';return;}
    const label=k=>((d.sections||[]).find(s=>s.key===k)||{}).label||k;
    const affectsHere=n=>n.sections.some(k=>{const s=(d.sections||[]).find(x=>x.key===k);return s&&(s.nav.includes('*')||s.nav.includes(noticeState.active));});
    const act=d.active||[];const here=act.filter(n=>n.impact!=='none'&&affectsHere(n));
    const fmtT=ts=>new Date(ts*1000).toLocaleString('ru-RU',{timeZone:'Europe/Moscow',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'})+' МСК';
    let text;
    if(here.length){
      host.style.background='rgba(127,29,29,.94)';host.style.borderColor='rgba(248,113,113,.6)';host.style.color='#fee2e2';
      text='⚠ Этот раздел может работать неисправно: идут технические работы «'+here.map(n=>n.title).join('», «')+'»';
    }else if(act.length){
      host.style.background='rgba(120,53,15,.92)';host.style.borderColor='rgba(251,191,36,.45)';host.style.color='#fef3c7';
      text='⚙ Идут технические работы: '+act.map(n=>'«'+n.title+'» ('+n.sections.map(label).join(', ')+')').join('; ');
    }else{
      host.style.background='rgba(23,37,84,.92)';host.style.borderColor='rgba(96,165,250,.45)';host.style.color='#dbeafe';
      text='🗓 Запланированы технические работы: '+soon.map(n=>'«'+n.title+'» с '+fmtT(n.planned_start_at)).join('; ');
    }
    host.innerHTML='';
    const span=document.createElement('span');span.textContent=text;host.appendChild(span);
    const more=document.createElement('a');more.href='/notices';more.textContent='Подробнее';more.style.cssText='margin-left:12px;color:inherit;text-decoration:underline';host.appendChild(more);
    const close=document.createElement('button');close.type='button';close.textContent='Скрыть';close.style.cssText='margin-left:12px;padding:2px 10px;border:1px solid currentColor;border-radius:6px;background:transparent;color:inherit;cursor:pointer;font:inherit';
    close.onclick=()=>{try{sessionStorage.setItem('acsNoticeHidden',noticeKey(shown));}catch(_){}host.style.display='none';};host.appendChild(close);
    host.style.display='block';
  }
  async function refreshNotices(){
    try{noticeState.data=await ACS.api('/api/v1/notices/current',{timeoutMs:8000});drawNoticeBanner();}catch(_){}
  }
  function installNoticeBanner(active){
    noticeState.active=active||'';
    let host=document.getElementById('acsNoticeBanner');
    if(!host){
      host=document.createElement('div');host.id='acsNoticeBanner';host.setAttribute('role','status');
      host.style.cssText='display:none;position:sticky;top:0;z-index:1190;margin:0 0 10px;padding:10px 14px;border:1px solid;border-radius:10px;font:600 13px/1.4 system-ui,sans-serif;box-shadow:0 8px 28px rgba(0,0,0,.28)';
      const main=document.querySelector('.shell-main');
      const ha=document.getElementById('acsHaBanner');
      if(ha)ha.insertAdjacentElement('afterend',host);else if(main)main.prepend(host);else document.body.prepend(host);
    }
    if(noticeState.data)drawNoticeBanner();
    if(!host.dataset.timer){host.dataset.timer='1';refreshNotices();setInterval(()=>{if(!document.hidden)refreshNotices();},60000);}
  }

  function installHaBanner(){
    let host=document.getElementById('acsHaBanner');
    if(!host){
      host=document.createElement('div');
      host.id='acsHaBanner';
      host.style.cssText='display:none;position:sticky;top:0;z-index:1200;margin:0 0 10px;padding:10px 14px;border:1px solid rgba(251,191,36,.45);border-radius:10px;background:rgba(120,53,15,.92);color:#fef3c7;font:600 12px/1.35 ui-monospace,monospace;box-shadow:0 8px 28px rgba(0,0,0,.28)';
      const main=document.querySelector('.shell-main');
      if(main)main.prepend(host);else document.body.prepend(host);
    }
    const refresh=async()=>{
      try{
        const s=await ACS.api('/api/ha/status');
        if(s?.role==='hub-failover'){
          host.style.display='block';
          const rt=s?.failover_runtime||{};
          const rs=String(rt.reconcile_state||'idle');
          if(rs==='conflict'){
            host.textContent='HUB FAILOVER · КОНФЛИКТ СИНХРОНИЗАЦИИ · VPS и HUB менялись независимо · автоматический возврат заблокирован · revision '+String(s.revision??'?');
          }else if(rt.reconcile_error==='vps_launcher_restart_required'){
            host.textContent='HUB FAILOVER · VPS восстановлен · снимок синхронизации подготовлен · требуется один перезапуск постоянного VPS launcher для применения';
          }else if(['uploading','waiting_apply'].includes(rs)){
            host.textContent='HUB FAILOVER · VPS восстановлен · идёт безопасная обратная синхронизация '+(rt.reconcile_revision!=null?'до revision '+String(rt.reconcile_revision):'')+' · не закрывайте HUB';
          }else if(rt.vps_recovered){
            host.textContent='HUB FAILOVER · VPS восстановлен · проверяем возможность безопасного возврата · revision '+String(s.revision??'?');
          }else{
            host.textContent='HUB FAILOVER · VPS недоступен · локальный ACS активен · revision '+String(s.revision??'?');
          }
        }else{
          host.style.display='none';
        }
      }catch(_){}
    };
    refresh();
    if(!host.dataset.timer){
      host.dataset.timer='1';
      setInterval(refresh,10000);
    }
  }
  function setMobileSidebar(open){
    const mobile=window.matchMedia('(max-width:780px)').matches;
    document.body.classList.toggle('shell-mobile-open',!!open&&mobile);
    const trigger=document.getElementById('shellMobileToggle');
    if(trigger)trigger.setAttribute('aria-expanded',String(!!open&&mobile));
  }
  function installToggle(){
    const side=document.querySelector('.side');if(!side)return;
    let row=document.querySelector('.side .brand-row');
    const brand=document.querySelector('.side .brand');
    if(!row&&brand){
      row=document.createElement('div');row.className='brand-row';
      brand.parentNode.insertBefore(row,brand);row.appendChild(brand);
    }
    if(!row)return;

    let btn=document.getElementById('shellSidebarToggle');
    if(!btn){
      btn=document.createElement('button');btn.id='shellSidebarToggle';btn.className='side-toggle';btn.type='button';
      btn.title='Свернуть меню';btn.setAttribute('aria-label','Свернуть меню');row.appendChild(btn);
    }
    const collapsed=localStorage.getItem('acs.shell.collapsed')==='1';
    document.body.classList.toggle('shell-collapsed',collapsed);
    btn.textContent=collapsed?'›':'‹';
    if(!btn.dataset.bound){
      btn.dataset.bound='1';
      btn.onclick=()=>{
        const v=!document.body.classList.contains('shell-collapsed');
        document.body.classList.toggle('shell-collapsed',v);
        localStorage.setItem('acs.shell.collapsed',v?'1':'0');
        btn.textContent=v?'›':'‹';
      };
    }

    let mobile=document.getElementById('shellMobileToggle');
    if(!mobile){
      mobile=document.createElement('button');mobile.id='shellMobileToggle';mobile.className='shell-mobile-toggle';mobile.type='button';
      mobile.setAttribute('aria-label','Открыть меню');mobile.setAttribute('aria-controls','acsShellNav');mobile.setAttribute('aria-expanded','false');
      mobile.innerHTML='<span aria-hidden="true">☰</span><span>Меню</span>';
      const head=document.querySelector('.shell-main .page-head');
      if(head)head.insertAdjacentElement('beforebegin',mobile);else document.querySelector('.shell-main')?.prepend(mobile);
    }
    let backdrop=document.getElementById('shellMobileBackdrop');
    if(!backdrop){
      backdrop=document.createElement('button');backdrop.id='shellMobileBackdrop';backdrop.className='shell-mobile-backdrop';backdrop.type='button';
      backdrop.setAttribute('aria-label','Закрыть меню');
    }
    // MOBILENAV1: keep the backdrop next to the drawer, in the same stacking context, so the drawer
    // (z 1040) is always above it (z 1035) whatever a page does to .shell.
    if(backdrop.parentNode!==side.parentNode)side.insertAdjacentElement('afterend',backdrop);
    if(!mobile.dataset.bound){mobile.dataset.bound='1';mobile.onclick=()=>setMobileSidebar(!document.body.classList.contains('shell-mobile-open'));}
    if(!backdrop.dataset.bound){backdrop.dataset.bound='1';backdrop.onclick=()=>setMobileSidebar(false);}
    side.querySelectorAll('a.nav-item').forEach(a=>{if(!a.dataset.mobileBound){a.dataset.mobileBound='1';a.addEventListener('click',()=>setMobileSidebar(false));}});
    if(!document.body.dataset.shellToggleBound){
      document.body.dataset.shellToggleBound='1';
      document.addEventListener('keydown',e=>{if(e.key==='Escape'&&document.body.classList.contains('shell-mobile-open'))setMobileSidebar(false);});
      window.addEventListener('resize',()=>{if(!window.matchMedia('(max-width:780px)').matches)setMobileSidebar(false);});
    }
  }
  function installPalette(){
    if(document.getElementById('acsCommandPalette'))return;
    const host=document.createElement('div');host.id='acsCommandPalette';host.className='command-palette';host.innerHTML='<div class="command-box" role="dialog" aria-modal="true" aria-label="Быстрый переход"><input id="acsCommandInput" class="command-input" placeholder="Перейти к разделу…  ⌘K"><div id="acsCommandList" class="command-list"></div></div>';document.body.appendChild(host);
    const input=host.querySelector('#acsCommandInput'),list=host.querySelector('#acsCommandList');let selected=0;
    function draw(){const q=input.value.trim().toLowerCase();const all=visibleItems().filter(i=>!q||i.label.toLowerCase().includes(q)||i.key.includes(q));selected=Math.min(selected,Math.max(0,all.length-1));list.innerHTML=all.length?all.map((i,n)=>'<button class="command-item '+(n===selected?'selected':'')+'" data-href="'+i.href+'"><span class="nav-icon">'+(SVG[i.key]||SVG.settings)+'</span><span>'+i.label+'</span><small>'+i.href+'</small></button>').join(''):'<div class="command-empty">Ничего не найдено</div>';list.querySelectorAll('.command-item').forEach(b=>b.onclick=()=>location.href=b.dataset.href);}
    function open(){selected=0;input.value='';host.classList.add('open');draw();setTimeout(()=>input.focus(),0)}function close(){host.classList.remove('open')}
    host.addEventListener('click',e=>{if(e.target===host)close()});input.addEventListener('input',()=>{selected=0;draw()});input.addEventListener('keydown',e=>{const items=[...list.querySelectorAll('.command-item')];if(e.key==='ArrowDown'){e.preventDefault();selected=Math.min(selected+1,items.length-1);draw()}else if(e.key==='ArrowUp'){e.preventDefault();selected=Math.max(selected-1,0);draw()}else if(e.key==='Enter'&&items[selected]){location.href=items[selected].dataset.href}else if(e.key==='Escape')close()});
    document.addEventListener('keydown',e=>{if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'){e.preventDefault();host.classList.contains('open')?close():open()}else if(e.key==='Escape'&&host.classList.contains('open'))close()});
  }

  // ── UX05: global mission-control layer ───────────────────────────────
  // Everything below is read-only UI orchestration over APIs already present
  // in ACS 1.7.7.1. No new backend route or DB schema is required.
  let missionTimer=null;
  let missionDrawerOpen=false;
  let missionActiveAlerts=[];
  let missionRecentAlerts=[];
  let operatorDrawerOpen=false;
  let missionSnapshot={updatedAt:0,vpsOk:false,vps:null,antennaOk:false,antenna:null,spaceStatusOk:false,spaceStatus:null,spaceHealthOk:false,spaceHealth:null,controlOk:false,control:null,trackingOk:false,tracking:null,scheduleOk:false,schedule:null,alerts:[]};

  function esc(v){return ACS.escapeHtml?ACS.escapeHtml(String(v??'')):String(v??'').replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':'&quot;',"'":'&#39;'}[c]));}
  function apiSafe(path,opts){return ACS.api(path,{timeoutMs:5500,...(opts||{})}).then(data=>({ok:true,data})).catch(error=>({ok:false,error}));}
  function fmtClock(ts){if(!ts)return '—';try{return new Date(Number(ts)*1000).toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'});}catch(_){return '—';}}
  function fmtAgo(ts){if(!ts)return 'нет данных';const d=Math.max(0,Math.floor(Date.now()/1000-Number(ts)));if(d<3)return 'сейчас';if(d<60)return d+' с назад';if(d<3600)return Math.floor(d/60)+' мин назад';return Math.floor(d/3600)+' ч назад';}
  function fmtCountdown(ts){if(!ts)return '—';const d=Math.floor(Number(ts)-Date.now()/1000);if(d<=0)return 'сейчас';if(d<60)return 'через '+d+' с';if(d<3600)return 'через '+Math.ceil(d/60)+' мин';if(d<86400){const h=Math.floor(d/3600),m=Math.ceil((d%3600)/60);return 'через '+h+' ч'+(m?' '+m+' мин':'');}return 'через '+Math.ceil(d/86400)+' дн';}
  function taskLabel(t){if(!t)return 'нет задач';const map={tracking:'Трекинг',scanning:'Сканирование',park:'Park',goto_zero:'Goto zero',sdr_record:'IQ запись',script:'Скрипт'};return t.name||map[t.task_type]||t.task_type||'Задача';}
  function targetLabel(s){if(!s)return 'не запущен';const map={sun:'Солнце',moon:'Луна',fixed:'Фиксированная цель'};return map[s.target_type]||s.target_type||'активен';}
  function missionStateClass(kind){return kind==='ok'?'ok':kind==='bad'?'bad':kind==='warn'?'warn':'muted';}
  function setMissionNode(key,{value='—',meta='',kind='muted',title='',href=null}={}){
    const node=document.querySelector('[data-mission-node="'+key+'"]');if(!node)return;
    node.className='mission-node '+missionStateClass(kind)+(href?' is-link':'');
    const val=node.querySelector('.mission-value'),sub=node.querySelector('.mission-meta'),dot=node.querySelector('.mission-dot');
    if(val)val.textContent=value;if(sub)sub.textContent=meta;if(dot)dot.className='mission-dot '+missionStateClass(kind);
    if(title)node.title=title;
    if(href){node.dataset.href=href;node.setAttribute('role','link');node.tabIndex=0;}else{delete node.dataset.href;node.removeAttribute('role');node.removeAttribute('tabindex');}
    updateMissionSummary();
  }
  // B377 MOBILE2: one-line station summary that stands in for the ten status tiles on phones.
  function updateMissionSummary(){
    const btn=document.getElementById('missionSummary');if(!btn)return;
    const nodes=[...document.querySelectorAll('[data-mission-node]')];
    const bad=nodes.filter(n=>n.classList.contains('bad')),warn=nodes.filter(n=>n.classList.contains('warn'));
    const name=n=>(n.querySelector('.mission-label')?.textContent||'').trim();
    const kind=bad.length?'bad':warn.length?'warn':nodes.some(n=>n.classList.contains('ok'))?'ok':'muted';
    const text=bad.length?'Проблема: '+bad.map(name).slice(0,3).join(', '):warn.length?'Внимание: '+warn.map(name).slice(0,3).join(', '):kind==='ok'?'Всё в норме':'проверяю…';
    btn.className='mission-summary '+kind;btn.querySelector('.mission-dot').className='mission-dot '+kind;
    btn.querySelector('small').textContent=text;btn.title=text;
  }
  function installMobileTabbar(active){
    if(document.getElementById('acsTabbar'))return;
    const pick=[
      {key:'dashboard',label:'Главная',href:'/dashboard',icon:'dashboard',show:()=>true},
      {key:'control',label:'Антенна',href:'/control-v2',icon:'control',show:()=>ACS.hasPermission('antenna.read')},
      {key:'meteor',label:'Meteor',href:'/space/meteor',icon:'space',show:()=>ACS.hasPermission('sdr.archive.view')},
      {key:'spectrum',label:'SDR',href:'/sdr-analyzer',icon:'spectrum',show:()=>ACS.hasPermission('sdr.archive.view')},
      {key:'missions',label:'Миссии',href:'/missions',icon:'missions',show:()=>ACS.hasPermission('mission.read')}
    ].filter(i=>{try{return navAllowed(i)&&i.show();}catch(_){return false;}}).slice(0,4);
    const nav=document.createElement('nav');nav.id='acsTabbar';nav.className='acs-tabbar';nav.setAttribute('aria-label','Быстрые разделы');
    const here=location.pathname;
    nav.innerHTML=pick.map(i=>{const on=i.key===active||here===i.href||(i.key==='control'&&here==='/control');return '<a href="'+i.href+'" class="acs-tab'+(on?' active':'')+'"'+(on?' aria-current="page"':'')+'><span class="acs-tab-icon" aria-hidden="true">'+(SVG[i.icon]||SVG.dashboard||'')+'</span><span>'+i.label+'</span></a>';}).join('')+
      '<button type="button" class="acs-tab" id="acsTabMenu" aria-controls="acsShellNav"><span class="acs-tab-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 6h16M4 12h16M4 18h16"/></svg></span><span>Меню</span></button>';
    document.body.appendChild(nav);document.body.classList.add('has-tabbar');
    nav.querySelector('#acsTabMenu').onclick=()=>document.getElementById('shellMobileToggle')?.click();
  }
  function missionNode(key,label){return '<div class="mission-node muted" data-mission-node="'+key+'"><span class="mission-dot muted"></span><span class="mission-copy"><span class="mission-label">'+label+'</span><span class="mission-value">—</span><span class="mission-meta"></span></span></div>';}

  function installMissionControl(){
    const main=document.querySelector('.shell-main');if(!main)return;
    // Keep the existing alarm audio semantics on every Shell page; UX05 hides
    // only the legacy visual bar and renders the same alert source in its drawer.
    if(ACS.hasPermission('antenna.read')&&typeof ACS.startAlarmBanner==='function')ACS.startAlarmBanner();
    if(!document.getElementById('acsMissionBar')){
      const bar=document.createElement('section');bar.id='acsMissionBar';bar.className='mission-bar';bar.setAttribute('aria-label','Состояние станции');
      bar.innerHTML='<button type="button" id="missionSummary" class="mission-summary muted" aria-expanded="false" aria-controls="acsMissionNodes"><span class="mission-dot muted"></span><span class="mission-summary-text"><b>Станция</b><small>проверяю…</small></span><span class="mission-summary-chev" aria-hidden="true">▾</span></button><div class="mission-nodes" id="acsMissionNodes">'+
        missionNode('vps','VPS')+missionNode('hub','HUB')+missionNode('mover','MOVER')+missionNode('rx','RX')+missionNode('space','SPACE')+missionNode('system','СИСТЕМА')+missionNode('control','КОНТРОЛЬ')+missionNode('mission','МИССИЯ')+missionNode('tracking','ТРЕКИНГ')+missionNode('next','ДАЛЬШЕ')+
        '</div><button type="button" id="missionFocusBtn" class="mission-focus-btn ok" aria-label="Открыть операторский центр"><span class="mission-focus-icon">◎</span><span><b id="missionFocusCount">0</b><small>ФОКУС</small></span></button><button type="button" id="missionAlertsBtn" class="mission-alert-btn" aria-label="Открыть тревоги"><span class="mission-alert-icon">!</span><span><b id="missionAlertCount">0</b><small>ТРЕВОГ</small></span></button>';
      const head=main.querySelector('.page-head');if(head)head.insertAdjacentElement('afterend',bar);else main.insertBefore(bar,main.firstChild);
      bar.addEventListener('click',e=>{const n=e.target.closest('[data-mission-node][data-href]');if(n)location.href=n.dataset.href;});
      bar.addEventListener('keydown',e=>{if((e.key==='Enter'||e.key===' ')&&e.target.matches('[data-mission-node][data-href]')){e.preventDefault();location.href=e.target.dataset.href;}});
      bar.querySelector('#missionSummary').onclick=()=>{const open=!bar.classList.contains('expanded');bar.classList.toggle('expanded',open);bar.querySelector('#missionSummary').setAttribute('aria-expanded',String(open));try{sessionStorage.setItem('acs.mission.expanded',open?'1':'0');}catch(_){}};
      try{if(sessionStorage.getItem('acs.mission.expanded')==='1'){bar.classList.add('expanded');bar.querySelector('#missionSummary').setAttribute('aria-expanded','true');}}catch(_){}
      bar.querySelector('#missionFocusBtn').onclick=()=>toggleOperatorDrawer(true);
      bar.querySelector('#missionAlertsBtn').onclick=()=>toggleAlertDrawer(true);
    }
    installAlertDrawer();
    installOperatorDrawer();
    pollMissionControl();
    if(!missionTimer)missionTimer=setInterval(pollMissionControl,5000);
  }

  function installAlertDrawer(){
    if(document.getElementById('missionAlertDrawer'))return;
    const backdrop=document.createElement('div');backdrop.id='missionAlertBackdrop';backdrop.className='mission-alert-backdrop';
    const drawer=document.createElement('aside');drawer.id='missionAlertDrawer';drawer.className='mission-alert-drawer';drawer.setAttribute('aria-label','Центр тревог');
    drawer.innerHTML='<div class="mission-drawer-head"><div><div class="mission-drawer-kicker">ACS / СОБЫТИЯ</div><h2>Тревоги станции</h2></div><button type="button" id="missionAlertClose" class="mission-drawer-close" aria-label="Закрыть">×</button></div><div id="missionAlertSummary" class="mission-alert-summary"></div><div class="mission-alert-tabs"><button type="button" class="active" data-alert-tab="active">Активные</button><button type="button" data-alert-tab="recent">История</button></div><div id="missionAlertList" class="mission-alert-list"></div>';
    document.body.appendChild(backdrop);document.body.appendChild(drawer);
    backdrop.onclick=()=>toggleAlertDrawer(false);drawer.querySelector('#missionAlertClose').onclick=()=>toggleAlertDrawer(false);
    drawer.querySelectorAll('[data-alert-tab]').forEach(b=>b.onclick=()=>{drawer.querySelectorAll('[data-alert-tab]').forEach(x=>x.classList.toggle('active',x===b));renderAlertDrawer(b.dataset.alertTab);if(b.dataset.alertTab==='recent')refreshRecentAlerts();});
    document.addEventListener('keydown',e=>{if(e.key==='Escape'&&missionDrawerOpen)toggleAlertDrawer(false)});
  }
  function toggleAlertDrawer(open){missionDrawerOpen=!!open;document.body.classList.toggle('mission-alert-open',missionDrawerOpen);if(missionDrawerOpen){renderAlertDrawer('active');refreshRecentAlerts();}}
  function alertAction(a){const text=((a?.source||'')+' '+(a?.message||'')+' '+(a?.device_id||'')).toLowerCase();if(/rx|sdr|iq|receiver/.test(text)&&ACS.hasPermission('sdr.archive.view'))return {href:'/sdr-archive',label:'Открыть приём'};if(/mover|pun9|limit|controller|motor/.test(text)&&ACS.hasPermission('antenna.read'))return {href:'/pun9',label:'Открыть Mover'};if(/tracking|scan|target/.test(text)&&ACS.hasPermission('tracking.read'))return {href:'/observe',label:'Наблюдения'};if(/hub|device|link|network/.test(text)&&ACS.hasPermission('devices.manage'))return {href:'/devices'+(a?.device_id?'?device_id='+encodeURIComponent(a.device_id):''),label:'Устройства'};return {href:'/dashboard',label:'На пульт'};}
  function alertCard(a,active){const level=a.level==='critical'?'critical':a.level==='warning'?'warning':'info';const act=alertAction(a);const ack=active&&ACS.hasPermission('antenna.stop')&&!a.acknowledged?'<button type="button" class="alert-ack" data-alert-ack="'+Number(a.id)+'">Подтвердить</button>':'';const logHref=ACS.hasPermission('logs.view')&&a.device_id?'/logs?device_id='+encodeURIComponent(a.device_id):null;const logs=logHref?'<a href="'+esc(logHref)+'">Логи</a>':'';return '<article class="mission-alert-card '+level+'"><div class="mission-alert-card-head"><span class="mission-alert-level">'+esc(level==='critical'?'КРИТИЧЕСКАЯ':level==='warning'?'ПРЕДУПРЕЖДЕНИЕ':'ИНФО')+'</span><time>'+esc(fmtClock(a.ts))+'</time></div><strong>'+esc(a.source||'Событие')+'</strong><p>'+esc(a.message||'Без описания')+'</p><div class="mission-alert-card-foot"><span>'+esc(a.device_id||'станция')+(a.acknowledged?' · подтверждено':'')+'</span><div>'+ack+logs+'<a href="'+esc(act.href)+'">'+esc(act.label)+'</a></div></div></article>';}
  function renderAlertDrawer(tab='active'){
    const list=document.getElementById('missionAlertList'),sum=document.getElementById('missionAlertSummary');if(!list||!sum)return;
    const critical=missionActiveAlerts.filter(a=>a.level==='critical').length,warning=missionActiveAlerts.filter(a=>a.level==='warning').length;
    sum.innerHTML='<span class="summary-chip '+(critical?'bad':'ok')+'">'+critical+' крит.</span><span class="summary-chip '+(warning?'warn':'ok')+'">'+warning+' предупрежд.</span><span class="summary-chip">'+missionActiveAlerts.length+' активных</span>';
    const data=tab==='recent'?missionRecentAlerts:missionActiveAlerts;
    list.innerHTML=data.length?data.map(a=>alertCard(a,tab!=='recent')).join(''):'<div class="mission-alert-empty">'+(tab==='recent'?'История тревог пуста':'Активных тревог нет')+'</div>';
    list.querySelectorAll('[data-alert-ack]').forEach(b=>b.onclick=async()=>{b.disabled=true;try{await ACS.api('/api/v1/alerts/'+b.dataset.alertAck+'/ack',{method:'POST'});await pollMissionControl();renderAlertDrawer('active');}catch(e){ACS.toast&&ACS.toast(ACS.errorText?ACS.errorText(e):'Не удалось подтвердить','err');}finally{b.disabled=false;}});
  }
  async function refreshRecentAlerts(){if(!ACS.hasPermission('antenna.read'))return;const r=await apiSafe('/api/v1/alerts/recent?limit=50');if(r.ok){missionRecentAlerts=r.data?.alerts||[];const btn=document.querySelector('[data-alert-tab="recent"]');if(btn?.classList.contains('active'))renderAlertDrawer('recent');}}

  // ── UX06: operator flow / attention center ──────────────────────────
  function installOperatorDrawer(){
    if(document.getElementById('operatorCenterDrawer'))return;
    const backdrop=document.createElement('div');backdrop.id='operatorCenterBackdrop';backdrop.className='operator-center-backdrop';
    const drawer=document.createElement('aside');drawer.id='operatorCenterDrawer';drawer.className='operator-center-drawer';drawer.setAttribute('aria-label','Операторский центр');
    drawer.innerHTML='<div class="mission-drawer-head"><div><div class="mission-drawer-kicker">ACS / OPERATOR FLOW</div><h2>Операторский центр</h2></div><button type="button" id="operatorCenterClose" class="mission-drawer-close" aria-label="Закрыть">×</button></div><div class="operator-center-scroll"><section class="operator-section"><div class="operator-section-head"><h3>Требует внимания</h3><span id="operatorAttentionSummary"></span></div><div id="operatorAttentionList" class="operator-attention-list"></div></section><section class="operator-section"><div class="operator-section-head"><h3>Текущая операция</h3><a href="/observe">Наблюдения</a></div><div id="operatorCurrentOperation"></div></section><section class="operator-section"><div class="operator-section-head"><h3>Быстрые действия</h3><span class="operator-safety-note">с серверными проверками ACS</span></div><div id="operatorQuickActions" class="operator-quick-actions"></div></section></div>';
    document.body.appendChild(backdrop);document.body.appendChild(drawer);
    backdrop.onclick=()=>toggleOperatorDrawer(false);drawer.querySelector('#operatorCenterClose').onclick=()=>toggleOperatorDrawer(false);
    document.addEventListener('keydown',e=>{if((e.metaKey||e.ctrlKey)&&e.shiftKey&&e.key.toLowerCase()==='k'){e.preventDefault();toggleOperatorDrawer(!operatorDrawerOpen)}else if(e.key==='Escape'&&operatorDrawerOpen)toggleOperatorDrawer(false)});
  }
  function toggleOperatorDrawer(open){operatorDrawerOpen=!!open;if(operatorDrawerOpen&&missionDrawerOpen)toggleAlertDrawer(false);document.body.classList.toggle('operator-center-open',operatorDrawerOpen);if(operatorDrawerOpen)renderOperatorCenter();}
  function severityRank(k){return k==='bad'?0:k==='warn'?1:2;}
  function buildAttentionItems(){
    const out=[],snap=missionSnapshot,now=Math.floor(Date.now()/1000),a=snap.antenna||{},st=a.state||{},ctrl=snap.control||{},track=snap.tracking?.session||null;
    const add=(kind,title,text,href)=>out.push({kind,title,text,href});
    if(!snap.vpsOk)add('bad','VPS недоступен','Нет ответа от основного сервера.',null);
    else if(snap.vps?.production?.ready===false)add('warn','VPS не готов к production','Readiness сообщает о проблемах.','/webadmin');
    if(ACS.hasPermission('antenna.read')){
      if(!snap.antennaOk)add('bad','Нет состояния HUB','Не удалось получить состояние антенной системы.','/dashboard');
      else{
        const age=a.state_updated_at?Math.max(0,now-Number(a.state_updated_at)):null;
        if(!a.online)add('bad','HUB offline',(a.device_id||'HUB')+' не выходит на связь.',ACS.hasPermission('devices.manage')?'/devices?device_id='+encodeURIComponent(a.device_id||''):'/dashboard');
        else if(age===null||age>12)add('warn','Телеметрия устарела',age===null?'От HUB ещё не было состояния.':'Последнее обновление '+age+' с назад.','/dashboard');
        if(st.mover_connected===false)add('bad','Mover offline','Физическое движение недоступно.','/pun9');
        if(st.rx_connected===false)add('warn','RX offline','Приёмный тракт недоступен.',ACS.hasPermission('sdr.archive.view')?'/sdr-archive':'/dashboard');
        const sys=String(a.system_state||'UNKNOWN');
        if(['EMERGENCY','FAULT','LIMIT_FAULT','FROZEN'].includes(sys))add('bad','Система: '+sys,'Движение может быть ограничено safety-логикой.','/dashboard');
        else if(sys!=='OPERATIONAL'&&sys!=='UNKNOWN')add('warn','Система: '+sys,'Проверьте состояние станции.','/dashboard');
      }
    }
    const crit=(snap.alerts||[]).filter(x=>x.level==='critical').length,warn=(snap.alerts||[]).filter(x=>x.level==='warning').length;
    if(crit)add('bad',crit+' критических тревог','Откройте центр тревог и устраните физическую причину.','#alerts');
    else if(warn)add('warn',warn+' предупреждений','Есть активные предупреждения станции.','#alerts');
    if(snap.controlOk&&ctrl.controller&&!ctrl.is_mine){const who=ctrl.controller.username||'другой пользователь';add(ctrl.can_take?'warn':'info','Управление занято',who+' · '+(ctrl.controller.source||'ручное управление'),'/dashboard');}
    if(track){const end=Number(track.started_at||0)+Number(track.duration_sec||0),remain=end-now;if(remain>0&&remain<=300)add('warn','Трекинг скоро завершится',targetLabel(track)+' · '+fmtCountdown(end),'/observe');}
    const tasks=(snap.schedule?.tasks||[]).filter(t=>t.status==='planned').sort((x,y)=>x.start_at-y.start_at),next=tasks[0];
    if(next){const d=Number(next.start_at)-now;if(d>=0&&d<=600)add('info','Скоро следующая задача',taskLabel(next)+' · '+fmtCountdown(next.start_at),'/schedule');}
    return out.sort((x,y)=>severityRank(x.kind)-severityRank(y.kind));
  }
  function attentionCard(i){const action=i.href==='#alerts'?'<button type="button" data-open-alerts>Открыть тревоги</button>':i.href?'<a href="'+esc(i.href)+'">Открыть</a>':'';return '<article class="operator-attention '+esc(i.kind)+'"><span class="operator-attention-dot"></span><div><strong>'+esc(i.title)+'</strong><p>'+esc(i.text)+'</p></div>'+action+'</article>';}
  function renderOperatorCenter(){
    const items=buildAttentionItems(),list=document.getElementById('operatorAttentionList'),sum=document.getElementById('operatorAttentionSummary');
    if(sum){const bad=items.filter(i=>i.kind==='bad').length,warn=items.filter(i=>i.kind==='warn').length;sum.innerHTML='<span class="summary-chip '+(bad?'bad':'ok')+'">'+bad+' крит.</span><span class="summary-chip '+(warn?'warn':'ok')+'">'+warn+' вним.</span>';}
    if(list){list.innerHTML=items.length?items.map(attentionCard).join(''):'<div class="operator-all-clear"><b>Штатно</b><span>Сейчас нет событий, требующих действия оператора.</span></div>';list.querySelectorAll('[data-open-alerts]').forEach(b=>b.onclick=()=>{toggleOperatorDrawer(false);toggleAlertDrawer(true)});}
    renderCurrentOperation();renderQuickActions();updateFocusButton(items);
  }
  function renderCurrentOperation(){
    const el=document.getElementById('operatorCurrentOperation');if(!el)return;const snap=missionSnapshot,flow=snap.currentMission||null,track=snap.tracking?.session||null,a=snap.antenna||{},st=a.state||{},tasks=(snap.schedule?.tasks||[]).filter(t=>t.status==='planned').sort((x,y)=>x.start_at-y.start_at),next=tasks[0],now=Math.floor(Date.now()/1000);
    const az=st.az==null?'—':Number(st.az).toFixed(1)+'°',elev=st.el==null?'—':Number(st.el).toFixed(1)+'°';
    let main=track?'<div class="operator-operation-main"><span class="operator-live">LIVE</span><div><strong>'+esc(targetLabel(track))+'</strong><p>Трекинг · '+esc(fmtCountdown(Number(track.started_at||0)+Number(track.duration_sec||0)))+'</p></div></div>':'<div class="operator-operation-main idle"><span class="operator-live">IDLE</span><div><strong>Активного трекинга нет</strong><p>Антенна не сопровождает цель.</p></div></div>';
    main+='<div class="operator-telemetry"><span><small>AZ</small><b>'+esc(az)+'</b></span><span><small>EL</small><b>'+esc(elev)+'</b></span><span><small>СОСТОЯНИЕ</small><b>'+esc(a.system_state||'—')+'</b></span></div>';
    main+='<div class="operator-next"><small>СЛЕДУЮЩАЯ ЗАДАЧА</small><b>'+esc(next?taskLabel(next):'нет')+'</b><span>'+esc(next?(fmtCountdown(next.start_at)+' · '+fmtClock(next.start_at)):'расписание свободно')+'</span></div>';
    el.innerHTML=main;
  }
  function actionButton(action,label,kind='secondary',disabled=false){return '<button type="button" class="operator-action '+kind+'" data-operator-action="'+esc(action)+'" '+(disabled?'disabled':'')+'>'+esc(label)+'</button>';}
  function renderQuickActions(){
    const el=document.getElementById('operatorQuickActions');if(!el)return;const snap=missionSnapshot,ctrl=snap.control||{},track=snap.tracking?.session||null,sys=String(snap.antenna?.system_state||'');let html='<a class="operator-action secondary" href="/dashboard">Пульт</a><a class="operator-action secondary" href="/control-v2">Управление антенной</a>';
    if(snap.controlOk&&ctrl.is_mine)html+=actionButton('control-release','Освободить управление');else if(snap.controlOk&&ctrl.can_take)html+=actionButton('control-take',ctrl.can_override?'Перехватить управление':'Взять управление',ctrl.can_override?'warning':'secondary');
    if(ACS.hasPermission('antenna.stop'))html+=actionButton('stop','STOP','warning');
    if(ACS.hasPermission('antenna.park'))html+=actionButton('park','Park');
    if(track&&ACS.hasPermission('tracking.stop'))html+=actionButton('tracking-stop','Остановить трекинг','warning');
    if(ACS.hasPermission('antenna.emergency'))html+=actionButton('emergency-stop','EMERGENCY STOP','danger');
    if(sys==='EMERGENCY'&&ACS.hasPermission('antenna.emergency.reset'))html+=actionButton('emergency-reset','Reset emergency','secondary');
    el.innerHTML=html;el.querySelectorAll('[data-operator-action]').forEach(b=>b.onclick=()=>runOperatorAction(b.dataset.operatorAction,b));
  }
  async function runOperatorAction(action,button){
    const snap=missionSnapshot,ctrl=snap.control||{},track=snap.tracking?.session||null;
    if(action==='park'&&!confirm('Перевести антенну в парковочное положение?'))return;
    if(action==='emergency-reset'&&!confirm('Снять аварийное состояние? Убедитесь, что физическая причина аварии устранена.'))return;
    if(action==='tracking-stop'&&!confirm('Остановить текущий трекинг?'))return;
    if(action==='control-take'&&ctrl.can_override&&!confirm('Перехватить управление у '+(ctrl.controller?.username||'текущего оператора')+'?'))return;
    if(button){button.disabled=true;button.classList.add('is-busy');}
    try{
      if(action==='control-take')await ACS.api('/api/v1/antenna/control/take',{method:'POST'});
      else if(action==='control-release')await ACS.api('/api/v1/antenna/control/release',{method:'POST'});
      else if(action==='tracking-stop'&&track)await ACS.api('/api/v1/tracking/sessions/'+encodeURIComponent(track.id)+'/stop',{method:'POST'});
      else if(['stop','park','emergency-stop','emergency-reset'].includes(action)){const path=action.replaceAll('-','_');await ACS.api('/api/v1/antenna/'+path,{method:'POST',body:'{}'});}
      ACS.toast&&ACS.toast(action==='emergency-stop'?'Аварийная остановка отправлена':'Команда выполнена','ok',3000);
      await pollMissionControl();renderOperatorCenter();
    }catch(e){ACS.toast&&ACS.toast(ACS.errorText?ACS.errorText(e):'Не удалось выполнить действие','err',5000);}finally{if(button){button.disabled=false;button.classList.remove('is-busy');}}
  }
  function updateFocusButton(items){const b=document.getElementById('missionFocusBtn'),c=document.getElementById('missionFocusCount');if(!b||!c)return;items=items||buildAttentionItems();const bad=items.some(i=>i.kind==='bad'),warn=items.some(i=>i.kind==='warn');c.textContent=String(items.length);b.className='mission-focus-btn '+(bad?'bad':warn?'warn':items.length?'info':'ok');b.title=items.length?items.length+' пунктов требуют внимания':'Станция в штатном состоянии';}
  function publishMissionSnapshot(){const detail={...missionSnapshot,attention:buildAttentionItems()};try{window.dispatchEvent(new CustomEvent('acs:mission-update',{detail}));}catch(_){}if(operatorDrawerOpen)renderOperatorCenter();else updateFocusButton(detail.attention);}

  async function pollMissionControl(){
    if(!window.ACS)return;
    const canAntenna=ACS.hasPermission('antenna.read'),canTracking=ACS.hasPermission('tracking.read'),canSchedule=ACS.hasPermission('scheduling.read'),canMission=ACS.hasPermission('mission.read');
    const now=Math.floor(Date.now()/1000);
    const jobs=[apiSafe('/api/status')];
    jobs.push(canAntenna?apiSafe('/api/v1/antenna/state'):Promise.resolve(null));
    jobs.push(canAntenna?apiSafe('/api/v1/antenna/control'):Promise.resolve(null));
    jobs.push(canTracking?apiSafe('/api/v1/tracking/current'):Promise.resolve(null));
    jobs.push(canSchedule?apiSafe('/api/v1/schedule?status=planned&from='+now+'&limit=5'):Promise.resolve(null));
    jobs.push(canAntenna?apiSafe('/api/v1/alerts'):Promise.resolve(null));
    jobs.push(canMission?apiSafe('/api/v1/missions?status=running&mine=1&limit=1'):Promise.resolve(null));
    jobs.push(apiSafe('/api/v1/space/integration-status'));
    jobs.push(apiSafe('/api/v1/space/health'));
    const [vpsR,antR,ctrlR,trackR,schedR,alertR,missionR,spaceStatusR,spaceHealthR]=await Promise.all(jobs);
    missionSnapshot={updatedAt:Date.now(),vpsOk:!!vpsR?.ok,vps:vpsR?.ok?vpsR.data:null,antennaOk:!!antR?.ok,antenna:antR?.ok?antR.data:null,spaceStatusOk:!!spaceStatusR?.ok,spaceStatus:spaceStatusR?.ok?spaceStatusR.data:null,spaceHealthOk:!!spaceHealthR?.ok,spaceHealth:spaceHealthR?.ok?spaceHealthR.data:null,controlOk:!!ctrlR?.ok,control:ctrlR?.ok?ctrlR.data:null,trackingOk:!!trackR?.ok,tracking:trackR?.ok?trackR.data:null,scheduleOk:!!schedR?.ok,schedule:schedR?.ok?schedR.data:null,alerts:alertR?.ok?(alertR.data?.active||[]):[],missionFlowOk:!!missionR?.ok,currentMission:missionR?.ok?(missionR.data?.missions||[])[0]||null:null};

    if(vpsR?.ok){const v=vpsR.data||{};const ready=v.production?.ready;setMissionNode('vps',{value:'v'+(v.version||'?'),meta:'uptime '+formatUptime(v.uptime_sec),kind:ready===false?'warn':'ok',title:ready===false?'Production readiness сообщает о проблемах':'VPS отвечает',href:ACS.atLeast('viewer')?'/webadmin':null});}
    else setMissionNode('vps',{value:'НЕТ СВЯЗИ',meta:'VPS недоступен',kind:'bad'});

    if(canAntenna&&antR?.ok){const a=antR.data||{},s=a.state||{},age=a.state_updated_at?Math.max(0,now-Number(a.state_updated_at)):null;const stale=age!==null&&age>12;
      const hubVersion=a.hub_version?('v'+a.hub_version):(a.online?'ONLINE':'OFFLINE');
      const hubMeta=(a.online?'ONLINE':'OFFLINE')+' · '+(a.device_id||'HUB')+' · '+(age===null?'нет телеметрии':fmtAgo(a.state_updated_at));
      setMissionNode('hub',{value:hubVersion,meta:hubMeta,kind:a.online?(stale?'warn':'ok'):'bad',title:'HUB '+(a.hub_version||'версия неизвестна')+' · последнее состояние: '+(age===null?'нет данных':age+' с назад'),href:ACS.hasPermission('devices.manage')?'/devices':'/dashboard'});
      const moverId=(a.device_id||'hub')+'-mover';
      setMissionNode('mover',{value:s.mover_connected?'ONLINE':'OFFLINE',meta:moverId+' · '+(s.mover_info?.build||s.mover_mode||'embedded'),kind:s.mover_connected?'ok':'bad',href:'/pun9'});
      setMissionNode('rx',{value:s.rx_connected?'ONLINE':'OFFLINE',meta:s.rx_info?.build||s.rx_info?.backend||'приёмник',kind:s.rx_connected?'ok':'bad',href:ACS.hasPermission('sdr.archive.view')?'/sdr-archive':'/dashboard'});
      const sys=String(a.system_state||'UNKNOWN');const bad=['EMERGENCY','FAULT','LIMIT_FAULT','FROZEN'].includes(sys);const warn=!bad&&sys!=='OPERATIONAL';setMissionNode('system',{value:sys,meta:stale?'телеметрия устарела':'состояние HUB',kind:bad?'bad':warn?'warn':'ok',href:'/dashboard'});
    }else if(canAntenna){setMissionNode('hub',{value:'НЕДОСТУПЕН',meta:'нет состояния',kind:'bad',href:'/dashboard'});setMissionNode('mover',{value:'—',meta:'нет данных',kind:'muted',href:'/pun9'});setMissionNode('rx',{value:'—',meta:'нет данных',kind:'muted'});setMissionNode('system',{value:'UNKNOWN',meta:'нет данных',kind:'warn'});}
    else{setMissionNode('hub',{value:'СКРЫТО',meta:'нет antenna.read',kind:'muted'});setMissionNode('mover',{value:'СКРЫТО',meta:'нет доступа',kind:'muted'});setMissionNode('rx',{value:'СКРЫТО',meta:'нет доступа',kind:'muted'});setMissionNode('system',{value:'—',meta:'',kind:'muted'});}

    if(spaceStatusR?.ok){
      const ss=spaceStatusR.data||{},sh=spaceHealthR?.ok?(spaceHealthR.data||{}):{};
      const enabled=!!ss.enabled,relay=!!ss.relay_configured;
      const transport=sh.transport||sh;
      const compute=!!transport.compute_connected;
      const state=!enabled?'DISABLED':!relay?'NO RELAY':!spaceHealthR?.ok?'RELAY OFFLINE':compute?'ONLINE':'COMPUTE OFFLINE';
      const kind=!enabled?'warn':!relay||!spaceHealthR?.ok?'bad':compute?'ok':'warn';
      const webVersion=ss.web_version||ss.suite_version||'?';
      const computeVersion=ss.compute_version||'?';
      const relayVersion=ss.relay_version||'?';
      const age=transport.snapshot_age_s==null?'':(' · '+Math.max(0,Math.round(Number(transport.snapshot_age_s)))+'s');
      const objects=transport.objects==null?'':(' · '+Number(transport.objects).toLocaleString('ru-RU')+' obj');
      setMissionNode('space',{value:'v'+webVersion,meta:state+objects+age,kind,href:'/space/',title:'ACS Space '+state+' · suite '+String(ss.suite_version||'?')+' · relay '+relayVersion+' · compute '+computeVersion+objects});
    }else{
      setMissionNode('space',{value:'НЕДОСТУПЕН',meta:'status API offline',kind:'bad',href:'/space/'});
    }

    if(canAntenna&&ctrlR?.ok){const c=ctrlR.data||{},holder=c.controller;setMissionNode('control',{value:holder?(c.is_mine?'ВЫ':holder.username||'занято'):'СВОБОДНО',meta:holder?(holder.source||'ручное управление'):'можно занять',kind:c.is_mine?'ok':holder?'warn':'muted',href:'/dashboard',title:holder?'Управление: '+(holder.username||'пользователь'):'Управление свободно'});}else setMissionNode('control',{value:'—',meta:'',kind:'muted'});

    if(canMission&&missionR?.ok){const mm=(missionR.data?.missions||[])[0];setMissionNode('mission',{value:mm?('#'+mm.id+' '+String(mm.name||'').slice(0,16)):'НЕТ АКТИВНОЙ',meta:mm?(mm.mission_type+' · до '+fmtClock(Number(mm.start_at)+Number(mm.duration_sec||0))):'единый workflow',kind:mm?'ok':'muted',href:'/missions'});}else setMissionNode('mission',{value:'—',meta:'',kind:'muted'});

    if(canTracking&&trackR?.ok){const sess=trackR.data?.session;setMissionNode('tracking',{value:sess?targetLabel(sess):'НЕ АКТИВЕН',meta:sess?('до '+fmtClock(Number(sess.started_at)+Number(sess.duration_sec||0))):'нет текущей цели',kind:sess?'ok':'muted',href:'/observe'});}else setMissionNode('tracking',{value:'—',meta:'',kind:'muted'});

    if(canSchedule&&schedR?.ok){const tasks=(schedR.data?.tasks||[]).filter(t=>t.status==='planned').sort((a,b)=>a.start_at-b.start_at),t=tasks[0];setMissionNode('next',{value:t?taskLabel(t):'НЕТ ЗАДАЧ',meta:t?(fmtCountdown(t.start_at)+' · '+fmtClock(t.start_at)):'расписание свободно',kind:t&&Number(t.start_at)-now<600?'warn':'muted',href:'/schedule',title:t?taskLabel(t)+' — '+new Date(Number(t.start_at)*1000).toLocaleString('ru-RU'):'Нет запланированных задач'});}else setMissionNode('next',{value:'—',meta:'',kind:'muted'});

    if(canAntenna&&alertR?.ok){missionActiveAlerts=alertR.data?.active||[];missionSnapshot.alerts=missionActiveAlerts;updateAlertButton(missionActiveAlerts);if(missionDrawerOpen){const activeTab=document.querySelector('[data-alert-tab="active"].active');if(activeTab)renderAlertDrawer('active');}}
    else{missionActiveAlerts=[];missionSnapshot.alerts=[];updateAlertButton([]);}
    publishMissionSnapshot();
  }
  function formatUptime(sec){sec=Number(sec)||0;if(sec<60)return sec+'с';if(sec<3600)return Math.floor(sec/60)+'м';if(sec<86400)return Math.floor(sec/3600)+'ч';return Math.floor(sec/86400)+'д';}
  function updateAlertButton(active){const b=document.getElementById('missionAlertsBtn'),c=document.getElementById('missionAlertCount');if(!b||!c)return;const critical=active.some(a=>a.level==='critical'),warning=active.some(a=>a.level==='warning');c.textContent=String(active.length);b.className='mission-alert-btn '+(critical?'bad':warning?'warn':active.length?'info':'ok');b.title=active.length?active.length+' активных тревог':'Активных тревог нет';document.body.classList.toggle('mission-critical',critical);}

  window.ACSShell19={render,getMissionSnapshot:()=>({...missionSnapshot}),openOperatorCenter:()=>toggleOperatorDrawer(true),openAlerts:()=>toggleAlertDrawer(true),refreshMission:pollMissionControl,refreshNotices};
  async function bootShell(){
    if(!window.ACS||!document.querySelector('.shell'))return;
    let u=ACS.getUser&&ACS.getUser();
    if(!u&&typeof ACS.loadCurrentUser==='function'){
      try{u=await ACS.loadCurrentUser();}catch(_){return;}
    }
    if(u)render();
  }
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',()=>{void bootShell();});
  else setTimeout(()=>{void bootShell();},0);
})();


// ── MISSION2 / ACS 1.7.7.1 ───────────────────────────────
(function(){
  'use strict';
  const LS={fav:'acs.convenience.favorites',recent:'acs.convenience.recent',notify:'acs.convenience.notifications',full:'acs.convenience.fullscreen',prefix:'acs.convenience.persist.'};
  const pageKey=()=>document.body?.dataset?.acsActive||location.pathname.replace(/^\//,'')||'dashboard';
  const safeJson=(s,f)=>{try{return JSON.parse(s)}catch(_){return f}};
  const readList=k=>{try{return safeJson(localStorage.getItem(k)||'[]',[])}catch(_){return []}};
  const writeList=(k,v)=>{try{localStorage.setItem(k,JSON.stringify(v))}catch(_){}};
  const esc=s=>window.ACS?.escapeHtml?ACS.escapeHtml(String(s??'')):String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const navMeta=()=>[...document.querySelectorAll('#acsShellNav a.nav-item')].map(a=>({key:(a.getAttribute('href')||'').replace(/^\//,''),label:a.dataset.commandLabel||a.textContent.trim(),href:a.getAttribute('href')})).filter(x=>x.key);
  function rememberRecent(){const k=pageKey();if(!k)return;let r=readList(LS.recent).filter(x=>x!==k);r.unshift(k);writeList(LS.recent,r.slice(0,5));}
  function navLink(item,active){return '<a class="nav-item convenience-short '+(item.key===active?'active':'')+'" href="'+esc(item.href)+'"><span class="nav-icon">•</span><span class="nav-label">'+esc(item.label)+'</span></a>'; }
  function enhanceNav(){
    const nav=document.getElementById('acsShellNav');if(!nav)return;
    nav.querySelectorAll('.convenience-group').forEach(x=>x.remove());nav.querySelectorAll('.nav-favorite').forEach(x=>x.remove());
    const items=navMeta(),by=Object.fromEntries(items.map(x=>[x.key,x])),active=pageKey();
    const fav=readList(LS.fav).filter(k=>by[k]);
    const blocks=[];
    if(fav.length)blocks.push('<div class="nav-group convenience-group"><div class="nav-group-title">Избранное</div><div class="nav-group-items">'+fav.map(k=>navLink(by[k],active)).join('')+'</div></div>');
    if(blocks.length)nav.insertAdjacentHTML('afterbegin',blocks.join(''));
    [...nav.querySelectorAll('a.nav-item:not(.convenience-short)')].forEach(a=>{
      const key=(a.getAttribute('href')||'').replace(/^\//,'');if(!key)return;
      const star=document.createElement('button');star.type='button';star.className='nav-favorite '+(fav.includes(key)?'on':'');star.title=fav.includes(key)?'Убрать из избранного':'Добавить в избранное';star.setAttribute('aria-label',star.title);star.textContent=fav.includes(key)?'★':'☆';
      const wrapper=a.parentElement&&a.parentElement.classList.contains('nav-line')?a.parentElement:document.createElement('div');if(!wrapper.classList.contains('nav-line')){wrapper.className='nav-line';a.parentNode.insertBefore(wrapper,a);wrapper.appendChild(a);}wrapper.appendChild(star);
      star.onclick=()=>{let list=readList(LS.fav).filter(x=>x!==key);if(!star.classList.contains('on'))list.unshift(key);writeList(LS.fav,list.slice(0,10));enhanceNav();};
    });
  }
  async function safeApi(path){try{return{ok:true,data:await ACS.api(path,{timeoutMs:10000})}}catch(e){return{ok:false,error:e}}}
  function fmtBytes(n){n=Number(n);if(!Number.isFinite(n))return '—';const u=['B','KB','MB','GB','TB'];let i=0;while(n>=1024&&i<u.length-1){n/=1024;i++}return (i? n.toFixed(n>=10?1:2):Math.round(n))+' '+u[i];}
  async function collectPreflight(){
    const snap=window.ACSShell19?.getMissionSnapshot?.()||{};const now=Math.floor(Date.now()/1000);
    const jobs=[safeApi('/api/v1/bookings/current')];
    jobs.push(ACS.hasPermission?.('sdr.archive.view')?safeApi('/api/v1/sdr/storage/status'):Promise.resolve(null));
    const [bookingR,storageR]=await Promise.all(jobs);const a=snap.antenna||{},st=a.state||{},alerts=snap.alerts||[],age=a.state_updated_at?now-Number(a.state_updated_at):null;
    const storage=storageR?.ok?storageR.data?.storage:null;const booking=bookingR?.ok?bookingR.data:null;
    const checks=[];const add=(key,label,status,detail,href)=>checks.push({key,label,status,detail,href});
    add('vps','VPS',snap.vpsOk&&snap.vps?.production?.ready!==false?'ok':'bad',snap.vpsOk?'Сервер отвечает':'Нет связи с VPS','/webadmin');
    add('hub','HUB',snap.antennaOk&&a.online?'ok':'bad',a.online?'HUB online':'HUB offline',ACS.hasPermission?.('devices.manage')?'/devices':'/dashboard');
    add('telemetry','Телеметрия',age!==null&&age<=12?'ok':age!==null&&age<=30?'warn':'bad',age===null?'Нет отметки времени':age+' с назад','/dashboard');
    add('mover','Mover',st.mover_connected?'ok':'bad',st.mover_connected?'Подключён':'Не отвечает','/pun9');
    add('rx','RX',st.rx_connected?'ok':'bad',st.rx_connected?'Подключён':'Не отвечает',ACS.hasPermission?.('sdr.archive.view')?'/sdr-archive':'/dashboard');
    const sys=String(a.system_state||'UNKNOWN'),sysBad=['EMERGENCY','FAULT','LIMIT_FAULT','FROZEN'].includes(sys);add('system','Состояние',sysBad?'bad':sys==='OPERATIONAL'?'ok':'warn',sys,'/dashboard');
    const crit=alerts.filter(x=>x.level==='critical');add('alerts','Критические тревоги',crit.length?'bad':'ok',crit.length?crit.length+' активных':'Нет активных критических тревог','#alerts');
    if(bookingR?.ok){const h=booking?.holder;add('booking','Бронь',h?(booking.is_mine?'ok':'warn'):'info',h?(booking.is_mine?'Активная бронь ваша':'Занято: '+(h.owner?.username||h.user_id||'другой пользователь')):'Активной брони нет','/bookings');}
    else add('booking','Бронь','warn','Статус брони недоступен','/bookings');
    if(ACS.hasPermission?.('sdr.archive.view')){const used=Number(storage?.used_percent);const status=!storage?'warn':used>=95?'bad':used>=85?'warn':'ok';add('storage','Хранилище SDR',status,storage?(used+'% занято · свободно '+fmtBytes(storage.free_bytes)):'RX ещё не передал статус','/sdr-archive');}
    const planned=(snap.schedule?.tasks||[]).filter(x=>x.status==='planned').sort((x,y)=>x.start_at-y.start_at)[0];if(planned)add('schedule','Следующая задача','info',new Date(Number(planned.start_at)*1000).toLocaleString('ru-RU'),' /schedule'.trim());
    const hard=checks.filter(x=>x.status==='bad').length,warn=checks.filter(x=>x.status==='warn').length;return{at:Date.now(),checks,hard,warn,ready:hard===0,booking,storage,snapshot:snap};
  }
  function ensureConvenienceDrawer(){
    if(document.getElementById('convenienceDrawer'))return;
    const back=document.createElement('div');back.id='convenienceBackdrop';back.className='mission-alert-backdrop convenience-backdrop';document.body.appendChild(back);
    const d=document.createElement('aside');d.id='convenienceDrawer';d.className='mission-alert-drawer convenience-drawer';d.innerHTML='<div class="mission-drawer-head"><div><div class="mission-drawer-kicker">ACS / MISSION2</div><h2 id="convenienceTitle">Проверка готовности</h2></div><button type="button" id="convenienceClose" class="mission-drawer-close">×</button></div><div id="convenienceBody" class="convenience-body"></div>';document.body.appendChild(d);
    const close=()=>document.body.classList.remove('convenience-open');d.querySelector('#convenienceClose').onclick=close;back.onclick=close;
  }
  function openConvenience(title,html){ensureConvenienceDrawer();document.getElementById('convenienceTitle').textContent=title;document.getElementById('convenienceBody').innerHTML=html;document.body.classList.add('convenience-open');}
  async function showPreflight(){openConvenience('Preflight','<div class="convenience-loading">Проверяю станцию…</div>');const p=await collectPreflight();const rows=p.checks.map(c=>'<a class="preflight-row '+c.status+'" '+(c.href&&c.href!=='#alerts'?'href="'+esc(c.href)+'"':'')+'><span class="preflight-dot"></span><div><b>'+esc(c.label)+'</b><small>'+esc(c.detail)+'</small></div><strong>'+({ok:'OK',bad:'BLOCK',warn:'CHECK',info:'INFO'}[c.status]||c.status)+'</strong></a>').join('');document.getElementById('convenienceBody').innerHTML='<div class="preflight-summary '+(p.ready?'ok':'bad')+'"><b>'+(p.ready?'ГОТОВО К РАБОТЕ':'ЕСТЬ БЛОКИРУЮЩИЕ ПРОБЛЕМЫ')+'</b><span>'+p.hard+' крит. · '+p.warn+' требуют внимания</span></div><div class="preflight-list">'+rows+'</div><div class="convenience-actions"><button type="button" id="copyDiagFromPreflight">Скопировать диагностику</button><button type="button" id="rerunPreflight">Проверить снова</button></div>';document.getElementById('rerunPreflight').onclick=showPreflight;document.getElementById('copyDiagFromPreflight').onclick=copyDiagnostics;}
  function diagnosticText(p){const s=p.snapshot||{},a=s.antenna||{},st=a.state||{},u=ACS.getUser?.()||{};return ['ACS diagnostic snapshot','Version: '+(s.vps?.version||ACS.VERSION||'?'),'Time: '+new Date().toISOString(),'User: '+(u.username||'?')+' / '+(u.preset||u.role||'?'),'VPS: '+(s.vpsOk?'online':'offline'),'HUB: '+(a.online?'online':'offline'),'System: '+(a.system_state||'UNKNOWN'),'Mover: '+(st.mover_connected?'online':'offline'),'RX: '+(st.rx_connected?'online':'offline'),'AZ: '+(st.az??'—'),'EL: '+(st.el??'—'),'Control: '+(s.control?.controller?.username||(s.control?.is_mine?'mine':'free')),'Tracking: '+(s.tracking?.session?.target_name||s.tracking?.session?.target||'none'),'Alerts: '+(s.alerts||[]).length,'Preflight: '+(p.ready?'READY':'BLOCKED')+' / '+p.hard+' critical / '+p.warn+' warning','Storage: '+(p.storage?(p.storage.used_percent+'% used, '+fmtBytes(p.storage.free_bytes)+' free'):'n/a'),'Booking: '+(p.booking?.holder?(p.booking.is_mine?'mine':(p.booking.holder.owner?.username||'other')):'none'),'Checks:'].concat(p.checks.map(c=>' - ['+c.status.toUpperCase()+'] '+c.label+': '+c.detail)).join('\n');}
  async function copyDiagnostics(){const p=await collectPreflight(),text=diagnosticText(p);try{await navigator.clipboard.writeText(text);ACS.toast?.('Диагностика скопирована','ok',2500)}catch(_){openConvenience('Диагностика','<textarea class="diagnostic-text" readonly>'+esc(text)+'</textarea>');}}
  function notificationButtonText(){return ('Notification'in window)&&localStorage.getItem(LS.notify)==='1'&&Notification.permission==='granted'?'Уведомления: ВКЛ':'Включить уведомления';}
  async function toggleNotifications(btn){if(!('Notification'in window)){ACS.toast?.('Browser notifications не поддерживаются','err');return}if(localStorage.getItem(LS.notify)==='1'){localStorage.setItem(LS.notify,'0');btn.textContent='Включить уведомления';ACS.toast?.('Уведомления выключены');return}const perm=await Notification.requestPermission();if(perm==='granted'){localStorage.setItem(LS.notify,'1');btn.textContent='Уведомления: ВКЛ';new Notification('ACS',{body:'Уведомления станции включены'});}else ACS.toast?.('Браузер не разрешил уведомления','err');}
  let lastNotify={alerts:new Set(),hub:null,mover:null,rx:null,track:null,nextWarn:null};
  function notify(title,body,tag){if(localStorage.getItem(LS.notify)!=='1'||!('Notification'in window)||Notification.permission!=='granted'||document.visibilityState==='visible')return;try{new Notification(title,{body,tag})}catch(_){}}
  function onMission(ev){const s=ev.detail||{},a=s.antenna||{},st=a.state||{};
    for(const al of (s.alerts||[])){const id=String(al.id||al.source+'|'+al.ts+'|'+al.message);if(al.level==='critical'&&!lastNotify.alerts.has(id)){lastNotify.alerts.add(id);notify('ACS: критическая тревога',al.message||al.source||'Требуется внимание','acs-alert-'+id);}}
    [['hub',a.online],['mover',st.mover_connected],['rx',st.rx_connected]].forEach(([k,v])=>{if(lastNotify[k]===true&&v===false)notify('ACS: потеря связи',k.toUpperCase()+' перешёл OFFLINE','acs-'+k+'-offline');lastNotify[k]=v;});
    const tr=s.tracking?.session?.id||null;if(lastNotify.track&&lastNotify.track!==tr)notify('ACS: tracking завершён','Текущая сессия сопровождения завершилась','acs-track-end');lastNotify.track=tr;
    const next=(s.schedule?.tasks||[]).filter(x=>x.status==='planned').sort((x,y)=>x.start_at-y.start_at)[0];if(next){const d=Number(next.start_at)-Math.floor(Date.now()/1000),id=String(next.id||next.start_at);if(d>0&&d<=300&&lastNotify.nextWarn!==id){lastNotify.nextWarn=id;notify('ACS: наблюдение через 5 минут',next.name||next.task_type||'Запланированная задача','acs-next-'+id);}}
    setTimeout(decorateQuickActions,0);
  }
  function decorateOperator(){const scroll=document.querySelector('#operatorCenterDrawer .operator-center-scroll');if(!scroll||document.getElementById('convenienceTools'))return;const sec=document.createElement('section');sec.id='convenienceTools';sec.className='operator-section';sec.innerHTML='<div class="operator-section-head"><h3>Подготовка и сервис</h3><span class="operator-safety-note">без команд движения</span></div><div class="operator-quick-actions"><button type="button" class="operator-action secondary" id="runPreflight">Preflight</button><button type="button" class="operator-action secondary" id="copyDiagnostics">Скопировать диагностику</button><button type="button" class="operator-action secondary" id="toggleNotifications">'+esc(notificationButtonText())+'</button><button type="button" class="operator-action secondary" id="toggleFullscreen">ЦУП fullscreen</button></div><div id="actionAvailability" class="action-availability"></div>';scroll.appendChild(sec);document.getElementById('runPreflight').onclick=showPreflight;document.getElementById('copyDiagnostics').onclick=copyDiagnostics;document.getElementById('toggleNotifications').onclick=e=>toggleNotifications(e.currentTarget);document.getElementById('toggleFullscreen').onclick=()=>{if(!document.fullscreenElement)document.documentElement.requestFullscreen?.();else document.exitFullscreen?.();};decorateQuickActions();}
  function decorateQuickActions(){const host=document.getElementById('operatorQuickActions'),info=document.getElementById('actionAvailability');if(!host||!info)return;const s=window.ACSShell19?.getMissionSnapshot?.()||{},a=s.antenna||{},st=a.state||{},reasons=[];const critical=(s.alerts||[]).some(x=>x.level==='critical');if(!a.online)reasons.push('Движение: HUB offline');if(!st.mover_connected)reasons.push('Движение: Mover offline');if(critical)reasons.push('Park/движение: заблокировано критической тревогой');if(s.control?.controller&&!s.control?.is_mine)reasons.push('Ручное управление: занято '+(s.control.controller.username||'другим оператором'));if(['EMERGENCY','FAULT','LIMIT_FAULT','FROZEN'].includes(String(a.system_state||'')))reasons.push('Система: '+a.system_state);info.innerHTML=reasons.length?'<b>Почему действие может быть недоступно</b>'+reasons.map(x=>'<span>'+esc(x)+'</span>').join(''):'<span class="availability-ok">Явных UI-блокировок не обнаружено. Финальную проверку всегда выполняет backend.</span>';const park=host.querySelector('[data-operator-action="park"]');if(park&&critical){park.disabled=true;park.title='Недоступно: активна критическая тревога';}}
  const persistMap={'/logs':['#fLevel','#fCategory','#fDevice','#aAction','#autoHub']};
  function installPersistence(){const sels=persistMap[location.pathname];if(!sels)return;setTimeout(()=>{sels.forEach(sel=>{const el=document.querySelector(sel);if(!el)return;const key=LS.prefix+location.pathname+'.'+(el.id||sel);let stored=null;try{stored=localStorage.getItem(key)}catch(_){}if(stored!==null&&!new URLSearchParams(location.search).toString()){if(el.type==='checkbox')el.checked=stored==='1';else if([...el.options||[]].some(o=>o.value===stored)||!el.options)el.value=stored;el.dispatchEvent(new Event('change',{bubbles:true}));}el.addEventListener('change',()=>{try{localStorage.setItem(key,el.type==='checkbox'?(el.checked?'1':'0'):el.value)}catch(_){}});});},500);}
  function boot(){if(!window.ACSShell19||!window.ACS||!document.querySelector('.shell'))return;const old=ACSShell19.render;if(!old.__convenienceWrapped){const wrapped=function(opts){const r=old(opts);setTimeout(()=>{enhanceNav();decorateOperator();},0);return r};wrapped.__convenienceWrapped=true;ACSShell19.render=wrapped;}enhanceNav();decorateOperator();installPersistence();ensureConvenienceDrawer();window.addEventListener('acs:mission-update',onMission);}
  document.addEventListener('DOMContentLoaded',()=>setTimeout(boot,120));
  window.ACSConvenience1={runPreflight:collectPreflight,showPreflight,copyDiagnostics};
})();


// ── MINICAM1 B175 · global pinned camera ───────────────────
// A single NVR channel can be pinned like a YouTube mini-player. The selection
// is stored per ACS user and restored by shell19 on every authenticated page.
// Full-page navigation recreates the <img> stream, while the stable view_id +
// slot=mini lets the backend replace the old tunnel cleanly.
(function(){
  'use strict';

  const STATE_PREFIX='acs.camera.mini.v1.';
  const VIEW_ID_KEY='acs.cameras.viewId';
  let meta=null;
  let loadingMeta=null;
  let currentState=null;

  function esc(v){
    return window.ACS?.escapeHtml
      ? ACS.escapeHtml(String(v??''))
      : String(v??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  }

  function userIdentity(){
    const u=window.ACS?.getUser?.();
    return String(u?.id??u?.username??'anon');
  }

  function storageKey(){
    return STATE_PREFIX+userIdentity();
  }

  function readState(){
    try{
      const raw=JSON.parse(localStorage.getItem(storageKey())||'null');
      const channel=Number(raw?.channel);
      if(!raw?.enabled||!Number.isInteger(channel)||channel<1) return {enabled:false};
      return {
        enabled:true,
        channel,
        label:String(raw?.label||('Канал '+channel)),
        collapsed:!!raw?.collapsed,
      };
    }catch(_){
      return {enabled:false};
    }
  }

  function writeState(state){
    currentState=state;
    try{
      if(state?.enabled) localStorage.setItem(storageKey(),JSON.stringify(state));
      else localStorage.removeItem(storageKey());
    }catch(_){}
    try{
      window.dispatchEvent(new CustomEvent('acs:mini-camera-change',{detail:{...(state||{enabled:false})}}));
    }catch(_){}
  }

  function viewId(){
    let value='';
    try{value=sessionStorage.getItem(VIEW_ID_KEY)||'';}catch(_){}
    if(!/^[a-zA-Z0-9_-]{8,80}$/.test(value)){
      value=(globalThis.crypto?.randomUUID?.()||('view-'+Date.now()+'-'+Math.random().toString(36).slice(2))).replace(/[^a-zA-Z0-9_-]/g,'');
      try{sessionStorage.setItem(VIEW_ID_KEY,value);}catch(_){}
    }
    return value;
  }

  function channelInfo(channel){
    return (meta?.channels||[]).find(x=>Number(x.id)===Number(channel))||null;
  }

  function channelLabel(channel){
    return channelInfo(channel)?.label||currentState?.label||('Канал '+channel);
  }

  function streamUrl(channel){
    const q=new URLSearchParams({
      profile:'sub',
      view_id:viewId(),
      slot:'mini',
      _:String(Date.now()),
    });
    return '/api/cameras/nvr/'+encodeURIComponent(channel)+'/stream?'+q.toString();
  }

  async function loadMeta(force=false){
    if(meta&&!force) return meta;
    if(loadingMeta&&!force) return loadingMeta;
    loadingMeta=(async()=>{
      const data=await ACS.api('/api/cameras/nvr',{timeoutMs:8000});
      meta=data||{};
      return meta;
    })();
    try{return await loadingMeta;}
    finally{loadingMeta=null;}
  }

  function removeHost(){
    document.getElementById('acsMiniCamera')?.remove();
  }

  function updateHeader(host,state){
    const title=host.querySelector('[data-mini-title]');
    const hub=host.querySelector('[data-mini-hub]');
    if(title) title.textContent=channelLabel(state.channel);
    if(hub) hub.textContent=meta?.hub_online?'HUB онлайн':'HUB недоступен';
    const select=host.querySelector('[data-mini-channel]');
    if(select&&meta?.channels){
      select.innerHTML=meta.channels.map(ch=>
        '<option value="'+esc(ch.id)+'" '+(Number(ch.id)===Number(state.channel)?'selected':'')+'>'+esc(ch.label)+'</option>'
      ).join('');
    }
    host.classList.toggle('collapsed',!!state.collapsed);
    const collapse=host.querySelector('[data-mini-collapse]');
    if(collapse){
      collapse.textContent=state.collapsed?'▢':'—';
      collapse.title=state.collapsed?'Развернуть мини-камеру':'Свернуть мини-камеру';
    }
  }

  function setStream(host,state,force=false){
    const img=host.querySelector('[data-mini-image]');
    const status=host.querySelector('[data-mini-status]');
    if(!img) return;
    if(document.hidden&&!force){
      img.removeAttribute('src');
      if(status){status.textContent='Пауза: вкладка неактивна';status.classList.add('show');}
      return;
    }
    if(status){status.textContent='Подключение…';status.classList.add('show');}
    const src=streamUrl(state.channel);
    img.onload=()=>{
      host.classList.add('live');
      host.classList.remove('error');
      if(status){status.textContent='';status.classList.remove('show');}
    };
    img.onerror=()=>{
      host.classList.remove('live');
      host.classList.add('error');
      if(status){status.textContent='Поток недоступен · нажмите ↻';status.classList.add('show');}
    };
    img.src=src;
  }

  function ensureHost(){
    let host=document.getElementById('acsMiniCamera');
    if(host) return host;
    host=document.createElement('section');
    host.id='acsMiniCamera';
    host.className='acs-mini-camera';
    host.setAttribute('aria-label','Закреплённая камера');
    host.innerHTML=
      '<div class="acs-mini-camera-head">'+
        '<div class="acs-mini-camera-title"><span class="acs-mini-live-dot"></span><div><b data-mini-title>Камера</b><small data-mini-hub>HUB</small></div></div>'+
        '<div class="acs-mini-camera-actions">'+
          '<button type="button" data-mini-reload title="Перезапустить поток">↻</button>'+
          '<button type="button" data-mini-collapse title="Свернуть мини-камеру">—</button>'+
          '<a href="/cameras" title="Открыть раздел камер">↗</a>'+
          '<button type="button" data-mini-close title="Открепить камеру">×</button>'+
        '</div>'+
      '</div>'+
      '<div class="acs-mini-camera-body">'+
        '<img data-mini-image alt="Закреплённая камера"/>'+
        '<div class="acs-mini-camera-status show" data-mini-status>Подключение…</div>'+
      '</div>'+
      '<div class="acs-mini-camera-foot">'+
        '<select data-mini-channel aria-label="Канал закреплённой камеры"></select>'+
        '<span>SUB · закреплено между страницами</span>'+
      '</div>';
    document.body.appendChild(host);

    host.querySelector('[data-mini-close]').onclick=()=>unpin();
    host.querySelector('[data-mini-reload]').onclick=()=>{
      const state=readState();
      if(state.enabled) setStream(host,state,true);
    };
    host.querySelector('[data-mini-collapse]').onclick=()=>{
      const state=readState();
      if(!state.enabled) return;
      state.collapsed=!state.collapsed;
      writeState(state);
      updateHeader(host,state);
      if(!state.collapsed) setStream(host,state,true);
      else host.querySelector('[data-mini-image]')?.removeAttribute('src');
    };
    host.querySelector('[data-mini-channel]').onchange=e=>{
      const state=readState();
      if(!state.enabled) return;
      const channel=Number(e.currentTarget.value);
      if(!Number.isInteger(channel)) return;
      state.channel=channel;
      state.label=channelLabel(channel);
      writeState(state);
      updateHeader(host,state);
      if(!state.collapsed) setStream(host,state,true);
    };
    return host;
  }

  async function render(forceMeta=false){
    const state=readState();
    currentState=state;
    if(!state.enabled){
      removeHost();
      return;
    }
    if(!window.ACS?.canViewCameras?.()){
      removeHost();
      return;
    }
    try{
      await loadMeta(forceMeta);
    }catch(_){
      // Keep the player shell visible with the saved label; stream may still
      // recover independently if metadata was temporarily unavailable.
    }
    if(!window.ACS?.canViewCameras?.()){
      removeHost();
      return;
    }
    const valid=(meta?.channels||[]).some(x=>Number(x.id)===Number(state.channel));
    if(meta?.channels?.length&&!valid){
      state.channel=Number(meta.channels[0].id);
      state.label=String(meta.channels[0].label||('Канал '+state.channel));
      writeState(state);
    }
    const host=ensureHost();
    updateHeader(host,state);
    if(!state.collapsed) setStream(host,state,true);
  }

  async function pin(channel,label=''){
    if(!window.ACS?.canViewCameras?.()) throw new Error('forbidden');
    channel=Number(channel);
    if(!Number.isInteger(channel)||channel<1) throw new Error('camera_channel_invalid');
    const state={
      enabled:true,
      channel,
      label:String(label||('Канал '+channel)),
      collapsed:false,
    };
    writeState(state);
    await render(true);
    return state;
  }

  function unpin(){
    writeState({enabled:false});
    removeHost();
  }

  async function boot(){
    if(!window.ACS||!document.querySelector('.shell')) return;
    let user=ACS.getUser?.();
    if(!user&&typeof ACS.loadCurrentUser==='function'){
      try{user=await ACS.loadCurrentUser();}catch(_){return;}
    }
    if(!user||!ACS.canViewCameras?.()) return;
    if(readState().enabled) await render(false);
  }

  document.addEventListener('visibilitychange',()=>{
    const host=document.getElementById('acsMiniCamera');
    if(!window.ACS?.canViewCameras?.()) return removeHost();
    const state=readState();
    if(!host||!state.enabled||state.collapsed) return;
    if(document.hidden){
      host.querySelector('[data-mini-image]')?.removeAttribute('src');
      const status=host.querySelector('[data-mini-status]');
      if(status){status.textContent='Пауза: вкладка неактивна';status.classList.add('show');}
    }else{
      setStream(host,state,true);
    }
  });

  window.addEventListener('storage',e=>{
    if(e.key===storageKey()) void render(true);
  });

  window.ACSMiniCamera1={
    pin,
    unpin,
    render:()=>render(true),
    getState:()=>({...readState()}),
  };

  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',()=>setTimeout(()=>{void boot();},180));
  else setTimeout(()=>{void boot();},180);
})();

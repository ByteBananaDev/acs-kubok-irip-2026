'use strict';

const healthText=(id,value)=>{const el=document.getElementById(id);if(el)el.textContent=typeof value==='string'?value:JSON.stringify(value,null,2);};
const esc=(v)=>String(v??'—').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmtBytes=(n)=>{
  const x=Number(n); if(!Number.isFinite(x)||x<0)return '—';
  const u=['Б','КБ','МБ','ГБ','ТБ','ПБ'];let v=x,i=0;
  while(v>=1000&&i<u.length-1){v/=1000;i++;}
  return (i? v.toFixed(v>=100?0:v>=10?1:2):String(Math.round(v)))+' '+u[i];
};
const fmtAge=(n)=>{const x=Number(n);if(!Number.isFinite(x))return '—';if(x<60)return x+' с';if(x<3600)return Math.floor(x/60)+' мин';return Math.floor(x/3600)+' ч';};
const pill=(text,kind='')=>'<span class="hw-pill '+kind+'">'+esc(text)+'</span>';
const statusKind=(s)=>String(s||'').toLowerCase()==='ok'?'ok':String(s||'').toLowerCase()==='warning'?'warn':'bad';

function ramText(resources){
  const total=Number(resources?.memory_total_mb);const avail=Number(resources?.memory_available_mb);
  if(!Number.isFinite(total))return 'RAM —';
  if(Number.isFinite(avail))return 'RAM '+Math.max(0,total-avail)+' / '+total+' МБ';
  return 'RAM '+total+' МБ';
}

function modelMatch(a,b){
  const x=String(a||'').toLowerCase().replace(/\s+/g,' ').trim();
  const y=String(b||'').toLowerCase().replace(/\s+/g,' ').trim();
  if(!x||!y)return false;
  return x.includes(y)||y.includes(x)||x.split(' ').some(t=>t.length>=8&&y.includes(t));
}

function ancestry(blocks,kname){
  const byName=new Map((blocks||[]).map(x=>[String(x.kname||x.name||''),x]));
  const out=[];let cur=byName.get(String(kname||''));
  const seen=new Set();
  while(cur&&!seen.has(cur)){
    seen.add(cur);out.push(cur);
    cur=cur.pkname?byName.get(String(cur.pkname)):null;
  }
  return out;
}

function diskRoleMap(storage){
  const blocks=storage?.block_devices||[];const mounts=storage?.mounts||[];
  const roles=new Map();
  const add=(name,label)=>{if(!name)return;const s=roles.get(name)||new Set();s.add(label);roles.set(name,s);};
  for(const m of mounts){
    const chain=ancestry(blocks,m.kname||m.name);
    const disk=chain.find(x=>x.type==='disk');
    if(!disk)continue;
    const mp=String(m.mountpoint||'');
    if(mp==='/')add(disk.kname||disk.name,'SYSTEM');
    else if(mp==='/data/acs-hub')add(disk.kname||disk.name,'ACS-DATA');
    else if(mp.includes('/vm'))add(disk.kname||disk.name,'VM');
    else if(mp.startsWith('/data/'))add(disk.kname||disk.name,'DATA');
  }
  return roles;
}

function physicalDisks(storage){
  const smart=storage?.smart?.devices||[];
  const raidControllers=storage?.raid?.controllers||[];
  const raidPhysical=raidControllers.flatMap(c=>c.physical_drives||[]);
  const blocks=(storage?.block_devices||[]).filter(x=>x.type==='disk');
  const roles=diskRoleMap(storage);
  if(raidPhysical.length){
    return raidPhysical.map(r=>{
      const sm=smart.find(x=>modelMatch(x.model,r.model));
      const block=blocks.find(x=>modelMatch(x.model,r.model)||String(x.serial||'')===String(sm?.serial||''));
      let role='DATA';
      if(block){
        const rr=roles.get(block.kname||block.name);
        if(rr?.size)role=[...rr].join(' / ');
      }else if(String(r.disk_group||'')!=='-'&&String(r.disk_group||'')){
        role='RAID'+r.disk_group;
        if((storage?.mounts||[]).some(m=>String(m.mountpoint||'')==='/'))role+=' / SYSTEM';
      }else if(String(r.state||'')==='JBOD'){
        role='JBOD';
      }
      const smartState=sm?.smart_passed===false?'FAULT':sm?.smart_passed===true?'OK':'N/A';
      const raidState=String(r.state||'—');
      const bad=sm?.smart_passed===false||!['Onln','JBOD','UGood'].includes(raidState);
      const warn=!bad&&(Number(sm?.reallocated_sectors||0)>0||Number(sm?.temperature_c||0)>=55);
      return {
        model:r.model||sm?.model||block?.model,serial:sm?.serial||block?.serial||'—',
        wwn:sm?.wwn||block?.wwn||'—',device:block?.path||sm?.device||'—',
        size:r.size||fmtBytes(sm?.capacity_bytes||block?.size),role,
        raid:raidState,smart:smartState,temp:sm?.temperature_c,
        power:sm?.power_on_hours,reallocated:sm?.reallocated_sectors,pending:sm?.pending_sectors,
        uncorrectable:sm?.offline_uncorrectable,media:r.media||'—',interface:r.interface||'—',
        did:r.did||'—',sector:r.sector_size||'—',
        status:bad?'bad':warn?'warn':'ok',slot:r.eid_slot||'—'
      };
    });
  }
  return blocks.map(b=>{
    const sm=smart.find(x=>String(x.serial||'')===String(b.serial||'')||modelMatch(x.model,b.model));
    const rr=roles.get(b.kname||b.name);
    const bad=sm?.smart_passed===false;
    const warn=!bad&&(Number(sm?.reallocated_sectors||0)>0||Number(sm?.temperature_c||0)>=55);
    return {
      model:b.model||sm?.model,serial:b.serial||sm?.serial||'—',wwn:b.wwn||sm?.wwn||'—',
      device:b.path||sm?.device||'—',size:fmtBytes(b.size||sm?.capacity_bytes),
      role:rr?.size?[...rr].join(' / '):'DISK',raid:'—',
      smart:sm?.smart_passed===false?'FAULT':sm?.smart_passed===true?'OK':'N/A',
      temp:sm?.temperature_c,power:sm?.power_on_hours,reallocated:sm?.reallocated_sectors,pending:sm?.pending_sectors,
      uncorrectable:sm?.offline_uncorrectable,media:Number(b.rotational)===0?'SSD':Number(b.rotational)===1?'HDD':'—',
      interface:'—',did:'—',sector:'—',status:bad?'bad':warn?'warn':'ok',slot:'—'
    };
  });
}

function diskTable(storage){
  const rows=physicalDisks(storage);
  if(!rows.length)return '<div class="hw-empty">Физические диски не обнаружены или узел ещё не прислал инвентарь.</div>';
  return '<div class="hw-table-wrap"><table class="hw-table"><thead><tr>'+
    '<th>Роль</th><th>Слот/DID</th><th>Модель</th><th>Serial</th><th>WWN</th><th>Устройство</th><th>Размер</th><th>Тип</th><th>Интерфейс</th><th>RAID/JBOD</th><th>SMART</th><th>Темп.</th><th>Realloc/Pending/Uncorr.</th><th>Наработка</th>'+
    '</tr></thead><tbody>'+rows.map(d=>'<tr>'+
      '<td>'+pill(d.role,d.status)+'</td><td class="hw-mono">'+esc(d.slot)+' / '+esc(d.did)+'</td><td>'+esc(d.model)+'</td><td class="hw-mono">'+esc(d.serial)+'</td>'+
      '<td class="hw-mono">'+esc(d.wwn)+'</td><td class="hw-mono">'+esc(d.device)+'</td><td>'+esc(d.size)+'</td><td>'+esc(d.media)+'</td><td>'+esc(d.interface)+'</td>'+
      '<td>'+esc(d.raid)+'</td><td>'+pill(d.smart,d.smart==='FAULT'?'bad':d.smart==='OK'?'ok':'')+'</td>'+
      '<td>'+(d.temp==null?'—':esc(d.temp)+' °C')+'</td><td>'+esc(Number(d.reallocated||0)+' / '+Number(d.pending||0)+' / '+Number(d.uncorrectable||0))+'</td>'+
      '<td>'+(d.power==null?'—':esc(d.power)+' ч')+'</td></tr>').join('')+
    '</tbody></table></div>';
}

function filesystemTable(storage){
  const rows=storage?.mounts||[];
  if(!rows.length)return '<div class="hw-empty">Нет данных о файловых системах.</div>';
  const important=[...rows].sort((a,b)=>{
    const rank=x=>x.mountpoint==='/data/acs-hub'?0:x.mountpoint==='/'?1:2;
    return rank(a)-rank(b)||String(a.mountpoint).localeCompare(String(b.mountpoint));
  });
  return '<div class="hw-table-wrap"><table class="hw-table"><thead><tr><th>Mount</th><th>Устройство</th><th>FS</th><th>Метка</th><th>UUID</th><th>Занято</th><th>Свободно</th><th>Всего</th><th>%</th></tr></thead><tbody>'+
    important.map(m=>{
      const total=Number(m.total_bytes||0),used=Number(m.used_bytes||0),free=Number(m.free_bytes||0);
      const pct=total?Math.round(used/total*100):null;const kind=pct==null?'':pct>=95?'bad':pct>=90?'warn':'ok';
      return '<tr><td class="hw-mono">'+esc(m.mountpoint)+'</td><td class="hw-mono">'+esc(m.path||m.kname||m.name)+'</td><td>'+esc(m.fstype)+'</td><td>'+esc(m.label||'—')+'</td>'+
        '<td class="hw-mono">'+esc(m.uuid||'—')+'</td><td>'+fmtBytes(used)+'</td><td>'+fmtBytes(free)+'</td><td>'+fmtBytes(total)+'</td><td>'+(pct==null?'—':pill(pct+'%',kind))+'</td></tr>';
    }).join('')+'</tbody></table></div>';
}

function raidSummary(storage){
  const ctrls=storage?.raid?.controllers||[];
  if(!ctrls.length){
    const why=storage?.raid?.reason;
    return '<div class="hw-empty">RAID-контроллер: '+esc(why||'не обнаружен')+'</div>';
  }
  return ctrls.map(c=>{
    const cv=c.cachevault||{};
    const cvKind=cv.state&&String(cv.state).toLowerCase()!=='optimal'?'warn':'ok';
    return '<div class="hw-summary">'+
      pill((c.product_name||'RAID')+' · '+(c.personality||'—'),'ok')+
      pill('SN '+(c.serial_number||'—'))+
      pill('FW '+(c.fw_version||c.fw_package||'—'))+
      pill('Driver '+(c.driver_version||'—'))+
      pill('JBOD '+(c.jbod_enabled||'—'),String(c.jbod_enabled||'').toLowerCase()==='yes'?'ok':'')+
      (cv.state?pill('CacheVault '+cv.state+' '+(cv.temperature||''),cvKind):'')+
      '</div>';
  }).join('');
}

function renderVersions(versions){
  const host=document.getElementById('componentVersions');if(!host)return;
  const rows=versions?.components||[];
  const expected=versions?.expected_version||'—';
  if(!rows.length){host.innerHTML='<div class="hw-empty">Нет данных о версиях компонентов.</div>';return;}
  host.innerHTML='<div class="hw-table-wrap"><table class="hw-table"><thead><tr>'+
    '<th>Компонент</th><th>Узел</th><th>Фактическая версия</th><th>Ожидается</th><th>Build / code</th><th>Канал</th><th>Состояние</th>'+
    '</tr></thead><tbody>'+rows.map(r=>{
      const aligned=r.aligned===true,online=r.online!==false;
      const kind=aligned&&online?'ok':online?'warn':'bad';
      const state=!r.present?'MISSING':!online?'OFFLINE':aligned?'SYNC':'MISMATCH';
      return '<tr><td><b>'+esc(r.component)+'</b></td><td class="hw-mono">'+esc(r.node_id||'—')+'</td>'+
        '<td class="hw-mono">'+esc(r.current_version||'—')+'</td><td class="hw-mono">'+esc(r.expected_version||expected)+'</td>'+
        '<td class="hw-mono">'+esc((r.build??'—')+' / '+(r.update_code||'—'))+'</td><td>'+esc(r.update_channel||'—')+'</td>'+
        '<td>'+pill(state,kind)+'</td></tr>';
    }).join('')+'</tbody></table></div>'+
    '<div class="hw-summary" style="margin-top:10px">'+pill('Suite '+expected,versions?.aligned?'ok':'warn')+
    pill(versions?.aligned?'ВСЕ ВЕРСИИ СИНХРОНИЗИРОВАНЫ':'ЕСТЬ РАССИНХРОН',versions?.aligned?'ok':'warn')+'</div>';
}

function renderHardware(hardware){
  const host=document.getElementById('hardwareNodes');if(!host)return;
  const nodes=hardware?.nodes||[];
  if(!nodes.length){host.innerHTML='<div class="hw-empty">Нет данных об оборудовании.</div>';return;}
  host.innerHTML=nodes.map(n=>{
    const storage=n.storage||{};const hs=storage.health||{};
    const online=n.online!==false;const status=!online?'critical':hs.status||'ok';
    const resources=n.resources||{};
    return '<article class="hw-node">'+
      '<div class="hw-node-head"><div><div class="hw-node-title">'+esc(n.id)+' · '+esc(n.hostname||n.kind||'узел')+'</div>'+
      '<div class="hw-node-meta">'+esc(n.kind||'node')+' · данные '+(n.age_sec==null?'сейчас':fmtAge(n.age_sec)+' назад')+'</div></div>'+
      '<div class="hw-summary">'+pill(online?'ONLINE':'OFFLINE',online?'ok':'bad')+
      pill((resources.cpu_logical||'—')+' CPU')+pill(ramText(resources))+
      pill((status||'unknown').toUpperCase(),statusKind(status))+'</div></div>'+
      '<div class="hw-body">'+
        '<section class="hw-section"><h3>RAID / контроллер</h3>'+raidSummary(storage)+'</section>'+
        '<section class="hw-section"><h3>Физические накопители</h3>'+diskTable(storage)+'</section>'+
        '<section class="hw-section"><h3>Файловые системы</h3>'+filesystemTable(storage)+'</section>'+
      '</div></article>';
  }).join('');
}

const serverStates = {
  online: ['На связи', 'ok'],
  offline: ['Нет связи', 'bad'],
  unreported: ['Нет отчётов', 'warn'],
};

function serverUpdate(fleet) {
  if (!fleet) return '—';
  if (fleet.failed) return pill('Ошибка', 'bad');
  if (fleet.silent) return pill('Нет отчёта обновления', 'warn');
  if (fleet.available) return pill('Доступна ' + fleet.latest, 'warn');
  return fleet.latest ? pill('Актуально', 'ok') : '—';
}

function renderServerStatus(snapshot) {
  const host = document.getElementById('serverStatus');
  const {servers, counts} = snapshot;
  const checked = new Date(snapshot.checked_at * 1000).toLocaleTimeString('ru-RU');
  healthText('serversSummary',
    'Всего ' + counts.total + ' · На связи ' + counts.online + ' · Нет связи ' + counts.offline +
    ' · Нет отчётов ' + counts.unreported + ' · Проверено ' + checked +
    (snapshot.fleet_available ? '' : ' · Fleet недоступен') +
    (snapshot.inventory_available === false ? ' · Инвентаризация ACS недоступна' : ''));
  if (!servers.length) {
    host.innerHTML = '<p class="hw-empty">Нет данных о серверах.</p>';
    return;
  }
  host.innerHTML = '<div class="hw-table-wrap"><table class="hw-table"><thead><tr>' +
    '<th scope="col">Сервер</th><th scope="col">Состояние</th><th scope="col">Последний отчёт</th>' +
    '<th scope="col">Версии</th><th scope="col">Обновление</th></tr></thead><tbody>' +
    servers.map(node => {
      const [label, kind] = serverStates[node.state] || serverStates.unreported;
      const versionText = Object.entries(node.versions).map(([name, version]) => esc(name) + ' ' + esc(version)).join('<br>');
      const last = node.last_seen_at ? fmtAge(Math.max(0, snapshot.checked_at - node.last_seen_at)) + ' назад' : '—';
      return '<tr><td><b>' + esc(node.name || node.id) + '</b>' +
        (node.name && node.name !== node.id ? '<br><small>' + esc(node.id) + '</small>' : '') +
        '</td><td>' + pill(label, kind) + '</td><td>' + esc(last) + '</td><td class="hw-mono">' + (versionText || '—') +
        '</td><td>' + serverUpdate(node.fleet) + '</td></tr>';
    }).join('') + '</tbody></table></div>';
}

let serverRefresh = null;
function refreshServers() {
  if (!serverRefresh) {
    serverRefresh = ACS.api('/api/health/servers')
      .then(renderServerStatus)
      .catch(() => healthText('serversSummary', 'Не удалось обновить состояние серверов'))
      .finally(() => { serverRefresh = null; });
  }
  return serverRefresh;
}

async function refreshHealth(){
  const msg=document.getElementById('healthMessage');msg.textContent='Обновляем…';
  const tasks=[
    fetch('/api/health/full',{credentials:'same-origin'}).then(async r=>{const data=await r.json();if(r.status===401||r.status===403)throw Error('Нет доступа к проверке системы');return data;}),
    ACS.api('/api/v1/self-update/status'),
    ACS.api('/api/v1/logs/audit?limit=10')
  ];
  const [health,updates,audit]=await Promise.allSettled(tasks);
  if(health.status==='fulfilled'){
    const data=health.value;
    healthText('healthSummary',{ok:data.ok,checked_at:data.checked_at,uptime_sec:data.uptime_sec,
      storage:data.checks?.storage,backups:data.checks?.backups,hubs:data.checks?.hubs,hardware:data.checks?.hardware?.ok,versions:data.checks?.versions?.ok});
    healthText('healthDatabase',data.checks?.database||{});
    renderHardware(data.checks?.hardware||{});
    renderVersions(data.checks?.versions||{});
  }else{
    healthText('healthSummary',String(health.reason));healthText('healthDatabase','Нет данных');
    renderHardware({nodes:[]});
    renderVersions({components:[]});
  }
  const why=(r)=>r&&r.status===403?'Недоступно для этой учётки':String(r);
  healthText('healthUpdates',updates.status==='fulfilled'?updates.value.self_update:why(updates.reason));
  healthText('healthAudit',audit.status==='fulfilled'?(audit.value.events||[]).map(a=>({at:a.created_at,user:a.actor_id,action:a.action,result:a.result,ip:a.ip})):why(audit.reason));
  msg.textContent=health.status==='fulfilled'?(health.value.ok?'Проверки системы и оборудования пройдены':'Требуется внимание к системе или оборудованию'):'Не удалось получить состояние';
}

ACS.runPage(async()=>{
  const me=await ACS.loadCurrentUser();if(!me)return;
  ACS.renderTopBar();ACSShell19.render({active:'health'});
  if(!ACS.hasPermission('system.health.view')){ACS.showAccessDenied('main','Нет права просмотра состояния системы.');return;}
  setInterval(() => { if (!document.hidden) refreshServers(); }, 30000);
  await Promise.all([refreshServers(), refreshHealth()]);
},{title:'Не удалось открыть состояние системы'});

document.getElementById('refreshHealth').onclick=() => Promise.all([refreshServers(), refreshHealth()]);
document.getElementById('checkUpdates').onclick=async()=>{try{await ACS.api('/api/v1/self-update/check',{method:'POST'});await refreshHealth();}catch(e){healthText('healthMessage',String(e));}};
document.getElementById('createBackup').onclick=async()=>{try{await ACS.api('/api/v1/backups',{method:'POST',timeoutMs:60000});await refreshHealth();}catch(e){healthText('healthMessage',String(e));}};
// Test accounts only look: hide the buttons they cannot use.
ACS.loadCurrentUser().then((u)=>{if(u&&u.demo){for(const id of ['checkUpdates','createBackup'])document.getElementById(id).style.display='none';}}).catch(()=>{});

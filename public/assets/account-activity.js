// Superadmin: detailed account activity (src/services/accountActivity.js).
(function () {
  const $ = (id) => document.getElementById(id);
  const EV = { login: 'Вход (пароль)', login_code: 'Вход (код)', logout: 'Выход', page: 'Страница', change: 'Изменение', read: 'Чтение API' };
  let rows = [];
  $('fDate').value = new Date().toISOString().slice(0, 10);

  function cell(text, cls) { const td = document.createElement('td'); td.textContent = text == null ? '' : String(text); if (cls) td.className = cls; return td; }

  function render() {
    const users = [...new Set(rows.map(r => r.user).filter(Boolean))].sort();
    $('usersSeen').replaceChildren(...users.map(u => Object.assign(document.createElement('option'), { value: u })));
    const fails = rows.filter(r => !r.ok).length;
    $('summary').textContent = `Записей: ${rows.length}. Учёток: ${users.length}. С ошибкой или отказом: ${fails}.`;
    if (!rows.length) { $('list').textContent = 'За этот день записей нет.'; return; }
    const table = document.createElement('table'); table.className = 'act';
    const head = document.createElement('tr');
    for (const h of ['Время', 'Учётка', 'Событие', 'Запрос', 'Ответ', 'IP', 'Браузер']) head.append(Object.assign(document.createElement('th'), { textContent: h }));
    table.append(head);
    for (const r of rows) {
      const tr = document.createElement('tr');
      tr.append(cell(new Date(r.t).toLocaleTimeString('ru-RU')), cell((r.user || '—') + (r.demo ? ' (демо)' : '')),
        cell(EV[r.ev] || r.ev), cell(`${r.method} ${r.path}`, 'mono'), cell(`${r.status} · ${r.ms} мс`, r.ok ? '' : 'bad'),
        cell(r.ip, 'mono'), cell(r.ua, 'mono'));
      table.append(tr);
    }
    $('list').replaceChildren(table);
    const csv = ['time,user,demo,event,method,path,status,ms,ip,ua']
      .concat(rows.map(r => [r.t, r.user, r.demo ? 1 : 0, r.ev, r.method, r.path, r.status, r.ms, r.ip, r.ua]
        .map(v => '"' + String(v ?? '').replace(/"/g, '""') + '"').join(','))).join('\n');
    $('btnCsv').href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
    $('btnCsv').download = `account-activity-${$('fDate').value}.csv`;
  }

  async function load() {
    const q = new URLSearchParams({ date: $('fDate').value, user: $('fUser').value.trim(), limit: '20000' });
    try { rows = (await ACS.api('/api/v1/account-activity?' + q)).entries || []; render(); }
    catch (e) { $('list').textContent = ACS.errorText ? ACS.errorText(e) : 'Не удалось загрузить журнал'; }
  }
  $('btnLoad').addEventListener('click', load);
  load();
})();

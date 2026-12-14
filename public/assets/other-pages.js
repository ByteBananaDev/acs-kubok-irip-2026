/* ACS OTHERPAGES1 B340. Catalog only; no privileged requests, embedded
 * framing, dynamic URLs or activation of hidden services. */
(function (win, doc) {
  'use strict';
  const $ = id => doc.getElementById(id);
  const names = Object.freeze({
    legacy: 'Старые / совместимость',
    hidden: 'Скрыта в основном меню',
    diagnostic: 'Диагностика'
  });
  let visible = [];
  function allowed(entry) {
    const acs = win.ACS;
    if (!acs || !acs.atLeast?.('admin')) return false;
    if (entry.minRole && !acs.atLeast(entry.minRole)) return false;
    if (entry.permission && !acs.hasPermission?.(entry.permission) && !acs.atLeast?.('superadmin')) return false;
    return true;
  }
  function makeCard(entry) {
    const card = doc.createElement('article');
    card.className = 'op-card';
    const head = doc.createElement('div');
    head.className = 'op-card-head';
    const badge = doc.createElement('span');
    badge.className = 'op-badge op-' + entry.category;
    badge.textContent = names[entry.category] || 'Дополнительно';
    head.append(badge);
    const path = doc.createElement('code');
    path.textContent = entry.href;
    path.className = 'op-path';
    const title = doc.createElement('h2');
    title.textContent = entry.title;
    const description = doc.createElement('p');
    description.textContent = entry.description;
    const action = doc.createElement('a');
    action.href = entry.href;
    action.className = 'op-button op-open';
    action.textContent = 'Открыть страницу';
    action.setAttribute('aria-label', 'Открыть: ' + entry.title);
    card.append(head, title, description, path, action);
    return card;
  }
  function redraw() {
    const query = $('opSearch').value.trim().toLocaleLowerCase('ru-RU');
    const kind = $('opCategory').value;
    const matched = visible.filter(entry => {
      if (kind !== 'all' && kind !== entry.category) return false;
      if (!query) return true;
      return [entry.title, entry.description, entry.href, names[entry.category]]
        .some(text => String(text || '').toLocaleLowerCase('ru-RU').includes(query));
    });
    const grid = $('opGrid');
    grid.replaceChildren(...matched.map(makeCard));
    $('opCount').textContent = matched.length + ' из ' + visible.length;
    $('opMessage').textContent = matched.length ? '' :
      (visible.length ? 'По заданному фильтру страницы не найдены.' : 'Доступных страниц нет.');
    grid.hidden = matched.length === 0;
  }
  async function boot() {
    const message = $('opMessage');
    const acs = win.ACS;
    if (!acs) { message.textContent = 'Не удалось загрузить оболочку ACS.'; return; }
    try {
      const user = acs.getUser?.() || await acs.loadCurrentUser();
      if (!user) {
        message.textContent = 'Для просмотра дополнительных страниц требуется вход в ACS.';
        return;
      }
      if (!acs.atLeast('admin')) {
        message.textContent = 'Каталог старых и служебных страниц доступен администратору ACS.';
        return;
      }
      visible = (win.ACSOtherPagesCatalogB340 || []).filter(allowed);
      $('opSearch').addEventListener('input', redraw);
      $('opCategory').addEventListener('change', redraw);
      redraw();
    } catch (error) {
      message.textContent = 'Не удалось проверить доступ: ' + String(error?.message || error);
    }
  }
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', boot);
  else void boot();
})(window, document);

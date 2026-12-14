/* ACS Studie shell: theme switch and sidebar behaviour of ACS (common.js
   applyTheme, shell19.js installToggle, enhanceNav favourites, installPalette)
   without ACS's station polling.
   Keys and classes are the same as in ACS: acsTheme, acs.shell.collapsed,
   shell-collapsed, shell-mobile-open. */
(function () {
  'use strict';

  function applyTheme(name) {
    var value = name === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', value);
    try { localStorage.setItem('acsTheme', value); } catch (_) {}
    document.querySelectorAll('[data-theme-toggle]').forEach(function (el) {
      var long = el.dataset.themeLabel === 'long';
      el.textContent = value === 'dark' ? (long ? '☀ Светлая тема' : '☀') : (long ? '☾ Тёмная тема' : '☾');
      el.title = value === 'dark' ? 'Включить светлую тему' : 'Включить тёмную тему';
      el.setAttribute('aria-pressed', value === 'light' ? 'true' : 'false');
    });
    try { window.dispatchEvent(new CustomEvent('acs-theme', { detail: { theme: value } })); } catch (_) {}
  }

  document.addEventListener('click', function (e) {
    if (e.target.closest && e.target.closest('[data-theme-toggle]')) {
      e.preventDefault();
      applyTheme(document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light');
    }
  });

  function setMobile(open) {
    var mobile = window.matchMedia('(max-width:780px)').matches;
    document.body.classList.toggle('shell-mobile-open', !!open && mobile);
    var t = document.getElementById('shellMobileToggle');
    if (t) t.setAttribute('aria-expanded', String(!!open && mobile));
  }

  function installToggle() {
    var side = document.querySelector('.side');
    var row = document.querySelector('.side .brand-row');
    if (!side || !row) return;
    var btn = document.createElement('button');
    btn.id = 'shellSidebarToggle'; btn.className = 'side-toggle'; btn.type = 'button';
    btn.title = 'Свернуть меню'; btn.setAttribute('aria-label', 'Свернуть меню');
    row.appendChild(btn);
    var collapsed = false;
    try { collapsed = localStorage.getItem('acs.shell.collapsed') === '1'; } catch (_) {}
    document.body.classList.toggle('shell-collapsed', collapsed);
    btn.textContent = collapsed ? '›' : '‹';
    btn.onclick = function () {
      var v = !document.body.classList.contains('shell-collapsed');
      document.body.classList.toggle('shell-collapsed', v);
      try { localStorage.setItem('acs.shell.collapsed', v ? '1' : '0'); } catch (_) {}
      btn.textContent = v ? '›' : '‹';
    };
    var mobile = document.createElement('button');
    mobile.id = 'shellMobileToggle'; mobile.className = 'shell-mobile-toggle'; mobile.type = 'button';
    mobile.setAttribute('aria-label', 'Открыть меню'); mobile.setAttribute('aria-controls', 'acsShellNav'); mobile.setAttribute('aria-expanded', 'false');
    mobile.innerHTML = '<span aria-hidden="true">☰</span><span>Меню</span>';
    var head = document.querySelector('.shell-main .page-head');
    if (head) head.insertAdjacentElement('beforebegin', mobile);
    var backdrop = document.createElement('button');
    backdrop.id = 'shellMobileBackdrop'; backdrop.className = 'shell-mobile-backdrop'; backdrop.type = 'button';
    backdrop.setAttribute('aria-label', 'Закрыть меню');
    // MOBILENAV1: next to the drawer, in the same stacking context, so the drawer stays above it.
    side.insertAdjacentElement('afterend', backdrop);
    mobile.onclick = function () { setMobile(!document.body.classList.contains('shell-mobile-open')); };
    backdrop.onclick = function () { setMobile(false); };
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') setMobile(false); });
    side.addEventListener('click', function (e) { if (e.target.closest && e.target.closest('a.nav-item')) setMobile(false); });
  }

  // ── Favourites in the sidebar (ACS shell19.js enhanceNav): a star on every line, the group
  // «Избранное» on top. Same storage key as ACS; Studie is another site, so its list is its own.
  var LS_FAV = 'acs.convenience.favorites';
  function readList(k) { try { var v = JSON.parse(localStorage.getItem(k) || '[]'); return Array.isArray(v) ? v : []; } catch (_) { return []; } }
  function writeList(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} }
  function navItems(nav) {
    return Array.prototype.slice.call(nav.querySelectorAll('a.nav-item[data-key]:not(.convenience-short)'));
  }
  function enhanceNav() {
    var nav = document.getElementById('acsShellNav'); if (!nav) return;
    nav.querySelectorAll('.convenience-group').forEach(function (x) { x.remove(); });
    var by = {}; navItems(nav).forEach(function (a) { by[a.dataset.key] = a; });
    var fav = readList(LS_FAV).filter(function (k) { return by[k]; });
    var active = document.body.dataset.acsActive || '';
    if (fav.length) {
      var group = document.createElement('div'); group.className = 'nav-group convenience-group';
      var title = document.createElement('div'); title.className = 'nav-group-title'; title.textContent = 'Избранное';
      var list = document.createElement('div'); list.className = 'nav-group-items';
      fav.forEach(function (k) {
        var src = by[k]; var a = document.createElement('a');
        a.className = 'nav-item convenience-short' + (k === active ? ' active' : ''); a.href = src.getAttribute('href');
        var ic = document.createElement('span'); ic.className = 'nav-icon'; ic.textContent = '•';
        var lb = document.createElement('span'); lb.className = 'nav-label'; lb.textContent = src.dataset.commandLabel || src.textContent.trim();
        a.appendChild(ic); a.appendChild(lb); list.appendChild(a);
      });
      group.appendChild(title); group.appendChild(list); nav.insertBefore(group, nav.firstChild);
    }
    nav.querySelectorAll('.nav-favorite[data-favorite]').forEach(function (star) {
      var on = fav.indexOf(star.dataset.favorite) !== -1;
      star.classList.toggle('on', on); star.textContent = on ? '★' : '☆';
      star.title = on ? 'Убрать из избранного' : 'Добавить в избранное'; star.setAttribute('aria-label', star.title);
      star.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }
  document.addEventListener('click', function (e) {
    var star = e.target.closest && e.target.closest('.nav-favorite[data-favorite]');
    if (!star) return;
    e.preventDefault();
    var key = star.dataset.favorite;
    var list = readList(LS_FAV).filter(function (x) { return x !== key; });
    if (!star.classList.contains('on')) list.unshift(key);
    writeList(LS_FAV, list.slice(0, 10)); enhanceNav();
  });

  // ── Quick jump, Ctrl/⌘+K (ACS shell19.js installPalette): the sections of the sidebar.
  function installPalette() {
    if (document.getElementById('acsCommandPalette')) return;
    var nav = document.getElementById('acsShellNav'); if (!nav) return;
    var host = document.createElement('div'); host.id = 'acsCommandPalette'; host.className = 'command-palette';
    var box = document.createElement('div'); box.className = 'command-box'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-label', 'Быстрый переход');
    var input = document.createElement('input'); input.id = 'acsCommandInput'; input.className = 'command-input'; input.placeholder = 'Перейти к разделу…  ⌘K'; input.setAttribute('aria-label', 'Перейти к разделу');
    var list = document.createElement('div'); list.id = 'acsCommandList'; list.className = 'command-list';
    box.appendChild(input); box.appendChild(list); host.appendChild(box); document.body.appendChild(host);
    var selected = 0;
    function items() {
      return navItems(nav).map(function (a) {
        return { label: a.dataset.commandLabel || a.textContent.trim(), key: a.dataset.key, href: a.getAttribute('href'), icon: a.querySelector('.nav-icon') };
      });
    }
    function draw() {
      var q = input.value.trim().toLowerCase();
      var all = items().filter(function (i) { return !q || i.label.toLowerCase().indexOf(q) !== -1 || i.key.indexOf(q) !== -1; });
      selected = Math.min(selected, Math.max(0, all.length - 1));
      list.textContent = '';
      if (!all.length) { var none = document.createElement('div'); none.className = 'command-empty'; none.textContent = 'Ничего не найдено'; list.appendChild(none); return; }
      all.forEach(function (i, n) {
        var b = document.createElement('button'); b.type = 'button'; b.className = 'command-item' + (n === selected ? ' selected' : ''); b.dataset.href = i.href;
        var ic = i.icon ? i.icon.cloneNode(true) : document.createElement('span'); ic.className = 'nav-icon';
        var lb = document.createElement('span'); lb.textContent = i.label;
        var sm = document.createElement('small'); sm.textContent = i.href;
        b.appendChild(ic); b.appendChild(lb); b.appendChild(sm);
        b.onclick = function () { location.href = i.href; };
        list.appendChild(b);
      });
    }
    function open() { selected = 0; input.value = ''; host.classList.add('open'); draw(); setTimeout(function () { input.focus(); }, 0); }
    function close() { host.classList.remove('open'); }
    host.addEventListener('click', function (e) { if (e.target === host) close(); });
    input.addEventListener('input', function () { selected = 0; draw(); });
    input.addEventListener('keydown', function (e) {
      var bs = list.querySelectorAll('.command-item');
      if (e.key === 'ArrowDown') { e.preventDefault(); selected = Math.min(selected + 1, bs.length - 1); draw(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); selected = Math.max(selected - 1, 0); draw(); }
      else if (e.key === 'Enter' && bs[selected]) { location.href = bs[selected].dataset.href; }
      else if (e.key === 'Escape') close();
    });
    document.addEventListener('keydown', function (e) {
      if ((e.metaKey || e.ctrlKey) && String(e.key).toLowerCase() === 'k') { e.preventDefault(); if (host.classList.contains('open')) close(); else open(); }
      else if (e.key === 'Escape' && host.classList.contains('open')) close();
    });
  }

  // ── Status strip under the title (ACS .mission-bar): cells with a link open it, by mouse or keyboard.
  document.addEventListener('click', function (e) {
    var n = e.target.closest && e.target.closest('[data-mission-node][data-href]');
    if (n) location.href = n.dataset.href;
  });
  document.addEventListener('keydown', function (e) {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('[data-mission-node][data-href]')) { e.preventDefault(); location.href = e.target.dataset.href; }
  });

  function boot() { installToggle(); enhanceNav(); installPalette(); }
  applyTheme(document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark');
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
  window.StudieShell = { applyTheme: applyTheme };
})();

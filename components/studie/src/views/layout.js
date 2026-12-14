// Page shell in the ACS look: the same sidebar, page head, cards and states as
// ACS pages (public/notices.html, shell19.css), rendered on the server.
'use strict';

const { esc } = require('../content/markdown');
const VERSION = require('../../VERSION.json');

// Asset addresses carry the version and build: /assets/x.css?v=0.3.0-b303 (server.js caches exactly these).
const VERSION_TAG = `${VERSION.version}-b${VERSION.build}`;
const V = encodeURIComponent(VERSION_TAG);

const ICONS = {
  course: '<svg viewBox="0 0 24 24"><path d="M2 9l10-5 10 5-10 5z"/><path d="M6 11v5c3 2 9 2 12 0v-5M22 9v6"/></svg>',
  lab: '<svg viewBox="0 0 24 24"><path d="M9 3v5l-4 8a3 3 0 0 0 3 5h8a3 3 0 0 0 3-5l-4-8V3"/><path d="M8 13h8M9 3h6"/></svg>',
  experiments: '<svg viewBox="0 0 24 24"><path d="M4 20h16"/><path d="M6 20V9h4v11M14 20V4h4v16"/></svg>',
  glossary: '<svg viewBox="0 0 24 24"><path d="M5 3h10l4 4v14H5z"/><path d="M15 3v5h5M8 12h8M8 16h6"/></svg>',
  search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/></svg>',
  editor: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13 7l4 4"/></svg>',
  review: '<svg viewBox="0 0 24 24"><path d="M9 4h6v3H9z"/><path d="M7 5H5v16h14V5h-2"/><path d="M9 14l2 2 4-4"/></svg>',
  teacher: '<svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><path d="M16 4h5M16 8h5M18 12h3"/></svg>',
  admin: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"/></svg>',
  units: '<svg viewBox="0 0 24 24"><path d="M4 8h14l-3-3M20 16H6l3 3"/></svg>',
  notes: '<svg viewBox="0 0 24 24"><path d="M6 3h12v18l-6-4-6 4z"/></svg>',
  profile: '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-8 8-8s8 3.6 8 8"/></svg>',
  acs: '<svg viewBox="0 0 24 24"><path d="M4 13a8 8 0 0 1 16 0"/><path d="M12 13l4-4"/><path d="M5 19h14"/></svg>',
  start: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/></svg>',
  guide: '<svg viewBox="0 0 24 24"><path d="M4 5c3-1.5 5.5-1.5 8 0v15c-2.5-1.5-5-1.5-8 0z"/><path d="M12 5c2.5-1.5 5-1.5 8 0v15c-3-1.5-5.5-1.5-8 0"/></svg>',
};

// A sidebar line as ACS draws it (shell19.js render + enhanceNav): the link and its favourite star.
// studie-shell.js keeps the favourites (the group «Избранное» on top), as ACS does.
function navItem(key, label, href, active, extra = '') {
  return `<div class="nav-line"><a class="nav-item ${key === active ? 'active' : ''}" href="${esc(href)}" data-key="${esc(key)}" data-command-label="${esc(label)}"${key === active ? ' aria-current="page"' : ''}${extra}>` +
    `<span class="nav-icon" aria-hidden="true">${ICONS[key] || ICONS.course}</span><span class="nav-label">${esc(label)}</span></a>` +
    `<button type="button" class="nav-favorite" data-favorite="${esc(key)}" title="Добавить в избранное" aria-label="Добавить в избранное">☆</button></div>`;
}

function sidebar({ active, user, acsUrl }) {
  const groups = [
    ['Курс', [navItem('course', 'Курс', '/', active), navItem('glossary', 'Глоссарий', '/glossary', active), navItem('search', 'Поиск', '/search', active)]],
    ['Практика', [navItem('lab', 'Лаборатория', '/lab', active), navItem('experiments', 'Опыты', '/experiments', active), navItem('units', 'Конвертер единиц', '/tools/units', active)]],
  ];
  if (user) groups[0][1].push(navItem('notes', 'Мои заметки', '/me/notes', active), navItem('profile', 'Профиль', '/profile', active));
  groups[0][1].push(navItem('start', 'Как начать', '/start', active));
  // Menu items only for those who may open the page (the routes check again on the server).
  const staff = [];
  if (user && user.isTeacher) staff.push(navItem('review', 'На проверке', '/review', active), navItem('teacher', 'Преподавателю', '/teacher', active), navItem('guide', 'Руководство преподавателя', '/guide/teacher', active));
  if (user && user.isEditor) staff.push(navItem('editor', 'Материалы и источники', '/editor', active));
  if (user && user.isAdmin) staff.push(navItem('admin', 'Администрирование', '/admin', active));
  if (staff.length) groups.push([user.isEditor ? 'Преподавателю и редактору' : 'Преподавателю', staff]);
  if (acsUrl) groups.push(['Станция', [navItem('acs', 'Вернуться в ACS', acsUrl + '/dashboard', active)]]);
  const nav = groups.map(([title, items]) => `<div class="nav-group"><div class="nav-group-title">${esc(title)}</div><div class="nav-group-items">${items.join('')}</div></div>`).join('');
  const name = user ? user.displayName : 'Гость';
  // ACS shows the rank of the account in capitals (shell19.js: preset.toUpperCase()).
  const role = user ? String(user.acsRole || (user.isEditor ? 'editor' : 'student')).toUpperCase() : '';
  return `<aside class="side"><div class="brand-row"><a class="brand" href="/"><span class="brand-mark"><img alt="" src="/assets/mirea-logo.svg"></span><span><b>ACS</b><small>STUDIE</small></span></a></div>` +
    `<nav aria-label="Основная навигация" class="side-nav" id="acsShellNav">${nav}</nav>` +
    `<div class="side-foot"><div class="user-card"><span class="user-avatar" aria-hidden="true">${esc((name.trim()[0] || '?').toUpperCase())}</span>` +
    `<span class="user-meta"><span class="user-name">${esc(name)}</span><br><span class="user-role">${esc(role)}</span></span></div>` +
    `<div class="side-actions"><button type="button" class="side-action theme-toggle" id="shellTheme" data-theme-toggle data-theme-label="long">☀ Светлая тема</button>` +
    (user ? `<form method="post" action="/auth/logout" class="logout-form"><button class="side-action" type="submit">Выйти</button></form>` : '') +
    `</div></div></aside>`;
}

function jsonData(data) {
  return JSON.stringify(data || {}).replace(/</g, '\\u003c').replace(/[\u2028\u2029]/g, (ch) => (ch === '\u2028' ? '\\u2028' : '\\u2029'));
}

// Public address of this Studie (for the sign-in page footer, as ACS shows radio.rtymirea.ru).
const SITE = { host: '' };
function configure({ publicUrl } = {}) {
  try { SITE.host = publicUrl ? new URL(publicUrl).host : ''; } catch (_) { SITE.host = ''; }
}

// Sign-in and error pages without a session: the ACS sign-in page (public/login.html) - same
// stylesheets (theme.css + auth19.css, dark only, no theme switch), photo and markup.
function authHead(title) {
  return `<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<title>${esc(title)} · ACS Studie</title><link rel="icon" href="/assets/studie-icon.svg?v=${V}" type="image/svg+xml">` +
    `<link rel="stylesheet" href="/assets/acs/theme.css?v=${V}"><link rel="stylesheet" href="/assets/acs/auth19.css?v=${V}">` +
    `<link rel="stylesheet" href="/assets/studie-auth.css?v=${V}"></head>`;
}

function head(title) {
  return `<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<title>${esc(title)} · ACS Studie</title><link rel="icon" href="/assets/studie-icon.svg?v=${V}" type="image/svg+xml">` +
    `<link rel="stylesheet" href="/assets/acs/theme.css?v=${V}"><link rel="stylesheet" href="/assets/acs/theme-light.css?v=${V}">` +
    `<script src="/assets/acs/theme-boot.js?v=${V}"></script><link rel="stylesheet" href="/assets/acs/shell19.css?v=${V}">` +
    `<link rel="stylesheet" href="/assets/vendor/temml/temml.css?v=${V}"><link rel="stylesheet" href="/assets/studie.css?v=${V}"></head>`;
}

// The status strip right under the page title: the markup of the ACS station strip
// (shell19.js installMissionControl / missionNode / setMissionNode), filled with the course
// state of this user (course.learningStrip). Studie never reads the station.
function missionBar(strip) {
  if (!strip) return '';
  const node = (n) => {
    const link = n.href ? ` data-href="${esc(n.href)}" role="link" tabindex="0"` : '';
    return `<div class="mission-node ${esc(n.kind)}${n.href ? ' is-link' : ''}" data-mission-node="${esc(n.key)}"${link} title="${esc(n.label + ': ' + n.value + (n.meta ? ' · ' + n.meta : ''))}">` +
      `<span class="mission-dot ${esc(n.kind)}"></span><span class="mission-copy"><span class="mission-label">${esc(n.label)}</span>` +
      `<span class="mission-value">${esc(n.value)}</span><span class="mission-meta">${esc(n.meta || '')}</span></span></div>`;
  };
  const tile = (cls, iconCls, icon, t) => {
    const inner = `<span class="${iconCls}" aria-hidden="true">${icon}</span><span><b>${esc(t.count)}</b><small>${esc(t.label)}</small></span>`;
    return t.href
      ? `<a class="${cls} ${esc(t.kind)}" href="${esc(t.href)}" title="${esc(t.title)}" aria-label="${esc(t.title)}">${inner}</a>`
      : `<span class="${cls} ${esc(t.kind)}" title="${esc(t.title)}" role="img" aria-label="${esc(t.title)}">${inner}</span>`;
  };
  return `<section id="acsMissionBar" class="mission-bar" aria-label="Мой курс"><div class="mission-nodes">${strip.nodes.map(node).join('')}</div>` +
    tile('mission-focus-btn', 'mission-focus-icon', '◎', strip.focus) + tile('mission-alert-btn', 'mission-alert-icon', '!', strip.alert) + '</section>';
}

// opts: {title, active, user, acsUrl, crumb, h1, subtitle, badges, body, data, scripts}
function page(opts) {
  const scripts = ['/assets/studie-shell.js', '/assets/studie.js', ...(opts.scripts || [])];
  return head(opts.title) +
    `<body class="ux19 studie" data-acs-active="${esc(opts.active || '')}"><a class="skip-link" href="#main">Перейти к содержанию</a>` +
    `<div class="shell">${sidebar(opts)}<main class="shell-main" id="main" tabindex="-1"><div class="page-head"><div>` +
    (opts.crumb ? `<div class="crumb">${esc(opts.crumb)}</div>` : '') +
    `<h1>${opts.h1Html || esc(opts.h1 || opts.title)}</h1>` +
    (opts.subtitle ? `<div class="page-subtitle">${opts.subtitleHtml ? opts.subtitle : esc(opts.subtitle)}</div>` : '') +
    `</div><div class="head-badges">${opts.badges || ''}</div></div>${missionBar(opts.user && opts.user.learning)}<div class="page-content page">${opts.body}</div></main></div>` +
    `<div class="toast-host" id="studie-toasts" aria-live="polite"></div>` +
    `<script type="application/json" id="studie-data">${jsonData(opts.data)}</script>` +
    scripts.map(s => `<script src="${esc(s)}?v=${V}"></script>`).join('') +
    '</body></html>';
}

// Pages outside the shell (sign-in, errors without a session): the ACS sign-in page one to one -
// photo, brand at the top left, version at the top right, hero on the left, card on the right.
// opts: {title, body (inside the card, after the eyebrow), acsUrl}
function bare({ title, body, acsUrl }) {
  const ver = `ACS STUDIE · ${VERSION.version} · B${VERSION.build}`;
  const links = acsUrl
    ? `<div class="landing-photo-actions login-photo-links"><a class="landing-photo-link" href="${esc(acsUrl)}/dashboard">Станция ACS</a>` +
      `<a class="landing-photo-link" href="${esc(acsUrl)}/register?next=%2Fstudie">Регистрация</a></div>`
    : '';
  return authHead(title) + `<body class="auth19 landing-photo login-photo studie-auth"><a class="skip-link" href="#authCard">Перейти к входу</a>` +
    `<div class="auth-top"><a class="auth-brand" href="/"><span class="auth-mark"><img alt="" src="/assets/mirea-logo.svg"></span><span><b>ACS</b><small>STUDIE</small></span></a></div>` +
    `<div class="auth-version">${esc(ver)}</div>` +
    `<main class="login-photo-main"><section class="landing-photo-hero login-photo-hero"><div class="landing-photo-kicker">Космоцентр ИРИ · РТУ МИРЭА</div>` +
    `<h1>ACS<br>Studie</h1><p class="landing-photo-desc">ACS Studie - образовательное пространство Космоцентра ИРИ: курс от физики к электронике, ` +
    `радиотехнике и станции ACS, лекции, тесты, лаборатория и опыты.</p>${links}</section>` +
    `<section class="auth-card login-photo-card" id="authCard" tabindex="-1"><div class="auth-eyebrow">Космоцентр ИРИ · РТУ МИРЭА</div>${body}` +
    `<div class="auth-foot">${esc([SITE.host, `ACS Studie ${VERSION.version} · B${VERSION.build}`].filter(Boolean).join(' · '))}</div></section></main></body></html>`;
}

function state(kind, title, text, actions = '') {
  const icon = { loading: '◌', empty: '○', error: '!', planned: '…', denied: '⊘' }[kind] || '○';
  return `<div class="page-state page-state-${esc(kind)}"><div class="page-state-icon" aria-hidden="true">${icon}</div>` +
    `<div class="page-state-title">${esc(title)}</div><div class="page-state-text">${text}</div>` +
    (actions ? `<div class="page-state-actions">${actions}</div>` : '') + '</div>';
}

const STATUS_CLASS = { planned: 'st-planned', draft: 'st-draft', review: 'st-review', published: 'st-published',
  available: 'st-available', in_progress: 'st-progress', studied: 'st-studied', passed: 'st-passed', failed: 'st-failed', done: 'st-studied' };

function chip(status, label) {
  return `<span class="st-chip ${STATUS_CLASS[status] || ''}">${esc(label)}</span>`;
}

module.exports = { page, bare, state, chip, esc, V, VERSION, VERSION_TAG, configure };


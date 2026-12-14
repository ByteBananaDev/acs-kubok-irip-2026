// src/services/emailTemplates.js
//
// Pure builders for ACS e-mails ({ subject, text, html }). No DB, no SMTP —
// mailer.js sends what these return.
//
// Design: the campus photo is the background and the text sits on top of it.
// Mail clients are inconsistent about background images, so every photo block
// is built three ways at once:
//   1) CSS background-image on the <td>   — Gmail, Apple Mail, Yandex, Mail.ru
//   2) VML <v:fill type="frame">          — desktop Outlook (Word engine)
//   3) solid bgcolor #0A161D              — when images are blocked; the text is
//      real text (never part of the picture), so the e-mail still reads fine.
// The backgrounds are baked by tools/make_email_backgrounds.py into
// public/assets/email/ and are served publicly by the site (/assets/*).

'use strict';

const DARK = '#0A161D';
const PANEL = '#0F1D26';
const ACCENT = '#6CA7F8';
const FONT = "-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const MONO = "'SF Mono',Consolas,'Liberation Mono','Courier New',monospace";

const BRAND = 'ACS &nbsp;·&nbsp; Космоцентр ИРИ &nbsp;·&nbsp; РТУ МИРЭА';
const SITE = 'radio.rtymirea.ru';
const TZ = 'Europe/Moscow';

const CARD_H = 560; // photo card height, px
const HERO_H = 190; // compact photo header height, px

function esc(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, c => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function publicUrl() {
  return String(process.env.ACS_PUBLIC_URL || `https://${SITE}`).replace(/\/+$/, '');
}

function bgUrl(name) {
  return `${publicUrl()}/assets/email/${name}`;
}

// ── design variants + "do you like it?" feedback ─────────────────────────
// ACS_EMAIL_DESIGN = antenna (default) | photo | ab.
//   'antenna' — campus photo + dish silhouette (the approved look).
//   'photo'   — campus photo only.
//   'ab'      — alternates by the last digit of the code (odd → antenna) so both
//               looks can be compared in real use; feedback links carry the name.
// ACS_EMAIL_FEEDBACK=0 hides the feedback block once the design is approved.
function cardDesign(code, meta = {}) {
  const want = String(meta.design || process.env.ACS_EMAIL_DESIGN || 'antenna').toLowerCase();
  if (want === 'ab') {
    const last = Number(String(code).slice(-1));
    return Number.isInteger(last) && last % 2 === 1 ? 'antenna' : 'photo';
  }
  return want === 'photo' ? 'photo' : 'antenna';
}

function feedbackEnabled() {
  const v = process.env.ACS_EMAIL_FEEDBACK;
  return String(v == null || v === '' ? '1' : v) !== '0';
}

function feedbackUrl(vote, design, kind) {
  return `${publicUrl()}/email-feedback?v=${vote}&d=${design}&m=${kind}`;
}

function feedbackText(design, kind) {
  if (!feedbackEnabled()) return '';
  return `\n\nНравится ли новый дизайн письма?\nНравится: ${feedbackUrl('like', design, kind)}\nНе нравится: ${feedbackUrl('dislike', design, kind)}`;
}

function feedbackBlock(design, kind) {
  if (!feedbackEnabled()) return '';
  const btn = (vote, text, bg, fg, border) =>
    `<td bgcolor="${bg}" style="background:${bg};border:1px solid ${border};border-radius:8px;">` +
    `<a href="${esc(feedbackUrl(vote, design, kind))}" style="display:inline-block;padding:8px 18px;font:600 13px/18px ${FONT};color:${fg};text-decoration:none;border-radius:8px;">${text}</a></td>`;
  return `<div style="font:500 13px/18px ${FONT};color:#c3d6e6;padding:2px 0 10px 0;">Нравится ли новый дизайн письма?</div>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-bottom:16px;"><tr>
${btn('like', 'Нравится', ACCENT, '#06121a', ACCENT)}<td width="10" style="width:10px;font-size:0;line-height:0;">&nbsp;</td>${btn('dislike', 'Не нравится', DARK, '#c3d6e6', '#3a6188')}
</tr></table>`;
}

// ── formatting helpers ───────────────────────────────────────────────────
function mskParts(date, opts) {
  const out = {};
  for (const p of new Intl.DateTimeFormat('ru-RU', { timeZone: TZ, ...opts }).formatToParts(date)) out[p.type] = p.value;
  return out;
}

function fmtTime(date) {
  const p = mskParts(date, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  return `${p.hour}:${p.minute} МСК`;
}

function fmtDateTime(date) {
  const p = mskParts(date, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  return `${p.day} ${String(p.month).replace('.', '')} ${p.year}, ${p.hour}:${p.minute} МСК`;
}

function cleanIp(ip) {
  const s = String(ip || '').replace(/^::ffff:/i, '').trim();
  return s || '';
}

// "Chrome 141 · macOS" from a User-Agent. Best-effort, never throws.
function describeDevice(ua) {
  const s = String(ua || '');
  if (!s) return '';
  const pick = (re) => { const m = s.match(re); return m ? m[1] : ''; };
  let browser = '';
  let v;
  if ((v = pick(/(?:Edg|EdgA|EdgiOS)\/(\d+)/))) browser = `Edge ${v}`;
  else if ((v = pick(/OPR\/(\d+)/))) browser = `Opera ${v}`;
  else if ((v = pick(/YaBrowser\/(\d+)/))) browser = `Яндекс Браузер ${v}`;
  else if ((v = pick(/(?:Firefox|FxiOS)\/(\d+)/))) browser = `Firefox ${v}`;
  else if ((v = pick(/(?:Chrome|CriOS)\/(\d+)/))) browser = `Chrome ${v}`;
  else if ((v = pick(/Version\/(\d+).*Safari/))) browser = `Safari ${v}`;
  else if (/curl\//i.test(s)) browser = 'curl';
  let os = '';
  if (/Windows/i.test(s)) os = 'Windows';
  else if (/Android/i.test(s)) os = 'Android';
  else if (/iPhone|iPad|iPod/i.test(s)) os = 'iOS';
  else if (/Mac OS X|Macintosh/i.test(s)) os = 'macOS';
  else if (/Linux|X11/i.test(s)) os = 'Linux';
  return [browser, os].filter(Boolean).join(' · ');
}

// ── building blocks ──────────────────────────────────────────────────────
function label() {
  return `<div style="font:600 11px/16px ${FONT};letter-spacing:2px;color:${ACCENT};text-transform:uppercase;">${BRAND}</div>`;
}

function photoRow(bg, height, inner) {
  return `<tr><td background="${bg}" bgcolor="${DARK}" valign="top" height="${height}" style="height:${height}px;background-color:${DARK};background-image:url('${bg}');background-size:cover;background-position:center top;background-repeat:no-repeat;">
<!--[if gte mso 9]>
<v:rect xmlns:v="urn:schemas-microsoft-com:vml" fill="true" stroke="false" style="width:600px;height:${height}px;">
<v:fill type="frame" src="${bg}" color="${DARK}" />
<v:textbox inset="0,0,0,0">
<![endif]-->
<div>
${inner}
</div>
<!--[if gte mso 9]>
</v:textbox>
</v:rect>
<![endif]-->
</td></tr>`;
}

function codePanel(code, expiresText) {
  const c = String(code);
  const half = Math.ceil(c.length / 2);
  // two spans, no whitespace between them: a double-click still selects (and copies) the whole code
  const spaced = `<span>${esc(c.slice(0, half))}</span><span style="padding-left:16px;">${esc(c.slice(half))}</span>`;
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:22px;"><tr>
<td bgcolor="#0b1a23" style="background:#0b1a23;border:1px solid #2d6190;border-radius:12px;padding:16px 26px;">
<div style="font:700 40px/46px ${MONO};letter-spacing:8px;color:#ffffff;">${spaced}</div>
<div style="font:400 12px/18px ${FONT};color:#8fb4d9;padding-top:4px;">${esc(expiresText)}</div>
</td></tr></table>`;
}

function detailsTable(rows, { label: cl = '#8ea6b8', value: cv = '#e8f0f7', line = '#1e3a4d' } = {}) {
  const list = rows.filter(r => r && r[1]);
  if (!list.length) return '';
  let out = '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">';
  for (const [k, v] of list) {
    out += `<tr><td style="padding:9px 0;border-top:1px solid ${line};font:400 13px/18px ${FONT};color:${cl};width:110px;">${esc(k)}</td>` +
      `<td style="padding:9px 0;border-top:1px solid ${line};font:500 13px/18px ${FONT};color:${cv};">${esc(v)}</td></tr>`;
  }
  return `${out}</table>`;
}

function leadP(html) {
  return `<div style="font:400 15px/24px ${FONT};color:#c3d6e6;padding-top:12px;max-width:400px;">${html}</div>`;
}

function footerRow(footNote, feedback = '') {
  return `<tr><td bgcolor="${DARK}" style="background:${DARK};padding:18px 36px;">
${feedback}${footNote ? `<div style="font:400 12px/18px ${FONT};color:#7f97a8;">${footNote}</div>` : ''}
<div style="font:400 11px/16px ${FONT};color:#5d7587;padding-top:${footNote ? 8 : 0}px;">${SITE} · автоматическое сообщение, отвечать не нужно</div>
</td></tr>`;
}

// layout 'card': everything sits on the photo (codes).
// layout 'hero': compact photo header, content on a solid dark panel
//                (variable-length content: test / maintenance).
function shell({ layout = 'hero', heading, lead = '', bodyHtml = '', footNote = '', preheader = '', design = 'photo', kind = 'login', feedback = true }) {
  let rows;
  if (layout === 'card') {
    const inner = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td valign="top" height="${CARD_H}" style="padding:36px 36px 0 36px;height:${CARD_H}px;">
${label()}
<div style="font:700 30px/36px ${FONT};color:#ffffff;padding-top:14px;">${heading}</div>
${lead ? leadP(lead) : ''}
${bodyHtml}
</td></tr></table>`;
    rows = photoRow(bgUrl(design === 'antenna' ? 'bg-card-antenna.jpg' : 'bg-card.jpg'), CARD_H, inner);
  } else {
    const inner = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td valign="top" height="${HERO_H}" style="padding:32px 36px 0 36px;height:${HERO_H}px;">
${label()}
<div style="font:700 26px/32px ${FONT};color:#ffffff;padding-top:14px;">${heading}</div>
</td></tr></table>`;
    rows = photoRow(bgUrl('bg-hero.jpg'), HERO_H, inner) +
      `<tr><td bgcolor="${PANEL}" style="background:${PANEL};padding:26px 36px 30px 36px;">
${lead ? `<div style="font:400 15px/24px ${FONT};color:#c3d6e6;padding-bottom:14px;">${lead}</div>` : ''}
${bodyHtml}
</td></tr>`;
  }
  rows += footerRow(footNote, feedback ? feedbackBlock(design, kind) : '');

  return `<!doctype html>
<html lang="ru" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark light">
<meta name="supported-color-schemes" content="dark light">
<title>ACS</title>
<!--[if mso]><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml><![endif]-->
</head>
<body style="margin:0;padding:0;background:#050b10;-webkit-text-size-adjust:100%;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:#050b10;">${esc(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#050b10" style="background:#050b10;">
<tr><td align="center" style="padding:24px 12px;">
<!--[if mso]><table role="presentation" width="600" align="center" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;width:100%;">
${rows}
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table>
</body></html>`;
}

// ── the e-mails ──────────────────────────────────────────────────────────
function detailRows(meta, now) {
  return [
    ['Время', fmtDateTime(now)],
    ['IP-адрес', cleanIp(meta.ip)],
    ['Устройство', describeDevice(meta.userAgent)],
  ];
}

function detailsText(meta, now) {
  return detailRows(meta, now).filter(r => r[1]).map(([k, v]) => `${k}: ${v}`).join('\n');
}

function buildLoginCode(code, meta = {}) {
  const now = meta.now instanceof Date ? meta.now : new Date();
  const ttl = Number(meta.ttlMinutes) || 10;
  const until = fmtTime(new Date(now.getTime() + ttl * 60000));
  const design = cardDesign(code, meta);
  const subject = '[ACS] Код подтверждения входа';
  const text =
    `Код для входа в систему управления радиотелескопом ACS (Космоцентр МИРЭА):\n\n` +
    `    ${code}\n\n` +
    `Действует до ${until} (${ttl} минут).\n\n` +
    `${detailsText(meta, now)}\n\n` +
    `Если вы не запрашивали вход, проигнорируйте это письмо.\n\n` +
    `${SITE} — автоматическое сообщение.`;
  const html = shell({
    layout: 'card',
    heading: 'Код подтверждения<br>входа в ACS',
    lead: 'Кто-то пытается войти в вашу учётную запись. Если это вы — введите код на странице входа.',
    bodyHtml: codePanel(code, `Действует до ${until}`) +
      `<div style="padding-top:22px;max-width:400px;">${detailsTable(detailRows(meta, now))}</div>`,
    footNote: 'Если вы не запрашивали вход, просто проигнорируйте это письмо — ваш аккаунт в безопасности.',
    preheader: `Код входа: ${code} · действует до ${until}`,
    design,
    kind: 'login',
    feedback: false,
  });
  return { subject, text, html };
}

// STUDIE1 B297: self-registration with a МИРЭА e-mail.
function buildRegisterCode(code, meta = {}) {
  const now = meta.now instanceof Date ? meta.now : new Date();
  const ttl = Number(meta.ttlMinutes) || 10;
  const until = fmtTime(new Date(now.getTime() + ttl * 60000));
  const design = cardDesign(code, meta);
  const subject = '[ACS] Код подтверждения регистрации';
  const login = meta.username ? `Логин: ${meta.username}\n` : '';
  const text =
    `Код для завершения регистрации в ACS (Космоцентр МИРЭА):\n\n` +
    `    ${code}\n\n` +
    `Действует до ${until} (${ttl} минут).\n${login}\n` +
    `Новый аккаунт даёт просмотр ACS и вход в ACS Studie, без управления станцией.\n\n` +
    `${detailsText(meta, now)}\n\n` +
    `Если вы не регистрировались, проигнорируйте это письмо: без кода аккаунт не будет создан.\n\n` +
    `${SITE} — автоматическое сообщение.`;
  const html = shell({
    layout: 'card',
    heading: 'Код подтверждения<br>регистрации',
    lead: 'Введите код на странице регистрации, чтобы создать аккаунт ACS.',
    bodyHtml: codePanel(code, `Действует до ${until}`) +
      `<div style="padding-top:22px;max-width:400px;">${detailsTable([['Логин', meta.username || ''], ...detailRows(meta, now)])}</div>`,
    footNote: 'Если вы не регистрировались, просто проигнорируйте это письмо — без кода аккаунт не будет создан.',
    preheader: `Код регистрации: ${code} · действует до ${until}`,
    design,
    kind: 'register',
    feedback: false,
  });
  return { subject, text, html };
}

// Sent instead of a code when the e-mail already has an account, so the
// registration form never tells a stranger whether an address is registered.
function buildAlreadyRegistered(meta = {}) {
  const now = meta.now instanceof Date ? meta.now : new Date();
  const subject = '[ACS] Попытка регистрации на ваш адрес';
  const login = meta.username ? `Ваш логин: ${meta.username}.\n` : '';
  const text =
    `Кто-то пытался зарегистрировать новый аккаунт ACS на этот адрес, но аккаунт с ним уже есть.\n${login}\n` +
    `Войдите на ${SITE}/login. Если вы забыли пароль, обратитесь к администратору ACS.\n\n` +
    `${detailsText(meta, now)}\n\n` +
    `Если это были не вы, ничего делать не нужно: новый аккаунт не создан.\n\n` +
    `${SITE} — автоматическое сообщение.`;
  const html = shell({
    layout: 'hero',
    heading: 'У вас уже есть аккаунт ACS',
    lead: 'Кто-то пытался зарегистрироваться на этот адрес. Новый аккаунт не создан.',
    bodyHtml: detailsTable([['Ваш логин', meta.username || ''], ...detailRows(meta, now)], { line: '#1f3646' }) +
      `<div style="font:400 13px/20px ${FONT};color:#8ea6b8;padding-top:16px;">Войдите на ${esc(SITE)}/login. Забыли пароль - обратитесь к администратору ACS.</div>`,
    footNote: 'Если это были не вы, ничего делать не нужно.',
    preheader: 'На этот адрес уже есть аккаунт ACS',
    design: 'photo',
    kind: 'register',
    feedback: false,
  });
  return { subject, text, html };
}

function buildActionCode(code, action, meta = {}) {
  const now = meta.now instanceof Date ? meta.now : new Date();
  const ttl = Number(meta.ttlMinutes) || 10;
  const until = fmtTime(new Date(now.getTime() + ttl * 60000));
  const design = cardDesign(code, meta);
  const subject = '[ACS] Код подтверждения операции';
  const text =
    `Код подтверждения для операции «${action}» в системе ACS (Космоцентр МИРЭА):\n\n` +
    `    ${code}\n\n` +
    `Действует до ${until} (${ttl} минут). Если вы не выполняли эту операцию, срочно сообщите администратору.\n\n` +
    `${SITE} — автоматическое сообщение.`;
  const html = shell({
    layout: 'card',
    heading: 'Подтверждение<br>операции',
    lead: `Подтвердите операцию <b style="color:#ffffff;">${esc(action)}</b> этим кодом.`,
    bodyHtml: codePanel(code, `Действует до ${until}`) +
      `<div style="padding-top:22px;max-width:400px;">${detailsTable(detailRows(meta, now))}</div>`,
    footNote: 'Если это были не вы — операция с ключами могла быть инициирована посторонним. Сообщите администратору.',
    preheader: `Код операции: ${code} · действует до ${until}`,
    design,
    kind: 'action',
    feedback: false,
  });
  return { subject, text, html };
}

function buildTest() {
  const subject = 'Проверка почты ACS · всё работает';
  const text = `Почтовый сервис ACS (Космоцентр МИРЭА) настроен верно. Это тестовое письмо из панели настроек.\n\n${SITE}` + feedbackText('photo', 'test');
  const html = shell({
    layout: 'hero',
    heading: 'Почта настроена ✓',
    lead: 'Почтовый сервис системы управления радиотелескопом настроен верно — письма отправляются.',
    bodyHtml: `<div style="font:400 13px/20px ${FONT};color:#8ea6b8;">Это тестовое сообщение из панели настроек.</div>`,
    footNote: 'Теперь система может отправлять коды двухфакторной аутентификации и уведомления.',
    preheader: 'Почтовый сервис ACS настроен верно',
    design: 'photo',
    kind: 'test',
  });
  return { subject, text, html };
}

function buildMaintenance(notice = {}) {
  const kind = String(notice.kind || 'scheduled');
  const labels = {
    scheduled: 'Запланированы технические работы',
    started: 'Технические работы начались',
    completed: 'Технические работы завершены',
    expired: 'Окно технических работ завершено',
  };
  const heading = labels[kind] || labels.scheduled;
  const subject = `[ACS] ${heading}: ${notice.start || ''} — ${notice.end || ''}`;
  const text = `${heading}\n\nПериод: ${notice.start || '—'} — ${notice.end || '—'} (${notice.timezone || TZ})\nПричина: ${notice.reason || 'Плановое обновление ACS'}\nВерсия: ${notice.version || '—'}\nКод обновления: ${notice.updateCode || '—'}\n\nВо время работ сайт и управление могут быть временно недоступны.` + feedbackText('photo', 'maintenance');
  const html = shell({
    layout: 'hero',
    heading,
    lead: esc(notice.reason || 'Плановое обновление ACS'),
    bodyHtml: detailsTable([
      ['Начало', notice.start || '—'],
      ['Окончание', notice.end || '—'],
      ['Версия', `${notice.version || '—'} · ${notice.updateCode || '—'}`],
    ], { line: '#1f3646' }) +
      `<div style="font:400 13px/20px ${FONT};color:#8ea6b8;padding-top:16px;">Во время окна обслуживания сайт и управление могут быть временно недоступны.</div>`,
    footNote: 'Уведомление отправлено всем активным зарегистрированным пользователям ACS.',
    preheader: `${heading}: ${notice.start || ''} — ${notice.end || ''}`,
    design: 'photo',
    kind: 'maintenance',
  });
  return { subject, text, html };
}

module.exports = {
  buildLoginCode,
  buildRegisterCode,
  buildAlreadyRegistered,
  buildActionCode,
  buildTest,
  buildMaintenance,
  shell,
  cardDesign,
  feedbackEnabled,
  describeDevice,
  fmtDateTime,
  fmtTime,
  esc,
};

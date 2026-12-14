// src/services/notices.js
// NOTICEBOARD1 — "Доска объявлений": technical works (and plain announcements) for every signed-in user.
// Only the accounts of canPublish() may publish. A work is announced (planned), started (active), then completed
// or cancelled; it names the sections of ACS
// that may misbehave meanwhile. The UI shell shows a banner on every page while a work is active, and a
// stronger one on the pages of the affected sections. E-mail announcements are designed (docs/NOTICEBOARD1.md)
// but not sent in this version.
'use strict';

const db = require('../db');

// Sections of ACS a work can affect. `nav` = the keys of the sidebar items (public/assets/shell19.js) that belong
// to the section, so the banner knows which pages to warn on. 'site' affects every page.
const SECTIONS = [
  { key: 'site',      label: 'Весь сайт ACS',                         nav: ['*'] },
  { key: 'auth',      label: 'Вход и подтверждение по почте (2FA)',   nav: [] },
  { key: 'dashboard', label: 'Dashboard',                             nav: ['dashboard'] },
  { key: 'control',   label: 'Управление антеннами',                  nav: ['control', 'nightcam'] },
  { key: 'observe',   label: 'Наблюдения и трекинг',                  nav: ['observe'] },
  { key: 'schedule',  label: 'Расписание и бронирование',             nav: ['schedule', 'bookings'] },
  { key: 'missions',  label: 'Миссии',                                nav: ['missions'] },
  { key: 'cameras',   label: 'Камеры',                                nav: ['cameras'] },
  { key: 'space',     label: 'ACS Space (карта спутников)',           nav: ['space'] },
  { key: 'sdr',       label: 'SDR: спектр, лаборатория, архив IQ',    nav: ['spectrum', 'lab', 'sdr'] },
  { key: 'meteor',    label: 'Meteor / пролёты',                      nav: ['meteor'] },
  { key: 'datasets',  label: 'Данные',                                nav: ['datasets'] },
  { key: 'scripts',   label: 'Скрипты',                               nav: ['scripts'] },
  { key: 'research',  label: 'Research Runtime и виртуальные серверы', nav: ['research', 'vps'] },
  { key: 'hub',       label: 'HUB, устройства, Wi‑Fi',                nav: ['nodecontrol', 'devices', 'wifi'] },
  { key: 'api',       label: 'HTTP API и Python SDK',                 nav: ['api', 'sdk'] },
  { key: 'mail',      label: 'Почта и уведомления',                   nav: [] },
];
const SECTION_KEYS = new Set(SECTIONS.map(s => s.key));
const IMPACTS = {
  degraded: 'Могут работать неисправно',
  unavailable: 'Недоступны',
  none: 'Работают как обычно',
};
const KINDS = new Set(['maintenance', 'info']);
const STATUSES = ['planned', 'active', 'completed', 'cancelled'];
const LIMITS = { title: 140, description: 4000, note: 2000 };

const now = () => Math.floor(Date.now() / 1000);

// Who may publish and close works: a fixed list of accounts, not a permission (the admin presets hold every
// permission and admins can grant any of them, which is exactly what must not open the board to others).
// ACS_NOTICE_PUBLISHERS="login1,login2" on the server replaces the default list.
const DEFAULT_PUBLISHERS = ['banan', 'korwillion'];
function publishers() {
  const raw = String(process.env.ACS_NOTICE_PUBLISHERS || '').trim();
  const list = raw ? raw.split(',') : DEFAULT_PUBLISHERS;
  return new Set(list.map(s => s.trim().toLowerCase()).filter(Boolean));
}
function canPublish(user) {
  return !!(user && user.username && user.enabled !== 0 && publishers().has(String(user.username).toLowerCase()));
}

function fail(code, status = 400) { const e = new Error(code); e.code = code; e.status = status; throw e; }

function cleanText(v, max, required, code) {
  const s = String(v ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  if (required && !s) fail(`${code}_required`);
  if (s.length > max) fail(`${code}_too_long`);
  return s;
}
function cleanTime(v, code) {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  // unix seconds between 2020 and 2100
  if (!Number.isInteger(n) || n < 1577836800 || n > 4102444800) fail(`${code}_invalid`);
  return n;
}
function cleanSections(v) {
  if (!Array.isArray(v) || !v.length) fail('sections_required');
  const out = [...new Set(v.map(String))];
  if (out.some(k => !SECTION_KEYS.has(k))) fail('section_unknown');
  return out.includes('site') ? ['site'] : out;   // the whole site already covers every section
}

function row(r) {
  if (!r) return null;
  let sections = [];
  try { sections = JSON.parse(r.sections_json || '[]'); } catch (_) { sections = []; }
  return {
    id: r.id, kind: r.kind, title: r.title, description: r.description,
    sections, impact: r.impact, status: r.status,
    planned_start_at: r.planned_start_at, planned_end_at: r.planned_end_at,
    started_at: r.started_at, ended_at: r.ended_at, result_note: r.result_note || null,
    created_at: r.created_at, updated_at: r.updated_at,
    created_by: r.created_by ? { id: r.created_by, username: r.creator_username || null, full_name: r.creator_full_name || null } : null,
    updated_by: r.updated_by ? { id: r.updated_by, username: r.updater_username || null } : null,
  };
}
const SELECT = `SELECT n.*, c.username AS creator_username, c.full_name AS creator_full_name, u.username AS updater_username
                FROM notices n LEFT JOIN users c ON c.id = n.created_by LEFT JOIN users u ON u.id = n.updated_by`;

function get(id) {
  return row(db.prepare(`${SELECT} WHERE n.id = ?`).get(Number(id)));
}
function mustGet(id) {
  const n = get(id);
  if (!n) fail('notice_not_found', 404);
  return n;
}

// Active first (newest start first), then planned (soonest first), then finished (newest end first).
function list({ status = null, limit = 100 } = {}) {
  const lim = Math.max(1, Math.min(500, Number(limit) || 100));
  const where = status && STATUSES.includes(status) ? 'WHERE n.status = ?' : '';
  const args = where ? [status] : [];
  return db.prepare(`${SELECT} ${where}
    ORDER BY CASE n.status WHEN 'active' THEN 0 WHEN 'planned' THEN 1 ELSE 2 END,
             CASE n.status WHEN 'active' THEN -COALESCE(n.started_at, 0)
                           WHEN 'planned' THEN COALESCE(n.planned_start_at, 4102444800)
                           ELSE -COALESCE(n.ended_at, n.updated_at) END,
             n.id DESC
    LIMIT ?`).all(...args, lim).map(row);
}

// What the banner needs on every page: active works and works planned to start within `horizonS`.
function current({ horizonS = 7 * 86400 } = {}) {
  const t = now();
  const rows = db.prepare(`${SELECT} WHERE n.status = 'active'
      OR (n.status = 'planned' AND (n.planned_start_at IS NULL OR n.planned_start_at <= ?))
    ORDER BY CASE n.status WHEN 'active' THEN 0 ELSE 1 END, COALESCE(n.started_at, n.planned_start_at, n.created_at)`).all(t + horizonS).map(row);
  return { now: t, active: rows.filter(r => r.status === 'active'), planned: rows.filter(r => r.status === 'planned'),
           sections: SECTIONS.map(({ key, label, nav }) => ({ key, label, nav })) };
}

function create(input = {}, userId = null) {
  const kind = KINDS.has(input.kind) ? input.kind : 'maintenance';
  const title = cleanText(input.title, LIMITS.title, true, 'title');
  if (title.length < 3) fail('title_too_short');
  const description = cleanText(input.description, LIMITS.description, false, 'description');
  const sections = cleanSections(input.sections);
  const impact = Object.hasOwn(IMPACTS, input.impact) ? input.impact : 'degraded';
  const ps = cleanTime(input.planned_start_at, 'planned_start_at');
  const pe = cleanTime(input.planned_end_at, 'planned_end_at');
  if (ps && pe && pe <= ps) fail('planned_end_before_start');
  const startNow = input.status === 'active' || input.start_now === true;
  const t = now();
  const info = db.prepare(`INSERT INTO notices(kind,title,description,sections_json,impact,status,planned_start_at,planned_end_at,
      started_at,created_by,updated_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(kind, title, description, JSON.stringify(sections), impact, startNow ? 'active' : 'planned', ps, pe,
         startNow ? t : null, userId, userId, t, t);
  return get(info.lastInsertRowid);
}

// Edit what was announced. Status changes go through start/complete/cancel; a finished work keeps its
// times, only its texts can still be corrected.
function update(id, patch = {}, userId = null) {
  const n = mustGet(id);
  const finished = n.status === 'completed' || n.status === 'cancelled';
  const next = { ...n };
  if (patch.title !== undefined) {
    next.title = cleanText(patch.title, LIMITS.title, true, 'title');
    if (next.title.length < 3) fail('title_too_short');
  }
  if (patch.description !== undefined) next.description = cleanText(patch.description, LIMITS.description, false, 'description');
  if (patch.result_note !== undefined) next.result_note = cleanText(patch.result_note, LIMITS.note, false, 'result_note') || null;
  if (!finished) {
    if (patch.sections !== undefined) next.sections = cleanSections(patch.sections);
    if (patch.impact !== undefined) { if (!Object.hasOwn(IMPACTS, patch.impact)) fail('impact_invalid'); next.impact = patch.impact; }
    if (patch.kind !== undefined) { if (!KINDS.has(patch.kind)) fail('kind_invalid'); next.kind = patch.kind; }
    if (patch.planned_start_at !== undefined) next.planned_start_at = cleanTime(patch.planned_start_at, 'planned_start_at');
    if (patch.planned_end_at !== undefined) next.planned_end_at = cleanTime(patch.planned_end_at, 'planned_end_at');
    if (next.planned_start_at && next.planned_end_at && next.planned_end_at <= next.planned_start_at) fail('planned_end_before_start');
  } else if (['sections', 'impact', 'kind', 'planned_start_at', 'planned_end_at'].some(k => patch[k] !== undefined)) {
    fail('notice_finished', 409);
  }
  db.prepare(`UPDATE notices SET kind=?, title=?, description=?, sections_json=?, impact=?, planned_start_at=?, planned_end_at=?,
      result_note=?, updated_by=?, updated_at=? WHERE id=?`)
    .run(next.kind, next.title, next.description, JSON.stringify(next.sections), next.impact, next.planned_start_at, next.planned_end_at,
         next.result_note, userId, now(), n.id);
  return get(n.id);
}

function transition(id, to, { note, userId, at } = {}) {
  const n = mustGet(id);
  const allowed = { active: ['planned'], completed: ['active', 'planned'], cancelled: ['planned', 'active'] }[to];
  if (!allowed || !allowed.includes(n.status)) fail(`cannot_${to === 'active' ? 'start' : to === 'completed' ? 'complete' : 'cancel'}_${n.status}`, 409);
  const t = now();
  const when = cleanTime(at, 'at') || t;
  if (when > t + 60) fail('time_in_future');
  const resultNote = note !== undefined ? (cleanText(note, LIMITS.note, false, 'result_note') || null) : n.result_note;
  if (to === 'active') {
    db.prepare("UPDATE notices SET status='active', started_at=?, updated_by=?, updated_at=? WHERE id=?").run(when, userId, t, n.id);
  } else {
    // completing a work that was never marked as started: it began at its announced start (or now)
    const started = n.started_at || (to === 'completed' ? (n.planned_start_at && n.planned_start_at <= when ? n.planned_start_at : when) : null);
    if (started && when < started) fail('end_before_start');
    db.prepare('UPDATE notices SET status=?, started_at=?, ended_at=?, result_note=?, updated_by=?, updated_at=? WHERE id=?')
      .run(to, started, when, resultNote, userId, t, n.id);
  }
  return get(n.id);
}
const start = (id, opts) => transition(id, 'active', opts);
const complete = (id, opts) => transition(id, 'completed', opts);
const cancel = (id, opts) => transition(id, 'cancelled', opts);

// Delete = a mistake (a duplicate, a typo in a planned work). An active work must be completed or cancelled first.
function remove(id) {
  const n = mustGet(id);
  if (n.status === 'active') fail('notice_active', 409);
  db.prepare('DELETE FROM notices WHERE id = ?').run(n.id);
  return n;
}

function catalog() {
  return { sections: SECTIONS.map(({ key, label, nav }) => ({ key, label, nav })), impacts: IMPACTS, statuses: STATUSES, limits: LIMITS };
}

module.exports = { SECTIONS, IMPACTS, STATUSES, LIMITS, canPublish, publishers, catalog, list, current, get, create, update, start, complete, cancel, remove };

'use strict';
// ACS B280 SATNOTIFY1: satellite subscriptions and result e-mails.
//
// Users press "Следить" on a satellite in ACS Space. When a Meteor pass of that
// satellite ends (image received, not captured, missed, failed) or a tracking
// session on it ends, every subscriber with an e-mail address gets one letter.
// Missions are not tied to a satellite, so their result goes to the mission's
// owner. A poller reads the finished work (Space and HUB Meteor jobs over the
// existing internal APIs, tracking sessions and missions from the DB); one row
// per event in notification_log makes every letter go out at most once, and
// work finished before this service first started is never mailed.
const db = require('../db');
const log = require('../util/logger');
const mailer = require('./mailer');
const templates = require('./emailTemplates');

const OBJECT_RE = /^satellite:[1-9]\d{0,8}$/;
const POLL_MS = 60000;
const MAX_AGE_MS = 6 * 3600 * 1000;          // never mail work older than this
const METEOR_TERMINAL = new Set(['decoded', 'no_images', 'no_lock', 'missed', 'decode_failed', 'failed', 'interrupted', 'incomplete', 'cancelled']);
const SESSION_TERMINAL = new Set(['completed', 'cancelled', 'failed']);
const SINCE_KEY = 'notify.since_ms';

function nowMs() { return Date.now(); }

function ensureSchema() {
  db.exec(`CREATE TABLE IF NOT EXISTS satellite_subscriptions (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    object_id TEXT NOT NULL,
    name TEXT,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, object_id)
  );
  CREATE INDEX IF NOT EXISTS idx_satsub_object ON satellite_subscriptions(object_id);
  CREATE TABLE IF NOT EXISTS notification_log (
    event_key TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    object_id TEXT,
    created_at INTEGER NOT NULL,
    recipients INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL,
    detail TEXT
  );`);
}

// ── subscriptions ────────────────────────────────────────────────────────
function validObject(id) { return OBJECT_RE.test(String(id || '')); }

function list(userId) {
  ensureSchema();
  return db.prepare('SELECT object_id, name, created_at FROM satellite_subscriptions WHERE user_id=? ORDER BY created_at DESC').all(userId);
}

function subscribe(userId, objectId, name) {
  ensureSchema();
  if (!validObject(objectId)) throw Object.assign(new Error('object_id_invalid'), { status: 400 });
  const count = db.prepare('SELECT COUNT(*) AS n FROM satellite_subscriptions WHERE user_id=?').get(userId).n;
  const exists = db.prepare('SELECT 1 FROM satellite_subscriptions WHERE user_id=? AND object_id=?').get(userId, objectId);
  if (!exists && count >= 50) throw Object.assign(new Error('subscription_limit_exceeded'), { status: 400 });
  db.prepare(`INSERT INTO satellite_subscriptions (user_id, object_id, name, created_at) VALUES (?,?,?,?)
    ON CONFLICT(user_id, object_id) DO UPDATE SET name=COALESCE(excluded.name, satellite_subscriptions.name)`)
    .run(userId, objectId, name ? String(name).slice(0, 120) : null, Math.floor(nowMs() / 1000));
  return { ok: true, object_id: objectId };
}

function unsubscribe(userId, objectId) {
  ensureSchema();
  if (!validObject(objectId)) throw Object.assign(new Error('object_id_invalid'), { status: 400 });
  db.prepare('DELETE FROM satellite_subscriptions WHERE user_id=? AND object_id=?').run(userId, objectId);
  return { ok: true, object_id: objectId };
}

function subscribers(objectId) {
  ensureSchema();
  return db.prepare(`SELECT u.id, u.username, u.full_name, u.email FROM satellite_subscriptions s
    JOIN users u ON u.id = s.user_id
    WHERE s.object_id=? AND u.enabled=1 AND u.email IS NOT NULL AND TRIM(u.email) <> ''`).all(objectId);
}

function userById(id) {
  if (!id) return null;
  return db.prepare("SELECT id, username, full_name, email FROM users WHERE id=? AND enabled=1 AND email IS NOT NULL AND TRIM(email) <> ''").get(id) || null;
}

// ── letters ──────────────────────────────────────────────────────────────
const METEOR_REASON = {
  no_lock: 'LRPT не захвачен: сигнал спутника слишком слабый',
  no_images: 'Кадры приняты, но SatDump не собрал изображений',
  missed: 'Пролёт пропущен',
  decode_failed: 'Ошибка декодирования',
  failed: 'Ошибка записи',
  interrupted: 'Запись прервана',
  incomplete: 'Запись неполная',
  cancelled: 'Остановлено оператором',
};
const SESSION_LABEL = { completed: 'завершено', cancelled: 'остановлено', failed: 'прервано с ошибкой' };
const MISSION_LABEL = { completed: 'завершена', cancelled: 'отменена', failed: 'не выполнена' };

function fmt(ms) { return ms ? templates.fmtDateTime(new Date(ms)) : '-'; }
function site() { return String(process.env.ACS_PUBLIC_URL || 'https://radio.rtymirea.ru').replace(/\/+$/, ''); }

function letter({ subject, heading, lead, rows, link, linkText, kind, footNote }) {
  const esc = templates.esc;
  const button = link ? `<div style="padding-top:18px;"><a href="${esc(link)}" style="display:inline-block;background:#2f80ed;color:#ffffff;text-decoration:none;font:600 14px/20px Arial,sans-serif;padding:10px 18px;border-radius:6px;">${esc(linkText || 'Открыть в ACS')}</a></div>` : '';
  const body = rows.filter(r => r && r[1] != null && r[1] !== '')
    .map(([k, v]) => `<tr><td style="padding:8px 0;border-top:1px solid #1f3646;font:400 13px/18px Arial,sans-serif;color:#8ea6b8;width:150px;">${esc(k)}</td><td style="padding:8px 0;border-top:1px solid #1f3646;font:500 13px/18px Arial,sans-serif;color:#e8f0f7;">${esc(String(v))}</td></tr>`).join('');
  const html = templates.shell({
    layout: 'hero', heading: esc(heading), lead: esc(lead),
    bodyHtml: `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${body}</table>${button}`,
    footNote: esc(footNote || 'Вы получили это письмо, потому что следите за спутником в ACS Space. Отписаться: ACS Space → спутник → «Следить».'),
    preheader: lead, design: 'photo', kind, feedback: false,
  });
  const text = `${heading}\n\n${lead}\n\n` + rows.filter(r => r && r[1] != null && r[1] !== '').map(([k, v]) => `${k}: ${v}`).join('\n') +
    (link ? `\n\n${linkText || 'Открыть'}: ${link}` : '') + `\n\n${footNote || 'Отписаться: ACS Space → спутник → «Следить».'}`;
  return { subject, html, text };
}

function meteorLetter(job) {
  const name = job.name || job.object_id;
  const ok = job.state === 'decoded';
  const imgs = Array.isArray(job.images) ? job.images.length : 0;
  const when = job.aos || job.start || job.started_at;
  const reason = ok ? null : (METEOR_REASON[job.state] || job.state) + (job.error && job.state !== 'no_lock' ? ` (${String(job.error).slice(0, 160)})` : '');
  return letter({
    subject: ok ? `[ACS] Снимок ${name} получен · ${fmt(when)}` : `[ACS] ${name}: снимок не получен · ${fmt(when)}`,
    heading: ok ? `Снимок ${name} получен` : `${name}: снимок не получен`,
    lead: ok ? 'Станция приняла и расшифровала пролёт спутника. Снимки уже в галерее.' : reason,
    rows: [
      ['Спутник', `${name} (${job.object_id})`],
      ['Пролёт', `${fmt(job.aos || job.start)} - ${fmt(job.los || job.end)}`],
      ['Макс. высота', Number.isFinite(Number(job.max_el_deg)) ? `${Number(job.max_el_deg).toFixed(0)}°` : null],
      ['Приёмник', job.receiver_id ? `${job.node === 'hub' ? 'HUB · ' : ''}${job.receiver_id}` : null],
      ['Частота', job.frequency_hz ? `${(Number(job.frequency_hz) / 1e6).toFixed(3)} МГц` : null],
      ['Снимков', ok ? imgs || null : null],
      ['Причина', ok ? null : reason],
    ],
    link: `${site()}/space/${ok ? 'meteor-gallery' : 'meteor'}`,
    linkText: ok ? 'Открыть галерею' : 'Открыть журнал приёма',
    kind: 'meteor',
  });
}

function sessionLetter(s, params, summary) {
  const name = params.name || params.object_id;
  const label = SESSION_LABEL[s.status] || s.status;
  const dur = s.ended_at && s.started_at ? Math.max(0, s.ended_at - s.started_at) : null;
  const acc = summary && summary.samples ? summary : null;
  return letter({
    subject: `[ACS] Сопровождение ${name} ${label}`,
    heading: `Сопровождение ${name} ${label}`,
    lead: s.status === 'completed' ? 'Антенна сопровождала спутник до конца сеанса.' : (s.error ? `Причина: ${String(s.error).slice(0, 200)}` : 'Сеанс сопровождения закончился раньше плана.'),
    rows: [
      ['Спутник', `${name} (${params.object_id})`],
      ['Антенна', params.post_id || null],
      ['Начало', fmt(s.started_at * 1000)],
      ['Конец', fmt((s.ended_at || 0) * 1000)],
      ['Длительность', dur != null ? `${Math.floor(dur / 60)} мин ${dur % 60} с` : null],
      ['Точность (средняя)', acc ? `${acc.mean_error_deg.toFixed(2)}°` : null],
      ['Точность (макс.)', acc ? `${acc.max_error_deg.toFixed(2)}°` : null],
      ['На спутнике', acc ? `${Math.round(acc.on_target_pct)}% времени (ошибка ≤ ${acc.on_target_threshold_deg}°)` : null],
    ],
    link: `${site()}/space/`, linkText: 'Открыть ACS Space', kind: 'tracking',
  });
}

function missionLetter(m) {
  const label = MISSION_LABEL[m.status] || m.status;
  return letter({
    subject: `[ACS] Миссия «${m.name}» ${label}`,
    heading: `Миссия «${m.name}» ${label}`,
    lead: m.status === 'completed' ? 'Миссия выполнена, отчёт сформирован.' : (m.failure_reason ? `Причина: ${String(m.failure_reason).slice(0, 200)}` : 'Миссия не была выполнена до конца.'),
    rows: [
      ['Миссия', `#${m.id} ${m.name}`],
      ['Начало', fmt((m.started_at || 0) * 1000)],
      ['Конец', fmt((m.ended_at || 0) * 1000)],
    ],
    link: `${site()}/missions`, linkText: 'Открыть миссии', kind: 'mission',
    footNote: 'Вы получили это письмо как автор миссии в ACS.',
  });
}

// ── delivery ─────────────────────────────────────────────────────────────
function claim(eventKey, kind, objectId, status, detail = null) {
  const r = db.prepare('INSERT OR IGNORE INTO notification_log (event_key, kind, object_id, created_at, status, detail) VALUES (?,?,?,?,?,?)')
    .run(eventKey, kind, objectId || null, Math.floor(nowMs() / 1000), status, detail);
  return r.changes === 1;
}

async function deliver(eventKey, kind, objectId, recipients, build, send = mailer.sendMail) {
  if (!claim(eventKey, kind, objectId, 'sending')) return { skipped: 'already_sent' };
  let sent = 0; const errors = [];
  if (recipients.length) {
    const msg = build();
    for (const u of recipients) {
      try { await send({ to: u.email, ...msg, headers: { 'X-ACS-Mail-Type': 'notify-' + kind } }); sent++; }
      catch (e) { errors.push(String(e.message || e).slice(0, 120)); }
    }
  }
  db.prepare('UPDATE notification_log SET status=?, recipients=?, detail=? WHERE event_key=?')
    .run(errors.length && !sent ? 'failed' : 'sent', sent, errors.length ? errors.join('; ').slice(0, 500) : null, eventKey);
  return { sent, errors };
}

function sinceMs() {
  ensureSchema();
  const row = db.prepare('SELECT value FROM app_settings WHERE key=?').get(SINCE_KEY);
  if (row && Number(row.value) > 0) return Number(row.value);
  const v = nowMs();
  db.prepare('INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)').run(SINCE_KEY, String(v));
  return v;
}

function fresh(endMs, since) { return endMs && endMs >= since && endMs >= nowMs() - MAX_AGE_MS; }

async function processMeteorJobs(jobs, { send } = {}) {
  const since = sinceMs(); const out = [];
  for (const j of jobs || []) {
    if (!j || !METEOR_TERMINAL.has(j.state) || !validObject(j.object_id) || !j.id) continue;
    const end = Number(j.ended_at || j.los || j.end || 0);
    if (!fresh(end, since)) continue;
    const key = 'meteor:' + (j.node === 'hub' ? 'hub:' : 'space:') + j.id;
    out.push(await deliver(key, 'meteor', j.object_id, subscribers(j.object_id), () => meteorLetter(j), send));
  }
  return out;
}

async function processSessions({ send, summarize } = {}) {
  const since = Math.floor(sinceMs() / 1000);
  const rows = db.prepare(`SELECT id, user_id, target_type, target_params, started_at, ended_at, status, error FROM tracking_sessions
    WHERE target_type='satellite' AND status IN ('completed','cancelled','failed') AND ended_at >= ? ORDER BY ended_at`).all(since);
  const out = [];
  for (const s of rows) {
    if (!SESSION_TERMINAL.has(s.status) || !fresh(s.ended_at * 1000, since * 1000)) continue;
    let p = {}; try { p = JSON.parse(s.target_params || '{}'); } catch (_) {}
    if (!validObject(p.object_id)) continue;
    let summary = null; try { summary = summarize ? summarize(s.id) : null; } catch (_) {}
    out.push(await deliver('tracking:' + s.id, 'tracking', p.object_id, subscribers(p.object_id), () => sessionLetter(s, p, summary), send));
  }
  return out;
}

async function processMissions({ send } = {}) {
  const since = Math.floor(sinceMs() / 1000);
  const rows = db.prepare(`SELECT id, name, user_id, status, started_at, ended_at, failure_reason FROM missions
    WHERE status IN ('completed','cancelled','failed') AND ended_at >= ? ORDER BY ended_at`).all(since);
  const out = [];
  for (const m of rows) {
    if (!fresh(m.ended_at * 1000, since * 1000)) continue;
    const owner = userById(m.user_id);
    out.push(await deliver('mission:' + m.id + ':' + m.status, 'mission', null, owner ? [owner] : [], () => missionLetter(m), send));
  }
  return out;
}

function start({ fetchSpaceJobs, fetchHubJobs, summarize, intervalMs = POLL_MS } = {}) {
  if (process.env.ACS_SAT_NOTIFY === '0') return { stop() {} };
  ensureSchema(); sinceMs();
  let busy = false;
  const run = async () => {
    if (busy) return; busy = true;
    try {
      const jobs = [];
      for (const f of [fetchSpaceJobs, fetchHubJobs]) {
        if (!f) continue;
        try { jobs.push(...(await f()) || []); } catch (_) { /* Space or HUB offline: next poll */ }
      }
      await processMeteorJobs(jobs);
      await processSessions({ summarize });
      await processMissions();
    } catch (e) { log.warn('[satnotify] ' + (e.message || e)); }
    finally { busy = false; }
  };
  const timer = setInterval(run, intervalMs); timer.unref?.();
  const first = setTimeout(run, 15000); first.unref?.();
  return { stop() { clearInterval(timer); clearTimeout(first); }, run };
}

module.exports = { ensureSchema, list, subscribe, unsubscribe, subscribers, processMeteorJobs, processSessions, processMissions,
  meteorLetter, sessionLetter, missionLetter, start, validObject };

// src/services/inventory.js
// B391 INVENTORY1 — «Инвентарь»: every item with a yellow ACS sticker has a card.
// The card's state is never typed by hand: it follows from the journal (inv_events), which is
// append-only. Two independent signs: health (ok | broken | repair) and where the item is
// (in place | held by a user). Numbers are issued by printed stickers: a reserve number is
// activated when the sticker is put on a real thing.
// B392 INVENTORY2 — «about» (what the thing is, in plain words) and the card a stranger sees
// after scanning the sticker: the thing itself, without people, places or serial numbers.
// B393 INVENTORY3 — a card created by mistake can be deleted by an administrator.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const db = require('../db');
const roles = require('../auth/roles');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS inv_items (
  number       TEXT PRIMARY KEY,                  -- ACS-NT-001
  category     TEXT NOT NULL,                     -- NT
  seq          INTEGER NOT NULL,                  -- 1
  name         TEXT NOT NULL DEFAULT '',
  state        TEXT NOT NULL DEFAULT 'reserve',   -- reserve | active | retired
  health       TEXT NOT NULL DEFAULT 'ok',        -- ok | broken | repair
  holder_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  holder_name  TEXT NOT NULL DEFAULT '',
  holder_until TEXT NOT NULL DEFAULT '',          -- free text date the holder promised
  place        TEXT NOT NULL DEFAULT '',
  responsible  TEXT NOT NULL DEFAULT '',
  model        TEXT NOT NULL DEFAULT '',
  serial       TEXT NOT NULL DEFAULT '',
  sticker      TEXT NOT NULL DEFAULT '',          -- rack | device | flag
  note         TEXT NOT NULL DEFAULT '',
  about        TEXT NOT NULL DEFAULT '',          -- B392: what it is, shown to anyone who scans
  needs_check  INTEGER NOT NULL DEFAULT 0,        -- imported as «уточнить»
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_inv_items_cat ON inv_items(category, seq);
CREATE TABLE IF NOT EXISTS inv_events (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  number       TEXT NOT NULL REFERENCES inv_items(number) ON DELETE CASCADE,
  type         TEXT NOT NULL,
  text         TEXT NOT NULL DEFAULT '',
  author_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  author_name  TEXT NOT NULL DEFAULT '',
  at           INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_inv_events_number ON inv_events(number, id);
CREATE TABLE IF NOT EXISTS inv_parts (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  number       TEXT NOT NULL REFERENCES inv_items(number) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  UNIQUE(number, name)
);
`;
// This module is loaded while the server starts: a failure here must never keep ACS from starting.
try {
  db.exec(SCHEMA);
  // B392: a station that already runs B391 has the table without the new column.
  if (!db.prepare('PRAGMA table_info(inv_items)').all().some(c => c.name === 'about')) {
    db.exec("ALTER TABLE inv_items ADD COLUMN about TEXT NOT NULL DEFAULT ''");
  }
} catch (e) { console.error('[inventory] schema failed:', e.message); }

const CATEGORIES = [
  { key: 'RK', title: 'Стойки и шкафы' },
  { key: 'NT', title: 'Серверы, NAS, сеть' },
  { key: 'IZ', title: 'Измерительные приборы' },
  { key: 'RF', title: 'SDR, МШУ, облучатели' },
  { key: 'AN', title: 'Антенны и ОПУ' },
  { key: 'PW', title: 'Питание' },
  { key: 'PC', title: 'Компьютеры' },
  { key: 'TL', title: 'Инструмент' },
  { key: 'CB', title: 'Кабели' },
  { key: 'KM', title: 'Камеры и NVR' },
];
const CATEGORY_KEYS = new Set(CATEGORIES.map(c => c.key));
const NUMBER_RE = /^ACS-([A-Z]{2})-(\d{3})$/;
const HEALTH = { ok: 'Исправно', broken: 'Неисправно', repair: 'В ремонте' };
const STATES = { reserve: 'Запас', active: 'В работе', retired: 'Списано' };
const LIMITS = { name: 120, text: 500, place: 120, responsible: 120, model: 120, serial: 80, note: 500, about: 300, until: 40 };

// right: who may add the record; text/place: which field the record requires.
const EVENT_TYPES = {
  created:       { title: 'Заведена' },
  edited:        { title: 'Карточка изменена' },
  inspect_ok:    { title: 'Осмотр: исправно', right: 'log' },
  fault:         { title: 'Неисправность',    right: 'log', text: true },
  repair_start:  { title: 'Взят в ремонт',    right: 'edit' },
  repair_done:   { title: 'Починен',          right: 'edit', text: true },
  take:          { title: 'Взял',             right: 'log' },
  return:        { title: 'Вернул',           right: 'log' },
  move:          { title: 'Перенесён',        right: 'log', place: true },
  part_replaced: { title: 'Замена части',     right: 'log', text: true },
  note:          { title: 'Заметка',          right: 'log', text: true },
  retire:        { title: 'Списан',           right: 'admin', text: true },
};

const now = () => Math.floor(Date.now() / 1000);
function fail(code, status = 400) { const e = new Error(code); e.code = code; e.status = status; return e; }
const clean = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

// What a user may do. Ranks, not permission keys: user_permissions is stored per user, so a
// new key would reach nobody without a migration; ranks work for every existing account.
function rights(user) {
  return {
    view: roles.isAtLeast(user, 'viewer'),
    log: roles.isAtLeast(user, 'engineer'),
    edit: roles.isAtLeast(user, 'manager'),
    admin: roles.isAtLeast(user, 'admin'),
  };
}

// 'acs-nt-001', 'NT-001', 'nt001' → 'ACS-NT-001'; anything else → null.
function normalizeNumber(raw) {
  const m = String(raw || '').trim().toUpperCase().match(/^(?:ACS-?)?([A-Z]{2})-?(\d{1,3})$/);
  if (!m || !CATEGORY_KEYS.has(m[1])) return null;
  return `ACS-${m[1]}-${m[2].padStart(3, '0')}`;
}

function row(number) { return db.prepare('SELECT * FROM inv_items WHERE number = ?').get(number) || null; }
function view(r) {
  return {
    number: r.number, category: r.category, name: r.name, state: r.state, health: r.health,
    holder: r.holder_id ? { id: r.holder_id, name: r.holder_name, until: r.holder_until } : null,
    place: r.place, responsible: r.responsible, model: r.model, serial: r.serial,
    sticker: r.sticker, note: r.note, about: r.about || '', needs_check: !!r.needs_check, updated_at: r.updated_at,
  };
}
function addEventRow(number, type, text, user, at) {
  db.prepare('INSERT INTO inv_events (number, type, text, author_id, author_name, at) VALUES (?,?,?,?,?,?)')
    .run(number, type, text || '', user?.id ?? null, user?.username || '', at);
}

function list({ q = '', category = '', state = '', health = '', held = false, limit = 500 } = {}) {
  const where = []; const args = [];
  if (category && CATEGORY_KEYS.has(category)) { where.push('category = ?'); args.push(category); }
  if (state && STATES[state]) { where.push('state = ?'); args.push(state); }
  if (health && HEALTH[health]) { where.push("health = ? AND state = 'active'"); args.push(health); }
  if (held) where.push('holder_id IS NOT NULL');
  const text = clean(q, 80).toLowerCase();
  let rows = db.prepare(`SELECT * FROM inv_items ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY category, seq`).all(...args);
  if (text) {
    const direct = normalizeNumber(text);
    // SQLite lower() does not fold Cyrillic, so the text search is done here.
    rows = rows.filter(r => r.number === direct || [r.number, r.name, r.serial, r.model, r.place, r.about].some(v => String(v).toLowerCase().includes(text)));
  }
  return rows.slice(0, Math.max(1, Math.min(1000, Number(limit) || 500))).map(view);
}

function summary() {
  const one = sql => db.prepare(sql).get().n;
  return {
    active: one("SELECT COUNT(*) n FROM inv_items WHERE state='active'"),
    reserve: one("SELECT COUNT(*) n FROM inv_items WHERE state='reserve'"),
    broken: one("SELECT COUNT(*) n FROM inv_items WHERE state='active' AND health<>'ok'"),
    held: one('SELECT COUNT(*) n FROM inv_items WHERE holder_id IS NOT NULL'),
    needs_check: one("SELECT COUNT(*) n FROM inv_items WHERE state='active' AND needs_check=1"),
  };
}

function get(number) {
  const r = row(number);
  if (!r) return null;
  return {
    ...view(r),
    parts: db.prepare('SELECT name FROM inv_parts WHERE number = ? ORDER BY id').all(number).map(p => p.name),
    events: db.prepare('SELECT id, type, text, author_name, at FROM inv_events WHERE number = ? ORDER BY id DESC LIMIT 100').all(number)
      .map(e => ({ ...e, title: EVENT_TYPES[e.type]?.title || e.type })),
  };
}

// The next number of every category that no sticker has used yet (a hint for a hand-written sticker).
function nextFree() {
  const out = {};
  for (const c of CATEGORIES) {
    const seq = db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 n FROM inv_items WHERE category = ?').get(c.key).n;
    out[c.key] = seq <= 999 ? `ACS-${c.key}-${String(seq).padStart(3, '0')}` : null;
  }
  return out;
}

// What anyone sees after scanning the sticker, signed in or not: the thing itself — its name,
// what it is, whether it works, its parts, and the dates of the last journal records.
// Never: where it stands, who answers for it, who holds it, serial numbers, journal texts and
// authors, the internal note. A reserve number says nothing: its name is only a plan.
function publicCard(number) {
  const r = number ? row(number) : null;
  const card = { number, known: !!r && r.state !== 'reserve', retired: !!r && r.state === 'retired' };
  if (!card.known) return card;
  card.item = {
    name: r.name, about: r.about || '', model: r.model,
    category: CATEGORIES.find(c => c.key === r.category)?.title || r.category,
    health: r.health, health_title: HEALTH[r.health] || r.health, held: !!r.holder_id,
    parts: db.prepare('SELECT name FROM inv_parts WHERE number = ? ORDER BY id').all(number).map(p => p.name),
    events: db.prepare('SELECT type, at FROM inv_events WHERE number = ? ORDER BY id DESC LIMIT 5').all(number)
      .map(e => ({ title: EVENT_TYPES[e.type]?.title || e.type, at: e.at })),
  };
  return card;
}

const addEvent = db.transaction((number, body, user) => {
  const r = row(number);
  if (!r) throw fail('item_not_found', 404);
  const type = String(body?.type || '');
  const spec = EVENT_TYPES[type];
  if (!spec || !spec.right) throw fail('event_type_unknown');
  const may = rights(user);
  if (!may[spec.right]) throw fail('inventory_right_required', 403);
  if (r.state !== 'active') throw fail(r.state === 'reserve' ? 'item_not_activated' : 'item_retired', 409);
  const text = clean(body.text, LIMITS.text);
  if (spec.text && text.length < 3) throw fail('text_required');
  const at = now();
  const set = { updated_at: at };
  if (type === 'inspect_ok' || type === 'repair_done') set.health = 'ok';
  if (type === 'fault') set.health = 'broken';
  if (type === 'repair_start') set.health = 'repair';
  if (type === 'take') {
    if (r.holder_id) throw fail('item_already_taken', 409);
    Object.assign(set, { holder_id: user.id, holder_name: user.username || '', holder_until: clean(body.until, LIMITS.until) });
  }
  if (type === 'return') {
    if (!r.holder_id) throw fail('item_not_taken', 409);
    if (r.holder_id !== user.id && !may.edit) throw fail('only_holder_returns', 403);
    Object.assign(set, { holder_id: null, holder_name: '', holder_until: '' });
  }
  let line = text;
  if (type === 'move') {
    const place = clean(body.place, LIMITS.place);
    if (place.length < 2) throw fail('place_required');
    set.place = place;
    line = [place, text].filter(Boolean).join(' · ');
  }
  if (type === 'take' && set.holder_until) line = [`до ${set.holder_until}`, text].filter(Boolean).join(' · ');
  if (type === 'retire') set.state = 'retired';
  const keys = Object.keys(set);
  db.prepare(`UPDATE inv_items SET ${keys.map(k => k + ' = ?').join(', ')} WHERE number = ?`).run(...keys.map(k => set[k]), number);
  addEventRow(number, type, line, user, at);
  return get(number);
});

// A reserve sticker put on a real thing. A number that is not in the table yet (a blank sticker
// from a reserve sheet) is created here, so the journal and the stickers never disagree.
const activate = db.transaction((number, body, user) => {
  if (!rights(user).edit) throw fail('inventory_right_required', 403);
  const m = String(number || '').match(NUMBER_RE);
  if (!m || !CATEGORY_KEYS.has(m[1])) throw fail('number_invalid');
  const existing = row(number);
  if (existing && existing.state !== 'reserve') throw fail('item_already_activated', 409);
  const name = clean(body?.name ?? existing?.name, LIMITS.name);
  if (name.length < 2) throw fail('name_required');
  const at = now();
  const fields = {
    name, place: clean(body?.place, LIMITS.place), responsible: clean(body?.responsible, LIMITS.responsible),
    model: clean(body?.model, LIMITS.model), serial: clean(body?.serial, LIMITS.serial),
    about: clean(body?.about, LIMITS.about),
  };
  if (existing) {
    db.prepare("UPDATE inv_items SET name=?, place=?, responsible=?, model=?, serial=?, about=?, state='active', health='ok', note='', needs_check=0, updated_at=? WHERE number=?")
      .run(fields.name, fields.place, fields.responsible, fields.model, fields.serial, fields.about, at, number);
  } else {
    db.prepare("INSERT INTO inv_items (number, category, seq, name, state, place, responsible, model, serial, about, sticker, created_at, updated_at) VALUES (?,?,?,?,'active',?,?,?,?,?,?,?,?)")
      .run(number, m[1], Number(m[2]), fields.name, fields.place, fields.responsible, fields.model, fields.serial, fields.about,
        m[1] === 'CB' ? 'flag' : (m[1] === 'RK' || m[1] === 'AN') ? 'rack' : 'device', at, at);
  }
  addEventRow(number, 'created', fields.place, user, at);
  return get(number);
});

const EDITABLE = ['name', 'place', 'responsible', 'model', 'serial', 'note', 'about'];
const update = db.transaction((number, body, user) => {
  if (!rights(user).edit) throw fail('inventory_right_required', 403);
  const r = row(number);
  if (!r) throw fail('item_not_found', 404);
  const set = {};
  const changed = [];
  for (const key of EDITABLE) {
    if (body?.[key] === undefined) continue;
    const value = clean(body[key], LIMITS[key]);
    if (key === 'name' && value.length < 2) throw fail('name_required');
    if (value !== r[key]) { set[key] = value; changed.push(key); }
  }
  if (body?.needs_check !== undefined && (body.needs_check ? 1 : 0) !== r.needs_check) { set.needs_check = body.needs_check ? 1 : 0; changed.push('needs_check'); }
  if (Array.isArray(body?.parts)) {
    const parts = [...new Set(body.parts.map(p => clean(p, 60)).filter(Boolean))].slice(0, 60);
    db.prepare('DELETE FROM inv_parts WHERE number = ?').run(number);
    const ins = db.prepare('INSERT INTO inv_parts (number, name) VALUES (?, ?)');
    for (const p of parts) ins.run(number, p);
    changed.push('parts');
  }
  if (!changed.length) return get(number);
  set.updated_at = now();
  const all = Object.keys(set);
  db.prepare(`UPDATE inv_items SET ${all.map(k => k + ' = ?').join(', ')} WHERE number = ?`).run(...all.map(k => set[k]), number);
  if (r.state === 'active') addEventRow(number, 'edited', changed.join(', '), user, set.updated_at);
  return get(number);
});

// A card created by mistake. Unlike «Списать» (the thing is gone, its history stays and the number
// is never reused) this erases the card with its journal and parts. A sticker that was printed
// in advance goes back to the reserve under its planned name; any other number becomes free.
function plannedReserve(number, file = path.join(__dirname, 'inventory-seed.json')) {
  try {
    const it = JSON.parse(fs.readFileSync(file, 'utf8')).items.find(i => i.number === number);
    return it && it.state === 'reserve' ? it : null;
  } catch { return null; }
}
const remove = db.transaction((number, user) => {
  if (!rights(user).admin) throw fail('inventory_right_required', 403);
  const r = row(number);
  if (!r) throw fail('item_not_found', 404);
  if (r.state === 'reserve') throw fail('item_not_activated', 409);
  const events = db.prepare('SELECT COUNT(*) n FROM inv_events WHERE number = ?').get(number).n;
  db.prepare('DELETE FROM inv_events WHERE number = ?').run(number);
  db.prepare('DELETE FROM inv_parts WHERE number = ?').run(number);
  const planned = plannedReserve(number);
  if (planned) {
    db.prepare("UPDATE inv_items SET name=?, state='reserve', health='ok', holder_id=NULL, holder_name='', holder_until='', place='', responsible='', model='', serial='', note='', about='', needs_check=0, updated_at=? WHERE number=?")
      .run(planned.name || '', now(), number);
  } else {
    db.prepare('DELETE FROM inv_items WHERE number = ?').run(number);
  }
  return { number, deleted: true, back_to_reserve: !!planned, was: { name: r.name, state: r.state, place: r.place, serial: r.serial, events } };
});

// First start: the register kept in the spreadsheet (real items and the printed reserve).
function seedIfEmpty(file = path.join(__dirname, 'inventory-seed.json')) {
  if (db.prepare('SELECT COUNT(*) n FROM inv_items').get().n) return 0;
  if (!fs.existsSync(file)) return 0;
  const seed = JSON.parse(fs.readFileSync(file, 'utf8'));
  const at = now();
  db.transaction(() => {
    const ins = db.prepare('INSERT INTO inv_items (number, category, seq, name, state, place, sticker, note, needs_check, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)');
    const part = db.prepare('INSERT OR IGNORE INTO inv_parts (number, name) VALUES (?, ?)');
    for (const it of seed.items) {
      const m = it.number.match(NUMBER_RE);
      if (!m || !CATEGORY_KEYS.has(m[1])) throw fail('seed_number_invalid:' + it.number);
      ins.run(it.number, m[1], Number(m[2]), it.name, it.state, it.place || '', it.sticker || '', it.note || '', it.needs_check ? 1 : 0, at, at);
      if (it.state === 'active') addEventRow(it.number, 'created', 'перенесено из реестра', null, at);
    }
    for (const [number, names] of Object.entries(seed.parts || {})) for (const name of names) part.run(number, name);
  })();
  return seed.items.length;
}
try { seedIfEmpty(); } catch (e) { console.error('[inventory] register import failed:', e.message); }

module.exports = {
  CATEGORIES, HEALTH, STATES, EVENT_TYPES, LIMITS,
  rights, normalizeNumber, list, summary, get, publicCard, nextFree, addEvent, activate, update, remove, seedIfEmpty,
};

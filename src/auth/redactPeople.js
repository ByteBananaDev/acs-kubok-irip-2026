// src/auth/redactPeople.js
// Кубок ИРИП: students and the judges' demo accounts must not see real people's
// names. For these accounts every JSON answer under /api has other users'
// logins, names and e-mails replaced; the account's own records stay as they are.
'use strict';

const { isStudent } = require('./studentAccess');

const NAME_KEYS = new Set(['username', 'full_name', 'email', 'owner_name', 'owner_username',
  'uploaded_by_name', 'updater_username', 'author']);
const HIDDEN = 'скрыто';

function demoLogins() {
  return String(process.env.ACS_DEMO_NO2FA || '').split(',').map(s => s.trim()).filter(Boolean);
}

function applies(user) {
  return !!user && (isStudent(user) || demoLogins().includes(user.username));
}

function scrub(value, self) {
  if (typeof value === 'string') return value.replace(/Пользователь: \S+/g, `Пользователь: ${HIDDEN}`);
  if (Array.isArray(value)) return value.map(v => scrub(v, self));
  if (!value || typeof value !== 'object') return value;
  const mine = value.username === self.username || value.user_id === self.id || value.owner_id === self.id;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (NAME_KEYS.has(k) && typeof v === 'string' && !mine) out[k] = k === 'email' || k === 'full_name' ? null : HIDDEN;
    else out[k] = scrub(v, self);
  }
  return out;
}

function middleware(req, res, next) {
  if (!applies(req.user) || !req.path.startsWith('/api')) return next();
  const json = res.json.bind(res);
  res.json = (body) => json(scrub(body, { id: req.user.id, username: req.user.username }));
  next();
}

module.exports = { middleware, scrub, applies };

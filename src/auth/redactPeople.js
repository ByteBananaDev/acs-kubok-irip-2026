// src/auth/redactPeople.js
// Кубок ИРИП: students and the judges' demo accounts must not see real people's
// names. For these accounts every JSON answer under /api has other users'
// logins, names and e-mails replaced; the account's own records stay as they are.
'use strict';

const { isStudent } = require('./studentAccess');
const { isDemo } = require('./demoAccounts');

const NAME_KEYS = new Set(['username', 'full_name', 'email', 'owner_name', 'owner_username',
  'uploaded_by_name', 'updater_username', 'author',
  // 16.12 recheck: every other field routes use for a person or their address
  'session_user', 'creator_username', 'creator_full_name', 'actor_name', 'holder', 'holder_name', 'from_user',
  'created_by', 'updated_by', 'requested_by', 'approved_by', 'rejected_by', 'set_by', 'staged_by', 'ip',
  // B458 audit: inventory journal author and the raiser of a manual alert
  'author_name', 'by']);
const HIDDEN = 'скрыто';

function applies(user) {
  return !!user && (isStudent(user) || isDemo(user));
}

function scrub(value, self, parentKey) {
  if (typeof value === 'string') {
    // B458: JSON kept as text (alerts meta_json and the like) is scrubbed too.
    if (parentKey && parentKey.endsWith('_json') && /^\s*[{[]/.test(value)) {
      try { return JSON.stringify(scrub(JSON.parse(value), self)); } catch (_) {}
    }
    return value.replace(/Пользователь: \S+/g, `Пользователь: ${HIDDEN}`);
  }
  if (Array.isArray(value)) return value.map(v => scrub(v, self, parentKey));
  if (!value || typeof value !== 'object') return value;
  // B458: an inventory holder is {id, name}; it is a person unless it is the caller.
  const mine = value.username === self.username || value.user_id === self.id || value.owner_id === self.id
    || (parentKey === 'holder' && value.id === self.id);
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    const person = NAME_KEYS.has(k) || (parentKey === 'holder' && k === 'name');
    if (person && typeof v === 'string' && !mine) out[k] = k === 'email' || k === 'full_name' ? null : HIDDEN;
    else out[k] = scrub(v, self, k);
  }
  return out;
}

function middleware(req, res, next) {
  if (!applies(req.user) || !String(req.path).toLowerCase().startsWith('/api')) return next();   // routes match any case
  const json = res.json.bind(res);
  res.json = (body) => json(scrub(body, { id: req.user.id, username: req.user.username }));
  next();
}

module.exports = { middleware, scrub, applies };

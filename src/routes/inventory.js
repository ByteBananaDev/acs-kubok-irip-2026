// src/routes/inventory.js
// B391 INVENTORY1 — «Инвентарь»: API of the cards and the journal, and the short address /i/<number>
// that is printed as a QR code on every ACS sticker.
// B392 INVENTORY2 — the QR address shows the thing itself to anyone, signed in or not.
// B393 INVENTORY3 — the page for everyone follows the look of ACS and returns to the card after
// sign-in; DELETE erases a card created by mistake (administrators).
'use strict';

const express = require('express');
const { requireAuth } = require('../auth/sessions');
const inventory = require('../services/inventory');
const audit = require('../util/actions');

const router = express.Router();
router.use(express.json({ limit: '32kb' }));
router.use(requireAuth);
router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  req.inventoryRights = inventory.rights(req.user);
  if (!req.inventoryRights.view) return res.status(403).json({ error: 'inventory_right_required' });
  next();
});

// The journal names its author, so a machine API key may read but never write.
function sessionOnly(req, res, next) {
  if (req.apiKey || req.user?.authType === 'api_key') return res.status(403).json({ error: 'session_required' });
  next();
}
function number(req, res, next) {
  req.inventoryNumber = inventory.normalizeNumber(req.params.number);
  if (!req.inventoryNumber) return res.status(400).json({ error: 'number_invalid' });
  next();
}
function send(res, fn) {
  try { return res.json(fn()); }
  catch (e) { return res.status(e.status || 500).json({ error: e.code || 'inventory_failed' }); }
}
function record(req, action, item, extra = {}) {
  audit.record({ userId: req.user.id, action, targetType: 'inventory', targetId: item.number,
    payload: { name: item.name, state: item.state, health: item.health, ...extra }, ip: req.ip });
}

router.get('/meta', (req, res) => res.json({
  categories: inventory.CATEGORIES, health: inventory.HEALTH, states: inventory.STATES,
  events: Object.fromEntries(Object.entries(inventory.EVENT_TYPES).map(([k, v]) => [k, { title: v.title, right: v.right || null, text: !!v.text, place: !!v.place }])),
  rights: req.inventoryRights, summary: inventory.summary(), next_free: inventory.nextFree(),
}));

router.get('/items', (req, res) => send(res, () => ({
  items: inventory.list({ q: req.query.q, category: req.query.category, state: req.query.state, health: req.query.health, held: req.query.held === '1' }),
  summary: inventory.summary(),
})));

router.get('/items/:number', number, (req, res) => send(res, () => {
  const item = inventory.get(req.inventoryNumber);
  // A number that is not in the table may still be a blank sticker from a printed reserve sheet.
  if (!item) return { number: req.inventoryNumber, state: 'unknown', can_activate: req.inventoryRights.edit };
  return { ...item, can_activate: item.state === 'reserve' && req.inventoryRights.edit };
}));

router.post('/items/:number/events', sessionOnly, number, (req, res) => send(res, () => {
  const item = inventory.addEvent(req.inventoryNumber, req.body || {}, req.user);
  record(req, 'inventory.' + String(req.body?.type || 'event'), item);
  return item;
}));

router.post('/items/:number/activate', sessionOnly, number, (req, res) => send(res, () => {
  const item = inventory.activate(req.inventoryNumber, req.body || {}, req.user);
  record(req, 'inventory.activate', item);
  return item;
}));

router.patch('/items/:number', sessionOnly, number, (req, res) => send(res, () => {
  const item = inventory.update(req.inventoryNumber, req.body || {}, req.user);
  record(req, 'inventory.update', item, { fields: Object.keys(req.body || {}) });
  return item;
}));

// A card created by mistake: erased with its journal. The audit record keeps what it was.
router.delete('/items/:number', sessionOnly, number, (req, res) => send(res, () => {
  const out = inventory.remove(req.inventoryNumber, req.user);
  audit.record({ userId: req.user.id, action: 'inventory.delete', targetType: 'inventory', targetId: out.number,
    payload: { ...out.was, back_to_reserve: out.back_to_reserve }, ip: req.ip });
  return { number: out.number, deleted: true, back_to_reserve: out.back_to_reserve };
}));

// ── /i/<number>: the address inside the QR code ──────────────────────────────
// Signed in → the full card with the journal. Not signed in → the same thing without an account:
// its name, what it is, whether it works, its parts (inventory.publicCard decides what is safe to
// show). ACS_INVENTORY_PUBLIC=minimal brings back the B391 page that names only the number.
// The contact line comes from ACS_INVENTORY_CONTACT.
const esc = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const day = at => new Date(at * 1000).toLocaleDateString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', year: 'numeric' });
function publicPage(card) {
  const contact = String(process.env.ACS_INVENTORY_CONTACT || 'ИРИП РТУ МИРЭА').slice(0, 160);
  const item = String(process.env.ACS_INVENTORY_PUBLIC || '').toLowerCase() === 'minimal' ? null : card.item;
  const lead = !card.number ? 'Номер не распознан'
    : card.retired ? 'Оборудование списано'
    : card.known ? 'Не трогать без согласования'
    : 'Номер ещё не выдан';
  const section = (title, html) => `<section><h2>${esc(title)}</h2>${html}</section>`;
  let body = '';
  if (item) {
    const state = card.retired ? '<span class="chip">Списано</span>'
      : `<span class="chip ${item.health === 'ok' ? 'ok' : 'bad'}">${esc(item.health_title)}</span><span class="chip">${item.held ? 'На руках у участника команды' : 'На месте'}</span>`;
    const facts = [['Категория', item.category], item.model ? ['Модель', item.model] : null].filter(Boolean)
      .map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');
    body = `<div class="card">
${item.about ? section('Что это', `<p>${esc(item.about)}</p>`) : ''}
${section('Состояние', `<div class="chips">${state}</div>`)}
<section><dl>${facts}</dl></section>
${item.parts.length ? section('Части с наклейкой этого номера', `<div class="chips">${item.parts.map(p => `<span class="chip">${esc(p)}</span>`).join('')}</div>`) : ''}
${item.events.length ? section('Последние записи', `<ul>${item.events.map(e => `<li><span>${esc(e.title)}</span><small>${esc(day(e.at))}</small></li>`).join('')}</ul>`) : ''}
</div>`;
  }
  const hint = card.number && !card.known
    ? 'Наклейка уже на вещи? Войдите и заведите карточку: впишите, что это.'
    : 'Участникам команды после входа откроются журнал, место и кнопки действий.';
  // After sign-in the browser comes back to this very address and lands on the card.
  const login = card.number ? '/login?next=' + encodeURIComponent('/i/' + card.number) : '/login';
  return `<!DOCTYPE html>
<html lang="ru"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<meta name="robots" content="noindex"/><meta name="color-scheme" content="dark light"/><meta name="theme-color" content="#ffd21f"/>
<title>${esc(item ? `${card.number} — ${item.name}` : 'Оборудование ACS')}</title>
<style>
:root{--bg:#0a1322;--card:#101c30;--line:#22324d;--text:#e8eef8;--mute:#93a4bf;--btn:#4da3ff;--btn-text:#04101f}
@media (prefers-color-scheme:light){:root{--bg:#f4f3ef;--card:#fff;--line:#dcdad2;--text:#141414;--mute:#5a5850;--btn:#111;--btn-text:#fff}}
*{box-sizing:border-box}
body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:var(--bg);color:var(--text);line-height:1.45}
.wrap{max-width:680px;margin:0 auto;padding:0 16px}
.band{background:repeating-linear-gradient(-45deg,#111 0 8px,#ffd21f 8px 16px) left top/16px 100% no-repeat,#ffd21f;color:#111;padding:22px 0 20px 16px}
.org{font-size:13px;font-weight:800;letter-spacing:.06em;text-transform:uppercase}
.num{font:800 30px ui-monospace,Menlo,Consolas,monospace;margin-top:8px}
h1{font-size:24px;line-height:1.2;margin:6px 0 0;overflow-wrap:anywhere}
.lead{display:inline-block;margin-top:14px;padding:6px 12px;border-radius:8px;background:#111;color:#ffd21f;font-size:15px;font-weight:800}
.card{margin:16px 0 0;padding:4px 18px;background:var(--card);border:1px solid var(--line);border-radius:14px}
section{padding:14px 0;border-top:1px solid var(--line)}section:first-child{border-top:0}
h2{font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:var(--mute);margin:0 0 8px;font-weight:700}
p{margin:0;font-size:17px;overflow-wrap:anywhere}
.chips{display:flex;gap:8px;flex-wrap:wrap}.chip{font-size:14px;font-weight:700;padding:5px 12px;border-radius:999px;border:1px solid var(--line)}
.chip.ok{background:#17603a;border-color:#17603a;color:#fff}.chip.bad{background:#a32424;border-color:#a32424;color:#fff}
dl{display:grid;grid-template-columns:110px minmax(0,1fr);gap:8px 12px;margin:0;font-size:15px}dt{color:var(--mute)}dd{margin:0;font-weight:600;overflow-wrap:anywhere}
ul{margin:0;padding:0;list-style:none;font-size:15px}li{display:flex;justify-content:space-between;gap:12px;padding:5px 0}small{color:var(--mute);font-size:14px;white-space:nowrap}
.foot{padding:20px 2px 40px;font-size:15px;color:var(--mute)}.foot b{color:var(--text)}
.btn{display:inline-flex;align-items:center;min-height:46px;margin:14px 0 8px;padding:0 20px;border-radius:10px;background:var(--btn);color:var(--btn-text);font-weight:800;font-size:16px;text-decoration:none}
</style></head><body>
<header class="band"><div class="wrap"><div class="org">Оборудование наземной станции ACS</div>
<div class="num">${esc(card.number || '—')}</div>${item ? `<h1>${esc(item.name)}</h1>` : ''}<div class="lead">${esc(lead)}</div></div></header>
<main class="wrap">${body}
<div class="foot"><p style="font-size:15px">Эта вещь принадлежит наземной станции ACS. Нашли её не на месте — сообщите, пожалуйста: <b>${esc(contact)}</b>.</p>
<a class="btn" href="${esc(login)}">Войти в ACS</a><p style="font-size:14px">${esc(hint)}</p></div>
</main></body></html>`;
}

const publicRouter = express.Router();
publicRouter.get('/:number', (req, res) => {
  const n = inventory.normalizeNumber(req.params.number);
  res.set('Cache-Control', 'no-store');
  res.set('X-Robots-Tag', 'noindex, nofollow');
  // ?preview=1 lets a signed-in user see exactly what a stranger gets.
  if (req.user && n && inventory.rights(req.user).view && req.query.preview !== '1') return res.redirect(302, '/inventory?n=' + encodeURIComponent(n));
  res.status(n ? 200 : 404).type('html').send(publicPage(inventory.publicCard(n)));
});

module.exports = router;
module.exports.publicRouter = publicRouter;
module.exports.publicPage = publicPage;

'use strict';
const express = require('express');
const db = require('../db');
const audit = require('../util/actions');

const ID_RE = /^(?:satellite:[1-9]\d{0,8}|celestial:[a-z]+|custom:[a-zA-Z0-9_-]{1,64})$/;
const GROUPS = new Set(['all', 'starlink', 'oneweb', 'stations', 'other']);
const MAX_SELECTED = 20;

function cleanSelected(value) {
  if (!Array.isArray(value)) throw Object.assign(new Error('selected_invalid'), { status: 400 });
  const out = [];
  for (const raw of value) {
    const id = String(raw || '');
    if (!ID_RE.test(id)) throw Object.assign(new Error('object_id_invalid'), { status: 400 });
    if (!out.includes(id)) out.push(id);
    if (out.length > MAX_SELECTED) throw Object.assign(new Error('selected_limit_exceeded'), { status: 400 });
  }
  return out;
}

function cleanFilters(value) {
  if (value == null) return { query: '', group: 'all', onlySelected: false };
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Object.assign(new Error('filters_invalid'), { status: 400 });
  const query = String(value.query || '').trim().slice(0, 80);
  const group = String(value.group || 'all');
  if (!GROUPS.has(group)) throw Object.assign(new Error('filter_group_invalid'), { status: 400 });
  return { query, group, onlySelected: value.onlySelected === true };
}

function defaultPreferences() {
  return { selected: [], filters: { query: '', group: 'all', onlySelected: false }, updated_at: null };
}

function readPreferences(userId) {
  const row = db.prepare('SELECT selected_json,filters_json,updated_at FROM space_user_preferences WHERE user_id=?').get(userId);
  if (!row) return defaultPreferences();
  try {
    return {
      selected: cleanSelected(JSON.parse(row.selected_json || '[]')),
      filters: cleanFilters(JSON.parse(row.filters_json || '{}')),
      updated_at: row.updated_at || null,
    };
  } catch (_) { return defaultPreferences(); }
}

function createPreferencesRouter() {
  const router = express.Router();
  router.use(express.json({ limit: '32kb' }));
  router.get('/', (req, res) => res.json(readPreferences(req.user.id)));
  router.put('/', (req, res) => {
    try {
      const body = req.body || {};
      const selected = cleanSelected(body.selected || []);
      const filters = cleanFilters(body.filters);
      const now = Math.floor(Date.now() / 1000);
      db.prepare(`INSERT INTO space_user_preferences(user_id,selected_json,filters_json,updated_at)
        VALUES(?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET
        selected_json=excluded.selected_json,filters_json=excluded.filters_json,updated_at=excluded.updated_at`)
        .run(req.user.id, JSON.stringify(selected), JSON.stringify(filters), now);
      audit.record({ userId: req.user.id, action: 'space.preferences.update', payload: { selected_count: selected.length }, ip: req.ip });
      res.json({ ok: true, selected, filters, updated_at: now });
    } catch (error) {
      res.status(error.status || 400).json({ error: error.message || 'preferences_invalid' });
    }
  });
  return router;
}

module.exports = { createPreferencesRouter, readPreferences, cleanSelected, cleanFilters, MAX_SELECTED };

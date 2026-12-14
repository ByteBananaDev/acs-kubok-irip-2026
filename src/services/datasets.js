// src/services/datasets.js
//
// Uploaded data files for sandbox processing. Stored under data/datasets/ with a
// row per file. The runner exposes this directory read-only to every run, so
// many scripts can read the same datasets concurrently.

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const db = require('../db');

const paths = require('../config/paths');
const DIR = paths.datasetsDir();

function ensureDir() { fs.mkdirSync(DIR, { recursive: true }); }

function safeBase(name) {
  const base = path.basename(String(name || 'data')).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
  return base || 'data';
}

// A unique on-disk name that keeps the original (sanitized) for readability.
function storedNameFor(originalName) {
  const ts = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const rand = crypto.randomBytes(3).toString('hex');
  return `${ts}-${rand}-${safeBase(originalName)}`;
}

function pathForStored(storedName) {
  if (!/^[a-zA-Z0-9._-]+$/.test(storedName)) return null; // no traversal
  const p = path.join(DIR, storedName);
  return p;
}

function register({ storedName, originalName, size, source = 'manual', deviceId = null, kind = null, meta = null, uploadedBy = null }) {
  const info = db.prepare(`
    INSERT INTO datasets (stored_name, original_name, source, device_id, size, kind, meta_json, uploaded_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(storedName, originalName || storedName, source, deviceId, size || 0, kind,
         meta ? JSON.stringify(meta) : null, uploadedBy, Math.floor(Date.now() / 1000));
  const rec = get(Number(info.lastInsertRowid));
  try {
    require('./dataRegistry').registerDataset(rec);
  } catch (error) {
    db.prepare('DELETE FROM datasets WHERE id = ?').run(Number(info.lastInsertRowid));
    throw error;
  }
  return rec;
}

function get(id) {
  return db.prepare('SELECT * FROM datasets WHERE id = ?').get(id) || null;
}

function list({ limit = 200 } = {}) {
  return db.prepare(`
    SELECT d.id, d.stored_name, d.original_name, d.source, d.device_id, d.size, d.kind,
           d.created_at, u.username AS uploaded_by_name
    FROM datasets d LEFT JOIN users u ON u.id = d.uploaded_by
    ORDER BY d.created_at DESC LIMIT ?
  `).all(limit);
}

function remove(id) {
  const d = get(id);
  if (!d) return false;
  const p = pathForStored(d.stored_name);
  if (p) { try { fs.unlinkSync(p); } catch (_) {} }
  db.prepare('DELETE FROM datasets WHERE id = ?').run(id);
  return true;
}

function totalSize() {
  return db.prepare('SELECT COALESCE(SUM(size),0) s FROM datasets').get().s;
}

module.exports = { DIR, ensureDir, storedNameFor, pathForStored, register, get, list, remove, totalSize };

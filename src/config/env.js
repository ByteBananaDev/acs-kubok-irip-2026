// Lightweight .env loader used before any other ACS modules are imported.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

function decodeValue(raw) {
  let v = raw.trim();
  if (!v) return '';
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    const q = v[0]; v = v.slice(1, -1);
    if (q === '"') v = v.replace(/\\n/g, '\n').replace(/\\r/g, '\r').replace(/\\t/g, '\t').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    return v;
  }
  const hash = v.search(/\s+#/);
  if (hash >= 0) v = v.slice(0, hash).trimEnd();
  return v;
}

function parse(text) {
  const out = {};
  for (const line of String(text).split(/\r?\n/)) {
    const s = line.trim();
    if (!s || s.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    out[m[1]] = decodeValue(m[2]);
  }
  return out;
}

function load(file = null) {
  const selected = file || process.env.ACS_ENV_FILE || path.join(__dirname, '..', '..', '.env');
  if (!fs.existsSync(selected)) return { loaded: false, file: selected, count: 0 };
  const values = parse(fs.readFileSync(selected, 'utf8'));
  let count = 0;
  for (const [k, v] of Object.entries(values)) {
    if (process.env[k] === undefined) { process.env[k] = v; count++; }
  }
  return { loaded: true, file: selected, count };
}

module.exports = { load, parse };

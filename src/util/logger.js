// src/util/logger.js
// Simple logger: console + file, with size-based rotation.

'use strict';

const fs = require('node:fs');
const path = require('node:path');

const paths = require('../config/paths');
const LOG_DIR = paths.logDir();
const LOG_FILE = path.join(LOG_DIR, 'acs.log');
const ROTATE_BYTES = Math.max(1, Number(process.env.ACS_LOG_ROTATE_MB || 10)) * 1024 * 1024;
const KEEP_FILES   = Math.max(1, Number(process.env.ACS_LOG_KEEP_FILES || 14));

fs.mkdirSync(LOG_DIR, { recursive: true, mode: 0o750 });
try { fs.chmodSync(LOG_DIR, 0o750); } catch (_) {}

const LEVELS = { DEBUG: 10, INFO: 20, WARN: 30, ERROR: 40 };
const LEVEL = (process.env.ACS_LOG_LEVEL || 'INFO').toUpperCase();
const MIN_LEVEL = LEVELS[LEVEL] ?? LEVELS.INFO;

// Redact obvious secrets in interpolated strings.
const SECRET_RE = /(token|password|secret|api_?key|hmac|aes)["'=:\s]+([A-Za-z0-9+/=._-]{6,})/gi;
function redact(s) {
  if (typeof s !== 'string') return s;
  return s.replace(SECRET_RE, (m, k) => `${k}=<redacted>`);
}

function rotate() {
  try {
    const st = fs.statSync(LOG_FILE);
    if (st.size < ROTATE_BYTES) return;
    for (let i = KEEP_FILES - 1; i >= 1; i--) {
      const src = `${LOG_FILE}.${i}`;
      const dst = `${LOG_FILE}.${i + 1}`;
      if (fs.existsSync(src)) fs.renameSync(src, dst);
    }
    fs.renameSync(LOG_FILE, `${LOG_FILE}.1`);
  } catch (_) { /* no log yet, fine */ }
}

function write(level, parts) {
  if (LEVELS[level] < MIN_LEVEL) return;
  const ts = new Date().toISOString();
  const msg = parts.map(p => {
    if (typeof p === 'string') return redact(p);
    try { return redact(JSON.stringify(p)); } catch { return String(p); }
  }).join(' ');
  const line = `${ts}  ${level.padEnd(5)}  ${msg}\n`;
  // Console
  const stream = level === 'ERROR' || level === 'WARN' ? process.stderr : process.stdout;
  stream.write(line);
  // File
  try {
    rotate();
    fs.appendFileSync(LOG_FILE, line, { mode: 0o640 });
  } catch (_) { /* disk full or similar — keep going */ }
}

module.exports = {
  debug: (...a) => write('DEBUG', a),
  info:  (...a) => write('INFO',  a),
  warn:  (...a) => write('WARN',  a),
  error: (...a) => write('ERROR', a),
  redact,
};

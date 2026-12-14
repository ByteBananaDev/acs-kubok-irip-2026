// Minimal logger: stdout (journald) plus an append-only file in Studie's own log dir.
'use strict';

const fs = require('node:fs');
const path = require('node:path');

let stream = null;

function init(logDir) {
  try {
    fs.mkdirSync(logDir, { recursive: true, mode: 0o750 });
    stream = fs.createWriteStream(path.join(logDir, 'studie.log'), { flags: 'a', mode: 0o640 });
    stream.on('error', () => { stream = null; });
  } catch (_) { stream = null; }
}

function write(level, msg) {
  const line = `${new Date().toISOString()} ${level} ${msg}`;
  if (level === 'ERROR' || level === 'WARN') console.error(line); else console.log(line);
  if (stream) stream.write(line + '\n');
}

module.exports = {
  init,
  info: (m) => write('INFO', m),
  warn: (m) => write('WARN', m),
  error: (m) => write('ERROR', m),
  close: () => { if (stream) stream.end(); stream = null; },
};

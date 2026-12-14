#!/usr/bin/env node
/**
 * ACS HTTP API full workflow example for Node.js 18+ / 20+ / 22+.
 *
 * Запуск:
 *   ACS_BASE="https://radio.rtymirea.ru" ACS_USER="admin" ACS_PASS="admin" node http_api_fetch_full.mjs
 *
 * Скрипт сам хранит cookie из /api/login и отправляет его в следующие запросы.
 */

import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';

const BASE = (process.env.ACS_BASE || 'https://radio.rtymirea.ru').replace(/\/+$/, '');
const USER = process.env.ACS_USER || 'admin';
const PASS = process.env.ACS_PASS || 'admin';
const DEVICE_ID = process.env.ACS_DEVICE_ID || 'hub-01';
const CAMERA_URL = process.env.ACS_CAMERA_URL || '';
const CAMERA_HUB = process.env.ACS_CAMERA_HUB || 'hub-01';
let cookie = '';

function rememberCookie(res) {
  const raw = res.headers.get('set-cookie');
  if (!raw) return;
  // Берём только пары name=value, без атрибутов Path/HttpOnly/SameSite.
  cookie = raw.split(',').map(part => part.split(';')[0].trim()).join('; ');
}

async function api(method, path, body = undefined) {
  const headers = { Accept: 'application/json' };
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  rememberCookie(res);

  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
  if (!res.ok) {
    const err = new Error(data.error || `http_${res.status}`);
    err.status = res.status;
    err.body = data;
    throw err;
  }
  return data;
}

async function main() {
  console.log(`== Login to ${BASE} as ${USER}`);
  let login = await api('POST', '/api/login', { username: USER, password: PASS });
  console.log(login);

  if (login.twofa_required) {
    const rl = readline.createInterface({ input, output });
    console.log(`2FA required. challenge_id=${login.challenge_id}`);
    const code = await rl.question('Введите код из письма/лога: ');
    rl.close();
    login = await api('POST', '/api/login/verify', {
      challenge_id: login.challenge_id,
      code: code.trim(),
    });
    console.log(login);
  }

  console.log('\n== Current user');
  console.log(await api('GET', '/api/me'));

  console.log('\n== Status');
  console.log(await api('GET', '/api/status'));

  console.log('\n== Antenna state');
  console.log(await api('GET', `/api/v1/antenna/state?device_id=${encodeURIComponent(DEVICE_ID)}`));

  console.log('\n== Move antenna');
  console.log(await api('POST', `/api/v1/antenna/move?device_id=${encodeURIComponent(DEVICE_ID)}`, {
    az: 120,
    el: 35,
    mode: 'queued',
  }));

  console.log('\n== Queue');
  console.log(await api('GET', `/api/v1/antenna/queue?device_id=${encodeURIComponent(DEVICE_ID)}`));

  console.log('\n== Tracking preview');
  console.log(await api('GET', '/api/v1/tracking/preview?target_type=sun'));

  console.log('\n== Devices');
  console.log(await api('GET', '/api/devices/'));

  console.log('\n== IP cameras');
  console.log(await api('GET', '/api/cameras/'));

  console.log('\n== Logout');
  console.log(await api('POST', '/api/logout'));
}

main().catch(err => {
  console.error('ACS API error:', err.status || '', err.message);
  if (err.body) console.error(JSON.stringify(err.body, null, 2));
  process.exit(1);
});

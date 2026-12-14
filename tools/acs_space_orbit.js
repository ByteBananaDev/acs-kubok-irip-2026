#!/usr/bin/env node
// ACS B410 ORBIT2: who gives the map its orbits — the orbit server (RD450X) or Space-PC. Run on the VPS as root
// (it reads the Space Relay's tokens):
//
//   sudo node tools/acs_space_orbit.js status                 what is chosen, what serves now, comparison
//   sudo node tools/acs_space_orbit.js compare                compare the two right now (same objects, same instant)
//   sudo node tools/acs_space_orbit.js use auto|orbit|legacy  auto (default, B411): RD450X when it is fresh, full and agrees with
//                                                             Space-PC; orbit: RD450X whenever it is live; legacy: Space-PC
//   sudo node tools/acs_space_orbit.js link --url ws://<local IP>:40100/internal/space/uplink
//                                           [--url wss://<domain>/internal/space/uplink] [--out compute-link.json]
//                                           the pairing file for the orbit server (put it on RD450X as
//                                           /etc/acs-space-orbit/compute-link.json); addresses are tried in order
//   node tools/acs_space_orbit.js nginx                       the nginx block that lets the orbit server in by domain
//
// Relay location: /etc/acs-space/relay.env (ACS_SPACE_RELAY_HOST/PORT/DATA_DIR) or the same environment variables.
// The token is never printed except inside the pairing file, which is written 0600.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const ENV_FILE = process.env.ACS_SPACE_RELAY_ENV_FILE || '/etc/acs-space/relay.env';
function relayEnv() {
  const env = {};
  try {
    for (const line of fs.readFileSync(ENV_FILE, 'utf8').replace(/^﻿/, '').split(/\r?\n/)) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (m && !line.trim().startsWith('#')) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch (_) { /* defaults below */ }
  const get = (k, d) => process.env[k] || env[k] || d;
  return { host: get('ACS_SPACE_RELAY_HOST', '127.0.0.1'), port: Number(get('ACS_SPACE_RELAY_PORT', 40000)),
           dataDir: get('ACS_SPACE_RELAY_DATA_DIR', '/var/lib/acs-space-relay') };
}
function fail(text, code = 1) { console.error('ОШИБКА: ' + text); process.exit(code); }
function access(cfg) {
  let a;
  try { a = JSON.parse(fs.readFileSync(path.join(cfg.dataDir, 'relay-access.json'), 'utf8')); }
  catch (e) { fail(`нет доступа к ${path.join(cfg.dataDir, 'relay-access.json')} (${e.code || e.message}): запустите через sudo`); }
  return a;
}
async function call(cfg, method, p, body) {
  const a = access(cfg);
  let r;
  try {
    r = await fetch(`http://${cfg.host.includes(':') ? '[' + cfg.host + ']' : cfg.host}:${cfg.port}${p}`, {
      method, headers: { authorization: 'Bearer ' + a.write_token, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000) });
  } catch (e) { fail(`Space Relay не отвечает на ${cfg.host}:${cfg.port} (${e.cause?.code || e.message})`); }
  const j = await r.json().catch(() => ({}));
  if (r.status === 404) fail('Space Relay старой версии: обновите его (ACS 1.8.1.87 / B410 и новее)');
  if (!r.ok) fail(`Space Relay ответил ${r.status}: ${j.error || ''}`);
  return j;
}
const who = (s) => (s === 'orbit' ? 'сервер орбит (RD450X)' : s === 'auto' ? 'авто (RD450X, когда он в порядке)' : 'Space-PC');
const WHY = { orbit_not_live: 'сервер орбит не на связи или данные несвежие', orbit_catalog_small: 'у сервера орбит каталог меньше, чем у Space-PC (CelesTrak ещё не скачан?)',
  compare_pending: 'ждём сверку с Space-PC (раз в минуту)', compare_bad: 'сверка с Space-PC: расхождение больше допустимого' };
const m = (v) => (v == null ? '—' : v < 1000 ? Math.round(v) + ' м' : (v / 1000).toFixed(2) + ' км');
function conn(x) {
  if (!x) return '—';
  return (x.connected ? 'на связи' : 'НЕТ СВЯЗИ') + `, данные: ${x.state}` + (x.objects ? `, объектов ${x.objects}` : '') +
    (x.snapshot_age_s != null ? `, возраст ${Math.round(x.snapshot_age_s)} с` : '');
}
function printCompare(c) {
  if (!c) { console.log('Сверка: ещё не было (раз в минуту, когда на связи оба)'); return; }
  console.log(`Сверка ${c.at}: общих объектов ${c.common}, проверено ${c.checked}; только у Space-PC ${c.only_legacy}, только у сервера орбит ${c.only_orbit}`);
  const s = c.same_elements, d = c.different_elements;
  console.log(`  одинаковые элементы (${s.n}): медиана ${m(s.median_m)}, 95 % ${m(s.p95_m)}, наибольшее ${m(s.max_m)}, больше 1 км: ${s.over_1km}`);
  console.log(`  разные элементы (${d.n}): медиана ${m(d.median_m)}, 95 % ${m(d.p95_m)}, больше 1 км: ${d.over_1km}`);
  for (const w of c.worst || []) console.log(`  ${w.id} ${w.name || ''}: ${m(w.d_m)}${w.same_elements ? '' : ' (разные элементы)'}`);
}
function printStatus(o) {
  console.log('Выбран:        ' + who(o.chosen) + (o.default ? ' — по умолчанию' : '') + (o.changed_at ? ` (с ${o.changed_at})` : ''));
  console.log('Сейчас отдаёт: ' + who(o.active) + (o.fallback ? '  <- ' + (WHY[o.auto_reason] || 'сервер орбит недоступен') + ', работает Space-PC' : ''));
  if (o.station_observer) console.log(`Станция:       ${o.station_observer.lat_deg}, ${o.station_observer.lon_deg}, ${o.station_observer.alt_m} м (со Space-PC, передана серверу орбит)`);
  if (o.error) console.log('Файл выбора повреждён: ' + o.error + ' (работает Space-PC)');
  console.log('Сервер орбит:  ' + conn(o.orbit));
  console.log('Space-PC:      ' + conn(o.legacy));
  printCompare(o.compare);
}
const UPLINK = /^(ws|wss):\/\/[^/?#@]+\/internal\/space\/uplink$/;
function checkUrl(u) {
  if (!UPLINK.test(u)) fail(`адрес «${u}» не подходит: нужен ws://<IP>:40100/internal/space/uplink или wss://<домен>/internal/space/uplink`);
  const url = new URL(u);
  const priv = /^(localhost|127\.0\.0\.1|10\.(?:\d+\.){2}\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+)$/.test(url.hostname);
  if (url.protocol === 'ws:' && !priv) fail(`«${u}»: без шифрования (ws://) только по местному IP; для домена — wss://`);
  return url.toString();
}
function nginxBlock() {
  return `  # ACS B410: the orbit server (RD450X) connects to the Space Relay by domain (TLS); its own token is checked by the relay
  location = /internal/space/uplink {
    proxy_pass http://10.70.0.2:40100;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;
    proxy_set_header Host $host;
    proxy_set_header Authorization $http_authorization;
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
    proxy_buffering off;
    client_max_body_size 1m;
  }`;
}

async function main(argv) {
  const [cmd, ...rest] = argv;
  const cfg = relayEnv();
  if (cmd === 'status' || !cmd) return printStatus(await call(cfg, 'GET', '/api/v1/space/orbit-source'));
  if (cmd === 'compare') return printCompare((await call(cfg, 'POST', '/api/v1/space/orbit-source/compare', {})).compare);
  if (cmd === 'use') {
    const want = { auto: 'auto', orbit: 'orbit', rd450x: 'orbit', legacy: 'legacy', 'space-pc': 'legacy' }[String(rest[0] || '').toLowerCase()];
    if (!want) fail('укажите: use auto (по умолчанию), use orbit (сервер орбит) или use legacy (Space-PC)');
    const o = await call(cfg, 'POST', '/api/v1/space/orbit-source', { source: want });
    printStatus(o);
    if (want !== 'legacy' && o.active !== 'orbit') console.log('\nВНИМАНИЕ: сервер орбит сейчас не отдаёт орбиты (' + (WHY[o.auto_reason] || 'не на связи или данные несвежие') + ') — пока отдаёт Space-PC.');
    return;
  }
  if (cmd === 'link') {
    const urls = [];
    let out = null;
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === '--url') urls.push(checkUrl(rest[++i] || ''));
      else if (rest[i] === '--out') out = rest[++i];
      else fail('непонятный параметр: ' + rest[i]);
    }
    if (!urls.length || urls.length > 4) fail('нужен от 1 до 4 адресов --url (сначала местный IP, потом домен)');
    const a = access(cfg);
    if (typeof a.orbit_publish_token !== 'string' || a.orbit_publish_token.length < 32)
      fail('в Space Relay ещё нет токена сервера орбит: обновите Space Relay (ACS 1.8.1.87 / B410) и повторите');
    const text = JSON.stringify({ relay_urls: urls, publish_token: a.orbit_publish_token, background_interval_ms: 1000, selected_interval_ms: 1000 }, null, 2) + '\n';
    if (!out) { process.stdout.write(text); return; }
    fs.writeFileSync(out, text, { mode: 0o600 });
    fs.chmodSync(out, 0o600);
    console.log(`Файл связи записан: ${out} (0600). Положите его на RD450X как /etc/acs-space-orbit/compute-link.json`);
    return;
  }
  if (cmd === 'nginx') { console.log(nginxBlock()); return; }
  fail('команды: status | compare | use auto|orbit|legacy | link --url ... [--url ...] [--out файл] | nginx');
}
if (require.main === module) main(process.argv.slice(2)).catch((e) => fail(e.message));
module.exports = { main, checkUrl, nginxBlock, relayEnv };

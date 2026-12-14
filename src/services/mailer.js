// src/services/mailer.js
//
// Email sender for ACS. Used by 2FA login codes and test messages.
//
// Priority of settings:
//   1) environment variables SMTP_* / MAIL_TEST_MODE
//   2) DB settings from /api/settings/mail
//   3) safe TEST mode (no real send, message is written to server log)

'use strict';

const log = require('../util/logger');
const db = require('../db');
const templates = require('./emailTemplates');

const KEYS = {
  host: 'smtp.host',
  port: 'smtp.port',
  secure: 'smtp.secure',
  user: 'smtp.user',
  pass: 'smtp.pass',
  from: 'smtp.from',
  testMode: 'mail.test_mode',
};

function bool(v, fallback = false) {
  if (v === undefined || v === null || v === '') return fallback;
  return /^(1|true|yes|on)$/i.test(String(v));
}

function getSetting(key, fallback = '') {
  try {
    const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key);
    return row?.value ?? fallback;
  } catch (_) {
    return fallback;
  }
}

function envHas(name) {
  return Object.prototype.hasOwnProperty.call(process.env, name) && process.env[name] !== '';
}

function cfg() {
  const dbHost = getSetting(KEYS.host, '');
  const dbPort = getSetting(KEYS.port, '587');
  const dbSecure = getSetting(KEYS.secure, '0');
  const dbUser = getSetting(KEYS.user, '');
  const dbPass = getSetting(KEYS.pass, '');
  const dbFrom = getSetting(KEYS.from, '');
  const dbTestMode = getSetting(KEYS.testMode, '1');

  const host = envHas('SMTP_HOST') ? process.env.SMTP_HOST : dbHost;
  const port = Number(envHas('SMTP_PORT') ? process.env.SMTP_PORT : dbPort) || 587;
  const secure = envHas('SMTP_SECURE') ? bool(process.env.SMTP_SECURE) : bool(dbSecure);
  const user = envHas('SMTP_USER') ? process.env.SMTP_USER : dbUser;
  const pass = envHas('SMTP_PASS') ? process.env.SMTP_PASS : dbPass;
  const from = envHas('SMTP_FROM') ? process.env.SMTP_FROM : (dbFrom || (user ? `ACS <${user}>` : 'ACS <noreply@radio.rtymirea.ru>'));

  // TEST mode is default. To send real mail: set MAIL_TEST_MODE=0 or save
  // test_mode=false in settings, and configure SMTP host.
  const testMode = envHas('MAIL_TEST_MODE') ? bool(process.env.MAIL_TEST_MODE, true) : bool(dbTestMode, true);

  return { host, port, secure, user, pass, from, testMode: testMode || !host };
}

let _transport = null;
let _transportKey = '';

function transport(c) {
  const key = JSON.stringify({ host: c.host, port: c.port, secure: c.secure, user: c.user });
  if (_transport && _transportKey === key) return _transport;

  let nodemailer;
  try { nodemailer = require('nodemailer'); }
  catch (_) { return null; }

  _transportKey = key;
  _transport = nodemailer.createTransport({
    host: c.host,
    port: c.port,
    secure: c.secure,
    auth: c.user ? { user: c.user, pass: c.pass } : undefined,
  });
  return _transport;
}

function resetTransport() {
  _transport = null;
  _transportKey = '';
}

// Returns { sent: bool, testMode: bool, messageId?: string }.
// MAILFIX1: do not call SMTP verify() before every message. verify() opens a
// second authenticated SMTP session and can trip provider connection limits.
// Verification stays available through /api/settings/mail/verify and startup.
async function sendMail({ to, subject, text, html, headers }) {
  const c = cfg();

  if (c.testMode || !c.host) {
    log.info(`[mail:TEST] to=${to} subject="${subject}"`);
    if (text) log.info(`[mail:TEST] body: ${text.replace(/\s+/g, ' ').trim()}`);
    return { sent: false, testMode: true };
  }

  const t = transport(c);
  if (!t) {
    log.warn('[mail] SMTP configured but nodemailer not installed — falling back to TEST mode. Run: npm install');
    log.info(`[mail:TEST] to=${to} subject="${subject}" body: ${(text || '').trim()}`);
    return { sent: false, testMode: true };
  }

  const info = await t.sendMail({
    from: c.from,
    to,
    subject,
    text,
    html,
    headers: {
      'X-ACS-Mailer': 'MAILFIX1-B168',
      ...(headers || {}),
    },
  });
  const messageId = String(info?.messageId || '');
  log.info(`[mail] accepted to=${to} subject="${subject}" messageId=${messageId || '-'}`);
  return { sent: true, testMode: false, messageId };
}

// E-mail layouts live in emailTemplates.js. The sender intentionally keeps
// SMTP configuration separate from presentation so templates stay pure/testable.
async function sendLoginCode(to, code, meta = {}) {
  return sendMail({ to, ...templates.buildLoginCode(code, meta), headers: { 'X-ACS-Mail-Type': 'login-code' } });
}

// STUDIE1 B297: self-registration.
async function sendRegisterCode(to, code, meta = {}) {
  return sendMail({ to, ...templates.buildRegisterCode(code, meta), headers: { 'X-ACS-Mail-Type': 'register-code' } });
}

async function sendAlreadyRegistered(to, meta = {}) {
  return sendMail({ to, ...templates.buildAlreadyRegistered(meta), headers: { 'X-ACS-Mail-Type': 'register-existing' } });
}

async function sendTest(to) {
  return sendMail({ to, ...templates.buildTest(), headers: { 'X-ACS-Mail-Type': 'test' } });
}

async function sendActionCode(to, code, action, meta = {}) {
  return sendMail({ to, ...templates.buildActionCode(code, action, meta), headers: { 'X-ACS-Mail-Type': 'action-code' } });
}

async function sendMaintenanceNotice(to, notice = {}) {
  return sendMail({ to, ...templates.buildMaintenance(notice), headers: { 'X-ACS-Mail-Type': 'maintenance' } });
}

async function verify() {
  const c = cfg();
  if (c.testMode || !c.host) return { ok: false, skipped: true, reason: c.testMode ? 'test_mode' : 'not_configured' };
  const t = transport(c);
  if (!t) throw new Error('nodemailer_not_available');
  await t.verify();
  return { ok: true, host: c.host, port: c.port, secure: c.secure };
}

function publicStatus() {
  const c = cfg();
  const pass = envHas('SMTP_PASS') ? process.env.SMTP_PASS : getSetting(KEYS.pass, '');
  return {
    configured: !!c.host,
    testMode: !!c.testMode,
    host: c.host || '',
    port: c.port,
    secure: !!c.secure,
    user: c.user || '',
    from: c.from || '',
    password_set: !!pass,
    env_overrides: {
      host: envHas('SMTP_HOST'),
      port: envHas('SMTP_PORT'),
      secure: envHas('SMTP_SECURE'),
      user: envHas('SMTP_USER'),
      pass: envHas('SMTP_PASS'),
      from: envHas('SMTP_FROM'),
      testMode: envHas('MAIL_TEST_MODE'),
    },
  };
}

module.exports = {
  sendMail,
  sendLoginCode,
  sendRegisterCode,
  sendAlreadyRegistered,
  sendActionCode,
  sendTest,
  sendMaintenanceNotice,
  status: publicStatus,
  resetTransport,
  verify,
  KEYS,
};

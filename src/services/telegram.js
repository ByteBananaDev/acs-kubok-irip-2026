// src/services/telegram.js
//
// Optional Telegram channel for critical alarms, alongside the duty-officer
// e-mail and the UI banner. Configured by env:
//   ACS_TELEGRAM_BOT_TOKEN  — bot token from @BotFather
//   ACS_TELEGRAM_CHAT_ID    — target chat/channel id
// If unset (or ACS_TELEGRAM_DRYRUN=1) it logs instead of sending, mirroring the
// mailer's TEST mode, so non-prod environments don't try to reach the network.

'use strict';

const log = require('../util/logger');

function configured() {
  return Boolean(process.env.ACS_TELEGRAM_BOT_TOKEN && process.env.ACS_TELEGRAM_CHAT_ID);
}

async function sendAlert({ level, source, message, device_id }) {
  const text =
    `🚨 ACS ${String(level || '').toUpperCase()}\n` +
    `Источник: ${source}\n` +
    (device_id ? `Устройство: ${device_id}\n` : '') +
    (message ? `${message}\n` : '') +
    `Время: ${new Date().toISOString()}`;

  if (!configured() || process.env.ACS_TELEGRAM_DRYRUN === '1') {
    log.info(`[telegram:TEST] alert -> ${source}/${level}: ${message || ''}`);
    return { ok: true, dryrun: true };
  }

  const url = `https://api.telegram.org/bot${process.env.ACS_TELEGRAM_BOT_TOKEN}/sendMessage`;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: process.env.ACS_TELEGRAM_CHAT_ID, text }),
    });
    if (!res.ok) {
      log.warn(`telegram send failed: HTTP ${res.status}`);
      return { ok: false, status: res.status };
    }
    return { ok: true };
  } catch (e) {
    log.warn(`telegram send error: ${e.message}`);
    return { ok: false, error: e.message };
  }
}

module.exports = { sendAlert, configured };

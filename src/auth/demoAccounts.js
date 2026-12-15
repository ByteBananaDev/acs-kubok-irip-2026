// src/auth/demoAccounts.js
// Кубок ИРИП: the judges' test accounts are listed in ACS_DEMO_NO2FA.
// shortcut: env allow-list, remove the variable after the competition.
'use strict';

function demoLogins() {
  return String(process.env.ACS_DEMO_NO2FA || '').split(',').map(s => s.trim()).filter(Boolean);
}

function isDemo(user) {
  return !!user && demoLogins().includes(user.username);
}

module.exports = { demoLogins, isDemo };

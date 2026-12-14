// Secure one-time bootstrap administrator credentials.
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const production=require('../config/production');

function credentialsPath() { return path.join(production.dataDir(path.join(__dirname,'..','..')), 'bootstrap', 'initial-admin.txt'); }
function generatePassword() { return crypto.randomBytes(24).toString('base64url'); }
function config() {
  const generated=!process.env.ACS_BOOTSTRAP_ADMIN_PASSWORD;
  return {
    username:String(process.env.ACS_BOOTSTRAP_ADMIN_USERNAME || 'bootstrap-admin').trim(),
    password:String(process.env.ACS_BOOTSTRAP_ADMIN_PASSWORD || generatePassword()),
    email:String(process.env.ACS_BOOTSTRAP_ADMIN_EMAIL || '').trim(),
    fullName:String(process.env.ACS_BOOTSTRAP_ADMIN_NAME || 'Initial ACS Administrator').trim(),
    generated,
  };
}
function validate(c) {
  if (!/^[A-Za-z0-9_.-]{3,64}$/.test(c.username)) throw new Error('invalid ACS_BOOTSTRAP_ADMIN_USERNAME');
  if (c.password.length < 16) throw new Error('bootstrap password must contain at least 16 characters');
  if (c.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email)) throw new Error('invalid ACS_BOOTSTRAP_ADMIN_EMAIL');
}
function writeCredentials(c) {
  const file=credentialsPath(); fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
  const body=[
    'ACS INITIAL ADMINISTRATOR — ONE-TIME CREDENTIALS',
    `Username: ${c.username}`,
    `Password: ${c.password}`,
    c.email ? `Email: ${c.email}` : 'Email: set it while changing the temporary password',
    '', 'Open the ACS login page, sign in, change the password and configure email.',
    'This file is deleted automatically after successful bootstrap password change.', ''
  ].join('\n');
  fs.writeFileSync(file,body,{encoding:'utf8',mode:0o600,flag:'wx'});
  try { fs.chmodSync(file,0o600); } catch(_) {}
  return file;
}
function clearCredentials() { try { fs.unlinkSync(credentialsPath()); return true; } catch(e) { return e.code==='ENOENT'; } }
module.exports={credentialsPath,generatePassword,config,validate,writeCredentials,clearCredentials};

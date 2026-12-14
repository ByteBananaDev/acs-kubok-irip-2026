#!/usr/bin/env node
// Copies the ACS look into ACS Studie: theme, light theme, shell layout, sign-in
// page (auth19 + photo), theme boot script and the logo, plus the local math
// stylesheet (temml).
// ACS Studie is a separate service, so it cannot link ACS's /assets at run
// time; instead every copy carries the source path and its SHA-256, and
// tests/acs_assets.test.cjs fails when ACS changes and the copy is stale.
// Usage: node tools/sync_acs_styles.js   (from components/studie)
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const APP = path.resolve(__dirname, '..');
const REPO = path.resolve(APP, '..', '..');
const OUT = path.join(APP, 'public', 'assets');

const ACS_FILES = [
  ['public/assets/theme.css', 'acs/theme.css'],
  ['public/assets/theme-light.css', 'acs/theme-light.css'],
  ['public/assets/shell19.css', 'acs/shell19.css'],
  ['public/assets/auth19.css', 'acs/auth19.css'],
  ['public/assets/theme-boot.js', 'acs/theme-boot.js'],
  // the sign-in photo of auth19.css (url('/branding/mirea-campus.jpg')); Studie serves it at the same path
  ['branding-default/mirea-campus.jpg', 'acs/branding/mirea-campus.jpg'],
  ['public/assets/mirea-logo.svg', 'mirea-logo.svg'],
];
const VENDOR_FILES = [
  [path.join(APP, 'node_modules/temml/dist/Temml-Local.css'), 'vendor/temml/temml.css'],
  [path.join(APP, 'node_modules/temml/dist/Temml.woff2'), 'vendor/temml/Temml.woff2'],
  [path.join(APP, 'node_modules/temml/LICENSE'), 'vendor/temml/LICENSE'],
];

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function header(rel, hash, ext) {
  const text = `Copied from ACS ${rel} (sha256 ${hash}). Do not edit here: change the ACS file and run "npm run sync-acs-styles" in components/studie.`;
  return ext === '.css' || ext === '.js' ? `/* ${text} */\n` : '';
}

const manifest = { generated_by: 'tools/sync_acs_styles.js', acs: {}, vendor: {} };
for (const [rel, dst] of ACS_FILES) {
  const src = path.join(REPO, rel);
  const buf = fs.readFileSync(src);
  const hash = sha(buf);
  const out = path.join(OUT, dst);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, Buffer.concat([Buffer.from(header(rel, hash, path.extname(rel))), buf]));
  manifest.acs[dst] = { source: rel, sha256: hash };
}
for (const [src, dst] of VENDOR_FILES) {
  const buf = fs.readFileSync(src);
  const out = path.join(OUT, dst);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, buf);
  manifest.vendor[dst] = { source: path.relative(APP, src), sha256: sha(buf) };
}
fs.writeFileSync(path.join(OUT, 'acs', 'SOURCES.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log('ACS look synced:', Object.keys(manifest.acs).length, 'ACS files,', Object.keys(manifest.vendor).length, 'vendor files');

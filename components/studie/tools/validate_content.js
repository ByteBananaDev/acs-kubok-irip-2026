#!/usr/bin/env node
// Validates ACS Studie content: node tools/validate_content.js [--content DIR] [--overlay DIR] [--strict]
// Exit code 1 on errors (and on warnings with --strict). Part of `npm test`.
'use strict';

const path = require('node:path');
const { validateContent } = require('../src/content/validator');

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const APP = path.resolve(__dirname, '..');
const contentDir = path.resolve(opt('--content') || process.env.STUDIE_CONTENT_DIR || path.join(APP, 'content'));
const overlayDir = opt('--overlay') ? path.resolve(opt('--overlay')) : null;
const strict = args.includes('--strict');

const r = validateContent({ contentDir, overlayDir, publicDir: path.join(APP, 'public') });
const c = r.content;
const pub = (m) => [...m.values()].filter(x => x.status === 'published').length;
console.log(`ACS Studie content: ${c.modules.length} modules, ${c.lectures.size} lectures (${pub(c.lectures)} published), ` +
  `${c.tests.size} tests, ${c.viz.size} visualizations (${pub(c.viz)} published), ${c.tasks.size} tasks, ` +
  `${c.experiments.size} experiments (${pub(c.experiments)} published), ${c.problems.size} problems (${pub(c.problems)} published), ${c.glossary.size} terms`);
for (const e of r.errors) console.log('ERROR   ' + e);
for (const w of r.warnings) console.log('WARNING ' + w);
console.log(r.errors.length ? `FAILED: ${r.errors.length} error(s)` : `OK${r.warnings.length ? ` (${r.warnings.length} warning(s))` : ''}`);
process.exit(r.errors.length || (strict && r.warnings.length) ? 1 : 0);

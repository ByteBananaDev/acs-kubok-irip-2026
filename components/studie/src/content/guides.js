// Guide pages inside Studie: «Как начать» (/start) and «Руководство
// преподавателя» (/guide/teacher). The text lives in content/pages/*.md and is
// rendered by the course Markdown (src/content/markdown.js), so it is edited like
// lectures. %ACS% in a link is the address of ACS (STUDIE_ACS_PUBLIC_URL).
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const md = require('./markdown');

const GUIDES = {
  start: { file: 'start.md', title: 'Как начать', path: '/start' },
  teacher: { file: 'teacher-guide.md', title: 'Руководство преподавателя', path: '/guide/teacher' },
};

// Pages of Studie a guide may link to (the validator and tests check every link).
const KNOWN_PATHS = ['/', '/start', '/guide/teacher', '/profile', '/glossary', '/search', '/lab', '/experiments',
  '/review', '/teacher', '/admin', '/editor'];

function substitute(src, acsUrl) {
  if (acsUrl) return src.replace(/%ACS%/g, acsUrl);
  // Without an ACS address the link text stays, the link goes.
  return src.replace(/\[([^\]]+)\]\(%ACS%[^)]*\)/g, '$1');
}

function createGuides({ contentDir, acsUrl = '' }) {
  const cache = new Map();
  function get(key, glossary) {
    const g = GUIDES[key];
    if (!g) return null;
    const file = path.join(contentDir, 'pages', g.file);
    let st;
    try { st = fs.statSync(file); } catch (_) { return { ...g, key, missing: true, html: '', toc: [], errors: [`нет файла content/pages/${g.file}`] }; }
    const sig = `${st.mtimeMs}:${st.size}:${glossary ? glossary.size : 0}`;
    const hit = cache.get(key);
    if (hit && hit.sig === sig) return hit.page;
    const r = md.render(substitute(fs.readFileSync(file, 'utf8'), acsUrl), { glossary });
    const page = { ...g, key, html: r.html, toc: r.toc.filter(t => t.level === 2), links: r.links, errors: r.errors, warnings: r.warnings };
    cache.set(key, { sig, page });
    return page;
  }
  return { get };
}

// For the validator: rendering errors and links that lead nowhere.
function checkGuides({ contentDir, glossary }) {
  const issues = [];
  const guides = createGuides({ contentDir, acsUrl: 'https://acs.example' });
  for (const key of Object.keys(GUIDES)) {
    const p = guides.get(key, glossary);
    for (const e of p.errors) issues.push(`страница ${p.path}: ${e}`);
    for (const href of p.links || []) {
      const bare = href.split(/[?#]/)[0];
      if (!KNOWN_PATHS.includes(bare)) issues.push(`страница ${p.path}: ссылка ведёт на неизвестную страницу ${href}`);
    }
  }
  return issues;
}

module.exports = { GUIDES, KNOWN_PATHS, createGuides, checkGuides };

// Search over titles and descriptions of lectures, visualizations, experiments,
// glossary terms, plus the full text of lectures the user may read. The index
// is built from the loaded content (no extra storage, rebuilt on reload).
'use strict';

const { visibleStatus, hiddenFor } = require('./loader');

function norm(s) {
  return String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[ \s]+/g, ' ');
}

function buildIndex(c) {
  const docs = [];
  for (const m of c.modules) {
    docs.push({ type: 'module', id: m.id, title: m.title, desc: [m.description, ...(m.topics || [])].join(' '), url: `/module/${m.id}`, status: 'published' });
  }
  for (const l of c.lectures.values()) {
    docs.push({ type: 'lecture', id: l.id, title: l.title || l.id, desc: l.summary || '', text: l.rendered ? l.rendered.text : '',
      url: `/lecture/${l.id}`, status: l.status, module: l.module, overlayOnly: !l.inManifest, item: l,
      publicTitle: l.manifest.title || l.title || l.id, publicDesc: l.manifest.summary || '' });
  }
  for (const v of c.viz.values()) docs.push({ type: 'viz', id: v.id, title: v.title, desc: v.description || '', url: `/lab/${v.id}`, status: v.status, module: v.module });
  for (const t of c.tasks.values()) docs.push({ type: 'task', id: t.id, title: t.title || t.question, desc: t.question, url: `/lab/task/${t.id}`, status: t.status, module: t.module });
  for (const e of c.experiments.values()) docs.push({ type: 'experiment', id: e.id, title: e.title, desc: e.summary || '', url: `/experiments/${e.id}`, status: e.status, module: e.module, item: e });
  for (const g of c.glossary.values()) docs.push({ type: 'term', id: g.id, title: g.term, desc: g.definition + (g.symbol ? ' ' + g.symbol : ''), url: `/glossary#${g.id}`, status: 'published' });
  return docs.map(d => ({ ...d, _t: norm(d.title), _d: norm(d.desc), _x: norm(d.text) }));
}

function snippet(text, token) {
  const i = norm(text).indexOf(token);
  if (i < 0) return '';
  const start = Math.max(0, i - 60);
  return (start ? '…' : '') + String(text).slice(start, i + token.length + 90).trim() + '…';
}

function search(index, query, user, limit = 40) {
  const q = norm(query).trim();
  if (q.length < 2) return [];
  const tokens = q.split(' ').filter(t => t.length >= 2).slice(0, 8);
  if (!tokens.length) return [];
  const out = [];
  for (const d0 of index) {
    if (d0.overlayOnly && !(user && user.canPreview)) continue;
    const st = visibleStatus(d0.status, user, d0.item);
    // Students see unpublished lectures only by their course title and description.
    const d = st === 'planned' && (d0.type === 'lecture' || d0.type === 'experiment') && d0.publicTitle !== undefined ? { ...d0, title: d0.publicTitle, desc: d0.publicDesc, _t: norm(d0.publicTitle), _d: norm(d0.publicDesc) } : d0;
    const canReadText = st !== 'planned';
    let score = 0;
    let all = true;
    for (const t of tokens) {
      const inT = d._t.includes(t); const inD = d._d.includes(t); const inX = canReadText && d._x.includes(t);
      if (!inT && !inD && !inX) { all = false; break; }
      score += (inT ? 6 : 0) + (inD ? 2 : 0) + (inX ? 1 : 0);
    }
    if (!all) continue;
    if (d._t === q) score += 10;
    out.push({ type: d.type, id: d.id, title: d.title, url: d.url, status: st, score,
      snippet: d._t.includes(tokens[0]) || d._d.includes(tokens[0]) ? String(d.desc).slice(0, 180) : snippet(d.text, tokens[0]) });
  }
  return out.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title, 'ru')).slice(0, limit);
}

module.exports = { buildIndex, search, norm };

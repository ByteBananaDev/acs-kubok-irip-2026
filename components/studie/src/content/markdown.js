// ACS Studie Markdown: a strict, documented subset (docs/AUTHORING.md).
// Raw HTML is never passed through - every character of the source is escaped,
// so text imported from PPTX cannot inject markup. Formulas are LaTeX rendered
// to MathML on the server (temml), so pages need no math script and no CDN.
'use strict';

const temml = require('temml');

const CONTAINERS = {
  definition: { cls: 'blk-def', label: 'Определение' },
  example: { cls: 'blk-example', label: 'Разобранный пример' },
  practice: { cls: 'blk-practice', label: 'Из практики космоцентра' },
  mistakes: { cls: 'blk-mistakes', label: 'Типичные ошибки' },
  note: { cls: 'blk-note', label: 'Важно' },
  applicability: { cls: 'blk-note', label: 'Когда это верно' },
  summary: { cls: 'blk-summary', label: 'Итоги' },
  details: { cls: 'blk-details', label: 'Подробнее' },
  selfcheck: { special: true },
  formula: { special: true },
};

const TRANSLIT = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' };

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function slugify(text) {
  const s = String(text).toLowerCase().split('').map(ch => (ch in TRANSLIT ? TRANSLIT[ch] : ch)).join('');
  return s.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'section';
}

function stripTags(html) {
  return String(html).replace(/<annotation[^>]*>[\s\S]*?<\/annotation>/g, ' ').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;| /g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
}

// {#id key="value" key2=value}
function parseAttrs(raw) {
  const out = {};
  const s = String(raw || '').trim().replace(/^\{|\}$/g, '');
  const re = /#([a-z0-9][a-z0-9:_-]*)|([a-z_][a-z0-9_-]*)=(?:"([^"]*)"|(\S+))/gi;
  let m;
  while ((m = re.exec(s))) {
    if (m[1]) out.id = m[1];
    else out[m[2]] = m[3] !== undefined ? m[3] : m[4];
  }
  return out;
}

function renderMath(tex, display, ctx) {
  try {
    let out = temml.renderToString(String(tex).trim(), { displayMode: display, annotate: true, throwOnError: true, trust: false });
    // CSP forbids inline style attributes; the one temml adds to display math
    // (display:block math) is reproduced in studie.css.
    out = out.replace(/\sstyle="([^"]*)"/g, (_m, v) => {
      if (!/^display:block math;?$/.test(v.trim())) ctx.warn(`формула: удалён стиль "${v}" в ${tex}`);
      return '';
    });
    return out;
  } catch (e) {
    ctx.error(`формула не разобрана: ${String(e.message || e).slice(0, 160)} [${String(tex).slice(0, 80)}]`);
    return `<span class="math-error" title="Формула не разобрана">${esc(tex)}</span>`;
  }
}

function safeHref(href, ctx) {
  const h = String(href || '').trim();
  if (/^https?:\/\//i.test(h)) return h;
  if (/^\/[a-z0-9/_#?=&.-]*$/i.test(h)) { ctx.links.push(h); return h; }
  if (/^#[a-z0-9:_-]+$/i.test(h)) return h;
  ctx.error(`ссылка запрещена или некорректна: ${h}`);
  return null;
}

function inline(text, ctx) {
  const slots = [];
  const put = (html) => `\u0000${slots.push(html) - 1}\u0000`;
  let s = String(text);
  s = s.replace(/`([^`]+)`/g, (_m, c) => put(`<code>${esc(c)}</code>`));
  s = s.replace(/(^|[^\\$])\$([^$\n]+?)\$/g, (_m, pre, tex) => pre + put(renderMath(tex, false, ctx)));
  s = s.replace(/\\\$/g, '$');
  s = esc(s);
  s = s.replace(/\[\[([a-z0-9-]+)(?:\|([^\]]+))?\]\]/g, (_m, id, label) => {
    const term = ctx.glossary ? ctx.glossary.get(id) : null;
    ctx.terms.add(id);
    if (!term) { ctx.error(`термин глоссария не найден: ${id}`); return label || id; }
    return put(`<a class="term" href="/glossary#${esc(id)}" title="${esc(term.definition)}">${label || esc(term.term)}</a>`);
  });
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label, href) => {
    const raw = href.replace(/&amp;/g, '&');
    const ok = safeHref(raw, ctx);
    if (!ok) return label;
    const ext = /^https?:/i.test(ok) ? ' rel="noopener noreferrer" target="_blank"' : '';
    return put(`<a href="${esc(ok)}"${ext}>${label}</a>`);
  });
  s = s.replace(/\*\*([^*]+?)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[\s(«\u0000])\*([^*\s](?:[^*]*?[^*\s])?)\*(?=$|[\s.,;:!?)»\u0000])/g, '$1<em>$2</em>');
  s = s.replace(/(^|[\s(«])_([^_\s](?:[^_]*?[^_\s])?)_(?=$|[\s.,;:!?)»])/g, '$1<em>$2</em>');
  // Typography: never break the line between a number and the next word/unit.
  // Also keeps digit groups together: "137 900 000".
  s = s.replace(/(\d) (?=\S)/g, '$1 ');
  s = s.replace(/\u0000(\d+)\u0000/g, (_m, i) => slots[Number(i)]);
  return s;
}

// ── Block parser ──────────────────────────────────────────────
const RE = {
  heading: /^(#{2,4})\s+(.+?)(?:\s*\{#([a-z0-9][a-z0-9-]*)\})?\s*$/,
  open: /^:::\s*([a-z-]+)\s*(\{[^}]*\})?\s*(.*)$/,
  close: /^:::\s*$/,
  embed: /^\{\{\s*(viz|task|experiment)\s+([a-z0-9][a-z0-9-]*)\s*(.*?)\}\}\s*$/,
  image: /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)\s*$/,
  ul: /^(\s*)[-*]\s+(.*)$/,
  ol: /^(\s*)\d+[.)]\s+(.*)$/,
  fence: /^```/,
  hr: /^(-{3,}|\*{3,})\s*$/,
  table: /^\s*\|.*\|\s*$/,
  tableSep: /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/,
  quote: /^>\s?(.*)$/,
  mathOpen: /^\$\$/,
};

function parseEmbedState(raw) {
  const state = {};
  const re = /([a-z_][a-z0-9_]*)=(?:"([^"]*)"|(\S+))/gi;
  let m;
  while ((m = re.exec(raw || ''))) {
    const v = m[2] !== undefined ? m[2] : m[3];
    state[m[1]] = /^-?\d+(\.\d+)?(e-?\d+)?$/i.test(v) ? Number(v) : v;
  }
  return state;
}

function findClose(lines, start) {
  let depth = 1;
  for (let j = start; j < lines.length; j++) {
    if (RE.close.test(lines[j])) { depth -= 1; if (depth === 0) return j; }
    else if (RE.open.test(lines[j]) && CONTAINERS[RE.open.exec(lines[j])[1]]) depth += 1;
  }
  return -1;
}

function renderList(lines, i, ctx) {
  const first = RE.ul.exec(lines[i]) || RE.ol.exec(lines[i]);
  const ordered = !RE.ul.test(lines[i]);
  const indent = first[1].length;
  const items = [];
  while (i < lines.length) {
    const line = lines[i];
    const m = (ordered ? RE.ol : RE.ul).exec(line);
    if (m && m[1].length === indent) { items.push({ text: [m[2]], sub: [] }); i++; continue; }
    if (!line.trim()) {
      const nxt = lines[i + 1] || '';
      const nm = RE.ul.exec(nxt) || RE.ol.exec(nxt);
      if (nm && nm[1].length >= indent) { i++; continue; }
      break;
    }
    const lead = /^(\s*)/.exec(line)[1].length;
    if (lead > indent && items.length) {
      if (RE.ul.test(line) || RE.ol.test(line)) items[items.length - 1].sub.push(line);
      else items[items.length - 1].text.push(line.trim());
      i++; continue;
    }
    break;
  }
  const tag = ordered ? 'ol' : 'ul';
  const html = `<${tag}>` + items.map(it => {
    const sub = it.sub.length ? parseBlocks(it.sub.map(l => l.replace(new RegExp('^\\s{0,' + (indent + 2) + '}'), '')), ctx) : '';
    const text = inline(it.text.join(' '), ctx);
    ctx.text.push(stripTags(text));
    return `<li>${text}${sub}</li>`;
  }).join('') + `</${tag}>`;
  return { html, next: i };
}

function splitRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  const cells = [];
  let cur = '';
  let inMath = false;
  for (let k = 0; k < s.length; k++) {
    const ch = s[k];
    if (ch === '$' && s[k - 1] !== '\\') inMath = !inMath;
    if (ch === '|' && !inMath && s[k - 1] !== '\\') { cells.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells.map(c => c.replace(/\\\|/g, '|'));
}

function renderTable(lines, i, ctx) {
  const head = splitRow(lines[i]);
  const aligns = splitRow(lines[i + 1]).map(c => (/^:-+:$/.test(c) ? 'center' : /-+:$/.test(c) ? 'right' : null));
  let j = i + 2;
  const rows = [];
  while (j < lines.length && RE.table.test(lines[j])) { rows.push(splitRow(lines[j])); j++; }
  const cell = (tag, c, k) => `<${tag}${aligns[k] ? ` class="al-${aligns[k]}"` : ''}>${inline(c, ctx)}</${tag}>`;
  const html = '<div class="table-wrap" tabindex="0"><table><thead><tr>' + head.map((c, k) => cell('th', c, k)).join('') +
    '</tr></thead><tbody>' + rows.map(r => '<tr>' + head.map((_, k) => cell('td', r[k] ?? '', k)).join('') + '</tr>').join('') +
    '</tbody></table></div>';
  ctx.text.push(stripTags(html));
  return { html, next: j };
}

function renderSelfcheck(attrs, body, ctx) {
  const id = attrs.id;
  if (!id) { ctx.error('самопроверка без идентификатора {#sc-...}'); return ''; }
  const q = [];
  const options = [];
  const explain = [];
  for (const raw of body) {
    const line = raw.trimEnd();
    const opt = /^\s*-\s+\[( |x|X)\]\s+(.*)$/.exec(line);
    if (opt) {
      const [text, feedback] = opt[2].split(/\s+\/\/\s+/);
      options.push({ id: String.fromCharCode(97 + options.length), correct: opt[1].toLowerCase() === 'x', text: text.trim(), feedback: (feedback || '').trim() });
    } else if (/^\s*\?\s+/.test(line)) explain.push(line.replace(/^\s*\?\s+/, ''));
    else if (line.trim() && !options.length) q.push(line.trim());
  }
  const correct = options.filter(o => o.correct).map(o => o.id);
  if (options.length < 2) ctx.error(`самопроверка ${id}: нужно не меньше двух вариантов`);
  if (!correct.length) ctx.error(`самопроверка ${id}: не отмечен правильный ответ`);
  if (!explain.length) ctx.error(`самопроверка ${id}: нет объяснения (строка «? ...»)`);
  const multiple = correct.length > 1;
  const qHtml = inline(q.join(' '), ctx);
  const explainHtml = inline(explain.join(' '), ctx);
  ctx.selfchecks.set(id, {
    id, multiple, correct,
    options: options.map(o => ({ id: o.id, feedbackHtml: o.feedback ? inline(o.feedback, ctx) : '' })),
    explanationHtml: explainHtml,
  });
  ctx.text.push(stripTags(qHtml));
  const type = multiple ? 'checkbox' : 'radio';
  return `<section class="selfcheck" id="${esc(id)}" data-selfcheck="${esc(id)}" aria-labelledby="${esc(id)}-q">` +
    `<div class="sc-kicker">Самопроверка${multiple ? ' · несколько ответов' : ''}</div>` +
    `<div class="sc-q" id="${esc(id)}-q">${qHtml}</div>` +
    `<fieldset class="sc-options"><legend class="sr-only">Варианты ответа</legend>` +
    options.map(o => `<label class="sc-opt"><input type="${type}" name="${esc(id)}" value="${o.id}"><span>${inline(o.text, ctx)}</span></label>`).join('') +
    '</fieldset><div class="sc-actions"><button type="button" class="btn secondary sc-check">Проверить</button></div>' +
    '<div class="sc-feedback" role="status" aria-live="polite"></div></section>';
}

function renderFormula(attrs, body, ctx) {
  const id = attrs.id;
  if (!id || !/^f-[a-z0-9-]+$/.test(id)) ctx.error('формула без идентификатора {#f-...}');
  const blank = body.findIndex(l => !l.trim());
  const texLines = blank === -1 ? body : body.slice(0, blank);
  const legend = blank === -1 ? [] : body.slice(blank + 1);
  const tex = texLines.join(' ').trim();
  const math = renderMath(tex, true, ctx);
  const symbols = String(attrs.symbols || '').split(',').map(s => s.trim()).filter(Boolean);
  ctx.formulas.push({ id, title: attrs.title || '', tex, symbols, applicability: attrs.when || '' });
  const legendHtml = legend.length ? `<div class="formula-legend">${parseBlocks(legend, ctx)}</div>` : '';
  const when = attrs.when ? `<div class="formula-when"><b>Когда верно:</b> ${inline(attrs.when, ctx)}</div>` : '';
  return `<figure class="formula" id="${esc(id || '')}" data-formula="${esc(id || '')}">` +
    (attrs.title ? `<figcaption>${inline(attrs.title, ctx)}</figcaption>` : '') +
    `<div class="formula-math">${math}</div>${legendHtml}${when}</figure>`;
}

function renderContainer(name, attrs, title, body, ctx) {
  if (name === 'selfcheck') return renderSelfcheck(attrs, body, ctx);
  if (name === 'formula') return renderFormula(attrs, body, ctx);
  const def = CONTAINERS[name];
  const inner = parseBlocks(body, ctx);
  const idAttr = attrs.id ? ` id="${esc(attrs.id)}"` : '';
  if (name === 'details') {
    return `<details class="blk ${def.cls}"${idAttr}><summary>${title ? inline(title, ctx) : def.label}</summary>${inner}</details>`;
  }
  const origin = name === 'practice' ? '<span class="blk-origin">Материал ACS Studie</span>' : '';
  const t = title ? `<div class="blk-title">${inline(title, ctx)}</div>` : '';
  return `<aside class="blk ${def.cls}"${idAttr} aria-label="${esc(def.label)}"><div class="blk-kicker">${esc(def.label)}${origin}</div>${t}${inner}</aside>`;
}

function renderEmbed(kind, id, rest, ctx) {
  if (kind === 'viz') {
    const viz = ctx.lookupViz ? ctx.lookupViz(id) : null;
    ctx.vizRefs.push(id);
    if (!viz) { ctx.error(`визуализация не найдена: ${id}`); return ''; }
    const state = parseEmbedState(rest);
    return `<figure class="viz-embed" data-viz="${esc(id)}" data-component="${esc(viz.component || '')}" data-state="${esc(JSON.stringify(state))}">` +
      `<div class="viz-host"></div><figcaption><a href="/lab/${esc(id)}">${esc(viz.title)}</a> · открыть в «Лаборатории»</figcaption>` +
      // On paper the model is replaced by its name and description (studie.css @media print).
      `<div class="print-only viz-print"><b>Модель «${esc(viz.title)}»</b> - интерактивная, в онлайн-версии лекции и в «Лаборатории». ${esc(viz.description || '')}</div>` +
      `<noscript><p class="msg warn">Интерактивная модель работает при включённом JavaScript. ${esc(viz.description || '')}</p></noscript></figure>`;
  }
  if (kind === 'task') {
    ctx.taskRefs.push(id);
    const task = ctx.lookupTask ? ctx.lookupTask(id) : null;
    if (!task) { ctx.error(`задание не найдено: ${id}`); return ''; }
    // The task is drawn by studie.js inside the section; its printed version stays outside it.
    return `<section class="predict-task" id="task-${esc(id)}" data-task="${esc(id)}" aria-label="Предскажи и проверь"><div class="page-state page-state-loading"><div class="page-state-title">Загрузка задания…</div></div></section>` +
      `<div class="print-only viz-print"><b>Задание «предскажи → проверь».</b> ${inline(String(task.question || ''), ctx)} Выполняется с моделью в онлайн-версии лекции.</div>`;
  }
  ctx.expRefs.push(id);
  const exp = ctx.lookupExperiment ? ctx.lookupExperiment(id) : null;
  if (!exp) { ctx.error(`опыт не найден: ${id}`); return ''; }
  return `<a class="exp-card" href="/experiments/${esc(id)}"><span class="exp-kind">${exp.kind === 'real' ? 'Реальный опыт' : 'Виртуальный опыт'}</span><b>${esc(exp.title)}</b><span>${esc(exp.summary || '')}</span></a>`;
}

function parseBlocks(lines, ctx) {
  const out = [];
  let para = [];
  const flush = () => {
    if (!para.length) return;
    const html = inline(para.join(' '), ctx);
    ctx.text.push(stripTags(html));
    out.push(`<p>${html}</p>`);
    para = [];
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { flush(); i++; continue; }
    let m;
    if ((m = RE.open.exec(line)) && CONTAINERS[m[1]]) {
      flush();
      const close = findClose(lines, i + 1);
      if (close === -1) { ctx.error(`блок :::${m[1]} не закрыт (строка «${line.slice(0, 40)}»)`); i++; continue; }
      out.push(renderContainer(m[1], parseAttrs(m[2]), m[3].trim(), lines.slice(i + 1, close), ctx));
      i = close + 1; continue;
    }
    if (RE.open.test(line) || RE.close.test(line)) {
      flush(); ctx.error(`неизвестный блок: ${line.trim().slice(0, 40)}`); i++; continue;
    }
    if ((m = RE.heading.exec(line))) {
      flush();
      const level = m[1].length;
      const titleHtml = inline(m[2], ctx);
      let id = m[3];
      if (!id) { id = slugify(stripTags(titleHtml)); if (level === 2) ctx.warn(`раздел без явного id: «${stripTags(titleHtml)}»`); }
      if (ctx.ids.has(id)) { ctx.error(`повтор идентификатора раздела: ${id}`); }
      ctx.ids.add(id);
      ctx.toc.push({ id, level, title: stripTags(titleHtml) });
      ctx.text.push(stripTags(titleHtml));
      out.push(`<h${level} id="${esc(id)}" data-section="${level === 2 ? esc(id) : ''}">${titleHtml}</h${level}>`);
      i++; continue;
    }
    if (RE.mathOpen.test(line)) {
      flush();
      let buf = line.replace(/^\$\$/, '');
      let j = i;
      while (!/\$\$\s*(\{[^}]*\})?\s*$/.test(buf) || (j === i && buf.trim() === '')) {
        j++;
        if (j >= lines.length) { ctx.error('формула $$ не закрыта'); break; }
        buf += '\n' + lines[j];
      }
      const am = /\$\$\s*(\{[^}]*\})?\s*$/.exec(buf);
      const tex = buf.replace(/\$\$\s*(\{[^}]*\})?\s*$/, '');
      const attrs = parseAttrs(am && am[1]);
      out.push(`<div class="math-display"${attrs.id ? ` id="${esc(attrs.id)}"` : ''}>${renderMath(tex, true, ctx)}</div>`);
      i = j + 1; continue;
    }
    if ((m = RE.embed.exec(line))) { flush(); out.push(renderEmbed(m[1], m[2], m[3], ctx)); i++; continue; }
    if ((m = RE.image.exec(line))) {
      flush();
      const src = ctx.resolveMedia ? ctx.resolveMedia(m[2]) : null;
      if (!src) { ctx.error(`изображение не найдено или путь запрещён: ${m[2]}`); i++; continue; }
      if (!m[1].trim()) ctx.error(`у изображения нет описания (alt): ${m[2]}`);
      out.push(`<figure class="fig"><img src="${esc(src)}" alt="${esc(m[1])}" loading="lazy">${m[3] ? `<figcaption>${inline(m[3], ctx)}</figcaption>` : ''}</figure>`);
      i++; continue;
    }
    if (RE.fence.test(line)) {
      flush();
      let j = i + 1;
      const code = [];
      while (j < lines.length && !RE.fence.test(lines[j])) { code.push(lines[j]); j++; }
      out.push(`<pre class="code"><code>${esc(code.join('\n'))}</code></pre>`);
      i = j + 1; continue;
    }
    if (RE.table.test(line) && RE.tableSep.test(lines[i + 1] || '')) {
      flush(); const r = renderTable(lines, i, ctx); out.push(r.html); i = r.next; continue;
    }
    if (RE.ul.test(line) || RE.ol.test(line)) {
      flush(); const r = renderList(lines, i, ctx); out.push(r.html); i = r.next; continue;
    }
    if (RE.quote.test(line)) {
      flush();
      const q = [];
      while (i < lines.length && RE.quote.test(lines[i])) { q.push(RE.quote.exec(lines[i])[1]); i++; }
      out.push(`<blockquote>${parseBlocks(q, ctx)}</blockquote>`);
      continue;
    }
    if (RE.hr.test(line)) { flush(); out.push('<hr>'); i++; continue; }
    para.push(line.trim());
    i++;
  }
  flush();
  return out.join('\n');
}

function createContext(opts = {}) {
  const errors = [];
  const warnings = [];
  return {
    glossary: opts.glossary || null,
    lookupViz: opts.lookupViz || null,
    lookupTask: opts.lookupTask || null,
    lookupExperiment: opts.lookupExperiment || null,
    resolveMedia: opts.resolveMedia || null,
    toc: [], formulas: [], terms: new Set(), vizRefs: [], taskRefs: [], expRefs: [], links: [],
    selfchecks: new Map(), text: [], ids: new Set(), errors, warnings,
    error: (m) => errors.push(m),
    warn: (m) => warnings.push(m),
  };
}

function render(src, opts = {}) {
  const ctx = createContext(opts);
  const lines = String(src || '').replace(/\r\n?/g, '\n').split('\n');
  const html = parseBlocks(lines, ctx);
  return {
    html,
    toc: ctx.toc,
    formulas: ctx.formulas,
    terms: [...ctx.terms],
    vizRefs: ctx.vizRefs,
    taskRefs: ctx.taskRefs,
    expRefs: ctx.expRefs,
    links: ctx.links,
    selfchecks: ctx.selfchecks,
    text: ctx.text.join(' '),
    errors: ctx.errors,
    warnings: ctx.warnings,
  };
}

// Short inline fragments from JSON content (test questions, task texts).
function renderInline(src, opts = {}) {
  const ctx = createContext(opts);
  const html = inline(src, ctx);
  return { html, errors: ctx.errors, warnings: ctx.warnings };
}

module.exports = { render, renderInline, renderMath: (tex, display = false) => renderMath(tex, display, createContext()), esc, slugify, stripTags };

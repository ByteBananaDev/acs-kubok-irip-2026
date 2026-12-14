// Content validator: unique ids, prerequisites, required fields of published
// material, test correctness, embedded visualizations, sources and slides.
// Used by tools/validate_content.js, by the test suite and at server start.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { loadContent, STATUSES } = require('./loader');
const engine = require('../tests/engine');
const experiments = require('../experiments');
const problems = require('../problems');
const { checkGuides } = require('./guides');

const LECTURE_REQUIRED = ['title', 'module', 'status', 'origin', 'summary', 'goals', 'prerequisites', 'key_concepts', 'next', 'updated'];
const ORIGINS = ['studie', 'teacher'];
const AVAILABILITY = ['available', 'unavailable'];

function validateContent({ contentDir, overlayDir = null, publicDir }) {
  const c = loadContent({ contentDir, overlayDir });
  const errors = c.issues.filter(i => i.level === 'error').map(i => `${i.where}: ${i.msg}`);
  const warnings = c.issues.filter(i => i.level === 'warning').map(i => `${i.where}: ${i.msg}`);
  const err = (where, msg) => errors.push(`${where}: ${msg}`);
  const warn = (where, msg) => warnings.push(`${where}: ${msg}`);
  const isLecture = (id) => c.lectures.has(id);
  const isModule = (id) => c.moduleById.has(id);

  for (const m of c.modules) {
    const w = `модуль ${m.id}`;
    if (!m.title) err(w, 'нет title');
    if (!m.description) err(w, 'нет description');
    for (const p of m.prerequisites || []) if (!isModule(p) && !isLecture(p)) err(w, `предварительное знание не найдено: ${p}`);
  }

  for (const l of c.lectures.values()) {
    const w = `лекция ${l.id}`;
    if (!l.title) err(w, 'нет названия');
    if (!l.meta) continue;
    const meta = l.meta;
    if (l.status === 'published' || l.status === 'review') {
      // Published material must be complete; a draft under review only gets
      // warnings, so an imported draft can be looked at before it is finished.
      const report = l.status === 'published' ? err : warn;
      for (const f of LECTURE_REQUIRED) {
        const v = meta[f];
        if (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length && f !== 'prerequisites')) report(w, `нет обязательного поля ${f}`);
      }
      if (!ORIGINS.includes(meta.origin)) err(w, `origin должен быть ${ORIGINS.join(' или ')}`);
      if (meta.origin === 'teacher' && !(meta.sources || []).length) err(w, 'материал преподавателя без ссылки на исходный файл (sources)');
      if (l.rendered && l.rendered.toc.filter(t => t.level === 2).length < 2) report(w, 'нужно не меньше двух разделов «##»');
      if (meta.next && typeof meta.next === 'object' && !meta.next.text) report(w, 'next.text: связь со следующей темой');
    }
    if (!STATUSES.includes(meta.status)) err(w, `неизвестный статус ${meta.status}`);
    for (const p of meta.prerequisites || []) {
      const id = typeof p === 'string' ? p : p?.id;
      if (!isLecture(id) && !isModule(id)) err(w, `предварительное знание не найдено: ${id}`);
    }
    if (meta.next && meta.next.id && !isLecture(meta.next.id) && !isModule(meta.next.id)) err(w, `следующая тема не найдена: ${meta.next.id}`);
    for (const t of meta.key_concepts || []) if (!c.glossary.has(t)) err(w, `понятие не найдено в глоссарии: ${t}`);
    for (const e of meta.experiments || []) if (!c.experiments.has(e)) err(w, `опыт не найден: ${e}`);
    for (const s of meta.sources || []) {
      const src = c.sources.get(s.source);
      if (!src) { err(w, `файл-источник не найден в sources.json: ${s.source}`); continue; }
      for (const n of s.slides || []) {
        if (!Number.isInteger(n) || n < 1 || n > Number(src.slides || 0)) err(w, `слайд ${n} вне диапазона 1-${src.slides} в ${s.source}`);
      }
    }
    if (l.rendered) {
      for (const v of l.rendered.vizRefs) {
        const viz = c.viz.get(v);
        if (viz && l.status === 'published' && viz.status !== 'published') err(w, `встроена неопубликованная визуализация ${v}`);
      }
      for (const t of l.rendered.taskRefs) {
        const task = c.tasks.get(t);
        if (task && l.status === 'published' && task.status !== 'published') err(w, `встроено неопубликованное задание ${t}`);
      }
      for (const href of l.rendered.links) {
        const m = /^\/(lecture|module|lab|experiments)\/([a-z0-9-]+)/.exec(href);
        if (!m) continue;
        const ok = m[1] === 'lecture' ? isLecture(m[2]) : m[1] === 'module' ? isModule(m[2]) : m[1] === 'lab' ? c.viz.has(m[2]) : c.experiments.has(m[2]);
        if (!ok) err(w, `ссылка ведёт на несуществующий материал: ${href}`);
      }
      for (const f of l.rendered.formulas) {
        for (const s of f.symbols) if (!c.symbols.has(s)) err(w, `формула ${f.id}: обозначение «${s}» не описано в glossary.json/symbols`);
      }
      if (l.status === 'published' && !l.rendered.selfchecks.size) err(w, 'нет ни одного вопроса самопроверки');
    }
  }

  for (const t of c.tests.values()) {
    for (const e of engine.validateTest(t)) errors.push(e);
    const l = t.lecture ? c.lectures.get(t.lecture) : null;
    if (l && l.meta && l.meta.test && l.meta.test !== t.id) err(`тест ${t.id}`, `в meta.json лекции указан другой тест: ${l.meta.test}`);
  }
  for (const l of c.lectures.values()) {
    if (l.meta?.test && !c.tests.has(l.meta.test)) err(`лекция ${l.id}`, `тест ${l.meta.test} не найден (нужен test.json рядом с лекцией)`);
  }

  for (const v of c.viz.values()) {
    const w = `визуализация ${v.id}`;
    if (!v.title) err(w, 'нет title');
    if (!isModule(v.module)) err(w, `модуль не найден: ${v.module}`);
    if (v.status !== 'planned' && publicDir) {
      const file = path.join(publicDir, 'assets', 'viz', `${v.component}.js`);
      if (!fs.existsSync(file)) err(w, `нет компонента ${path.relative(publicDir, file)}`);
    }
  }

  for (const t of c.tasks.values()) {
    const w = `задание ${t.id}`;
    if (!STATUSES.includes(t.status)) err(w, `неизвестный статус ${t.status}`);
    const viz = c.viz.get(t.viz);
    if (!viz) err(w, `визуализация не найдена: ${t.viz}`);
    else if (t.status === 'published' && viz.status !== 'published') err(w, `визуализация ${t.viz} не опубликована`);
    if (!isModule(t.module)) err(w, `модуль не найден: ${t.module}`);
    if (!t.question) err(w, 'нет вопроса');
    if (!t.instruction) err(w, 'нет инструкции, что изменить в модели');
    const opts = t.options || [];
    if (opts.length < 2) err(w, 'нужно не меньше двух вариантов предсказания');
    if (!opts.some(o => o.id === t.correct)) err(w, 'correct не совпадает ни с одним вариантом');
    if (!t.explanation) err(w, 'нет объяснения');
  }

  for (const e of c.experiments.values()) {
    const w = `опыт ${e.id}`;
    if (!['real', 'virtual'].includes(e.kind)) err(w, `kind должен быть real или virtual`);
    if (!isModule(e.module)) err(w, `модуль не найден: ${e.module}`);
    if (e.availability !== undefined) {
      const a = e.availability;
      if (!a || typeof a !== 'object' || Array.isArray(a)) err(w, 'availability - объект { state, reason }');
      else {
        if (!AVAILABILITY.includes(a.state)) err(w, `availability.state должен быть ${AVAILABILITY.join(' или ')}`);
        if (a.reason !== undefined && (typeof a.reason !== 'string' || a.reason.length > 400)) err(w, 'availability.reason - строка до 400 символов');
        if (a.state === 'unavailable' && !(typeof a.reason === 'string' && a.reason.trim())) err(w, 'недоступный опыт без причины (availability.reason)');
        if (a.checked !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(String(a.checked))) err(w, 'availability.checked - дата ГГГГ-ММ-ДД');
        for (const k of Object.keys(a)) if (!['state', 'reason', 'checked'].includes(k)) err(w, `availability: неизвестное поле ${k}`);
      }
    } else if (e.station && e.status !== 'planned') {
      err(w, 'опыт на станции без availability: укажите, доступен ли он на станции сейчас');
    }
    if (e.status === 'planned') continue;
    const m = e.meta || {};
    for (const l of m.lectures || []) if (!isLecture(l)) err(w, `лекция не найдена: ${l}`);
    if (!m.goal) err(w, 'нет цели (goal)');
    if (!e.rendered) err(w, 'нет experiment.md');
    if (e.kind === 'real') {
      if (!(m.equipment || []).length) err(w, 'нет списка оборудования');
      if (!(m.safety || []).length) err(w, 'нет техники безопасности');
      const proc = experiments.get(m.processor);
      if (!proc) err(w, `неизвестный обработчик результатов: ${m.processor}`);
      if (!(m.table?.columns || []).length) err(w, 'нет таблицы измерений (table.columns)');
      else if (proc && proc.columns) {
        // The page builds the table from meta.json, the server reads it by the
        // processor's columns: the two must agree.
        const ids = m.table.columns.map(col => col.id).join(',');
        const want = proc.columns.map(col => col.id).join(',');
        if (ids !== want) err(w, `столбцы таблицы (${ids}) не совпадают с обработчиком ${proc.id} (${want})`);
        for (const pc of proc.columns.filter(x => x.type === 'choice')) {
          const mc = m.table.columns.find(x => x.id === pc.id);
          const vals = (mc?.options || []).map(o => o.value).sort().join(',');
          if (mc && vals !== pc.options.slice().sort().join(',')) err(w, `столбец ${pc.id}: варианты (options) не совпадают с обработчиком: нужны ${pc.options.join(', ')}`);
          if (mc && (mc.options || []).some(o => !o.label)) err(w, `столбец ${pc.id}: у варианта нет label`);
        }
      }
      if (proc && proc.params) {
        const known = new Set(proc.params.map(p => p.id));
        for (const p of m.params || []) if (!known.has(p.id)) err(w, `параметр ${p.id} не известен обработчику ${proc.id}`);
      }
      if (!(m.questions || []).length) err(w, 'нет контрольных вопросов');
    } else {
      const viz = c.viz.get(m.viz);
      if (!viz || viz.status !== 'published') err(w, `виртуальный опыт должен использовать опубликованную визуализацию (${m.viz})`);
      if (m.task && !c.tasks.has(m.task)) err(w, `задание не найдено: ${m.task}`);
      if (!m.hypothesis) err(w, 'нет гипотезы');
    }
  }

  // Problem book: errors for published problems, warnings for drafts (src/problems.js).
  const pr = problems.validateProblems(c);
  errors.push(...pr.errors);
  warnings.push(...pr.warnings);

  for (const s of c.symbols.values()) {
    if (s.term && !c.glossary.has(s.term)) err(`обозначение ${s.id}`, `термин не найден: ${s.term}`);
  }

  // Guide pages (content/pages/*.md): render without errors, links to existing pages.
  for (const e of checkGuides({ contentDir, glossary: c.glossary })) errors.push(e);
  // One quantity - one symbol: two registry entries with the same symbol must
  // say how they are told apart.
  const bySymbol = new Map();
  for (const s of c.symbols.values()) {
    const list = bySymbol.get(s.symbol) || [];
    list.push(s); bySymbol.set(s.symbol, list);
  }
  for (const [sym, list] of bySymbol) {
    if (list.length > 1 && list.some(s => !s.note)) warn('glossary.json', `обозначение «${sym}» используется для ${list.map(s => s.quantity).join(', ')} - добавьте note о различии`);
  }

  return { ok: errors.length === 0, errors, warnings, content: c };
}

module.exports = { validateContent };

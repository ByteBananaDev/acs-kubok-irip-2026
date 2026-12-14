// Tests after lectures: question bank -> random subset per attempt, shuffled
// options, grading only on the server, review with explanations.
'use strict';

const crypto = require('node:crypto');
const md = require('../content/markdown');
const units = require('../units');

const TYPES = ['single', 'multiple', 'numeric', 'match'];

function shuffle(arr, rnd = Math.random) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function html(text, glossary) { return md.renderInline(String(text || ''), { glossary }).html; }

// Static checks shared by the validator (no rendering side effects).
function validateTest(t) {
  const errs = [];
  const where = `тест ${t.id}`;
  if (!t.title) errs.push(`${where}: нет title`);
  const bank = t.questions || [];
  const per = Number(t.questions_per_attempt || bank.length);
  if (!(Number(t.pass_percent) > 0 && Number(t.pass_percent) <= 100)) errs.push(`${where}: pass_percent должен быть в (0; 100]`);
  if (!(per >= 1)) errs.push(`${where}: questions_per_attempt должен быть ≥ 1`);
  if (per > bank.length) errs.push(`${where}: в банке ${bank.length} вопросов, а за попытку нужно ${per}`);
  const ids = new Set();
  for (const q of bank) {
    const qw = `${where}, вопрос ${q.id}`;
    if (!q.id || ids.has(q.id)) errs.push(`${where}: пустой или повторный id вопроса «${q.id}»`);
    ids.add(q.id);
    if (!TYPES.includes(q.type)) { errs.push(`${qw}: неизвестный тип ${q.type}`); continue; }
    if (!q.text) errs.push(`${qw}: нет текста вопроса`);
    if (!q.explanation) errs.push(`${qw}: нет пояснения к правильному ответу`);
    if (q.type === 'single' || q.type === 'multiple') {
      const opts = q.options || [];
      const oids = new Set(opts.map(o => o.id));
      if (oids.size !== opts.length) errs.push(`${qw}: повторяются id вариантов`);
      const correct = opts.filter(o => o.correct === true).length;
      if (opts.length < 2) errs.push(`${qw}: нужно не меньше двух вариантов`);
      if (q.type === 'single' && correct !== 1) errs.push(`${qw}: у вопроса с одним ответом должен быть ровно один правильный вариант (сейчас ${correct})`);
      if (q.type === 'multiple' && (correct < 1 || correct === opts.length)) errs.push(`${qw}: в вопросе с несколькими ответами нужен хотя бы один правильный и один неправильный вариант`);
      for (const o of opts) if (!o.text) errs.push(`${qw}: пустой вариант ${o.id}`);
    }
    if (q.type === 'numeric') {
      const a = q.answer || {};
      if (!Number.isFinite(Number(a.value))) errs.push(`${qw}: нет числового значения ответа`);
      if (!('unit' in a)) errs.push(`${qw}: не указана единица ответа (для безразмерных величин unit: "")`);
      else if (a.unit && !units.parseUnit(a.unit)) errs.push(`${qw}: неизвестная единица «${a.unit}»`);
      const tol = a.tolerance || {};
      if (!(Number(tol.abs) > 0 || Number(tol.rel) > 0)) errs.push(`${qw}: не задан допуск (tolerance.abs или tolerance.rel)`);
      for (const mstk of q.mistakes || []) {
        if (!Number.isFinite(Number(mstk.value)) || !mstk.explain) errs.push(`${qw}: типичная ошибка без value/explain`);
      }
    }
    if (q.type === 'match') {
      const pairs = q.pairs || [];
      if (pairs.length < 2) errs.push(`${qw}: нужно не меньше двух пар`);
      const L = new Set(pairs.map(p => p.left));
      const R = new Set(pairs.map(p => p.right));
      if (L.size !== pairs.length || R.size !== pairs.length) errs.push(`${qw}: левые и правые элементы пар должны быть уникальны`);
    }
  }
  return errs;
}

function createPlan(test, rnd = Math.random) {
  const bank = test.questions || [];
  const per = Math.min(Number(test.questions_per_attempt || bank.length), bank.length);
  const picked = test.shuffle === false ? bank.slice(0, per) : shuffle(bank, rnd).slice(0, per);
  return {
    questions: picked.map(q => {
      const item = { id: q.id };
      if (q.type === 'single' || q.type === 'multiple') item.order = test.shuffle_options === false ? q.options.map(o => o.id) : shuffle(q.options.map(o => o.id), rnd);
      if (q.type === 'match') item.right = shuffle(q.pairs.map((_, i) => 'r' + i), rnd);
      return item;
    }),
  };
}

// What the browser receives before submitting: no correct flags, no answers,
// no explanations.
function publicQuestions(test, plan, glossary) {
  const byId = new Map(test.questions.map(q => [q.id, q]));
  return plan.questions.map((item, n) => {
    const q = byId.get(item.id);
    const base = { n: n + 1, id: q.id, type: q.type, html: html(q.text, glossary) };
    if (q.type === 'single' || q.type === 'multiple') {
      const opts = new Map(q.options.map(o => [o.id, o]));
      base.options = item.order.map(id => ({ id, html: html(opts.get(id).text, glossary) }));
    }
    if (q.type === 'numeric') {
      base.hint = q.hint || 'Введите число и единицу, например: 0,5 кВ';
    }
    if (q.type === 'match') {
      base.left = q.pairs.map((p, i) => ({ id: 'l' + i, html: html(p.left, glossary) }));
      base.right = item.right.map(rid => ({ id: rid, html: html(q.pairs[Number(rid.slice(1))].right, glossary) }));
    }
    return base;
  });
}

function sameSet(a, b) {
  const A = new Set(a); const B = new Set(b);
  return A.size === B.size && [...A].every(x => B.has(x));
}

const NUMERIC_REASON = {
  not_a_number: 'Ответ не распознан как число. Пример записи: 0,5 кВ или 5·10^-4 м.',
  unit_missing: 'Не указана единица. Число без единицы не описывает величину.',
  unit_unknown: 'Единица не распознана.',
  unit_mismatch: 'Единица относится к другой физической величине.',
  value_mismatch: 'Значение не совпадает с правильным в пределах допуска.',
};

function gradeQuestion(q, item, answer, glossary) {
  const r = { id: q.id, type: q.type, html: html(q.text, glossary), explanation: html(q.explanation, glossary), score: 0, max: 1 };
  if (q.type === 'single' || q.type === 'multiple') {
    const given = (Array.isArray(answer) ? answer : (answer ? [answer] : [])).map(String);
    const correct = q.options.filter(o => o.correct).map(o => o.id);
    r.correct = sameSet(given, correct);
    r.score = r.correct ? 1 : 0;
    const opts = new Map(q.options.map(o => [o.id, o]));
    r.options = item.order.map(id => {
      const o = opts.get(id);
      return { id, html: html(o.text, glossary), chosen: given.includes(id), correct: !!o.correct,
        feedback: (given.includes(id) || o.correct) && o.explain ? html(o.explain, glossary) : '' };
    });
    r.answered = given.length > 0;
  } else if (q.type === 'numeric') {
    const text = String(answer ?? '').trim().slice(0, 80);
    r.given = text;
    r.answered = !!text;
    const a = q.answer;
    const res = text ? units.checkNumeric(text, a) : { ok: false, reason: 'not_a_number' };
    r.correct = res.ok;
    r.score = res.ok ? 1 : 0;
    r.reason = res.ok ? '' : (text ? NUMERIC_REASON[res.reason] : 'Ответ не дан.');
    r.expected = units.formatNumber(Number(a.value), 6) + (a.unit ? ' ' + a.unit : '');
    if (!res.ok && Number.isFinite(res.givenSi)) {
      const exp = units.parseUnit(a.unit || '');
      for (const m of q.mistakes || []) {
        const mSi = Number(m.value) * exp.factor;
        if (Math.abs(res.givenSi - mSi) <= Math.abs(mSi) * 0.01 + 1e-300) { r.mistake = html(m.explain, glossary); break; }
      }
    }
  } else if (q.type === 'match') {
    const given = answer && typeof answer === 'object' ? answer : {};
    const rows = q.pairs.map((p, i) => {
      const chosen = String(given['l' + i] || '');
      const ok = chosen === 'r' + i;
      const chosenPair = /^r\d+$/.test(chosen) ? q.pairs[Number(chosen.slice(1))] : null;
      return { left: html(p.left, glossary), right: html(p.right, glossary), chosen: chosenPair ? html(chosenPair.right, glossary) : '', ok };
    });
    const good = rows.filter(x => x.ok).length;
    r.rows = rows;
    r.score = good / rows.length;
    r.correct = good === rows.length;
    r.answered = Object.keys(given).length > 0;
  }
  return r;
}

function grade(test, plan, answers, glossary) {
  const byId = new Map(test.questions.map(q => [q.id, q]));
  const items = plan.questions.map(item => gradeQuestion(byId.get(item.id), item, (answers || {})[item.id], glossary));
  const score = items.reduce((s, x) => s + x.score, 0);
  const max = items.length;
  const percent = max ? Math.round((score / max) * 1000) / 10 : 0;
  return { items, score: Math.round(score * 100) / 100, max, percent, passed: percent >= Number(test.pass_percent) };
}

function newAttemptId() { return 'att_' + crypto.randomBytes(16).toString('hex'); }

module.exports = { TYPES, validateTest, createPlan, publicQuestions, grade, newAttemptId, shuffle, NUMERIC_REASON };

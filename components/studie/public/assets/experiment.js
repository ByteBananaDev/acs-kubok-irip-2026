/* Real experiment: the measurement table is built from meta.json (table,
   params); Studie computes the result and its uncertainty on the server. */
(function () {
  'use strict';
  var S = window.Studie; var D = S.data; var esc = S.esc;
  var form = document.getElementById('expForm');
  var out = document.getElementById('expResult');
  if (!form || !D.table) return;
  var cols = D.table.columns || [];
  var minRows = D.table.min_rows || 1;
  var maxRows = D.table.max_rows || 10;
  var saveTimer = null;

  function num(v) { return String(v == null ? '' : v); }
  function fmt(x, d) { return Number.isFinite(x) ? x.toFixed(d).replace('.', ',') : '—'; }

  // A cell by the column type from meta.json: number (default), text, time, or
  // choice (a select with options [{ value, label }]).
  function cellHtml(c, v, id) {
    var attrs = ' id="' + id + '" data-col="' + esc(c.id) + '"';
    if (c.type === 'choice') {
      return '<select' + attrs + '><option value="">—</option>' + (c.options || []).map(function (o) {
        return '<option value="' + esc(o.value) + '"' + (String(v) === String(o.value) ? ' selected' : '') + '>' + esc(o.label) + '</option>';
      }).join('') + '</select>';
    }
    if (c.type === 'text') return '<input' + attrs + ' class="cell-text" type="text" autocomplete="off" maxlength="60" value="' + esc(num(v)) + '">';
    if (c.type === 'time') return '<input' + attrs + ' class="cell-time" type="text" inputmode="numeric" autocomplete="off" maxlength="12" placeholder="' + esc(c.placeholder || 'ЧЧ:ММ:СС') + '" value="' + esc(num(v)) + '">';
    return '<input' + attrs + ' type="text" inputmode="decimal" autocomplete="off" maxlength="14" value="' + esc(num(v)) + '">';
  }

  function rowHtml(r, i) {
    return '<tr>' + '<td>' + (i + 1) + '</td>' + cols.map(function (c) {
      var id = 'e-' + c.id + '-' + i;
      return '<td><label class="sr-only" for="' + id + '">' + esc(c.label) + ', строка ' + (i + 1) + '</label>' + cellHtml(c, r[c.id], id) + '</td>';
    }).join('') + '<td><button type="button" class="btn secondary del-row" aria-label="Удалить строку ' + (i + 1) + '">✕</button></td></tr>';
  }

  function render(data) {
    data = data || {};
    var rows = (data.rows && data.rows.length ? data.rows : []).slice(0, maxRows);
    while (rows.length < minRows) rows.push({});
    var params = (D.params || []).map(function (p) {
      var v = data[p.id] !== undefined && data[p.id] !== null ? data[p.id] : (p.default !== undefined && p.default !== null ? p.default : '');
      return '<label for="p-' + esc(p.id) + '">' + esc(p.label) + (p.unit ? ', ' + esc(p.unit) : '') + '<input id="p-' + esc(p.id) + '" data-param="' + esc(p.id) + '" type="text" inputmode="' + (p.type === 'time' ? 'numeric' : 'decimal') + '" autocomplete="off" maxlength="12"' + (p.placeholder ? ' placeholder="' + esc(p.placeholder) + '"' : '') + ' value="' + esc(num(v)) + '">' +
        (p.hint ? '<span class="hint">' + esc(p.hint) + '</span>' : '') + '</label>';
    }).join('');
    form.innerHTML = '<div class="exp-params">' + params + '</div><div class="table-wrap" tabindex="0"><table><thead><tr><th>№</th>' +
      cols.map(function (c) { return '<th scope="col">' + esc(c.label) + (c.unit ? ', ' + esc(c.unit) : '') + '</th>'; }).join('') + '<th><span class="sr-only">Действия</span></th></tr></thead><tbody>' +
      rows.map(rowHtml).join('') + '</tbody></table></div>' +
      '<div class="exp-actions"><button type="button" class="btn secondary" id="addRow">+ Строка</button><button type="button" class="btn" id="compute">Рассчитать</button><span class="hint" id="saveState" aria-live="polite"></span></div>';
    form.querySelector('#addRow').addEventListener('click', function () {
      var d = collect(); if (d.rows.length >= maxRows) { S.toast('Не больше ' + maxRows + ' строк.', 'err'); return; }
      d.rows.push({}); render(d); scheduleSave();
    });
    form.querySelectorAll('.del-row').forEach(function (b, i) {
      b.addEventListener('click', function () { var d = collect(); d.rows.splice(i, 1); render(d); scheduleSave(); });
    });
    form.querySelector('#compute').addEventListener('click', compute);
    form.addEventListener('input', scheduleSave);
    form.addEventListener('change', scheduleSave);
  }

  function collect() {
    var data = { rows: [] };
    form.querySelectorAll('[data-param]').forEach(function (i) { data[i.dataset.param] = i.value.trim() === '' ? null : i.value.trim(); });
    form.querySelectorAll('tbody tr').forEach(function (tr) {
      var r = {}; tr.querySelectorAll('[data-col]').forEach(function (i) { r[i.dataset.col] = String(i.value).trim(); });
      data.rows.push(r);
    });
    return data;
  }

  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      S.api('/api/experiments/' + encodeURIComponent(D.experiment) + '/run', { method: 'POST', body: { data: collect(), compute: false } })
        .then(function () { var s = document.getElementById('saveState'); if (s) s.textContent = 'Черновик сохранён.'; }).catch(function () {});
    }, 1200);
  }

  function compute() {
    clearTimeout(saveTimer);
    var btn = document.getElementById('compute'); btn.disabled = true;
    S.api('/api/experiments/' + encodeURIComponent(D.experiment) + '/run', { method: 'POST', body: { data: collect() } })
      .then(function (r) { showResult(r.result); S.toast('Результат рассчитан и сохранён.', 'ok'); out.closest('section').scrollIntoView({ block: 'start' }); })
      .catch(function (e) { out.innerHTML = '<div class="msg err" role="alert">' + esc(S.errText(e)) + '</div>'; })
      .finally(function () { btn.disabled = false; });
  }

  var RENDER = {
    'paper-thickness': function (res) {
      var best = res.rows[res.best_index];
      var rows = res.rows.map(function (r, i) {
        return '<tr class="' + (i === res.best_index ? 'hl' : '') + '"><td>' + (i + 1) + '</td><td>' + r.n + '</td><td>' + fmt(r.H, 2) + '</td><td>' + esc(r.h_text) + '</td><td>± ' + esc(r.dh_text) + '</td><td>' + fmt(r.delta_percent, 1) + ' %</td><td>' + (r.consistent ? 'да' : '<b>нет</b>') + '</td></tr>';
      }).join('');
      var single = '';
      if (res.single) {
        var s = res.single;
        single = '<h3>Сравнение с измерением одного листа</h3><p>Один лист линейкой: <b>' + esc(s.text) + '</b>. ' +
          (s.resolvable ? 'Относительная погрешность ≈ ' + fmt(s.delta_percent, 0) + ' %.' : 'Толщина листа меньше погрешности отсчёта: линейка не различает «0 мм» и «0,1 мм», измерение одного листа не даёт результата.') + '</p>' +
          '<p>Погрешность отсчёта одинакова (' + fmt(res.reading_error_mm, 2).replace(/,?0+$/, '') + ' мм), но в методе пачки она делится на N = ' + best.n +
          ': погрешность для одного листа в <b>' + fmt(s.gain, 0) + ' раз</b> меньше, чем при измерении одного листа.</p>';
      }
      return '<p>Итог по самой толстой пачке (у неё наименьшая относительная погрешность):</p><div class="result-main">' + esc(res.result.text_mm) + '</div>' +
        '<p>То же в микрометрах: <b>' + esc(res.result.text_um) + '</b>; относительная погрешность ' + fmt(res.result.delta_percent, 1) + ' %.</p>' +
        (res.warnings.length ? '<div class="msg warn">' + res.warnings.map(esc).join('<br>') + '</div>' : '') +
        '<div class="table-wrap" tabindex="0"><table class="viz-table"><thead><tr><th>№</th><th>N</th><th>H, мм</th><th>h = H/N, мм</th><th>Δh = ΔH/N, мм</th><th>δ = ΔH/H</th><th>согласуется с итогом</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
        '<p class="hint">ΔH - погрешность отсчёта по линейке (по умолчанию половина цены деления). «Согласуется» - интервалы h ± Δh строки и итога перекрываются.</p>' + single;
    },
  };

  // Generic result of a processor with `report` (src/experiments/index.js):
  // every string comes from the server as plain text and is escaped here.
  function renderReport(res) {
    var rep = res.report || {};
    var html = '';
    (rep.main || []).forEach(function (m) { html += '<div class="result-main">' + esc(m) + '</div>'; });
    (rep.lines || []).forEach(function (l) { html += '<p>' + esc(l) + '</p>'; });
    if (res.warnings && res.warnings.length) html += '<div class="msg warn" role="alert">' + res.warnings.map(esc).join('<br>') + '</div>';
    (rep.tables || []).forEach(function (t) {
      var hl = t.hl || [];
      html += (t.title ? '<h3>' + esc(t.title) + '</h3>' : '') + '<div class="table-wrap" tabindex="0"><table class="viz-table"><thead><tr>' +
        t.head.map(function (h) { return '<th scope="col">' + esc(h) + '</th>'; }).join('') + '</tr></thead><tbody>' +
        t.rows.map(function (r, i) { return '<tr class="' + (hl.indexOf(i) >= 0 ? 'hl' : '') + '">' + r.map(function (c) { return '<td>' + esc(c) + '</td>'; }).join('') + '</tr>'; }).join('') +
        '</tbody></table></div>' + (t.note ? '<p class="hint">' + esc(t.note) + '</p>' : '');
    });
    if ((rep.conclusions || []).length) html += '<h3>Вывод</h3><ul class="exp-conclusions">' + rep.conclusions.map(function (c) { return '<li>' + esc(c) + '</li>'; }).join('') + '</ul>';
    return html;
  }

  function showResult(res) {
    if (!res) return;
    var fn = RENDER[D.processor];
    out.innerHTML = fn ? fn(res) : res.report ? renderReport(res) : '<p>Таблица сохранена.</p>';
  }

  S.api('/api/experiments/' + encodeURIComponent(D.experiment) + '/run').then(function (r) {
    render(r.run ? r.run.data : null);
    if (r.run && r.run.result) showResult(r.run.result);
  }).catch(function () { render(null); });
})();

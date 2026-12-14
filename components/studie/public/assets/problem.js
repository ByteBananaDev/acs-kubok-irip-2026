/* Problem page: answer check, hints one by one, «Показать решение». The answer,
   the solution and the check come from the server only after a correct answer
   or after «Показать решение» (src/problems.js publicView). */
(function () {
  'use strict';
  var S = window.Studie; var D = S.data; var esc = S.esc;
  var base = '/api/problems/' + encodeURIComponent(D.problem);
  var form = document.getElementById('problemForm');
  var fb = document.getElementById('problemFeedback');
  var stateEl = document.getElementById('problemState');
  var badge = document.getElementById('problemBadge');
  var hintBtn = document.getElementById('nextHint');
  var hintList = document.getElementById('hintList');
  var solBody = document.getElementById('solutionBody');

  var ERR = {
    answer_required: 'Введите ответ: число и единицу.',
    choice_invalid: 'Выберите вариант ответа.',
    rate_limited: 'Слишком много попыток подряд. Подождите минуту и подумайте над подсказкой.',
  };
  function errText(e) { return (e && e.data && ERR[e.data.error]) || S.errText(e); }

  function chip(cls, label) { return '<span class="st-chip st-' + esc(cls) + '">' + esc(label) + '</span>'; }
  var CHIP = { passed: 'passed', studied: 'studied', review: 'review', available: 'available' };
  function paintState(st) {
    if (!st) return;
    var c = CHIP[st.chip] || 'available';
    if (badge) badge.innerHTML = chip(c, st.label);
    stateEl.innerHTML = chip(c, st.label) + (st.attempts ? ' <span class="st-chip">попыток: ' + esc(st.attempts) + '</span>' : '');
  }
  function paintHints(list) {
    if (!hintList || !list) return;
    hintList.innerHTML = list.map(function (h) { return '<li>' + h + '</li>'; }).join('');
    var total = D.hints_total;
    if (hintBtn) {
      hintBtn.hidden = list.length >= total;
      hintBtn.textContent = 'Показать подсказку (' + Math.min(list.length + 1, total) + ' из ' + total + ')';
    }
  }
  function paintRevealed(r) {
    if (!r.revealed_html) return;
    solBody.innerHTML = r.revealed_html;
    if (D.type === 'single' && r.revealed && r.revealed.correct_option) {
      form.querySelectorAll('.sc-opt').forEach(function (lab) {
        lab.classList.toggle('ok', lab.querySelector('input').value === r.revealed.correct_option);
      });
    }
  }

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var body = {};
    if (D.type === 'single') {
      var c = form.querySelector('input[name=choice]:checked');
      if (!c) { fb.className = 'sc-feedback bad'; fb.textContent = 'Выберите вариант ответа.'; return; }
      body.choice = c.value;
    } else {
      body.answer = form.answer.value.trim();
      if (!body.answer) { fb.className = 'sc-feedback bad'; fb.textContent = 'Введите ответ: число и единицу.'; form.answer.focus(); return; }
    }
    var btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    S.api(base + '/answer', { method: 'POST', body: body })
      .then(function (r) {
        if (D.type === 'single') {
          form.querySelectorAll('.sc-opt').forEach(function (lab) {
            var v = lab.querySelector('input').value;
            lab.classList.toggle('bad', !r.correct && v === body.choice);
          });
        }
        fb.className = 'sc-feedback ' + (r.correct ? 'ok' : 'bad');
        fb.innerHTML = r.correct
          ? '<b>Верно.</b> Ниже - решение по шагам и проверка ответа.'
          : '<b>Пока неверно.</b> ' + esc(r.reason || '') + (r.mistake_html ? '<div>' + r.mistake_html + '</div>' : '') + (r.explain_html ? '<div>' + r.explain_html + '</div>' : '') +
            (hintBtn && !hintBtn.hidden ? ' Можно открыть подсказку.' : '');
        paintState(r.state);
        paintHints(r.hints_html);
        paintRevealed(r);
      })
      .catch(function (er) { fb.className = 'sc-feedback bad'; fb.textContent = errText(er); })
      .finally(function () { btn.disabled = false; });
  });

  if (hintBtn) hintBtn.addEventListener('click', function () {
    hintBtn.disabled = true;
    S.api(base + '/hint', { method: 'POST', body: {} })
      .then(function (r) {
        paintHints(r.hints_html);
        paintState(r.state);
        var last = hintList.lastElementChild;
        if (last) { last.setAttribute('tabindex', '-1'); last.focus(); }
      })
      .catch(function (er) { S.toast(errText(er), 'err'); })
      .finally(function () { hintBtn.disabled = false; });
  });

  var showBtn = document.getElementById('showSolution');
  if (showBtn) showBtn.addEventListener('click', function () {
    if (!window.confirm('Открыть решение? Задача будет отмечена «открыто решение», а не «решена».')) return;
    showBtn.disabled = true;
    S.api(base + '/solution', { method: 'POST', body: {} })
      .then(function (r) { paintRevealed(r); paintHints(r.hints_html); paintState(r.state); })
      .catch(function (er) { showBtn.disabled = false; S.toast(errText(er), 'err'); });
  });
})();

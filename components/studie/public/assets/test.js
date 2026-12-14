/* Test after a lecture: questions come without answers; grading and the
   review come from the server only after the attempt is submitted. */
(function () {
  'use strict';
  var S = window.Studie; var D = S.data; var esc = S.esc;
  var root = document.getElementById('testRoot');
  var startBtn = document.getElementById('startTest');
  var histBox = document.getElementById('testHistory');
  var LAST = 'studie.test.last.' + D.test;
  var attempt = null;

  function draftKey() { return 'studie.test.draft.' + (attempt && attempt.attempt_id); }
  function store(k, v) { try { if (v === null) sessionStorage.removeItem(k); else sessionStorage.setItem(k, JSON.stringify(v)); } catch (_) {} }
  function load(k) { try { return JSON.parse(sessionStorage.getItem(k) || 'null'); } catch (_) { return null; } }

  function pct(p) { return (Math.round(p * 10) / 10).toString().replace('.', ',') + ' %'; }

  function qHtml(q) {
    var name = 'q-' + q.id;
    var body = '';
    if (q.type === 'single' || q.type === 'multiple') {
      var type = q.type === 'single' ? 'radio' : 'checkbox';
      body = '<fieldset class="sc-options"><legend class="sr-only">Варианты ответа</legend>' + q.options.map(function (o) {
        return '<label class="sc-opt"><input type="' + type + '" name="' + esc(name) + '" value="' + esc(o.id) + '"><span>' + o.html + '</span></label>';
      }).join('') + '</fieldset>' + (q.type === 'multiple' ? '<p class="hint">Отметьте все верные варианты.</p>' : '');
    } else if (q.type === 'numeric') {
      body = '<div class="tq-num"><label for="' + esc(name) + '" class="sr-only">Ответ</label><input id="' + esc(name) + '" name="' + esc(name) + '" type="text" inputmode="decimal" autocomplete="off" maxlength="60" placeholder="число и единица"><span class="hint">' + esc(q.hint) + '</span></div>';
    } else if (q.type === 'match') {
      var opts = '<option value="">- выберите -</option>' + q.right.map(function (r) { return '<option value="' + esc(r.id) + '">' + r.html.replace(/<[^>]+>/g, '') + '</option>'; }).join('');
      body = '<div class="tq-match">' + q.left.map(function (l) {
        var sid = name + '-' + l.id;
        return '<label for="' + esc(sid) + '">' + l.html + '</label><select id="' + esc(sid) + '" data-left="' + esc(l.id) + '">' + opts + '</select>';
      }).join('') + '</div>';
    }
    return '<section class="card tq" data-q="' + esc(q.id) + '" data-type="' + esc(q.type) + '"><div class="tq-n">ВОПРОС ' + q.n + '</div><div class="tq-text">' + q.html + '</div>' + body + '</section>';
  }

  function collect() {
    var answers = {};
    root.querySelectorAll('.tq').forEach(function (sec) {
      var id = sec.dataset.q; var type = sec.dataset.type;
      if (type === 'single') { var c = sec.querySelector('input:checked'); if (c) answers[id] = c.value; }
      else if (type === 'multiple') { answers[id] = Array.prototype.map.call(sec.querySelectorAll('input:checked'), function (i) { return i.value; }); }
      else if (type === 'numeric') { answers[id] = sec.querySelector('input').value; }
      else if (type === 'match') { var m = {}; sec.querySelectorAll('select').forEach(function (s) { if (s.value) m[s.dataset.left] = s.value; }); answers[id] = m; }
    });
    return answers;
  }

  function restore(answers) {
    if (!answers) return;
    root.querySelectorAll('.tq').forEach(function (sec) {
      var a = answers[sec.dataset.q]; if (a === undefined) return;
      var type = sec.dataset.type;
      if (type === 'single' || type === 'multiple') { [].concat(a).forEach(function (v) { var i = sec.querySelector('input[value="' + CSS.escape(v) + '"]'); if (i) i.checked = true; }); }
      else if (type === 'numeric') sec.querySelector('input').value = a;
      else if (type === 'match') sec.querySelectorAll('select').forEach(function (s) { if (a[s.dataset.left]) s.value = a[s.dataset.left]; });
    });
  }

  function renderAttempt(a) {
    attempt = a;
    root.innerHTML = '<form id="testForm" class="test-root" novalidate>' + a.questions.map(qHtml).join('') +
      '<div class="card"><div class="exp-actions"><button class="btn" type="submit">Завершить и проверить</button><span class="hint">Ответы сохраняются в браузере до отправки.</span></div></div></form>';
    restore(load(draftKey()));
    var form = document.getElementById('testForm');
    form.addEventListener('input', function () { store(draftKey(), collect()); });
    form.addEventListener('change', function () { store(draftKey(), collect()); });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var ans = collect();
      var empty = a.questions.filter(function (q) { var v = ans[q.id]; return v === undefined || v === '' || (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length); }).length;
      if (empty && !window.confirm('Без ответа: ' + empty + '. Всё равно завершить?')) return;
      var btn = form.querySelector('button[type=submit]'); btn.disabled = true; btn.textContent = 'Проверяем…';
      S.api('/api/tests/attempts/' + encodeURIComponent(a.attempt_id) + '/submit', { method: 'POST', body: { answers: ans } })
        .then(function (r) { store(draftKey(), null); store(LAST, r.attempt_id); renderReview(r); renderHistory(r.history || []); window.scrollTo(0, root.offsetTop - 20); })
        .catch(function (er) {
          btn.disabled = false; btn.textContent = 'Завершить и проверить';
          if (er.status === 409 && er.data && er.data.error === 'test_changed') { S.toast('Тест обновился, пока вы отвечали. Начните новую попытку.', 'err', 8000); }
          else S.toast(S.errText(er), 'err');
        });
    });
    var first = root.querySelector('input,select'); if (first) first.focus();
  }

  function reviewItem(it, i) {
    var cls = it.correct ? 'ok' : 'bad';
    var verdict = it.correct ? 'Верно' : (it.type === 'match' && it.score > 0 ? 'Частично (' + Math.round(it.score * 100) + ' %)' : 'Неверно');
    var body = '';
    if (it.options) {
      body = it.options.map(function (o) {
        var c = 'rv-opt' + (o.correct ? ' correct' : '') + (o.chosen ? ' chosen' : '') + (o.chosen && !o.correct ? ' wrong' : '');
        var mark = o.correct ? '✓ ' : (o.chosen ? '✗ ' : '');
        return '<div class="' + c + '">' + mark + o.html + (o.chosen ? ' <span class="hint">(ваш выбор)</span>' : '') + (o.feedback ? '<div class="fb">' + o.feedback + '</div>' : '') + '</div>';
      }).join('');
    } else if (it.type === 'numeric') {
      body = '<div class="rv-box">Ваш ответ: <b>' + (it.given ? esc(it.given) : '—') + '</b> · правильный: <b>' + esc(it.expected) + '</b>' +
        (it.reason ? '<div class="hint">' + esc(it.reason) + '</div>' : '') + (it.mistake ? '<div class="fb">' + it.mistake + '</div>' : '') + '</div>';
    } else if (it.rows) {
      body = it.rows.map(function (r) { return '<div class="rv-opt ' + (r.ok ? 'correct' : 'chosen wrong') + '">' + r.left + ' → ' + r.right + (r.ok ? '' : ' <span class="hint">(у вас: ' + (r.chosen || 'не выбрано') + ')</span>') + '</div>'; }).join('');
    }
    return '<section class="card tq tq-review ' + cls + '"><div class="tq-n">ВОПРОС ' + (i + 1) + ' · <span class="rv-verdict ' + cls + '">' + verdict + '</span></div><div class="tq-text">' + it.html + '</div>' + body +
      '<div class="rv-box"><b>Пояснение.</b> ' + it.explanation + '</div></section>';
  }

  function renderReview(r) {
    var res = r.result;
    root.innerHTML = '<section class="card result-banner ' + (res.passed ? 'ok' : 'bad') + '"><div class="big">' + pct(res.percent) + '</div><div><b>' +
      (res.passed ? 'Тест пройден.' : 'Порог ' + esc(r.pass_percent) + ' % пока не достигнут.') + '</b><div class="hint">Баллы: ' + String(res.score).replace('.', ',') + ' из ' + res.max +
      '. Ниже разбор каждого вопроса.' + (res.passed ? '' : ' Перечитайте разделы лекции и попробуйте снова: вопросы выбираются заново.') + '</div></div>' +
      '<div class="exp-actions"><a class="btn secondary" href="' + esc(D.back) + '">К лекции</a></div></section>' + r.review.map(reviewItem).join('');
    startBtn.textContent = 'Новая попытка';
  }

  function renderHistory(h) {
    if (!h.length) return;
    histBox.hidden = false;
    histBox.querySelector('.hist').innerHTML = '<table><thead><tr><th>Дата</th><th>Результат</th><th></th></tr></thead><tbody>' + h.map(function (x) {
      return '<tr><td>' + esc(new Date(x.submitted_at * 1000).toLocaleString('ru-RU')) + '</td><td>' + pct(x.percent) + '</td><td>' + (x.passed ? '<span class="st-chip st-passed">пройден</span>' : '') + '</td></tr>';
    }).join('') + '</tbody></table>';
  }

  function start(fresh) {
    startBtn.disabled = true;
    S.api('/api/tests/' + encodeURIComponent(D.test) + '/attempts', { method: 'POST', body: { fresh: !!fresh } })
      .then(renderAttempt).catch(function (e) { S.toast(S.errText(e), 'err'); })
      .finally(function () { startBtn.disabled = false; });
  }

  startBtn.addEventListener('click', function () { start(!!attempt); });

  S.api('/api/tests/' + encodeURIComponent(D.test) + '/state').then(function (st) {
    renderHistory(st.history || []);
    if (st.open_attempt) { start(false); return; }
    var last = load(LAST);
    if (last) {
      S.api('/api/tests/attempts/' + encodeURIComponent(last)).then(function (r) { if (r.submitted) renderReview(r); }).catch(function () {});
    }
  }).catch(function () {});
})();

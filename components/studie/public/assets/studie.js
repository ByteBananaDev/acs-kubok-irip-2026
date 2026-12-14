/* ACS Studie page behaviour. Talks only to the Studie server (same origin). */
(function () {
  'use strict';

  var DATA = {};
  try { DATA = JSON.parse(document.getElementById('studie-data').textContent || '{}'); } catch (_) {}

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
  }

  function toast(text, kind, ms) {
    var host = document.getElementById('studie-toasts');
    if (!host) return;
    var el = document.createElement('div');
    el.className = 'studie-toast ' + (kind || 'ok');
    el.setAttribute('role', kind === 'err' ? 'alert' : 'status');
    if (text && text.html) el.innerHTML = text.html; else el.textContent = text;
    host.appendChild(el);
    setTimeout(function () { el.remove(); }, ms || 4500);
  }

  var expiredShown = false;
  function sessionExpired(login) {
    if (expiredShown) return;
    expiredShown = true;
    var href = login || ('/auth/start?next=' + encodeURIComponent(location.pathname + location.search));
    toast({ html: 'Сессия ACS Studie истекла. Введённое на странице сохранено. <a href="' + esc(href) + '">Войти снова</a>' }, 'err', 60000);
  }

  function api(path, opts) {
    opts = opts || {};
    return fetch(path, {
      method: opts.method || 'GET',
      credentials: 'same-origin',
      keepalive: !!opts.keepalive,
      headers: { 'content-type': 'application/json', 'x-studie-page': location.pathname + location.search },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    }).then(function (r) {
      return r.json().catch(function () { return null; }).then(function (data) {
        if (r.status === 401) { sessionExpired(data && data.login); var e1 = new Error('unauthenticated'); e1.status = 401; throw e1; }
        if (r.status === 429) toast('Слишком много запросов. Подождите минуту.', 'err');
        if (!r.ok) { var e = new Error((data && data.error) || ('http_' + r.status)); e.status = r.status; e.data = data; throw e; }
        return data;
      });
    });
  }

  function errText(e) {
    if (!e) return 'Ошибка';
    if (e.status === 401) return 'Нужно войти снова.';
    if (e.data && e.data.errors) return e.data.errors.join(' ');
    return 'Не удалось выполнить запрос (' + (e.message || 'ошибка') + ').';
  }

  // ── Self-check ───────────────────────────────────────────────
  function initSelfchecks(root, ownerId) {
    root.querySelectorAll('[data-selfcheck]').forEach(function (sec) {
      var btn = sec.querySelector('.sc-check');
      var fb = sec.querySelector('.sc-feedback');
      btn.addEventListener('click', function () {
        var chosen = Array.prototype.map.call(sec.querySelectorAll('input:checked'), function (i) { return i.value; });
        if (!chosen.length) { fb.className = 'sc-feedback bad'; fb.textContent = 'Выберите ответ.'; return; }
        btn.disabled = true;
        api('/api/selfcheck/' + encodeURIComponent(ownerId) + '/' + encodeURIComponent(sec.dataset.selfcheck), { method: 'POST', body: { answer: chosen } })
          .then(function (r) {
            sec.querySelectorAll('.sc-opt').forEach(function (lab) {
              var v = lab.querySelector('input').value;
              lab.classList.toggle('ok', r.correct_ids.indexOf(v) >= 0);
              lab.classList.toggle('bad', chosen.indexOf(v) >= 0 && r.correct_ids.indexOf(v) < 0);
            });
            var extra = r.feedback.length ? '<ul>' + r.feedback.map(function (f) { return '<li>' + f.html + '</li>'; }).join('') + '</ul>' : '';
            fb.className = 'sc-feedback ' + (r.correct ? 'ok' : 'bad');
            fb.innerHTML = '<b>' + (r.correct ? 'Верно.' : 'Не совсем.') + '</b> ' + r.explanation_html + extra;
            btn.textContent = 'Проверить ещё раз';
          })
          .catch(function (e) { fb.className = 'sc-feedback bad'; fb.textContent = errText(e); })
          .finally(function () { btn.disabled = false; });
      });
    });
  }

  // ── Lecture: sections, position, studied, error reports ──────
  function currentSection(headings) {
    var cur = null;
    for (var i = 0; i < headings.length; i++) {
      if (headings[i].getBoundingClientRect().top < 140) cur = headings[i]; else break;
    }
    return cur;
  }

  function initLecture() {
    var art = document.getElementById('lecture');
    if (!art) return;
    var lectureId = art.dataset.lecture;
    initSelfchecks(art, lectureId);
    var headings = Array.prototype.slice.call(art.querySelectorAll('h2[data-section]'));
    // Next to every section heading: «В закладки» and «Сообщить об ошибке», kept together
    // in one group so that on a phone they wrap under the heading as a unit.
    var marks = DATA.bookmarks ? DATA.bookmarks.slice() : null;
    headings.forEach(function (h) {
      var title = h.textContent;
      var tools = document.createElement('span');
      tools.className = 'section-tools';
      if (marks) {
        var bm = document.createElement('button');
        bm.type = 'button'; bm.className = 'btn secondary section-report section-bookmark';
        var paint = function () {
          var on = marks.indexOf(h.id) >= 0;
          bm.textContent = on ? '★ В закладках' : '☆ В закладки';
          bm.setAttribute('aria-pressed', String(on));
          bm.setAttribute('aria-label', (on ? 'Убрать закладку на раздел «' : 'Добавить в закладки раздел «') + title + '»');
        };
        paint();
        bm.addEventListener('click', function () {
          var on = marks.indexOf(h.id) < 0;
          bm.disabled = true;
          api('/api/bookmarks', { method: 'POST', body: { lecture_id: lectureId, section_id: h.id, on: on } })
            .then(function () {
              if (on) marks.push(h.id); else marks.splice(marks.indexOf(h.id), 1);
              paint();
              toast(on ? 'Раздел добавлен в закладки.' : 'Закладка убрана.', 'ok');
            })
            .catch(function (e) { toast(e.data && e.data.error === 'bookmarks_limit' ? 'Слишком много закладок: уберите ненужные на странице «Мои заметки».' : errText(e), 'err'); })
            .finally(function () { bm.disabled = false; });
        });
        tools.appendChild(bm);
      }
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'btn secondary section-report';
      b.textContent = 'Сообщить об ошибке';
      b.setAttribute('aria-label', 'Сообщить об ошибке в разделе «' + title + '»');
      b.addEventListener('click', function () { openReport('lecture', lectureId, h.id); });
      tools.appendChild(b);
      h.appendChild(tools);
    });
    initNote();
    var tocLinks = {};
    document.querySelectorAll('[data-toc]').forEach(function (a) { tocLinks[a.dataset.toc] = a; });
    var lastSent = null; var lastSentAt = 0; var pending = null;
    function send(force) {
      var sec = pending;
      if (!sec || sec === lastSent) return;
      if (!force && Date.now() - lastSentAt < 8000) return;
      lastSent = sec; lastSentAt = Date.now();
      api('/api/progress/position', { method: 'POST', body: { lecture_id: lectureId, section_id: sec }, keepalive: !!force }).catch(function () {});
    }
    var ticking = false;
    function onScroll() {
      if (ticking) return; ticking = true;
      requestAnimationFrame(function () {
        ticking = false;
        var h = currentSection(headings);
        var id = h ? h.id : (headings[0] && headings[0].id);
        Object.keys(tocLinks).forEach(function (k) { tocLinks[k].classList.toggle('current', k === id); if (k === id) tocLinks[k].setAttribute('aria-current', 'location'); else tocLinks[k].removeAttribute('aria-current'); });
        if (id) { pending = id; send(false); }
      });
    }
    window.addEventListener('scroll', onScroll, { passive: true });
    setInterval(function () { send(false); }, 10000);
    window.addEventListener('pagehide', function () { send(true); });
    onScroll();
    var mark = document.getElementById('markStudied');
    if (mark) mark.addEventListener('click', function () {
      var now = mark.getAttribute('aria-pressed') !== 'true';
      mark.disabled = true;
      api('/api/lectures/' + encodeURIComponent(lectureId) + '/studied', { method: 'POST', body: { studied: now } })
        .then(function () {
          mark.setAttribute('aria-pressed', String(now));
          mark.textContent = now ? '✓ Изучена' : 'Отметить как изученную';
          mark.classList.toggle('secondary', now);
          toast(now ? 'Лекция отмечена как изученная.' : 'Отметка «изучена» снята.', 'ok');
        })
        .catch(function (e) { toast(errText(e), 'err'); })
        .finally(function () { mark.disabled = false; });
    });
    var rep = document.getElementById('reportError');
    if (rep) rep.addEventListener('click', function () {
      var h = currentSection(headings);
      openReport('lecture', lectureId, h ? h.id : null);
    });
  }

  // «Моя заметка к лекции»: saved on the server, visible only to its author.
  function initNote() {
    var form = document.getElementById('noteForm');
    if (!form) return;
    var text = form.querySelector('textarea');
    var stateEl = document.getElementById('noteState');
    var saved = text.value;
    var max = Number(text.getAttribute('maxlength')) || 5000;
    function say(s) { stateEl.textContent = s + ' Видна только вам, до ' + max + ' символов.'; }
    text.addEventListener('input', function () { if (text.value !== saved) say('Есть несохранённые изменения.'); });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var btn = form.querySelector('button[type=submit]');
      btn.disabled = true;
      var body = text.value;
      api('/api/notes/' + encodeURIComponent(form.dataset.lecture), { method: 'POST', body: { body: body } })
        .then(function (r) { saved = body; say(r.note ? 'Сохранено.' : 'Заметка удалена.'); toast(r.note ? 'Заметка сохранена.' : 'Заметка удалена.', 'ok'); })
        .catch(function (er) { toast(er.data && er.data.error === 'note_too_long' ? 'Заметка длиннее ' + max + ' символов.' : errText(er), 'err'); })
        .finally(function () { btn.disabled = false; });
    });
  }

  // «Печать / PDF»: the browser's print dialog (save as PDF there). Links in the
  // text get their full address for paper (studie.css @media print).
  function initPrint() {
    document.querySelectorAll('[data-print]').forEach(function (b) {
      b.addEventListener('click', function () { window.print(); });
    });
    document.querySelectorAll('.page-content a[href]').forEach(function (a) {
      var href = a.getAttribute('href');
      if (!href || href.charAt(0) === '#' || a.classList.contains('btn') || a.classList.contains('term') || a.classList.contains('term-chip') || a.classList.contains('exp-card')) return;
      if (a.closest('.lec-row, .lecture-nav, .mission-bar, .row-chips')) return;
      a.setAttribute('data-print-href', a.href);
    });
  }

  function openReport(type, id, section) {
    var dlg = document.getElementById('reportDialog');
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.id = 'reportDialog'; dlg.className = 'studie-dialog'; dlg.setAttribute('aria-labelledby', 'reportTitle');
      var opts = (DATA.sections || []).map(function (s) { return '<option value="' + esc(s.id) + '">' + esc(s.title) + '</option>'; }).join('');
      dlg.innerHTML = '<form method="dialog"><h2 id="reportTitle">Сообщить об ошибке</h2>' +
        (opts ? '<label>Раздел<select name="section"><option value="">Весь материал</option>' + opts + '</select></label>' : '') +
        '<label>Что не так? <textarea name="message" maxlength="2000" required placeholder="Например: в формуле перепутаны обозначения; непонятное место; опечатка"></textarea></label>' +
        '<p class="hint">Сообщение увидят преподаватели и редакторы курса вместе с вашим именем.</p>' +
        '<div class="dialog-actions"><button type="button" class="btn secondary" value="cancel">Отмена</button><button type="submit" class="btn" value="send">Отправить</button></div></form>';
      document.body.appendChild(dlg);
      dlg.querySelector('[value=cancel]').addEventListener('click', function () { dlg.close(); });
      dlg.querySelector('form').addEventListener('submit', function (e) {
        e.preventDefault();
        var f = e.target;
        var msg = f.message.value.trim();
        if (msg.length < 5) { f.message.focus(); toast('Опишите ошибку чуть подробнее.', 'err'); return; }
        api('/api/reports', { method: 'POST', body: { target_type: dlg.dataset.type, target_id: dlg.dataset.id, section_id: f.section ? f.section.value || null : null, message: msg, page_url: location.pathname } })
          .then(function () { dlg.close(); f.message.value = ''; toast('Спасибо! Сообщение передано редакторам.', 'ok'); })
          .catch(function (er) { toast(errText(er), 'err'); });
      });
    }
    dlg.dataset.type = type; dlg.dataset.id = id;
    var sel = dlg.querySelector('select[name=section]');
    if (sel) sel.value = section || '';
    dlg.showModal();
    dlg.querySelector('textarea').focus();
  }

  // ── Visualizations ───────────────────────────────────────────
  function mountViz(fig, extra) {
    if (!window.StudieViz) return null;
    var id = fig.dataset.viz;
    var meta = (DATA.viz || {})[id] || {};
    var state = {};
    try { state = JSON.parse(fig.dataset.state || '{}'); } catch (_) {}
    var url = fig.dataset.urlState === '1';
    return window.StudieViz.mount(fig.querySelector('.viz-host'), Object.assign({ id: id, meta: meta, state: state, urlState: url ? DATA.urlState : null, syncUrl: url }, extra || {}));
  }

  // ── Predict -> check ─────────────────────────────────────────
  function initTask(sec) {
    var id = sec.dataset.task;
    api('/api/tasks/' + encodeURIComponent(id)).then(function (t) { renderTask(sec, t); })
      .catch(function (e) { sec.innerHTML = '<p class="msg err">Задание не загрузилось: ' + esc(errText(e)) + '</p>'; });
  }

  function renderTask(sec, t) {
    var prev = t.previous ? '<p class="hint">Вы уже выполняли это задание' + (t.previous.correct ? ': предсказание было верным.' : '.') + ' Можно пройти ещё раз.</p>' : '';
    sec.innerHTML = '<div class="card-kicker">Предскажи → проверь</div><ol class="pt-steps"><li class="on">1. Предскажите</li><li>2. Проверьте в модели</li><li>3. Сравните</li></ol>' +
      '<div class="pt-q">' + t.question_html + '</div>' + prev +
      '<fieldset class="sc-options pt-options"><legend class="sr-only">Ваше предсказание</legend>' +
      t.options.map(function (o) { return '<label class="sc-opt"><input type="radio" name="pt-' + esc(t.id) + '" value="' + esc(o.id) + '"><span>' + o.html + '</span></label>'; }).join('') +
      '</fieldset><div class="pt-actions"><button type="button" class="btn pt-lock">Зафиксировать предсказание</button></div>' +
      '<div class="pt-model" hidden><div class="pt-instr">' + t.instruction_html + '</div><figure class="viz-embed" data-viz="' + esc(t.viz) + '"><div class="viz-host"></div></figure>' +
      '<div class="pt-actions"><button type="button" class="btn pt-check" disabled>Сравнить с моделью</button><span class="hint pt-wait">Сначала измените параметр модели, как сказано выше.</span></div></div>' +
      '<div class="sc-feedback pt-result" role="status" aria-live="polite"></div>';
    var steps = sec.querySelectorAll('.pt-steps li');
    var lock = sec.querySelector('.pt-lock');
    var model = sec.querySelector('.pt-model');
    var check = sec.querySelector('.pt-check');
    var result = sec.querySelector('.pt-result');
    var choice = null; var initial = null; var viz = null;
    lock.addEventListener('click', function () {
      var c = sec.querySelector('.pt-options input:checked');
      if (!c) { toast('Сначала выберите вариант.', 'err'); return; }
      choice = c.value;
      sec.querySelectorAll('.pt-options input').forEach(function (i) { i.disabled = true; });
      lock.hidden = true;
      steps[0].className = 'done'; steps[1].className = 'on';
      model.hidden = false;
      var fig = model.querySelector('.viz-embed');
      viz = mountViz(fig, { state: t.setup || {}, onChange: function (st) {
        if (!initial) return;
        var w = t.watch;
        var changed = w && w.param ? JSON.stringify(st[w.param]) !== JSON.stringify(initial[w.param]) : JSON.stringify(st) !== JSON.stringify(initial);
        if (changed) { check.disabled = false; sec.querySelector('.pt-wait').hidden = true; }
      } });
      initial = viz ? viz.getState() : {};
      if (!viz) { check.disabled = false; }
      model.querySelector('.pt-instr').focus && model.querySelector('.pt-instr').setAttribute('tabindex', '-1');
    });
    check.addEventListener('click', function () {
      check.disabled = true;
      api('/api/tasks/' + encodeURIComponent(t.id) + '/answer', { method: 'POST', body: { choice: choice } })
        .then(function (r) {
          steps[1].className = 'done'; steps[2].className = 'done';
          sec.querySelectorAll('.pt-options .sc-opt').forEach(function (lab) {
            var v = lab.querySelector('input').value;
            lab.classList.toggle('ok', v === r.correct_choice);
            lab.classList.toggle('bad', v === choice && v !== r.correct_choice);
          });
          result.className = 'sc-feedback pt-result ' + (r.correct ? 'ok' : 'bad');
          result.innerHTML = '<b>' + (r.correct ? 'Предсказание подтвердилось.' : 'Модель показала другое.') + '</b> ' + r.explanation_html +
            (r.option_feedback ? '<p>' + r.option_feedback + '</p>' : '') +
            '<div class="pt-actions"><button type="button" class="btn secondary pt-again">Пройти ещё раз</button></div>';
          result.querySelector('.pt-again').addEventListener('click', function () { if (viz) viz.destroy(); renderTask(sec, Object.assign({}, t, { previous: { correct: r.correct } })); });
        })
        .catch(function (e) { check.disabled = false; toast(errText(e), 'err'); });
    });
  }

  function init() {
    initLecture();
    initPrint();
    var exp = document.querySelector('.exp-body');
    if (exp && DATA.experiment) initSelfchecks(exp, DATA.experiment);
    document.querySelectorAll('.viz-embed[data-viz]').forEach(function (fig) {
      if (fig.closest('.predict-task')) return;
      mountViz(fig);
    });
    document.querySelectorAll('.predict-task[data-task]').forEach(initTask);
  }

  window.Studie = { api: api, toast: toast, esc: esc, errText: errText, data: DATA, openReport: openReport };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();

/* ACS Studie: profile, review, teacher and admin pages. Forms and buttons with
   data-api post JSON to the Studie API (same origin; the server checks the role
   and the origin of every write). data-body - JSON for a button, data-confirm -
   ask first, data-ok - toast text, data-reload - reload the page after success. */
(function () {
  'use strict';
  var S = window.Studie;
  if (!S) return;

  var ERR = {
    group_invalid: 'Группа: буквы, цифры и дефис, до 20 символов (например, РРБО-03-25).',
    content_changed: 'Материал изменился, пока страница была открыта. Обновите страницу и проверьте новую версию.',
    message_length: 'Комментарий: от 2 до 4000 символов.',
    section_unknown: 'Такого раздела нет.',
    acs_user_id_invalid: 'Укажите числовой ACS id пользователя.',
    rank_teacher: 'Этот пользователь - преподаватель по званию ACS; роль меняется только в ACS.',
    forbidden: 'Недостаточно прав.',
  };
  function errText(e) {
    var code = e && e.data && e.data.error;
    return (code && ERR[code]) || S.errText(e);
  }

  function value(el) {
    if (el.type === 'checkbox') return el.checked;
    if (el.value === 'true') return true;
    if (el.value === 'false') return false;
    if (el.name === 'acs_user_id') return el.value.trim() === '' ? null : Number(el.value.trim());
    return el.value;
  }

  function send(el, body) {
    var url = el.dataset.api;
    if (el.dataset.confirm && !window.confirm(el.dataset.confirm)) return;
    var controls = el.tagName === 'FORM' ? el.querySelectorAll('button, input, select, textarea') : [el];
    Array.prototype.forEach.call(controls, function (c) { c.disabled = true; });
    S.api(url, { method: 'POST', body: body })
      .then(function () {
        if (el.dataset.ok) S.toast(el.dataset.ok, 'ok');
        if (el.dataset.reload) setTimeout(function () { location.reload(); }, el.dataset.ok ? 500 : 0);
        else Array.prototype.forEach.call(controls, function (c) { c.disabled = false; });
      })
      .catch(function (e) {
        S.toast(errText(e), 'err', 7000);
        Array.prototype.forEach.call(controls, function (c) { c.disabled = false; });
      });
  }

  document.querySelectorAll('form[data-api]').forEach(function (f) {
    f.addEventListener('submit', function (e) {
      e.preventDefault();
      var body = {};
      Array.prototype.forEach.call(f.elements, function (el) { if (el.name) body[el.name] = value(el); });
      send(f, body);
    });
  });
  document.querySelectorAll('button[data-api]').forEach(function (b) {
    b.addEventListener('click', function () {
      var body = {};
      try { body = JSON.parse(b.dataset.body || '{}'); } catch (_) {}
      send(b, body);
    });
  });

  // Review page: «Комментарий» next to every section heading of the text.
  var art = document.getElementById('review-body');
  var form = document.getElementById('reviewCommentForm');
  if (art && form) {
    art.querySelectorAll('h2[data-section]').forEach(function (h) {
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'btn secondary section-report';
      b.textContent = 'Комментарий';
      b.setAttribute('aria-label', 'Комментарий к разделу «' + h.textContent + '»');
      b.addEventListener('click', function () {
        form.section_id.value = h.id;
        form.scrollIntoView({ block: 'center' });
        form.message.focus();
      });
      h.appendChild(b);
    });
  }
})();

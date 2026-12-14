/* «Конвертер единиц»: converts in the browser with the same code the server
   uses for numeric answers (/assets/units.js = src/units.js). Without
   JavaScript the form is a GET to /tools/units and the server converts. */
(function () {
  'use strict';
  var U = window.StudieUnits;
  var form = document.getElementById('unitsForm');
  var out = document.getElementById('unitsResult');
  if (!U || !form || !out) return;
  var v = document.getElementById('unitsValue');
  var to = document.getElementById('unitsTo');

  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }

  function run(push) {
    out.textContent = '';
    if (!v.value.trim()) return;
    var r = U.convert(v.value, to.value);
    var box;
    if (r.ok) {
      box = el('div', 'sc-feedback ok');
      box.appendChild(el('div', 'result-main', v.value.trim() + ' = ' + r.text));
      box.appendChild(el('div', 'hint', 'В основных единицах СИ: ' + U.formatValue(r.si) + (r.dims ? ' ' + r.dims : ' (безразмерная величина)')));
    } else {
      box = el('div', 'sc-feedback bad', U.convertMessage(r));
    }
    out.appendChild(box);
    if (push) {
      var q = '?v=' + encodeURIComponent(v.value.trim()) + '&to=' + encodeURIComponent(to.value.trim());
      try { history.replaceState(null, '', location.pathname + q); } catch (_) {}
    }
  }

  form.addEventListener('submit', function (e) { e.preventDefault(); run(true); });
  document.querySelectorAll('[data-v]').forEach(function (a) {
    a.addEventListener('click', function (e) {
      e.preventDefault();
      v.value = a.dataset.v; to.value = a.dataset.to || '';
      run(true);
      v.focus();
    });
  });
})();

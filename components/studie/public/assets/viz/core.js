/* ACS Studie visualization core. One visualization = one component that can be
   embedded in a lecture ({{viz id}} in Markdown) or opened alone in
   «Лаборатория». The core gives every component the same frame: toolbar
   (reset, share link, play/pause/step for animated ones, sound when present),
   labelled controls with units, a live text description, the list of model
   assumptions and an error box. A failure stays inside its block. */
(function () {
  'use strict';
  var registry = {};
  var M = window.StudieModels;

  function el(tag, attrs, html) {
    var e = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) { if (attrs[k] !== undefined && attrs[k] !== null) e.setAttribute(k, attrs[k]); });
    if (html !== undefined) e.innerHTML = html;
    return e;
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  var uid = 0;
  function nextId(p) { uid += 1; return (p || 'v') + '-' + uid; }

  function encodeState(s) {
    var json = JSON.stringify(s);
    var b = btoa(unescape(encodeURIComponent(json)));
    return b.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function decodeState(t) {
    try {
      var b = String(t).replace(/-/g, '+').replace(/_/g, '/');
      while (b.length % 4) b += '=';
      return JSON.parse(decodeURIComponent(escape(atob(b))));
    } catch (_) { return null; }
  }

  function colors(node) {
    var cs = getComputedStyle(node);
    function v(n, f) { return (cs.getPropertyValue(n) || '').trim() || f; }
    return {
      bg: v('--ux-bg', '#07111f'), panel: v('--ux-panel-2', '#0b1728'), text: v('--ux-text', '#eaf2ff'), soft: v('--ux-soft', '#aebfd6'),
      mute: v('--ux-mute', '#71839d'), border: v('--ux-border', '#243753'), blue: v('--ux-blue', '#4da3ff'),
      green: v('--green', '#55d98c'), red: v('--red', '#ff7171'), amber: v('--amber', '#ffca5f'),
    };
  }

  var reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function mount(host, opts) {
    var comp = registry[opts.meta && opts.meta.component];
    var meta = opts.meta || {};
    var root = el('div', { class: 'viz', role: 'group', 'aria-label': meta.title || 'Модель' });
    var toolbar = el('div', { class: 'viz-toolbar' });
    var title = el('span', { class: 'viz-title' }); title.textContent = meta.title || '';
    toolbar.appendChild(title);
    var body = el('div', { class: 'viz-body' });
    var stage = el('div', { class: 'viz-stage' });
    var controls = el('div', { class: 'viz-controls' });
    body.appendChild(stage); body.appendChild(controls);
    var desc = el('p', { class: 'viz-desc', 'aria-live': 'polite' });
    var errBox = el('div', { class: 'viz-error msg err', role: 'alert', hidden: '' });
    var assumptions = el('details', { class: 'viz-assumptions' }, '<summary>Допущения модели</summary><ul>' + (meta.assumptions || []).map(function (a) { return '<li>' + esc(a) + '</li>'; }).join('') + '</ul>');
    var under = el('div', { class: 'viz-under', hidden: '' });
    root.appendChild(toolbar); root.appendChild(errBox); root.appendChild(body); root.appendChild(under); root.appendChild(desc); root.appendChild(assumptions);
    host.innerHTML = ''; host.appendChild(root);

    if (!comp) {
      errBox.hidden = false;
      errBox.textContent = 'Компонент модели «' + (meta.component || opts.id) + '» не загружен.';
      return null;
    }

    var instance = null;
    var failed = false;
    var loops = [];
    var resizeObs = [];
    var listeners = [];
    var audio = null;

    function fail(e) {
      if (failed) return;
      failed = true;
      loops.forEach(function (l) { l.stop(); });
      if (audio) audio.stop();
      errBox.hidden = false;
      errBox.textContent = 'В модели произошла ошибка, она остановлена. Остальная страница работает. Нажмите «Сбросить» или обновите страницу. (' + (e && e.message ? e.message : e) + ')';
      if (window.console) console.error('[StudieViz ' + opts.id + ']', e);
    }
    function guard(fn) {
      return function () {
        if (failed) return undefined;
        try { return fn.apply(this, arguments); } catch (e) { fail(e); return undefined; }
      };
    }

    function emit() {
      if (failed || !instance) return;
      var s = instance.getState();
      if (opts.syncUrl) {
        try { history.replaceState(null, '', location.pathname + '?s=' + encodeState(s)); } catch (_) {}
      }
      if (opts.onChange) { try { opts.onChange(s); } catch (_) {} }
    }

    function control(labelText, unit, input, outEl) {
      var wrap = el('div', { class: 'viz-ctrl' });
      var lab = el('label', { for: input.id });
      var t = el('span'); t.textContent = labelText + (unit ? ', ' + unit : '');
      lab.appendChild(t);
      if (outEl) lab.appendChild(outEl);
      wrap.appendChild(lab); wrap.appendChild(input);
      return wrap;
    }

    var ctx = {
      id: opts.id, meta: meta, root: root, stage: stage, controls: controls, under: under, M: M, reducedMotion: reducedMotion,
      colors: function () { return colors(root); },
      guard: guard, emit: emit, esc: esc,
      describe: function (text) { desc.textContent = text; },
      // Range slider with a label, the unit and the current value read aloud.
      slider: function (o) {
        var id = nextId('s');
        var input = el('input', { type: 'range', id: id, min: o.min, max: o.max, step: o.step || 'any', value: o.value });
        var out = el('output', { for: id });
        function show() { var v = Number(input.value); out.textContent = o.format ? o.format(v) : M.fmt(v, 3); input.setAttribute('aria-valuetext', (o.format ? o.format(v) : M.fmt(v, 3)) + (o.unit ? ' ' + o.unit : '')); }
        input.addEventListener('input', guard(function () { show(); if (o.onInput) o.onInput(Number(input.value)); emit(); }));
        show();
        var wrap = control(o.label, o.unit, input, out);
        (o.parent || controls).appendChild(wrap);
        return { input: input, wrap: wrap, get: function () { return Number(input.value); }, set: function (v) { input.value = v; show(); }, setDisabled: function (b) { input.disabled = !!b; } };
      },
      // Segmented choice (buttons with aria-pressed).
      choice: function (o) {
        var wrap = el('div', { class: 'viz-ctrl' });
        var lab = el('span', { class: 'lbl', id: nextId('l') }); lab.textContent = o.label;
        var seg = el('div', { class: 'viz-seg', role: 'group', 'aria-labelledby': lab.id });
        var value = o.value;
        var buttons = o.options.map(function (op) {
          var b = el('button', { type: 'button', 'aria-pressed': String(op.value === value) });
          b.textContent = op.label;
          b.addEventListener('click', guard(function () { set(op.value); if (o.onChange) o.onChange(op.value); emit(); }));
          seg.appendChild(b);
          return { b: b, v: op.value };
        });
        function set(v) { value = v; buttons.forEach(function (x) { x.b.setAttribute('aria-pressed', String(x.v === v)); }); }
        wrap.appendChild(lab); wrap.appendChild(seg);
        (o.parent || controls).appendChild(wrap);
        return { get: function () { return value; }, set: set, wrap: wrap };
      },
      select: function (o) {
        var id = nextId('sel');
        var input = el('select', { id: id });
        o.options.forEach(function (op) { var x = el('option', { value: op.value }); x.textContent = op.label; input.appendChild(x); });
        input.value = String(o.value);
        input.addEventListener('change', guard(function () { if (o.onChange) o.onChange(input.value); emit(); }));
        var wrap = control(o.label, o.unit, input);
        (o.parent || controls).appendChild(wrap);
        return { input: input, wrap: wrap, get: function () { return input.value; }, set: function (v) { input.value = String(v); } };
      },
      text: function (o) {
        var id = nextId('t');
        var input = el('input', { type: 'text', id: id, value: o.value, inputmode: o.inputmode || 'decimal', autocomplete: 'off', maxlength: 24 });
        input.addEventListener('input', guard(function () { if (o.onInput) o.onInput(input.value); emit(); }));
        var wrap = control(o.label, o.unit, input);
        (o.parent || controls).appendChild(wrap);
        return { input: input, wrap: wrap, get: function () { return input.value; }, set: function (v) { input.value = v; } };
      },
      readout: function (parent) {
        var dl = el('dl', { class: 'viz-readout', 'aria-live': 'off' });
        (parent || controls).appendChild(dl);
        return { el: dl, set: function (rows) { dl.innerHTML = rows.map(function (r) { return '<dt>' + r[0] + '</dt><dd>' + r[1] + (r[2] ? ' <span class="chg">' + r[2] + '</span>' : '') + '</dd>'; }).join(''); } };
      },
      // Canvas sized to the stage, HiDPI-aware; draw(g, w, h) on every resize.
      canvas: function (o) {
        var c = el('canvas', { role: 'img', 'aria-label': o.label || meta.title || 'Модель', tabindex: o.focusable ? '0' : null });
        stage.appendChild(c);
        var g = c.getContext('2d');
        var w = 0, h = 0;
        function size() {
          var r = stage.getBoundingClientRect();
          w = Math.max(240, Math.floor(r.width));
          h = Math.max(220, Math.floor(o.height ? o.height(w) : w * (o.aspect || 0.62)));
          var dpr = Math.min(window.devicePixelRatio || 1, 2);
          c.width = Math.floor(w * dpr); c.height = Math.floor(h * dpr);
          c.style.height = h + 'px';
          g.setTransform(dpr, 0, 0, dpr, 0, 0);
        }
        var api = { el: c, g: g, w: function () { return w; }, h: function () { return h; }, draw: guard(function () { if (o.draw) o.draw(g, w, h); }) };
        size();
        if (window.ResizeObserver) {
          var ro = new ResizeObserver(guard(function () { var ow = w; size(); if (w !== ow || true) api.draw(); }));
          ro.observe(stage); resizeObs.push(ro);
        }
        return api;
      },
      // Animation loop; paused from the start when the user prefers reduced motion or the embed says play=0.
      loop: function (fn) {
        var running = !reducedMotion && !startPaused, last = 0, raf = 0;
        var tick = guard(function (ts) {
          if (!running) return;
          var dt = last ? Math.min(0.1, (ts - last) / 1000) : 0;
          last = ts; fn(dt);
          raf = requestAnimationFrame(tick);
        });
        var api = {
          play: function () { if (running || failed) return; running = true; last = 0; raf = requestAnimationFrame(tick); playBtn.textContent = '❚❚ Пауза'; playBtn.setAttribute('aria-pressed', 'true'); },
          pause: function () { running = false; cancelAnimationFrame(raf); playBtn.textContent = '▶ Пуск'; playBtn.setAttribute('aria-pressed', 'false'); },
          step: guard(function (dt) { fn(dt || 1 / 30); }),
          stop: function () { running = false; cancelAnimationFrame(raf); },
          running: function () { return running; },
        };
        var playBtn = el('button', { type: 'button', class: 'btn secondary', 'aria-pressed': String(running) });
        playBtn.textContent = running ? '❚❚ Пауза' : '▶ Пуск';
        playBtn.addEventListener('click', function () { if (running) api.pause(); else api.play(); });
        var stepBtn = el('button', { type: 'button', class: 'btn secondary', title: 'Один шаг анимации' });
        stepBtn.textContent = 'Шаг ›';
        stepBtn.addEventListener('click', function () { api.pause(); api.step(o_step()); });
        function o_step() { return api.stepSize || 1 / 30; }
        toolbar.insertBefore(stepBtn, toolbar.children[1] || null);
        toolbar.insertBefore(playBtn, stepBtn);
        if (running) raf = requestAnimationFrame(tick);
        loops.push(api);
        return api;
      },
      // Sound: off until the user presses the button; volume capped.
      sound: function (o) {
        var btn = el('button', { type: 'button', class: 'btn secondary', 'aria-pressed': 'false' });
        btn.textContent = '♪ Звук';
        toolbar.insertBefore(btn, resetBtn);
        var ac = null, nodes = [], master = null;
        audio = {
          on: false,
          start: function (freqs) {
            if (!window.AudioContext && !window.webkitAudioContext) return;
            ac = ac || new (window.AudioContext || window.webkitAudioContext)();
            this.stop();
            master = ac.createGain(); master.gain.value = 0; master.connect(ac.destination);
            master.gain.linearRampToValueAtTime(Math.min(o.volume || 0.08, 0.15), ac.currentTime + 0.05);
            nodes = freqs.map(function (f) { var osc = ac.createOscillator(); osc.type = 'sine'; osc.frequency.value = f; osc.connect(master); osc.start(); return osc; });
            this.on = true; btn.setAttribute('aria-pressed', 'true'); btn.textContent = '■ Звук';
          },
          update: function (freqs) { if (!this.on) return; nodes.forEach(function (n, i) { if (freqs[i]) n.frequency.setValueAtTime(freqs[i], ac.currentTime); }); },
          stop: function () {
            nodes.forEach(function (n) { try { n.stop(); n.disconnect(); } catch (_) {} }); nodes = [];
            if (master) { try { master.disconnect(); } catch (_) {} master = null; }
            this.on = false; btn.setAttribute('aria-pressed', 'false'); btn.textContent = '♪ Звук';
          },
        };
        btn.addEventListener('click', guard(function () { if (audio.on) audio.stop(); else audio.start(o.freqs()); }));
        return audio;
      },
      on: function (target, type, fn, o) { var g = guard(fn); target.addEventListener(type, g, o); listeners.push([target, type, g, o]); },
    };

    var resetBtn = el('button', { type: 'button', class: 'btn secondary' }); resetBtn.textContent = '↺ Сбросить';
    var shareBtn = el('button', { type: 'button', class: 'btn secondary', title: 'Скопировать ссылку на модель с текущими параметрами' }); shareBtn.textContent = '🔗 Поделиться настройкой';
    toolbar.appendChild(resetBtn); toolbar.appendChild(shareBtn);

    var initial = Object.assign({}, opts.state || {});
    if (opts.urlState) { var dec = decodeState(opts.urlState); if (dec) initial = Object.assign(initial, dec); }
    // {{viz id ... play=0}}: open paused, so a lecture can show a chosen moment (t=6) without the animation moving on.
    var startPaused = initial.play === 0 || initial.play === '0' || initial.play === false;
    delete initial.play;

    try {
      instance = comp(ctx, initial);
    } catch (e) { fail(e); return null; }

    resetBtn.addEventListener('click', function () {
      if (failed) {
        failed = false; errBox.hidden = true;
        stage.innerHTML = ''; controls.innerHTML = ''; under.innerHTML = ''; under.hidden = true; loops.length = 0;
        toolbar.querySelectorAll('button').forEach(function (b) { if (b !== resetBtn && b !== shareBtn) b.remove(); });
        try { instance = comp(ctx, Object.assign({}, opts.state || {})); } catch (e) { fail(e); }
        emit(); return;
      }
      guard(function () { instance.reset(Object.assign({}, opts.state || {})); emit(); })();
    });
    shareBtn.addEventListener('click', function () {
      var url = location.origin + '/lab/' + encodeURIComponent(opts.id) + '?s=' + encodeState(instance.getState());
      var done = function () { if (window.Studie) window.Studie.toast('Ссылка на эту настройку модели скопирована.', 'ok'); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(done, function () { window.prompt('Ссылка на настройку:', url); });
      else window.prompt('Ссылка на настройку:', url);
    });
    var onTheme = guard(function () { if (instance.redraw) instance.redraw(); });
    window.addEventListener('acs-theme', onTheme);

    return {
      getState: function () { return instance ? instance.getState() : {}; },
      setState: function (s) { if (instance && instance.setState) guard(function () { instance.setState(s); emit(); })(); },
      destroy: function () {
        loops.forEach(function (l) { l.stop(); });
        resizeObs.forEach(function (r) { r.disconnect(); });
        listeners.forEach(function (l) { l[0].removeEventListener(l[1], l[2], l[3]); });
        window.removeEventListener('acs-theme', onTheme);
        if (audio) audio.stop();
        host.innerHTML = '';
      },
    };
  }

  window.StudieViz = { register: function (name, factory) { registry[name] = factory; }, mount: mount, encodeState: encodeState, decodeState: decodeState };
})();

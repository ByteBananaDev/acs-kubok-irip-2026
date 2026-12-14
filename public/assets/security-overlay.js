"use strict";
// B397 · ACS «Слой: люди и предметы».
// Draws what the live YOLOX on RD450X sees over a camera picture: boxes with track numbers,
// zones, and labels an operator gave («кто это», «что за предмет»). Works over the live
// MJPEG tiles (/cameras) and over recordings in «Архив камер» (the last 26 hours).
// Read-only towards cameras and the NVR: it only reads boxes and writes labels to RD450X.
// The system never names a person by face or voice; a name is always typed by a person.
(function () {
  const BASE = "/security-ai/api";
  const KEY = "acs.security.overlay";
  const RU = {person: "человек", bicycle: "велосипед", car: "машина", motorcycle: "мотоцикл", airplane: "самолёт",
    bus: "автобус", train: "поезд", truck: "грузовик", backpack: "рюкзак", umbrella: "зонт", handbag: "сумка",
    suitcase: "чемодан", bottle: "бутылка", cup: "кружка", chair: "стул", tv: "монитор", laptop: "ноутбук",
    mouse: "мышь", keyboard: "клавиатура", "cell phone": "телефон", book: "книга", scissors: "ножницы"};
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"})[c]);
  const layers = new Set();

  function readOn() {
    try { return localStorage.getItem(KEY) !== "0"; } catch (_) { return true; }
  }
  let on = readOn();

  function setOn(value) {
    on = !!value;
    try { localStorage.setItem(KEY, on ? "1" : "0"); } catch (_) { /* private mode */ }
    layers.forEach(l => l.sync());
    document.dispatchEvent(new CustomEvent("acs:overlay", {detail: {on}}));
    poke();
  }

  // B398: every request has a time limit — a hung request used to freeze the layer for minutes.
  async function api(path, options = {}) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), options.timeout || 6000);
    let response;
    try {
      response = await fetch(BASE + path, {credentials: "same-origin", cache: "no-store", ...options, signal: ctl.signal,
        headers: {Accept: "application/json", ...(options.body ? {"Content-Type": "application/json"} : {})}});
    } catch (error) {
      const e = new Error(error.name === "AbortError" ? "RD450X не ответил за 6 с" : "нет связи с RD450X");
      e.status = 0;
      throw e;
    } finally {
      clearTimeout(timer);
    }
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(response.status === 403 ? "нет права (нужен суперадминистратор ACS)"
        : body.detail || "ошибка HTTP " + response.status);
      error.status = response.status;
      throw error;
    }
    return body;
  }

  // B398: the boxes are played a little behind, so they sit on the people of the slower picture.
  // Live: the stream through the HUB is ~1 s late; recordings: the YOLOX frame time is ~0.6 s
  // after the moment it shows. Both can be moved with − / + on the layer and are remembered.
  const LAG = {live: {key: KEY + ".lag.live", def: 1.0}, rec: {key: KEY + ".lag.rec", def: 0.6}};
  function lag(kind) {
    try {
      const v = parseFloat(localStorage.getItem(LAG[kind].key));
      return Number.isFinite(v) ? v : LAG[kind].def;
    } catch (_) { return LAG[kind].def; }
  }
  function setLag(kind, value) {
    const v = Math.round(Math.min(5, Math.max(-2, value)) * 10) / 10;
    try { localStorage.setItem(LAG[kind].key, String(v)); } catch (_) { /* private mode */ }
    layers.forEach(l => l.kind === kind && l.showLag());
  }

  // Boxes of the moment `at` from frames of 2 per second: each track moves smoothly between them.
  function interp(frames, at) {
    if (!frames || !frames.length) return null;
    let i = -1;
    for (let k = 0; k < frames.length && frames[k].t <= at; k++) i = k;
    if (i < 0) return frames[0].t - at < 0.35 ? frames[0].objs : null;
    const a = frames[i], b = frames[i + 1];
    if (!b) return at - a.t <= 1.2 ? a.objs : null;          // nothing newer: hold briefly, then no boxes
    const k = Math.min(1, Math.max(0, (at - a.t) / Math.max(0.05, b.t - a.t)));
    const next = new Map(b.objs.filter(o => o.id).map(o => [o.id, o]));
    const out = [];
    for (const o of a.objs) {
      const m = o.id && next.get(o.id);
      if (m) {
        out.push({...m, box: o.box.map((v, j) => v + (m.box[j] - v) * k)});
        next.delete(o.id);
      } else if (k < 0.6) {
        out.push(o);                                         // gone in the next frame
      }
    }
    if (k >= 0.4) for (const m of next.values()) out.push(m);  // new in the next frame
    return out;
  }

  let zoneCache = {at: 0, list: []};
  async function zones(force) {
    if (!force && Date.now() - zoneCache.at < 60000) return zoneCache.list;
    zoneCache.at = Date.now();
    try { zoneCache.list = await api("/live/zones"); } catch (_) { /* zones are optional */ }
    return zoneCache.list;
  }

  function inside(pt, poly) {
    let hit = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i], [xj, yj] = poly[j];
      if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi) hit = !hit;
    }
    return hit;
  }

  function shortId(id) {
    const tail = String(id || "").split("-")[1] || "";
    return tail ? "№" + tail.slice(-4) : "";
  }

  // Where the picture really is inside the view (a <video> keeps its proportions, the live <img> fills).
  function contentRect(view, media) {
    const v = view.getBoundingClientRect(), m = media.getBoundingClientRect();
    let x = m.left - v.left, y = m.top - v.top, w = m.width, h = m.height;
    const nw = media.videoWidth || media.naturalWidth, nh = media.videoHeight || media.naturalHeight;
    const fit = media.tagName === "VIDEO" ? "contain" : getComputedStyle(media).objectFit;
    if (fit === "contain" && nw && nh && w && h) {
      const k = Math.min(w / nw, h / nh);
      x += (w - nw * k) / 2;
      y += (h - nh * k) / 2;
      w = nw * k;
      h = nh * k;
    }
    return {x, y, w, h};
  }

  class Layer {
    // opts: channel() → number, media → <img>|<video>, label: may write labels, time() → seconds for a new label,
    //       controlsBottom: px kept free at the bottom (the <video> controls)
    constructor(view, opts) {
      this.view = view;
      this.opts = opts;
      this.boxes = new Map();
      this.frame = null;
      this.labels = [];
      this.zones = [];
      this.root = document.createElement("div");
      this.root.className = "sec-layer";
      this.root.innerHTML = '<svg class="sec-zones" viewBox="0 0 1 1" preserveAspectRatio="none"></svg><div class="sec-items"></div>' +
        '<div class="sec-chip"><span class="sec-count">слой: ждём данные…</span>' +
        '<span class="sec-lag" title="Сдвиг рамок относительно картинки. Рамки впереди людей — «+», позади — «−».">' +
        '<button type="button" data-lag="-0.2">−</button><span class="sec-lagv"></span><button type="button" data-lag="0.2">+</button></span>' +
        (opts.label ? '<button type="button" class="sec-mark" title="Обвести и подписать предмет, которого ИИ не видит">＋ предмет</button>' : "") +
        '</div><div class="sec-form" hidden></div>';
      view.appendChild(this.root);
      this.items = this.root.querySelector(".sec-items");
      this.svg = this.root.querySelector(".sec-zones");
      this.count = this.root.querySelector(".sec-count");
      this.form = this.root.querySelector(".sec-form");
      this.kind = opts.kind || "live";
      this.lagv = this.root.querySelector(".sec-lagv");
      for (const btn of this.root.querySelectorAll("[data-lag]")) {
        btn.addEventListener("pointerdown", e => e.stopPropagation());
        btn.addEventListener("click", e => {
          e.stopPropagation();
          setLag(this.kind, lag(this.kind) + parseFloat(btn.dataset.lag));
          this.opts.redraw?.();
        });
      }
      this.showLag();
      this.marking = false;
      this.zoneSig = "";
      const mark = this.root.querySelector(".sec-mark");
      if (mark) mark.addEventListener("click", e => { e.stopPropagation(); this.startMarking(); });
      for (const kind of ["pointerdown", "click", "keydown", "keyup"]) {
        this.form.addEventListener(kind, e => e.stopPropagation());
      }
      this.placedAt = 0;
      this.resize = new ResizeObserver(() => this.place());
      this.resize.observe(view);
      opts.media.addEventListener("loadedmetadata", () => this.place());
      opts.media.addEventListener("load", () => this.place());
      layers.add(this);
      this.sync();
    }

    destroy() {
      layers.delete(this);
      this.resize.disconnect();
      this.root.remove();
    }

    sync() {
      this.root.hidden = !on;
      if (!on) this.closeForm();
      this.place();
    }

    showLag() {
      const v = lag(this.kind);
      this.lagv.textContent = (v > 0 ? "+" : "") + v.toFixed(1) + " с";
    }

    place() {
      this.placedAt = performance.now();
      const r = contentRect(this.view, this.opts.media);
      const bottom = this.opts.controlsBottom || 0;
      Object.assign(this.root.style, {left: r.x + "px", top: r.y + "px", width: r.w + "px", height: Math.max(0, r.h) + "px"});
      this.root.style.setProperty("--sec-free", bottom + "px");
    }

    status(text) {
      if (!this.marking && this.count.textContent !== text) this.count.textContent = text;
    }

    // B397 show(frame…) kept for callers; B398 draws objects of a moment (interpolated) many times a second.
    show(frame, labels, zoneList, note) {
      this.draw(frame ? frame.objs || [] : null, labels, zoneList, note);
    }

    draw(objsOrNull, labels, zoneList, note) {
      this.labels = labels || [];
      this.zones = (zoneList || []).filter(z => z.channel === this.opts.channel());
      if (!on) return;
      if (performance.now() - this.placedAt > 2000) this.place();      // layout is read rarely, not every frame
      const objs = objsOrNull || [];
      const seen = new Set();
      const used = new Set();
      const people = objs.filter(o => o.label === "person");
      objs.forEach((o, i) => {
        const key = o.id || "i" + i;
        seen.add(key);
        if (o.label_id) used.add(o.label_id);
        this.box(key, o.box, o.label === "person" ? "person" : "thing", o.name ? "named" : "",
          o.name || ((RU[o.label] || o.label) + " " + shortId(o.id)), () => this.openForm(o));
      });
      const AWAY = {moved: "не на месте", unseen: "не видно", missing: "пропал"};
      for (const lab of this.labels) {
        if (lab.channel !== this.opts.channel() || lab.track || lab.kind !== "object" || used.has(lab.id)) continue;
        const key = "pin-" + lab.id;
        const away = lab.found && AWAY[lab.found.state];
        seen.add(key);
        this.box(key, lab.box, "pin", away ? "away" : "named", lab.text + (away ? " — " + away : ""),
          () => this.openForm({box: lab.box, label: "object", name: lab.text, label_id: lab.id}));
      }
      // B397 «поиск по меткам»: where RD450X thinks a labelled thing is now; a person confirms
      for (const lab of this.labels) {
        const f = lab.found;
        if (!f || lab.kind !== "object" || f.state !== "moved" || f.channel !== this.opts.channel() || !f.box) continue;
        const key = "found-" + lab.id;
        seen.add(key);
        this.box(key, f.box, "found", "", lab.text + "? " + Math.round((f.score || 0) * 100) + " %", () => this.openConfirm(lab, f));
      }
      for (const [key, el] of this.boxes) {
        if (!seen.has(key)) { el.remove(); this.boxes.delete(key); }
      }
      let alarm = 0;
      const hot = this.zones.map(z => {
        const h = z.kind === "watch" && people.some(p => inside([(p.box[0] + p.box[2]) / 2, p.box[3]], z.polygon));
        if (h) alarm++;
        return h;
      });
      const sig = this.zones.map((z, i) => z.id + (hot[i] ? "!" : "")).join("|");
      if (sig !== this.zoneSig) {                       // the zones are redrawn only when they change
        this.zoneSig = sig;
        this.svg.innerHTML = this.zones.map((z, i) => '<polygon class="' + (z.kind === "watch" ? "watch" : "area") +
          (hot[i] ? " hot" : "") + '" points="' + z.polygon.map(p => p.join(",")).join(" ") + '"><title>' + esc(z.name) +
          "</title></polygon>").join("");
      }
      const things = objs.length - people.length;
      this.status(note || (objsOrNull ? "слой: " + people.length + " чел." + (things ? " · " + things + " предм." : "") +
        (alarm ? " · у зоны!" : "") : "слой: ИИ эту камеру сейчас не разбирает"));
      this.root.classList.toggle("alarm", alarm > 0);
    }

    box(key, b, kind, extra, text, onClick) {
      let el = this.boxes.get(key);
      if (!el) {
        el = document.createElement("div");
        el.innerHTML = '<span class="sec-tag"></span>';
        el.addEventListener("pointerdown", e => e.stopPropagation());
        el.addEventListener("click", e => { e.stopPropagation(); if (this.opts.label) el._open(); });
        this.items.appendChild(el);
        this.boxes.set(key, el);
      }
      el._open = onClick;
      const cls = "sec-box " + kind + (extra ? " " + extra : "") + (this.opts.label ? " can-label" : "") + (b[1] < 0.07 ? " low-tag" : "");
      if (el.className !== cls) el.className = cls;
      const st = el.style;
      st.left = (b[0] * 100).toFixed(2) + "%";
      st.top = (b[1] * 100).toFixed(2) + "%";
      st.width = (Math.max(0.5, (b[2] - b[0]) * 100)).toFixed(2) + "%";
      st.height = (Math.max(0.5, (b[3] - b[1]) * 100)).toFixed(2) + "%";
      if (el.firstChild.textContent !== text) el.firstChild.textContent = text;
      if (!el.title && this.opts.label) el.title = "Щёлкните, чтобы подписать";
    }

    // ---- labels ----
    placeForm(b) {
      this.form.hidden = false;
      this.form.style.left = Math.min(70, b[0] * 100) + "%";
      this.form.style.top = (b[3] > 0.6 ? Math.max(0, b[1] * 100 - 2) : b[3] * 100 + 1) + "%";
      this.form.style.transform = b[3] > 0.6 ? "translateY(-100%)" : "";
    }

    openConfirm(lab, f) {
      this.placeForm(f.box);
      this.form.innerHTML = "<b>Это «" + esc(lab.text) + "»?</b>" +
        '<div class="sec-muted">метка стоит на CH' + String(lab.channel).padStart(2, "0") + " · найдено по " +
        (f.how === "точки" ? "рисунку" : "виду и цвету") + " · " + Math.round((f.score || 0) * 100) + " %</div>" +
        '<img class="sec-sample" alt="образец" src="' + BASE + "/live/labels/" + lab.id + '/sample">' +
        '<div class="sec-actions"><button type="button" class="sec-save">Да, перенести метку сюда</button>' +
        '<button type="button" class="sec-cancel">Нет</button></div><div class="sec-err"></div>';
      this.form.querySelector(".sec-save").addEventListener("click", () => this.call(() =>
        api("/live/labels/" + lab.id + "/confirm", {method: "POST", body: JSON.stringify({channel: f.channel, box: f.box})})));
      this.form.querySelector(".sec-cancel").addEventListener("click", () => this.closeForm());
    }

    openForm(o) {
      const person = o.label === "person";
      const kind = person ? "person" : "object";
      const b = o.box;
      this.placeForm(b);
      this.form.innerHTML = '<b>' + (person ? "Кто это?" : "Что это за предмет?") + "</b>" +
        (o.id ? ' <span class="sec-muted">' + esc((RU[o.label] || o.label) + " " + shortId(o.id)) + "</span>" : "") +
        '<div class="sec-kinds"><label><input type="radio" name="k" value="person"' + (kind === "person" ? " checked" : "") +
        '> человек</label><label><input type="radio" name="k" value="object"' + (kind === "object" ? " checked" : "") + "> предмет</label></div>" +
        '<input class="sec-text" maxlength="60" placeholder="' + (person ? "например: Иванов, дежурный" : "например: стойка №2, ноутбук ЦУП") +
        '" value="' + esc(o.name || "") + '">' +
        '<div class="sec-actions"><button type="button" class="sec-save">Сохранить</button>' +
        (o.label_id ? '<button type="button" class="sec-del">Убрать подпись</button>' : "") +
        '<button type="button" class="sec-cancel">Отмена</button></div>' +
        '<div class="sec-muted">' + (person ? "Имя пишет человек. Лица и голоса система не распознаёт; подпись держится, пока человек остаётся в кадре."
          : "Подпись остаётся на этом месте кадра.") + '</div><div class="sec-err"></div>';
      const input = this.form.querySelector(".sec-text");
      input.focus();
      const save = async () => {
        const text = input.value.trim();
        if (!text) { input.focus(); return; }
        const k = this.form.querySelector("input[name=k]:checked").value;
        const track = o.id && (k === "person" || o.label !== "person") ? o.id : null;
        await this.call(async () => {
          // an edited label without a track is replaced; a track keeps one label on RD450X anyway
          if (o.label_id && !track) await api("/live/labels/" + o.label_id, {method: "DELETE"});
          await api("/live/labels", {method: "POST", body: JSON.stringify({channel: this.opts.channel(), kind: k,
            text, box: b, t: this.opts.time(), track})});
        });
      };
      input.addEventListener("keydown", e => {
        if (e.key === "Enter") save();
        if (e.key === "Escape") this.closeForm();
      });
      this.form.querySelector(".sec-save").addEventListener("click", save);
      this.form.querySelector(".sec-cancel").addEventListener("click", () => this.closeForm());
      const del = this.form.querySelector(".sec-del");
      if (del) del.addEventListener("click", () => this.call(() => api("/live/labels/" + o.label_id, {method: "DELETE"})));
    }

    async call(fn) {
      try {
        await fn();
        this.closeForm();
        if (this.opts.changed) this.opts.changed();
        poke();
      } catch (error) {
        this.form.querySelector(".sec-err").textContent = "Не сохранено: " + error.message;
      }
    }

    closeForm() {
      this.form.hidden = true;
      this.form.innerHTML = "";
    }

    startMarking() {
      this.closeForm();
      this.root.classList.add("marking");
      this.count.textContent = "обведите предмет мышью · Esc — отмена";
      this.marking = true;
      const shade = document.createElement("div");
      shade.className = "sec-draw";
      this.root.appendChild(shade);
      let from = null, rect = null;
      const at = e => {
        const r = this.root.getBoundingClientRect();
        return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))];
      };
      const finish = box => {
        shade.remove();
        this.marking = false;
        this.root.classList.remove("marking");
        document.removeEventListener("keydown", esc_, true);
        if (box) this.openForm({box, label: "object"});
      };
      const esc_ = e => { if (e.key === "Escape") { e.stopPropagation(); finish(null); } };
      document.addEventListener("keydown", esc_, true);
      shade.addEventListener("pointerdown", e => {
        e.stopPropagation();
        e.preventDefault();
        from = at(e);
        rect = document.createElement("div");
        rect.className = "sec-box pin named";
        shade.appendChild(rect);
        shade.setPointerCapture(e.pointerId);
      });
      shade.addEventListener("pointermove", e => {
        if (!from) return;
        const p = at(e);
        Object.assign(rect.style, {left: Math.min(from[0], p[0]) * 100 + "%", top: Math.min(from[1], p[1]) * 100 + "%",
          width: Math.abs(p[0] - from[0]) * 100 + "%", height: Math.abs(p[1] - from[1]) * 100 + "%"});
      });
      shade.addEventListener("pointerup", e => {
        if (!from) return;
        const p = at(e);
        const box = [Math.min(from[0], p[0]), Math.min(from[1], p[1]), Math.max(from[0], p[0]), Math.max(from[1], p[1])];
        finish(box[2] - box[0] > 0.01 && box[3] - box[1] > 0.01 ? box : null);
      });
    }
  }

  // ---- live: one request for the cameras on the page, twice a second; drawn smoothly in between ----
  const live = {tiles: new Set(), timer: null, busy: false, error: null, running: null, frames: new Map(),
    labels: [], zones: [], clock: [], offset: null, raf: 0, drawn: 0};

  function clockOffset(serverNow, sentAt, rtt) {
    // RD450X clock minus this browser's, from the fastest of the last answers
    live.clock.push({off: serverNow - (sentAt + rtt / 2) / 1000, rtt});
    if (live.clock.length > 12) live.clock.shift();
    live.offset = live.clock.reduce((a, b) => (b.rtt < a.rtt ? b : a)).off;
  }

  async function pollLive() {
    live.timer = null;
    if (!live.tiles.size) return;
    let wait = 500;
    if (on && !document.hidden && !live.busy) {
      live.busy = true;
      try {
        const chans = [...new Set([...live.tiles].map(l => l.opts.channel()))].join(",");
        const sentAt = Date.now(), t0 = performance.now();
        const [d, z] = await Promise.all([api("/live/detections?channels=" + chans), zones()]);
        if (d.now) clockOffset(d.now, sentAt, performance.now() - t0);
        live.error = null;
        live.running = !!d.running;
        live.labels = d.labels || [];
        live.zones = z;
        for (const [ch, cam] of Object.entries(d.cameras || {})) {
          const list = live.frames.get(ch) || [];
          for (const f of cam.frames || [cam]) {
            if (!list.length || f.t > list[list.length - 1].t) list.push(f);
          }
          while (list.length && list[0].t < (d.now || 0) - 8) list.shift();
          live.frames.set(ch, list);
        }
        if (!d.running) wait = 10000;                 // nothing on RD450X yet: ask rarely
      } catch (error) {
        live.error = error;
        wait = error.status === 403 || error.status === 404 ? 30000 : 5000;
      } finally {
        live.busy = false;
      }
    }
    live.timer = setTimeout(pollLive, wait);
    animate();
  }

  function drawLive() {
    const at = Date.now() / 1000 + (live.offset || 0) - lag("live");
    for (const layer of live.tiles) {
      let note = null;
      if (live.error) note = "слой недоступен: " + live.error.message;
      else if (live.running === false) note = "слой: разбор потока на RD450X не запущен";
      else if (live.running === null) note = "слой: ждём данные…";
      layer.draw(note ? null : interp(live.frames.get(String(layer.opts.channel())), at), live.labels, live.zones, note);
    }
  }

  function animate() {
    if (live.raf || !live.tiles.size || !on || document.hidden) return;
    const step = ts => {
      live.raf = 0;
      if (!live.tiles.size || !on || document.hidden) return;
      if (ts - live.drawn >= 50) {                    // 20 times a second is smooth enough
        live.drawn = ts;
        drawLive();
      }
      live.raf = requestAnimationFrame(step);
    };
    live.raf = requestAnimationFrame(step);
  }

  function poke() {
    if (live.tiles.size && on) {
      clearTimeout(live.timer);
      live.timer = setTimeout(pollLive, 30);
    }
    animate();
  }
  document.addEventListener("visibilitychange", poke);
  // «L» switches the layer where there is no toolbar (the camera pop-out window).
  document.addEventListener("keydown", e => {
    const t = e.target;
    if (!layers.size || e.code !== "KeyL" || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    setOn(!on);
  });

  function attachLive(view, media, channel) {
    const layer = new Layer(view, {media, channel, label: true, kind: "live",
      time: () => Date.now() / 1000 + (live.offset || 0) - lag("live")});
    live.tiles.add(layer);
    const destroy = layer.destroy.bind(layer);
    layer.destroy = () => { live.tiles.delete(layer); destroy(); };
    poke();
    return layer;
  }

  // ---- recordings: boxes of the moment being played (kept 26 hours) ----
  function attachRecording(view, video, channel, startMs) {
    const cache = new Map();
    const WINDOW = 60;
    const wallOf = () => startMs / 1000 + (video.currentTime || 0);
    let state = {frames: [], labels: [], zones: [], note: "слой: ждём данные…"};
    const layer = new Layer(view, {media: video, channel: () => channel, label: true, controlsBottom: 44, kind: "rec",
      time: () => wallOf() + lag("rec"), changed: () => { cache.clear(); refresh().then(draw); }, redraw: () => draw()});
    const load = k => {
      if (!cache.has(k)) {
        cache.set(k, api("/live/dets?" + new URLSearchParams({channel, since: k * WINDOW, until: (k + 1) * WINDOW}))
          .catch(error => { cache.delete(k); return {frames: [], labels: [], error}; }));
      }
      return cache.get(k);
    };
    let alive = true, raf = 0, last = 0, loading = false;
    const refresh = async () => {                     // the frames around the moment, a minute at a time
      if (loading || !on) return;
      loading = true;
      try {
        const at = wallOf() + lag("rec");
        const k = Math.floor(at / WINDOW);
        const parts = [load(k)];
        if (at - k * WINDOW > WINDOW - 15) parts.push(load(k + 1));
        if (at - k * WINDOW < 5) parts.unshift(load(k - 1));
        const got = await Promise.all(parts);
        const z = await zones();
        const err = got.find(d => d.error);
        const frames = got.flatMap(d => d.frames || []);
        const old = Date.now() / 1000 - at > 26 * 3600;
        state = {frames, zones: z,
          labels: (got[got.length - 1].labels || []).map(({found, ...rest}) => rest),   // «where now» is not for the past
          note: err ? "слой недоступен: " + err.error.message
            : !frames.length ? (old ? "слой: разметка хранится 26 ч" : "слой: за эту минуту разметки нет") : null};
      } finally {
        loading = false;
      }
    };
    const draw = () => {
      if (!alive || !on) return;
      const at = wallOf() + lag("rec");
      const objs = state.note ? null : interp(state.frames, at);
      layer.draw(objs, state.labels, state.zones, state.note);
      const f = state.frames;
      if (!f.length || at < f[0].t - 1 || at > f[f.length - 1].t - 10) refresh().then(() => draw());
    };
    const loop = ts => {
      raf = 0;
      if (!alive) return;
      if (ts - last >= 50) { last = ts; draw(); }
      if (!video.paused && on) raf = requestAnimationFrame(loop);
    };
    const play = () => { if (!raf) raf = requestAnimationFrame(loop); };
    video.addEventListener("play", play);
    video.addEventListener("playing", play);
    video.addEventListener("seeked", draw);
    video.addEventListener("loadeddata", () => { refresh().then(draw); });
    const onToggle = () => { if (on) { refresh().then(draw); play(); } };
    document.addEventListener("acs:overlay", onToggle);
    refresh().then(draw);
    const destroy = layer.destroy.bind(layer);
    layer.destroy = () => {
      alive = false;
      if (raf) cancelAnimationFrame(raf);
      document.removeEventListener("acs:overlay", onToggle);
      destroy();
    };
    return layer;
  }

  // The switch «Слой: люди и предметы». One per page; the choice is remembered in this browser.
  function toggle() {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn secondary sec-toggle";
    const draw = () => {
      btn.textContent = on ? "Слой: люди и предметы — вкл." : "Слой: люди и предметы — выкл.";
      btn.title = "Показать или скрыть рамки, номера и подписи (клавиша L)";
      btn.setAttribute("aria-pressed", on ? "true" : "false");
    };
    btn.addEventListener("click", () => setOn(!on));
    document.addEventListener("acs:overlay", draw);
    draw();
    return btn;
  }

  const CSS = `
.sec-layer{position:absolute;z-index:3;pointer-events:none;font:11px ui-monospace,monospace}
.sec-layer[hidden]{display:none}
.sec-zones{position:absolute;inset:0;width:100%;height:100%;overflow:visible}
.sec-zones polygon{fill:rgba(250,204,21,.07);stroke:#facc15;stroke-width:1.5px;vector-effect:non-scaling-stroke;stroke-dasharray:6 4}
.sec-zones polygon.area{fill:rgba(96,165,250,.06);stroke:#60a5fa}
.sec-zones polygon.hot{fill:rgba(248,113,113,.22);stroke:#f87171;stroke-dasharray:none}
.sec-items{position:absolute;inset:0}
.sec-box{position:absolute;box-sizing:border-box;border:2px solid #34d399;border-radius:3px;pointer-events:none;will-change:left,top,width,height}
.sec-box.can-label{pointer-events:auto;cursor:pointer}
.sec-box.thing{border-color:#fbbf24}
.sec-box.named{border-color:#60a5fa}
.sec-box.pin{border:2px dashed #c084fc}
.sec-box.away{border:2px dashed #f87171}
.sec-box.pin.away .sec-tag{background:#7f1d1d;color:#fef2f2}
.sec-box.found{border:2px dashed #fb923c;animation:sec-blink 1.2s ease-in-out infinite}
.sec-box.found .sec-tag{background:#9a3412;color:#fff7ed;font-weight:600}
@keyframes sec-blink{50%{border-color:rgba(251,146,60,.35)}}
.sec-sample{max-width:140px;max-height:90px;border-radius:5px;background:#020711;justify-self:start}
.sec-box:hover{box-shadow:0 0 0 2px rgba(255,255,255,.35)}
.sec-tag{position:absolute;left:-2px;bottom:100%;max-width:240px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;padding:1px 5px;border-radius:4px 4px 4px 0;background:#065f46;color:#ecfdf5}
.sec-box.low-tag .sec-tag{bottom:auto;top:0;border-radius:0 0 4px 0}
.sec-box.thing .sec-tag{background:#78350f;color:#fffbeb}
.sec-box.named .sec-tag{background:#1e3a8a;color:#eff6ff;font-weight:600}
.sec-box.pin .sec-tag{background:#581c87;color:#faf5ff}
.sec-chip{position:absolute;left:50%;bottom:calc(8px + var(--sec-free,0px));transform:translateX(-50%);white-space:nowrap;display:flex;gap:6px;align-items:center;padding:3px 6px;border-radius:7px;background:rgba(2,7,17,.72);border:1px solid rgba(148,163,184,.25);color:#dbeafe;pointer-events:auto}
.sec-layer.alarm .sec-chip{border-color:#f87171;color:#fecaca}
.sec-lag{display:inline-flex;align-items:center;gap:2px;color:#94a3b8}
.sec-lag button{font:inherit;width:18px;height:18px;line-height:14px;padding:0;color:#dbeafe;background:rgba(30,58,138,.5);border:1px solid rgba(148,163,184,.4);border-radius:4px;cursor:pointer}
.sec-lagv{min-width:42px;text-align:center}
.sec-mark{font:inherit;color:#e9d5ff;background:rgba(88,28,135,.55);border:1px solid rgba(192,132,252,.5);border-radius:5px;padding:1px 6px;cursor:pointer}
.sec-draw{position:absolute;inset:0 0 var(--sec-free,0) 0;cursor:crosshair;pointer-events:auto;background:rgba(2,7,17,.15)}
.sec-form{position:absolute;z-index:4;min-width:230px;max-width:300px;padding:8px 10px;border-radius:9px;background:rgba(2,7,17,.94);border:1px solid rgba(148,163,184,.35);color:#e2e8f0;pointer-events:auto;font:12px system-ui,sans-serif;display:grid;gap:6px;box-shadow:0 10px 28px rgba(0,0,0,.4)}
.sec-form[hidden]{display:none}
.sec-form input.sec-text{width:100%;box-sizing:border-box;padding:5px 7px;border-radius:6px;border:1px solid rgba(148,163,184,.4);background:#0b1626;color:#f1f5f9;font:13px system-ui,sans-serif}
.sec-kinds{display:flex;gap:12px}
.sec-actions{display:flex;gap:6px;flex-wrap:wrap}
.sec-actions button{font:12px system-ui,sans-serif;padding:3px 9px;border-radius:6px;border:1px solid rgba(148,163,184,.4);background:#13243b;color:#e2e8f0;cursor:pointer}
.sec-actions .sec-save{background:#1d4ed8;border-color:#1d4ed8}
.sec-muted{color:#94a3b8;font-size:11px}
.sec-err{color:#fca5a5;font-size:11px}
.sec-err:empty{display:none}
`;
  const style = document.createElement("style");
  style.textContent = CSS;
  document.head.appendChild(style);

  window.ACSOverlay = {attachLive, attachRecording, toggle, isOn: () => on, setOn, interp, lag, setLag};
})();

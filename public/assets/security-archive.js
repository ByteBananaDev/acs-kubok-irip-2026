"use strict";
// B389 · ACS «Безопасность / Архив камер».
// The page lives in ACS; every request goes to RD450X through the existing
// /security-ai/ route (ACS session + superadmin check at the edge proxy).
// Full recordings stay on the NVR, exported clips and the index on RD450X.
(function () {
  const BASE = "/security-ai/api";
  const REASON_CLASS = {no_recording: "gap", future: "future", auth_denied: "error", no_permission: "error",
    unsupported: "error", unreachable: "error", playback_failed: "error", clock_mismatch: "error"};
  const AUDIO = {signal: "звук есть", silent: "дорожка есть, тишина", no_track: "нет звуковой дорожки",
    disabled: "звук выключен в канале", unavailable: "недоступно", unknown: "не определено"};
  const STATUS = {recorded: ["ok", "запись есть"], partial: ["warn", "есть пробелы"], no_recording: ["err", "нет записи"],
    auth_denied: ["err", "NVR: 401"], no_permission: ["err", "нет прав NVR"], unsupported: ["err", "не поддерж."],
    unreachable: ["err", "NVR не отвечает"]};
  const $ = id => document.getElementById(id);
  const v = {tz: "Europe/Moscow", channels: [], channel: 11, day: null, interval: null, job: null, timer: null,
    episodes: null, episodeTimer: null};

  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"})[c]);
  const pad = n => String(n).padStart(2, "0");

  // B398: a time limit for every request (a preview is cut from the NVR at real time: up to 160 s).
  async function api(path, options = {}) {
    const ctl = new AbortController();
    const limit = options.timeout || (/\/preview\/meta/.test(path) ? 160_000 : 30_000);
    const timer = setTimeout(() => ctl.abort(), limit);
    let response;
    try {
      response = await fetch(BASE + path, {credentials: "same-origin", cache: "no-store", ...options, signal: ctl.signal,
        headers: {Accept: "application/json", ...(options.body ? {"Content-Type": "application/json"} : {})}});
    } catch (error) {
      throw new Error(error.name === "AbortError" ? "RD450X не ответил за " + Math.round(limit / 1000) + " с" : "Нет связи с RD450X");
    } finally {
      clearTimeout(timer);
    }
    if (response.status === 401) { location.href = "/login?next=" + encodeURIComponent(location.pathname); throw new Error("Нужен вход в ACS"); }
    if (response.status === 403) throw new Error("Раздел доступен только суперадминистраторам ACS");
    if (response.status === 502 || response.status === 504) {
      const body = await response.json().catch(() => null);
      throw new Error(body?.detail || "Сервер RD450X недоступен через ACS (HTTP " + response.status + ")");
    }
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.detail || "Ошибка HTTP " + response.status);
    return body;
  }

  function msg(text = "", kind = "err") {
    $("msg").innerHTML = text ? '<div class="msg ' + kind + '">' + esc(text) + "</div>" : "";
  }

  // Local wall time in the ACS display zone -> epoch ms.
  function instant(local) {
    const intended = Date.parse(local + "Z");
    const fmt = new Intl.DateTimeFormat("sv-SE", {timeZone: v.tz, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"});
    let at = intended;
    for (let i = 0; i < 2; i++) at += intended - Date.parse(fmt.format(new Date(at)).replace(" ", "T") + "Z");
    return at;
  }
  const clock = ms => new Intl.DateTimeFormat("ru-RU", {timeZone: v.tz, hour: "2-digit", minute: "2-digit", second: "2-digit"}).format(new Date(ms));
  const stamp = ms => ms ? new Intl.DateTimeFormat("ru-RU", {timeZone: v.tz, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit"}).format(new Date(ms)) : "—";
  const span = (a, b) => clock(a) + " – " + clock(b);
  const dur = ms => {
    const s = Math.round(ms / 1000);
    if (s >= 3600) return Math.floor(s / 3600) + " ч " + pad(Math.floor(s % 3600 / 60)) + " мин";
    if (s >= 60) return Math.floor(s / 60) + " мин" + (s % 60 ? " " + (s % 60) + " с" : "");
    return s + " с";
  };
  const today = () => new Intl.DateTimeFormat("sv-SE", {timeZone: v.tz, year: "numeric", month: "2-digit", day: "2-digit"}).format(new Date());
  const q = o => new URLSearchParams(o).toString();

  function form() {
    const f = $("form");
    return {channel: Number(f.channel.value), date: f.date.value, time: f.time.value.length === 5 ? f.time.value + ":00" : f.time.value,
      seconds: Number(f.seconds.value), exportSeconds: Number(f.exportSeconds.value), stream: f.stream.value};
  }

  function chosen(length) {
    const f = form();
    const start = instant(f.date + "T" + f.time);
    return [start, start + length * 1000];
  }

  // ---- status strip ----
  function cell(label, value, sub, dot) {
    return '<div class="arch-cell"><div class="arch-label"><span class="dot ' + (dot || "") + '"></span>' + esc(label) +
      '</div><div class="arch-value">' + esc(value) + '</div><div class="arch-sub">' + esc(sub || "") + "</div></div>";
  }

  async function loadStatus() {
    try {
      const s = await api("/archive/status");
      const c = s.clock;
      const zone = c ? "UTC" + (c.tz_offset_min >= 0 ? "+" : "−") + pad(Math.floor(Math.abs(c.tz_offset_min) / 60)) + ":" + pad(Math.abs(c.tz_offset_min) % 60) : "—";
      const disks = s.storage || [];
      const cap = disks.reduce((a, d) => a + (d.capacity_mb || 0), 0) / 1024 / 1024;
      const bad = disks.filter(d => d.status && d.status !== "ok").length;
      const q = s.queue || {};
      const mode = c ? (c.mode === "utc" ? "UTC" : "местное") + (String(c.mode_evidence).startsWith("archive:") && !String(c.mode_evidence).endsWith("inconclusive") ? " · проверено" : " · предположение") : "—";
      $("strip").innerHTML =
        cell("Видеорегистратор", s.clock_error ? "нет ответа" : "на связи", s.clock_error || (s.channels?.length || 0) + " каналов", s.clock_error ? "err" : "ok") +
        cell("Часы NVR", c ? (c.skew_ms >= 0 ? "+" : "") + (c.skew_ms / 1000).toFixed(1) + " с" : "—", zone + (c?.ntp ? " · " + c.ntp : ""), c ? (Math.abs(c.skew_ms) > 5000 ? "warn" : "ok") : "err") +
        cell("Время архива", mode, "как NVR подписывает файлы", c && !String(c.mode_evidence).startsWith("archive:") ? "warn" : "ok") +
        cell("Диски NVR", disks.length ? cap.toFixed(1) + " ТБ" : "—", s.storage_error || (disks.length + " диск(ов)" + (bad ? " · " + bad + " с ошибкой" : "")), s.storage_error || bad ? "warn" : "ok") +
        cell("Очередь выгрузки", String((q.queued || 0) + (q.running || 0) + (q.waiting || 0)), s.queue_age_ms ? "ждёт " + dur(s.queue_age_ms) : "пусто", (q.failed && !q.done) ? "warn" : "ok") +
        cell("Клипы", "RD450X", "исходники без перекодирования", "ok") + await nightCell();
    } catch (error) {
      $("strip").innerHTML = cell("Архив", "недоступен", error.message, "err");
    }
  }

  async function nightCell() {
    try {
      const a = await api("/analysis/status");
      const n = a.counts || {};
      const waiting = Object.entries(n).filter(([k]) => /:(queued|paused)$/.test(k)).reduce((s, [, x]) => s + x, 0);
      const running = (a.running || []).length;
      return cell("Ночной разбор", running ? "идёт" : a.deep_allowed ? "готов" : "ждёт",
        (a.deep_allowed ? a.deep_reason : a.deep_reason) + " · в очереди " + waiting, running ? "ok" : a.deep_allowed ? "ok" : "warn");
    } catch (error) {
      return cell("Ночной разбор", "нет данных", error.message, "err");
    }
  }

  async function moment() {
    const f = form();
    const [a, b] = chosen(f.seconds);
    const box = $("momentBox");
    box.innerHTML = '<div class="msg warn">Разбор ' + esc(span(a, b)) + " · CH" + pad(f.channel) + ": запущен вне очереди…</div>";
    const tasks = await api("/analysis/moment", {method: "POST", body: JSON.stringify({channel: f.channel, start: a, end: b,
      kinds: ["moment_probe"]})});
    for (let i = 0; i < 90; i++) {
      const states = await Promise.all(tasks.map(t => api("/analysis/tasks/" + t.id)));
      if (states.every(t => t.state === "done" || t.state === "failed")) {
        box.innerHTML = states.map(t => {
          if (t.state === "failed") return '<div class="msg err">' + esc(t.kind + ": " + (t.error?.text || "ошибка")) + "</div>";
          const c = t.result?.check || {};
          return '<div class="msg ok">Разбор готов · ' + esc((c.codec || "?") + " · " + (c.measured_fps ?? "?") + " кадр/с · " +
            (AUDIO[c.audio] || c.audio || "звук ?") + " · " + (c.got_s ?? "?") + " из " + (c.asked_s ?? "?") + " с") + "</div>";
        }).join("");
        return;
      }
      await new Promise(r => setTimeout(r, 1000));
    }
    box.innerHTML = '<div class="msg warn">Разбор ещё идёт — результат появится в журнале задач.</div>';
  }

  // ---- channels ----
  async function loadChannels() {
    const data = await api("/archive/channels");
    v.channels = data.channels;
    const select = $("channel");
    select.innerHTML = v.channels.map(c => '<option value="' + c.channel + '"' + (c.channel === v.channel ? " selected" : "") + ">" +
      esc(c.name + (c.label ? " · " + c.label : "")) + "</option>").join("");
    drawChannels();
  }

  function drawChannels() {
    $("channels").innerHTML = v.channels.map(c => {
      const st = c.state || {};
      const [dot, text] = STATUS[st.status] || ["", "не проверялся"];
      return '<button type="button" class="chan' + (c.channel === v.channel ? " active" : "") + '" data-channel="' + c.channel + '"><b><span class="dot ' + dot + '"></span>' +
        esc(c.name) + "</b><small>" + esc(c.label || "без названия") + "</small><small>" + esc(text) +
        (st.last_audio_ok ? " · звук" : "") + "</small></button>";
    }).join("");
  }

  // ---- coverage ----
  function bar(r, from, to, sel) {
    const w = to - from;
    const pct = x => ((Math.max(from, Math.min(to, x)) - from) / w * 100).toFixed(3) + "%";
    const len = (a, b) => ((Math.min(to, b) - Math.max(from, a)) / w * 100).toFixed(3) + "%";
    const parts = r.segments.map(s => '<span class="rec" style="left:' + pct(s.start) + ";width:" + len(s.start, s.end) + '" title="Запись ' + esc(span(s.start, s.end)) + '"></span>')
      .concat(r.gaps.map(g => '<span class="' + (REASON_CLASS[g.reason] || "gap") + '" style="left:' + pct(g.start) + ";width:" + len(g.start, g.end) + '" title="' + esc(g.text + " · " + span(g.start, g.end)) + '"></span>'))
      .concat(r.boundaries.map(b => '<span class="cut" style="left:' + pct(b) + '" title="Граница файлов ' + esc(clock(b)) + '"></span>'));
    if (sel) parts.push('<span class="sel" style="left:' + pct(sel[0]) + ";width:" + len(sel[0], Math.max(sel[1], sel[0] + w / 400)) + '"></span>');
    return '<div class="coverage" id="coverage" data-from="' + from + '" data-to="' + to + '" title="Нажмите, чтобы выбрать время">' + parts.join("") +
      '</div><div class="cov-axis">' + [0, 3, 6, 9, 12, 15, 18, 21, 24].map(h => '<i style="left:' + (h / 24 * 100) + '%">' + pad(h) + ":00</i>").join("") + "</div>";
  }

  async function loadDay() {
    const f = form();
    const from = instant(f.date + "T00:00:00");
    const to = instant(f.date + "T23:59:59") + 1000;
    $("dayTitle").textContent = "Покрытие записи · " + (v.channels.find(c => c.channel === f.channel)?.name || "") + " · " + f.date;
    $("day").innerHTML = '<p class="hint">Запрос к регистратору…</p>';
    v.day = await api("/archive/channels/" + f.channel + "/coverage?" + q({since: from, until: to, stream: f.stream}));
    v.day.from = from; v.day.to = to;
    await loadEpisodes(f.channel, from, to);
    drawDay();
  }

  // Episodes and their «на сервер» state; while something is still being saved, look again every 15 s.
  async function loadEpisodes(channel, from, to) {
    clearTimeout(v.episodeTimer);
    try {
      v.episodes = await api("/analysis/episodes?" + q({channel, since: from, until: to}));
    } catch (_) {
      v.episodes = null;   // older RD450X without episodes: the archive still works
    }
    const pending = (v.episodes?.saved || []).some(s => s.state !== "done" && s.state !== "failed") ||
      (v.episodes?.episodes || []).some(e => e.open);
    if (pending) {
      v.episodeTimer = setTimeout(async () => {
        if (!v.day || v.day.from !== from || form().channel !== channel) return;
        await loadEpisodes(channel, from, to);
        drawDay();
      }, 15_000);
    }
  }

  function drawDay() {
    if (!v.day) return;
    const f = form();
    const c = v.day.clock;
    $("day").innerHTML = bar(v.day, v.day.from, v.day.to, chosen(f.seconds)) + episodesBar(v.day.from, v.day.to);
    drawEpisodes();
    $("clockNote").textContent = "Записано " + Math.round(v.day.recorded_ratio * 100) + " % суток · трек " + v.day.track +
      (c ? " · часы NVR " + (c.skew_ms >= 0 ? "+" : "") + (c.skew_ms / 1000).toFixed(1) + " с" : "") +
      (v.day.truncated ? " · список отрезков усечён" : "") + " · проверено " + stamp(v.day.checked_at);
  }

  function kind(e) { return e.static ? "static" : e.label === "person" ? "person" : "vehicle"; }

  function episodesBar(from, to) {
    if (!v.episodes) return "";
    const w = to - from;
    const pct = x => ((Math.max(from, Math.min(to, x)) - from) / w * 100).toFixed(3) + "%";
    return '<div class="episodes-bar" id="episodesBar" data-from="' + from + '" data-to="' + to + '" title="Эпизоды YOLOX">' +
      v.episodes.episodes.map(e => '<span class="' + kind(e) + '" style="left:' + pct(e.start) + ";width:" +
        ((Math.min(to, e.end) - Math.max(from, e.start)) / w * 100).toFixed(3) + '%" data-episode="' + e.id + '" title="' +
        esc(e.label_ru + (e.static ? " (стоит на месте)" : " · до " + e.max_count) + " · " + span(e.start, e.end)) + '"></span>').join("") + "</div>";
  }

  function drawEpisodes() {
    const box = $("episodes");
    if (!v.episodes) { box.innerHTML = ""; return; }
    const [a, b] = chosen(form().seconds);
    const near = v.episodes.episodes.filter(e => e.end >= a - 600_000 && e.start <= b + 600_000);
    const saved = v.episodes.saved || [];
    const important = (v.episodes.important || []).length;
    const head = '<p class="hint" style="margin:14px 0 0">Эпизоды YOLOX рядом с интервалом (±10 мин) · ' +
      (important ? "важное этого канала сохраняется на сервер автоматически" : "автосохранение для этого канала выключено") + "</p>";
    if (!near.length) { box.innerHTML = head + '<p class="hint">Эпизодов нет.</p>'; return; }
    box.innerHTML = head + '<ul class="episodes">' + near.map(e => {
      const pieces = saved.filter(s => s.episode === e.id);
      const done = pieces.length && pieces.every(s => s.state === "done");
      const status = pieces.length ? (done ? '<span class="pill ok">НА СЕРВЕРЕ</span>' :
        pieces.some(s => s.state === "failed") ? '<span class="pill err">НЕ СОХРАНЕНО</span>' : '<span class="pill warn">СОХРАНЯЕТСЯ</span>') : "";
      return "<li>" + (e.frame ? '<img alt="" loading="lazy" src="' + BASE + "/analysis/episodes/" + e.id + '/frame">' : "") +
        '<div class="grow"><b>' + esc(e.label_ru + (e.static ? " · стоит на месте" : " · до " + e.max_count)) + "</b> " +
        esc(span(e.start, e.end) + " · " + dur(e.end - e.start)) + (e.open ? " · идёт сейчас" : "") +
        "<small>уверенность " + esc(Math.round(e.confidence * 100)) + " %</small></div>" + status +
        ' <button class="btn secondary" type="button" data-play-episode="' + e.id + '">Смотреть</button></li>';
    }).join("") + "</ul>";
  }

  function drawInterval(r, length) {
    const [a, b] = chosen(length);
    $("intervalTitle").textContent = "Интервал " + span(a, b);
    const warn = (r.warnings || []).map(w => '<li class="warn">' + esc(w.text) + "</li>");
    const gaps = r.gaps.filter(g => g.end > g.start).map(g => "<li><b>" + esc(span(g.start, g.end)) + "</b> · " + esc(dur(g.end - g.start)) +
      " · " + esc(g.text) + "<small>" + esc(g.start_iso + " – " + g.end_iso) + "</small></li>");
    $("interval").innerHTML = warn.length || gaps.length ? '<ul class="gaps">' + warn.concat(gaps).join("") + "</ul>" :
      '<div class="msg ok">Запись есть на всём интервале · ' + esc(dur(b - a)) + "</div>";
  }

  async function check(length) {
    const f = form();
    const [a, b] = chosen(length);
    v.interval = await api("/archive/channels/" + f.channel + "/coverage?" + q({since: a, until: b, stream: f.stream}));
    drawInterval(v.interval, length);
    drawDay();
    return v.interval;
  }

  // ---- play ----
  // B404: a copy that comes while the NVR plays it back arrives at exactly 1x speed, and every hiccup
  // on the way stopped the picture. Playback starts with a few seconds in hand and, when the reserve
  // runs out, waits for it to refill instead of stuttering frame by frame.
  function smoothPlayback(video, state, token) {
    const START_S = 3, REFILL_S = 4, LOW_S = 0.6;
    let held = true, lastEnd = 0, lastGrow = Date.now(), started = false;
    const ahead = () => {
      const b = video.buffered;
      for (let i = b.length - 1; i >= 0; i--) if (b.start(i) <= video.currentTime + 0.25) return b.end(i) - video.currentTime;
      return 0;
    };
    const end = () => (video.buffered.length ? video.buffered.end(video.buffered.length - 1) : 0);
    const show = text => { if (!state.isConnected) return; state.hidden = !text; if (text) { state.className = "cam-state"; state.textContent = text; } };
    const tick = () => {
      if (token !== v.playToken || !video.isConnected) { clearInterval(timer); return; }
      if (video.error) { clearInterval(timer); return; }
      const e = end();
      if (e > lastEnd + 0.01) { lastEnd = e; lastGrow = Date.now(); }
      const finished = Date.now() - lastGrow > 2500 && e > 0;      // nothing new: the whole copy is here
      const reserve = ahead();
      if (held) {
        if (reserve >= (started ? REFILL_S : START_S) || finished || video.readyState >= 4 && Number.isFinite(video.duration) && e >= video.duration - 0.2) {
          held = false;
          started = true;
          show("");
          video.play().catch(() => {});
        } else if (video.readyState >= 2) {
          show((started ? "Подгрузка записи… " : "Запуск… ") + Math.max(0, reserve).toFixed(1) + " из " + (started ? REFILL_S : START_S) + " с");
        }
      } else if (!video.paused && !finished && reserve < LOW_S && video.currentTime + LOW_S < (Number.isFinite(video.duration) ? video.duration : Infinity)) {
        held = true;
        video.pause();
      }
    };
    video.addEventListener("play", () => { if (held && started) held = false; });
    const timer = setInterval(tick, 250);
  }

  async function play() {
    if (v.layer) { v.layer.destroy(); v.layer = null; }
    const f = form();
    const r = await check(f.seconds);
    const box = $("player");
    const name = (v.channels.find(c => c.channel === f.channel) || {});
    const [a, b] = chosen(f.seconds);
    const head = '<div class="cam-head"><div class="cam-title"><span class="dot ok"></span>' + esc(name.name + (name.label ? " · " + name.label : "") + " · " + span(a, b)) +
      '</div><span class="pill">ПРЕДПРОСМОТР</span></div>';
    box.hidden = false;
    if (!r.segments.length) {
      box.innerHTML = head + '<div class="cam-view"><div class="cam-state err">Воспроизводить нечего: ' + esc(r.gaps[0]?.text || "записи нет") + "</div></div>";
      return;
    }
    // B404: the video plays while it is being made. The last hour comes from the RD450X buffer at
    // once; older moments play as the NVR gives them (real time) instead of after the whole copy.
    const params = q({start: a, end: b, stream: f.stream});
    const url = BASE + "/archive/channels/" + f.channel + "/preview/stream?" + params;
    box.innerHTML = head + '<div class="cam-view"><video controls playsinline preload="auto"></video>' +
      '<div class="cam-state" id="playState" style="position:absolute;left:0;right:0;top:50%;transform:translateY(-50%);pointer-events:none">Запуск воспроизведения…</div></div><div class="cam-foot" id="playFoot">' +
      "<span>исходник: проверка…</span><span>браузерная копия H.264/AAC, исходник не изменён</span></div>";
    const video = box.querySelector("video");
    const state = $("playState");
    const token = v.playToken = (v.playToken || 0) + 1;
    const slow = setTimeout(() => {
      if (state.isConnected && !state.hidden) state.textContent = "Регистратор отдаёт запись в реальном времени — видео пойдёт через несколько секунд…";
    }, 4000);
    video.addEventListener("loadeddata", () => { clearTimeout(slow); state.hidden = true; }, {once: true});
    video.addEventListener("error", async () => {
      clearTimeout(slow);
      if (token !== v.playToken) return;
      let text = "Видео не воспроизводится";
      try { await api("/archive/channels/" + f.channel + "/preview/meta?" + params, {}); text += " — повторите «Смотреть»"; }
      catch (error) { text = error.message; }
      state.hidden = false;
      state.className = "cam-state err";
      state.textContent = text;
    }, {once: true});
    video.src = url;
    smoothPlayback(video, state, token);
    // B397: boxes, track numbers and labels of the moment being played (the live watch keeps them 26 h)
    if (window.ACSOverlay) {
      v.layer = ACSOverlay.attachRecording(video.parentElement, video, f.channel, a);
      box.querySelector(".cam-head").appendChild(ACSOverlay.toggle());
    }
    // The facts of the original arrive when its copy is complete (for a fresh NVR copy: at the end of the playback).
    const showMeta = async () => {
      let meta;
      try { meta = await api("/archive/channels/" + f.channel + "/preview/meta?" + params, {}); }
      catch (error) { if (token === v.playToken) $("playFoot").innerHTML = "<span>" + esc(error.message) + "</span>"; return; }
      if (token !== v.playToken) return;
      const c = meta.check;
      const source = meta.source === "buffer" ? "буфер RD450X" : "регистратор";
      $("playFoot").outerHTML = '<div class="cam-foot"><span>' + esc(source) + "</span><span>исходник " + esc(c.codec || "?") + "</span><span>" +
        esc((c.measured_fps ?? "?") + " кадр/с") + "</span><span>" + esc(AUDIO[c.audio] || c.audio) + "</span><span>" + esc(c.got_s + " из " + c.asked_s + " с") +
        "</span><span>SHA-256 " + esc(meta.sha256.slice(0, 16)) + "…</span><span>браузерная копия H.264/AAC, исходник не изменён</span></div>" +
        (c.duration_ok ? "" : '<div class="msg warn" style="margin:10px 12px">Регистратор отдал меньше запрошенного — проверьте пробелы на шкале.</div>');
      // the exact time of the first frame (buffer copies): the boxes sit on the people
      if (window.ACSOverlay && v.layer && meta.media_start_exact && meta.media_start_ms !== a) {
        v.layer.destroy();
        v.layer = ACSOverlay.attachRecording(video.parentElement, video, f.channel, meta.media_start_ms);
      }
    };
    video.addEventListener("loadeddata", () => setTimeout(showMeta, 300), {once: true});
    refreshChannels();
  }

  // ---- export ----
  async function exportOriginal() {
    const f = form();
    const r = await check(f.exportSeconds);
    if (!r.segments.length) { $("exportBox").innerHTML = '<div class="msg err">Выгружать нечего: ' + esc(r.gaps[0]?.text || "записи нет") + "</div>"; return; }
    const [a, b] = chosen(f.exportSeconds);
    v.job = await api("/archive/channels/" + f.channel + "/export", {method: "POST", body: JSON.stringify({start: a, end: b, stream: f.stream})});
    showJob();
  }

  function showJob() {
    const j = v.job;
    if (!j) return;
    const names = {queued: "в очереди", running: j.error?.phase === "preview" ? "исходник готов, делается копия для браузера" : "копирование записи", waiting: "ждёт: регистратор занят",
      done: "готово", failed: "ошибка"};
    const short = j.state === "done" && !j.result.check.duration_ok;
    let html = '<div class="msg ' + (j.state === "failed" ? "err" : j.state === "done" && !short ? "ok" : "warn") + '">Выгрузка ' +
      esc(span(j.params.start, j.params.end)) + " · CH" + pad(j.params.channel) + ": " + esc(names[j.state] || j.state);
    if (j.state === "done") {
      const c = j.result.check;
      html += " · " + esc((c.codec || "?") + " · " + (AUDIO[c.audio] || c.audio) + " · " + c.got_s + " из " + c.asked_s + " с") +
        (c.duration_ok ? "" : " · короче запрошенного") + ' <a href="' + BASE + "/archive/clips/" + j.result.clip + '/original" download>скачать исходник</a>';
    } else if (j.state === "failed") html += " · " + esc(j.error?.text || "");
    else if (j.state === "waiting" && j.error?.retry_at) html += " · повтор в " + esc(stamp(j.error.retry_at)) +
      " (попытка " + esc(j.error.attempt) + ")";
    $("exportBox").innerHTML = html + "</div>";
    clearTimeout(v.timer);
    if (j.state === "queued" || j.state === "running" || j.state === "waiting") {
      v.timer = setTimeout(async () => {
        try { v.job = await api("/archive/jobs/" + j.id); } catch (_) { return; }
        showJob();
        if (v.job.state === "done") { loadClips(); loadStatus(); }
      }, 2000);
    }
  }

  async function loadClips() {
    try {
      const clips = await api("/archive/clips");
      $("clips").innerHTML = clips.length ? '<table class="std"><thead><tr><th>Камера</th><th>Начало</th><th>Длит.</th><th>Исходник</th><th>Звук</th><th>SHA-256</th><th>Кто</th><th></th></tr></thead><tbody>' +
        clips.map(c => "<tr><td class=\"mono\">CH" + pad(c.channel) + "</td><td>" + esc(stamp(c.start)) + "</td><td>" + esc(dur(c.end - c.start)) + "</td><td>" +
          esc(c.check?.codec || "?") + "</td><td>" + esc(AUDIO[c.check?.audio] || "?") + '</td><td class="mono">' + esc(c.sha256.slice(0, 12)) + "…</td><td>" + esc(c.actor) + "</td><td>" +
          (c.present ? '<a class="btn secondary" href="' + BASE + "/archive/clips/" + c.id + '/original" download>.mkv</a> ' +
            (c.preview ? '<a class="btn secondary" href="' + BASE + "/archive/clips/" + c.id + '/preview" target="_blank" rel="noopener">смотреть</a>'
              : '<button class="btn secondary" data-clip-preview="' + esc(c.id) + '">копия для браузера</button>') :
            '<span class="pill err">ФАЙЛ ОТСУТСТВУЕТ</span>') + "</td></tr>").join("") + "</tbody></table>" :
        '<p class="hint">Выгруженных клипов пока нет.</p>';
      // B404: a clip without a browser copy gets one in the background; the table refreshes when it is there
      $("clips").querySelectorAll("[data-clip-preview]").forEach(button => button.addEventListener("click", async () => {
        button.disabled = true;
        try { await api("/archive/clips/" + button.dataset.clipPreview + "/preview", {}); }
        catch (error) { button.textContent = error.message.split(".")[0]; }
        clearTimeout(v.clipsTimer);
        v.clipsTimer = setTimeout(loadClips, 30000);
      }));
    } catch (error) {
      $("clips").innerHTML = '<div class="msg err">' + esc(error.message) + "</div>";
    }
  }

  async function refreshChannels() {
    try { v.channels = (await api("/archive/channels")).channels; drawChannels(); } catch (_) { /* keep previous */ }
  }

  // ---- events ----
  async function run(action) {
    const buttons = document.querySelectorAll("[data-act]");
    if (!$("form").reportValidity()) return;
    buttons.forEach(b => { b.disabled = true; });
    msg();
    try {
      v.channel = form().channel;
      if (action === "check") await check(form().seconds);
      else if (action === "play") await play();
      else if (action === "moment") await moment();
      else await exportOriginal();
      drawChannels();
    } catch (error) {
      msg(error.message);
    } finally {
      buttons.forEach(b => { b.disabled = false; });
    }
  }

  document.addEventListener("click", event => {
    const act = event.target.closest("[data-act]");
    if (act) { run(act.dataset.act); return; }
    const chan = event.target.closest("[data-channel]");
    if (chan) {
      v.channel = Number(chan.dataset.channel);
      $("channel").value = String(v.channel);
      drawChannels();
      loadDay().catch(e => msg(e.message));
      return;
    }
    const playEpisode = event.target.closest("[data-play-episode]");
    const episodeMark = event.target.closest("[data-episode]");
    const episodeId = playEpisode?.dataset.playEpisode || episodeMark?.dataset.episode;
    if (episodeId && v.episodes) {
      const e = v.episodes.episodes.find(x => x.id === episodeId);
      if (e) {
        $("time").value = new Intl.DateTimeFormat("sv-SE", {timeZone: v.tz, hour: "2-digit", minute: "2-digit", second: "2-digit",
          hourCycle: "h23"}).format(new Date(Math.max(e.start - 5000, v.day?.from || e.start)));
        drawDay();
        if (playEpisode) run("play");
      }
      return;
    }
    const cov = event.target.closest("#coverage");
    if (cov) {
      const box = cov.getBoundingClientRect();
      const at = Number(cov.dataset.from) + (event.clientX - box.left) / box.width * (Number(cov.dataset.to) - Number(cov.dataset.from));
      $("time").value = new Intl.DateTimeFormat("sv-SE", {timeZone: v.tz, hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"}).format(new Date(at));
      drawDay();
    }
  });
  $("form").addEventListener("submit", event => event.preventDefault());
  ["channel", "date", "stream"].forEach(id => $(id).addEventListener("change", () => {
    v.channel = form().channel; drawChannels(); loadDay().catch(e => msg(e.message));
  }));
  ["time", "seconds"].forEach(id => $(id).addEventListener("change", drawDay));


  // ---------------------------------------------------------------- B395 «Разбор интервала»
  const r = {runs: [], open: null, timer: null, statusTimer: null};
  const nvrClock = (ms, skew) => clock(ms + (skew || 0));

  function reviewMsg(text = "", kind = "err") {
    $("reviewMsg").innerHTML = text ? '<div class="msg ' + kind + '">' + esc(text) + "</div>" : "";
  }

  async function reviewStatus() {
    clearTimeout(r.statusTimer);
    try {
      const s = await api("/review/status");
      const b = s.buffer;
      const buf = b && b.age_s < 60
        ? "буфер " + (b.bytes / 1e9).toFixed(1) + " ГБ" + (b.oldest ? " с " + clock(b.oldest * 1000) : "")
        : "буфер не работает";
      const worker = s.worker_seen_s != null && s.worker_seen_s < 60 ? "служба разбора на связи" : "служба разбора не отвечает";
      $("reviewStatus").textContent = buf + " · " + worker;
    } catch (e) {
      $("reviewStatus").textContent = e.message;
    }
    r.statusTimer = setTimeout(reviewStatus, 30_000);
  }

  function runLine(x) {
    const share = x.share != null && x.state === "running" ? " · " + Math.round(x.share * 100) + " %" : "";
    const state = {queued: "в очереди", running: "идёт", done: "готово", failed: "ошибка"}[x.state] || x.state;
    const b = x.brief;
    const what = b ? "людей до " + Math.max(0, ...Object.values(b.peak || {0: 0})) + " · событий " + b.events +
      " · фраз " + b.lines + " · голосов " + b.speakers : esc(x.progress || "");
    return '<tr' + (r.open === x.id ? ' class="sel"' : "") + '><td class="mono">' + esc(nvrClock(x.start, x.skew_ms)) + "–" +
      esc(nvrClock(x.end, x.skew_ms)) + '</td><td>' + x.channels.map(c => "CH" + pad(c)).join(", ") + "</td><td>" +
      '<span class="pill ' + (x.state === "done" ? "ok" : x.state === "failed" ? "err" : "warn") + '">' + esc(state) + "</span>" +
      esc(share) + "</td><td>" + (x.state === "failed" ? esc(x.error || "") : what) + '</td><td><button class="btn secondary" ' +
      'data-review="' + esc(x.id) + '" type="button">открыть</button></td></tr>';
  }

  async function reviewRuns() {
    clearTimeout(r.timer);
    try {
      r.runs = await api("/review/runs?limit=10");
    } catch (e) {
      $("reviewRuns").innerHTML = '<p class="hint">' + esc(e.message) + "</p>";
      return;
    }
    $("reviewRuns").innerHTML = r.runs.length
      ? '<table class="std"><thead><tr><th>Интервал (часы регистратора)</th><th>Камеры</th><th>Состояние</th>' +
        "<th>Итог</th><th></th></tr></thead><tbody>" + r.runs.map(runLine).join("") + "</tbody></table>"
      : '<p class="hint">Разборов ещё не было.</p>';
    const busy = r.runs.some(x => x.state === "queued" || x.state === "running");
    if (busy) r.timer = setTimeout(async () => {
      await reviewRuns();
      if (r.open && r.runs.find(x => x.id === r.open && x.state === "done")) openReview(r.open);
    }, 10_000);
  }

  function chart(p, run) {
    const tens = Object.entries(p.tens || {}).map(([k, n]) => [Number(k) * 1000, n]);
    if (!tens.length) return "";
    const w = 600, h = 70, max = Math.max(1, ...tens.map(x => x[1]));
    const x = t => ((t - run.start) / (run.end - run.start) * w).toFixed(1);
    const y = n => (h - 4 - n / max * (h - 12)).toFixed(1);
    const line = tens.map(([t, n]) => x(t) + "," + y(n)).join(" ");
    const marks = (p.events || []).map(e => '<line x1="' + x(e.t * 1000) + '" x2="' + x(e.t * 1000) + '" y1="0" y2="' + h +
      '" class="' + (e.kind === "in" ? "ev-in" : "ev-out") + '"/>').join("");
    return '<svg class="people-chart" viewBox="0 0 ' + w + " " + h + '" preserveAspectRatio="none" aria-label="Людей в кадре">' +
      marks + '<polyline points="' + line + '" fill="none"/><text x="2" y="10">' + max + "</text></svg>";
  }

  function drawReview(run) {
    const res = run.result || {};
    const skew = run.skew_ms;
    const t = ms => '<span class="mono" title="реальное время ' + esc(clock(ms)) + '">' + esc(nvrClock(ms, skew)) + "</span>";
    let html = "<h3>" + esc(nvrClock(run.start, skew)) + "–" + esc(nvrClock(run.end, skew)) + " · " +
      run.channels.map(c => "CH" + pad(c)).join(", ") + '</h3><p class="hint">Время — по часам регистратора' +
      (skew ? " (" + (skew > 0 ? "+" : "") + Math.round(skew / 1000) + " с к реальному; реальное — во всплывающей подсказке)" : "") +
      " · источник: " + esc((res.sources || []).map(s => s === "buffer" ? "буфер RD450X" : "регистратор").join(", ") || "—") +
      (res.seconds ? " · разобрано за " + esc(dur(res.seconds * 1000)) : "") + "</p>";
    if (res.summary) html += '<div class="review-summary">' + esc(res.summary) + "</div>";
    for (const note of res.notes || []) html += '<p class="hint">' + esc(note) + "</p>";
    if (res.zone) {
      const z = res.zone;
      html += '<div class="review-cam"><b>Зона «' + esc(z.name) + "» · CH" + pad(z.channel) + "</b> · " + (z.stays.length
        ? "подходили " + z.stays.length + " раз, до " + z.peak + " чел.:<ul class=\"review-events\">" + z.stays.map(s => "<li>" + t(s.start * 1000) +
          " – " + t(s.end * 1000) + " (" + esc(dur((s.end - s.start) * 1000)) + ") " +
          '<button class="btn secondary" type="button" data-review-play="' + z.channel + ":" + (s.start * 1000) + '">▶</button></li>').join("") + "</ul>"
        : "никто не подходил") + "</div>";
    }
    for (const [ch, p] of Object.entries(res.people || {})) {
      const ev = (p.events || []).map(e => "<li>" + t(e.t * 1000) + " " + (e.kind === "in" ? "вошли" : "вышли") + " " + e.n +
        " (" + e.from + "→" + e.to + ") " + '<button class="btn secondary" type="button" data-review-play="' + ch + ":" +
        (e.t * 1000) + '">▶</button></li>').join("");
      html += '<div class="review-cam"><b>CH' + pad(ch) + "</b> · людей до " + p.peak +
        (p.first != null ? " · первый " + t(p.first * 1000) + " · последний " + t(p.last * 1000) : " · людей не было") +
        (p.statics ? " · неподвижных фигур не считаю: " + p.statics : "") + chart(p, run) +
        (ev ? '<ul class="review-events">' + ev + "</ul>" : '<p class="hint">Заметных входов и выходов нет.</p>') + "</div>";
    }
    const lines = res.transcript || [];
    if (lines.length) {
      html += "<h3>Расшифровка · голосов " + res.speakers + ' <span class="hint">(номера условные, имён система не знает)</span></h3>' +
        '<div class="review-lines">' + lines.map(l => '<div class="review-line">' + t(l.start) +
        ' <span class="pill voice">Г' + l.speaker + '</span> <span class="hint">CH' + pad(l.channel) + "</span> " + esc(l.text) +
        ' <button class="btn secondary" type="button" data-review-play="' + l.channel + ":" + l.start + '">▶</button></div>').join("") +
        "</div>";
    }
    $("reviewResult").innerHTML = html;
  }

  async function openReview(id) {
    r.open = id;
    try {
      const run = await api("/review/runs/" + encodeURIComponent(id));
      if (run.state === "done") drawReview(run);
      else $("reviewResult").innerHTML = '<p class="hint">' + esc(run.state === "failed" ? "Ошибка: " + (run.error || "") :
        "Идёт разбор: " + (run.progress || "") + (run.share != null ? " · " + Math.round(run.share * 100) + " %" : "")) + "</p>";
    } catch (e) {
      reviewMsg(e.message);
    }
    reviewRuns();
  }

  async function createReview() {
    reviewMsg();
    if (!$("form").reportValidity() || !$("reviewForm").reportValidity()) return;
    const f = form();
    const channels = [...new Set($("reviewCams").value.split(/[ ,]+/).filter(Boolean).map(Number))];
    let start = instant(f.date + "T" + f.time);
    if ($("reviewClock").value === "nvr") start -= v.day?.clock?.skew_ms || 0;
    const end = start + Number($("reviewMinutes").value) * 60_000;
    $("reviewRun").disabled = true;
    try {
      const zone_id = $("reviewZone").value || undefined;
      const run = await api("/review/runs", {method: "POST", body: JSON.stringify({channels, start, end, zone_id})});
      reviewMsg("Разбор поставлен: " + run.channels.map(c => "CH" + pad(c)).join(", ") + ". Ход и результат — ниже.", "ok");
      await openReview(run.id);
    } catch (e) {
      reviewMsg(e.message);
    } finally {
      $("reviewRun").disabled = false;
    }
  }

  $("reviewRun").addEventListener("click", createReview);
  $("reviewForm").addEventListener("submit", event => { event.preventDefault(); createReview(); });
  $("reviewCard").addEventListener("click", event => {
    const open = event.target.closest("[data-review]");
    if (open) return openReview(open.dataset.review);
    const play = event.target.closest("[data-review-play]");
    if (play) {
      const [ch, ms] = play.dataset.reviewPlay.split(":").map(Number);
      const at = Math.max(0, ms - 3000);
      $("channel").value = String(ch);
      v.channel = ch;
      $("date").value = new Intl.DateTimeFormat("sv-SE", {timeZone: v.tz, year: "numeric", month: "2-digit", day: "2-digit"}).format(new Date(at));
      $("time").value = new Intl.DateTimeFormat("sv-SE", {timeZone: v.tz, hour: "2-digit", minute: "2-digit", second: "2-digit",
        hourCycle: "h23"}).format(new Date(at));
      $("player").scrollIntoView({behavior: "smooth", block: "center"});
      loadDay().then(() => run("play")).catch(e => msg(e.message));
    }
  });


  // ---------------------------------------------------------------- B396 «Поток · все камеры»
  const L = {feed: null, timer: null, zones: [], draft: null, editing: null, drag: null};
  const dayBounds = () => {
    const from = instant(form().date + "T00:00:00");
    return [from, from + 86_400_000];
  };
  const mark = (text, q) => {
    if (!q) return esc(text);
    const i = text.toLowerCase().indexOf(q.toLowerCase());
    return i < 0 ? esc(text) : esc(text.slice(0, i)) + "<mark>" + esc(text.slice(i, i + q.length)) + "</mark>" + esc(text.slice(i + q.length));
  };
  const playBtn = (ch, ms) => '<button class="btn secondary mini" type="button" data-live-play="' + ch + ":" + Math.round(ms) + '">▶</button>';

  async function liveStatus() {
    try {
      const s = await api("/live/status");
      const b = s.review?.buffer;
      const parts = [];
      parts.push(s.last_ingest_s != null && s.last_ingest_s < 120 ? "разбор потока идёт" : "разбор потока молчит");
      parts.push(b && b.age_s < 60 ? "буфер " + (b.bytes / 1e9).toFixed(1) + " ГБ" : "буфер не работает");
      parts.push("тревог за сутки: " + s.alerts_24h);
      // B399: say what to do, not only that it is off
      const worker = s.review?.worker_seen_s;
      let todo = "";
      const ingestOk = s.last_ingest_s != null && s.last_ingest_s < 120;
      if (!ingestOk && !b && (worker == null || worker > 300)) {
        todo = "На RD450X разбор потока не установлен или не запущен. Один раз на RD450X: " +
          "cd /opt/acs-node/camera-current && sudo python3 -m acs.addons.install_review — затем " +
          "sudo python3 -m acs.addons.diag_live покажет, что работает.";
      } else if (!b || b.age_s >= 60) {
        todo = "Буфер на RD450X остановлен: sudo systemctl status acs-node-buffer; проверка — sudo python3 -m acs.addons.diag_live.";
      } else if (!ingestOk) {
        todo = "Буфер пишет, но разбор молчит: sudo systemctl status acs-node-review; проверка — sudo python3 -m acs.addons.diag_live.";
      }
      $("liveStatus").innerHTML = esc(parts.join(" · ")) + (todo ? '<div class="hint mono live-todo">' + esc(todo) + "</div>" : "");
    } catch (e) {
      $("liveStatus").textContent = e.message;
    }
  }

  async function loadLive() {
    clearTimeout(L.timer);
    const [from, to] = dayBounds();
    const q = $("liveSearch").value.trim();
    try {
      L.feed = await api("/live/feed?" + q_({since: from, until: to, ...(q ? {q} : {})}));
    } catch (e) {
      $("liveAlerts").innerHTML = '<p class="hint">' + esc(e.message) + "</p>";
      return;
    }
    drawLive(from, to, q);
    liveStatus();
    if (form().date === today()) L.timer = setTimeout(loadLive, 30_000);
  }
  const q_ = o => new URLSearchParams(o).toString();

  function drawLive(from, to, q) {
    const f = L.feed;
    const alertsOnly = $("liveAlertsOnly").checked;
    $("liveAlerts").innerHTML = f.alerts.length ? f.alerts.slice().reverse().map(a =>
      '<div class="live-alert">' + (a.frame ? '<img alt="" loading="lazy" src="' + BASE + "/live/frames/" + encodeURIComponent(a.frame) + '"/>' : "") +
      '<div class="grow"><b>CH' + pad(a.channel) + " · «" + esc(a.zone_name || "зона") + "»</b> — человек с " + esc(clock(a.t * 1000)) +
      (a.end ? " по " + esc(clock(a.end * 1000)) + " (" + esc(dur((a.end - a.t) * 1000)) + ")" : "") +
      (a.open ? ' <span class="pill err">СЕЙЧАС</span>' : "") + "</div>" + playBtn(a.channel, a.t * 1000) + "</div>").join("")
      : '<p class="hint">Тревог зон за этот день нет.</p>';
    if (alertsOnly) {
      $("liveCams").innerHTML = $("liveSummaries").innerHTML = $("liveLines").innerHTML = "";
      return;
    }
    const byCam = {};
    for (const m of f.minutes) (byCam[m.channel] ||= []).push(m);
    const x = t => ((t * 1000 - from) / (to - from)).toFixed(5);
    $("liveCams").innerHTML = Object.keys(byCam).sort((a, b) => a - b).map(ch => {
      const rows = byCam[ch];
      const max = Math.max(1, ...rows.map(r => r.peak));
      const line = rows.map(r => x(r.minute) + "," + (1 - r.peak / max * 0.9).toFixed(3)).join(" ");
      const ev = f.events.filter(e => String(e.channel) === ch).map(e => '<line class="' + (e.kind === "zone" ? "zone" : e.kind) +
        '" x1="' + x(e.t) + '" x2="' + x(e.t) + '" y1="0" y2="1"/>').join("");
      return '<div class="cam-row"><b>CH' + pad(ch) + '</b><svg viewBox="0 0 1 1" preserveAspectRatio="none" data-live-chart="' + ch + '">' +
        ev + '<polyline points="' + line + '"/></svg></div>';
    }).join("") || '<p class="hint">За этот день разбора потока нет.</p>';
    $("liveSummaries").innerHTML = '<div class="live-list">' + (f.summaries.slice().reverse().map(s =>
      '<div class="live-sum"><b>' + esc(clock(s.start)) + "–" + esc(clock(s.end)) + "</b>\n" + esc(s.text) + "</div>").join("") ||
      '<p class="hint">Сводок нет: было тихо или разбор не работал.</p>') + "</div>";
    const lines = f.lines.slice(-400).reverse();
    $("liveLines").innerHTML = '<div class="live-list">' + (lines.map(l => '<div class="review-line"><span class="mono">' +
      esc(clock(l.start)) + '</span> <span class="pill voice">Г' + l.speaker + '</span> <span class="hint">CH' + pad(l.channel) +
      "</span> " + mark(l.text, q) + " " + playBtn(l.channel, l.start) + "</div>").join("") ||
      '<p class="hint">' + (q ? "Ничего не найдено." : "Речи нет.") + "</p>") + "</div>";
  }

  // ---- zones
  async function loadZones() {
    try {
      L.zones = await api("/live/zones");
    } catch (e) {
      $("zoneList").innerHTML = '<p class="hint">' + esc(e.message) + "</p>";
      return;
    }
    $("reviewZone").innerHTML = '<option value="">весь кадр</option>' + L.zones.map(z =>
      '<option value="' + esc(z.id) + '">CH' + pad(z.channel) + " · " + esc(z.name) + "</option>").join("");
    $("zoneList").innerHTML = L.zones.length ? '<table class="std"><tbody>' + L.zones.map(z => "<tr><td>CH" + pad(z.channel) +
      "</td><td>" + esc(z.name) + "</td><td>" + (z.kind === "watch" ? "тревога, дольше " + z.dwell_s + " с" : "для проверки") +
      '</td><td><button class="btn secondary mini" type="button" data-zone-edit="' + esc(z.id) + '">изменить</button> ' +
      '<button class="btn secondary mini" type="button" data-zone-delete="' + esc(z.id) + '">удалить</button></td></tr>').join("") +
      "</tbody></table>" : '<p class="hint">Зон пока нет.</p>';
    drawZones();
  }

  function zoneCam() { return Number($("zoneCam").value || 12); }

  function drawZones() {
    const ch = zoneCam();
    const poly = pts => pts.map(p => p[0] + "," + p[1]).join(" ");
    $("zoneSvg").innerHTML = L.zones.filter(z => z.channel === ch && z.id !== L.editing).map(z =>
      '<polygon points="' + poly(z.polygon) + '"><title>' + esc(z.name) + "</title></polygon>").join("") +
      (L.draft ? '<polygon class="draft" points="' + poly(L.draft) + '"/>' : "");
  }

  function loadZoneImage() {
    $("zoneImg").src = BASE + "/live/snapshot/" + zoneCam() + "?t=" + Date.now();
    drawZones();
  }

  function zonePoint(event) {
    const box = $("zoneSvg").getBoundingClientRect();
    return [Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)), Math.min(1, Math.max(0, (event.clientY - box.top) / box.height))];
  }

  function zoneMsg(text = "", kind = "err") {
    $("zoneMsg").innerHTML = text ? '<div class="msg ' + kind + '">' + esc(text) + "</div>" : "";
  }

  async function saveZone() {
    zoneMsg();
    if (!L.draft) return zoneMsg("Сначала обведите зону на кадре");
    const body = {channel: zoneCam(), name: $("zoneName").value.trim(), kind: $("zoneKind").value,
      dwell_s: Number($("zoneDwell").value), polygon: L.draft.map(p => p.map(v => Number(v.toFixed(4))))};
    try {
      const z = await api("/live/zones/" + (L.editing || "new"), {method: "PUT", body: JSON.stringify(body)});
      zoneMsg("Зона «" + z.name + "» сохранена. Разбор потока подхватит её в течение минуты.", "ok");
      L.draft = null; L.editing = null;
      await loadZones();
    } catch (e) {
      zoneMsg(e.message);
    }
  }

  $("zoneStage").addEventListener("pointerdown", event => {
    L.drag = zonePoint(event);
    L.draft = [L.drag, L.drag, L.drag, L.drag];
    $("zoneStage").setPointerCapture(event.pointerId);
    drawZones();
  });
  $("zoneStage").addEventListener("pointermove", event => {
    if (!L.drag) return;
    const [a, b] = [L.drag, zonePoint(event)];
    L.draft = [[a[0], a[1]], [b[0], a[1]], [b[0], b[1]], [a[0], b[1]]];
    drawZones();
  });
  $("zoneStage").addEventListener("pointerup", () => {
    L.drag = null;
    if (L.draft && Math.abs(L.draft[2][0] - L.draft[0][0]) < 0.01) L.draft = null;
    drawZones();
  });
  $("zoneCam").addEventListener("change", () => { L.draft = null; L.editing = null; loadZoneImage(); });
  $("zoneSave").addEventListener("click", saveZone);
  $("zoneReset").addEventListener("click", () => { L.draft = null; L.editing = null; zoneMsg(); drawZones(); });
  $("zonesBox").addEventListener("toggle", () => { if ($("zonesBox").open) loadZoneImage(); });
  $("liveSearch").addEventListener("change", loadLive);
  $("liveAlertsOnly").addEventListener("change", () => L.feed && drawLive(...dayBounds(), $("liveSearch").value.trim()));
  $("date").addEventListener("change", loadLive);
  // ---- B397: labelled things and the search by labels ----
  const FOUND = {place: ["ok", "на месте"], moved: ["warn", "в другом месте"], unseen: ["warn", "не видно"], missing: ["err", "пропал"]};
  const timeOf = s => s ? new Intl.DateTimeFormat("ru-RU", {timeZone: v.tz, day: "2-digit", month: "2-digit", hour: "2-digit",
    minute: "2-digit", second: "2-digit"}).format(new Date(s * 1000)) : "—";

  async function loadLabels() {
    clearTimeout(L.labelsTimer);
    if (!$("labelsBox").open) return;
    let list;
    try {
      list = await api("/live/labels");
    } catch (e) {
      $("labelList").innerHTML = '<p class="hint">' + esc(e.message) + "</p>";
      return;
    }
    const things = list.filter(x => x.kind === "object"), people = list.filter(x => x.kind === "person").length;
    $("labelList").innerHTML = (things.length ? '<table class="std"><tbody>' + things.map(x => {
      const f = x.found;
      const [cls, text] = f ? FOUND[f.state] || ["", f.state] : ["", "поиск не идёт"];
      let where = "";
      if (f && f.channel) where = "CH" + pad(f.channel) + " с " + timeOf(f.since) + (f.how ? " · по " + (f.how === "место" ? "месту" : f.how === "точки" ? "точкам" : "виду") : "") +
        " · " + Math.round(f.score * 100) + " %";
      else if (f && f.last_seen) where = "последний раз CH" + pad(f.last_seen.channel) + " в " + timeOf(f.last_seen.t);
      const seenAt = f && (f.channel ? [f.channel, f.since] : f.last_seen ? [f.last_seen.channel, f.last_seen.t] : null);
      return '<tr><td><img class="label-sample" alt="" loading="lazy" src="' + BASE + "/live/labels/" + x.id + '/sample" onerror="this.style.visibility=\'hidden\'"></td>' +
        "<td><b>" + esc(x.text) + '</b><br><span class="hint">метка на CH' + pad(x.channel) + (f ? " · образец: " + esc(f.sample) : "") + "</span></td>" +
        '<td><span class="pill ' + cls + '">' + esc(text) + '</span><br><span class="hint">' + esc(where) + "</span></td><td>" +
        (seenAt ? playBtn(seenAt[0], seenAt[1] * 1000) + " " : "") +
        '<button class="btn secondary mini" type="button" data-label-history="' + x.id + '">история</button> ' +
        '<button class="btn secondary mini" type="button" data-label-delete="' + x.id + '">убрать</button></td></tr>' +
        '<tr hidden id="hist-' + x.id + '"><td colspan="4"></td></tr>';
    }).join("") + "</tbody></table>" : '<p class="hint">Меток предметов пока нет.</p>') +
      (people ? '<p class="hint">Подписей людей: ' + people + " — они видны на рамках, но людей система не ищет.</p>" : "");
    L.labelsTimer = setTimeout(loadLabels, 15_000);
  }
  $("labelsBox").addEventListener("toggle", loadLabels);

  $("liveCard").addEventListener("click", async event => {
    const hist = event.target.closest("[data-label-history]");
    if (hist) {
      const row = $("hist-" + hist.dataset.labelHistory);
      row.hidden = !row.hidden;
      if (!row.hidden) {
        try {
          const items = await api("/live/labels/" + hist.dataset.labelHistory + "/sightings");
          row.firstChild.innerHTML = items.length ? '<div class="live-list">' + items.map(i => '<div class="review-line"><span class="mono">' +
            esc(timeOf(i.t)) + "</span> " + esc(i.state_text) + (i.channel ? " · CH" + pad(i.channel) + " " + playBtn(i.channel, i.t * 1000) : "") +
            "</div>").join("") + "</div>" : '<p class="hint">Изменений ещё не было.</p>';
        } catch (e) { row.firstChild.innerHTML = '<p class="hint">' + esc(e.message) + "</p>"; }
      }
      return;
    }
    const drop = event.target.closest("[data-label-delete]");
    if (drop) {
      try { await api("/live/labels/" + drop.dataset.labelDelete, {method: "DELETE"}); loadLabels(); } catch (e) { msg(e.message); }
      return;
    }
    const edit = event.target.closest("[data-zone-edit]");
    if (edit) {
      const z = L.zones.find(x => x.id === edit.dataset.zoneEdit);
      if (z) {
        L.editing = z.id; L.draft = z.polygon;
        $("zoneCam").value = String(z.channel); $("zoneName").value = z.name; $("zoneKind").value = z.kind; $("zoneDwell").value = z.dwell_s;
        loadZoneImage();
      }
      return;
    }
    const del = event.target.closest("[data-zone-delete]");
    if (del) {
      try { await api("/live/zones/" + del.dataset.zoneDelete, {method: "DELETE"}); await loadZones(); } catch (e) { zoneMsg(e.message); }
      return;
    }
    const play = event.target.closest("[data-live-play]");
    if (play) {
      const [ch, ms] = play.dataset.livePlay.split(":").map(Number);
      const at = Math.max(0, ms - 3000);
      $("channel").value = String(ch);
      v.channel = ch;
      $("time").value = new Intl.DateTimeFormat("sv-SE", {timeZone: v.tz, hour: "2-digit", minute: "2-digit", second: "2-digit",
        hourCycle: "h23"}).format(new Date(at));
      $("player").scrollIntoView({behavior: "smooth", block: "center"});
      loadDay().then(() => run("play")).catch(e => msg(e.message));
    }
  });

  (async function start() {
    try {
      const info = await api("/info");
      if (info.timezone) v.tz = info.timezone;
    } catch (_) { /* keep default zone */ }
    const params = new URLSearchParams(location.search);
    if (params.get("channel")) v.channel = Number(params.get("channel"));
    $("date").value = params.get("date") || today();
    if (params.get("time")) $("time").value = params.get("time");
    loadStatus();
    try {
      await loadChannels();
      await loadDay();
    } catch (error) {
      msg(error.message);
      $("day").innerHTML = "";
    }
    loadClips();
    reviewStatus();
    reviewRuns();
    $("zoneCam").innerHTML = (v.channels.length ? v.channels.map(c => c.channel ?? c.id ?? c) : [1, 3, 4, 5, 6, 7, 8, 11, 12])
      .map(c => '<option value="' + Number(c) + '"' + (Number(c) === 12 ? " selected" : "") + ">CH" + pad(Number(c)) + "</option>").join("");
    loadZones();
    loadLive();
  })();
})();

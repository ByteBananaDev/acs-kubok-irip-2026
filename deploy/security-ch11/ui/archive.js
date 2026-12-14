"use strict";
// B389 · Архив NVR: наличие записи, просмотр со звуком, экспорт исходника.
// Один и тот же файл обслуживает панель RD450X и веб CH11 на VPS.
(function () {
  const REASON_CLASS = {no_recording: "gap", future: "future", auth_denied: "error", no_permission: "error",
    unsupported: "error", unreachable: "error", playback_failed: "error", clock_mismatch: "error"};
  const AUDIO = {signal: "звук есть", silent: "дорожка есть, тишина", no_track: "нет звуковой дорожки",
    disabled: "звук выключен в канале", unavailable: "недоступно", unknown: "не определено"};
  const DURATIONS = [[10, "10 с"], [30, "30 с"], [60, "1 мин"]];
  const EXPORTS = [[60, "1 мин"], [300, "5 мин"], [600, "10 мин"], [1800, "30 мин"]];
  const view = {channels: null, channel: 11, date: null, time: "12:00:00", seconds: 30, exportSeconds: 300,
    stream: "main", day: null, interval: null, job: null, timer: null};

  function pad(n) { return String(n).padStart(2, "0"); }

  function todayIn(zone) {
    return new Intl.DateTimeFormat("sv-SE", {timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit"})
      .format(new Date());
  }

  function clockText(ms, ctx) {
    return new Intl.DateTimeFormat("ru-RU", {timeZone: ctx.timezone, hour: "2-digit", minute: "2-digit",
      second: "2-digit"}).format(new Date(ms));
  }

  function span(start, end, ctx) {
    return clockText(start, ctx) + " – " + clockText(end, ctx);
  }

  function seconds(ms) {
    const s = Math.round(ms / 1000);
    return s >= 3600 ? (s / 3600).toFixed(1) + " ч" : s >= 60 ? Math.round(s / 60) + " мин" : s + " с";
  }

  function query(params) { return new URLSearchParams(params).toString(); }

  function bar(report, from, to, selected, ctx) {
    const width = to - from;
    const pct = v => ((Math.max(from, Math.min(to, v)) - from) / width * 100).toFixed(3) + "%";
    const len = (a, b) => ((Math.min(to, b) - Math.max(from, a)) / width * 100).toFixed(3) + "%";
    const pieces = report.segments.map(s => '<span class="rec" style="left:' + pct(s.start) + ";width:" +
      len(s.start, s.end) + '" title="Запись ' + ctx.safe(span(s.start, s.end, ctx)) + '"></span>')
      .concat(report.gaps.map(g => '<span class="' + (REASON_CLASS[g.reason] || "gap") + '" style="left:' +
        pct(g.start) + ";width:" + len(g.start, g.end) + '" title="' + ctx.safe(g.text + " · " +
        span(g.start, g.end, ctx)) + '"></span>'))
      .concat(report.boundaries.map(b => '<span class="cut" style="left:' + pct(b) + '" title="Граница файлов ' +
        ctx.safe(clockText(b, ctx)) + '"></span>'));
    if (selected) pieces.push('<span class="sel" style="left:' + pct(selected[0]) + ";width:" +
      len(selected[0], Math.max(selected[1], selected[0] + width / 400)) + '"></span>');
    const ticks = [0, 3, 6, 9, 12, 15, 18, 21, 24].map(h => '<i style="left:' + (h / 24 * 100) + '%">' + pad(h) + "</i>")
      .join("");
    return '<div class="coverage" data-from="' + from + '" data-to="' + to + '" title="Нажмите, чтобы выбрать время">' +
      pieces.join("") + '</div><div class="coverage-axis">' + ticks + "</div>";
  }

  function clockNote(clock) {
    if (!clock) return "Часы NVR не прочитаны";
    const zone = "UTC" + (clock.tz_offset_min >= 0 ? "+" : "−") + pad(Math.floor(Math.abs(clock.tz_offset_min) / 60)) +
      ":" + pad(Math.abs(clock.tz_offset_min) % 60);
    const mode = clock.mode === "utc" ? "UTC" : "местное время с «Z»";
    const evidence = String(clock.mode_evidence || "").startsWith("archive:") &&
      !String(clock.mode_evidence).endsWith("inconclusive") ? "по последнему отрезку" :
      clock.mode_evidence === "config" ? "из настроек" : "предположение";
    return "Часы NVR: " + (clock.skew_ms >= 0 ? "+" : "") + (clock.skew_ms / 1000).toFixed(1) + " с к серверу" +
      (clock.applied_skew_ms ? " (учтено)" : "") + " · пояс " + zone + " · время архива: " + mode + " (" + evidence + ")";
  }

  function gapsList(report, ctx) {
    const items = report.gaps.filter(g => g.end > g.start).map(g => "<li><strong>" + ctx.safe(span(g.start, g.end, ctx)) +
      "</strong> · " + ctx.safe(seconds(g.end - g.start)) + " · " + ctx.safe(g.text) + '<small>' +
      ctx.safe(g.start_iso + " – " + g.end_iso) + "</small></li>");
    const warnings = (report.warnings || []).map(w => '<li class="warn">' + ctx.safe(w.text) + "</li>");
    return items.length || warnings.length ? '<ul class="gaps">' + warnings.concat(items).join("") + "</ul>" :
      '<p class="ok-line">Запись есть на всём интервале.</p>';
  }

  function controls(ctx) {
    const options = view.channels.channels.map(c => '<option value="' + c.channel + '"' +
      (c.channel === view.channel ? " selected" : "") + ">" + ctx.safe(c.name + (c.label ? " · " + c.label : "")) +
      "</option>").join("");
    const select = (name, list, value) => '<select name="' + name + '">' + list.map(([v, t]) => '<option value="' + v +
      '"' + (String(v) === String(value) ? " selected" : "") + ">" + t + "</option>").join("") + "</select>";
    return '<form class="archive-form" id="archive-form">' +
      "<label>Камера<select name=\"channel\">" + options + "</select></label>" +
      '<label>Дата<input type="date" name="date" value="' + view.date + '" required></label>' +
      '<label>Начало<input type="time" step="1" name="time" value="' + view.time + '" required></label>' +
      "<label>Просмотр" + select("seconds", DURATIONS, view.seconds) + "</label>" +
      "<label>Экспорт" + select("exportSeconds", EXPORTS, view.exportSeconds) + "</label>" +
      "<label>Поток" + select("stream", [["main", "Основной"], ["sub", "Подпоток"]], view.stream) + "</label>" +
      '<div class="archive-actions"><button class="btn secondary" data-archive="check">Проверить запись</button>' +
      '<button class="btn primary" data-archive="play">Смотреть со звуком</button>' +
      '<button class="btn secondary" data-archive="export">Экспорт исходника</button></div></form>';
  }

  function selected(ctx, length) {
    const start = ctx.toInstant(view.date + "T" + (view.time.length === 5 ? view.time + ":00" : view.time));
    return [start, start + length * 1000];
  }

  async function loadDay(ctx) {
    const from = ctx.toInstant(view.date + "T00:00:00");
    const to = ctx.toInstant(view.date + "T23:59:59") + 1000;
    view.day = await ctx.api("/api/archive/channels/" + view.channel + "/coverage?" +
      query({since: from, until: to, stream: view.stream}));
    view.day.from = from;
    view.day.to = to;
  }

  async function check(ctx, length = view.seconds) {
    const [start, end] = selected(ctx, length);
    view.interval = await ctx.api("/api/archive/channels/" + view.channel + "/coverage?" +
      query({since: start, until: end, stream: view.stream}));
    return view.interval;
  }

  function draw(root, ctx) {
    const day = view.day;
    const interval = view.interval;
    const chosen = selected(ctx, view.seconds);
    const channel = view.channels.channels.find(c => c.channel === view.channel) || {};
    const state = channel.state || {};
    root.innerHTML = controls(ctx) +
      '<section class="panel archive-day"><header class="panel-head"><h2>' + ctx.safe(channel.name + " · " +
        (channel.label || "без названия")) + " · " + ctx.safe(view.date) + '</h2><span class="tag">' +
        ctx.safe(channel.zone || "") + "</span></header>" +
      (day ? bar(day, day.from, day.to, chosen, ctx) + '<p class="hint">' + ctx.safe(clockNote(day.clock)) +
        " · записано " + Math.round(day.recorded_ratio * 100) + " % суток · трек " + day.track +
        (day.truncated ? " · список отрезков усечён" : "") + "</p>" : '<p class="empty">Нет данных о покрытии.</p>') +
      '<p class="hint" id="archive-state">' + ctx.safe(stateLine(state, ctx)) + "</p></section>" +
      '<section class="panel archive-interval"><header class="panel-head"><h2>Интервал ' +
        ctx.safe(span(chosen[0], chosen[1], ctx)) + "</h2></header>" +
      (interval ? gapsList(interval, ctx) : '<p class="hint">Нажмите «Проверить запись» или «Смотреть со звуком».</p>') +
      '<div id="archive-player"></div><div id="archive-export"></div></section>' +
      '<section class="panel archive-clips"><header class="panel-head"><h2>Сохранённые клипы</h2></header>' +
      '<div id="archive-clips"><p class="hint">Загрузка…</p></div></section>';
    loadClips(ctx);
    if (view.job) showJob(ctx);
  }

  async function refreshState(ctx) {
    // Last archive / video / sound success times change after playback.
    try {
      view.channels = await ctx.api("/api/archive/channels");
    } catch (error) {
      return;
    }
    const channel = view.channels.channels.find(c => c.channel === view.channel);
    const line = document.getElementById("archive-state");
    if (line && channel) line.textContent = stateLine(channel.state || {}, ctx);
  }

  function stateLine(state, ctx) {
    return "Последний найденный архив: " + (state.last_ts ? ctx.formatDate(state.last_ts) : "—") +
      " · видео воспроизводилось: " + (state.last_video_ok ? ctx.formatDate(state.last_video_ok) : "—") +
      " · звук: " + (state.last_audio_ok ? ctx.formatDate(state.last_audio_ok) : "—");
  }

  async function loadClips(ctx) {
    const box = document.getElementById("archive-clips");
    try {
      const clips = await ctx.api("/api/archive/clips?channel=" + view.channel);
      if (!box.isConnected) return;
      box.innerHTML = clips.length ? '<ul class="clips">' + clips.map(c => "<li><strong>" +
        ctx.safe(ctx.formatDate(c.start) + " · " + seconds(c.end - c.start)) + "</strong> " +
        ctx.safe((c.check?.codec || "") + " · " + (AUDIO[c.check?.audio] || "звук ?") + " · SHA-256 " +
          c.sha256.slice(0, 12) + "…") + (c.present ? ' <a class="btn secondary" href="./api/archive/clips/' + c.id +
          '/original" download>Исходник .mkv</a> <a class="btn secondary" href="./api/archive/clips/' + c.id +
          '/preview" target="_blank" rel="noopener">Предпросмотр</a>' : ' <span class="tag uncertain">файл отсутствует</span>') +
        "</li>").join("") + "</ul>" : '<p class="hint">Клипов по этой камере нет.</p>';
    } catch (error) {
      box.innerHTML = '<p class="hint">' + ctx.safe(error.message) + "</p>";
    }
  }

  async function play(root, ctx) {
    const report = await check(ctx);
    draw(root, ctx);
    const box = document.getElementById("archive-player");
    if (!report.segments.length) {
      box.innerHTML = '<p class="form-error">Воспроизводить нечего: ' + ctx.safe(report.gaps[0]?.text || "записи нет") + "</p>";
      return;
    }
    const [start, end] = selected(ctx, view.seconds);
    const params = query({start, end, stream: view.stream});
    box.innerHTML = '<p class="hint">NVR отдаёт архив в реальном времени: подготовка займёт около ' + view.seconds +
      " с.</p>";
    let meta;
    try {
      meta = await ctx.api("/api/archive/channels/" + view.channel + "/preview/meta?" + params);
    } catch (error) {
      box.innerHTML = '<p class="form-error">' + ctx.safe(error.message) + "</p>";
      return;
    }
    const check2 = meta.check;
    box.innerHTML = '<video controls preload="auto" src="./api/archive/channels/' + view.channel + "/preview?" + params +
      '"></video><p class="media-label"><strong>Предпросмотр</strong> H.264/AAC, исходная частота кадров. Исходник NVR: ' +
      ctx.safe((check2.codec || "?") + ", " + (check2.measured_fps ?? "?") + " кадр/с, звуковых дорожек " +
        check2.audio_tracks + " · " + (AUDIO[check2.audio] || check2.audio) + " · " + check2.got_s + " из " +
        check2.asked_s + " с · SHA-256 " + meta.sha256.slice(0, 16) + "…") + "</p>" + (check2.duration_ok ? "" :
        '<p class="form-error">NVR отдал меньше запрошенного. Проверьте пробелы на шкале.</p>');
  }

  async function startExport(root, ctx) {
    const report = await check(ctx, view.exportSeconds);
    draw(root, ctx);
    const box = document.getElementById("archive-export");
    if (!report.segments.length) {
      box.innerHTML = '<p class="form-error">Экспортировать нечего: ' + ctx.safe(report.gaps[0]?.text || "записи нет") + "</p>";
      return;
    }
    const [start, end] = selected(ctx, view.exportSeconds);
    view.job = await ctx.put("/api/archive/channels/" + view.channel + "/export", "POST",
      {start, end, stream: view.stream});
    showJob(ctx);
  }

  function showJob(ctx) {
    const box = document.getElementById("archive-export");
    if (!box || !view.job) return;
    const job = view.job;
    const states = {queued: "в очереди", running: "идёт копирование из NVR", done: "готово", failed: "ошибка"};
    let html = '<p class="hint">Экспорт ' + ctx.safe(span(job.params.start, job.params.end, ctx)) + ": " +
      ctx.safe(states[job.state] || job.state) + "</p>";
    if (job.state === "done") {
      const c = job.result.check;
      html += '<p class="' + (c.duration_ok ? "ok-line" : "form-error") + '">' + (c.duration_ok ?
        "Сохранён без перекодирования: " : "Сохранено короче запрошенного (пробел записи или обрыв выдачи NVR): ") +
        ctx.safe((c.codec || "?") + " · " + (AUDIO[c.audio] || c.audio) + " · " + c.got_s + " из " + c.asked_s + " с") +
        ' <a class="btn secondary" href="./api/archive/clips/' + job.result.clip + '/original" download>Скачать исходник</a></p>';
    } else if (job.state === "failed") {
      html += '<p class="form-error">' + ctx.safe(job.error?.text || "Ошибка") + "</p>";
    }
    box.innerHTML = html;
    clearTimeout(view.timer);
    if (job.state === "queued" || job.state === "running") {
      view.timer = setTimeout(async () => {
        try {
          view.job = await ctx.api("/api/archive/jobs/" + job.id);
        } catch (error) {
          return;
        }
        showJob(ctx);
        if (view.job.state === "done") loadClips(ctx);
      }, 2000);
    }
  }

  function readForm(form) {
    const data = new FormData(form);
    view.channel = Number(data.get("channel"));
    view.date = data.get("date");
    view.time = data.get("time");
    view.seconds = Number(data.get("seconds"));
    view.exportSeconds = Number(data.get("exportSeconds"));
    view.stream = data.get("stream");
  }

  async function render(root, ctx) {
    view.date = view.date || todayIn(ctx.timezone);
    if (!view.channels) view.channels = await ctx.api("/api/archive/channels");
    if (!view.channels.channels.some(c => c.channel === view.channel)) view.channel = 1;
    await loadDay(ctx);
    draw(root, ctx);
    if (root.dataset.archiveBound) return;
    root.dataset.archiveBound = "1";
    root.addEventListener("submit", event => {
      if (event.target.id === "archive-form") event.preventDefault();
    });
    root.addEventListener("click", async event => {
      const coverage = event.target.closest(".coverage");
      if (coverage) {
        const box = coverage.getBoundingClientRect();
        const at = Number(coverage.dataset.from) + (event.clientX - box.left) / box.width *
          (Number(coverage.dataset.to) - Number(coverage.dataset.from));
        const local = new Intl.DateTimeFormat("sv-SE", {timeZone: ctx.timezone, hour: "2-digit", minute: "2-digit",
          second: "2-digit", hourCycle: "h23"}).format(new Date(at));
        root.querySelector("[name=time]").value = local;
        view.time = local;
        view.interval = null;
        draw(root, ctx);
        return;
      }
      const button = event.target.closest("[data-archive]");
      if (!button) return;
      event.preventDefault();
      const form = root.querySelector("#archive-form");
      if (!form.reportValidity()) return;
      const previous = view.channel + view.date + view.stream;
      readForm(form);
      root.querySelectorAll("[data-archive]").forEach(item => { item.disabled = true; });
      ctx.notice();
      try {
        if (previous !== view.channel + view.date + view.stream) await loadDay(ctx);
        if (button.dataset.archive === "check") { await check(ctx); draw(root, ctx); }
        else if (button.dataset.archive === "play") await play(root, ctx);
        else await startExport(root, ctx);
        refreshState(ctx);
      } catch (error) {
        ctx.notice(error.message);
        draw(root, ctx);
      } finally {
        root.querySelectorAll("[data-archive]").forEach(item => { item.disabled = false; });
      }
    });
  }

  window.ACSArchive = {render, view};
}());

"use strict";

const byId = id => document.getElementById(id);
const page = byId("page");
const deviceForm = byId("device-form");
const reviewForm = byId("review-form");
const labels = {
  ch11: "Камера 11 · речь",
  archive: "Архив NVR",
  apparatus: "Аппаратная", roof: "Крыша и тамбур", devices: "Устройства", profiles: "Посетители", monitoring: "Мониторинг",
  camera: "Камера", microphone: "Микрофон", sensor: "Датчик открытия",
  entry: "Вход", exit: "Выход", action: "Действие", speech: "Речь", sound: "Звук",
  door_open: "Открытие", door_close: "Закрытие",
  unknown: "Личность неизвестна", probable: "Вероятное совпадение",
  matched: "Совпадение модели", verified: "Проверено оператором",
  face: "Лицо", voice: "Голос", operator: "Проверка оператором", conflict: "Признаки расходятся",
};
const descriptions = {
  ch11: "Видео, очищенный звук и реплики по времени",
  archive: "Любая камера за прошедший интервал: наличие записи, просмотр со звуком, экспорт исходника",
  apparatus: "Действия, посещения и разговоры по всем камерам помещения",
  roof: "Проходы через тамбур и события с камер крыши",
  devices: "Камеры, микрофоны и датчики открытия",
  profiles: "Связь посещений с известными и анонимными посетителями",
  monitoring: "Состояние видео- и аудиоворкеров",
};
const state = {
  page: "apparatus", eventId: null, events: [], devices: [], visits: [], profiles: [],
  profileId: null, revision: 0, filters: {}, editing: null, reviewing: null, event: null,
  timezone: "Europe/Moscow", zoneFilters: {}, signature: null, diagnosticRevision: 0,
};

function safe(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

function formatTime(value) {
  return new Intl.DateTimeFormat("ru-RU", {
    timeZone: state.timezone, hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).format(new Date(value));
}

function formatDate(value) {
  if (value == null) return "—";
  return new Intl.DateTimeFormat("ru-RU", {
    timeZone: state.timezone, day: "2-digit", month: "2-digit", year: "numeric",
    hour: "2-digit", minute: "2-digit",
  }).format(new Date(value));
}

function filterTime(value) {
  const intended = Date.parse(value + "Z");
  const formatter = new Intl.DateTimeFormat("sv-SE", {
    timeZone: state.timezone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  });
  let instant = intended;
  for (let attempt = 0; attempt < 2; attempt++) {
    const local = formatter.format(new Date(instant)).replace(" ", "T");
    instant += intended - Date.parse(local + "Z");
  }
  return instant;
}

async function api(path, options = {}) {
  const response = await fetch("." + path, options);
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.detail || ("Ошибка HTTP " + response.status));
  }
  return response.json();
}

function put(path, method, body) {
  return api(path, {method, headers: {"Content-Type": "application/json"}, body: JSON.stringify(body)});
}

function notice(message = "", success = false) {
  const element = byId("notice");
  element.textContent = message;
  element.hidden = !message;
  element.classList.toggle("ok", success);
}

function tag(text, type = "") {
  return '<span class="tag ' + type + '">' + safe(text) + "</span>";
}

function eventTag(event) {
  return tag(labels[event.type] || event.type, event.type === "speech" ? "voice" :
    event.type.startsWith("door_") ? "sensor" : "");
}

function deviceStatus(device) {
  if (!device.enabled) return tag("Выключено");
  if (device.health === "offline") return tag("Нет связи", "uncertain");
  if (device.last_ts && Date.now() - device.last_ts > 180000) {
    return device.kind === "sensor" ? tag("Сигнал · " + formatDate(device.last_ts)) :
      tag("Нет свежих данных", "uncertain");
  }
  return device.health === "online" ? tag("На связи", "online") : tag("Ожидает данные");
}

function showPage(name, visitId = null) {
  if (!Object.hasOwn(descriptions, name)) return;
  if (state.page !== name) {
    state.eventId = null;
    state.event = null;
    state.profileId = null;
    state.filters = state.zoneFilters[name] || {};
    state.signature = null;
    page.innerHTML = '<p class="empty" role="status">Загрузка…</p>';
  }
  if (visitId) {
    state.filters = {visit: visitId};
    state.signature = null;
  }
  state.page = name;
  document.querySelectorAll(".nav").forEach(button => {
    const active = button.dataset.page === name;
    button.classList.toggle("active", active);
    if (active) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  });
  byId("title").textContent = labels[name];
  byId("description").textContent = descriptions[name];
  byId("section-label").textContent = ["profiles", "devices", "monitoring"].includes(name) ? "УПРАВЛЕНИЕ" : "НАБЛЮДЕНИЕ";
  notice();
  refresh();
}

async function refresh(background = false) {
  const revision = ++state.revision;
  const current = state.page;
  const filters = new URLSearchParams(state.filters);
  filters.delete("sinceText");
  filters.delete("untilText");
  byId("refresh").disabled = true;
  try {
    if (current === "archive") {
      // Archive page keeps its own state; no background refresh while a clip plays.
      await window.ACSArchive.render(page, {api, put, notice, safe, formatDate, toInstant: filterTime,
        timezone: state.timezone});
      return;
    }
    if (current === "ch11") {
      const data = await api("/api/security/v1/ch11/status");
      if (revision === state.revision) renderCh11(data);
      return;
    }
    if (current === "devices") {
      const devices = await api("/api/devices");
      if (revision !== state.revision) return;
      state.devices = devices;
      renderDevices();
      return;
    }
    if (current === "monitoring") {
      const {workers} = await api("/api/monitoring");
      if (revision === state.revision) renderMonitoring(workers);
      return;
    }
    if (current === "profiles") {
      const [profiles, visits] = await Promise.all([
        api("/api/profiles"), api("/api/visits" + (state.profileId ? "?profile=" + encodeURIComponent(state.profileId) : "")),
      ]);
      if (revision !== state.revision) return;
      state.profiles = profiles;
      state.visits = visits;
      renderProfiles();
      return;
    }
    filters.set("zone", current);
    const [events, devices, visits] = await Promise.all([
      api("/api/timeline?" + filters), api("/api/devices"), api("/api/visits?zone=" + current),
    ]);
    if (revision !== state.revision) return;
    const signature = JSON.stringify([events, devices, visits, state.filters]);
    if (background && (page.querySelector("video, audio") || document.querySelector("dialog[open]") ||
        byId("filters")?.contains(document.activeElement))) return;
    if (state.signature === signature && byId("filters")) return;
    state.signature = signature;
    state.events = events;
    state.devices = devices;
    state.visits = visits;
    renderTimeline();
  } catch (error) {
    if (revision === state.revision) notice(error.message);
  } finally {
    if (revision === state.revision) byId("refresh").disabled = false;
  }
}

function renderTimeline() {
  const active = state.visits.filter(visit => visit.presence === "active").length;
  const uncertain = state.visits.filter(visit => visit.presence === "uncertain").length;
  const zoneDevices = state.devices.filter(device => device.zone === state.page);
  const cameras = zoneDevices.filter(device => device.kind === "camera").length;
  const online = zoneDevices.filter(device => device.enabled && device.kind === "camera" &&
    device.health === "online" && Date.now() - device.last_ts < 180000).length;
  const categories = ["entry", "exit", "action", "speech", "sound", "door_open", "door_close"];
  const list = state.events.length ? state.events.map(event => {
    const related = [event.device_name, event.person, event.speaker].filter(Boolean).map(safe).join(" · ");
    return '<li><button class="event" data-event="' + safe(event.id) + '"><time>' +
      safe(formatTime(event.ts)) + '</time><span class="event-text"><strong>' + safe(event.label) +
      '</strong><small>' + related + "</small></span>" + eventTag(event) + "</button></li>";
  }).join("") : '<li class="empty">Нет событий за выбранный период.</li>';
  page.innerHTML =
    '<section class="metrics" aria-label="Состояние зоны">' +
    metric(state.page === "roof" ? "На крыше по журналу" : "Внутри сейчас", active,
      uncertain ? "Требуют сверки · " + uncertain : "По данным о проходах") +
    metric("Камеры на связи", online + " / " + cameras, "В этой зоне") +
    metric("События", state.events.length, "Показано в хронологии") + '</section>' +
    '<div class="split"><section class="panel"><header class="panel-head"><h2>Хронология</h2></header>' +
    '<form id="filters" class="filters" title="Время ' + safe(state.timezone) + '"><select name="type" aria-label="Тип события"><option value="">Все события</option>' +
    categories.map(kind => option(kind, labels[kind], state.filters.type)).join("") +
    '</select><select name="device" aria-label="Устройство"><option value="">Все устройства</option>' +
    zoneDevices.map(device => option(device.id, device.name, state.filters.device)).join("") +
    '</select><input name="since" type="datetime-local" aria-label="Начало периода" value="' + safe(state.filters.sinceText) +
    '"><input name="until" type="datetime-local" aria-label="Конец периода" value="' + safe(state.filters.untilText) +
    '"><button class="btn" type="submit">Применить</button>' +
    (Object.keys(state.filters).length ? '<button class="btn" type="button" data-reset-filters>Сбросить</button>' : '') +
    (state.filters.visit ? '<span class="tag">Выбранное посещение</span>' : '') +
    '</form><ul class="event-list">' + list +
    '</ul></section><aside id="detail" class="panel" aria-label="Карточка события" tabindex="-1"></aside></div>';
  if (state.events.length) {
    const initial = state.events.find(event => event.id === state.eventId) || state.events[0];
    showEvent(initial.id);
  } else {
    state.event = null;
    state.eventId = null;
    byId("detail").innerHTML = '<p class="empty">Карточка выбранного события появится здесь.</p>';
  }
  byId("filters").addEventListener("submit", event => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const next = state.filters.visit ? {visit: state.filters.visit} : {};
    for (const key of ["type", "device"]) if (form.get(key)) next[key] = form.get(key);
    for (const key of ["since", "until"]) {
      if (!form.get(key)) continue;
      next[key + "Text"] = form.get(key);
      next[key] = filterTime(form.get(key));
    }
    if (next.since && next.until && next.since >= next.until) {
      notice("Начало периода должно быть раньше окончания.");
      return;
    }
    state.filters = next;
    if (!next.visit) state.zoneFilters[state.page] = next;
    state.eventId = null;
    notice();
    refresh();
  });
}

function metric(label, value, detail) {
  return '<article class="metric"><span>' + safe(label) + "</span><strong>" + safe(value) +
    "</strong><small>" + safe(detail) + "</small></article>";
}

function option(value, label, selected) {
  return '<option value="' + safe(value) + '"' + (value === selected ? " selected" : "") + ">" +
    safe(label) + "</option>";
}

function showEvent(identifier, moveFocus = false) {
  const event = state.events.find(item => item.id === identifier);
  if (!event) return;
  state.event = event;
  state.eventId = identifier;
  document.querySelectorAll("[data-event]").forEach(button =>
    button.classList.toggle("selected", button.dataset.event === identifier));
  const information = [
    ["Время", formatDate(event.ts) + (event.end_ts ? " — " + formatTime(event.end_ts) : "")],
    ["Источник", event.device_name],
    ["Посетитель", event.person],
    ["Связь", [labels[event.match], labels[event.evidence]].filter(Boolean).join(" · ")],
    ["Трек", event.association === "clothes" ? "Вероятное сопоставление по одежде" : ""],
    ["Одежда", event.outfit],
    ["Кандидат", event.candidate_label],
    ["Говорящий", event.speaker],
    ["Перекрытие", event.overlap ? "Говорят одновременно" : ""],
    ["Уверенность", event.confidence != null ? Math.round(event.confidence * 100) + "%" : ""],
  ];
  byId("detail").innerHTML = '<header class="panel-head"><h2>Событие</h2>' + eventTag(event) + '</header>' +
    '<div class="preview preview-pending" id="player">' +
    (event.playback ? '<button class="btn" data-play>Открыть запись</button>' : "Запись не привязана") +
    '</div><div class="detail-body"><h3>' + safe(event.label) + "</h3><dl>" +
    information.filter(pair => pair[1]).map(pair => "<dt>" + safe(pair[0]) + "</dt><dd>" + safe(pair[1]) + "</dd>").join("") +
    '</dl><div class="detail-actions">' +
    (event.voice_playback ? '<button class="btn" data-voice>Выделить голос</button>' : "") +
    (event.visit_id ? '<button class="btn" data-review="' + safe(event.visit_id) + '">Уточнить профиль</button>' : "") +
    '</div><div id="voice-output"></div></div>';
  if (moveFocus && matchMedia("(max-width: 850px)").matches) byId("detail").focus();
}

function playVideo() {
  const current = state.event;
  const source = "./api/events/" + encodeURIComponent(current.id) + "/media";
  const playback = document.createElement("video");
  playback.controls = true;
  playback.playsInline = true;
  playback.src = source;
  playback.setAttribute("aria-label", "Запись события");
  playback.preload = "metadata";
  playback.addEventListener("loadedmetadata", () => {
    if (current.local && current.clip_start < playback.duration) playback.currentTime = current.clip_start;
  });
  playback.addEventListener("timeupdate", () => {
    if (current.local && current.clip_end && playback.currentTime >= current.clip_end) playback.pause();
  });
  const player = byId("player");
  playback.addEventListener("error", () => {
    if (!playback.isConnected) return;
    player.innerHTML = '<p class="player-status" role="status">Запись недоступна</p>' +
      '<button class="btn" data-play>Повторить</button>';
  });
  player.replaceChildren(playback);
}

async function playVoice(button) {
  const current = state.event;
  const endpoint = "./api/events/" + encodeURIComponent(current.id) + "/voice";
  button.disabled = true;
  const output = byId("voice-output");
  output.textContent = "Подготовка дорожки…";
  try {
    const result = await fetch(endpoint, {headers: {"Range": "bytes=0-0"}});
    if (!result.ok) {
      const payload = await result.json().catch(() => ({}));
      throw new Error(payload.detail || "Дорожка недоступна");
    }
    if (result.body) await result.body.cancel();
    if (state.event?.id !== current.id || !byId("voice-output")) return;
    const audio = document.createElement("audio");
    audio.controls = true;
    audio.src = endpoint;
    audio.setAttribute("aria-label", current.speaker);
    output.replaceChildren(audio);
  } catch (error) {
    if (output.isConnected) output.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

function renderDevices() {
  const cards = state.devices.length ? state.devices.map(device =>
    '<article class="device-card"><div><strong class="card-name">' + safe(device.name) + '</strong>' +
    '<p class="card-sub">' + safe(labels[device.kind] + " · " + labels[device.zone]) +
    (device.source_configured ? " · Поток настроен" : "") + (device.archive_configured ? " · Архив настроен" : "") +
    '</p><span class="device-id">' + safe(device.id) + '</span></div><div class="device-actions">' +
    deviceStatus(device) +
    '<button class="btn" data-diagnose="' + safe(device.id) + '">Проверить</button>' +
    (device.kind === "camera" && device.enabled && device.source_configured ?
      '<button class="btn" data-snapshot="' + safe(device.id) + '">Кадр</button>' : "") +
    '<button class="btn" data-edit="' + safe(device.id) + '">Настроить</button></div></article>'
  ).join("") : '<p class="empty">Добавьте первый источник. Камеры, микрофоны и датчики настраиваются независимо.</p>';
  page.innerHTML = '<section class="panel"><header class="panel-head"><h2>Источники</h2>' +
    '<button class="btn primary" data-add>Добавить устройство</button></header><div class="device-list">' +
    cards + '</div><div id="snapshot-view" hidden></div></section>';
}

const checkStatuses = {
  ok: "Доступно", quiet: "Тихий сигнал", no_data: "Нет данных", not_configured: "Не настроено",
  busy: "Повторите позже", timeout: "Нет ответа", unavailable: "Поток недоступен",
  ffmpeg_missing: "FFmpeg не установлен", disabled: "Устройство выключено",
};

async function diagnose(id) {
  const device = state.devices.find(item => item.id === id);
  if (!device) return;
  const revision = ++state.diagnosticRevision;
  const dialog = byId("diagnostics-dialog");
  const content = byId("diagnostics-content");
  byId("diagnostics-title").textContent = "Проверка · " + device.name;
  content.innerHTML = '<p class="description">Проверяю…</p>';
  dialog.showModal();
  try {
    const result = await api("/api/devices/" + encodeURIComponent(id) + "/diagnostics", {method: "POST"});
    if (!dialog.open || state.diagnosticRevision !== revision) return;
    content.innerHTML = '<p class="meta">Проверено в ' + safe(formatTime(result.checked_at)) + '</p>' +
      '<div class="check-list">' + result.checks.map(item => {
        const name = item.check === "live" ? (result.kind === "microphone" ? "Сигнал микрофона" : "Живой кадр") :
          item.check === "archive" ? "Архив" : "Последний сигнал";
        const summary = item.last_signal ? [labels[item.last_signal.type], formatDate(item.last_signal.ts)].join(" · ") :
          item.peak_percent != null ? "Пиковый уровень · " + item.peak_percent + "%" :
          item.from_ts ? formatTime(item.from_ts) + " — " + formatTime(item.to_ts) : "";
        const status = item.last_signal ? "Получен" : checkStatuses[item.status];
        return '<div class="check-row"><div><strong>' + safe(name) + '</strong>' +
          (summary ? '<p class="meta">' + safe(summary) + '</p>' : '') + '</div>' +
          tag(status, item.status === "ok" ? "online" : "uncertain") + '</div>';
      }).join("") + '</div>';
  } catch (error) {
    if (dialog.open && state.diagnosticRevision === revision) content.textContent = error.message;
  }
}

const workerStatuses = {starting: "Запускается", running: "Работает", stale: "Нет связи", stopped: "Остановлен", failed: "Ошибка"};

function renderMonitoring(workers) {
  const active = workers.filter(worker => ["starting", "running"].includes(worker.status));
  const issues = workers.filter(worker => ["stale", "failed"].includes(worker.status));
  const queued = active.filter(worker => worker.queue_depth != null);
  const cards = workers.map(worker => {
    const details = [
      ["Режим", worker.mode === "live" ? "Живой поток" : "Из файла"],
      ["Узел / PID", worker.host + " / " + worker.pid],
      ["Устройство вычислений", worker.gpu_name ? worker.gpu_name + " · " + worker.compute : worker.compute.toUpperCase()],
      ["UUID GPU", worker.gpu_uuid],
      ["CPU процесса", worker.cpu_percent == null ? "—" : worker.cpu_percent + "%"],
      ["VRAM процесса", worker.gpu_reserved_mib == null ? null : worker.gpu_reserved_mib + " МиБ"],
      ["Скорость", worker.fps == null ? null : worker.fps + " кадр/с"],
      ["Последняя обработка", worker.processing_ms == null ? null : worker.processing_ms + " мс" +
        (worker.window_seconds ? " / окно " + worker.window_seconds + " с" : "")],
      ["Очередь аудио", worker.queue_depth == null ? null : worker.queue_depth + " / " + worker.queue_capacity],
      ["Ожидание в очереди", worker.queue_wait_ms == null ? null : worker.queue_wait_ms + " мс"],
      ["Пропущено аудиоокон", worker.queue_depth == null ? null : worker.dropped],
      ["Последний отчёт", formatDate(worker.updated) + " · " + formatTime(worker.updated)],
    ];
    return '<article class="worker-card"><header><div><h3>' + safe(worker.device_name) + '</h3><p class="meta">' +
      safe((worker.task === "video" ? "Видео" : "Аудио") + " · " + labels[worker.zone] +
      (worker.device_enabled ? "" : " · Устройство выключено")) + '</p></div>' +
      tag(workerStatuses[worker.status], worker.status === "running" ? "online" : "uncertain") + '</header><dl>' +
      details.filter(([, value]) => value != null).map(([name, value]) => '<dt>' + safe(name) + '</dt><dd>' +
        safe(value) + '</dd>').join("") + '</dl></article>';
  }).join("");
  page.innerHTML = '<section class="metrics" aria-label="Состояние обработки">' +
    metric("Активные воркеры", active.length, "Запущены или запускаются") +
    metric("Нет связи или ошибка", issues.length, "За последние 24 часа") +
    metric("Аудиоокон в очереди", queued.length ? queued.reduce((sum, item) => sum + item.queue_depth, 0) : "—", "Живые аудиопотоки") +
    '</section><section class="panel"><header class="panel-head"><h2>Воркеры</h2></header>' +
    (cards ? '<div class="worker-list">' + cards + '</div>' :
      '<p class="empty">Воркеры ещё не присылали отчёты. Запустите обработку видео или аудио для настроенного устройства.</p>') +
    '</section>';
}

function kindFields(selected = deviceForm.elements.media_device_id.value) {
  const kind = deviceForm.elements.kind.value;
  const zone = deviceForm.elements.zone.value;
  const link = deviceForm.elements.media_device_id;
  link.innerHTML = '<option value="">Без привязки</option>' + state.devices.filter(device =>
    device.kind === "camera" && device.zone === zone && device.id !== state.editing?.id)
    .map(device => option(device.id, device.name, selected)).join("");
  byId("source-label").hidden = kind === "sensor";
  byId("archive-label").hidden = kind === "sensor";
  byId("clear-source").hidden = kind === "sensor" || !state.editing?.source_configured;
  byId("clear-archive").hidden = kind === "sensor" || !state.editing?.archive_configured;
  byId("axis-label").hidden = kind !== "camera";
  byId("line-label").hidden = kind !== "camera" || !deviceForm.elements.door_axis.value;
  byId("side-label").hidden = byId("line-label").hidden;
  byId("sensor-help").hidden = kind !== "sensor";
}

function editDevice(id) {
  state.editing = state.devices.find(device => device.id === id) || null;
  const device = state.editing;
  deviceForm.reset();
  byId("form-error").hidden = true;
  byId("device-title").textContent = device ? "Настройка устройства" : "Добавить устройство";
  deviceForm.elements.kind.disabled = Boolean(device);
  for (const key of ["name", "kind", "zone", "door_axis", "door_line", "inside_side"]) {
    if (device) deviceForm.elements[key].value = device[key] ?? "";
  }
  deviceForm.elements.enabled.checked = device?.enabled ?? true;
  deviceForm.elements.source.placeholder = device?.source_configured ? "Настроен · оставить пустым для сохранения" : "rtsp://…";
  deviceForm.elements.archive.placeholder = device?.archive_configured ? "Настроен · оставить пустым для сохранения" :
    "rtsp://…?starttime={start}&endtime={end}";
  kindFields(device?.media_device_id || "");
  byId("device-dialog").showModal();
}

function showSnapshot(id) {
  const device = state.devices.find(item => item.id === id);
  const sample = byId("snapshot-view");
  if (!device || !sample) return;
  sample.hidden = false;
  sample.innerHTML = '<div class="panel-head"><h2>' + safe(device.name) + '</h2></div>' +
    '<div class="preview"><img alt="Кадр камеры"></div>';
  const image = sample.querySelector("img");
  image.addEventListener("error", () => notice("Камера не отдала кадр. Проверьте доступность потока."));
  image.src = "./api/devices/" + encodeURIComponent(id) + "/snapshot";
  sample.scrollIntoView({block: "nearest"});
}

function renderProfiles() {
  const profiles = state.profiles.map(profile =>
    '<article class="device-card"><div><strong class="card-name">' + safe(profile.label) +
    '</strong><p class="card-sub">Посещений · ' + safe(profile.visits) + " · Лицо · " + safe(profile.face_samples) +
    " · Голос · " + safe(profile.voice_samples) + '</p></div><button class="btn" data-profile="' + safe(profile.id) +
    '">Посещения</button></article>'
  ).join("");
  const visits = state.visits.map(visit =>
    '<article class="device-card"><div><strong class="card-name">' + safe(visit.label) +
    '</strong><p class="card-sub">' + safe(labels[visit.zone] + " · " + formatDate(visit.entered)) +
    '<br>' + safe(labels[visit.match] || visit.match) + (visit.candidate_label ? " · " + safe(visit.candidate_label) : "") +
    (visit.outfit ? '<br>' + safe(visit.outfit) : "") +
    '</p></div><div class="device-actions"><button class="btn" data-visit-log="' + safe(visit.id) +
    '" data-zone="' + safe(visit.zone) + '">События</button><button class="btn" data-review="' + safe(visit.id) +
    '">Уточнить</button></div></article>'
  ).join("");
  page.innerHTML = '<div class="split"><section class="panel"><header class="panel-head"><h2>Профили</h2></header>' +
    '<div class="device-list">' + (profiles || '<p class="empty">Профили появятся после первых проходов.</p>') +
    '</div></section><section class="panel"><header class="panel-head"><h2>Посещения</h2>' +
    (state.profileId ? '<button class="btn" data-profile="">Показать все</button>' : "") +
    '</header><div class="device-list">' + (visits || '<p class="empty">Нет посещений.</p>') + "</div></section></div>";
}

async function reviewVisit(visitId) {
  const visit = state.visits.find(item => item.id === visitId);
  const reviewing = {id: visitId, event: state.event?.visit_id === visitId &&
    state.event?.sample_available ? state.event.id : null};
  state.reviewing = reviewing;
  const currentPage = state.page;
  reviewForm.reset();
  byId("review-error").hidden = true;
  byId("review-visit").textContent = visit ? [visit.label, formatDate(visit.entered)].join(" · ") : "Посещение";
  byId("sample-label").hidden = !state.reviewing.event;
  try {
    const profiles = await api("/api/profiles");
    if (state.reviewing !== reviewing || state.page !== currentPage) return;
    reviewForm.elements.profile_id.innerHTML = '<option value="">Создать отдельный профиль</option>' +
      profiles.map(profile => option(profile.id, profile.label, visit?.candidate || visit?.profile_id)).join("");
    byId("review-dialog").showModal();
  } catch (error) {
    notice(error.message);
  }
}

document.addEventListener("click", event => {
  const button = event.target.closest("button");
  if (!button) return;
  const data = button.dataset;
  if (data.page) showPage(data.page);
  else if (data.close) byId(data.close).close();
  else if (data.event) showEvent(data.event, true);
  else if (data.resetFilters != null) {
    state.filters = {};
    state.zoneFilters[state.page] = {};
    state.eventId = null;
    notice();
    refresh();
  }
  else if (data.play != null) playVideo();
  else if (data.voice != null) playVoice(button);
  else if (data.add != null || data.edit) editDevice(data.edit);
  else if (data.diagnose) diagnose(data.diagnose);
  else if (data.snapshot) showSnapshot(data.snapshot);
  else if (data.visitLog) showPage(data.zone, data.visitLog);
  else if (data.profile != null) {state.profileId = data.profile || null; refresh();}
  else if (data.review) reviewVisit(data.review);
});

for (const key of ["kind", "zone", "door_axis"]) {
  deviceForm.elements[key].addEventListener("change", () => kindFields());
}
deviceForm.addEventListener("submit", async event => {
  event.preventDefault();
  const fields = deviceForm.elements;
  const edit = state.editing;
  const payload = {
    name: fields.name.value.trim(), kind: fields.kind.value, zone: fields.zone.value,
    source: fields.kind.value !== "sensor" ? fields.source.value.trim() || null : null,
    archive: fields.kind.value !== "sensor" ? fields.archive.value.trim() || null : null,
    media_device_id: fields.media_device_id.value || null, enabled: fields.enabled.checked,
    door_axis: fields.kind.value === "camera" ? fields.door_axis.value || null : null,
    door_line: Number(fields.door_line.value || "0.5"), inside_side: fields.inside_side.value,
  };
  const submit = deviceForm.querySelector('[type="submit"]');
  if (edit) {
    payload.clear_source = fields.clear_source.checked;
    payload.clear_archive = fields.clear_archive.checked;
  }
  submit.disabled = true;
  try {
    await put("/api/devices" + (edit ? "/" + encodeURIComponent(edit.id) : ""), edit ? "PUT" : "POST", payload);
    byId("device-dialog").close();
    await refresh();
    notice(edit ? "Настройки сохранены." : "Устройство добавлено.", true);
  } catch (error) {
    byId("form-error").textContent = error.message;
    byId("form-error").hidden = false;
  } finally {
    submit.disabled = false;
  }
});

reviewForm.elements.new_label.addEventListener("input", () => {
  if (reviewForm.elements.new_label.value) reviewForm.elements.profile_id.value = "";
});
reviewForm.elements.profile_id.addEventListener("change", () => {
  if (reviewForm.elements.profile_id.value) reviewForm.elements.new_label.value = "";
});
reviewForm.addEventListener("submit", async event => {
  event.preventDefault();
  const fields = reviewForm.elements;
  const submit = reviewForm.querySelector('[type="submit"]');
  submit.disabled = true;
  try {
    await put("/api/visits/" + encodeURIComponent(state.reviewing.id) + "/review", "POST", {
      profile_id: fields.profile_id.value || null,
      new_label: fields.new_label.value.trim() || null,
      evidence_event_id: fields.use_sample.checked ? state.reviewing.event : null,
    });
    byId("review-dialog").close();
    await refresh();
    notice("Связь визита с профилем обновлена.", true);
  } catch (error) {
    byId("review-error").textContent = error.message;
    byId("review-error").hidden = false;
  } finally {
    submit.disabled = false;
  }
});

byId("refresh").addEventListener("click", () => {notice(); refresh();});
setInterval(() => {
  if (!document.hidden && state.page === "ch11" && !byId("refresh").disabled) {
    refresh(true);
    return;
  }
  if (document.hidden || !["apparatus", "roof", "monitoring"].includes(state.page) || state.filters.visit ||
      state.filters.until != null || byId("refresh").disabled || document.querySelector("dialog[open], video, audio") ||
      byId("filters")?.contains(document.activeElement)) return;
  refresh(true);
}, 15000);
api("/api/info").then(info => {
  state.timezone = info.timezone;
  byId("demo").hidden = !info.demo;
  byId("connection").textContent = info.node?.id ? "Узел · " + info.node.id : "Сервис на связи";
  refresh();
}).catch(error => {
  byId("connection").textContent = "Сервис недоступен";
  notice(error.message);
});

if (location.hash === "#ch11") showPage("ch11");
else if (location.hash === "#archive") showPage("archive");

function renderCh11(data) {
  const base = "./api/security/v1/ch11/media/";
  let view = page.querySelector(".ch11");
  if (!view) {
    page.innerHTML = `<div class="ch11"><section class="panel"><h2>Сейчас</h2>
      <p data-video></p><img data-live hidden alt="Кадр с камеры 11"></section>
      <section class="panel"><h2>Записи и реплики</h2><p data-audio-state role="status"></p>
      <label>Начало записи<select data-clips></select></label>
      <audio controls preload="metadata"></audio><p data-summary role="status"></p><div data-turns></div>
      <p data-stamp></p><img data-picture hidden alt="Кадр из выбранной записи">
      <p>Голоса пронумерованы внутри каждой 30-секундной записи.</p></section></div>`;
    view = page.querySelector(".ch11");
    view.querySelector("select").onchange = () => selectClip();
    const player = view.querySelector("audio");
    player.ontimeupdate = () => {
      if (view.endOfTurn != null && player.currentTime >= view.endOfTurn) {
        view.endOfTurn = null;
        player.pause();
      }
    };
  }
  const find = selector => view.querySelector(selector);
  const list = find("select");
  function selectClip() {
    const clip = view.clips.find(item => item.id === view.querySelector("select").value);
    const player = view.querySelector("audio");
    view.selectedClip = clip?.id || "";
    view.endOfTurn = null;
    player.pause();
    view.querySelector("[data-turns]").replaceChildren();
    const picture = view.querySelector("[data-picture]");
    picture.hidden = !clip?.picture_at;
    view.querySelector("[data-stamp]").textContent = clip?.picture_at ? "Кадр · " + formatDate(clip.picture_at * 1000) : "";
    view.querySelector("[data-summary]").textContent = !clip ? "Готовых записей пока нет." :
      clip.turns.length ? "" : "Речь не обнаружена.";
    if (!clip) {
      player.removeAttribute("src");
      player.load();
      return;
    }
    const url = base + clip.id + "/";
    player.src = url + "audio";
    if (clip.picture_at) picture.src = url + "picture";
    for (const [start, end, speaker] of clip.turns) {
      const button = document.createElement("button");
      button.className = "btn secondary";
      button.textContent = start.toFixed(1) + "–" + end.toFixed(1) + " с · Голос " + speaker;
      button.onclick = () => {
        player.currentTime = start;
        view.endOfTurn = end;
        player.play().catch(() => { view.querySelector("[data-summary]").textContent = "Не удалось воспроизвести запись."; });
      };
      view.querySelector("[data-turns]").append(button);
    }
  }
  const states = {waiting:"Ожидание записи",receiving:"Приём звука",ready:"Анализ готов",
    connecting:"Подключение",offline:"Нет связи со службой",disabled:"CH11 отключён",
    connection_error:"Ошибка подключения к регистратору",analysis_error:"Ошибка анализа",no_audio:"Нет аудиодорожки"};
  find("[data-video]").textContent = data.video ? "YOLOX-s · людей в кадре: " + data.people : "Нет свежего кадра";
  find("[data-live]").hidden = !data.video;
  if (data.video) find("[data-live]").src = "./api/security/v1/cameras/11/snapshot?t=" + Date.now();
  find("[data-audio-state]").textContent = [states[data.capture.state], states[data.analysis.state],
    data.capture.stream && "RTSP " + data.capture.stream,
    data.lag && "Ожидание свежего результата", data.capture.dropped && "Пропущено: " + data.capture.dropped].filter(Boolean).join(" · ");
  view.clips = data.clips;
  if (Array.from(list.options, item => item.value).join() !== data.clips.map(item => item.id).join()) {
    const previous = list.value;
    list.replaceChildren(...data.clips.map(item => new Option(formatDate(item.started * 1000), item.id)));
    if (data.clips.some(item => item.id === previous)) list.value = previous;
  }
  if (list.value !== view.selectedClip) selectClip();
}

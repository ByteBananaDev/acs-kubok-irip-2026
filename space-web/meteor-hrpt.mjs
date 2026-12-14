import { meteorJobDetails } from './meteor-job-details.mjs';
import { AcsSpaceClient } from './acs-space-client.mjs';

const $ = (id) => document.getElementById(id);
const satellites = [
  { id: 'satellite:59051', name: 'Meteor-M №2-4', minPeak: 30, priority: 20 },
  { id: 'satellite:57166', name: 'Meteor-M №2-3', minPeak: 30, priority: 10 },
];
const frequency = 1700000000;
// B375: HRPT 1700 is received by Pluto+ .101 on the 2.4 m dish (Post2).
const defaultReceiver = { receiver_id: 'pluto_rx2', name: 'Pluto+ .101 · ТНА 2,4 м', state: 'ERROR' };
const receiverNames = { rspdx_hrpt: 'SDRplay RSPdx', pluto_hrpt: 'Pluto+', pluto_rx2: 'Pluto+ .101 · ТНА 2,4 м' };
const selection = new Map();
const jobDetails = meteorJobDetails();
let renderedJobs;
const api = new AcsSpaceClient({ base: '/api/v1/space/meteor' });
const date = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'medium', timeZone: 'Europe/Moscow' });
const fmt = (value) => value && Number.isFinite(new Date(value).getTime()) ? date.format(new Date(value)) : '—';
const az = (point) => Number.isFinite(point?.az_deg) ? point.az_deg.toFixed(0) + '°' : '—';
let config = {};
let configError;
try {
  const response = await fetch('/space/config.json');
  if (!response.ok) throw Error('HTTP ' + response.status);
  config = await response.json();
} catch (error) { configError = error; }
const space = new AcsSpaceClient({ base: config.apiBase });
let status;
let refreshing = false;
const labels = {
  observer_not_configured: 'Нужны подтверждённые координаты станции',
  meteor_orbit_stale_or_missing: 'Орбитальные данные устарели',
  meteor_receiver_not_configured: 'Автоприём не настроен',
  forbidden: 'Недостаточно прав',
};
const states = { awaiting_hub: 'Передача IQ на HUB', recorded: 'В очереди обработки на HUB', starting: 'Подготовка', recording: 'Запись IQ', decoding: 'Декодирование', decoded: 'Получены снимки',
  no_lock: 'Нет синхронизации', no_images: 'Нет снимков', failed: 'Ошибка', missed: 'Пропуск', cancelled: 'Остановлено' };

function node(tag, text, attributes = {}) {
  const elem = document.createElement(tag);
  if (text != null) elem.textContent = text;
  for (const [key, value] of Object.entries(attributes)) elem.setAttribute(key, value);
  return elem;
}

async function command(body, button, onSaved) {
  button.disabled = true;
  $('status').textContent = '';
  try {
    await api.request('control', { method: 'POST', body });
    onSaved?.();
    await refresh();
  } catch (error) { $('status').textContent = labels[error.message] || 'ACS: ' + error.message; }
  finally { button.disabled = false; }
}

// B366: receive-acquisition profiles belong to Meteor HRPT, not WebSDR.
// An explicit operator click adjusts only the chosen SDR's LO + sample rate;
// satellite schedule rules, RF bandwidth, gain and SatDump are untouched.
const hrptProfiles = (window.ACSSDR?.RECEPTION_PROFILES || []).filter(p => p.id.startsWith('meteor-hrpt-'));
const hrptRadios = new Map();
const profilePicker = $('hrptProfileMode');
for (const profile of hrptProfiles) profilePicker.add(new Option(profile.label, profile.id));
if (hrptProfiles[0]) profilePicker.value = hrptProfiles[0].id;
const radioPicker = $('hrptProfileRadio');
const profileButton = $('hrptProfileApply');
const profileStatus = $('hrptProfileStatus');
function profileSelection() {
  const radio = hrptRadios.get(radioPicker.value);
  const profile = hrptProfiles.find(p => p.id === profilePicker.value);
  const issue = !radio ? 'Выберите доступный SDR'
    : !profile ? 'Выберите профиль'
    : window.ACSSDR.receptionProfileIssue(profile, radio.capabilities)
      || (radio.placeholder ? 'Приёмник пока не подключён к HUB' : null)
      || (radio.automation_active || Number(radio.manual_clients || 0) > 0
        ? 'SDR занят записью или другим оператором' : null)
      || (radio.backend?.pluto?.max_sample_rate && profile.sample_rate > radio.backend.pluto.max_sample_rate
        ? 'Пропускной способности Pluto недостаточно для этого MS/s' : null);
  profileButton.disabled = Boolean(issue) || !profile;
  profileButton.title = issue || 'Применить частоту и MS/s только к выбранному SDR';
  return { radio, profile, issue };
}
function refreshProfileStatus() {
  const { radio, profile, issue } = profileSelection();
  if (issue) profileStatus.textContent = issue + '. Усиление, полоса RF, расписание не изменяются.';
  else profileStatus.textContent =
    (radio.physical_name || radio.name || radio.receiver_id) + ' · ' +
    profile.label + '. Применение только по нажатию; у двух RX Pluto общие LO и MS/s.';
}
async function refreshProfileReceivers() {
  const previous = radioPicker.value;
  try {
    const result = await window.ACS.api('/api/v1/sdr/receivers?fresh=1');
    hrptRadios.clear();
    for (const radio of result.receivers || []) {
      if (!radio?.receiver_id || !/^[a-z0-9_]{1,32}$/.test(radio.receiver_id)) continue;
      const freq = radio.capabilities?.frequency;
      if (freq && (1700000000 < freq.min_hz || 1700000000 > freq.max_hz)) continue;
      hrptRadios.set(radio.receiver_id, radio);
    }
    const available = [...hrptRadios.values()];
    radioPicker.replaceChildren(...(available.length ? available.map(r =>
      new Option((r.physical_name || r.name || r.receiver_id)
        + (r.channel ? ' · RX' + r.channel : '')
        + (r.streaming ? ' · IQ' : ' · не передаёт IQ'), r.receiver_id)) :
      [new Option('SDR 1700 МГц не найдены', '')]));
    radioPicker.disabled = available.length === 0;
    radioPicker.value = hrptRadios.has(previous) ? previous
      : hrptRadios.has('pluto_rx2') ? 'pluto_rx2' : (available[0]?.receiver_id || '');
    refreshProfileStatus();
  } catch (error) {
    radioPicker.disabled = true;
    profileButton.disabled = true;
    profileStatus.textContent = 'Не удалось получить список SDR: ' + (error.message || 'нет связи');
  }
}
profilePicker.addEventListener('change', refreshProfileStatus);
radioPicker.addEventListener('change', refreshProfileStatus);
profileButton.addEventListener('click', async () => {
  const { radio, profile, issue } = profileSelection();
  if (issue) { refreshProfileStatus(); return; }
  profileButton.disabled = true;
  profileStatus.textContent = 'Передача настроек ' + profile.label + ' в ' + radio.receiver_id + '…';
  try {
    const id = encodeURIComponent(radio.receiver_id);
    const result = await window.ACS.api('/api/v1/sdr/' + id + '/settings', {
      method: 'POST',
      body: JSON.stringify({ center_hz:profile.center_hz, sample_rate:profile.sample_rate }),
      timeoutMs: 15000
    });
    profileStatus.textContent = result.pending
      ? 'Профиль сохранён и применится при следующем запуске SDR.'
      : 'Параметры профиля переданы SDR. Проверьте фактическую скорость и поток IQ.';
    // Do not refresh immediately: keep the confirmation readable.
  } catch (error) {
    profileStatus.textContent = 'Применение не удалось: ' + (error.body?.error || error.message || 'ошибка управления SDR');
  } finally {
    profileButton.disabled = false;
    profileSelection(); // revalidate while keeping the operator's result on screen
  }
});

function passCard(satellite, entries, best, radios, forecastError) {
  const card = node('section', null, { class: 'hrpt-card' });
  card.append(node('h2', satellite.name));
  if (satellite.id === 'satellite:57166') card.append(node('p', 'Активность HRPT требует подтверждения по записи.'));
  const rule = status?.rules?.find((x) => x.profile === 'hrpt' && x.id === satellite.id);
  const saved = rule?.receiver || defaultReceiver.receiver_id;
  const selected = selection.get(satellite.id) || saved;
  const choices = new Map(radios.map((radio) => [radio.receiver_id, radio]));
  for (const id of [saved, selected]) {
    if (!choices.has(id) && receiverNames[id]) choices.set(id, { receiver_id: id, name: receiverNames[id], state: 'ERROR' });
  }
  const label = node('label', ' SDR ');
  const picker = node('select', null, { 'aria-label': 'SDR для ' + satellite.name });
  const radioLabel = (radio) => {
    const rate = radio.hrpt?.sample_rate;
    return (receiverNames[radio.receiver_id] || radio.name) +
      (rate ? ' · ' + (rate / 1e6).toLocaleString('ru-RU') + ' MS/s · CS16' : '') +
      (radio.state === 'ONLINE' ? '' : ' · недоступен');
  };
  for (const [id, radio] of choices) picker.add(new Option(radioLabel(radio), id));
  picker.value = selected;
  picker.disabled = !config.meteor?.canControl;
  label.append(picker);

  const action = node('button', rule?.enabled ? 'Выключить автозапись' : 'Включить автозапись', { class: 'btn secondary' });
  const save = node('button', 'Сохранить SDR', { class: 'btn secondary' });
  function updateActions() {
    const online = choices.get(picker.value)?.state === 'ONLINE';
    save.hidden = picker.value === saved;
    save.disabled = !config.meteor?.canControl || !choices.get(picker.value)?.hrpt || (rule?.enabled && !online);
    action.disabled = !config.meteor?.canControl || (!rule?.enabled && (!config.observerVerified || !online));
  }
  function saveRule(receiver, enabled, button) {
    return command({ op: 'save_rule', rule: {
      min_el_deg: 30, min_peak_deg: satellite.minPeak, lead_sec: 60, tail_sec: 20, priority: satellite.priority,
      antenna_post_id: 'post2',
      ...rule, id: satellite.id, name: satellite.name, enabled, frequency_hz: frequency,
      profile: 'hrpt', receiver, receiver_fallback: false, publish_to_hub: false,
      ...(receiver.startsWith('pluto') ? { receiver_node: 'hub', sample_rate_hz: rule?.receiver === receiver && rule?.sample_rate_hz ? rule.sample_rate_hz : 6000000 } : {}),
    } }, button, () => selection.delete(satellite.id));
  }
  picker.onchange = () => { selection.set(satellite.id, picker.value); updateActions(); };
  action.onclick = () => saveRule(rule?.enabled ? saved : picker.value, !rule?.enabled, action);
  save.onclick = () => saveRule(picker.value, !!rule?.enabled, save);
  updateActions();
  const controls = node('div', null, { class: 'hrpt-controls' });
  controls.append(label, action, save);
  card.append(controls, node('p', 'Автозапись для пролётов с максимумом от ' + (rule?.min_peak_deg ?? satellite.minPeak) + '°. Для наведения откройте карту и выберите пост антенны 2,4 м.'));
  if (!entries.length) {
    card.append(node('p', forecastError ? 'Прогноз недоступен (' + forecastError + ').' : 'В выбранном окне подходящих пролётов нет.'));
    return card;
  }
  const scroll = node('div', null, { class: 'hrpt-scroll' });
  const table = node('table', null, { class: 'hrpt-table' });
  const header = table.createTHead().insertRow();
  for (const title of ['Начало (МСК)', 'Пик (МСК)', 'Конец (МСК)', 'Макс. EL', 'AZ по пролёту', 'Наведение']) header.append(node('th', title, { scope: 'col' }));
  const body = table.createTBody();
  for (const p of entries) {
    const row = body.insertRow();
    if (p === best) row.dataset.best = '';
    for (const value of [fmt(p.aos?.time_utc), fmt(p.tca?.time_utc), fmt(p.los?.time_utc), p.max_el_deg.toFixed(1) + '°',
      [az(p.aos), az(p.tca), az(p.los)].join(' → ')]) row.insertCell().textContent = value;
    const query = new URLSearchParams({ focus: satellite.id, pass: String(Math.round(Date.parse(p.aos.time_utc) / 60000)) });
    row.insertCell().append(node('a', 'На карте', { href: './?' + query }));
  }
  scroll.append(table);
  card.append(scroll);
  return card;
}

function renderJobs() {
  const jobs = (status?.jobs || []).filter((job) => job.profile === 'hrpt');
  const signature = JSON.stringify(jobs);
  if (signature === renderedJobs) return;
  renderedJobs = signature;
  jobDetails.prune(new Set(jobs.map((job) => job.id)));
  $('jobs').replaceChildren(...jobs.map((job) => {
    const article = node('article', null, { class: 'meteor-job' });
    const line = node('p', [fmt(job.started_at || job.start), job.name, states[job.state] || job.state, job.error].filter(Boolean).join(' · '));
    if (job.pass_id && config.meteor?.canDownload && !['starting', 'recording', 'stopping'].includes(job.state)) {
      line.append(' · ', node('a', 'Открыть IQ', { href: './iq-replay?' + new URLSearchParams({ pass: job.pass_id }) }));
    }
    if (job.pass_id && job.images?.length) {
      line.append(' · ', node('a', 'Снимки', { href: './meteor-gallery?' + new URLSearchParams({ pass: job.pass_id }) }));
    }
    if (config.meteor?.canControl && ['starting', 'recording', 'decoding'].includes(job.state)) {
      const stop = node('button', 'Остановить', { class: 'btn secondary' });
      stop.onclick = () => command({ op: 'stop', job_id: job.id }, stop);
      line.append(' ', stop);
    }
    article.append(line);
    jobDetails.attach(article, job, config.meteor?.canDownload);
    return article;
  }));
  if (!jobs.length) $('jobs').textContent = status ? 'Заданий пока нет.' : 'Состояние HUB недоступно.';
}

let liveBusy = false;
async function updateLive() {
  if (liveBusy || document.hidden) return;
  if (!config.observer) { $('live').textContent = 'Координаты станции не настроены.'; return; }
  liveBusy = true;
  try {
    const result = await space.states(satellites.map((s) => s.id), { observer: config.observer, carrier_hz: frequency });
    const byId = new Map((result.objects || []).map((x) => [x.id, x]));
    $('live').replaceChildren(...satellites.map((satellite) => {
      const object = byId.get(satellite.id);
      const look = object?.look;
      if (result.transport?.compute_connected === false ||
          !['fresh', 'aging'].includes(object?.data_quality?.state) || !Number.isFinite(look?.el_deg)) {
        return node('p', satellite.name + ' · нет актуальных координат');
      }
      const text = satellite.name + ' · AZ ' + az(look) + ' · EL ' + look.el_deg.toFixed(1) + '°';
      const doppler = Number.isFinite(look.range_rate_mps) ? -frequency * look.range_rate_mps / 299792458 : null;
      return node('p', text + (look.el_deg < 0 ? ' · под горизонтом' :
        doppler == null ? '' : ' · Доплер ' + (doppler / 1000).toFixed(1) + ' кГц'));
    }));
  } catch (_) { $('live').textContent = 'Текущие координаты недоступны.'; }
  finally { liveBusy = false; }
}

async function refresh() {
  if (refreshing) return;
  refreshing = true;
  $('refresh').disabled = true;
  const options = { hours: Number($('hours').value), min_el_deg: Math.min(89, Number(config.minElevationDeg ?? 5)), step_s: 20, limit: 16, observer: config.observer, carrier_hz: frequency };
  try {
    const [health, ...results] = await Promise.allSettled([
      api.request('status'),
      ...satellites.map((satellite) => config.observer
        ? space.passes(satellite.id, options)
        : Promise.reject(new Error('observer_not_configured'))),
    ]);
    status = health.status === 'fulfilled' ? health.value : null;
    const radios = (status?.receivers || []).filter((r) => r.node === 'hub' && r.hrpt && receiverNames[r.receiver_id]);
    if (!radios.some((r) => r.receiver_id === defaultReceiver.receiver_id)) radios.unshift(defaultReceiver);
    const forecasts = results.map((result) => result.status === 'fulfilled'
      ? (result.value.passes || []).filter((p) => Number.isFinite(p.max_el_deg) && Date.parse(p.los?.time_utc) > Date.now())
      : []);
    const best = forecasts[0].filter((p) => p.max_el_deg >= satellites[0].minPeak && Date.parse(p.aos?.time_utc) > Date.now())
      .reduce((top, p) => !top || p.max_el_deg > top.max_el_deg ? p : top, null);
    $('best').textContent = best
      ? 'Первый тест · M2-4 · ' + fmt(best.aos.time_utc) + ' МСК · максимум ' + best.max_el_deg.toFixed(1) + '°'
      : 'В выбранном окне нет будущего пролёта M2-4 с максимумом от 30°.';
    $('passes').replaceChildren(...satellites.map((satellite, index) => {
      const error = results[index].reason?.message;
      return passCard(satellite, forecasts[index], best, radios, labels[error] || error);
    }));
    renderJobs();
    if (health.status === 'rejected' || status?.hub_meteor?.reachable === false) {
      $('status').textContent = 'Архив и приёмники HUB недоступны. Прогноз показан при доступности ACS Space.';
    } else $('status').textContent = config.observerVerified ? '' : 'Для автозаписи подтвердите координаты станции в ACS Space.';
  } finally {
    refreshing = false;
    $('refresh').disabled = false;
  }
}

await window.ACS?.loadCurrentUser();
window.ACSShell19?.render({ active: 'meteorhrpt' });
if (config.meteor?.canRead) {
  $('hours').onchange = $('refresh').onclick = refresh;
  await Promise.all([refresh(), updateLive(), refreshProfileReceivers()]);
  setInterval(updateLive, 5000);
  setInterval(() => { if (!document.hidden) refresh(); }, 60000);
} else {
  $('status').textContent = configError ? 'Не удалось загрузить настройки ACS Space. Обновите страницу.' : 'Для просмотра требуется право sdr.archive.view.';
  $('refresh').disabled = true;
  profileButton.disabled = true;
  radioPicker.disabled = true;
}

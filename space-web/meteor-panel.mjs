// The map configures a persistent receiver on Space; browser lifetime does not schedule jobs.
export function createMeteorPanel({ apiJson, context }) {
  const $ = id => document.getElementById(id);
  let state = null, currentId = null, busy = false, timer = null, running = false, renderKey = '', pollSequence = 0;
  const labels = { starting: 'Подготовка', recording: 'Приём сигнала', decoding: 'Создание снимков',
    decoded: 'Снимки готовы', no_images: 'Изображений нет', decode_failed: 'Ошибка декодирования',
    failed: 'Ошибка приёма', interrupted: 'Прерван перезапуском ПК', missed: 'Проход пропущен',
    stopping: 'Остановка', cancelled: 'Остановлен' };
  function node(tag, text, cls) { const n = document.createElement(tag); if (text !== undefined) n.textContent = text; if (cls) n.className = cls; return n; }
  // SPACETIME1: the map passes its МСК/UTC formatter; standalone use keeps the browser clock.
  const clock = ms => context().formatTime ? context().formatTime(ms)
    : new Date(ms).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const base = () => String(context().config?.meteor?.apiBase || '/api/v1/space/meteor').replace(/\/$/, '');
  function selectedRule() { return state?.rules?.find(r => r.id === context().id && r.profile !== 'hrpt'); }
  function fill(rule) {
    $('meteor-frequency').value = String(rule?.frequency_hz || 137900000);
    $('meteor-profile').value = rule?.profile || '72k';
    $('meteor-min-el').value = rule?.min_el_deg ?? 5;
    $('meteor-min-peak').value = rule?.min_peak_deg ?? 10;
    $('meteor-lead').value = rule?.lead_sec ?? 60;
    $('meteor-hub').checked = rule?.publish_to_hub || false;
  }
  function update() {
    const c = context(); const panel = $('meteor-panel');
    panel.hidden = !c.config?.meteor?.canRead;
    if (panel.hidden) return;
    const changed = currentId !== c.id; currentId = c.id;
    const rule = selectedRule();
    if (changed) fill(rule);
    const supported = /^satellite:/.test(c.id || '') && (/meteor|метеор/i.test(c.item?.name || '') || !!rule);
    $('meteor-form').hidden = !supported;
    $('meteor-target').textContent = supported ? (c.item?.name || c.id) : 'Выберите «Метеор» на карте';
    $('meteor-toggle').textContent = rule?.enabled ? 'Отключить автоприём' : 'Включить автоприём';
    for (const id of ['meteor-toggle', 'meteor-save', 'meteor-remove']) $(id).disabled = busy || !c.config?.meteor?.canControl || !supported || !state || (!state.configured && !rule?.enabled);
    $('meteor-save').hidden = !rule;
    $('meteor-remove').hidden = !rule;
    $('meteor-hub').disabled = !state?.can_publish_to_hub;
    $('meteor-stop').hidden = !state?.active;
    $('meteor-stop').textContent = state?.active?.state === 'decoding' ? 'Остановить обработку' : 'Остановить приём';
    $('meteor-stop').disabled = busy || !c.config?.meteor?.canControl || state?.active?.state === 'stopping';
    $('meteor-state').textContent = state?.active ? (labels[state.active.state] || state.active.state) + ' · ' + state.active.name
      : state ? (state.configured ? 'Приёмник ожидает проход' : 'Приёмник на ПК ещё не настроен') : 'Проверяю приёмник…';
    $('meteor-computer').textContent = state?.computer ? 'Запись и обработка: ' + state.computer : 'Запись и обработка на ПК Space';
    $('meteor-shared').textContent = 'Общий приёмник · правил включено: ' + (state?.rules?.filter(x => x.enabled).length || 0);
    const plans = $('meteor-plans'); plans.replaceChildren();
    for (const p of (rule?.next_passes || []).slice(0, 3)) plans.append(node('li', clock(p.start) + ' · максимум ' + p.max_el_deg.toFixed(1) + '°'));
    if (!plans.children.length) plans.append(node('li', rule?.enabled ? (rule.prediction_error || 'Рассчитываю ближайшие проходы…') : 'Включите автоприём для этого спутника.'));
    const jobs = (state?.jobs || []).filter(j => !supported || j.object_id === c.id).slice(0, 6);
    const key = JSON.stringify(jobs.map(j => [j.id, j.state, j.pass_id, j.images, j.error, j.hub]));
    if (key !== renderKey) {
      renderKey = key; const root = $('meteor-results'); root.replaceChildren();
      for (const job of jobs) {
        const article = node('article', undefined, 'meteor-result');
        article.append(node('strong', (labels[job.state] || job.state) + ' · ' + clock(job.started_at || job.start)), node('small', job.name));
        if (job.error) article.append(node('small', job.error, 'meteor-error'));
        if (job.hub?.enabled) article.append(node('small', job.hub.state === 'failed' ? 'Копия на HUB прервана; локальная запись сохранена' : 'Копия сигнала на HUB: ' + job.hub.state));
        for (const image of (job.images || []).slice(0, 3)) {
          // B237: Space-made preview; the link opens the gallery viewer on this picture.
          const url = base() + '/images/' + encodeURIComponent(job.pass_id) + '/' + image.image;
          const link = node('a'); link.href = './meteor-gallery?pass=' + encodeURIComponent(job.pass_id) + '&image=' + image.image;
          link.target = '_blank'; link.rel = 'noopener';
          const img = node('img'); img.src = url + '?thumb=1&w=320'; img.loading = 'lazy'; img.alt = image.name;
          link.append(img, node('small', image.name)); article.append(link);
        }
        root.append(article);
      }
    }
  }
  async function poll() {
    if (!running || !context().config?.meteor?.canRead) return;
    try {
      const sequence = ++pollSequence;
      const fresh = await apiJson(base() + '/status');
      if (sequence !== pollSequence) return;
      state = fresh;
      $('meteor-notice').textContent = state.error || 'Правило действует в фоне, даже когда карта закрыта.';
      update();
    } catch (e) { $('meteor-state').textContent = 'ПК приёмника недоступен'; $('meteor-notice').textContent = e.code || e.message; }
  }
  async function command(command) {
    if (busy) return;
    busy = true; pollSequence++; update();
    try {
      await apiJson(base() + '/control', { method: 'POST', body: JSON.stringify(command) });
      await poll();
      fill(selectedRule());
    } catch (e) { $('meteor-notice').textContent = e.code || e.message; }
    finally { busy = false; update(); }
  }
  function save(enabled) {
    const c = context(), old = selectedRule();
    command({ op: 'save_rule', rule: { id: c.id, name: c.item?.name || c.id, enabled,
      frequency_hz: Number($('meteor-frequency').value), profile: $('meteor-profile').value,
      min_el_deg: Number($('meteor-min-el').value), min_peak_deg: Number($('meteor-min-peak').value),
      lead_sec: Number($('meteor-lead').value), tail_sec: old?.tail_sec ?? 15, priority: old?.priority ?? 10,
      receiver: old?.receiver, receiver_node: old?.receiver_node,
      receiver_priority: old?.receiver_priority, receiver_fallback: old?.receiver_fallback,
      observer: old?.observer || c.config.observer, publish_to_hub: $('meteor-hub').checked } });
  }
  $('meteor-toggle').onclick = () => save(!selectedRule()?.enabled);
  $('meteor-save').onclick = () => save(!!selectedRule()?.enabled);
  $('meteor-remove').onclick = () => command({ op: 'remove_rule', id: context().id });
  $('meteor-stop').onclick = () => state?.active && command({ op: 'stop', job_id: state.active.id });
  return { update, start() { if (running) return; running = true; poll(); timer = setInterval(poll, 5000); },
    stop() { running = false; clearInterval(timer); } };
}

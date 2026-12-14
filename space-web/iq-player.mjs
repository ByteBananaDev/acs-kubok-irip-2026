const errors = {
  forbidden: 'Для просмотра IQ требуется доступ оператора.',
  meteor_iq_deleted: 'IQ отсутствует в архиве.',
  meteor_file_not_found: 'На узле недоступен просмотр этой записи.',
  replay_numpy_unavailable: 'На HUB отсутствует NumPy для расчёта спектра.',
  replay_missing_tuning_or_samples: 'У записи отсутствуют параметры настройки или слишком мало отсчётов.',
  replay_recording_active: 'Дождитесь завершения записи.',
  sdr_record_running: 'Дождитесь завершения записи.',
  sdr_recording_not_found: 'Запись не найдена на HUB.',
  hub_meteor_offline: 'Архив Meteor на HUB недоступен.',
  hub_meteor_unavailable: 'Архив Meteor на HUB недоступен.',
  hub_archive_unavailable: 'Архив IQ на HUB недоступен.',
  invalid_recording_file: 'Для просмотра WebSDR нужно обновить ACS-Space.',
  replay_display_unavailable: 'Не удалось открыть интерфейс WebSDR.',
  replay_invalid_response: 'Сервис вернул неполные данные спектра.',
  replay_busy: 'HUB занят расчётом спектра. Повторите попытку.',
};
export const iqReplayError = (error) => errors[error.message] || 'Ошибка загрузки (' + error.message + ')';

export function mountIqPlayer(root) {
  root.innerHTML = `<p data-iq="status" class="iq-status" role="status"></p>
    <section data-iq="player" class="iq-player" hidden>
      <div class="rx-row rx-actions iq-controls">
        <button class="btn" data-iq="play">Воспроизвести</button>
        <label class="rx-field sel"><span>Скорость воспроизведения</span><select data-iq="speed">
          <option value="0.25">¼×</option><option value="0.5">½×</option><option value="1" selected>1×</option>
          <option value="2">2×</option><option value="4">4×</option>
        </select></label>
        <a class="btn secondary" data-iq="download" download hidden>Скачать IQ</a>
      </div>
      <label class="rx-field iq-seek"><span data-iq="time"></span><span class="range">
        <input type="range" data-iq="seek" min="0" step="0.01" aria-label="Позиция в записи">
      </span></label>
      <div data-iq="display"></div>
    </section>`;
  const $ = (name) => root.querySelector('[data-iq="' + name + '"]');
  const message = (error) => { $('status').textContent = iqReplayError(error); };
  let client, path, display;
  let info, generation = 0, controller, playing = false, buffering = false;
  let frames = [], position = 0, timer = 0;

  const time = (seconds) => Math.floor(seconds / 60) + ':' + (seconds % 60).toFixed(1).padStart(4, '0');

  function playState(state) {
    playing = state;
    clearTimeout(timer);
    $('play').textContent = state ? 'Пауза' : 'Воспроизвести';
  }

  function show(frame) {
    display.push(frame);
    $('seek').value = frame.t_s;
    $('time').textContent = time(frame.t_s) + ' / ' + time(info.duration_s);
  }

  async function fill(at, version) {
    const part = await client.request(path + '?' + new URLSearchParams({ at: at.toFixed(6) }), { signal: controller.signal });
    if (version !== generation) return false;
    if (!Array.isArray(part.frames) || !part.frames.length || !Number.isFinite(part.next_at)) throw new Error('replay_invalid_response');
    frames = part.frames;
    position = part.next_at;
    return true;
  }

  async function advance(version) {
    if (!playing || version !== generation || buffering) return;
    const begun = performance.now();
    try {
      if (!frames.length && position < info.duration_s) {
        buffering = true;
        try { if (!await fill(position, version)) return; }
        finally { if (version === generation) buffering = false; }
      }
      if (!playing || version !== generation) return;
      if (!frames.length) { playState(false); return; }
      show(frames.shift());
      timer = setTimeout(() => advance(version), Math.max(0, info.frame_step_s * 1000 / Number($('speed').value) - (performance.now() - begun)));
    } catch (error) { if (version === generation) { playState(false); message(error); } }
  }

  async function seek(at) {
    const version = ++generation;
    controller?.abort();
    controller = new AbortController();
    buffering = true;
    display?.reset();
    frames = [];
    clearTimeout(timer);
    try {
      const begin = Math.min(at, Math.max(0, info.duration_s - Math.max(0.000002, 1 / info.sample_rate)));
      if (!await fill(begin, version)) return;
      $('status').textContent = '';
      show(frames.shift());
      buffering = false;
      advance(version);
    } catch (error) {
      if (version === generation) { buffering = false; playState(false); message(error); }
    }
  }

  async function open(nextClient, nextPath, downloadHref = null) {
    const version = ++generation;
    controller?.abort();
    controller = new AbortController();
    playState(false);
    buffering = false;
    info = undefined;
    display?.close();
    display = null;
    $('player').hidden = $('download').hidden = true;
    client = nextClient;
    path = nextPath;
    $('status').textContent = 'Загрузка параметров записи…';
    try {
      const meta = await client.request(path, { signal: controller.signal });
      if (version !== generation) return;
      if (!Number.isFinite(meta.duration_s) || !Number.isFinite(meta.center_hz) ||
          !Number.isFinite(meta.sample_rate) || meta.sample_rate <= 0 || meta.fft_size !== 1024) {
        throw Error('replay_invalid_response');
      }
      if (!window.ACSSDRArchive) throw Error('replay_display_unavailable');
      const nextDisplay = await window.ACSSDRArchive.mount($('display'), meta);
      if (version !== generation) { nextDisplay.close(); return; }
      display = nextDisplay;
      info = meta;
      $('seek').max = info.duration_s;
      $('player').hidden = false;
      $('download').hidden = !downloadHref;
      if (downloadHref) $('download').href = downloadHref; else $('download').removeAttribute('href');
      await seek(0);
    } catch (error) { if (version === generation) message(error); }
  }

  $('seek').onchange = () => seek(Number($('seek').value));
  $('play').onclick = () => {
    playState(!playing);
    if (!playing) return;
    if (!buffering && !frames.length && position >= info.duration_s) seek(0);
    else advance(generation);
  };
  function close() {
    generation++;
    controller?.abort();
    playState(false);
    info = undefined;
    display?.close();
    display = null;
    frames = [];
    $('status').textContent = '';
    $('player').hidden = $('download').hidden = true;
  }
  return { open, close };
}

import { AcsSpaceClient } from './acs-space-client.mjs';
import { mountIqPlayer } from './iq-player.mjs';

const api = new AcsSpaceClient({ base: '/api/v1/space/meteor' });
const liveStates = new Set(['awaiting_hub', 'starting', 'recording', 'stopping']);
const number = (value) => Number.isFinite(value) ? value.toLocaleString('ru-RU', { maximumFractionDigits: 3 }) : null;
const measure = (value, unit) => Number.isFinite(value) ? number(value) + ' ' + unit : null;

function facts(job) {
  const applied = job.receiver_applied || {};
  return [
    ['Приёмник', job.receiver_id],
    ['Целевая частота', job.target_frequency_hz || job.frequency_hz ? measure((job.target_frequency_hz || job.frequency_hz) / 1e6, 'МГц') : null],
    ['Частота гетеродина', job.hardware_lo_hz ? measure(job.hardware_lo_hz / 1e6, 'МГц') : null],
    ['Частота дискретизации', measure((applied.sample_rate ?? job.sample_rate) / 1e6, 'MS/s')],
    ['Формат IQ', job.record_format?.toUpperCase()],
    ['Длительность IQ', measure(job.quality?.duration_s, 'с')],
    ['Записано отсчётов', number(job.sample_count)],
    ['Кадры CADU', measure(job.decoder_cadu_bytes, 'байт')],
    ['Усиление', measure(applied.gain_db ?? job.gain_staging?.final_gain_db, 'дБ')],
    ['Потеря отсчётов', number(job.capture_health?.gateway_dropped_samples)],
    ['Пик SNR', measure(job.decoder_signal?.peak_snr_db ?? job.quality?.peak_snr_db, 'дБ')],
    ['Причина', job.error || job.reason],
  ].filter(([, value]) => value != null && value !== '');
}

export function meteorJobDetails() {
  let current;
  return {
    attach(container, job, canReplay) {
      if (current?.id === job.id) {
        current.update(job, canReplay);
        container.append(current.element);
        return;
      }
      const details = document.createElement('details');
      details.className = 'job-detail';
      const summary = document.createElement('summary');
      summary.textContent = 'Подробнее';
      const content = document.createElement('div'), list = document.createElement('dl'), mount = document.createElement('div');
      content.className = 'job-detail-body';
      content.append(list, mount);
      details.append(summary, content);
      container.append(details);
      let player, openedPass;
      function update(nextJob, allowed) {
        job = nextJob;
        canReplay = allowed;
        const items = facts(job).flatMap(([label, value]) => {
          const title = document.createElement('dt'), datum = document.createElement('dd');
          title.textContent = label;
          datum.textContent = value;
          return [title, datum];
        });
        list.replaceChildren(...items);
        const pass = canReplay && !liveStates.has(job.state) ? job.pass_id : null;
        if (pass && pass !== openedPass) {
          player ??= mountIqPlayer(mount);
          const route = 'passes/' + encodeURIComponent(pass);
          player.open(api, route + '/replay', api.base + '/' + route + '/iq');
          openedPass = pass;
        } else if (!pass && openedPass) {
          player.close();
          openedPass = null;
        }
      }
      details.addEventListener('toggle', () => {
        if (!details.open) {
          player?.close();
          openedPass = null;
          if (current?.element === details) current = undefined;
          return;
        }
        if (current?.element && current.element !== details) current.element.open = false;
        current = { id: job.id, element: details, update };
        update(job, canReplay);
      });
    },
    prune(ids) {
      if (current && !ids.has(current.id)) current.element.open = false;
    },
  };
}

// Explain absent Meteor jobs without manufacturing historical recordings.
// The pass-history list is not itself a scheduler: planned and filtered
// overpasses must be labelled differently from completed IQ capture jobs.
const MODE = mode => mode === 'hrpt' ? 'HRPT' : 'LRPT';
const isMode = (job,mode) => (job?.profile === 'hrpt') === (mode === 'hrpt');
const fmtPeak = x => Number(x).toLocaleString('ru-RU',{maximumFractionDigits:1});
export function missingPassStatus(group,mode,rule,schedule=[]) {
  if (!rule) return 'Правило ' + MODE(mode) + ' не создано';
  if (rule.enabled !== true) return MODE(mode) + ' выключен';
  const peer = (group?.jobs || []).find(job => job?.max_el_deg != null && Number.isFinite(Number(job.max_el_deg)));
  const peak = peer ? Number(peer.max_el_deg) : null;
  const threshold = Number(rule.min_peak_deg ?? (mode === 'hrpt' ? 30 : 10));
  if (peak != null && peak < threshold)
    return 'Пропуск: пик ' + fmtPeak(peak) + '° ниже порога ' + fmtPeak(threshold) + '°';
  const aos = (group?.jobs||[]).find(j => Number.isFinite(Number(j.aos)))?.aos;
  const planned = Number.isFinite(Number(aos)) && aos != null ?
    schedule.find(row => row?.object_id === group.object_id && isMode(row,mode) &&
      Math.abs(Number(row.aos) - Number(aos)) <= 180000) : null;
  if (planned?.state === 'conflict') return 'Конфликт расписания: ' + (planned.conflict_with || 'занят SDR');
  if (planned) return planned.state === 'planned' ? 'Задание запланировано (ожидает AOS)' :
    'Статус плана: ' + String(planned.state || 'неизвестен');
  if (rule.prediction_error) return 'Ошибка прогноза: ' + String(rule.prediction_error);
  const info = rule.plan_diagnostics;
  if (info?.state === 'below_min_peak') return 'На 24 ч нет пролётов выше порога ' + fmtPeak(threshold) + '°';
  if (info?.state === 'no_passes') return 'На 24 ч подходящих пролётов не найдено';
  if (info?.state === 'too_long') return 'Пролёт превышает лимит длительности записи';
  if (info?.state === 'invalid_window') return 'Ошибка времени окна пролёта';
  return 'Для этого пролёта задание ' + MODE(mode) + ' не создавалось';
}
export function rulePlanStatus(rule,receiver) {
  if (!rule) return 'Правило не создано';
  if (!rule.enabled) return 'Автоприём выключен';
  if (rule.prediction_error) return 'Ошибка прогноза: ' + rule.prediction_error;
  const next = (rule.next_passes||[]).find(p => Number(p.end) >= Date.now());
  const device = receiver ? (receiver.state === 'ONLINE' ? '' :
    ' · SDR ' + (receiver.reason_text || receiver.reason || receiver.state || 'недоступен')) : '';
  if (next) return 'Следующая запись: ' + new Date(Number(next.start)).toLocaleString('ru-RU') +
    ' · пик ' + fmtPeak(next.max_el_deg) + '°' + device;
  const diag=rule.plan_diagnostics;
  if (diag?.state==='below_min_peak')
    return 'Нет записи: все ' + diag.below_min_peak + ' пролётов ниже пика ' +
      fmtPeak(diag.min_peak_deg) + '°' + device;
  if (diag?.state==='no_passes') return 'На ближайшие 24 ч пролётов нет' + device;
  if (diag?.state==='prediction_error') return 'Прогноз недоступен: ' + String(diag.error || '') + device;
  return 'Расписание рассчитывается' + device;
}

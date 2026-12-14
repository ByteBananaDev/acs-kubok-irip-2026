// UI rates mirror receiver-side validation. Do not show unsupported choices
// or claim that a configured sample rate was actually achieved before capture.
export const RATE_OPTIONS = Object.freeze({
  hrpt: Object.freeze({
    rspdx: Object.freeze([6000000, 8000000, 10000000]),
    hackrf: Object.freeze([8000000]),
    rtl_sdr: Object.freeze([2400000, 3200000]),
    pluto: Object.freeze([2400000, 3200000, 4000000, 5000000, 6000000, 8000000, 10000000, 12000000, 16000000, 20000000]),
  }),
  lrpt: Object.freeze({
    rspdx: Object.freeze([2000000, 2400000, 3200000]),
    hackrf: Object.freeze([2000000]),
    rtl_sdr: Object.freeze([1024000, 2048000, 2400000, 3200000]),
    pluto: Object.freeze([2400000, 3200000, 4000000, 5000000, 6000000, 8000000, 10000000, 12000000, 16000000, 20000000]),
  }),
});
export function meteorFamily(id, receivers=[]) {
  const item=receivers.find(r=>r.receiver_id===id);
  if(item?.family) return item.family;
  if(/^rspdx/.test(id)) return 'rspdx';
  if(/^rtl_sdr/.test(id)) return 'rtl_sdr';
  if(/^hackrf/.test(id)) return 'hackrf';
  if(/^pluto/.test(id)) return 'pluto';
  return null;
}
export function meteorRates(family,mode) {
  return RATE_OPTIONS[mode==='hrpt'?'hrpt':'lrpt'][family]||[];
}
export function rateDescription(hz) {
  return (hz/1e6).toLocaleString('ru-RU',{maximumFractionDigits:3})+' MS/s';
}

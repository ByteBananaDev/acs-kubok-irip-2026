// B330 — source-verified on-air defaults for Meteor-M2-3 / Meteor-M2-4.
// This is an *operator-selectable* profile, not an auto-enabled recording rule.
// User-set gain, antenna, saved frequency and receiver priorities are never
// overwritten by rendering this catalog.
const OBJECTS = Object.freeze({
  'satellite:57166': 'METEOR-M2 3',
  'satellite:59051': 'METEOR-M2 4',
});
const COMMON = Object.freeze({
  lrpt: Object.freeze({
    frequency_hz: 137900000,
    alternate_frequency_hz: 137100000,
    profile: '72k',
    pipeline: 'meteor_m2-x_lrpt',
    symbolrate: 72000,
    decoder_modulation: 'OQPSK',
    dc_block: true,
    iq_swap_first: false,
    rs_usecheck: true,
    // B375: Pluto+ 192.168.77.100 on the QFH antenna.
    receiver: 'pluto',
    receiver_node: 'hub',
    recommended_sample_rate: 2400000,
    recommended_format: 'cs16',
    nominal_lrpt_width_hz: 150000,
    min_el_deg: 5, min_peak_deg: 10, lead_sec: 60, tail_sec: 15,
  }),
  hrpt: Object.freeze({
    frequency_hz: 1700000000,
    profile: 'hrpt',
    pipeline: 'meteor_hrpt',
    dc_block: true,
    iq_swap_first: false,
    // B375: Pluto+ 192.168.77.101 on the 2.4 m dish (Post2). It is recorded
    // on the HUB as 12-bit CS16; Post2 tracks the same pass automatically.
    // AOS/LOS are taken at 30 deg, so only the part above 30 deg is tracked
    // and recorded.
    receiver: 'pluto_rx2',
    receiver_node: 'hub',
    recommended_sample_rate: 6000000,
    recommended_format: 'cs16',
    recommended_if_bandwidth_hz: 4800000,
    polarization: 'RHCP',
    min_el_deg: 30, min_peak_deg: 30, lead_sec: 60, tail_sec: 20,
    antenna_post_id: 'post2',
  }),
});
export const VERIFIED_METEOR_IDS = Object.freeze(Object.keys(OBJECTS));
export function meteorPreset(id, mode) {
  if (!Object.hasOwn(OBJECTS, id) || !Object.hasOwn(COMMON, mode)) return null;
  return { ...COMMON[mode], object_id: id, name: OBJECTS[id],
    priority: id === 'satellite:59051' && mode === 'hrpt' ? 20 : 10 };
}
export function meteorPresetSummary(preset) {
  if (!preset) return '';
  return preset.profile === 'hrpt'
    ? '1700.000 МГц · Meteor HRPT · Pluto+ .101 на антенне 2,4 м (Post2) · 6 MS/s · CS16 · RHCP · сопровождение и запись выше 30°'
    : '137.900 МГц · Meteor M2-x LRPT 72k · OQPSK · DC Block · Pluto+ .100 на QFH · 2.4 MS/s CS16; резервная частота 137.100 МГц';
}

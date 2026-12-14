'use strict';
// B347: read-only annotations for the Scout. Source baselines copied from the
// canonical Space Compute meteor-presets.js; these are NEVER passed to
// Meteor.save_rule, receiver control, SatDump CLI, or Tracking.
const NAMES=Object.freeze({
 'satellite:59051':'Meteor M2-4', 'satellite:57166':'Meteor M2-3',
 'satellite:43689':'MetOp-C', 'satellite:38771':'MetOp-B',
});
const LRPT=Object.freeze({frequency_hz:137900000,pipeline:'meteor_m2-x_lrpt',
 receiver:'pluto',receiver_node:'hub',min_el_deg:5,min_peak_deg:10});
const HRPT=Object.freeze({frequency_hz:1700000000,pipeline:'meteor_hrpt',
 receiver:'rspdx',receiver_node:'space',antenna_post_id:'post2',
 min_el_deg:10,min_peak_deg:30});
const METOP=Object.freeze({frequency_hz:1701300000,pipeline:'metop_ahrpt',
 receiver:'rspdx',receiver_node:'space',antenna_post_id:'post2',
 min_el_deg:10,min_peak_deg:30});
function meteorPreset(id,mode){
 if(!['satellite:59051','satellite:57166'].includes(id))return null;
 if(!['hrpt','lrpt'].includes(mode))return null;
 return {name:NAMES[id],...(mode==='hrpt'?HRPT:LRPT)};
}
function otherSatellitePreset(id,mode){
 if(!['satellite:43689','satellite:38771'].includes(id)||mode!=='hrpt')return null;
 return {name:NAMES[id],...METOP};
}
module.exports={meteorPreset,otherSatellitePreset};

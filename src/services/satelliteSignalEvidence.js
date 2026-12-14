'use strict';
// B347: index EXISTING Meteor/Space/HUB recordings. No IQ copying, tuning,
// SDR ownership, tracking requests or decoder process spawn is done here.
// Signal/no-signal is never inferred from the satellite orbit or AI opinion.
const db=require('../db');
const space=require('../space/internalClient');
const hub=require('../space/hubMeteor');
const MAX_ROWS=500,KEEP_MS=30*86400000;
let initialized=false,lastResult=null,lastAt=0,inFlight=null;
function init(){
  if(initialized)return;
  db.exec(`CREATE TABLE IF NOT EXISTS satellite_scout_evidence (
    job_key TEXT PRIMARY KEY, object_id TEXT, profile TEXT, receiver_id TEXT,
    pass_id TEXT, source_node TEXT, job_state TEXT, signal_verdict TEXT NOT NULL,
    rf_snr_db REAL, decoder_synced INTEGER, decoded_images INTEGER,
    measurement_basis TEXT NOT NULL, decoder_error TEXT,
    evidence_json TEXT NOT NULL, first_seen_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS satellite_scout_evidence_when
    ON satellite_scout_evidence(updated_at DESC);`);
  initialized=true;
}
function finite(v){return typeof v==='number'&&Number.isFinite(v)?v:null;}
function classify(job){
  const state=String(job?.state||'unknown').toLowerCase();
  const signal=job?.decoder_signal&&typeof job.decoder_signal==='object'?job.decoder_signal:{};
  const quality=job?.quality&&typeof job.quality==='object'?job.quality:{};
  const images=Math.max(Array.isArray(job?.images)?job.images.length:0,
    Math.max(0,Math.min(10000,Number(quality.images)||0)));
  const cadu=finite(job?.decoder_cadu_bytes);
  const decoded=state==='decoded' && images>0;
  const sync=signal.deframer_synced===true||signal.viterbi_synced===true||cadu>0||
    (finite(quality.lock_s)!==null&&quality.lock_s>0);
  // The two values have different physical meanings. Never prefer signal
  // present merely from receiver gain/noise without a real measurement.
  const rfSnr=finite(job?.max_band_snr_db)??finite(quality.peak_snr_db);
  const decoderSnr=finite(signal.peak_snr_db);
  const snr=rfSnr??decoderSnr;
  let signalVerdict='not_measured',basis='no_radio_measurement';
  if(decoded){signalVerdict='decoded_confirmed';basis='satdump_output_images';}
  else if(sync){signalVerdict='demod_lock_detected';basis='satdump_frame_or_demod_sync';}
  else if((snr!==null&&snr>=6) || (quality.verdict==='no_lock_with_signal'&&snr!==null&&snr>=3)){
    signalVerdict='rf_candidate_unverified';
    basis=finite(job?.max_band_snr_db)!==null?'recorded_iq_band_snr':
      finite(quality.peak_snr_db)!==null?'archived_iq_band_snr':'satdump_probe_snr';
  }
  else if(state==='no_lock'||state==='no_images'){signalVerdict='no_decoder_lock';basis='decoder_failed_to_lock';}
  else if(['failed','missed','interrupted','cancelled'].includes(state)){
    signalVerdict='capture_or_decode_failed';basis='job_state_without_confirmed_signal';
  }else if(['recorded','awaiting_hub','decoding','probing'].includes(state)){
    signalVerdict='iq_recorded_unverified';basis='recorded_or_processing_job';
  }
  return {signal_verdict:signalVerdict,measurement_basis:basis,
    rf_snr_db:snr,decoder_synced:sync,decoded_images:images,
    // Stated confidence is never a fabricated numerical probability.
    satellite_identity_confirmed:false,
    note:decoded?'Decoder produced images; this does not independently prove satellite identity.':
      sync?'Frame/demod lock observed; satellite identity still requires independent protocol verification.':
      snr!==null&&snr>=6?'RF energy was detected, but it may be interference or another transmitter.':
      'No verified radio signal classification is available.'};
}
function normalize(job,source,at){
  const key=String(job?.id||'');
  if(!/^[a-zA-Z0-9_-]{1,96}$/.test(key))return null;
  const objectId=String(job?.object_id||'');
  if(!/^satellite:[1-9]\d{0,8}$/.test(objectId))return null;
  const verdict=classify(job);
  const pass=String(job.pass_id||'');
  const sourceNode=String(job.node||source||'unknown').slice(0,24);
  const passId=/^[A-Za-z0-9_-]{1,96}$/.test(pass)?pass:null;
  return {job_key:sourceNode+':'+key,object_id:objectId,
    profile:String(job.profile||'unknown').slice(0,30),
    receiver_id:String(job.receiver_id||job.receiver||'').slice(0,64),
    pass_id:passId,source_node:sourceNode,
    job_state:String(job.state||'unknown').slice(0,50),
    ...verdict,decoder_error:String(job.decoder_error||job.error||'').slice(0,200)||null,
    collected_at:at};
}
function store(rows,at){
  init();
  const insert=db.prepare(`INSERT INTO satellite_scout_evidence
    (job_key,object_id,profile,receiver_id,pass_id,source_node,job_state,
     signal_verdict,rf_snr_db,decoder_synced,decoded_images,
     measurement_basis,decoder_error,evidence_json,first_seen_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(job_key) DO UPDATE SET
      pass_id=COALESCE(excluded.pass_id,satellite_scout_evidence.pass_id),
      job_state=excluded.job_state,signal_verdict=excluded.signal_verdict,
      rf_snr_db=excluded.rf_snr_db,decoder_synced=excluded.decoder_synced,
      decoded_images=excluded.decoded_images,measurement_basis=excluded.measurement_basis,
      decoder_error=excluded.decoder_error,evidence_json=excluded.evidence_json,
      updated_at=excluded.updated_at`);
  db.transaction(()=>{
    for(const r of rows)insert.run(r.job_key,r.object_id,r.profile,r.receiver_id,
      r.pass_id,r.source_node,r.job_state,r.signal_verdict,r.rf_snr_db,
      r.decoder_synced?1:0,r.decoded_images,r.measurement_basis,r.decoder_error,
      JSON.stringify({basis:r.measurement_basis,note:r.note,
        satellite_identity_confirmed:false,read_only:true}),at,at);
    db.prepare('DELETE FROM satellite_scout_evidence WHERE updated_at < ?').run(at-KEEP_MS);
    db.prepare('DELETE FROM satellite_scout_evidence WHERE job_key NOT IN (SELECT job_key FROM satellite_scout_evidence ORDER BY updated_at DESC LIMIT ?)').run(MAX_ROWS);
  })();
}
function rows(limit=100){
  init();
  const n=Math.max(1,Math.min(200,Number(limit)||100));
  return db.prepare('SELECT * FROM satellite_scout_evidence ORDER BY updated_at DESC,job_key DESC LIMIT ?').all(n)
    .map(r=>({job_key:r.job_key,object_id:r.object_id,profile:r.profile,
      receiver_id:r.receiver_id,pass_id:r.pass_id,source_node:r.source_node,
      job_state:r.job_state,signal_verdict:r.signal_verdict,
      rf_snr_db:r.rf_snr_db,decoder_synced:r.decoder_synced===1,
      decoded_images:r.decoded_images,measurement_basis:r.measurement_basis,
      decoder_error:r.decoder_error,updated_at:r.updated_at,
      evidence:JSON.parse(r.evidence_json||'{}')}));
}
async function refresh({
  fetchStatus=()=>space.postJson('/api/v1/space/meteor/status',{},8000),
  mergeStatus=out=>hub.mergeStatus(out),
  now=Date.now(), save=true
}={}){
  const status=await fetchStatus();
  if(!status||!Array.isArray(status.jobs))throw Error('meteor_jobs_unavailable');
  // Merge already recorded HUB jobs, rather than claiming Space-only coverage.
  const merged=await mergeStatus(status);
  const jobs=Array.isArray(merged?.jobs)?merged.jobs:status.jobs;
  const seen=new Set(),out=[];
  for(const job of jobs.slice(0,100)){
    const row=normalize(job,job?.node||'space',now);
    if(!row||seen.has(row.job_key))continue;
    seen.add(row.job_key);out.push(row);
  }
  if(save)store(out,now);
  return {ok:true,read_only:true,source:'existing_meteor_iq_archive',
    scanned_jobs:jobs.length,indexed:out.length,
    hub_reachable:merged?.hub_meteor?.reachable??null,
    signal_evidence:out};
}
async function latest({force=false}={}){
  const now=Date.now();
  if(!force&&lastResult&&now-lastAt<120000)return lastResult;
  if(inFlight)return inFlight;
  inFlight=refresh().then(result=>{lastResult=result;lastAt=Date.now();return result;})
    .finally(()=>{inFlight=null;});
  return inFlight;
}
module.exports={classify,normalize,refresh,latest,rows,_test:{store}};

#!/usr/bin/env node
'use strict';
// ACS WebSDR control-path check (B233 SDRCONTROLUI1). Run on the VPS:
//
//   node tools/sdr_control_check.js                       # self-test only, no radio change
//   node tools/sdr_control_check.js --receiver hackrf --tune 137100000
//                                                         # 137.9 -> 137.1 -> back, verified
//
// Uses the same modules as the WebSDR API: ACS-SDR-CONTROL-1 signing with the
// VPS secret, Space Relay RPC, Space Compute, receiver gateway. Verification
// reads tuning.center_hz as reported by the gateway (the value you also see
// at http://127.0.0.1:1257/status on the Space PC). Prints request ids that
// match the "[sdr-control]" log lines on every hop. Never prints the secret.
const path = require('node:path');
const fs = require('node:fs');
const ROOT = path.resolve(__dirname, '..');
try { require(path.join(ROOT, 'src/config/env')).load(); } catch (_) {}
const { postJson } = require(path.join(ROOT, 'src/space/internalClient'));
const { signCommand, fingerprint } = require(path.join(ROOT, 'src/space/sdrAuth'));
const { canonicalReceiverId, normalizeControlError } = require(path.join(ROOT, 'src/sdr/control'));

const arg = (n, d) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : d; };
const receiver = canonicalReceiverId(arg('--receiver', 'hackrf'));
const target = arg('--tune', null) ? Math.round(Number(arg('--tune'))) : null;
const waitMs = Number(arg('--wait', 2500));

function secret() {
  const file = String(process.env.ACS_SDR_CONTROL_SECRET_FILE || process.env.ACS_METEOR_CONTROL_SECRET_FILE || '').trim();
  const fromFile = file ? (() => { try { return fs.readFileSync(file, 'utf8').trim(); } catch (_) { return ''; } })() : '';
  return String(process.env.ACS_SDR_CONTROL_SECRET || process.env.ACS_METEOR_CONTROL_SECRET || fromFile || '');
}
const line = (ok, name, text) => console.log(`${ok ? 'OK  ' : 'FAIL'}  ${name.padEnd(26)} ${text || ''}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function status() {
  const r = await postJson('/api/v1/space/sdr/receivers', {}, 6000);
  return { all: r, rx: (r.receivers || []).find((x) => x.receiver_id === receiver) || null };
}
async function freshStatus() {
  const r = await postJson('/api/v1/space/sdr/status', {}, 6000);
  return { all: r, rx: (r.receivers || []).find((x) => x.receiver_id === receiver) || null };
}
async function waitForTuning(hz, timeoutMs = 10000) {
  const end = Date.now() + Math.max(1000, timeoutMs);
  let last = null;
  do {
    try {
      last = (await freshStatus()).rx;
      if (last?.tuning?.center_hz === hz) return last;
    } catch (_) {}
    await sleep(500);
  } while (Date.now() < end);
  return last;
}
async function control(command) {
  const signed = signCommand(secret(), { ...command, user_id: 'cli', receiver_id: receiver });
  try {
    const r = await postJson('/api/v1/space/sdr/control', signed, 12000);
    return { ok: true, rid: signed.request_id, r };
  } catch (e) {
    return { ok: false, rid: signed.request_id, err: normalizeControlError(e) };
  }
}

(async () => {
  let failed = 0;
  const fp = fingerprint(secret());
  line(!!fp, 'VPS control secret', fp ? 'fingerprint ' + fp : 'ACS_SDR_CONTROL_SECRET не задан (sdr_control_not_configured)');
  if (!fp) failed++;
  let st;
  try { st = await status(); line(true, 'Relay + Space Compute', 'ok'); }
  catch (e) { const n = normalizeControlError(e); line(false, 'Relay + Space Compute', `${n.error} (hop ${n.hop})`); process.exit(2); }
  const c = st.all.control;
  if (!c) { line(false, 'Space control report', 'Space Compute старше B233'); failed++; }
  else {
    line(c.configured, 'Space control secret', c.configured ? 'fingerprint ' + c.fingerprint : 'sdr_control_not_configured_on_space');
    if (!c.configured) failed++;
    if (c.configured && fp) { line(c.fingerprint === fp, 'Secrets match', c.fingerprint === fp ? '' : `VPS ${fp} ≠ Space ${c.fingerprint} (sdr_control_auth_failed)`); if (c.fingerprint !== fp) failed++; }
    const skew = Math.round((Number(c.time_ms) - Date.now()) / 1000);
    line(Math.abs(skew) <= 120, 'Clock skew', skew + ' s');
  }
  for (const r of st.all.receivers || []) console.log(`      ${r.receiver_id.padEnd(20)} ${String(r.state).padEnd(14)} ${String(r.activity).padEnd(9)} ${r.tuning?.center_hz ?? '-'} Hz ${r.reason ? '(' + r.reason + ')' : ''}`);
  if (!st.rx) { line(false, 'Receiver ' + receiver, 'не найден на Space'); process.exit(2); }

  const probe = await control({ op: 'kick' });
  line(probe.ok, 'Signed probe (kick)', probe.ok ? 'rid ' + probe.rid : `${probe.err.error} (hop ${probe.err.hop}) rid ${probe.rid}`);
  if (!probe.ok) process.exit(1);

  if (target != null) {
    const original = st.rx.tuning?.center_hz;
    for (const [label, hz] of [['tune', target], ['restore', original]]) {
      if (!Number.isFinite(hz)) continue;
      const res = await control({ op: 'tune', center_hz: hz });
      if (!res.ok) { line(false, `${label} ${hz}`, `${res.err.error} (hop ${res.err.hop}) rid ${res.rid}`); failed++; break; }
      await sleep(Math.min(Math.max(waitMs, 0), 1000));
      const now = await waitForTuning(hz, Math.max(waitMs, 10000));
      const got = now?.tuning?.center_hz;
      line(got === hz, `${label} ${hz} Hz`, `fresh status tuning.center_hz=${got} rid ${res.rid}`);
      if (got !== hz) failed++;
    }
  }
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('sdr_control_check:', e.message); process.exit(2); });

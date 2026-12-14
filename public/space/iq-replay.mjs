import { mountIqPlayer, iqReplayError } from './iq-player.mjs';
import { AcsSpaceClient } from './acs-space-client.mjs';

const $ = (id) => document.getElementById(id);
const api = new AcsSpaceClient({ base: '/api/v1/space/meteor' });
const webSdr = new AcsSpaceClient({ base: '/api/v1/sdr' });
const isSpace = () => $('recording').value.startsWith('space:');
const recordId = () => $('recording').value.replace(/^space:/, '');

const records = new Map();
let cursor;
const player = mountIqPlayer($('player-root'));
const mhz = (hz) => (hz / 1e6).toFixed(6) + ' МГц';
const message = (error) => { $('status').textContent = iqReplayError(error); };

function select() {
  const id = recordId();
  if (!id) {
    player.close();
    $('status').textContent = 'Выберите запись для просмотра.';
    return;
  }
  $('status').textContent = '';
  const space = isSpace();
  const route = (space ? 'space-recordings/' : 'passes/') + encodeURIComponent(id);
  const client = space ? webSdr : api;
  const download = space ? '/download/data' : '/iq';
  return player.open(client, route + '/replay', download ? client.base + '/' + route + download : null);
}

function addRecord(id, label) {
  if (records.has(id)) return;
  records.set(id, label);
  $('recording').add(new Option(label, id));
}

async function loadList() {
  $('more').disabled = true;
  try {
    const q = new URLSearchParams({ all: '1', limit: '50' });
    if (cursor) q.set('before', cursor);
    const result = await api.request('passes?' + q);
    for (const pass of result.passes) {
      if (!pass.baseband_bytes || pass.state === 'recording') continue;
      const label = ['Meteor', pass.name, pass.started_at ? new Date(pass.started_at).toLocaleString('ru-RU') : pass.pass_id,
        pass.format?.toUpperCase()].filter(Boolean).join(' · ');
      addRecord(pass.pass_id, label);
    }
    cursor = result.next_before;
    $('more').hidden = !cursor;
  } finally { $('more').disabled = false; }
}

async function loadWebSdr() {
  const list = await webSdr.request('space-recordings?archive=hub');
  for (const rec of list.recordings || []) {
    if (!['complete', 'partial'].includes(rec.state) || !rec.bytes) continue;
    const label = ['WebSDR', rec.label || rec.hw || rec.receiver_id, new Date(rec.started_utc).toLocaleString('ru-RU'),
      rec.center_hz ? mhz(rec.center_hz) : null].filter(Boolean).join(' · ');
    addRecord('space:' + rec.id, label);
  }
}

$('recording').onchange = select;
$('more').onclick = () => loadList().catch(message);

try {
  const config = await fetch('/space/config.json').then((res) => res.json());
  await window.ACS?.loadCurrentUser();
  window.ACSShell19?.render({ active: 'iqreplay' });
  if (!config.meteor?.canDownload && !config.meteor?.canReplaySpaceSdr) throw new Error('forbidden');
  const params = new URLSearchParams(location.search);
  const pass = params.get('pass');
  const recording = params.get('recording');
  const initial = config.meteor.canDownload && /^[a-zA-Z0-9_-]{1,100}$/.test(pass || '') ? pass
    : config.meteor.canReplaySpaceSdr && /^[0-9]{8}T[0-9]{6}Z_[a-z0-9_]{1,32}_[a-f0-9]{6}$/.test(recording || '') ? 'space:' + recording : null;
  const loads = [];
  if (config.meteor.canDownload) loads.push(loadList());
  if (config.meteor.canReplaySpaceSdr) loads.push(loadWebSdr());
  const results = await Promise.allSettled(loads);
  if (initial) {
    addRecord(initial, initial);
    $('recording').value = initial;
    await select();
  } else {
    const error = results.find((result) => result.status === 'rejected')?.reason;
    if (records.size) $('status').textContent = error ? 'Часть архива недоступна. Остальные записи можно открыть.' : 'Выберите запись для просмотра.';
    else if (error) message(error);
    else $('status').textContent = 'В загруженном списке нет сохранённых записей IQ.';
  }
} catch (error) { message(error); }

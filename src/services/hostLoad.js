'use strict';
// ACS B318 LOADMON1: load and temperatures of the VPS itself (same shape as the
// HUB loadmon "host" block, see components/hub/acs_hub/sysmon.py).
// Read-only, /proc and /sys only; sampled every 10 s in-process, 1-minute
// points for the last 24 h kept in memory and in <data>/loadmon-vps.json.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { monitorEventLoopDelay } = require('node:perf_hooks');

const REAL_FS = new Set(['ext2', 'ext3', 'ext4', 'xfs', 'btrfs', 'f2fs', 'vfat', 'exfat', 'zfs', 'ntfs', 'ntfs3', 'fuseblk']);
const SKIP_IF = /^(lo|veth|docker|br-|tap)/;
const LIMITS = { cpu: [80, 95], nvme: [70, 80], disk: [50, 60], board: [70, 90], other: [80, 100] };

function read(p, d = null) { try { return fs.readFileSync(p, 'utf8').trim(); } catch (_) { return d; } }
function int(v) { const n = Number.parseInt(String(v ?? '').trim(), 10); return Number.isFinite(n) ? n : null; }
const r1 = (v) => (v == null ? null : Math.round(v * 10) / 10);

function cpuTimes(root) {
  const out = {};
  for (const line of String(read(root + '/stat', '')).split('\n')) {
    if (!line.startsWith('cpu')) continue;
    const f = line.trim().split(/\s+/); const v = f.slice(1, 9).map(Number);
    out[f[0]] = [v.reduce((a, b) => a + b, 0), v[3] + v[4]];
  }
  return out;
}

function memory(root) {
  const kv = {};
  for (const line of String(read(root + '/meminfo', '')).split('\n')) { const m = /^(\w+):\s+(\d+)/.exec(line); if (m) kv[m[1]] = Number(m[2]) * 1024; }
  const total = kv.MemTotal || os.totalmem(); const avail = kv.MemAvailable ?? kv.MemFree ?? os.freemem();
  return { total_bytes: total, used_bytes: Math.max(0, total - avail), used_pct: total ? r1(100 * (total - avail) / total) : null,
    swap_total_bytes: kv.SwapTotal || 0, swap_used_bytes: Math.max(0, (kv.SwapTotal || 0) - (kv.SwapFree || 0)) };
}

function disks(root) {
  const out = []; const seen = new Set();
  for (const line of String(read(root + '/mounts', '')).split('\n')) {
    const f = line.split(' ');
    if (f.length < 3 || !REAL_FS.has(f[2]) || seen.has(f[0])) continue;
    const mnt = f[1].replace(/\\040/g, ' ');
    if (mnt.startsWith('/snap') || mnt.startsWith('/boot/efi')) continue;
    seen.add(f[0]);
    if (typeof fs.statfsSync !== 'function') continue;
    try {
      const s = fs.statfsSync(mnt); const total = s.blocks * s.bsize; const used = (s.blocks - s.bfree) * s.bsize; const avail = s.bavail * s.bsize;
      out.push({ mount: mnt, device: f[0], fs: f[2], total_bytes: total, used_bytes: used, free_bytes: avail, used_pct: used + avail ? r1(100 * used / (used + avail)) : null });
    } catch (_) {}
  }
  return out;
}

function netCounters(root) {
  const out = {};
  for (const line of String(read(root + '/net/dev', '')).split('\n').slice(2)) {
    const i = line.indexOf(':'); if (i < 0) continue;
    const name = line.slice(0, i).trim(); if (SKIP_IF.test(name)) continue;
    const f = line.slice(i + 1).trim().split(/\s+/).map(Number);
    out[name] = [f[0], f[8], f[2] + f[10]];
  }
  return out;
}

function kindOf(chip) {
  const c = String(chip || '').toLowerCase();
  if (['coretemp', 'k10temp', 'zenpower', 'cpu_thermal', 'x86_pkg_temp'].includes(c) || c.includes('cpu')) return 'cpu';
  if (c.startsWith('nvme')) return 'nvme';
  if (c === 'drivetemp') return 'disk';
  if (c === 'acpitz' || c.startsWith('pch')) return 'board';
  return 'other';
}

function tempState(t) {
  let [warn, crit] = LIMITS[t.kind] || LIMITS.other;
  if (t.crit_c && t.crit_c > warn) crit = Math.min(crit, t.crit_c);
  if (t.max_c && t.max_c > 30) warn = Math.min(warn, t.max_c);
  return t.temp_c >= crit ? 'crit' : t.temp_c >= warn ? 'warn' : 'ok';
}

function temperatures(sys) {
  const out = []; const base = sys + '/class/hwmon';
  let dirs = []; try { dirs = fs.readdirSync(base).filter((d) => d.startsWith('hwmon')).sort(); } catch (_) {}
  for (const d of dirs) {
    const h = path.join(base, d); const chip = read(h + '/name', d);
    let files = []; try { files = fs.readdirSync(h).filter((f) => /^temp\d+_input$/.test(f)).sort(); } catch (_) {}
    for (const f of files) {
      const n = f.slice(0, -6); const raw = int(read(path.join(h, f)));
      if (raw == null || raw <= -40000 || raw >= 200000) continue;
      const mx = int(read(path.join(h, n + '_max'))); const cr = int(read(path.join(h, n + '_crit')));
      const t = { source: 'hwmon', chip, sensor: read(path.join(h, n + '_label')) || n, temp_c: r1(raw / 1000),
        max_c: mx && mx > 0 && mx < 200000 ? r1(mx / 1000) : null, crit_c: cr && cr > 0 && cr < 200000 ? r1(cr / 1000) : null };
      t.kind = kindOf(chip); t.state = tempState(t); out.push(t);
    }
  }
  return out;
}

class HostSampler {
  constructor({ proc = '/proc', sys = '/sys', now = () => Date.now() } = {}) {
    this.proc = proc; this.sys = sys; this.now = now; this.prevCpu = null; this.prevNet = null; this.prevAt = null;
    try { this.loop = monitorEventLoopDelay({ resolution: 20 }); this.loop.enable(); } catch (_) { this.loop = null; }
  }
  sample() {
    const at = this.now(); const cpuNow = cpuTimes(this.proc); const netNow = netCounters(this.proc);
    const busy = (k) => { const a = this.prevCpu?.[k]; const b = cpuNow[k]; if (!a || !b || b[0] <= a[0]) return null; return r1(100 * (1 - (b[1] - a[1]) / (b[0] - a[0]))); };
    const cores = Object.keys(cpuNow).filter((k) => k !== 'cpu').sort((a, b) => Number(a.slice(3)) - Number(b.slice(3)));
    const cpu = { cores: cores.length || os.cpus().length, busy_pct: this.prevCpu ? busy('cpu') : null,
      per_core_pct: this.prevCpu ? cores.map(busy) : null, load: os.loadavg().map((x) => Math.round(x * 100) / 100) };
    const dt = this.prevAt ? (at - this.prevAt) / 1000 : null;
    const network = Object.keys(netNow).sort().map((name) => {
      const [rx, tx, err] = netNow[name]; const p = this.prevNet?.[name]; const sp = int(read(`${this.sys}/class/net/${name}/speed`));
      return { name, link_mbit_s: sp && sp > 0 ? sp : null, operstate: read(`${this.sys}/class/net/${name}/operstate`), errors: err,
        rx_mbit_s: dt && p ? Math.round(Math.max(0, rx - p[0]) * 8 / dt / 1e4) / 100 : null,
        tx_mbit_s: dt && p ? Math.round(Math.max(0, tx - p[1]) * 8 / dt / 1e4) / 100 : null };
    });
    this.prevCpu = cpuNow; this.prevNet = netNow; this.prevAt = at;
    const mu = process.memoryUsage();
    const lag = this.loop ? { p50_ms: r1(this.loop.percentile(50) / 1e6), p99_ms: r1(this.loop.percentile(99) / 1e6), max_ms: r1(this.loop.max / 1e6) } : null;
    if (this.loop) this.loop.reset();
    return { hostname: os.hostname(), uptime_s: os.uptime(), cpu, memory: memory(this.proc), disks: disks(this.proc), network,
      temps: temperatures(this.sys),
      process: { pid: process.pid, uptime_s: Math.round(process.uptime()), rss_bytes: mu.rss, heap_used_bytes: mu.heapUsed, node: process.version, event_loop: lag } };
  }
}

function hostAlerts(host, { diskWarn = 85, diskCrit = 95, memWarn = 90, memCrit = 97, lagWarnMs = 500 } = {}) {
  const out = []; const add = (level, source, text) => out.push({ level, source, text });
  for (const t of host.temps || []) if (t.state === 'warn' || t.state === 'crit') add(t.state, 'temp', `${t.chip} ${t.sensor}: ${t.temp_c} °C`);
  for (const d of host.disks || []) {
    if (d.used_pct == null) continue;
    if (d.used_pct >= diskCrit) add('crit', 'disk', `Диск ${d.mount} заполнен на ${d.used_pct}% (свободно ${(d.free_bytes / 1024 ** 3).toFixed(1)} ГиБ)`);
    else if (d.used_pct >= diskWarn) add('warn', 'disk', `Диск ${d.mount} заполнен на ${d.used_pct}%`);
  }
  const m = host.memory || {};
  if (m.used_pct != null && m.used_pct >= memCrit) add('crit', 'memory', `Память занята на ${m.used_pct}%`);
  else if (m.used_pct != null && m.used_pct >= memWarn) add('warn', 'memory', `Память занята на ${m.used_pct}%`);
  const lag = host.process?.event_loop;
  if (lag && lag.p99_ms != null && lag.p99_ms >= lagWarnMs) add('warn', 'process', `Сервер ACS отвечает с задержкой (event loop p99 ${lag.p99_ms} мс)`);
  return out;
}

function hottest(host, kind) { const v = (host.temps || []).filter((t) => t.kind === kind).map((t) => t.temp_c); return v.length ? Math.max(...v) : null; }
function sum(rows, key) { const v = rows.map((r) => r[key]).filter((x) => x != null); return v.length ? Math.round(v.reduce((a, b) => a + b, 0) * 100) / 100 : null; }

function sampleRow(host, alerts) {
  const phys = (host.network || []).filter((n) => !n.name.startsWith('wg'));
  const wg = (host.network || []).filter((n) => n.name.startsWith('wg'));
  return { cpu_pct: host.cpu.busy_pct, load1: host.cpu.load?.[0] ?? null, mem_pct: host.memory.used_pct,
    net_rx_mbit: sum(phys, 'rx_mbit_s'), net_tx_mbit: sum(phys, 'tx_mbit_s'), wg_rx_mbit: sum(wg, 'rx_mbit_s'), wg_tx_mbit: sum(wg, 'tx_mbit_s'),
    temp_cpu_c: hottest(host, 'cpu'), temp_nvme_c: hottest(host, 'nvme'), temp_disk_c: hottest(host, 'disk'),
    lag_p99_ms: host.process?.event_loop?.p99_ms ?? null, alerts: alerts.length };
}

function minutePoint(rows, minute) {
  const keys = Object.keys(rows[0] || {});
  const pt = { t: minute * 60 };
  for (const k of keys) {
    const v = rows.map((r) => r[k]).filter((x) => x != null);
    if (!v.length) { pt[k] = null; continue; }
    pt[k] = /^temp_|^alerts$|_max/.test(k) ? Math.max(...v) : r1(v.reduce((a, b) => a + b, 0) / v.length);
  }
  const c = rows.map((r) => r.cpu_pct).filter((x) => x != null);
  pt.cpu_max_pct = c.length ? Math.max(...c) : null;
  return pt;
}

class LoadHistory {
  constructor({ file = null, minutes = 1440 } = {}) { this.file = file; this.minutes = minutes; this.points = []; this.pending = []; this.minute = null; this.load(); }
  load() {
    if (!this.file) return;
    try { const obj = JSON.parse(fs.readFileSync(this.file, 'utf8')); this.points = (obj.points || []).filter((p) => p && Number.isFinite(p.t)).slice(-this.minutes); } catch (_) { this.points = []; }
  }
  save() {
    if (!this.file) return;
    try { fs.mkdirSync(path.dirname(this.file), { recursive: true }); const tmp = this.file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify({ schema: 'ACS-LOAD-1-HISTORY', points: this.points })); fs.renameSync(tmp, this.file); } catch (_) {}
  }
  add(row, nowMs) {
    const minute = Math.floor(nowMs / 60000);
    if (this.minute != null && minute !== this.minute && this.pending.length) {
      this.points.push(minutePoint(this.pending, this.minute));
      const cutoff = (minute - this.minutes) * 60; this.points = this.points.filter((p) => p.t > cutoff); this.pending = [];
    }
    this.minute = minute; this.pending.push(row);
  }
  get(minutes, nowMs = Date.now()) {
    const m = Math.max(1, Math.min(this.minutes, Number(minutes) || this.minutes)); const cutoff = nowMs / 1000 - m * 60;
    return this.points.filter((p) => p.t >= cutoff);
  }
}

class VpsLoadMonitor {
  constructor({ intervalMs = 10000, file = null, sampler = null, now = () => Date.now() } = {}) {
    this.intervalMs = intervalMs; this.now = now; this.sampler = sampler || new HostSampler({ now });
    this.history = new LoadHistory({ file }); this.current = null; this.timer = null; this.lastSave = now();
  }
  step() {
    const at = this.now(); const host = this.sampler.sample(); const alerts = hostAlerts(host);
    const order = { ok: 0, warn: 2, crit: 3 };
    const state = alerts.reduce((s, a) => ((order[a.level] || 0) > (order[s] || 0) ? a.level : s), 'ok');
    this.current = { schema: 'ACS-LOAD-1', node: 'vps', at_ms: at, interval_s: this.intervalMs / 1000, host, services: {}, receivers: {}, plutos: null, alerts, state };
    this.history.add(sampleRow(host, alerts), at);
    if (at - this.lastSave >= 300000) { this.lastSave = at; this.history.save(); }
    return this.current;
  }
  start() {
    if (this.timer) return this;
    try { this.step(); } catch (_) {}
    this.timer = setInterval(() => { try { this.step(); } catch (_) {} }, this.intervalMs); this.timer.unref?.();
    const save = () => this.history.save(); process.once('beforeExit', save); process.once('SIGTERM', save);
    return this;
  }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; this.history.save(); }
  snapshot() { return this.current || this.step(); }
}

let shared = null;
function vpsMonitor() {
  if (!shared) {
    let file = null;
    try { file = path.join(require('../config/paths').dataDir(), 'loadmon-vps.json'); } catch (_) {}
    shared = new VpsLoadMonitor({ file }).start();
  }
  return shared;
}

module.exports = { HostSampler, VpsLoadMonitor, LoadHistory, hostAlerts, vpsMonitor, _internals: { kindOf, tempState, minutePoint, sampleRow } };

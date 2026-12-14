/* ACS B236 AZROUTE: azimuth route check (same rules as the HUB mover, acs_mover/az_route.py).
 * Travel coordinates start at one mechanical stop; every equivalent of the
 * target (target + k*360) inside the travel is a candidate and the closest one
 * wins. The VPS uses it to refuse an unreachable target early; the control page
 * uses it to show the operator which way the antenna will turn and whether the
 * shortest way is blocked by a stop. The HUB plans the real motion itself. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ACSAzRoute = api;
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const FULL = 1296000, HALF = 648000, OUTSIDE_TOLERANCE = 2 * 3600;
  const mod = (a, n) => ((a % n) + n) % n;

  function toTravel(value, travel) {
    if (travel.frame === 'linear') return Math.trunc(value);
    const span = Math.trunc(travel.span_arcsec);
    let d = mod(Math.trunc(value) - Math.trunc(travel.raw_min_arcsec), FULL);
    if (d > span + (FULL - span) / 2) d -= FULL;
    return d;
  }

  function edgeFor(targetT, lo, hi) {
    const gap = (edge) => { const d = mod(targetT - edge, FULL); return Math.min(d, FULL - d); };
    return gap(lo) <= gap(hi) ? lo : hi;
  }

  // -> { ok, route } or { ok:false, error, detail }
  // prefer: same frame as current (continuity); preferTravel: travel coordinate
  // (branch chosen by the pass planner); clamp: tracking waits at the nearest
  // travel edge while the target is in the dead zone.
  function plan(current, target, travel, prefer, { preferTravel = null, clamp = false } = {}) {
    current = Math.trunc(current); target = Math.trunc(target);
    const shortest = mod(target - current + HALF, FULL) - HALF;
    if (!travel || travel.known !== true) {
      return { ok: true, route: { known: false, checked: false, source: null, effective_target_arcsec: target,
        delta_arcsec: target - current, direction: Math.sign(target - current), shortest_delta_arcsec: shortest } };
    }
    const lo = Math.trunc(travel.lo), hi = Math.trunc(travel.hi);
    const curT = toTravel(current, travel);
    const tgtT = travel.frame === 'raw' ? toTravel(target, travel) : target;
    if (curT < lo - OUTSIDE_TOLERANCE || curT > hi + OUTSIDE_TOLERANCE) {
      return { ok: false, error: 'az_position_outside_travel', detail: { current_travel_arcsec: curT, lo, hi, source: travel.source } };
    }
    const candidates = [];
    for (let k = -3; k <= 3; k++) { const c = tgtT + k * FULL; if (c >= lo && c <= hi) candidates.push(c); }
    candidates.sort((a, b) => a - b);
    let clamped = false;
    if (!candidates.length && clamp) { candidates.push(edgeFor(tgtT, lo, hi)); clamped = true; }
    if (!candidates.length) {
      return { ok: false, error: 'az_target_outside_travel', detail: {
        target_travel_arcsec: travel.frame === 'raw' ? mod(tgtT, FULL) : tgtT, lo, hi, source: travel.source, shortest_delta_arcsec: shortest } };
    }
    const ref = preferTravel != null ? Math.trunc(preferTravel) : prefer == null ? curT : curT + (Math.trunc(prefer) - current);
    let chosen = candidates[0];
    for (const c of candidates) {
      const a = Math.abs(c - ref), b = Math.abs(chosen - ref);
      if (a < b || (a === b && Math.abs(c - curT) < Math.abs(chosen - curT))) chosen = c;
    }
    const delta = chosen - curT;
    const longway = shortest > 0 ? shortest - FULL : shortest < 0 ? shortest + FULL : 0;
    const shortestOk = shortest === 0 || (curT + shortest >= lo && curT + shortest <= hi);
    const longOk = longway !== 0 && curT + longway >= lo && curT + longway <= hi;
    const kind = clamped ? 'clamped' : delta === 0 ? 'none' : delta === shortest ? 'shortest' : delta === longway ? 'long' : 'multi_turn';
    return { ok: true, route: {
      known: true, checked: true, source: travel.source || null, frame: travel.frame, lo, hi,
      current_travel_arcsec: curT, target_travel_arcsec: chosen,
      effective_target_arcsec: current + delta, delta_arcsec: delta, direction: Math.sign(delta),
      shortest_delta_arcsec: shortest, shortest_feasible: shortestOk, long_delta_arcsec: longway, long_feasible: longOk, route: kind,
    } };
  }

  // Domain of the control page / VPS ('physical' | anything else = controller scale).
  function travelFor(azTravel, domain) {
    if (!azTravel || typeof azTravel !== 'object') return null;
    return domain === 'physical' ? azTravel.physical || null : azTravel.cuac_raw || null;
  }
  function currentFor(pcOrAxis, domain) {
    const v = domain === 'physical' ? pcOrAxis.az_arcsec ?? pcOrAxis.position_arcsec
      : pcOrAxis.az_wire_arcsec ?? pcOrAxis.wire_arcsec ?? pcOrAxis.az_arcsec ?? pcOrAxis.position_arcsec;
    return Number.isFinite(Number(v)) && v !== null ? Number(v) : null;
  }

  const SOURCE_TEXT = {
    coordinate_profile: 'механические пределы профиля', control_policy: 'границы хода из настроек HUB',
    calibration_model: 'калибровка AZ', limit_switches: 'положения концевиков', calibration_candidate: 'черновик калибровки AZ',
  };
  const deg = (a) => (a / 3600).toFixed(1) + '°';
  const signed = (a) => (a > 0 ? '+' : a < 0 ? '−' : '') + (Math.abs(a) / 3600).toFixed(1) + '°';

  // Operator text: { tone: 'ok'|'warn'|'bad'|'info', text }
  function describe(result, travel) {
    if (!result) return null;
    if (!result.ok) {
      if (result.error === 'az_target_outside_travel') {
        const d = result.detail || {};
        const where = travel && travel.frame === 'raw'
          ? 'мёртвая зона шкалы контроллера ' + deg(mod(travel.raw_min_arcsec + travel.hi, FULL)) + '…' + deg(mod(travel.raw_min_arcsec + travel.lo, FULL))
          : 'допустимо ' + deg(d.lo) + '…' + deg(d.hi);
        return { tone: 'bad', text: 'Цель недостижима: за упором оси AZ (' + where + '; ' + (SOURCE_TEXT[d.source] || d.source || '') + ')' };
      }
      return { tone: 'bad', text: 'Текущее положение AZ вне известного хода оси — проверьте калибровку или концевики' };
    }
    const r = result.route;
    if (!r.known) return { tone: 'info', text: 'Границы хода AZ не известны — направление не проверяется (нужна калибровка AZ или проход до обоих концевиков). Пойдёт на ' + signed(r.delta_arcsec) };
    if (r.route === 'none') return { tone: 'ok', text: 'AZ уже в цели' };
    const dir = r.direction > 0 ? 'в сторону увеличения AZ' : 'в сторону уменьшения AZ';
    const src = ' · ' + (SOURCE_TEXT[r.source] || r.source);
    if (r.route === 'shortest') return { tone: 'ok', text: 'Маршрут AZ ' + signed(r.delta_arcsec) + ' ' + dir + ' — кратчайший путь свободен' + src };
    if (r.route === 'long') return { tone: 'warn', text: 'Маршрут AZ ' + signed(r.delta_arcsec) + ' ' + dir + ' — кратчайший путь ' + signed(r.shortest_delta_arcsec) + ' упирается в упор, антенна пойдёт в обход' + src };
    return { tone: 'ok', text: 'Маршрут AZ ' + signed(r.delta_arcsec) + ' ' + dir + src };
  }

  // ---- whole-pass plan (B236) ----
  // samples: [{t (ms), az (deg), el (deg)}] of the visible part of the pass, in
  // time order. Every branch of the first point that lies in the travel is
  // simulated along the whole pass (each next point takes the equivalent
  // nearest to the previous one, like the HUB does while tracking). The branch
  // with the shortest dead-zone waiting, then the fewest unwinds, then the
  // shortest initial slew wins. Its travel coordinate is sent to the HUB as
  // az_prefer_travel_arcsec with the first tracking target.
  function planPass(current, samples, travel, opts = {}) {
    return planBranches(current, samples, travel, opts).result;
  }

  // -> { result, best } ; best.seq / best.clamped: travel target and dead-zone
  // flag of every sample along the chosen branch (used by forecastPass).
  function planBranches(current, samples, travel, { flipDeg = 90 } = {}) {
    const pts = (samples || []).filter((p) => p && [p.t, p.az, p.el].every(Number.isFinite));
    if (!pts.length) return { result: { ok: false, error: 'pass_samples_missing' } };
    if (!travel || travel.known !== true) return { result: { ok: true, known: false, checked: false, start_ms: pts[0].t, end_ms: pts.at(-1).t } };
    if (!Number.isFinite(current)) return { result: { ok: false, error: 'az_position_unavailable' } };
    const lo = Math.trunc(travel.lo), hi = Math.trunc(travel.hi);
    const curT = toTravel(current, travel);
    if (curT < lo - OUTSIDE_TOLERANCE || curT > hi + OUTSIDE_TOLERANCE) return { result: { ok: false, error: 'az_position_outside_travel' } };
    const tOf = (az) => (travel.frame === 'raw' ? toTravel(Math.round(az * 3600), travel) : Math.round(az * 3600));
    const candsOf = (tt) => { const c = []; for (let k = -3; k <= 3; k++) { const v = tt + k * FULL; if (v >= lo && v <= hi) c.push(v); } return c; };
    const flip = flipDeg * 3600;
    const simulate = (start) => {
      let prev = start, wait = null, min = start, max = start;
      const waits = [], unwinds = [], seq = [start], clamped = [startClamped];
      for (let i = 1; i < pts.length; i++) {
        const tt = tOf(pts[i].az), c = candsOf(tt);
        let next;
        if (!c.length) { next = edgeFor(tt, lo, hi); if (!wait) wait = { from_ms: pts[i].t }; }
        else {
          if (wait) { waits.push({ ...wait, to_ms: pts[i].t }); wait = null; }
          next = c.reduce((a, b) => (Math.abs(b - prev) < Math.abs(a - prev) ? b : a));
        }
        if (Math.abs(next - prev) > flip) unwinds.push({ at_ms: pts[i].t, delta_arcsec: next - prev });
        prev = next; min = Math.min(min, next); max = Math.max(max, next);
        seq.push(next); clamped.push(!c.length);
      }
      if (wait) waits.push({ ...wait, to_ms: pts.at(-1).t });
      const waitMs = waits.reduce((s, w) => s + (w.to_ms - w.from_ms), 0);
      const unwound = unwinds.reduce((s, u) => s + Math.abs(u.delta_arcsec), 0);
      return { start, waits, unwinds, waitMs, unwound, min, max, seq, clamped };
    };
    const first = tOf(pts[0].az);
    let starts = candsOf(first), startClamped = false;
    if (!starts.length) { starts = [edgeFor(first, lo, hi)]; startClamped = true; }
    const sims = starts.map(simulate);
    const key = (s) => [s.waitMs, s.unwinds.length, s.unwound, Math.abs(s.start - curT)];
    const best = sims.reduce((a, b) => { const ka = key(a), kb = key(b); for (let i = 0; i < ka.length; i++) if (kb[i] !== ka[i]) return kb[i] < ka[i] ? b : a; return a; });
    const initial = best.start - curT;
    const shortest = mod(first - curT + HALF, FULL) - HALF;
    return { best, result: {
      ok: true, known: true, checked: true, source: travel.source || null, frame: travel.frame,
      start_ms: pts[0].t, end_ms: pts.at(-1).t, samples: pts.length,
      start_travel_arcsec: best.start, start_clamped: startClamped,
      initial_delta_arcsec: initial, initial_route: startClamped ? 'clamped' : initial === 0 ? 'none' : initial === shortest ? 'shortest' : 'long',
      waits: best.waits, unwinds: best.unwinds, wait_ms: best.waitMs,
      travel_used_arcsec: [best.min, best.max], lo, hi,
      fits: !best.waits.length && !best.unwinds.length, branches: sims.length,
    } };
  }

  // ---- B239: dead zones and a forecast of the antenna over a whole pass ----
  const D = 3600;
  const travelBase = (travel) => (travel && travel.frame !== 'linear' ? Math.trunc(travel.raw_min_arcsec) : 0);
  // Travel coordinate (or, without a known travel, the literal domain value) -> physical AZ, deg [0, 360).
  const physAz = (v, travel) => mod((travel && travel.known === true ? travelBase(travel) : 0) + v, FULL) / D;
  const azGap = (a, b) => { const d = mod(a - b, 360); return Math.min(d, 360 - d); };

  // The VPS and the HUB accept a physical target only inside the software
  // envelope of the coordinate profile (literal check). An equivalent AZ±360
  // inside it is the same direction; with none, the nearest bound (angularly).
  // EL is clamped to [el_min, el_max]: tracking waits at the limit instead of
  // failing the session.
  function fitLook(az, el, bounds) {
    az = Number(az); el = Number(el);
    if (!bounds) return { az, el, az_clamped: false, el_clamped: null };
    let a = null;
    for (const k of [0, -360, 360]) { const v = az + k; if (v >= bounds.az_min_deg && v <= bounds.az_max_deg) { a = v; break; } }
    let azClamped = false;
    if (a === null) {
      a = azGap(az, bounds.az_min_deg) <= azGap(az, bounds.az_max_deg) ? bounds.az_min_deg : bounds.az_max_deg;
      azClamped = true;
    }
    const e = Math.min(bounds.el_max_deg, Math.max(bounds.el_min_deg, el));
    return { az: a, el: e, az_clamped: azClamped, el_clamped: el < bounds.el_min_deg ? 'low' : el > bounds.el_max_deg ? 'high' : null };
  }

  // Sectors of physical AZ (deg, clockwise from `from_deg`) the antenna cannot
  // point at (outside the travel or the envelope), and those it can reach on
  // two branches (travel wider than a turn). EL limits from the envelope.
  function deadZones(travel, bounds, { stepDeg = 0.1 } = {}) {
    const n = Math.round(360 / stepDeg), reach = new Uint8Array(n);
    const known = !!(travel && travel.known === true);
    if (known) {
      const lo = Math.trunc(travel.lo), hi = Math.trunc(travel.hi), base = travelBase(travel);
      for (let i = 0; i < n; i++) {
        const az = Math.round(i * stepDeg * D);
        let c = 0;
        for (let k = -3; k <= 3; k++) { const t = az + k * FULL - base; if (t >= lo && t <= hi) c++; }
        reach[i] = c;
      }
    } else reach.fill(1);
    if (bounds) {
      for (let i = 0; i < n; i++) {
        const az = i * stepDeg;
        if (![0, -360, 360].some((k) => az + k >= bounds.az_min_deg && az + k <= bounds.az_max_deg)) reach[i] = 0;
      }
    }
    const runs = (pred) => {
      let start = -1;
      for (let i = 0; i < n; i++) if (!pred(reach[i])) { start = i; break; }
      if (start < 0) return [{ from_deg: 0, to_deg: 360, span_deg: 360 }];
      const out = [];
      let from = null;
      for (let j = 1; j <= n; j++) {
        const i = (start + j) % n, on = pred(reach[i]);
        if (on && from === null) from = i;
        if ((!on || j === n) && from !== null) {
          const to = on ? i + 1 : i, span = mod(to - from, n) || n;
          out.push({ from_deg: +(from * stepDeg).toFixed(1), to_deg: +((from + span) * stepDeg % 360).toFixed(1), span_deg: +(span * stepDeg).toFixed(1) });
          from = null;
        }
      }
      return out;
    };
    return {
      travel_known: known, source: known ? travel.source || null : null,
      az_dead: runs((c) => c === 0), az_overlap: known ? runs((c) => c >= 2) : [],
      el_min_deg: bounds ? bounds.el_min_deg : null, el_max_deg: bounds ? bounds.el_max_deg : null,
    };
  }

  const toRad = Math.PI / 180;
  function separation(az1, el1, az2, el2) {
    const c = Math.sin(el1 * toRad) * Math.sin(el2 * toRad) + Math.cos(el1 * toRad) * Math.cos(el2 * toRad) * Math.cos((az1 - az2) * toRad);
    return Math.acos(Math.max(-1, Math.min(1, c))) / toRad;
  }
  const approach = (from, to, speed, dt) => (!(dt > 0) ? from : speed === Infinity || Math.abs(to - from) <= speed * dt ? to : from + Math.sign(to - from) * speed * dt);

  // Forecast of the whole pass: the branch of planPass, then the antenna moved
  // along it at the axis speeds (deg/s; unknown = instant). Every sample gets
  // where the antenna points, how far from the satellite (miss_deg) and why:
  //   ok | slew (initial approach) | az_dead (target behind a stop / outside
  //   the envelope, waits at the edge) | el_low / el_high (outside the EL
  //   limits, holds the limit) | unwind (turning around to the other branch) |
  //   lag (axis too slow, e.g. near zenith).
  // Without a known travel the HUB moves literally (no unwrap), as simulated.
  function forecastPass(current, samples, travel, opts = {}) {
    const { bounds = null, azSpeedDegS = null, elSpeedDegS = null, currentEl = null, fromCurrent = false,
      lagDeg = 2, flipDeg = 90, maxPath = 240, mergeGapMs = 10000 } = opts;
    const zones = deadZones(travel, bounds);
    const raw = (samples || []).filter((p) => p && [p.t, p.az, p.el].every(Number.isFinite));
    if (!raw.length) return { ok: false, error: 'pass_samples_missing', forecast: true, dead_zones: zones };
    const fit = raw.map((p) => fitLook(p.az, p.el, bounds));
    const pts = raw.map((p, i) => ({ t: p.t, az: fit[i].az, el: fit[i].el }));
    const known = !!(travel && travel.known === true);
    let base, seq, clampAz, curT;
    if (known) {
      const r = planBranches(current, pts, travel, { flipDeg });
      if (!r.result.ok) return { ...r.result, forecast: true, dead_zones: zones };
      base = r.result; seq = r.best.seq; clampAz = r.best.clamped; curT = toTravel(current, travel);
    } else {
      seq = pts.map((p) => Math.round(p.az * D)); clampAz = seq.map(() => false); curT = Number.isFinite(current) ? Math.trunc(current) : null;
      const unwinds = [];
      for (let i = 1; i < seq.length; i++) if (Math.abs(seq[i] - seq[i - 1]) > flipDeg * D) unwinds.push({ at_ms: pts[i].t, delta_arcsec: seq[i] - seq[i - 1] });
      base = { ok: true, known: false, checked: false, start_ms: pts[0].t, end_ms: pts.at(-1).t, samples: pts.length, waits: [], unwinds, fits: !unwinds.length };
    }
    const vA = azSpeedDegS > 0 ? azSpeedDegS * D : Infinity, vE = elSpeedDegS > 0 ? elSpeedDegS * D : Infinity;
    const start = fromCurrent && curT != null;
    let a = start ? curT : seq[0];
    let e = start && Number.isFinite(currentEl) ? currentEl * D : pts[0].el * D;
    let slewing = start && (a !== seq[0] || e !== pts[0].el * D), unwinding = false;
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const dt = i ? Math.max(0, (pts[i].t - pts[i - 1].t) / 1000) : 0;
      const jump = i > 0 && Math.abs(seq[i] - seq[i - 1]) > flipDeg * D;
      if (jump) unwinding = true;
      a = approach(a, seq[i], vA, dt); e = approach(e, pts[i].el * D, vE, dt);
      const aaz = physAz(a, known ? travel : null), ael = e / D;
      const miss = separation(aaz, ael, raw[i].az, raw[i].el);
      let k;
      if (clampAz[i] || fit[i].az_clamped) k = 'az_dead';
      else if (fit[i].el_clamped) k = 'el_' + fit[i].el_clamped;
      else if (jump && vA === Infinity) k = 'unwind';
      else if (miss <= lagDeg) k = 'ok';
      else k = slewing ? 'slew' : unwinding ? 'unwind' : 'lag';
      if (miss <= lagDeg) { slewing = false; if (!jump || vA !== Infinity) unwinding = false; }
      out.push({ t: pts[i].t, az: raw[i].az, el: raw[i].el, aaz, ael, miss, k });
    }
    // runs of one kind; a short 'ok' gap between two runs of the same kind is merged
    let segs = [];
    for (let i = 0; i < out.length; i++) {
      const s = segs.at(-1), to = i + 1 < out.length ? out[i + 1].t : out[i].t;
      if (s && s.kind === out[i].k) { s.to_ms = to; s.max_miss_deg = Math.max(s.max_miss_deg, out[i].miss); }
      else segs.push({ kind: out[i].k, from_ms: out[i].t, to_ms: to, max_miss_deg: out[i].miss });
    }
    for (let i = 1; i + 1 < segs.length; i++) {
      const g = segs[i];
      if (g.kind === 'ok' && segs[i - 1].kind === segs[i + 1].kind && g.to_ms - g.from_ms < mergeGapMs) {
        const p = segs[i - 1], q = segs[i + 1];
        segs.splice(i - 1, 3, { kind: p.kind, from_ms: p.from_ms, to_ms: q.to_ms, max_miss_deg: Math.max(p.max_miss_deg, q.max_miss_deg, g.max_miss_deg) });
        i--;
      }
    }
    segs = segs.map((s) => ({ ...s, max_miss_deg: +s.max_miss_deg.toFixed(2) }));
    const problems = segs.filter((s) => s.kind !== 'ok');
    const total = Math.max(1, out.at(-1).t - out[0].t);
    const okMs = segs.filter((s) => s.kind === 'ok').reduce((x, s) => x + (s.to_ms - s.from_ms), 0);
    const step = Math.max(1, Math.ceil(out.length / maxPath));
    const r2 = (v) => Math.round(v * 100) / 100;
    const path = out.filter((p, i) => i % step === 0 || i === out.length - 1 || p.k !== out[i - 1].k || (i + 1 < out.length && p.k !== out[i + 1].k))
      .map((p) => ({ t: p.t, az: r2(p.az), el: r2(p.el), aaz: r2(p.aaz), ael: r2(p.ael), miss: r2(p.miss), k: p.k }));
    const order = ['az_dead', 'unwind', 'el_high', 'el_low', 'lag', 'slew'];
    const worst = order.find((k) => problems.some((s) => s.kind === k)) || null;
    return {
      ...base, forecast: true, dead_zones: zones, lag_deg: lagDeg,
      az_speed_deg_s: azSpeedDegS > 0 ? azSpeedDegS : null, el_speed_deg_s: elSpeedDegS > 0 ? elSpeedDegS : null,
      segments: segs, problems, worst, on_target_pct: Math.round((okMs / total) * 1000) / 10,
      max_miss_deg: +Math.max(...out.map((p) => p.miss)).toFixed(2),
      track_miss_deg: +Math.max(0, ...out.filter((p) => p.k === 'ok').map((p) => p.miss)).toFixed(2),
      verdict: !problems.length ? 'fits' : problems.every((s) => s.kind === 'slew') ? 'fits_after_slew' : 'limited',
      path,
    };
  }

  const KIND_TEXT = {
    az_dead: 'спутник в мёртвой зоне AZ — антенна ждёт у края хода',
    el_low: 'спутник ниже допустимого EL — антенна держит нижний предел',
    el_high: 'спутник выше допустимого EL — антенна держит верхний предел',
    unwind: 'разворот AZ на другую ветвь хода, сопровождения нет',
    lag: 'ось не успевает за спутником',
    slew: 'подход антенны к спутнику',
  };
  const KIND_SHORT = { az_dead: 'за упором AZ', el_low: 'ниже EL', el_high: 'выше EL', unwind: 'разворот AZ', lag: 'отставание', slew: 'подход' };

  function describePass(p, { time = (ms) => new Date(ms).toISOString().slice(11, 19), speedDegS = null } = {}) {
    if (!p) return null;
    if (!p.ok) return { tone: 'bad', text: p.error === 'az_position_outside_travel' ? 'AZ вне известного хода оси — план пролёта не построен' : 'План пролёта не построен (' + p.error + ')' };
    if (p.forecast) return describeForecast(p, { time, speedDegS });
    if (!p.known) return { tone: 'info', text: 'Границы хода AZ не известны — пролёт не проверяется на упоры' };
    const parts = [];
    const start = p.initial_route === 'long' ? 'старт ' + signed(p.initial_delta_arcsec) + ' в обход упора' : p.initial_route === 'clamped' ? 'старт у края хода (спутник за упором)' : 'старт ' + signed(p.initial_delta_arcsec);
    if (p.fits) return { tone: p.initial_route === 'long' ? 'warn' : 'ok', text: 'Пролёт помещается в ход AZ: ' + start + ', дальше без упоров' };
    parts.push(start);
    for (const w of p.waits) parts.push(time(w.from_ms) + '–' + time(w.to_ms) + ' спутник за упором AZ, антенна ждёт у края');
    for (const u of p.unwinds) {
      const loss = speedDegS > 0 ? ' (~' + Math.round(Math.abs(u.delta_arcsec) / 3600 / speedDegS) + ' с)' : '';
      parts.push(time(u.at_ms) + ' разворот AZ ' + signed(u.delta_arcsec) + loss);
    }
    return { tone: 'warn', text: 'Пролёт не помещается в ход AZ: ' + parts.join('; ') };
  }

  // -> { tone, text, short, lines: [{kind, text}] }
  function describeForecast(p, { time, speedDegS } = {}) {
    const lines = [];
    const sec = (s) => Math.max(1, Math.round((s.to_ms - s.from_ms) / 1000));
    const dur = (s) => { const v = sec(s); return v >= 60 ? Math.floor(v / 60) + ' мин ' + String(v % 60).padStart(2, '0') + ' с' : v + ' с'; };
    let start = null;
    if (p.known) {
      start = p.initial_route === 'long' ? 'старт ' + signed(p.initial_delta_arcsec) + ' в обход упора'
        : p.initial_route === 'clamped' ? 'старт у края хода (спутник за упором)' : null;
    }
    for (const s of p.problems || []) {
      let t = KIND_TEXT[s.kind] || s.kind;
      if (s.kind === 'unwind') {
        // the turn may begin while the satellite is still behind the stop (the
        // HUB switches to the nearer edge halfway through the dead zone)
        const u = (p.unwinds || []).filter((x) => x.at_ms <= s.to_ms && x.at_ms >= s.from_ms - 600000).at(-1);
        if (u) t = 'разворот AZ ' + signed(u.delta_arcsec) + ', сопровождения нет';
      }
      if (s.kind === 'el_high' && p.dead_zones?.el_max_deg != null) t = 'спутник выше EL ' + p.dead_zones.el_max_deg + '° — антенна держит ' + p.dead_zones.el_max_deg + '°';
      if (s.kind === 'el_low' && p.dead_zones?.el_min_deg != null) t = 'спутник ниже EL ' + p.dead_zones.el_min_deg + '° — антенна держит ' + p.dead_zones.el_min_deg + '°';
      if (s.max_miss_deg > 0.05) t += ' (до ' + s.max_miss_deg.toFixed(1) + '° мимо)';
      lines.push({ kind: s.kind, from_ms: s.from_ms, to_ms: s.to_ms, text: time(s.from_ms) + '–' + time(s.to_ms) + ' · ' + dur(s) + ' · ' + t });
    }
    const unknown = p.known ? '' : 'Границы хода AZ не известны (нужна калибровка AZ или проход до концевиков) — мёртвые зоны AZ не учтены. ';
    const speedNote = p.az_speed_deg_s ? '' : ' Скорость оси AZ не задана — отставание не оценивалось.';
    const real = (p.problems || []).filter((s) => s.kind !== 'slew');
    if (!real.length) {
      const text = unknown + 'Пролёт без ограничений: антенна на спутнике ' + (p.problems?.length ? 'после подхода ' : '') + 'весь пролёт' +
        (start ? ' · ' + start : '') + (p.track_miss_deg > 0.05 ? ' · отклонение до ' + p.track_miss_deg.toFixed(1) + '°' : '') + '.' + (p.known ? speedNote : '');
      return { tone: p.known ? (start ? 'warn' : 'ok') : 'info', short: p.known ? 'без упоров' : 'ход AZ неизвестен', text, lines };
    }
    const span = (list) => dur({ from_ms: 0, to_ms: list.reduce((x, s) => x + (s.to_ms - s.from_ms), 0) });
    const kinds = [...new Set(real.map((s) => KIND_SHORT[s.kind] || s.kind))];
    // off the satellite: behind a stop, turning around, lagging; at an EL limit it still points close by
    const off = real.filter((s) => s.kind !== 'el_high' && s.kind !== 'el_low');
    const text = unknown + 'Пролёт с ограничениями: ' + kinds.join(', ') + ' · ' +
      (off.length ? 'антенна не на спутнике ~' + span(off) : 'у предела EL ~' + span(real)) +
      ' из ' + dur({ from_ms: p.start_ms, to_ms: p.end_ms }) + (start ? ' · ' + start : '') + '.' + (p.known ? speedNote : '');
    return { tone: real.some((s) => s.kind === 'az_dead' || s.kind === 'unwind') ? 'bad' : 'warn', short: kinds.join(', '), text, lines };
  }

  return { FULL, HALF, plan, planPass, describePass, describeForecast, forecastPass, deadZones, fitLook, separation,
    toTravel, travelFor, currentFor, describe, KIND_SHORT };
}));

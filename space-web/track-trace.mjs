// ACS B280 TRACKTRACE1: trajectory of a satellite tracking session in ACS Space.
// Plan -> commanded -> actual antenna pointing, and the accuracy report.
// Data: GET <trackingApiBase>/sessions/:id/trace
//   { session, plan, summary, points:[{t, pred_az, pred_el, cmd_az, cmd_el, act_az, act_el, err}] }

const NS = "http://www.w3.org/2000/svg";

function el(tag, attrs = {}, text) {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  if (text != null) n.textContent = text;
  return n;
}
const num = (v) => (v == null || v === "" ? NaN : Number(v));
const ok = (v) => Number.isFinite(num(v));

// Sky (polar) projection: zenith in the centre, horizon on the rim, north up.
export function polar(az, elev, r = 70, cx = 80, cy = 80) {
  const rr = r * (90 - Math.max(0, Math.min(90, elev))) / 90;
  const a = (az * Math.PI) / 180;
  return [cx + rr * Math.sin(a), cy - rr * Math.cos(a)];
}

export function pathFor(points, azKey, elKey) {
  let d = "", pen = false, prevAz = null;
  for (const p of points) {
    if (!ok(p[azKey]) || !ok(p[elKey])) { pen = false; continue; }
    const [x, y] = polar(num(p[azKey]), num(p[elKey]));
    // A jump across north (359 -> 1) is drawn as a gap, not a chord.
    const jump = prevAz != null && Math.abs(num(p[azKey]) - prevAz) > 180;
    d += (pen && !jump ? "L" : "M") + x.toFixed(1) + " " + y.toFixed(1);
    pen = true; prevAz = num(p[azKey]);
  }
  return d;
}

export function summaryText(t) {
  const s = t?.summary;
  if (!s || !s.samples) return "Факт положения антенны ещё не записан.";
  return "Средняя ошибка " + s.mean_error_deg.toFixed(2) + "°, максимальная " + s.max_error_deg.toFixed(2) +
    "°, на спутнике " + Math.round(s.on_target_pct) + "% времени (ошибка не больше " + s.on_target_threshold_deg + "°).";
}

function planPct(plan) {
  const v = plan?.on_target_pct ?? plan?.forecast?.on_target_pct ?? plan?.forecast?.tracked_pct;
  return ok(v) ? Math.round(num(v)) : null;
}

function render(box, t) {
  box.replaceChildren();
  const s = t.session || {};
  const head = document.createElement("div");
  head.className = "trace-head";
  const status = { running: "идёт", completed: "завершено", cancelled: "остановлено", failed: "прервано" }[s.status] || s.status || "";
  head.textContent = "Траектория сеанса #" + (s.id ?? "?") + (status ? " · " + status : "");
  box.append(head);

  const pts = Array.isArray(t.points) ? t.points : [];
  const svg = el("svg", { viewBox: "0 0 320 160", class: "trace-svg", role: "img", "aria-label": "План и факт положения антенны" });
  // Sky plot
  for (const e of [0, 30, 60]) {
    const r = 70 * (90 - e) / 90;
    svg.append(el("circle", { cx: 80, cy: 80, r, class: "trace-grid" }));
  }
  svg.append(el("text", { x: 80, y: 8, class: "trace-label", "text-anchor": "middle" }, "С"));
  svg.append(el("text", { x: 156, y: 83, class: "trace-label", "text-anchor": "end" }, "В"));
  svg.append(el("path", { d: pathFor(pts, "pred_az", "pred_el"), class: "trace-pred" }));
  svg.append(el("path", { d: pathFor(pts, "act_az", "act_el"), class: "trace-act" }));
  // Error over time
  const errs = pts.filter((p) => ok(p.err));
  const x0 = 175, x1 = 312, y0 = 140, y1 = 20;
  svg.append(el("line", { x1: x0, y1: y0, x2: x1, y2: y0, class: "trace-grid" }));
  svg.append(el("line", { x1: x0, y1: y1, x2: x0, y2: y0, class: "trace-grid" }));
  if (errs.length > 1) {
    const tMin = num(errs[0].t), tMax = num(errs[errs.length - 1].t) || tMin + 1;
    const eMax = Math.max(1, ...errs.map((p) => num(p.err)));
    let d = "";
    errs.forEach((p, i) => {
      const x = x0 + (x1 - x0) * (num(p.t) - tMin) / Math.max(1, tMax - tMin);
      const y = y0 - (y0 - y1) * Math.min(1, num(p.err) / eMax);
      d += (i ? "L" : "M") + x.toFixed(1) + " " + y.toFixed(1);
    });
    svg.append(el("path", { d, class: "trace-err" }));
    svg.append(el("text", { x: x0 + 3, y: y1 + 8, class: "trace-label" }, eMax.toFixed(1) + "°"));
    const thr = num(t.summary?.on_target_threshold_deg);
    if (ok(thr) && thr < eMax) {
      const y = y0 - (y0 - y1) * thr / eMax;
      svg.append(el("line", { x1: x0, y1: y, x2: x1, y2: y, class: "trace-thr" }));
    }
  }
  svg.append(el("text", { x: x0, y: 155, class: "trace-label" }, "ошибка наведения по времени"));
  box.append(svg);

  const legend = document.createElement("div");
  legend.className = "trace-legend";
  legend.innerHTML = '<span class="k pred"></span>план (спутник) <span class="k act"></span>факт (антенна)';
  box.append(legend);

  const sum = document.createElement("div");
  sum.className = "trace-sum";
  const pp = planPct(t.plan);
  sum.textContent = summaryText(t) + (pp != null ? " Прогноз перед стартом: " + pp + "%." : "");
  box.append(sum);
}

export function createTraceView({ box, apiJson, base }) {
  let shownId = null, loadedAt = 0, busy = false;
  async function load(id, live) {
    if (busy) return;
    if (id === shownId && (!live || Date.now() - loadedAt < 5000)) return;
    busy = true;
    try {
      const t = await apiJson(base() + "/sessions/" + encodeURIComponent(id) + "/trace");
      if (t?.session?.target_type && t.session.target_type !== "satellite") { box.hidden = true; return; }
      render(box, t);
      box.hidden = false;
      shownId = id; loadedAt = Date.now();
    } catch (_) {
      // Older VPS without the trace API, or no rights: keep the panel hidden.
      if (id !== shownId) box.hidden = true;
    } finally { busy = false; }
  }
  return {
    update(session, last) {
      const s = session?.id ? session : last?.id ? last : null;
      if (!s) { box.hidden = true; return; }
      load(s.id, !!session?.id);
    },
  };
}

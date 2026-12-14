/* Model: конструктор простых цепей постоянного тока. Схема - «лестница» из 8 узлов и 9 слотов,
   слева источник с ЭДС E и внутренним сопротивлением r. В слот ставится элемент: разрыв, провод,
   резистор, лампа (постоянное сопротивление), амперметр, вольтметр; ещё есть вольтметр-щуп,
   который подключают параллельно любому слоту или источнику.
   Решение точное: провода и идеальные амперметры (R = 0) объединяют узлы в «суперузлы», для
   остальных ветвей - метод узловых потенциалов (линейная система, метод Гаусса). Токи в проводах
   находятся из первого закона Кирхгофа; если провода образуют петлю, ток распределяется так, как
   если бы у каждого провода было одинаковое очень малое сопротивление. Идеальный амперметр - предел
   R_A → 0, но R_A всё же много больше сопротивления провода: сначала ток делится между амперметрами
   (провода стянуты в точки), потом между проводами. Идеальный вольтметр - разрыв (R = ∞): если узел
   связан с цепью только через него, берётся предел одинаковых очень больших R_V. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('p45-circuit', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';
  // «в 4,4 раза», «в 22 раза», «в 15 раз»: agreement of the word with the formatted number.
  function times(str) { if (/·10/.test(str)) return str + ' раз'; if (/,/.test(str)) return str + ' раза'; var n = parseInt(str.replace(/\s/g, ''), 10), d = n % 10, h = n % 100; return str + (d >= 2 && d <= 4 && (h < 12 || h > 14) ? ' раза' : ' раз'); }

  var EPS_I = 1e-9;            // А: меньший ток считается нулевым
  var LAMP_U = 12;             // В: номинальное напряжение ламп
  var LAMP_P = [3, 6, 12];     // Вт: номинальные мощности ламп
  var GLOW_FULL = 12;          // Вт: мощность, при которой лампа на рисунке светит в полную силу
  var METERS = { ideal: { RA: 0, RV: Infinity }, real: { RA: 0.1, RV: 1e4 } };
  // Слот -> пара узлов. Узлы: 0-3 верхний ряд слева направо, 4-7 нижний ряд.
  var SLOT_NODES = [[0, 1], [1, 2], [2, 3], [1, 5], [2, 6], [3, 7], [4, 5], [5, 6], [6, 7]];
  var SRC = { p: 0, m: 4 };    // «+» источника - узел 0 (сверху), «−» - узел 4

  // ── Linear algebra ────────────────────────────────────────────────────
  function gauss(A, b) {
    var n = b.length, i, j, k, big = 0;
    for (i = 0; i < n; i++) for (j = 0; j < n; j++) big = Math.max(big, Math.abs(A[i][j]));
    for (i = 0; i < n; i++) {
      var p = i;
      for (k = i + 1; k < n; k++) if (Math.abs(A[k][i]) > Math.abs(A[p][i])) p = k;
      if (!(Math.abs(A[p][i]) > 1e-14 * big)) return null;
      if (p !== i) { var t = A[p]; A[p] = A[i]; A[i] = t; var tb = b[p]; b[p] = b[i]; b[i] = tb; }
      for (k = i + 1; k < n; k++) {
        var f = A[k][i] / A[i][i];
        if (!f) continue;
        for (j = i; j < n; j++) A[k][j] -= f * A[i][j];
        b[k] -= f * b[i];
      }
    }
    var x = new Array(n);
    for (i = n - 1; i >= 0; i--) {
      var s = b[i];
      for (j = i + 1; j < n; j++) s -= A[i][j] * x[j];
      x[i] = s / A[i][i];
    }
    return x;
  }
  function zeros(n) { var a = []; for (var i = 0; i < n; i++) a.push(0); return a; }
  function matrix(n) { var a = []; for (var i = 0; i < n; i++) a.push(zeros(n)); return a; }
  function unionFind(n) {
    var p = []; for (var i = 0; i < n; i++) p.push(i);
    function find(x) { while (p[x] !== x) { p[x] = p[p[x]]; x = p[x]; } return x; }
    return { find: find, union: function (a, b) { a = find(a); b = find(b); if (a !== b) p[a] = b; } };
  }
  function finite(R) { return R > 0 && R < Infinity; }

  // ── General network ───────────────────────────────────────────────────
  // net = { n, src: { p, m, E, r }, br: [{ a, b, R }] }; R = 0 - идеальный проводник, 0 < R < ∞ -
  // резистор, R = ∞ - идеальный вольтметр. Ток ветви I[k] > 0 течёт от a к b.
  function solveNetwork(net) {
    var n = net.n, br = net.br, src = net.src, i;
    var uf = unionFind(n);
    br.forEach(function (b) { if (b.R === 0) uf.union(b.a, b.b); });
    var sup = []; for (i = 0; i < n; i++) sup.push(uf.find(i));
    var sp = sup[src.p], sm = sup[src.m];
    var out = { V: [], I: br.map(function () { return 0; }), Is: 0, U: 0, idealShort: false, fail: false, srcShort: sp === sm, sup: sup,
      shorted: br.map(function (b) { return b.R !== 0 && sup[b.a] === sup[b.b]; }) };
    for (i = 0; i < n; i++) out.V.push(null);
    if (sp === sm && !(src.r > 0)) { out.idealShort = true; return out; }

    // Суперузлы, связанные с источником через резисторы (или через сам источник).
    var c2 = unionFind(n);
    c2.union(sp, sm);
    br.forEach(function (b) { if (finite(b.R)) c2.union(sup[b.a], sup[b.b]); });
    var comp = c2.find(sm);
    var known = {}; known[sm] = 0; if (!(src.r > 0)) known[sp] = src.E;
    var unk = [], idx = {};
    for (i = 0; i < n; i++) if (sup[i] === i && c2.find(i) === comp && !(i in known)) { idx[i] = unk.length; unk.push(i); }
    var A = matrix(unk.length), rhs = zeros(unk.length);
    function stamp(a, b, g) {
      if (a === b) return;
      var ia = idx[a], ib = idx[b];
      if (ia !== undefined) { A[ia][ia] += g; if (ib !== undefined) A[ia][ib] -= g; else rhs[ia] += g * known[b]; }
      if (ib !== undefined) { A[ib][ib] += g; if (ia !== undefined) A[ib][ia] -= g; else rhs[ib] += g * known[a]; }
    }
    br.forEach(function (b) { if (finite(b.R) && c2.find(sup[b.a]) === comp) stamp(sup[b.a], sup[b.b], 1 / b.R); });
    if (src.r > 0 && sp !== sm) {
      // Источник с внутренним сопротивлением: ток E/r в узел «+» и проводимость 1/r (эквивалент Нортона).
      stamp(sp, sm, 1 / src.r);
      if (idx[sp] !== undefined) rhs[idx[sp]] += src.E / src.r;
    }
    var x = unk.length ? gauss(A, rhs) : [];
    if (!x) { out.fail = true; return out; }
    var Vs = {};
    Object.keys(known).forEach(function (k) { Vs[k] = known[k]; });
    unk.forEach(function (u, j) { Vs[u] = x[j]; });
    for (i = 0; i < n; i++) out.V[i] = (sup[i] in Vs) ? Vs[sup[i]] : null;

    br.forEach(function (b, k) { if (finite(b.R) && out.V[b.a] !== null && out.V[b.b] !== null) out.I[k] = (out.V[b.a] - out.V[b.b]) / b.R; });
    if (src.r > 0) out.Is = (src.E - (out.V[src.p] - out.V[src.m])) / src.r;
    else {
      var s = 0;
      br.forEach(function (b, k) {
        if (!finite(b.R)) return;
        if (sup[b.a] === sp && sup[b.b] !== sp) s += out.I[k];
        else if (sup[b.b] === sp && sup[b.a] !== sp) s -= out.I[k];
      });
      out.Is = s;
    }
    out.U = out.V[src.p] - out.V[src.m];

    // Узлы без связи с источником: их потенциал задают только идеальные вольтметры (ток через них
    // равен нулю). Предел одинаковых R_V → ∞: уравнения Лапласа по ветвям-вольтметрам.
    var fl = [], fidx = {};
    for (i = 0; i < n; i++) if (out.V[i] === null) { var rt = c2.find(sup[i]); if (fidx[rt] === undefined) { fidx[rt] = fl.length; fl.push(rt); } }
    if (fl.length) {
      var links = br.filter(function (b) { return b.R === Infinity; }).map(function (b) {
        return { fa: out.V[b.a] === null ? fidx[c2.find(sup[b.a])] : -1, fb: out.V[b.b] === null ? fidx[c2.find(sup[b.b])] : -1, va: out.V[b.a], vb: out.V[b.b] };
      }).filter(function (l) { return l.fa !== l.fb; });
      // Только плавающие части, которые через вольтметры связаны с узлами известного потенциала.
      var reach = fl.map(function () { return false; }), changed = true;
      while (changed) {
        changed = false;
        links.forEach(function (l) {
          var ra = l.fa < 0 || reach[l.fa], rb = l.fb < 0 || reach[l.fb];
          if (ra && l.fb >= 0 && !reach[l.fb]) { reach[l.fb] = true; changed = true; }
          if (rb && l.fa >= 0 && !reach[l.fa]) { reach[l.fa] = true; changed = true; }
        });
      }
      var fu = [], fi = {};
      fl.forEach(function (f, j) { if (reach[j]) { fi[j] = fu.length; fu.push(j); } });
      if (fu.length) {
        var B = matrix(fu.length), rb2 = zeros(fu.length);
        links.forEach(function (l) {
          var ia = l.fa >= 0 ? fi[l.fa] : undefined, ib = l.fb >= 0 ? fi[l.fb] : undefined;
          if (ia !== undefined) { B[ia][ia] += 1; if (ib !== undefined) B[ia][ib] -= 1; else if (l.fb < 0) rb2[ia] += l.vb; }
          if (ib !== undefined) { B[ib][ib] += 1; if (ia !== undefined) B[ib][ia] -= 1; else if (l.fa < 0) rb2[ib] += l.va; }
        });
        var y = gauss(B, rb2);
        if (y) for (i = 0; i < n; i++) if (out.V[i] === null) { var j2 = fi[fidx[c2.find(sup[i])]]; if (j2 !== undefined) out.V[i] = y[j2]; }
      }
      out.floating = [];
      for (i = 0; i < n; i++) if (c2.find(sup[i]) !== comp) out.floating.push(i);
    }

    // Токи в идеальных проводниках: первый закон Кирхгофа внутри каждого суперузла. Ветви с R = 0
    // двух уровней: lvl 0 - провода, lvl 1 - идеальные амперметры (R_A → 0, но много больше провода).
    // Сначала провода стягиваются в точки и ток распределяется между амперметрами как между
    // одинаковыми малыми сопротивлениями, затем остаток - между проводами внутри каждой точки.
    var Jn = zeros(n);
    br.forEach(function (b, k) { if (finite(b.R)) { Jn[b.a] -= out.I[k]; Jn[b.b] += out.I[k]; } });
    Jn[src.p] += out.Is; Jn[src.m] -= out.Is;
    var wuf = unionFind(n);
    br.forEach(function (b) { if (b.R === 0 && !b.lvl) wuf.union(b.a, b.b); });
    // Unit-conductance split of the current between the edges `ks` that join the points of one group;
    // pointOf(v) - the point that node v belongs to, inj - currents injected into the nodes.
    function split(ks, groupOf, pointOf, inj) {
      var groups = {};
      ks.forEach(function (k) { var g = groupOf(br[k].a); (groups[g] = groups[g] || []).push(k); });
      Object.keys(groups).forEach(function (gk) {
        var es = groups[gk], pts = [], loc = {};
        es.forEach(function (k) { [pointOf(br[k].a), pointOf(br[k].b)].forEach(function (q) { if (loc[q] === undefined) { loc[q] = pts.length; pts.push(q); } }); });
        var J = zeros(pts.length);
        for (var v = 0; v < n; v++) if (String(groupOf(v)) === gk && loc[pointOf(v)] !== undefined) J[loc[pointOf(v)]] += inj[v];
        var L = matrix(Math.max(0, pts.length - 1));
        es.forEach(function (k) {
          var a = loc[pointOf(br[k].a)] - 1, bb = loc[pointOf(br[k].b)] - 1;
          if (a === bb) return;
          if (a >= 0) { L[a][a] += 1; if (bb >= 0) L[a][bb] -= 1; }
          if (bb >= 0) { L[bb][bb] += 1; if (a >= 0) L[bb][a] -= 1; }
        });
        var psi = pts.length > 1 ? gauss(L, J.slice(1)) : [];
        if (!psi) return;
        var full = [0].concat(psi);
        es.forEach(function (k) { var a = loc[pointOf(br[k].a)], bb = loc[pointOf(br[k].b)]; out.I[k] = a === bb ? 0 : full[a] - full[bb]; });
      });
    }
    var ammeters = [], wires = [];
    br.forEach(function (b, k) { if (b.R === 0 && b.a !== b.b) (b.lvl ? ammeters : wires).push(k); });
    // 1) ammeters between wire-joined points, 2) wires inside every such point.
    split(ammeters, function (v) { return sup[v]; }, function (v) { return wuf.find(v); }, Jn);
    ammeters.forEach(function (k) { Jn[br[k].a] -= out.I[k]; Jn[br[k].b] += out.I[k]; });
    split(wires, function (v) { return wuf.find(v); }, function (v) { return v; }, Jn);
    return out;
  }

  // ── The ladder of slots ───────────────────────────────────────────────
  function lampR(P) { return LAMP_U * LAMP_U / P; }
  function elemR(el, mt) {
    switch (el.t) {
      case 'wire': return 0;
      case 'R': return el.v;
      case 'lamp': return lampR(el.v);
      case 'A': return mt.RA;
      case 'V': return mt.RV;
      default: return null;
    }
  }
  var PREFIX = { R: 'R', lamp: 'Л', A: 'A', V: 'V' };
  function names(slots) {
    var cnt = {};
    return slots.map(function (el) {
      if (!el || !PREFIX[el.t]) return '';
      cnt[el.t] = (cnt[el.t] || 0) + 1;
      return PREFIX[el.t] + cnt[el.t];
    });
  }
  function probeNodes(probe) {
    if (probe === 'src') return [SRC.p, SRC.m];
    var k = Number(probe);
    return k >= 1 && k <= 9 ? SLOT_NODES[k - 1] : null;
  }
  function buildNet(c, override) {
    var mt = METERS[c.meters] || METERS.ideal;
    var br = [], map = [];
    c.slots.forEach(function (el, i) {
      var R = override && override.slot === i ? override.R : (el ? elemR(el, mt) : null);
      if (R === null || R === undefined) { map.push(-1); return; }
      map.push(br.length); br.push({ a: SLOT_NODES[i][0], b: SLOT_NODES[i][1], R: R, slot: i, lvl: el && el.t === 'A' && !(override && override.slot === i) ? 1 : 0 });
    });
    var pb = -1, pn = probeNodes(c.probe);
    if (pn) {
      var Rp = override && override.slot === 'probe' ? override.R : mt.RV;
      if (Rp !== null) { pb = br.length; br.push({ a: pn[0], b: pn[1], R: Rp, probe: true }); }
    }
    return { net: { n: 8, src: { p: SRC.p, m: SRC.m, E: c.E, r: c.r }, br: br }, map: map, probe: pb };
  }
  function slotCurrents(c, override) {
    var b = buildNet(c, override), res = solveNetwork(b.net);
    if (res.idealShort || res.fail) return null;
    return b.map.map(function (k) { return k < 0 ? 0 : Math.abs(res.I[k]); });
  }
  function joinNames(list) { return list.length < 2 ? list.join('') : list.slice(0, -1).join(', ') + ' и ' + list[list.length - 1]; }
  // Does branch k lie on a closed loop together with the source? Loops go through branches that can
  // carry current (finite R, wires, ammeters). True when the ends of k are joined to the two source
  // terminals by two paths without common nodes (the graph has 8 nodes: plain search is enough).
  function onSourceLoop(net, k) {
    var e = net.br[k], p = net.src.p, m = net.src.m, adj = [];
    for (var v = 0; v < net.n; v++) adj.push([]);
    net.br.forEach(function (b, j) { if (j !== k && b.R !== Infinity && b.a !== b.b) { adj[b.a].push(b.b); adj[b.b].push(b.a); } });
    function reach(from, to, banned) {
      if (banned[from]) return false;
      var seen = {}, st = [from]; seen[from] = true;
      while (st.length) { var x = st.pop(); if (x === to) return true; adj[x].forEach(function (y) { if (!seen[y] && !banned[y]) { seen[y] = true; st.push(y); } }); }
      return false;
    }
    function tryPair(a, x, bb, y) {
      // Simple paths a -> x that avoid bb and y; for each, can bb reach y avoiding that path?
      var found = false;
      (function dfs(v, used) {
        if (found) return;
        if (v === x) { if (reach(bb, y, used)) found = true; return; }
        adj[v].forEach(function (w) { if (found || used[w] || w === bb || w === y) return; used[w] = true; dfs(w, used); delete used[w]; });
      })(a, (function () { var u = {}; u[a] = true; return u; })());
      return found;
    }
    if (e.a === e.b) return false;
    return tryPair(e.a, p, e.b, m) || tryPair(e.a, m, e.b, p);
  }

  // Full solution with readings and explanations. c = { E, r, meters, slots: [{t, v}] x9, probe }.
  function solveCircuit(c) {
    var mt = METERS[c.meters] || METERS.ideal;
    var b = buildNet(c), res = solveNetwork(b.net), nm = names(c.slots);
    var out = { idealShort: res.idealShort, srcShort: res.srcShort, Is: res.Is, U: res.U, els: [], probe: null, msgs: [], V: res.V, net: b.net, res: res };
    var label = function (i) { return nm[i] + ' (слот ' + (i + 1) + ')'; };
    // Short through wires only (without ammeters): to say what made the short.
    var wf = unionFind(8);
    c.slots.forEach(function (el, i) { if (el && el.t === 'wire') wf.union(SLOT_NODES[i][0], SLOT_NODES[i][1]); });
    var byWires = function (a, bb) { return wf.find(a) === wf.find(bb); };
    if (res.idealShort) {
      out.msgs.push({ level: 'err', text: 'Короткое замыкание идеального источника: его выводы соединены ' + (byWires(SRC.p, SRC.m) ? 'проводами' : 'через амперметр') +
        ' без сопротивления. Ток был бы бесконечным, такую цепь решить нельзя. У настоящего источника есть внутреннее сопротивление: задайте r больше нуля, и ток станет I = E/r.' });
      c.slots.forEach(function (el, i) { out.els.push({ slot: i + 1, t: el.t, v: el.v, name: nm[i], I: null, U: null, P: null }); });
      return out;
    }
    c.slots.forEach(function (el, i) {
      var k = b.map[i];
      if (k < 0) { out.els.push({ slot: i + 1, t: 'none', name: '', I: 0, U: null, P: 0 }); return; }
      var br = b.net.br[k], Va = res.V[br.a], Vb = res.V[br.b];
      var I = res.I[k], U = (Va === null || Vb === null) ? 0 : Va - Vb;
      var e = { slot: i + 1, t: el.t, v: el.v, name: nm[i], R: br.R, I: I, U: U, P: finite(br.R) ? I * I * br.R : 0, shorted: res.shorted[k] };
      if (el.t === 'lamp') { e.Pnom = el.v; e.glow = Math.min(1, e.P / GLOW_FULL); }
      if (el.t === 'A') e.reading = Math.abs(I);
      if (el.t === 'V') e.reading = Math.abs(U);
      out.els.push(e);
    });
    if (b.probe >= 0) {
      var pbr = b.net.br[b.probe], pa = res.V[pbr.a], pm = res.V[pbr.b];
      out.probe = { reading: (pa === null || pm === null) ? 0 : Math.abs(pa - pm), I: res.I[b.probe] };
    }
    out.Pint = res.Is * res.Is * c.r;
    out.Psrc = c.E * res.Is;
    var loads = out.els.filter(function (e) { return e.t === 'R' || e.t === 'lamp' || e.t === 'A'; });
    var explained = {}, vSeries = false;
    var span = function (n1, n2) { var a = wf.find(n1), bb = wf.find(n2); return a < bb ? a + ':' + bb : bb + ':' + a; };

    if (res.srcShort) {
      out.msgs.push({ level: 'err', text: 'Короткое замыкание источника: его выводы соединены ' + (byWires(SRC.p, SRC.m) ? 'проводами' : 'через амперметр (амперметр подключён прямо к источнику)') +
        '. Ток короткого замыкания I = E/r = ' + M.fmt(res.Is, 3) + ' А, напряжение на выводах 0, вся мощность E·I = ' + M.fmt(out.Psrc, 3) + ' Вт выделяется внутри источника. Остальные элементы обесточены.' });
      loads.forEach(function (e) { explained[e.slot] = true; });
    } else {
      // Elements whose terminals are joined by a wire: the current goes along the wire.
      loads.forEach(function (e) {
        var nd = SLOT_NODES[e.slot - 1];
        if (!byWires(nd[0], nd[1])) return;
        explained[e.slot] = true;
        out.msgs.push({ level: 'warn', text: e.t === 'A'
          ? 'Амперметр ' + label(e.slot - 1) + ' закорочен проводом: его выводы соединены проводом, весь ток идёт по проводу, и амперметр показывает 0.'
          : label(e.slot - 1) + ' закорочен: его выводы соединены проводом, ток через него не идёт.' });
      });
      // Ammeter straight across the source, or in parallel with an element (the element gets current
      // back when the ammeter is removed, or sits on the same pair of points while the ammeter carries current).
      out.els.forEach(function (a) {
        if (a.t !== 'A' || explained[a.slot]) return;
        var an = SLOT_NODES[a.slot - 1];
        if (span(an[0], an[1]) === span(SRC.p, SRC.m)) {
          out.srcAmmeter = true;
          out.msgs.push({ level: 'err', text: 'Амперметр ' + label(a.slot - 1) + ' подключён прямо к выводам источника (параллельно ему): это короткое замыкание через амперметр, ток ' + M.fmt(Math.abs(a.I), 3) +
            ' А ограничен только сопротивлениями r и R_A. Настоящий амперметр при этом может сгореть. Амперметр включают последовательно с нагрузкой.' });
        }
        var without = slotCurrents(c, { slot: a.slot - 1, R: null });
        if (!without) return;
        var shunted = loads.filter(function (e) {
          if (e.slot === a.slot || explained[e.slot] || (e.t !== 'R' && e.t !== 'lamp')) return false;
          var en = SLOT_NODES[e.slot - 1];
          return (span(en[0], en[1]) === span(an[0], an[1]) && Math.abs(a.I) >= EPS_I) || (without[e.slot - 1] > 1e-6 && Math.abs(e.I) < 0.05 * without[e.slot - 1]);
        });
        if (!shunted.length) return;
        shunted.forEach(function (e) { explained[e.slot] = true; });
        out.msgs.push({ level: 'err', text: 'Амперметр ' + label(a.slot - 1) + ' включён параллельно: ' + joinNames(shunted.map(function (e) { return e.name; })) +
          (shunted.length > 1 ? ' закорочены им' : ' закорочен им') + ' (сопротивление амперметра почти нулевое), ток идёт в обход. Амперметр включают последовательно с элементом.' });
      });
    }
    // Voltmeter in series: replacing it by a wire gives current to elements that are in series with it.
    // If a wire there would short an ideal source, a very small resistance is used instead.
    var vlist = out.els.filter(function (e) { return e.t === 'V'; }).map(function (e) { return { key: e.slot - 1, name: label(e.slot - 1), probe: false }; });
    if (b.probe >= 0) vlist.push({ key: 'probe', name: 'Вольтметр-щуп', probe: true });
    vlist.forEach(function (v) {
      var wired = slotCurrents(c, { slot: v.key, R: 0 }) || slotCurrents(c, { slot: v.key, R: 1e-6 });
      if (!wired) return;
      var ser = loads.filter(function (e) { return wired[e.slot - 1] > 1e-6 && Math.abs(e.I) < 0.02 * wired[e.slot - 1]; });
      if (!ser.length) return;
      vSeries = true;
      ser.forEach(function (e) { explained[e.slot] = true; });
      var who = joinNames(ser.map(function (e) { return e.name; }));
      if (v.probe) {
        out.msgs.push({ level: 'warn', text: 'Вольтметр-щуп подключён к разрыву цепи, поэтому оказался последовательно с ' + who + '. Его сопротивление очень велико: ток почти не идёт, а вольтметр показывает почти всё напряжение, приложенное к разрыву (' + M.fmt(out.probe.reading, 3) + ' В).' });
      } else {
        out.msgs.push({ level: 'err', text: 'Вольтметр ' + v.name + ' включён последовательно с ' + who + '. Его сопротивление очень велико, поэтому ток в этой ветви практически равен нулю' +
          (ser.some(function (e) { return e.t === 'lamp'; }) ? ' (лампы не горят)' : '') + ', а сам вольтметр показывает почти всё приложенное к ветви напряжение. Вольтметр подключают параллельно элементу.' });
      }
    });
    if (!res.srcShort && Math.abs(res.Is) < EPS_I && !vSeries) {
      out.msgs.push({ level: 'warn', text: 'Цепь разомкнута: нет замкнутого пути для тока через источник. Ток равен нулю, напряжение на выводах источника равно ЭДС.' });
      loads.forEach(function (e) { explained[e.slot] = true; });
    }
    // Remaining elements without current: either no loop through them and the source, or a loop exists
    // but the potentials of their terminals are equal.
    var noLoop = [], equal = [];
    loads.forEach(function (e) {
      if (explained[e.slot] || Math.abs(e.I) >= EPS_I) return;
      (onSourceLoop(b.net, b.map[e.slot - 1]) ? equal : noLoop).push(e);
    });
    if (noLoop.length) out.msgs.push({ level: 'warn', text: 'Через ' + joinNames(noLoop.map(function (e) { return label(e.slot - 1); })) + ' ток не идёт: ' + (noLoop.length > 1 ? 'они не входят' : 'элемент не входит') +
      ' ни в один замкнутый контур вместе с источником (ветвь оборвана или не соединена с источником).' });
    if (equal.length) out.msgs.push({ level: 'warn', text: 'Через ' + joinNames(equal.map(function (e) { return label(e.slot - 1); })) + ' ток не идёт: потенциалы ' + (equal.length > 1 ? 'их' : 'его') +
      ' выводов одинаковы - участок цепи с ' + (equal.length > 1 ? 'ними' : 'ним') + ' закорочен (параллельно этому участку подключён провод или амперметр).' });
    if (!res.srcShort && !out.srcAmmeter && Math.abs(res.Is) > 20) out.msgs.push({ level: 'warn', text: 'Ток источника ' + M.fmt(Math.abs(res.Is), 3) + ' А - почти короткое замыкание: внешнее сопротивление очень мало.' });
    out.els.forEach(function (e) {
      if (e.t === 'lamp' && e.P > 1.05 * e.Pnom) out.msgs.push({ level: 'warn', text: label(e.slot - 1) + ': мощность ' + M.fmt(e.P, 3) + ' Вт, в ' + times(M.fmt(e.P / e.Pnom, 3)) + ' больше номинальной - настоящая лампа быстро перегорела бы.' });
    });
    void mt;
    return out;
  }

  // ── State ─────────────────────────────────────────────────────────────
  function parseSlot(s) {
    if (s === 'W') return { t: 'wire', v: 0 };
    if (s === 'A') return { t: 'A', v: 0 };
    if (s === 'V') return { t: 'V', v: 0 };
    if (/^R\d+$/.test(s)) return { t: 'R', v: Number(s.slice(1)) };
    if (/^L\d+$/.test(s)) return { t: 'lamp', v: Number(s.slice(1)) };
    return { t: 'none', v: 0 };
  }
  var PRESETS = [
    { id: 'series', label: 'Последовательно: R₁, R₂ и амперметр', E: 12, r: 0, slots: ['A', 'R10', 'R20', '', '', 'W', 'W', 'W', 'W'], probe: '2', sel: 2 },
    { id: 'parallel', label: 'Параллельно: три резистора', E: 12, r: 0, slots: ['A', 'W', 'W', 'R10', 'R15', 'R30', 'W', 'W', 'W'], probe: 'src', sel: 4 },
    { id: 'mixed', label: 'Смешанное соединение', E: 12, r: 0, slots: ['R10', 'W', '', 'R20', 'R30', '', 'A', 'W', ''], probe: '4', sel: 1 },
    { id: 'lamps-par', label: 'Две лампы параллельно', E: 12, r: 0, slots: ['A', 'W', '', 'L6', 'L6', '', 'W', 'W', ''], probe: 'off', sel: 5 },
    { id: 'lamps-ser', label: 'Две лампы последовательно', E: 12, r: 0, slots: ['L6', '', '', 'L6', '', '', 'W', '', ''], probe: 'off', sel: 1 },
    { id: 'v-series', label: 'Ошибка: вольтметр последовательно', E: 12, r: 0, slots: ['V', '', '', 'L6', '', '', 'W', '', ''], probe: 'off', sel: 1 },
    { id: 'a-parallel', label: 'Ошибка: амперметр параллельно лампе', E: 12, r: 0, slots: ['L6', 'W', '', 'L6', 'A', '', 'W', 'W', ''], probe: 'off', sel: 5 },
    { id: 'short', label: 'Короткое замыкание источника', E: 12, r: 0.5, slots: ['W', 'W', '', 'W', 'L6', '', 'W', 'W', ''], probe: 'off', sel: 4 },
    { id: 'open', label: 'Обрыв цепи и вольтметр на разрыве', E: 12, r: 0, slots: ['A', 'R10', 'R20', '', '', '', 'W', 'W', 'W'], probe: '6', sel: 6 },
  ];
  function presetState(id) {
    var p = PRESETS.filter(function (x) { return x.id === id; })[0] || PRESETS[0];
    return { E: p.E, r: p.r, meters: 'ideal', slots: p.slots.map(parseSlot), probe: p.probe, sel: p.sel };
  }
  var TYPES = ['none', 'wire', 'R', 'lamp', 'A', 'V'];
  function cleanSlot(x) {
    var t = x && TYPES.indexOf(x.t) >= 0 ? x.t : 'none';
    var v = 0;
    if (t === 'R') { v = Math.round(Number(x.v)); if (!isFinite(v)) v = 10; v = Math.min(100, Math.max(1, v)); }
    if (t === 'lamp') { v = Number(x.v); if (LAMP_P.indexOf(v) < 0) v = 6; }
    return { t: t, v: v };
  }
  function clamp(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
  function cleanState(s) {
    var d = presetState('series');
    s = s && typeof s === 'object' ? s : {};
    var o = {};
    o.E = Math.round(clamp(s.E, 0.5, 24, d.E) * 2) / 2;
    o.r = Math.round(clamp(s.r, 0, 5, d.r) * 10) / 10;
    o.meters = s.meters === 'real' ? 'real' : 'ideal';
    o.slots = Array.isArray(s.slots) && s.slots.length === 9 ? s.slots.map(cleanSlot) : d.slots;
    var pr = String(s.probe);
    o.probe = pr === 'off' || pr === 'src' || /^[1-9]$/.test(pr) ? pr : (s.probe === undefined ? d.probe : 'off');
    o.sel = Math.round(clamp(s.sel, 1, 9, d.sel));
    return o;
  }

  var model = {
    solveNetwork: solveNetwork, solveCircuit: solveCircuit, gauss: gauss, lampR: lampR, presetState: presetState, cleanState: cleanState,
    PRESETS: PRESETS, SLOT_NODES: SLOT_NODES, METERS: METERS, LAMP_U: LAMP_U, LAMP_P: LAMP_P, GLOW_FULL: GLOW_FULL,
  };

  // ── Component ─────────────────────────────────────────────────────────
  var TYPE_OPTS = [
    { value: 'none', label: 'пусто (разрыв)' }, { value: 'wire', label: 'провод' }, { value: 'R', label: 'резистор' },
    { value: 'lamp', label: 'лампа' }, { value: 'A', label: 'амперметр' }, { value: 'V', label: 'вольтметр' },
  ];
  var SLOT_OPTS = ['1 - верх, слева', '2 - верх, в середине', '3 - верх, справа', '4 - перемычка слева', '5 - перемычка в середине', '6 - перемычка справа', '7 - низ, слева', '8 - низ, в середине', '9 - низ, справа'];
  var TYPE_WORD = { none: 'разрыв', wire: 'провод', R: 'резистор', lamp: 'лампа', A: 'амперметр', V: 'вольтметр' };

  function component(ctx, init) {
    var st = cleanState(init);
    var sol = null;
    function A(x) { return M.fmt(Math.abs(x) < 1e-12 ? 0 : x, 3); }

    var presetCtl = ctx.select({ label: 'Готовая схема', options: [{ value: '', label: '- выберите -' }].concat(PRESETS.map(function (p) { return { value: p.id, label: p.label }; })), value: '',
      onChange: function (v) { if (!v) return; st = presetState(v); sync(); redraw(); } });
    var eCtl = ctx.slider({ label: 'ЭДС источника E', unit: 'В', min: 0.5, max: 24, step: 0.5, value: st.E, onInput: function (v) { st.E = v; redraw(); } });
    var rCtl = ctx.slider({ label: 'Внутреннее сопротивление r', unit: 'Ом', min: 0, max: 5, step: 0.1, value: st.r, onInput: function (v) { st.r = v; redraw(); } });
    var mCtl = ctx.choice({ label: 'Измерительные приборы', value: st.meters, options: [{ value: 'ideal', label: 'идеальные' }, { value: 'real', label: 'реальные' }], onChange: function (v) { st.meters = v; redraw(); } });
    var pCtl = ctx.select({ label: 'Вольтметр-щуп подключён параллельно', options: [{ value: 'off', label: 'не подключён' }, { value: 'src', label: 'источнику' }].concat(SLOT_OPTS.map(function (s, i) { return { value: String(i + 1), label: 'слоту ' + s }; })), value: st.probe,
      onChange: function (v) { st.probe = v; redraw(); } });
    var slotBox = document.createElement('div'); slotBox.className = 'viz-group'; ctx.controls.appendChild(slotBox);
    var sCtl = ctx.select({ parent: slotBox, label: 'Слот', options: SLOT_OPTS.map(function (s, i) { return { value: String(i + 1), label: s }; }), value: String(st.sel), onChange: function (v) { st.sel = Number(v); syncSlot(); redraw(); } });
    var tCtl = ctx.select({ parent: slotBox, label: 'Элемент в слоте', options: TYPE_OPTS, value: cur().t, onChange: function (v) { setType(v); } });
    var vCtl = ctx.slider({ parent: slotBox, label: 'Сопротивление резистора', unit: 'Ом', min: 1, max: 100, step: 1, value: 10, onInput: function (v) { cur().v = v; redraw(); } });
    var lCtl = ctx.select({ parent: slotBox, label: 'Лампа (номинал при ' + LAMP_U + ' В)', options: LAMP_P.map(function (p) { return { value: String(p), label: p + ' Вт, R = ' + M.fmt(lampR(p), 3) + ' Ом' }; }), value: '6',
      onChange: function (v) { cur().v = Number(v); redraw(); } });
    var ro = ctx.readout();
    var hint = document.createElement('p'); hint.className = 'hint';
    hint.textContent = 'Щелчок по слоту на схеме выбирает его. Клавиатура (фокус на схеме): стрелки выбирают слот, Пробел или Enter меняет элемент, клавиши + и - меняют сопротивление или лампу, Delete убирает элемент.';
    ctx.controls.appendChild(hint);
    ctx.under.hidden = false;
    var msgBox = document.createElement('div'); ctx.under.appendChild(msgBox);
    var tableBox = document.createElement('div'); ctx.under.appendChild(tableBox);

    function cur() { return st.slots[st.sel - 1]; }
    function setType(t) {
      var el = cur();
      el.t = t; el.v = t === 'R' ? (el.v >= 1 && el.v <= 100 ? Math.round(el.v) : 10) : t === 'lamp' ? 6 : 0;
      syncSlot(); redraw();
    }
    function syncSlot() {
      var el = cur();
      sCtl.set(String(st.sel)); tCtl.set(el.t);
      vCtl.wrap.hidden = el.t !== 'R'; lCtl.wrap.hidden = el.t !== 'lamp';
      if (el.t === 'R') vCtl.set(el.v);
      if (el.t === 'lamp') lCtl.set(String(el.v));
    }
    function sync() { eCtl.set(st.E); rCtl.set(st.r); mCtl.set(st.meters); pCtl.set(st.probe); syncSlot(); }

    var cv = ctx.canvas({ label: 'Схема цепи: источник слева, девять слотов для элементов', focusable: true, height: function (w) { return w < 520 ? 330 : Math.max(320, Math.min(430, w * 0.52)); }, draw: draw });
    var geo = null;

    function layout(w, h) {
      var x0 = 30, x3 = w - 86, dx = (x3 - x0) / 3;
      return { xs: [x0, x0 + dx, x0 + 2 * dx, x3], yT: 58, yB: h - 30, dx: dx, w: w, h: h };
    }
    function nodeXY(L, k) { return [L.xs[k % 4], k < 4 ? L.yT : L.yB]; }
    function arrowHead(g, x, y, ang, size, color) {
      g.fillStyle = color; g.beginPath(); g.moveTo(x + size * Math.cos(ang), y + size * Math.sin(ang));
      g.lineTo(x + size * Math.cos(ang + 2.5), y + size * Math.sin(ang + 2.5)); g.lineTo(x + size * Math.cos(ang - 2.5), y + size * Math.sin(ang - 2.5)); g.fill();
    }

    function drawSlot(g, c, L, i) {
      var nd = SLOT_NODES[i], p1 = nodeXY(L, nd[0]), p2 = nodeXY(L, nd[1]);
      var el = st.slots[i], e = sol && sol.els[i];
      var mx = (p1[0] + p2[0]) / 2, my = (p1[1] + p2[1]) / 2;
      var ux = Math.sign(p2[0] - p1[0]), uy = Math.sign(p2[1] - p1[1]);
      var vert = uy !== 0, half = 15;
      g.lineWidth = 2; g.strokeStyle = c.text;
      if (el.t === 'none') {
        g.strokeStyle = c.mute; g.beginPath(); g.moveTo(p1[0], p1[1]); g.lineTo(p1[0] + ux * 8, p1[1] + uy * 8); g.moveTo(p2[0], p2[1]); g.lineTo(p2[0] - ux * 8, p2[1] - uy * 8); g.stroke();
        g.setLineDash([2, 5]); g.lineWidth = 1; g.strokeStyle = c.border; g.beginPath(); g.moveTo(p1[0] + ux * 10, p1[1] + uy * 10); g.lineTo(p2[0] - ux * 10, p2[1] - uy * 10); g.stroke(); g.setLineDash([]);
      } else if (el.t === 'wire') {
        g.beginPath(); g.moveTo(p1[0], p1[1]); g.lineTo(p2[0], p2[1]); g.stroke();
      } else {
        var r0 = el.t === 'R' ? half : 12;
        g.beginPath(); g.moveTo(p1[0], p1[1]); g.lineTo(mx - ux * r0, my - uy * r0); g.moveTo(mx + ux * r0, my + uy * r0); g.lineTo(p2[0], p2[1]); g.stroke();
        if (el.t === 'R') {
          g.fillStyle = c.bg; var rw = vert ? 12 : 2 * half, rh = vert ? 2 * half : 12;
          g.fillRect(mx - rw / 2, my - rh / 2, rw, rh); g.strokeRect(mx - rw / 2, my - rh / 2, rw, rh);
        } else if (el.t === 'lamp') {
          var glow = e && e.glow ? e.glow : 0;
          if (glow > 0.003) {
            g.fillStyle = c.amber; g.globalAlpha = 0.18 + 0.5 * glow; g.beginPath(); g.arc(mx, my, 12 + 12 * glow, 0, 7); g.fill(); g.globalAlpha = 1;
          }
          g.fillStyle = glow > 0.003 ? c.amber : c.bg; g.globalAlpha = glow > 0.003 ? 0.35 + 0.65 * glow : 1; g.beginPath(); g.arc(mx, my, 12, 0, 7); g.fill(); g.globalAlpha = 1;
          g.strokeStyle = c.text; g.beginPath(); g.arc(mx, my, 12, 0, 7); g.stroke();
          var d = 12 / Math.SQRT2; g.beginPath(); g.moveTo(mx - d, my - d); g.lineTo(mx + d, my + d); g.moveTo(mx + d, my - d); g.lineTo(mx - d, my + d); g.stroke();
        } else {
          g.fillStyle = c.bg; g.beginPath(); g.arc(mx, my, 12, 0, 7); g.fill(); g.stroke();
          g.fillStyle = c.text; g.font = 'bold 13px system-ui'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(el.t, mx, my + 1); g.textBaseline = 'alphabetic';
        }
      }
      // Current arrow (conventional direction) on the lead near the first node.
      if (e && el.t !== 'none' && typeof e.I === 'number' && Math.abs(e.I) >= EPS_I && !(el.t === 'V' && st.meters === 'ideal')) {
        var dir = e.I > 0 ? 1 : -1, ax = p1[0] + (p2[0] - p1[0]) * 0.2, ay = p1[1] + (p2[1] - p1[1]) * 0.2;
        arrowHead(g, ax, ay, Math.atan2((p2[1] - p1[1]) * dir, (p2[0] - p1[0]) * dir), 7, c.blue);
      }
      // Labels inside the cells.
      var text = '';
      if (el.t === 'R') text = e.name + ' ' + M.fmt(el.v, 3) + ' Ом';
      else if (el.t === 'lamp') text = e.name + ' ' + el.v + ' Вт';
      else if (el.t === 'A') text = e.name + ': ' + (e.reading === undefined ? '-' : A(e.reading) + ' А');
      else if (el.t === 'V') text = e.name + ': ' + (e.reading === undefined ? '-' : A(e.reading) + ' В');
      if (text) {
        var fs = L.dx < 90 ? 10.5 : 12;
        g.font = (el.t === 'A' || el.t === 'V' ? 'bold ' : '') + fs + 'px system-ui'; g.fillStyle = el.t === 'A' || el.t === 'V' ? c.text : c.soft;
        if (vert) { var parts = text.split(/: | (?=\d)/); g.textAlign = 'left'; g.fillText(parts[0], mx + 20, my - 3); if (parts[1]) g.fillText(parts[1], mx + 20, my + fs + 1); }
        else { g.textAlign = 'center'; g.fillText(text, mx, nd[0] < 4 ? my + 34 : my - 24); }
      }
      if (i + 1 === st.sel) {
        g.strokeStyle = c.blue; g.lineWidth = 2; g.setLineDash([5, 3]);
        var bw = vert ? 34 : Math.min(L.dx - 14, 52), bh = vert ? Math.min(L.yB - L.yT - 20, 52) : 34;
        g.strokeRect(mx - bw / 2, my - bh / 2, bw, bh); g.setLineDash([]);
      }
      if (geo) geo.push({ i: i, x1: p1[0], y1: p1[1], x2: p2[0], y2: p2[1] });
    }

    function draw(g, w, h) {
      var c = ctx.colors();
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var L = layout(w, h); geo = [];
      // Source on the left between node 0 (+) and node 4 (−).
      var sx = L.xs[0], sy = (L.yT + L.yB) / 2;
      g.strokeStyle = c.text; g.lineWidth = 2;
      g.beginPath(); g.moveTo(sx, L.yT); g.lineTo(sx, sy - 8); g.moveTo(sx, sy + 6); g.lineTo(sx, L.yB); g.stroke();
      g.lineWidth = 3; g.beginPath(); g.moveTo(sx - 14, sy - 8); g.lineTo(sx + 14, sy - 8); g.stroke();
      g.lineWidth = 5; g.beginPath(); g.moveTo(sx - 7, sy + 4); g.lineTo(sx + 7, sy + 4); g.stroke();
      g.fillStyle = c.soft; g.font = 'bold 12px system-ui'; g.textAlign = 'right'; g.fillText('+', sx - 16, sy - 10); g.fillText('−', sx - 11, sy + 14);
      var fs = L.dx < 90 ? 10.5 : 12;
      g.font = fs + 'px system-ui'; g.textAlign = 'left'; g.fillStyle = c.soft;
      g.fillText('E = ' + M.fmt(st.E, 3) + ' В', sx + 20, sy - 40);
      g.fillText('r = ' + M.fmt(st.r, 3) + ' Ом', sx + 20, sy + 46);
      if (sol && !sol.idealShort && Math.abs(sol.Is) >= EPS_I) arrowHead(g, sx, L.yT + 18, sol.Is > 0 ? -Math.PI / 2 : Math.PI / 2, 7, c.blue);
      for (var i = 0; i < 9; i++) drawSlot(g, c, L, i);
      g.fillStyle = c.text;
      for (var k = 0; k < 8; k++) { var p = nodeXY(L, k); g.beginPath(); g.arc(p[0], p[1], 3.2, 0, 7); g.fill(); }
      // Probe voltmeter: markers at its nodes and a display at the top.
      var pn = probeNodes(st.probe);
      if (pn) {
        [0, 1].forEach(function (j) {
          var q = nodeXY(L, pn[j]);
          g.strokeStyle = c.amber; g.lineWidth = 2.5; g.beginPath(); g.arc(q[0], q[1], 8, 0, 7); g.stroke();
          g.fillStyle = c.amber; g.font = 'bold 12px system-ui'; g.textAlign = 'center';
          var top = pn[j] < 4; g.fillText('V', q[0] + (q[0] > w - 100 ? -14 : 14), q[1] + (top ? -10 : 18));
        });
      }
      var box = pn ? 'Вольтметр-щуп: ' + (sol && sol.probe ? A(sol.probe.reading) + ' В' : '-') : 'Вольтметр-щуп не подключён';
      g.font = 'bold 12px system-ui'; var bw = g.measureText(box).width + 20;
      g.fillStyle = c.panel; g.strokeStyle = pn ? c.amber : c.border; g.lineWidth = 1.5;
      g.fillRect(w - bw - 8, 8, bw, 26); g.strokeRect(w - bw - 8, 8, bw, 26);
      g.fillStyle = pn ? c.text : c.mute; g.textAlign = 'left'; g.fillText(box, w - bw + 2, 26);
      if (sol && sol.idealShort) {
        g.fillStyle = c.red; g.font = 'bold 13px system-ui'; g.textAlign = 'left'; g.fillText('Короткое замыкание идеального источника!', 10, 26);
      }
      if (document.activeElement === cv.el) { g.strokeStyle = c.blue; g.lineWidth = 2; g.strokeRect(2, 2, w - 4, h - 4); }
    }

    function hitSlot(x, y) {
      var best = -1, bd = 26;
      (geo || []).forEach(function (s) {
        var vx = s.x2 - s.x1, vy = s.y2 - s.y1, t = Math.max(0, Math.min(1, ((x - s.x1) * vx + (y - s.y1) * vy) / (vx * vx + vy * vy)));
        var d = Math.hypot(x - (s.x1 + t * vx), y - (s.y1 + t * vy));
        if (t > 0.08 && t < 0.92 && d < bd) { bd = d; best = s.i; }
      });
      return best;
    }
    ctx.on(cv.el, 'pointerdown', function (e) {
      var r = cv.el.getBoundingClientRect(), k = hitSlot(e.clientX - r.left, e.clientY - r.top);
      if (k < 0) return;
      st.sel = k + 1; syncSlot(); redraw(); ctx.emit();
    });
    ctx.on(cv.el, 'keydown', function (e) {
      var el = cur(), handled = true;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') st.sel = st.sel % 9 + 1;
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') st.sel = (st.sel + 7) % 9 + 1;
      else if (e.key === ' ' || e.key === 'Enter') { setType(TYPES[(TYPES.indexOf(el.t) + 1) % TYPES.length]); }
      else if (e.key === 'Delete' || e.key === 'Backspace') { setType('none'); }
      else if (e.key === '+' || e.key === '=' || e.key === '-' || e.key === '_' || e.key === '−') {
        var up = e.key === '+' || e.key === '=';
        if (el.t === 'R') el.v = Math.min(100, Math.max(1, el.v + (up ? 1 : -1)));
        else if (el.t === 'lamp') el.v = LAMP_P[Math.min(2, Math.max(0, LAMP_P.indexOf(el.v) + (up ? 1 : -1)))];
        else handled = false;
      } else handled = false;
      if (!handled) return;
      e.preventDefault(); syncSlot(); redraw(); ctx.emit();
    });
    ctx.on(cv.el, 'focus', function () { cv.draw(); });
    ctx.on(cv.el, 'blur', function () { cv.draw(); });

    function elemText(e) {
      if (e.t === 'R') return 'резистор ' + e.name + ' ' + M.fmt(e.v, 3) + ' Ом';
      if (e.t === 'lamp') return 'лампа ' + e.name + ' (' + e.v + ' Вт)';
      if (e.t === 'A') return 'амперметр ' + e.name;
      if (e.t === 'V') return 'вольтметр ' + e.name;
      return TYPE_WORD[e.t];
    }
    function redraw() {
      sol = solveCircuit(st);
      var rows = [];
      if (sol.idealShort) {
        rows.push(['Ток источника', 'бесконечный (КЗ)']);
      } else {
        rows.push(['Ток источника I', A(sol.Is) + ' А']);
        rows.push(['Напряжение на выводах U', A(sol.U) + ' В']);
        rows.push(['Мощность источника E·I', A(sol.Psrc) + ' Вт']);
        rows.push(['Потери внутри источника I²r', A(sol.Pint) + ' Вт']);
        rows.push(['Сопротивление внешней цепи', Math.abs(sol.Is) >= EPS_I ? (Math.abs(sol.U) < 1e-12 ? '0 Ом' : A(sol.U / sol.Is) + ' Ом') : 'бесконечно (разрыв)']);
      }
      if (sol.probe) rows.push(['Вольтметр-щуп', A(sol.probe.reading) + ' В']);
      sol.els.forEach(function (e) { if ((e.t === 'A' || e.t === 'V') && e.reading !== undefined) rows.push([e.name + ' (слот ' + e.slot + ')', A(e.reading) + (e.t === 'A' ? ' А' : ' В')]); });
      var mt = METERS[st.meters];
      rows.push(['Сопротивление амперметра', st.meters === 'ideal' ? '0' : M.fmt(mt.RA, 3) + ' Ом']);
      rows.push(['Сопротивление вольтметра', st.meters === 'ideal' ? '∞' : M.fmt(mt.RV / 1000, 3) + ' кОм']);
      ro.set(rows);

      msgBox.innerHTML = '';
      sol.msgs.forEach(function (m) { var p = document.createElement('p'); p.className = 'msg ' + (m.level === 'err' ? 'err' : 'warn'); p.textContent = m.text; msgBox.appendChild(p); });
      if (!sol.msgs.length) { var ok = document.createElement('p'); ok.className = 'hint'; ok.textContent = 'Цепь замкнута, ошибок подключения нет. Стрелки на схеме - направление тока (от «+» источника к «−»).'; msgBox.appendChild(ok); }
      var list = sol.els.filter(function (e) { return e.t !== 'none' && e.t !== 'wire'; });
      var head = '<table class="viz-table"><thead><tr><th>Элемент (слот)</th><th>R, Ом</th><th>I, А</th><th>U, В</th><th>P, Вт</th></tr></thead><tbody>';
      var body = sol.idealShort ? '' : list.map(function (e) {
        var R = e.R === Infinity ? '∞' : M.fmt(e.R, 3);
        var I = e.t === 'V' && e.R === Infinity ? '0' : A(Math.abs(e.I));
        return '<tr><td>' + ctx.esc(e.name) + (e.t === 'lamp' ? ', ' + e.Pnom + ' Вт' : '') + ' (' + e.slot + ')</td><td>' + R + '</td><td>' + I + '</td><td>' + A(Math.abs(e.U)) + '</td><td>' + A(e.P) + '</td></tr>';
      }).join('');
      if (!sol.idealShort) body += '<tr><td>Источник (r; E·I)</td><td>' + M.fmt(st.r, 3) + '</td><td>' + A(Math.abs(sol.Is)) + '</td><td>' + A(Math.abs(sol.U)) + '</td><td>' + A(sol.Psrc) + '</td></tr>';
      tableBox.innerHTML = list.length || !sol.idealShort ? head + body + '</tbody></table>' : '';

      var parts = list.map(function (e) { return 'слот ' + e.slot + ' - ' + elemText(e); });
      ctx.describe('Источник E = ' + M.fmt(st.E, 3) + ' В, r = ' + M.fmt(st.r, 3) + ' Ом. ' + (parts.length ? 'Элементы: ' + parts.join('; ') + '. ' : 'Элементов нет. ') +
        (sol.idealShort ? 'Короткое замыкание идеального источника: ток не определён. ' : 'Ток источника ' + A(sol.Is) + ' А, напряжение на выводах ' + A(sol.U) + ' В. ') +
        (sol.probe ? 'Вольтметр-щуп показывает ' + A(sol.probe.reading) + ' В. ' : '') + (sol.msgs.length ? sol.msgs[0].text : '') +
        ' Выбран слот ' + st.sel + ': ' + elemText(Object.assign({ name: (sol.els[st.sel - 1] || {}).name || '' }, cur())) + '.');
      cv.draw();
    }
    syncSlot(); redraw();

    function snapshot() {
      return { E: st.E, r: st.r, meters: st.meters, slots: st.slots.map(function (s) { return { t: s.t, v: s.v }; }), probe: st.probe, sel: st.sel };
    }
    return {
      getState: snapshot,
      setState: function (s) { st = cleanState(s); sync(); redraw(); },
      reset: function (s) { st = cleanState(s); presetCtl.set(''); sync(); redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});

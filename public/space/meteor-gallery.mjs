// B237 METEORGALLERY: archive of decoded Meteor passes with a full-screen viewer.
// B277: passes -> groups -> main products -> processed versions.
// Data: GET /api/v1/space/meteor/passes (paged, newest first),
//       GET /api/v1/space/meteor/images/:pass/:i[?thumb=1&w=..][&download=1].
const $ = (id) => document.getElementById(id);
const API = '/api/v1/space/meteor';
const THUMB_W = { small: 200, medium: 320, large: 480 };
const state = { passes: [], next: null, loading: false, sat: '', kind: 'all', size: 'medium', viewer: null, route: { pass: null, family: null } };

function esc(s) { return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function fmtDate(ms) {
  if (!Number.isFinite(ms)) return '—';
  return new Date(ms).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}
function fmtBytes(n) { if (!Number.isFinite(n)) return ''; return n >= 1048576 ? (n / 1048576).toFixed(1) + ' МБ' : Math.max(1, Math.round(n / 1024)) + ' КБ'; }
function passTime(p) {
  if (Number.isFinite(p.aos)) return p.aos;
  if (Number.isFinite(p.started_at)) return p.started_at;
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z/.exec(p.pass_id || '');
  return m ? Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : NaN;
}
function plural(n, forms) { const a = Math.abs(n) % 100, b = a % 10; return forms[a > 10 && a < 20 ? 2 : b === 1 ? 0 : b >= 2 && b <= 4 ? 1 : 2]; }
const IMAGES = ['снимок', 'снимка', 'снимков'], PASSES = ['пролёт', 'пролёта', 'пролётов'];
function satName(p) { return p.name || (p.object_id ? p.object_id.replace('satellite:', 'NORAD ') : 'Meteor'); }

// SatDump file names -> operator labels.
export function imageLabel(name) {
  const base = String(name || '').replace(/\.[a-z0-9]+$/i, '');
  const low = base.toLowerCase();
  const tags = [];
  if (/corrected/.test(low)) tags.push('с коррекцией');
  if (/projected|_proj|map/.test(low)) tags.push('проекция');
  if (/equaliz/.test(low)) tags.push('выравнивание');
  if (/thermal|temperature|_ir\b/.test(low)) tags.push('ИК');
  let main = null;
  const rgb = /(?:rgb|composite)[_-]?([0-9]{3})|(?:^|[_-])([0-9]{3})(?:[_-]|$)/.exec(low);
  const ch = /(?:channel|ch|msu[_-]?mr)[_-]?([1-6])(?![0-9])/.exec(low);
  if (/false[_-]?color/.test(low)) main = 'Ложные цвета';
  else if (/natural/.test(low)) main = 'Естественные цвета';
  else if (rgb) main = 'Композит RGB ' + (rgb[1] || rgb[2]);
  else if (ch) main = 'Канал ' + ch[1];
  else if (/rgb|color/.test(low)) main = 'Цветной композит';
  return { text: main ? main + (tags.length ? ' · ' + tags.join(', ') : '') : base, kind: main && /Канал/.test(main) ? 'channel' : main ? 'composite' : 'other' };
}

async function api(path) {
  const r = await fetch(path, { credentials: 'same-origin', cache: 'no-store' });
  let body = null; try { body = await r.json(); } catch (_) {}
  if (!r.ok) { const e = new Error(body?.error || 'http_' + r.status); e.code = body?.error || 'http_' + r.status; e.status = r.status; throw e; }
  return body;
}
function errorText(e) {
  const map = {
    meteor_gallery_unsupported: 'ACS-Space ещё не обновлён до версии с архивом снимков (B237). Последние снимки видны на странице пролётов.',
    forbidden: 'Недостаточно прав (нужно sdr.archive.view)', unauthenticated: 'Сессия истекла — войдите снова',
    compute_offline: 'ACS-Space не на связи', space_relay_unreachable: 'Space Relay недоступен', meteor_unavailable: 'Сервис Meteor недоступен',
  };
  return map[e?.code] || String(e?.code || e?.message || e);
}

function imageUrl(pass, i, { thumb = false, download = false } = {}) {
  const q = [];
  if (thumb) q.push('thumb=1', 'w=' + THUMB_W[state.size]);
  if (download) q.push('download=1');
  return API + '/images/' + encodeURIComponent(pass) + '/' + i + (q.length ? '?' + q.join('&') : '');
}

// B277: pass -> groups (composites / channels / other) -> main products ->
// processed variants of one product. SatDump writes every product several
// times (as received, corrected, projected, equalized, filled); the gallery
// shows each product once and keeps its processed versions one level deeper.
const VARIANTS = [
  [/corrected/, 'коррекция'], [/projected|(?:^|[_-])proj(?:[_-]|$)|(?:^|[_-])map(?:[_-]|$)/, 'проекция'],
  [/equaliz\w*/, 'выравнивание'], [/(?:^|[_-])filled(?:[_-]|$)|\(filled\)/, 'заполнено'],
  [/enhanced/, 'улучшение'], [/normali[sz]ed/, 'нормализация'],
];
const GROUPS = [['composite', 'Цветные композиты'], ['channel', 'Каналы MSU-MR'], ['other', 'Прочие продукты']];
export function imageVariant(img) {
  const full = String(img.path || img.name || '').toLowerCase();
  let orig = String(img.name || '').replace(/\.[a-z0-9]+$/i, '');
  const tags = [];
  for (const [re, tag] of VARIANTS) {
    if (re.test(full) && !tags.includes(tag)) tags.push(tag);
    orig = orig.replace(new RegExp(re.source, 'gi'), '_');
  }
  orig = orig.replace(/[\s_-]+/g, '_').replace(/^_+|_+$/g, '') || 'image';
  const base = orig.toLowerCase();
  const label = imageLabel(base + '.png');
  const generic = label.kind === 'other' || label.text === 'Цветной композит';
  const pretty = orig.replace(/^(?:rgb|msu[_-]?mr|composite)_+/i, '').replace(/^msu[_-]?mr_+/i, '').replace(/_/g, ' ');
  return {
    family: label.kind + ':' + (generic ? base : label.text),
    familyLabel: generic && label.kind === 'composite' ? 'Композит ' + pretty : generic ? pretty : label.text,
    kind: label.kind, tags, primary: tags.length === 0,
  };
}
function familyOrder(f) {
  const t = f.label.toLowerCase();
  if (f.kind === 'composite') return (/естеств/.test(t) ? 0 : /ложн/.test(t) ? 1 : 2) * 1000 + (Number((/(\d{3})/.exec(t) || [])[1]) || 999);
  if (f.kind === 'channel') return Number((/(\d)/.exec(t) || [])[1]) || 9;
  return 0;
}
export function organize(images) {
  const fams = new Map();
  for (const img of images || []) {
    const v = imageVariant(img);
    if (!fams.has(v.family)) fams.set(v.family, { key: v.family, label: v.familyLabel, kind: v.kind, items: [] });
    fams.get(v.family).items.push({ ...img, variant: v });
  }
  for (const f of fams.values()) {
    // A tag every version shares (e.g. all from "MSU-MR (Filled)") tells nothing.
    for (const tag of ['заполнено']) {
      if (f.items.every((i) => i.variant.tags.includes(tag))) for (const i of f.items) i.variant = { ...i.variant, tags: i.variant.tags.filter((t) => t !== tag) };
    }
    // main = the product as received; else the least processed one
    f.items.sort((a, b) => a.variant.tags.length - b.variant.tags.length || String(a.name).localeCompare(String(b.name)));
    f.main = f.items[0];
    f.processed = f.items.slice(1);
  }
  return GROUPS.map(([kind, title]) => ({
    kind, title,
    families: [...fams.values()].filter((f) => f.kind === kind).sort((a, b) => familyOrder(a) - familyOrder(b) || a.label.localeCompare(b.label, 'ru')),
  })).filter((g) => g.families.length);
}
function variantText(img) { return img.variant.tags.length ? img.variant.tags.map((t) => t[0].toUpperCase() + t.slice(1)).join(' · ') : 'Основной (как принят)'; }
function sizeText(img) { return [img.width && img.height ? img.width + '×' + img.height : '', fmtBytes(img.bytes)].filter(Boolean).join(' · '); }
function coverOf(p) {
  const groups = organize(p.images);
  const fam = groups[0]?.families[0];
  return fam ? fam.main : null;
}

async function load(more = false) {
  if (state.loading) return;
  state.loading = true;
  $('error').hidden = true;
  try {
    const q = new URLSearchParams({ limit: '12' });
    if (more && state.next) q.set('before', state.next);
    if (state.sat) q.set('object_id', state.sat);
    const r = await api(API + '/passes?' + q);
    state.passes = more ? state.passes.concat(r.passes || []) : (r.passes || []);
    state.next = r.next_before || null;
    readRoute();
    // A link to an older pass: page back until it is loaded (bounded).
    if (state.route.pass && !findPass(state.route.pass) && state.next && (state.deepPages = (state.deepPages || 0) + 1) <= 8) {
      state.loading = false;
      return load(true);
    }
    render();
    openFromUrl();
  } catch (e) {
    $('error').textContent = errorText(e);
    $('error').hidden = false;
    if (!more) $('passes').innerHTML = '';
  } finally {
    state.loading = false;
    $('more').hidden = !state.next || !!state.route.pass;
  }
}

function findPass(id) { return state.passes.find((p) => p.pass_id === id) || null; }
function readRoute() {
  const q = new URLSearchParams(location.search);
  state.route = { pass: q.get('pass') || null, family: q.get('family') || null };
}
function go(pass, family = null, { replace = false } = {}) {
  const u = new URL(location.href);
  u.searchParams.delete('image');
  if (pass) u.searchParams.set('pass', pass); else u.searchParams.delete('pass');
  if (family) u.searchParams.set('family', family); else u.searchParams.delete('family');
  history[replace ? 'replaceState' : 'pushState']({ gal: 1 }, '', u);
  readRoute();
  render();
  window.scrollTo({ top: 0 });
}

function passChips(p) {
  return [
    Number.isFinite(p.max_el_deg) ? 'макс. ' + Math.round(p.max_el_deg) + '°' : null,
    p.center_hz ? (p.center_hz / 1e6).toFixed(3) + ' МГц' : null,
    p.receiver_id ? 'приёмник ' + p.receiver_id : null,
    p.node === 'hub' ? 'HUB' : null,
    Number.isFinite(p.signal_duration_s) ? Math.round(p.signal_duration_s / 60) + ' мин записи' : null,
    p.profile || null,
  ].filter(Boolean);
}
function thumb(p, img, { cls = '', caption, small, data = '' } = {}) {
  return '<button type="button" class="gal-thumb ' + cls + '" ' + data + ' title="' + esc(img.path || img.name) + '">' +
    '<img loading="lazy" decoding="async" src="' + imageUrl(p.pass_id, img.image, { thumb: true }) + '" alt="' + esc(caption) + '">' +
    '<span><b>' + esc(caption) + '</b><small>' + esc(small) + '</small></span></button>';
}
function dayLabel(ms) {
  if (!Number.isFinite(ms)) return 'Без даты';
  const d = new Date(ms), today = new Date(), y = new Date(Date.now() - 86400000);
  const same = (a, b) => a.toDateString() === b.toDateString();
  if (same(d, today)) return 'Сегодня';
  if (same(d, y)) return 'Вчера';
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
}

function render() {
  const root = $('passes');
  const sats = new Map();
  for (const p of state.passes) if (p.object_id) sats.set(p.object_id, satName(p));
  const sel = $('satFilter');
  for (const [id, name] of sats) if (![...sel.options].some((o) => o.value === id)) sel.add(new Option(name, id));
  $('kindWrap').hidden = !state.route.pass || !!state.route.family;
  $('more').hidden = !state.next || !!state.route.pass;
  if (state.route.pass) return renderPass(root);
  const imgCount = state.passes.reduce((s, p) => s + p.images.length, 0);
  $('summary').textContent = state.passes.length + ' ' + plural(state.passes.length, PASSES) + ' · ' + imgCount + ' ' + plural(imgCount, IMAGES) + (state.next ? ' · есть более ранние' : '');
  $('crumbs').innerHTML = '<b>Все пролёты</b>';
  if (!state.passes.length) { root.innerHTML = '<article class="meteor-loading">Декодированных пролётов пока нет.</article>'; return; }
  // Level 1: passes grouped by day, one cover per pass.
  const days = [];
  for (const [pi, p] of state.passes.entries()) {
    const label = dayLabel(passTime(p));
    if (!days.length || days.at(-1).label !== label) days.push({ label, items: [] });
    days.at(-1).items.push([pi, p]);
  }
  root.innerHTML = days.map((d) => '<section class="gal-day"><h3>' + esc(d.label) + '</h3><div class="gal-cards ' + state.size + '">' + d.items.map(([pi, p]) => {
    const groups = organize(p.images), cover = coverOf(p);
    const main = groups.reduce((s, g) => s + g.families.length, 0), proc = p.images.length - main;
    return '<button type="button" class="gal-card" data-pass="' + pi + '">' +
      (cover ? '<img loading="lazy" decoding="async" src="' + imageUrl(p.pass_id, cover.image, { thumb: true }) + '" alt="">' : '<div class="gal-noimg">нет снимков</div>') +
      '<span class="gal-card-body"><b>' + esc(satName(p)) + '</b><small>' + esc(fmtDate(passTime(p))) + '</small>' +
      '<span class="gal-chips">' + passChips(p).slice(0, 3).map((c) => '<span class="pill">' + esc(c) + '</span>').join('') + '</span>' +
      '<span class="gal-counts"><span class="pill on">' + main + ' осн.</span>' + (proc > 0 ? '<span class="pill">+' + proc + ' обраб.</span>' : '') + '</span></span></button>';
  }).join('') + '</div></section>').join('');
  root.querySelectorAll('.gal-card').forEach((b) => b.addEventListener('click', () => go(state.passes[Number(b.dataset.pass)].pass_id)));
}

function renderPass(root) {
  const p = findPass(state.route.pass);
  if (!p) {
    $('crumbs').innerHTML = '<a href="#" data-go="root">Все пролёты</a>';
    root.innerHTML = '<article class="meteor-loading">Пролёт ' + esc(state.route.pass) + ' не найден среди загруженных.</article>';
    bindCrumbs();
    return;
  }
  const groups = organize(p.images);
  const fam = state.route.family ? groups.flatMap((g) => g.families).find((f) => f.key === state.route.family) : null;
  const passCrumb = esc(satName(p)) + ' · ' + esc(fmtDate(passTime(p)));
  if (fam) {
    // Level 3: one product, main version first, processed versions below.
    $('crumbs').innerHTML = '<a href="#" data-go="root">Все пролёты</a><span>›</span><a href="#" data-go="pass">' + passCrumb + '</a><span>›</span><b>' + esc(fam.label) + '</b>';
    $('summary').textContent = '1 основной · ' + fam.processed.length + ' обработанных';
    root.innerHTML = '<article class="gal-pass ' + state.size + '">' +
      '<h4 class="gal-sec">Основной</h4><div class="gal-grid main">' + thumb(p, fam.main, { cls: 'main', caption: fam.label, small: variantText(fam.main) + (sizeText(fam.main) ? ' · ' + sizeText(fam.main) : ''), data: 'data-image="' + fam.main.image + '"' }) + '</div>' +
      (fam.processed.length ? '<h4 class="gal-sec">Обработанные</h4><div class="gal-grid">' + fam.processed.map((img) => thumb(p, img, { caption: variantText(img), small: sizeText(img), data: 'data-image="' + img.image + '"' })).join('') + '</div>' : '<div class="gal-empty">Других версий этого продукта нет.</div>') +
      '</article>';
    root.querySelectorAll('.gal-thumb').forEach((b) => b.addEventListener('click', () => openViewer(p, fam.items, Number(b.dataset.image))));
    bindCrumbs();
    return;
  }
  // Level 2: groups of main products of this pass.
  $('crumbs').innerHTML = '<a href="#" data-go="root">Все пролёты</a><span>›</span><b>' + passCrumb + '</b>';
  const shown = groups.filter((g) => state.kind === 'all' || g.kind === state.kind);
  const mains = groups.reduce((s, g) => s + g.families.length, 0);
  $('summary').textContent = mains + ' основных · ' + (p.images.length - mains) + ' обработанных · ' + p.pass_id;
  root.innerHTML = '<article class="gal-pass ' + state.size + '"><header><div><h2>' + esc(satName(p)) + '</h2><small>' + esc(fmtDate(passTime(p))) + ' · ' + esc(p.pass_id) + '</small></div>' +
    '<div class="gal-chips">' + passChips(p).map((c) => '<span class="pill">' + esc(c) + '</span>').join('') + '</div></header>' + passDownloads(p) +
    (shown.length ? shown.map((g) => '<h4 class="gal-sec">' + esc(g.title) + ' <small>' + g.families.length + '</small></h4><div class="gal-grid">' +
      g.families.map((f) => thumb(p, f.main, { cls: 'family', caption: f.label, small: (f.processed.length ? '+' + f.processed.length + ' обработанных' : 'одна версия') + (sizeText(f.main) ? ' · ' + sizeText(f.main) : ''), data: 'data-family="' + esc(f.key) + '"' })).join('') + '</div>').join('')
      : '<div class="gal-empty">Нет снимков этого типа.</div>') +
    '</article>';
  root.querySelectorAll('.gal-thumb.family').forEach((b) => b.addEventListener('click', () => go(p.pass_id, b.dataset.family)));
  bindCrumbs();
}
// B278: measurement archive / raw IQ for operators and above.
function passDownloads(p) {
  if (!window.ACS?.atLeast?.('operator')) return '';
  const base = API + '/passes/' + encodeURIComponent(p.pass_id);
  return '<div class="job-downloads"><a class="btn secondary small" href="' + base + '/bundle" download>⬇ Архив измерений</a>' +
    (p.node === 'hub' ? '<a class="btn secondary small" href="' + base + '/iq" download>⬇ IQ</a>' : '') + '</div>';
}
function bindCrumbs() {
  $('crumbs').querySelectorAll('[data-go]').forEach((a) => a.addEventListener('click', (ev) => {
    ev.preventDefault();
    if (a.dataset.go === 'root') go(null); else go(state.route.pass);
  }));
}

// ---------------- viewer: zoom (wheel), pan (drag), keyboard ----------------
const V = { pass: null, list: [], pos: 0, scale: 1, x: 0, y: 0, fit: 1, natW: 0, natH: 0, drag: null };
function openViewer(p, list, imageIndex) {
  if (!p || !list?.length) return;
  V.pass = p;
  V.list = list;
  V.pos = Math.max(0, V.list.findIndex((i) => i.image === imageIndex));
  $('viewer').hidden = false;
  document.body.classList.add('gal-open');
  renderStrip();
  show();
}
function closeViewer() {
  $('viewer').hidden = true;
  document.body.classList.remove('gal-open');
  $('vImg').removeAttribute('src');
  const u = new URL(location.href); u.searchParams.delete('image'); history.replaceState(history.state, '', u);
}
function show() {
  const img = V.list[V.pos], p = V.pass;
  const label = img.variant ? { text: img.variant.familyLabel + ' · ' + variantText(img) } : imageLabel(img.name);
  $('vTitle').textContent = label.text + ' · ' + satName(p);
  $('vMeta').textContent = [fmtDate(passTime(p)), (V.pos + 1) + ' из ' + V.list.length, img.width && img.height ? img.width + '×' + img.height : '', fmtBytes(img.bytes), img.name].filter(Boolean).join(' · ');
  $('vDownload').href = imageUrl(p.pass_id, img.image, { download: true });
  $('vOpen').href = imageUrl(p.pass_id, img.image);
  $('vPrev').hidden = V.list.length < 2; $('vNext').hidden = V.list.length < 2;
  const el = $('vImg');
  $('vLoading').hidden = false;
  $('vLoading').textContent = 'Загрузка снимка' + (img.bytes ? ' (' + fmtBytes(img.bytes) + ')' : '') + '…';
  // Thumbnail first (already cached), full image replaces it when loaded.
  el.src = imageUrl(p.pass_id, img.image, { thumb: true });
  V.natW = img.width || 0; V.natH = img.height || 0;
  el.onload = null;
  requestAnimationFrame(() => fitView());
  const full = new Image();
  const want = imageUrl(p.pass_id, img.image);
  full.onload = () => {
    if ($('vImg').dataset.want !== want) return;
    V.natW = full.naturalWidth; V.natH = full.naturalHeight;
    el.src = want; $('vLoading').hidden = true;
    if (!V.touched) fitView(); else apply();
  };
  full.onerror = () => { if ($('vImg').dataset.want === want) $('vLoading').textContent = 'Не удалось загрузить снимок'; };
  el.dataset.want = want;
  V.touched = false;
  full.src = want;
  [...$('vStrip').children].forEach((c, i) => c.classList.toggle('on', i === V.pos));
  $('vStrip').children[V.pos]?.scrollIntoView({ block: 'nearest', inline: 'center' });
  const u = new URL(location.href); u.searchParams.set('pass', p.pass_id); u.searchParams.set('image', String(img.image)); history.replaceState(history.state, '', u);
}
function renderStrip() {
  $('vStrip').innerHTML = V.list.map((img, i) => '<button type="button" data-i="' + i + '" title="' + esc(img.variant ? variantText(img) : imageLabel(img.name).text) + '"><img loading="lazy" src="' + imageUrl(V.pass.pass_id, img.image, { thumb: true }) + '" alt=""></button>').join('');
  $('vStrip').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => { V.pos = Number(b.dataset.i); show(); }));
}
function stageSize() { const r = $('vStage').getBoundingClientRect(); return { w: r.width, h: r.height }; }
function fitView() {
  const { w, h } = stageSize();
  const nw = V.natW || $('vImg').naturalWidth || 1, nh = V.natH || $('vImg').naturalHeight || 1;
  V.fit = Math.min(w / nw, h / nh, 1);
  V.scale = V.fit;
  V.x = (w - nw * V.scale) / 2; V.y = (h - nh * V.scale) / 2;
  apply();
}
function oneToOne(cx, cy) { zoomAt(1 / V.scale, cx, cy); }
function zoomAt(factor, cx, cy) {
  const { w, h } = stageSize();
  if (cx == null) { cx = w / 2; cy = h / 2; }
  const next = Math.max(V.fit * 0.5, Math.min(8, V.scale * factor));
  const k = next / V.scale;
  V.x = cx - (cx - V.x) * k; V.y = cy - (cy - V.y) * k; V.scale = next; V.touched = true;
  apply();
}
function apply() {
  const el = $('vImg');
  const nw = V.natW || el.naturalWidth || 1, nh = V.natH || el.naturalHeight || 1;
  el.style.width = nw + 'px'; el.style.height = nh + 'px';
  el.style.transform = 'translate(' + V.x + 'px,' + V.y + 'px) scale(' + V.scale + ')';
  $('vZoom').textContent = Math.round(V.scale * 100) + '%';
}
function step(d) { if (V.list.length < 2) return; V.pos = (V.pos + d + V.list.length) % V.list.length; show(); }

function bindViewer() {
  const stage = $('vStage');
  stage.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    const r = stage.getBoundingClientRect();
    zoomAt(Math.exp(-ev.deltaY * 0.0015), ev.clientX - r.left, ev.clientY - r.top);
  }, { passive: false });
  stage.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0 || ev.target.closest('button')) return;
    stage.setPointerCapture(ev.pointerId);
    V.drag = { x: ev.clientX, y: ev.clientY, ox: V.x, oy: V.y };
    stage.classList.add('dragging');
  });
  stage.addEventListener('pointermove', (ev) => {
    if (!V.drag) return;
    V.x = V.drag.ox + ev.clientX - V.drag.x; V.y = V.drag.oy + ev.clientY - V.drag.y; V.touched = true; apply();
  });
  const end = () => { V.drag = null; stage.classList.remove('dragging'); };
  stage.addEventListener('pointerup', end); stage.addEventListener('pointercancel', end);
  stage.addEventListener('dblclick', (ev) => {
    if (ev.target.closest('button')) return;
    const r = stage.getBoundingClientRect();
    if (Math.abs(V.scale - V.fit) < 1e-3) oneToOne(ev.clientX - r.left, ev.clientY - r.top); else fitView();
  });
  $('vFit').onclick = () => fitView();
  $('vOne').onclick = () => oneToOne();
  $('vClose').onclick = closeViewer;
  $('vPrev').onclick = () => step(-1);
  $('vNext').onclick = () => step(1);
  window.addEventListener('resize', () => { if (!$('viewer').hidden && !V.touched) fitView(); });
  document.addEventListener('keydown', (ev) => {
    if ($('viewer').hidden) return;
    if (ev.key === 'Escape') { ev.preventDefault(); closeViewer(); }
    else if (ev.key === 'ArrowLeft') { ev.preventDefault(); step(-1); }
    else if (ev.key === 'ArrowRight') { ev.preventDefault(); step(1); }
    else if (ev.key === '+' || ev.key === '=') zoomAt(1.25);
    else if (ev.key === '-' || ev.key === '_') zoomAt(0.8);
    else if (ev.key === '0') fitView();
    else if (ev.key === '1') oneToOne();
  });
}
function openFromUrl() {
  const q = new URLSearchParams(location.search), pass = q.get('pass'), image = q.get('image');
  if (!pass || image == null || !$('viewer').hidden) return;
  const p = findPass(pass);
  if (!p) return;
  // Old links (?pass=&image=) open the viewer on that product's versions.
  const fam = organize(p.images).flatMap((g) => g.families).find((f) => f.items.some((i) => i.image === Number(image)));
  if (fam) openViewer(p, fam.items, Number(image));
}

function init() {
  const q = new URLSearchParams(location.search);
  if (q.get('object_id')) state.sat = q.get('object_id');
  try { state.size = localStorage.getItem('acs.meteor.gallery.size') || state.size; } catch (_) {}
  $('thumbSize').value = state.size;
  $('satFilter').onchange = (e) => { state.sat = e.target.value; go(null, null, { replace: true }); load(); };
  window.addEventListener('popstate', () => { readRoute(); if (!$('viewer').hidden) { $('viewer').hidden = true; document.body.classList.remove('gal-open'); } render(); });
  $('kindFilter').onchange = (e) => { state.kind = e.target.value; render(); };
  $('thumbSize').onchange = (e) => { state.size = e.target.value; try { localStorage.setItem('acs.meteor.gallery.size', state.size); } catch (_) {} render(); };
  $('refresh').onclick = () => load();
  $('more').onclick = () => load(true);
  bindViewer();
  load();
}
init();

#!/usr/bin/env python3
"""ACS Studie: import a teacher's PPTX lecture into a draft that needs review.

    python3 tools/import_pptx.py LECTURE.pptx [more.pptx ...]
        [--data-dir DIR]      Studie data dir (default: $STUDIE_DATA_DIR or ./data)
        [--content-dir DIR]   repo content dir for sources.json (default: ./content)
        [--module phys2]      module of the draft lecture
        [--lecture-id ID]     id of the draft lecture (default: draft-<source id>)
        [--title "..."]       title of the draft (default: first slide title)
        [--no-render]         skip slide images (no LibreOffice)
        [--no-draft]          only store the source and write the report

What it does, for every file:
  1. stores the original under <data>/sources/<sha256>.pptx (never deletes or overwrites);
  2. reads slides in presentation order: text frames with list levels, tables,
     pictures, equations (OMML), speaker notes; checks the reading order;
  3. renders slides to PNG (LibreOffice -> PDF -> pdftoppm) and crops images of
     equations, because extracted equation text is not a reliable conversion;
  4. writes <data>/imports/<source id>/report.json and a draft lecture into the
     local overlay <data>/content/lectures/<id>/ with status "review";
  5. records metadata in content/sources.json and compares the file with the
     sources already imported (text, per-slide text and media hashes), writing
     <data>/imports/versions.json and versions.md.

A draft is never published by this tool: the loader refuses "published" in the
overlay, and a reviewed lecture is moved to the repo content by a person.
Text found inside presentations is treated as document content only.
Only the Python standard library is used.
"""
import argparse
import datetime as dt
import hashlib
import json
import os
import posixpath
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
import xml.etree.ElementTree as ET

NS = {
    'p': 'http://schemas.openxmlformats.org/presentationml/2006/main',
    'a': 'http://schemas.openxmlformats.org/drawingml/2006/main',
    'r': 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
    'm': 'http://schemas.openxmlformats.org/officeDocument/2006/math',
    'mc': 'http://schemas.openxmlformats.org/markup-compatibility/2006',
    'a14': 'http://schemas.microsoft.com/office/drawing/2010/main',
    'rel': 'http://schemas.openxmlformats.org/package/2006/relationships',
}
EMU_PER_INCH = 914400
TRANSLIT = dict(zip('абвгдеёжзийклмнопрстуфхцчшщъыьэюя',
                    ['a', 'b', 'v', 'g', 'd', 'e', 'e', 'zh', 'z', 'i', 'y', 'k', 'l', 'm', 'n', 'o', 'p', 'r', 's', 't', 'u', 'f', 'h', 'c', 'ch', 'sh', 'sch', '', 'y', '', 'e', 'yu', 'ya']))


def q(tag):
    pre, name = tag.split(':')
    return '{%s}%s' % (NS[pre], name)


def sha256_bytes(b):
    return hashlib.sha256(b).hexdigest()


def slug(text, limit=40):
    s = ''.join(TRANSLIT.get(c, c) for c in str(text).lower())
    s = re.sub(r'[^a-z0-9]+', '-', s).strip('-')
    return (s[:limit].strip('-') or 'lecture')


def rels_of(zf, part):
    d, base = posixpath.split(part)
    rp = posixpath.join(d, '_rels', base + '.rels')
    out = {}
    if rp in zf.namelist():
        root = ET.fromstring(zf.read(rp))
        for r in root.findall(q('rel:Relationship')):
            tgt = r.get('Target')
            if r.get('TargetMode') == 'External':
                continue
            out[r.get('Id')] = posixpath.normpath(posixpath.join(d, tgt))
    return out


def para_text(p):
    parts = []
    for node in p.iter():
        if node.tag == q('a:t') and node.text:
            parts.append(node.text)
        elif node.tag == q('a:br'):
            parts.append('\n')
    return ''.join(parts).strip()


def omml_text(node):
    # Linearized OMML: the characters in order. Fractions, indices and roots
    # lose their structure, which is why every equation is also cropped as an image.
    return ''.join(t.text or '' for t in node.iter(q('m:t'))).strip()


def xfrm_of(el, off=(0, 0)):
    x = el.find('.//' + q('a:xfrm'))
    if x is None:
        x = el.find('.//' + q('p:xfrm'))
    if x is None:
        return None
    o = x.find(q('a:off'))
    e = x.find(q('a:ext'))
    if o is None or e is None:
        return None
    return [int(o.get('x', 0)) + off[0], int(o.get('y', 0)) + off[1], int(e.get('cx', 0)), int(e.get('cy', 0))]


def walk_shapes(tree, rels, zf, off=(0, 0)):
    """Yields shape records in document (z) order, recursing into groups."""
    for el in list(tree):
        tag = el.tag
        if tag == q('p:grpSp'):
            gx = xfrm_of(el.find(q('p:grpSpPr')) if el.find(q('p:grpSpPr')) is not None else el)
            # Child offsets of a group are relative to chOff; approximate with the group offset.
            yield from walk_shapes(el, rels, zf, off=(gx[0], gx[1]) if gx else off)
        elif tag == q('mc:AlternateContent'):
            choice = el.find(q('mc:Choice'))
            if choice is not None:
                yield from walk_shapes(choice, rels, zf, off)
        elif tag == q('p:sp'):
            box = xfrm_of(el, off)
            ph = el.find('.//' + q('p:ph'))
            ph_type = (ph.get('type') or 'body') if ph is not None else None
            ph_key = (ph_type, ph.get('idx') or '') if ph is not None else None
            maths = [omml_text(mn) for mn in el.iter(q('m:oMath'))]
            paras = []
            body = el.find(q('p:txBody'))
            if body is not None:
                for p in body.findall(q('a:p')):
                    t = para_text(p)
                    ppr = p.find(q('a:pPr'))
                    lvl = int(ppr.get('lvl', 0)) if ppr is not None else 0
                    has_math = p.find('.//' + q('m:oMath')) is not None
                    if has_math:
                        t = (t + ' ' + ' '.join(omml_text(mn) for mn in p.iter(q('m:oMath')))).strip()
                    if t or has_math:
                        paras.append({'text': t, 'level': lvl, 'math': has_math})
            if paras or maths:
                yield {'kind': 'text', 'box': box, 'placeholder': ph_type, 'placeholder_key': ph_key, 'paras': paras, 'math': [m for m in maths if m]}
        elif tag == q('p:pic'):
            blip = el.find('.//' + q('a:blip'))
            rid = blip.get(q('r:embed')) if blip is not None else None
            desc = el.find('.//' + q('p:cNvPr'))
            yield {'kind': 'image', 'box': xfrm_of(el, off), 'part': rels.get(rid), 'alt': (desc.get('descr') or desc.get('name') or '') if desc is not None else ''}
        elif tag == q('p:graphicFrame'):
            box = xfrm_of(el, off)
            tbl = el.find('.//' + q('a:tbl'))
            if tbl is not None:
                rows = []
                for tr in tbl.findall(q('a:tr')):
                    rows.append([' '.join(para_text(p) for p in tc.iter(q('a:p'))).strip() for tc in tr.findall(q('a:tc'))])
                yield {'kind': 'table', 'box': box, 'rows': rows}
            elif el.find('.//' + q('p:oleObj')) is not None:
                yield {'kind': 'ole', 'box': box}
            else:
                yield {'kind': 'graphic', 'box': box}


def placeholder_boxes(zf, part):
    """(type, idx) -> box for the placeholders of a layout or master part."""
    out = {}
    try:
        root = ET.fromstring(zf.read(part))
    except (KeyError, ET.ParseError):
        return out
    for sp in root.iter(q('p:sp')):
        ph = sp.find('.//' + q('p:ph'))
        box = xfrm_of(sp)
        if ph is not None and box:
            out[(ph.get('type') or 'body', ph.get('idx') or '')] = box
            out.setdefault((ph.get('type') or 'body', '*'), box)
    return out


def inherit_placeholder_boxes(zf, rels, slide_root, shapes):
    """Placeholders without their own position take it from the layout, then the master."""
    layout = next((t for t in rels.values() if '/slideLayouts/' in t), None)
    if not layout:
        return
    lay = placeholder_boxes(zf, layout)
    master = next((t for t in rels_of(zf, layout).values() if '/slideMasters/' in t), None)
    mas = placeholder_boxes(zf, master) if master else {}
    phs = [sp.find('.//' + q('p:ph')) for sp in slide_root.iter(q('p:sp'))]
    phs = [x for x in phs if x is not None]
    for sh in shapes:
        if sh['kind'] != 'text' or sh.get('box') or not sh.get('placeholder_key'):
            continue
        key = sh['placeholder_key']
        for table in (lay, mas):
            box = table.get(key) or table.get((key[0], '*'))
            if box:
                sh['box'] = box
                sh['box_inherited'] = True
                break


def reading_order(shapes, slide_h):
    """Top-to-bottom, then left-to-right, using bands of 4 % of the slide height."""
    band = max(1, int(slide_h * 0.04))
    idx = list(range(len(shapes)))
    with_box = [i for i in idx if shapes[i].get('box')]
    without = [i for i in idx if not shapes[i].get('box')]
    with_box.sort(key=lambda i: (shapes[i]['box'][1] // band, shapes[i]['box'][0]))
    # Placeholders without their own position (inherited from the layout) keep file order first.
    return without + with_box


def parse_pptx(path):
    with zipfile.ZipFile(path) as zf:
        pres = ET.fromstring(zf.read('ppt/presentation.xml'))
        prels = rels_of(zf, 'ppt/presentation.xml')
        sz = pres.find(q('p:sldSz'))
        slide_w, slide_h = (int(sz.get('cx')), int(sz.get('cy'))) if sz is not None else (12192000, 6858000)
        slides = []
        ids = pres.find(q('p:sldIdLst'))
        for n, sid in enumerate(ids.findall(q('p:sldId')) if ids is not None else [], start=1):
            part = prels[sid.get(q('r:id'))]
            root = ET.fromstring(zf.read(part))
            rels = rels_of(zf, part)
            tree = root.find('.//' + q('p:spTree'))
            shapes = list(walk_shapes(tree, rels, zf)) if tree is not None else []
            inherit_placeholder_boxes(zf, rels, root, shapes)
            order = reading_order(shapes, slide_h)
            flags = []
            if order != list(range(len(shapes))):
                flags.append('порядок чтения по положению на слайде отличается от порядка в файле - проверьте последовательность')
            notes = ''
            for target in rels.values():
                if '/notesSlides/' in target and target in zf.namelist():
                    nroot = ET.fromstring(zf.read(target))
                    notes = '\n'.join(t for t in (para_text(p) for p in nroot.iter(q('a:p'))) if t and not t.isdigit())
            media = []
            for s in shapes:
                if s['kind'] == 'image' and s.get('part') and s['part'] in zf.namelist():
                    data = zf.read(s['part'])
                    s['sha256'] = sha256_bytes(data)
                    s['ext'] = os.path.splitext(s['part'])[1].lower()
                    media.append(s['sha256'])
            if any(s['kind'] == 'ole' for s in shapes):
                flags.append('встроенный объект (возможно, формула Equation/MathType) - перенесите по изображению слайда')
            if any(s['kind'] == 'text' and s['math'] for s in shapes):
                flags.append('есть формулы: текст формул ненадёжен, используйте изображения формул и перепишите их в LaTeX')
            title = ''
            for s in shapes:
                if s['kind'] == 'text' and s.get('placeholder') in ('title', 'ctrTitle') and s['paras']:
                    title = s['paras'][0]['text'].replace('\n', ' ')
                    break
            text_lines = []
            for i in order:
                s = shapes[i]
                if s['kind'] == 'text':
                    text_lines += [p['text'] for p in s['paras'] if p['text']]
                elif s['kind'] == 'table':
                    text_lines += [' | '.join(r) for r in s['rows']]
            slides.append({'n': n, 'part': part, 'title': title, 'shapes': shapes, 'order': order, 'flags': flags,
                           'notes': notes, 'media': media, 'text': text_lines,
                           'text_hash': sha256_bytes('\n'.join(text_lines).encode('utf-8'))})
        media_all = {}
        for s in slides:
            for sh in s['shapes']:
                if sh['kind'] == 'image' and sh.get('sha256'):
                    media_all[sh['sha256']] = sh['part']
        return {'slide_w': slide_w, 'slide_h': slide_h, 'slides': slides, 'media': media_all}


def render_slides(pptx, out_dir, dpi=80):
    """PPTX -> PDF (LibreOffice) -> PNG per slide (pdftoppm). Returns the PDF path or None."""
    soffice = shutil.which('soffice') or shutil.which('libreoffice')
    if not soffice or not shutil.which('pdftoppm'):
        return None
    tmp = tempfile.mkdtemp(prefix='studie-render-')
    try:
        subprocess.run([soffice, '--headless', '--norestore', '--convert-to', 'pdf', '--outdir', tmp, pptx],
                       check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=300,
                       env={**os.environ, 'HOME': tmp})
        pdfs = [f for f in os.listdir(tmp) if f.endswith('.pdf')]
        if not pdfs:
            return None
        pdf = os.path.join(out_dir, 'slides.pdf')
        shutil.move(os.path.join(tmp, pdfs[0]), pdf)
        os.makedirs(os.path.join(out_dir, 'slides'), exist_ok=True)
        subprocess.run(['pdftoppm', '-png', '-r', str(dpi), pdf, os.path.join(out_dir, 'slides', 'slide')], check=True, timeout=300)
        return pdf
    except (subprocess.SubprocessError, OSError) as e:
        print('  slide rendering failed:', e, file=sys.stderr)
        return None
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def crop(pdf, page, box, slide_w, out_png, dpi=200, pad=0.08):
    """Crops a shape area from a rendered slide (pdftoppm -x -y -W -H)."""
    if not pdf or not box:
        return False
    px = dpi / EMU_PER_INCH
    x, y, w, h = box
    padw, padh = int(w * pad), int(h * pad)
    args = ['pdftoppm', '-png', '-r', str(dpi), '-f', str(page), '-l', str(page), '-singlefile',
            '-x', str(max(0, int((x - padw) * px))), '-y', str(max(0, int((y - padh) * px))),
            '-W', str(max(8, int((w + 2 * padw) * px))), '-H', str(max(8, int((h + 2 * padh) * px))),
            pdf, out_png[:-4]]
    try:
        subprocess.run(args, check=True, timeout=120)
        return os.path.exists(out_png)
    except (subprocess.SubprocessError, OSError):
        return False


def slide_images(out_dir):
    d = os.path.join(out_dir, 'slides')
    if not os.path.isdir(d):
        return {}
    files = sorted(f for f in os.listdir(d) if f.endswith('.png'))
    out = {}
    for f in files:
        m = re.search(r'-(\d+)\.png$', f)
        if m:
            out[int(m.group(1))] = f
    return out


def md_safe(text):
    """Draft text must not turn into Studie markup by accident."""
    t = text.replace('$', '\\$')
    if re.match(r'^(:::|\{\{|#|\||>|```|!\[)', t):
        t = '\u200b' + t
    return t


def write_draft(info, parsed, overlay, lecture_id, module, title, out_dir, pdf):
    ldir = os.path.join(overlay, 'lectures', lecture_id)
    mdir = os.path.join(ldir, 'media')
    os.makedirs(mdir, exist_ok=True)
    images = slide_images(out_dir)
    lines = []
    with zipfile.ZipFile(info['path']) as zf:
        for s in parsed['slides']:
            n = s['n']
            head = s['title'] or f'Слайд {n}'
            lines.append(f'## Слайд {n}: {md_safe(head)} {{#slide-{n}}}')
            lines.append('')
            if s['flags']:
                lines.append(':::note Требует проверки')
                lines += ['- ' + md_safe(f) for f in s['flags']]
                lines.append(':::')
                lines.append('')
            if n in images:
                dst = f'slide-{n:03d}.png'
                shutil.copy(os.path.join(out_dir, 'slides', images[n]), os.path.join(mdir, dst))
                lines.append(f'![Слайд {n} исходной презентации](media/{dst} "Изображение слайда {n} - для сверки")')
                lines.append('')
            k = 0
            for i in s['order']:
                sh = s['shapes'][i]
                if sh['kind'] == 'text':
                    if sh.get('placeholder') in ('title', 'ctrTitle'):
                        continue
                    for p in sh['paras']:
                        if p['math']:
                            k += 1
                            png = os.path.join(mdir, f'formula-{n:03d}-{k}.png')
                            if crop(pdf, n, sh['box'], parsed['slide_w'], png):
                                lines.append(f'![Формула со слайда {n}](media/{os.path.basename(png)} "Формула: перепишите в LaTeX")')
                            lines.append(f'> Текст формулы, извлечённый автоматически (ненадёжно): {md_safe(p["text"]) or "-"}')
                            lines.append('')
                        elif p['text']:
                            txt = md_safe(p['text'].replace('\n', ' '))
                            lines.append(('  ' * p['level'] + '- ' + txt) if p['level'] else txt)
                            lines.append('' if not p['level'] else '')
                elif sh['kind'] == 'table' and sh['rows']:
                    cols = max(len(r) for r in sh['rows'])
                    rows = [r + [''] * (cols - len(r)) for r in sh['rows']]
                    cell = lambda c: md_safe(c).replace('|', '\\|').replace('\n', ' ')
                    lines.append('| ' + ' | '.join(cell(c) for c in rows[0]) + ' |')
                    lines.append('|' + '---|' * cols)
                    for r in rows[1:]:
                        lines.append('| ' + ' | '.join(cell(c) for c in r) + ' |')
                    lines.append('')
                elif sh['kind'] == 'image' and sh.get('part'):
                    ext = sh.get('ext') or '.png'
                    if ext in ('.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp'):
                        dst = f'img-{sh["sha256"][:12]}{ext}'
                        with open(os.path.join(mdir, dst), 'wb') as f:
                            f.write(zf.read(sh['part']))
                        alt = md_safe(sh.get('alt') or f'Иллюстрация со слайда {n}').replace(']', ')').replace('[', '(')
                        lines.append(f'![{alt}](media/{dst})')
                        lines.append('')
                    else:
                        lines.append(f'> Рисунок в формате {ext} не перенесён - см. изображение слайда.')
                        lines.append('')
            if s['notes']:
                lines.append(':::details Заметки докладчика')
                lines += [md_safe(t) for t in s['notes'].split('\n') if t.strip()]
                lines.append(':::')
                lines.append('')
    with open(os.path.join(ldir, 'lecture.md'), 'w', encoding='utf-8') as f:
        f.write('\n'.join(lines).rstrip() + '\n')
    meta = {
        'id': lecture_id, 'title': title, 'module': module, 'status': 'review', 'origin': 'teacher',
        'summary': f'Черновик по файлу «{info["file_name"]}», создан автоматически. Требует проверки и адаптации.',
        'goals': [], 'prerequisites': [], 'key_concepts': [], 'next': None,
        'sources': [{'source': info['id'], 'slides': [s['n'] for s in parsed['slides']]}],
        'updated': dt.date.today().isoformat(),
        'import_note': 'Извлечение текста не является полноценным преобразованием презентации: сверяйте каждый раздел с изображением слайда.',
    }
    with open(os.path.join(ldir, 'meta.json'), 'w', encoding='utf-8') as f:
        json.dump(meta, f, ensure_ascii=False, indent=2)
        f.write('\n')
    return ldir


def compare_versions(reg_items, imports_dir):
    report = []
    for i, a in enumerate(reg_items):
        for b in reg_items[i + 1:]:
            if not a.get('slide_text_hashes') or not b.get('slide_text_hashes'):
                continue
            same_text = a.get('text_hash') == b.get('text_hash')
            ma, mb = set(a.get('media_hashes') or []), set(b.get('media_hashes') or [])
            slides_diff = [n + 1 for n, (x, y) in enumerate(zip(a['slide_text_hashes'], b['slide_text_hashes'])) if x != y]
            if len(a['slide_text_hashes']) != len(b['slide_text_hashes']):
                slides_diff.append('число слайдов: %d и %d' % (len(a['slide_text_hashes']), len(b['slide_text_hashes'])))
            if not (same_text or len(slides_diff) < max(1, len(a['slide_text_hashes']) // 2)):
                continue
            report.append({
                'a': a['id'], 'b': b['id'], 'a_file': a.get('file_name'), 'b_file': b.get('file_name'),
                'identical_file': a.get('sha256') == b.get('sha256'),
                'same_text': same_text, 'slides_with_different_text': slides_diff,
                'media_same': sorted(ma & mb)[:50], 'media_only_a': sorted(ma - mb), 'media_only_b': sorted(mb - ma),
            })
    with open(os.path.join(imports_dir, 'versions.json'), 'w', encoding='utf-8') as f:
        json.dump(report, f, ensure_ascii=False, indent=2)
    md = ['# Сравнение версий исходных файлов', '',
          'Совпадение текста ещё не означает совпадения рисунков, формул и заметок. Файлы не удаляются автоматически.', '']
    for r in report:
        md.append(f"## {r['a_file']} ↔ {r['b_file']}")
        md.append(f"- файлы побайтно {'одинаковы' if r['identical_file'] else 'различаются'}")
        md.append(f"- текст {'совпадает полностью' if r['same_text'] else 'различается на слайдах: ' + ', '.join(map(str, r['slides_with_different_text']))}")
        md.append(f"- общих изображений: {len(r['media_same'])}; только в первом: {len(r['media_only_a'])}; только во втором: {len(r['media_only_b'])}")
        md.append('')
    if not report:
        md.append('Похожих файлов не найдено.')
    with open(os.path.join(imports_dir, 'versions.md'), 'w', encoding='utf-8') as f:
        f.write('\n'.join(md) + '\n')
    return report


def main(argv=None):
    app = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    ap = argparse.ArgumentParser(description='Import PPTX lectures into ACS Studie drafts (status: requires review).')
    ap.add_argument('files', nargs='+')
    ap.add_argument('--data-dir', default=os.environ.get('STUDIE_DATA_DIR') or os.path.join(app, 'data'))
    ap.add_argument('--content-dir', default=os.environ.get('STUDIE_CONTENT_DIR') or os.path.join(app, 'content'))
    ap.add_argument('--module', default='phys0')
    ap.add_argument('--lecture-id')
    ap.add_argument('--title')
    ap.add_argument('--no-render', action='store_true')
    ap.add_argument('--no-draft', action='store_true')
    args = ap.parse_args(argv)

    data = os.path.abspath(args.data_dir)
    sources_dir = os.environ.get('STUDIE_SOURCES_DIR') or os.path.join(data, 'sources')
    imports_dir = os.environ.get('STUDIE_IMPORTS_DIR') or os.path.join(data, 'imports')
    overlay = os.environ.get('STUDIE_OVERLAY_DIR') or os.path.join(data, 'content')
    for d in (sources_dir, imports_dir, overlay):
        os.makedirs(d, exist_ok=True)
    reg_path = os.path.join(os.path.abspath(args.content_dir), 'sources.json')
    reg = json.load(open(reg_path, encoding='utf-8')) if os.path.exists(reg_path) else {'schema': 'acs-studie-sources-1', 'items': []}

    for path in args.files:
        with open(path, 'rb') as f:
            blob = f.read()
        digest = sha256_bytes(blob)
        name = os.path.basename(path)
        sid = 'src-' + slug(os.path.splitext(name)[0], 30) + '-' + digest[:8]
        stored = os.path.join(sources_dir, digest + '.pptx')
        if not os.path.exists(stored):
            shutil.copyfile(path, stored)
            os.chmod(stored, 0o640)
        print(f'{name}: sha256 {digest[:16]}…, source id {sid}')
        parsed = parse_pptx(stored)
        out_dir = os.path.join(imports_dir, sid)
        os.makedirs(out_dir, exist_ok=True)
        pdf = None if args.no_render else render_slides(stored, out_dir)
        if not pdf and not args.no_render:
            print('  slide images were not built (LibreOffice or pdftoppm missing); equations are text-only and marked for review')
        imgs = slide_images(out_dir)
        report = {
            'source_id': sid, 'file_name': name, 'sha256': digest, 'imported_at': dt.datetime.now().isoformat(timespec='seconds'),
            'slide_size_emu': [parsed['slide_w'], parsed['slide_h']], 'rendered': bool(pdf),
            'slides': [{'n': s['n'], 'title': s['title'], 'text': s['text'], 'notes': s['notes'], 'flags': s['flags'],
                        'image': imgs.get(s['n']), 'tables': sum(1 for x in s['shapes'] if x['kind'] == 'table'),
                        'pictures': sum(1 for x in s['shapes'] if x['kind'] == 'image'),
                        'equations': sum(len(x['math']) for x in s['shapes'] if x['kind'] == 'text') + sum(1 for x in s['shapes'] if x['kind'] == 'ole')}
                       for s in parsed['slides']],
        }
        with open(os.path.join(out_dir, 'report.json'), 'w', encoding='utf-8') as f:
            json.dump(report, f, ensure_ascii=False, indent=2)
        info = {'id': sid, 'path': stored, 'file_name': name}
        if not args.no_draft:
            first = next((s['title'] for s in parsed['slides'] if s['title']), '')
            title = args.title or first or os.path.splitext(name)[0]
            lid = args.lecture_id if (args.lecture_id and len(args.files) == 1) else 'draft-' + sid[4:]
            ldir = write_draft(info, parsed, overlay, lid, args.module, title, out_dir, pdf)
            print(f'  draft lecture (status "review"): {ldir}')
        entry = {
            'id': sid, 'title': os.path.splitext(name)[0], 'file_name': name, 'sha256': digest, 'slides': len(parsed['slides']),
            'imported_at': report['imported_at'], 'text_hash': sha256_bytes('\n'.join(t for s in parsed['slides'] for t in s['text']).encode('utf-8')),
            'slide_text_hashes': [s['text_hash'] for s in parsed['slides']], 'media_hashes': sorted(parsed['media'].keys()),
        }
        dup = next((x for x in reg['items'] if x.get('text_hash') == entry['text_hash'] and x['id'] != sid), None)
        if dup:
            entry['duplicate_of'] = dup['id']
            same_media = set(dup.get('media_hashes') or []) == set(entry['media_hashes'])
            entry['version_note'] = 'текст совпадает с ' + dup['id'] + ('; изображения тоже совпадают' if same_media else '; изображения различаются - сравните рисунки и формулы')
            print('  ' + entry['version_note'])
        reg['items'] = [x for x in reg['items'] if x['id'] != sid] + [entry]
    with open(reg_path, 'w', encoding='utf-8') as f:
        json.dump(reg, f, ensure_ascii=False, indent=2)
        f.write('\n')
    versions = compare_versions(reg['items'], imports_dir)
    print(f'sources registry: {reg_path} ({len(reg["items"])} items); version report: {len(versions)} pair(s) in {imports_dir}/versions.md')
    return 0


if __name__ == '__main__':
    sys.exit(main())

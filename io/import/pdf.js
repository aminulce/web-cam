/**
 * PDF vector importer. Reads the page's drawing operators (paths, rectangles, curves, nested form XObjects, layers) and returns the
 * same raw result the SVG and DXF parsers give, so scaling, joining and placement are shared. Text, images and shadings are not
 * geometry and are skipped with a count. 1 PDF unit = 1/72 inch (times the page's UserUnit).
 */
import { ImportError, PathBuilder } from './common.js';
import { PdfDoc, Lexer, Keyword, Name, PStr, PStream, Ref, readObject, isName } from './pdf-core.js';

const MAX_OPS = 30_000_000; const MAX_NODES = 3_000_000; const MAX_FORM_DEPTH = 16;

const concat = (m1, m2) => [m1[0] * m2[0] + m1[1] * m2[2], m1[0] * m2[1] + m1[1] * m2[3], m1[2] * m2[0] + m1[3] * m2[2], m1[2] * m2[1] + m1[3] * m2[3], m1[4] * m2[0] + m1[5] * m2[2] + m2[4], m1[4] * m2[1] + m1[5] * m2[3] + m2[5]];
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const pdfText = (s) => { if (!(s instanceof PStr)) return ''; const b = s.bytes; if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) { let r = ''; for (let i = 2; i + 1 < b.length; i += 2) r += String.fromCharCode((b[i] << 8) | b[i + 1]); return r; } let r = ''; for (const c of b) r += String.fromCharCode(c); return r; };

/** Which optional-content groups (layers) are switched off by default. */
function hiddenLayers(doc) {
  const hidden = new Set(); try {
    const root = doc.get(doc.trailer.Root); const props = doc.get(root.OCProperties); if (!props) return hidden; const d = doc.get(props.D) || {}; const all = doc.get(props.OCGs) || [];
    const off = doc.get(d.OFF) || []; const on = doc.get(d.ON) || []; const base = doc.get(d.BaseState);
    if (base instanceof Name && base.name === 'OFF') { const onNums = new Set(on.map((r) => r && r.num)); for (const r of all) if (r && !onNums.has(r.num)) hidden.add(r.num); }
    for (const r of off) if (r) hidden.add(r.num);
  } catch { /* no layers */ }
  return hidden;
}

const isWhiteGray = (v) => v >= 0.999;
function colourIsWhite(ops) {
  const n = ops.filter((o) => typeof o === 'number');
  if (n.length !== ops.length) return false;
  if (n.length === 1) return isWhiteGray(n[0]);
  if (n.length === 3) return n.every(isWhiteGray);
  if (n.length === 4) return n.every((v) => v <= 0.001);
  return false;
}

export function parsePdf(bytes, options = {}, onProgress = () => {}) {
  const doc = new PdfDoc(bytes); const warnings = doc.warnings.slice(); const warnOnce = new Set();
  const warn = (m) => { if (!warnOnce.has(m)) { warnOnce.add(m); warnings.push(m); } };
  const pages = doc.pages(); if (!pages.length) throw new ImportError('The PDF has no pages.');
  const want = Math.round(Number(options.page) || 1); const pageNo = Math.min(pages.length, Math.max(1, want)); const page = pages[pageNo - 1];
  if (pages.length > 1) warn(`The PDF has ${pages.length} pages; page ${pageNo} was imported. Choose another page in the import options.`);
  const box = page.cropBox || page.mediaBox; const [x0, y0, x1, y1] = box; const w = x1 - x0; const h = y1 - y0;
  let base = [1, 0, 0, 1, -x0, -y0];
  const rot = { 0: [1, 0, 0, 1, 0, 0], 90: [0, -1, 1, 0, 0, w], 180: [-1, 0, 0, -1, w, h], 270: [0, 1, -1, 0, h, 0] }[page.rotate] || [1, 0, 0, 1, 0, 0];
  base = concat(base, rot); const pageW = page.rotate % 180 ? h : w; const pageH = page.rotate % 180 ? w : h;
  const hiddenOCG = hiddenLayers(doc); const skipWhite = options.skipWhite !== false;
  const items = []; const counts = { text: 0, image: 0, shading: 0, white: 0, background: 0, hidden: 0, nodes: 0, paths: 0, ops: 0 }; let seq = 0; let truncated = false;

  const ocInfo = (prop) => { // prop: OCG or OCMD dictionary -> {hidden, name}
    const refHidden = prop instanceof Ref && hiddenOCG.has(prop.num); const d = doc.get(prop); if (!d || typeof d !== 'object') return { hidden: false, name: '' };
    if (isName(d.Type, 'OCMD')) { const g = d.OCGs; const list = Array.isArray(doc.get(g)) ? doc.get(g) : [g]; const hid = list.length > 0 && list.every((r) => r && hiddenOCG.has(r.num)); return { hidden: hid, name: '' }; }
    return { hidden: refHidden, name: pdfText(doc.get(d.Name)) };
  };

  function run(content, resources, startCtm, depth, state) {
    const lx = new Lexer(content); const stack = []; let ops = []; let ctm = startCtm; let gs = { fillWhite: false, strokeWhite: false };
    let pb = new PathBuilder(); let pendingClip = false; const mc = []; // marked-content stack: {hidden, layer}|null
    const hiddenNow = () => mc.some((m) => m && m.hidden) || state.hidden;
    const layerNow = () => { for (let i = mc.length - 1; i >= 0; i--) if (mc[i] && mc[i].layer) return mc[i].layer; return state.layer || ''; };
    const num = (i) => (typeof ops[i] === 'number' ? ops[i] : 0);
    const tp = (x, y) => apply(ctm, x, y);
    const addPoint = (kind, ...a) => {
      if (kind === 'm') { const p = tp(a[0], a[1]); pb.moveTo(p[0], p[1]); } else if (kind === 'l') { const p = tp(a[0], a[1]); pb.lineTo(p[0], p[1]); }
      else { const c1 = tp(a[0], a[1]); const c2 = tp(a[2], a[3]); const e = tp(a[4], a[5]); pb.cubicTo(c1[0], c1[1], c2[0], c2[1], e[0], e[1]); }
    };
    const paint = (fill, stroke, close, evenodd) => {
      if (close) pb.close();
      const sps = pb.done(); pb = new PathBuilder(); const clip = pendingClip; pendingClip = false;
      if (!sps.length || hiddenNow()) { if (sps.length && hiddenNow()) counts.hidden++; return; }
      void clip;
      if (!fill && !stroke) return;
      if (fill && !stroke && skipWhite && gs.fillWhite) { counts.white++; return; }
      if (fill) for (const sp of sps) if (!sp.closed && sp.nodes.length >= 3) { const f = sp.nodes[0]; const l = sp.nodes[sp.nodes.length - 1]; if (Math.hypot(f.x - l.x, f.y - l.y) < 1e-9) { if (l.a) f.a = l.a; sp.nodes.pop(); } sp.closed = true; }
      if (fill && !stroke) { // a filled rectangle that covers the whole page is a background, not a part
        const b = sps.length === 1 ? sps[0] : null; if (b && b.closed && b.nodes.length === 4 && !b.nodes.some((n) => n.a || n.b)) {
          const xs = b.nodes.map((n) => n.x); const ys = b.nodes.map((n) => n.y); if (Math.min(...xs) <= 0.5 && Math.min(...ys) <= 0.5 && Math.max(...xs) >= pageW - 0.5 && Math.max(...ys) >= pageH - 0.5) { counts.background++; return; }
        }
      }
      let n = 0; for (const sp of sps) n += sp.nodes.length; counts.nodes += n; counts.paths++;
      if (counts.nodes > MAX_NODES) { truncated = true; return; }
      seq++; items.push({ name: `Path ${seq}`, layer: layerNow(), fill: evenodd ? 'evenodd' : 'nonzero', subpaths: sps, painted: fill && stroke ? 'both' : fill ? 'fill' : 'stroke' });
    };

    for (;;) {
      if (truncated) break;
      const t = lx.next(); if (t === null) break;
      if (!(t instanceof Keyword)) { ops.push(readObject(lx, t)); if (ops.length > 64) ops.shift(); continue; }
      const k = t.k;
      if (k === '[' || k === '<<') { ops.push(readObject(lx, t)); continue; }
      if (++counts.ops > MAX_OPS) { truncated = true; warn('The page has more drawing operations than can be imported; the rest was skipped.'); break; }
      if ((counts.ops & 0x3fff) === 0) onProgress(Math.min(0.95, lx.pos / lx.end));
      switch (k) {
        case 'q': stack.push({ ctm, gs: { ...gs } }); if (stack.length > 256) { stack.shift(); } break;
        case 'Q': { const s = stack.pop(); if (s) { ctm = s.ctm; gs = s.gs; } break; }
        case 'cm': if (ops.length >= 6) ctm = concat([num(0), num(1), num(2), num(3), num(4), num(5)], ctm); break;
        case 'm': addPoint('m', num(0), num(1)); break;
        case 'l': addPoint('l', num(0), num(1)); break;
        case 'c': addPoint('c', num(0), num(1), num(2), num(3), num(4), num(5)); break;
        case 'v': { const c = pb.cur ? pb.cur.nodes[pb.cur.nodes.length - 1] : { x: pb.x, y: pb.y }; const e = tp(num(2), num(3)); const c2 = tp(num(0), num(1)); pb.cubicTo(c.x, c.y, c2[0], c2[1], e[0], e[1]); break; }
        case 'y': { const c1 = tp(num(0), num(1)); const e = tp(num(2), num(3)); pb.cubicTo(c1[0], c1[1], e[0], e[1], e[0], e[1]); break; }
        case 'h': pb.close(); break;
        case 're': { const x = num(0); const y = num(1); const ww = num(2); const hh = num(3); addPoint('m', x, y); addPoint('l', x + ww, y); addPoint('l', x + ww, y + hh); addPoint('l', x, y + hh); pb.close(); break; }
        case 'S': paint(false, true, false, false); break;
        case 's': paint(false, true, true, false); break;
        case 'f': case 'F': paint(true, false, false, false); break;
        case 'f*': paint(true, false, false, true); break;
        case 'B': paint(true, true, false, false); break;
        case 'B*': paint(true, true, false, true); break;
        case 'b': paint(true, true, true, false); break;
        case 'b*': paint(true, true, true, true); break;
        case 'n': pb = new PathBuilder(); pendingClip = false; break;
        case 'W': case 'W*': pendingClip = true; break;
        case 'g': gs.fillWhite = colourIsWhite(ops); break;
        case 'rg': gs.fillWhite = colourIsWhite(ops); break;
        case 'k': gs.fillWhite = colourIsWhite(ops); break;
        case 'sc': case 'scn': gs.fillWhite = colourIsWhite(ops); break;
        case 'G': case 'RG': case 'K': case 'SC': case 'SCN': gs.strokeWhite = colourIsWhite(ops); break;
        case 'BMC': mc.push(null); break;
        case 'BDC': {
          let entry = null; const tag = ops[0]; const prop = ops[1];
          if (isName(tag, 'OC')) { let d = prop; if (prop instanceof Name) { const props = doc.get(resources.Properties); d = props ? props[prop.name] : null; } const info = ocInfo(d); entry = { hidden: info.hidden, layer: info.name }; }
          mc.push(entry); break;
        }
        case 'EMC': mc.pop(); break;
        case 'Tj': case 'TJ': case "'": case '"': counts.text++; break;
        case 'sh': counts.shading++; break;
        case 'BI': { // inline image: skip dictionary and data
          for (;;) { const n = lx.next(); if (n === null || (n instanceof Keyword && n.k === 'ID')) break; }
          lx.pos++; const b = lx.b; let i = lx.pos; for (; i < lx.end - 1; i++) { if (b[i] === 69 && b[i + 1] === 73 && (i === 0 || b[i - 1] <= 32) && (i + 2 >= lx.end || b[i + 2] <= 32)) break; }
          lx.pos = Math.min(lx.end, i + 2); counts.image++; break;
        }
        case 'Do': {
          const nm = ops[0]; const xo = doc.get(resources.XObject); const st = nm instanceof Name && xo ? doc.get(xo[nm.name]) : null;
          if (st instanceof PStream) {
            const sub = st.dict.Subtype;
            if (isName(sub, 'Image')) counts.image++;
            else if (isName(sub, 'Form') && depth < MAX_FORM_DEPTH) {
              const oc = st.dict.OC ? ocInfo(st.dict.OC) : { hidden: false, name: '' }; const m = doc.get(st.dict.Matrix); const mat = Array.isArray(m) && m.length >= 6 ? m.map((v) => Number(doc.get(v)) || 0) : [1, 0, 0, 1, 0, 0];
              let data = null; try { data = doc.decodeStream(st); } catch (e) { if (e instanceof ImportError) warn(e.message); else throw e; }
              if (data) run(data, doc.get(st.dict.Resources) || resources, concat(mat, ctm), depth + 1, { hidden: state.hidden || hiddenNow() || oc.hidden, layer: oc.name || layerNow() });
            } else if (isName(sub, 'Form')) warn('Forms nested too deeply were skipped.');
          }
          break;
        }
        default: break; // gs, w, J, j, M, d, ri, i, cs, CS, BT, ET, Tf, Td ... carry no geometry
      }
      ops = [];
    }
  }

  run(doc.pageContent(page), page.resources, base, 0, { hidden: false, layer: '' });
  if (truncated && counts.nodes > MAX_NODES) warn(`The page has more than ${MAX_NODES.toLocaleString('en-US')} path points; the rest was skipped.`);
  if (counts.text) warn(`${counts.text} text object(s) were skipped (PDF text is not outline geometry). Export the PDF with text converted to outlines/curves, or use the Text tool.`);
  if (counts.image) warn(`${counts.image} image(s) were skipped. Use Import > Trace bitmap for pictures.`);
  if (counts.shading) warn(`${counts.shading} shading fill(s) were skipped.`);
  if (counts.white) warn(`${counts.white} white-filled shape(s) were skipped (usually page backgrounds or masks).`);
  if (counts.background) warn('A page-sized background rectangle was skipped.');
  if (counts.hidden) warn(`${counts.hidden} path(s) on hidden layers were skipped.`);
  if (!items.length) throw new ImportError(counts.text || counts.image ? 'This page contains no vector paths, only text and/or pictures. Export the PDF again with text converted to outlines, or trace the picture with Import > Trace bitmap.' : 'This page contains no vector paths.');
  // many separate line segments (typical of CAD output) need joining into contours: merge per layer; otherwise keep one shape per path
  const loose = items.filter((it) => it.subpaths.some((s) => !s.closed)).length;
  const defaultGrouping = loose > 20 ? 'layer' : 'element';
  onProgress(1);
  return { items, mmPerUnit: (25.4 / 72) * page.userUnit, unitsHow: 'PDF points (1/72 inch)', unitsLabel: 'pt', warnings, defaultGrouping, stats: { format: 'pdf', pages: pages.length, page: pageNo, pageWidth: pageW * page.userUnit * 25.4 / 72, pageHeight: pageH * page.userUnit * 25.4 / 72, paths: counts.paths, skippedText: counts.text, skippedImages: counts.image, skippedWhite: counts.white, rebuilt: doc.rebuilt } };
}

/**
 * ASCII DXF writer (AC1015 / AutoCAD 2000), readable by AutoCAD, LibreCAD, Fusion, VCarve, Easel and similar.
 * One layer per shape. Straight runs become LINE / LWPOLYLINE, curved runs become one exact cubic B-spline (SPLINE),
 * and 4-node Bezier circles are written as CIRCLE. Coordinates are in job units; $INSUNITS says which.
 */
import { ExportError, fmt, selectShapes, segmentRuns } from './common.js';

const KAPPA = 0.5522847498307936;

export function layerNames(shapes) {
  const used = new Set(['0']); const names = [];
  for (const s of shapes) {
    // eslint-disable-next-line no-control-regex
    let base = String(s.name || 'Shape').replace(/[<>/\\":;?*|=`'\u0000-\u001f]/g, '_').trim().slice(0, 200) || 'Shape';
    if (base === '0') base = 'Layer 0';
    let nm = base; let k = 2;
    while (used.has(nm.toUpperCase())) nm = `${base}_${k++}`;
    used.add(nm.toUpperCase()); names.push(nm);
  }
  return names;
}

/** If this closed subpath is a 4-node Bezier circle, return {cx,cy,r}. */
export function asCircle(sp) {
  if (!sp.closed || sp.nodes.length !== 4) return null;
  const N = sp.nodes;
  if (N.some((n) => !n.a || !n.b)) return null;
  const cx = (N[0].x + N[1].x + N[2].x + N[3].x) / 4; const cy = (N[0].y + N[1].y + N[2].y + N[3].y) / 4;
  const r = Math.hypot(N[0].x - cx, N[0].y - cy);
  if (!(r > 0)) return null;
  const tol = 1e-4 * r;
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const n = N[i]; const vx = n.x - cx; const vy = n.y - cy;
    if (Math.abs(Math.hypot(vx, vy) - r) > tol) return null;
    const nxt = N[(i + 1) % 4]; // 90 degrees apart (dot product ~ 0)
    if (Math.abs(vx * (nxt.x - cx) + vy * (nxt.y - cy)) > 1e-3 * r * r) return null;
    const tx = -vy / r; const ty = vx / r; // CCW tangent
    const bx = n.b.x - n.x; const by = n.b.y - n.y;
    const along = bx * tx + by * ty; const across = bx * (vx / r) + by * (vy / r);
    if (Math.abs(across) > tol || Math.abs(Math.abs(along) - KAPPA * r) > tol) return null;
    const s = Math.sign(along); if (sign && s !== sign) return null; sign = s;
    if (Math.abs(n.a.x - (n.x - bx)) > tol || Math.abs(n.a.y - (n.y - by)) > tol) return null;
  }
  return { cx, cy, r };
}

export function exportDxf(state, { ids = null, decimals = 6 } = {}) {
  const units = state.job.units;
  const shapes = selectShapes(state, ids);
  const names = layerNames(shapes);
  const F = (v) => fmt(v, decimals);
  let handle = 0x20 + names.length; // layer records use 0x11.. and stay below this
  const H = () => (handle++).toString(16).toUpperCase();
  const body = []; // entities section lines
  const put = (code, value) => { body.push(String(code), String(value)); };
  const common = (type, layer, sub) => { put(0, type); put(5, H()); put(100, 'AcDbEntity'); put(8, layer); if (sub) put(100, sub); };
  const stats = { shapes: shapes.length, subpaths: 0, nodes: 0, lines: 0, polylines: 0, splines: 0, circles: 0 };

  shapes.forEach((s, si) => {
    const layer = names[si];
    for (const sp of s.subpaths) {
      const n = sp.nodes.length;
      if (n < 2) continue;
      stats.subpaths++; stats.nodes += n;
      const circle = asCircle(sp);
      if (circle) {
        common('CIRCLE', layer, 'AcDbCircle'); put(10, F(circle.cx)); put(20, F(circle.cy)); put(30, 0); put(40, F(circle.r)); stats.circles++;
        continue;
      }
      const allStraight = sp.nodes.every((p) => !p.a && !p.b);
      if (allStraight) {
        if (!sp.closed && n === 2) {
          common('LINE', layer, 'AcDbLine'); put(10, F(sp.nodes[0].x)); put(20, F(sp.nodes[0].y)); put(30, 0); put(11, F(sp.nodes[1].x)); put(21, F(sp.nodes[1].y)); put(31, 0); stats.lines++;
        } else {
          common('LWPOLYLINE', layer, 'AcDbPolyline'); put(90, n); put(70, sp.closed ? 1 : 0); put(43, 0);
          for (const p of sp.nodes) { put(10, F(p.x)); put(20, F(p.y)); }
          stats.polylines++;
        }
        continue;
      }
      for (const run of segmentRuns(sp)) {
        if (!run.curved) {
          if (run.nodes.length === 2) {
            const [p, q] = run.nodes;
            common('LINE', layer, 'AcDbLine'); put(10, F(p.x)); put(20, F(p.y)); put(30, 0); put(11, F(q.x)); put(21, F(q.y)); put(31, 0); stats.lines++;
          } else {
            common('LWPOLYLINE', layer, 'AcDbPolyline'); put(90, run.nodes.length); put(70, 0); put(43, 0);
            for (const p of run.nodes) { put(10, F(p.x)); put(20, F(p.y)); }
            stats.polylines++;
          }
        } else {
          const segs = run.nodes.length - 1;
          const ctrl = [run.nodes[0]];
          for (let i = 0; i < segs; i++) { const a = run.nodes[i]; const c = run.nodes[i + 1]; ctrl.push(a.b || a, c.a || c, c); }
          const knots = [0, 0, 0, 0];
          for (let k = 1; k < segs; k++) knots.push(k, k, k);
          knots.push(segs, segs, segs, segs);
          common('SPLINE', layer, 'AcDbSpline');
          put(210, 0); put(220, 0); put(230, 1); put(70, 8); put(71, 3); put(72, knots.length); put(73, ctrl.length); put(74, 0);
          put(42, '0.0000001'); put(43, '0.0000001');
          for (const k of knots) put(40, F(k));
          for (const p of ctrl) { put(10, F(p.x)); put(20, F(p.y)); put(30, 0); }
          stats.splines++;
        }
      }
    }
  });
  if (!stats.subpaths) throw new ExportError('There is no geometry to export.');

  const head = [];
  const hp = (code, value) => { head.push(String(code), String(value)); };
  hp(0, 'SECTION'); hp(2, 'HEADER');
  hp(9, '$ACADVER'); hp(1, 'AC1015');
  hp(9, '$HANDSEED'); hp(5, H());
  hp(9, '$INSUNITS'); hp(70, units === 'in' ? 1 : 4);
  hp(9, '$MEASUREMENT'); hp(70, units === 'in' ? 0 : 1);
  hp(0, 'ENDSEC');
  hp(0, 'SECTION'); hp(2, 'TABLES');
  hp(0, 'TABLE'); hp(2, 'LTYPE'); hp(5, '5'); hp(100, 'AcDbSymbolTable'); hp(70, 1);
  hp(0, 'LTYPE'); hp(5, '6'); hp(100, 'AcDbSymbolTableRecord'); hp(100, 'AcDbLinetypeTableRecord'); hp(2, 'CONTINUOUS'); hp(70, 0); hp(3, 'Solid line'); hp(72, 65); hp(73, 0); hp(40, 0);
  hp(0, 'ENDTAB');
  hp(0, 'TABLE'); hp(2, 'LAYER'); hp(5, '2'); hp(100, 'AcDbSymbolTable'); hp(70, names.length + 1);
  const layerRec = (nm, hdl) => { hp(0, 'LAYER'); hp(5, hdl); hp(100, 'AcDbSymbolTableRecord'); hp(100, 'AcDbLayerTableRecord'); hp(2, nm); hp(70, 0); hp(62, 7); hp(6, 'CONTINUOUS'); };
  layerRec('0', '10');
  names.forEach((nm, i) => layerRec(nm, (0x11 + i).toString(16).toUpperCase()));
  hp(0, 'ENDTAB');
  hp(0, 'ENDSEC');
  hp(0, 'SECTION'); hp(2, 'ENTITIES');
  const tail = ['0', 'ENDSEC', '0', 'EOF'];
  const text = `${[...head, ...body, ...tail].join('\n')}\n`;
  return { text, mime: 'application/dxf', ext: '.dxf', stats };
}

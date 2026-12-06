/**
 * An independent G-code parser and checker for the tests. It imports nothing from post/ or toolpaths/ on purpose:
 * it is written from the RS-274 / GRBL / LinuxCNC rules, so a bug in the generator cannot hide in a shared helper.
 *
 *   parseGcode(text, { boundsMm?: {minX,maxX,minY,maxY,minZ,maxZ} }) ->
 *     { errors:[{line,message}], warnings:[...], motions:[...], bounds (mm), units, feeds:Set, spindle:[...], tools:[...], ended, lines }
 * A motion: { line, kind:'rapid'|'line'|'arc', from:{x,y,z}, to:{x,y,z}, feed, cw?, centre?, radius?, units }
 * Coordinates in motions are in the file's own units; `bounds` is converted to millimetres.
 */
const MODAL = { motion: ['0', '1', '2', '3'], plane: ['17', '18', '19'], units: ['20', '21'], dist: ['90', '91'], arcDist: ['90.1', '91.1'], feedMode: ['93', '94', '95'], wcs: ['54', '55', '56', '57', '58', '59'], comp: ['40', '41', '42'], tlo: ['49', '43'], canned: ['80'], nonModal: ['4'] };
const GROUP_OF = {}; for (const [g, list] of Object.entries(MODAL)) for (const c of list) GROUP_OF[c] = g;
const LETTERS = new Set('GMXYZIJKFSTPNR'.split(''));
const MM = 25.4;

/** Strip comments and report malformed ones. Returns {code, comments}. */
function stripComments(raw, err) {
  let out = ''; const comments = []; let i = 0;
  while (i < raw.length) {
    const c = raw[i];
    if (c === ';') { comments.push(raw.slice(i + 1)); break; }
    if (c === '(') {
      const j = raw.indexOf(')', i);
      if (j < 0) { err('comment starts with "(" but is never closed'); break; }
      const body = raw.slice(i + 1, j);
      if (body.includes('(')) err('comments cannot be nested');
      comments.push(body); i = j + 1; continue;
    }
    if (c === ')') { err('unexpected ")"'); i++; continue; }
    out += c; i++;
  }
  return { code: out, comments };
}

export function parseGcode(text, opts = {}) {
  const errors = []; const warnings = []; const motions = []; const feeds = new Set(); const spindle = []; const tools = []; const comments = [];
  const rawLines = String(text).split(/\r?\n/);
  const st = { units: null, abs: true, arcAbs: false, motion: null, plane: '17', feed: null, rpm: null, spindle: 'off', x: null, y: null, z: null, tool: null };
  let ended = false; let lineNo = 0; let seenPercent = 0; let firstContent = -1; let lastContent = -1;
  const bounds = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, minZ: Infinity, maxZ: -Infinity };
  const widen = (p) => { const k = st.units === 'in' ? MM : 1; for (const [a, v] of [['X', p.x], ['Y', p.y], ['Z', p.z]]) { if (v === null) continue; bounds[`min${a}`] = Math.min(bounds[`min${a}`], v * k); bounds[`max${a}`] = Math.max(bounds[`max${a}`], v * k); } };
  rawLines.forEach((l, idx) => { if (l.trim() !== '') { if (firstContent < 0) firstContent = idx; lastContent = idx; } });

  rawLines.forEach((rawLine, idx) => {
    lineNo = idx + 1;
    const E = (m) => errors.push({ line: lineNo, message: m }); const W = (m) => warnings.push({ line: lineNo, message: m });
    if (rawLine.trim() === '') return;
    if (rawLine.trim() === '%') { seenPercent++; if (idx !== firstContent && idx !== lastContent) E('"%" may only be the first or the last line'); return; }
    if (ended) E('code after the end of the program (M2/M30)');
    if (/[^\x20-\x7e]/.test(rawLine) && !/^[\s]*[(;]/.test(rawLine)) E('non-ASCII character outside a comment');
    const { code, comments: cm } = stripComments(rawLine, E); comments.push(...cm.map((c) => ({ line: lineNo, text: c })));
    if (/[^\x20-\x7e]/.test(cm.join(''))) E('non-ASCII character in a comment');
    if (rawLine.length > 256) W('line is longer than 256 characters');
    // tokens
    const words = []; let rest = code.replace(/\s+/g, '');
    if (rest === '') return;
    const re = /^([A-Za-z])([-+]?(?:\d+\.?\d*|\.\d+))/;
    while (rest.length) {
      const m = re.exec(rest);
      if (!m) { E(`cannot read "${rest.slice(0, 10)}": expected a letter followed by a number`); return; }
      const letter = m[1].toUpperCase(); const v = Number(m[2]);
      if (!LETTERS.has(letter)) E(`unsupported word "${letter}"`);
      if (!Number.isFinite(v)) E(`bad number "${m[2]}"`);
      words.push({ letter, text: m[2], v }); rest = rest.slice(m[0].length);
    }
    // line number must come first and only once
    const nIdx = words.findIndex((w) => w.letter === 'N');
    if (nIdx > 0) E('line number N must be the first word'); if (words.filter((w) => w.letter === 'N').length > 1) E('more than one N word');
    const used = {}; for (const w of words) { if ('XYZIJKFSTPR'.includes(w.letter)) { if (used[w.letter]) E(`word ${w.letter} appears twice on one line`); used[w.letter] = w; } }
    // modal groups
    const groups = {}; const g = [];
    for (const w of words.filter((x) => x.letter === 'G')) {
      const norm = Number.isInteger(w.v) ? String(w.v) : String(Number(w.v.toFixed(1)));
      const grp = GROUP_OF[norm];
      if (!grp) { E(`unsupported code G${w.text}`); continue; }
      if (groups[grp] && grp !== 'nonModal') E(`two codes from the same group on one line: G${groups[grp]} and G${norm}`);
      groups[grp] = norm; g.push(norm);
    }
    const ms = words.filter((x) => x.letter === 'M').map((x) => String(x.v));
    const spCodes = ms.filter((x) => ['3', '4', '5'].includes(x)); if (spCodes.length > 1) E('more than one spindle code on a line');
    for (const x of ms) if (!['0', '1', '2', '3', '4', '5', '6', '8', '9', '30'].includes(x)) E(`unsupported code M${x}`);
    // state changes in order of the standard execution order: F, S, T, M-tool, spindle, units, plane, distance, motion
    if (used.F) { if (!(used.F.v > 0)) E('feed rate F must be greater than zero'); else st.feed = used.F.v; }
    if (used.S) { if (!(used.S.v >= 0)) E('spindle speed S cannot be negative'); else st.rpm = used.S.v; }
    if (used.T) { if (!Number.isInteger(used.T.v) || used.T.v < 0) E('tool number T must be a whole number'); else st.tool = used.T.v; }
    if (ms.includes('6')) { if (st.tool === null) E('M6 with no tool selected (T)'); else tools.push({ line: lineNo, tool: st.tool }); }
    if (spCodes.length === 1) {
      if (spCodes[0] === '5') st.spindle = 'off';
      else { if (!(st.rpm > 0)) E(`M${spCodes[0]} needs a spindle speed S above zero`); st.spindle = spCodes[0] === '3' ? 'cw' : 'ccw'; spindle.push({ line: lineNo, rpm: st.rpm }); }
    }
    if (groups.units) { const prev = st.units; st.units = groups.units === '20' ? 'in' : 'mm'; if (prev && prev !== st.units && motions.length) E('units changed in the middle of the program'); }
    if (groups.plane) { st.plane = groups.plane; if (st.plane !== '17') E('only the XY plane (G17) is supported'); }
    if (groups.dist) st.abs = groups.dist === '90';
    if (groups.arcDist) st.arcAbs = groups.arcDist === '90.1';
    if (groups.feedMode && groups.feedMode !== '94') E('only units-per-minute feed mode (G94) is supported');
    if (groups.comp && groups.comp !== '40') E('cutter compensation is not supported');
    if (groups.nonModal) { if (!used.P || !(used.P.v >= 0)) E('G4 needs P (dwell time)'); }
    const axes = ['X', 'Y', 'Z'].filter((a) => used[a]);
    if (groups.motion !== undefined) st.motion = groups.motion;
    if (ms.some((x) => ['2', '30'].includes(x))) ended = true;
    if (!axes.length && !(groups.motion !== undefined && ['2', '3'].includes(groups.motion))) return;
    if (groups.nonModal) return;
    if (st.motion === null) { E('axis words with no motion mode (G0/G1/G2/G3) active'); return; }
    if (st.units === null) { E('motion before units were set (G20/G21)'); return; }
    // target
    const from = { x: st.x, y: st.y, z: st.z }; const to = { ...from };
    for (const a of axes) { const key = a.toLowerCase(); const v = used[a].v; to[key] = st.abs ? v : (from[key] === null ? null : from[key] + v); }
    if (!st.abs && axes.some((a) => from[a.toLowerCase()] === null)) E('incremental move before an absolute position is known');
    if (to.x === null || to.y === null || to.z === null) { if (st.motion === '0' || st.motion === '1') { /* partially unknown start: positions fill in as they are given */ } }
    const kind = st.motion === '0' ? 'rapid' : st.motion === '1' ? 'line' : 'arc';
    if (kind !== 'rapid') { if (!(st.feed > 0)) E('cutting move with no feed rate set'); else feeds.add(st.feed); }
    if ((kind === 'line' || kind === 'arc') && st.spindle === 'off') W('cutting move with the spindle off');
    const mo = { line: lineNo, kind, from, to, feed: kind === 'rapid' ? null : st.feed, units: st.units };
    if (kind === 'arc') {
      mo.cw = st.motion === '2';
      if (from.x === null || from.y === null) { E('arc before a start position is known'); }
      else if (used.R) {
        const r = used.R.v; const dx = to.x - from.x; const dy = to.y - from.y; const d = Math.hypot(dx, dy);
        if (d === 0) E('R-format arcs cannot be full circles'); else if (Math.abs(r) < d / 2 - 1e-9) E('R is too small for the distance between start and end');
        else { const h = Math.sqrt(Math.max(0, r * r - (d / 2) * (d / 2))); const sign = (mo.cw ? -1 : 1) * (r > 0 ? 1 : -1); mo.centre = { x: from.x + dx / 2 + (-dy / d) * h * sign, y: from.y + dy / 2 + (dx / d) * h * sign }; mo.radius = Math.abs(r); }
      } else if (used.I || used.J) {
        const i = used.I ? used.I.v : 0; const j = used.J ? used.J.v : 0;
        mo.centre = st.arcAbs ? { x: i, y: j } : { x: from.x + i, y: from.y + j };
      } else E('arc (G2/G3) needs I and J, or R');
      if (mo.centre && from.x !== null) {
        const r1 = Math.hypot(from.x - mo.centre.x, from.y - mo.centre.y); const r2 = Math.hypot(to.x - mo.centre.x, to.y - mo.centre.y);
        mo.radius = r1; const tolMm = 0.01; const tol = st.units === 'in' ? tolMm / MM : tolMm;
        if (Math.abs(r1 - r2) > tol) E(`arc start and end are ${r1.toFixed(4)} and ${r2.toFixed(4)} from the centre (radius mismatch)`);
        if (r1 < 1e-9) E('arc with zero radius');
        // bounds of the swept arc (quadrant points)
        const a0 = Math.atan2(from.y - mo.centre.y, from.x - mo.centre.x); let a1 = Math.atan2(to.y - mo.centre.y, to.x - mo.centre.x);
        let sweep = a1 - a0; if (mo.cw) { while (sweep >= 0) sweep -= 2 * Math.PI; } else { while (sweep <= 0) sweep += 2 * Math.PI; }
        mo.sweep = sweep;
        for (let q = 0; q < 4; q++) { const qa = (q * Math.PI) / 2; let d = qa - a0; if (mo.cw) { while (d >= 0) d -= 2 * Math.PI; if (d > sweep) widen({ x: mo.centre.x + r1 * Math.cos(qa), y: mo.centre.y + r1 * Math.sin(qa), z: to.z }); } else { while (d <= 0) d += 2 * Math.PI; if (d < sweep) widen({ x: mo.centre.x + r1 * Math.cos(qa), y: mo.centre.y + r1 * Math.sin(qa), z: to.z }); } }
      }
    }
    widen(from); widen(to);
    motions.push(mo);
    st.x = to.x; st.y = to.y; st.z = to.z;
  });
  if (!ended) errors.push({ line: lineNo, message: 'the program never ends (no M2 or M30)' });
  if (seenPercent === 1) errors.push({ line: lineNo, message: 'only one "%" line: it must appear at both the start and the end' });
  if (st.units === null) errors.push({ line: 1, message: 'the file never sets units (G20/G21)' });
  if (st.spindle !== 'off') errors.push({ line: lineNo, message: 'the spindle is still on at the end of the program' });
  const B = opts.boundsMm;
  if (B) for (const [k, lim] of Object.entries(B)) {
    const bad = k.startsWith('min') ? bounds[k] < lim - 1e-6 : bounds[k] > lim + 1e-6;
    if (bad) errors.push({ line: 0, message: `${k} = ${bounds[k].toFixed(4)} mm is outside the allowed ${lim} mm` });
  }
  return { errors, warnings, motions, bounds, units: st.units, feeds, spindle, tools, comments, ended, lines: rawLines.length };
}

/** Points along a motion in file units: lines give their end points, arcs are sampled so the chord error stays below `sag`. */
export function samplePath(mo, sag = 0.002) {
  if (mo.kind !== 'arc' || !mo.centre) return [mo.from, mo.to];
  const r = mo.radius; const a0 = Math.atan2(mo.from.y - mo.centre.y, mo.from.x - mo.centre.x);
  const step = r > sag ? 2 * Math.acos(Math.max(0, 1 - sag / r)) : Math.PI / 2;
  const n = Math.max(2, Math.ceil(Math.abs(mo.sweep) / Math.max(step, 1e-3)));
  const pts = [];
  for (let i = 0; i <= n; i++) { const a = a0 + (mo.sweep * i) / n; pts.push({ x: mo.centre.x + r * Math.cos(a), y: mo.centre.y + r * Math.sin(a), z: mo.from.z + (mo.to.z - mo.from.z) * (i / n) }); }
  pts[0] = mo.from; pts[n] = mo.to;
  return pts;
}

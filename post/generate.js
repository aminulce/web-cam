/**
 * G-code generation. Pure: (project data, computed toolpaths, post, options) -> text + report. No DOM, no I/O.
 */
import { POSTS, PLACEHOLDERS, TEMPLATE_KEYS } from './posts.js';
import { fitArcs } from './arcs.js';
import { validateToolpath } from '../toolpaths/validate.js';

export class PostError extends Error { constructor(message, code = 'post') { super(message); this.name = 'PostError'; this.code = code; } }

const MM_PER_IN = 25.4;

/** Number text with at most `d` decimals, no trailing zeros, no "-0". */
export function num(v, d) {
  let s = (Math.round(v * 10 ** d) / 10 ** d).toFixed(d);
  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '');
  return s === '-0' ? '0' : s;
}

/** Make text safe inside a G-code comment: no parentheses or line breaks, ASCII only. */
export const commentSafe = (t) => String(t)
  .replace(/[\r\n\t]+/g, ' ').replace(/\(/g, '<').replace(/\)/g, '>').replace(/;/g, ',')
  .replace(/[^\x20-\x7e]/g, (c) => ({ '°': ' deg', 'Ø': 'dia', '⌀': 'dia', '×': 'x', '–': '-', '—': '-', '’': "'" }[c] || '?')).slice(0, 120);

/** Render a template. Unknown placeholders throw PostError. Lines that end up empty are dropped. */
export function renderTemplate(text, vars) {
  const unknown = new Set();
  const out = String(text).split(/\r?\n/).map((line) => line.replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (m, k) => {
    if (!PLACEHOLDERS.includes(k)) { unknown.add(k); return ''; }
    return vars[k] === undefined ? '' : String(vars[k]);
  }));
  if (unknown.size) throw new PostError(`Unknown placeholder${unknown.size > 1 ? 's' : ''} in the template: ${[...unknown].map((k) => `{{${k}}}`).join(', ')}. Allowed: ${PLACEHOLDERS.map((k) => `{{${k}}}`).join(' ')}`, 'template');
  return out.filter((l) => l.trim() !== '');
}

/** The template problems of a post's templates (empty list when fine). */
export function checkTemplates(templates) {
  const problems = [];
  for (const k of TEMPLATE_KEYS) {
    if (typeof templates[k] !== 'string') { problems.push(`${k}: must be text`); continue; }
    try { renderTemplate(templates[k], {}); } catch (e) { problems.push(`${k}: ${e.message}`); }
  }
  return problems;
}

/**
 * @param {object} p
 * @param {object} p.state project state (job, projectName)
 * @param {{op:object, tool:object, moves:object[]}[]} p.jobs computed toolpaths, in the order to run
 * @param {string} [p.post] 'grbl' | 'mach3' | 'linuxcnc' | 'generic'
 * @param {object} [p.options] { units:'job'|'mm'|'in', arcs, lineNumbers, decimals, arcTolerance, spindleWait, returnHome, date }
 * @param {object} [p.templates] overrides for the post's templates
 * @returns {{text:string, lines:number, post:string, units:'mm'|'in', stats:object}}
 */
export function generateGcode({ state, jobs, post = 'grbl', options = {}, templates = {} }) {
  const def = POSTS[post];
  if (!def) throw new PostError(`Unknown post-processor "${post}".`, 'post');
  if (!jobs || !jobs.length) throw new PostError('There are no toolpaths to post. Add an operation first.', 'empty');
  const jobUnits = state.job.units === 'in' ? 'in' : 'mm';
  const units = options.units === 'mm' || options.units === 'in' ? options.units : jobUnits;
  const k = jobUnits === units ? 1 : jobUnits === 'mm' ? 1 / MM_PER_IN : MM_PER_IN; // job units -> output units
  const o = {
    arcs: options.arcs ?? def.arcs, lineNumbers: options.lineNumbers ?? def.lineNumbers, decimals: options.decimals ?? def.decimals[units],
    arcTolerance: options.arcTolerance ?? def.arcTolerance[units], spindleWait: options.spindleWait ?? def.spindleWait, returnHome: options.returnHome ?? def.returnHome,
  };
  if (!Number.isInteger(o.decimals) || o.decimals < 0 || o.decimals > 6) throw new PostError('Decimals must be a whole number from 0 to 6.', 'option');
  if (!(o.arcTolerance > 0)) throw new PostError('The arc tolerance must be greater than zero.', 'option');
  const T = { ...def.templates, ...templates };
  const problems = checkTemplates(T); if (problems.length) throw new PostError(problems.join(' '), 'template');

  // safety: every toolpath is re-validated here, so nothing unsafe can be posted whichever way the moves were produced
  for (const j of jobs) {
    if (!j.moves || !j.moves.length) throw new PostError(`Operation "${j.op.name}" has no toolpath.`, 'empty');
    const v = validateToolpath(j.moves, state.job);
    if (v.errors.length) throw new PostError(`Operation "${j.op.name}" is not safe to post: ${v.errors[0].message}`, 'unsafe');
    for (const f of ['feedXY', 'feedZ', 'rpm']) if (!(j.tool[f] > 0) || !Number.isFinite(j.tool[f])) throw new PostError(`Tool "${j.tool.name}" needs a ${f === 'rpm' ? 'spindle speed' : f === 'feedXY' ? 'cutting feed' : 'plunge feed'} above zero.`, 'feed');
  }

  const d = o.decimals; const f = (v) => num(v * k, d);
  const feedOut = (v) => num(v * k, units === 'in' ? 2 : 1);
  // program bounds (cutting and rapids) for the header
  let bx0 = Infinity; let bx1 = -Infinity; let by0 = Infinity; let by1 = -Infinity; let bz0 = Infinity; let bz1 = -Infinity;
  for (const j of jobs) for (const m of j.moves) { bx0 = Math.min(bx0, m.x); bx1 = Math.max(bx1, m.x); by0 = Math.min(by0, m.y); by1 = Math.max(by1, m.y); bz0 = Math.min(bz0, m.z); bz1 = Math.max(bz1, m.z); }
  const base = {
    project: commentSafe(state.projectName || 'Untitled'), post: commentSafe(def.name), date: options.date || new Date().toISOString().slice(0, 16).replace('T', ' '),
    units, unitsCode: units === 'in' ? 'G20' : 'G21', safeZ: f(state.job.safeZ), returnHome: o.returnHome ? 'G0 X0 Y0' : '',
    minX: f(bx0), maxX: f(bx1), minY: f(by0), maxY: f(by1), minZ: f(bz0), maxZ: f(bz1), operations: jobs.length,
  };

  const lines = []; let n = 0;
  const emit = (text) => { if (o.lineNumbers && text !== '%') { n += 10; lines.push(`N${n} ${text}`); } else lines.push(text); };
  const emitAll = (arr) => arr.forEach(emit);
  const stats = { cutLength: 0, rapidLength: 0, arcs: 0, linearCuts: 0, tools: 0, feeds: new Set(), minutes: 0 };

  emitAll(renderTemplate(T.header, base));
  const toolNumbers = new Map(); let lastTool = null; let lastRpm = null;
  let X = null; let Y = null; let Z = null; let F = null; // last written coordinates and feed
  const setF = (v) => { const t = feedOut(v); if (t === F) return ''; F = t; stats.feeds.add(t); return ` F${t}`; };

  const sections = [];
  jobs.forEach((j, ji) => {
    const tool = j.tool; const firstLine = lines.length + 1;
    if (!toolNumbers.has(tool.id)) toolNumbers.set(tool.id, toolNumbers.size + 1);
    const tn = toolNumbers.get(tool.id);
    const vars = { ...base, opNumber: ji + 1, opName: commentSafe(j.op.name), opType: j.op.type, toolNumber: tn, toolName: commentSafe(tool.name), toolType: tool.type, toolDiameter: f(tool.diameter), rpm: Math.round(tool.rpm), feedXY: feedOut(tool.feedXY), feedZ: feedOut(tool.feedZ) };
    if (lastTool !== tool.id) { // new tool: stop, change, restart
      if (lastTool !== null || def.toolChangeCode === 'm6') { if (lastTool !== null) emit(`G0 Z${base.safeZ}`); Z = Number(base.safeZ); emitAll(renderTemplate(T.toolChange, vars)); stats.tools++; } else stats.tools++;
      emit(`M3 S${Math.round(tool.rpm)}`);
      if (o.spindleWait > 0) emit(`G4 P${num(o.spindleWait, 1)}`);
      lastTool = tool.id; lastRpm = Math.round(tool.rpm);
    } else if (lastRpm !== Math.round(tool.rpm)) { // same tool, this operation runs it at another speed
      emit(`M3 S${Math.round(tool.rpm)}`);
      if (o.spindleWait > 0) emit(`G4 P${num(o.spindleWait, 1)}`);
      lastRpm = Math.round(tool.rpm);
    }
    emitAll(renderTemplate(T.opStart, vars));
    emit(`G0 Z${base.safeZ}`); Z = Number(base.safeZ); X = null; Y = null;
    const path = o.arcs ? fitArcs(j.moves, o.arcTolerance / k, { minSegments: 4 }) : j.moves;
    let prev = null;
    for (const m of path) {
      const x = f(m.x); const y = f(m.y); const z = f(m.z);
      const dxy = prev ? Math.hypot(m.x - prev.x, m.y - prev.y) : 0; const dz = prev ? Math.abs(m.z - prev.z) : 0;
      if (m.type === 'rapid') {
        const parts = []; if (x !== String(X)) parts.push(`X${x}`); if (y !== String(Y)) parts.push(`Y${y}`); if (z !== String(Z)) parts.push(`Z${z}`);
        // never move XY and Z in one rapid when the path rises (go up first) or falls: keep the order the generator used
        if (parts.length) { emit(`G0 ${parts.join(' ')}`); }
        stats.rapidLength += Math.hypot(dxy, dz); stats.minutes += Math.hypot(dxy, dz) / 5000;
      } else if (m.type === 'plunge') {
        if (z !== String(Z)) { emit(`G1 Z${z}${setF(tool.feedZ)}`); }
        stats.cutLength += dz; stats.minutes += dz / tool.feedZ;
      } else if (m.type === 'cut') {
        const parts = []; if (x !== String(X)) parts.push(`X${x}`); if (y !== String(Y)) parts.push(`Y${y}`); if (z !== String(Z)) parts.push(`Z${z}`);
        if (parts.length) { emit(`G1 ${parts.join(' ')}${setF(tool.feedXY)}`); }
        stats.cutLength += Math.hypot(dxy, dz); stats.linearCuts++; stats.minutes += Math.hypot(dxy, dz) / tool.feedXY;
      } else { // arc
        const ci = f(m.cx - prev.x); const cj = f(m.cy - prev.y);
        emit(`${m.cw ? 'G2' : 'G3'} X${x} Y${y} I${ci} J${cj}${setF(tool.feedXY)}`);
        const r = Math.hypot(prev.x - m.cx, prev.y - m.cy); let sw = Math.atan2(m.y - m.cy, m.x - m.cx) - Math.atan2(prev.y - m.cy, prev.x - m.cx);
        if (m.cw) { while (sw > 0) sw -= 2 * Math.PI; } else { while (sw < 0) sw += 2 * Math.PI; }
        stats.cutLength += Math.abs(sw) * r; stats.arcs++; stats.minutes += Math.abs(sw) * r / tool.feedXY;
      }
      X = x; Y = y; Z = z; prev = m;
    }
    emit(`G0 Z${base.safeZ}`); Z = base.safeZ;
    sections.push({ opId: j.op.id, toolId: tool.id, first: firstLine, last: lines.length });
  });
  emitAll(renderTemplate(T.footer, base));
  const text = `${lines.join('\n')}\n`;
  return { text, lines: lines.length, sections, post: def.id, units, ext: def.ext, stats: { ...stats, feeds: [...stats.feeds].map(Number) } };
}

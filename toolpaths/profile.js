/**
 * Profile toolpaths: cut outside, inside or on the line of a shape's boundary.
 * The cutter centre follows the boundary offset by (tool radius + allowance).
 *
 * Options: depth passes (stepdown), holding tabs, tangent lead-in / lead-out arcs, ramp or plunge entry, climb or conventional.
 *
 * Direction: with a clockwise spindle, climb milling keeps the material on the LEFT of the
 * direction of travel. The geometry engine returns outer rings CCW and holes CW, which is
 * already climb for an outside cut. Inside cuts are reversed; "conventional" flips either.
 */
import * as geo from '../geometry/index.js';
import { orderItems, samplePoints } from './sequence.js';
import { hop, PathBuilder, fitSlack, roundZ, nearestIndex, rotate, cutRing, rampRing, ringStartingAt, dist } from './emit.js';
import { arcTable, arcPosition, pointAt, tabCenters, cutRingWithTabs } from './tabs.js';
import { wasteTester, planLead } from './lead.js';

/** Absolute Z of the material surface for this job. */
export const surfaceZ = (job) => (job.zZero === 'material-top' ? 0 : job.material.thickness);

/** Absolute Z of each pass, shallowest first. Passes are equal; the last is exactly the final depth. */
export function zLevels(job, { depth, startDepth, stepdown }) {
  const total = depth - startDepth;
  const n = Math.max(1, Math.ceil(total / stepdown - 1e-9));
  const top = surfaceZ(job);
  return Array.from({ length: n }, (_, i) => roundZ(top - (startDepth + (total * (i + 1)) / n)));
}

/** Height to rapid down to before feeding into the cut: always above the material, never through it. */
export const approachZ = (job, fromZ, clearance) => Math.min(job.safeZ, Math.max(fromZ, surfaceZ(job)) + clearance);

/** Emit entry (plunge or ramp) into a loop and one full lap at toZ. Updates loop.ring. */
export function enterAndCut(pb, loop, startZ, toZ, params, warnings, lapFn = null) {
  if (pb.z > startZ) pb.plunge(startZ); // feed down through the air gap to the cutting surface
  if (params.entry === 'ramp') {
    const end = rampRing(pb, loop.ring, startZ, toZ, params.rampAngle, 40, lapFn);
    if (end) {
      loop.ring = ringStartingAt(loop.ring, end);
      return;
    }
    if (!loop.warnedRamp) {
      warnings.push({ code: 'ramp-too-long', message: 'A contour is too short for the ramp angle; plunging there instead.' });
      loop.warnedRamp = true;
    }
  }
  pb.plunge(toZ);
  if (lapFn) lapFn(loop.ring); else cutRing(pb, loop.ring, toZ);
}

/** Retract, travel and approach a loop start (rapid moves only). `okVertex(p)` may exclude vertices as places to start. */
export function approachLoop(pb, job, loop, fromZ, clearance, okVertex = null, travel = 'safe') {
  let idx = 0;
  if (pb.x !== null) {
    if (okVertex) {
      let bd = Infinity;
      let found = false;
      loop.ring.forEach((v, i) => { if (okVertex(v)) { const d = Math.hypot(v.x - pb.x, v.y - pb.y); if (d < bd) { bd = d; idx = i; found = true; } } });
      if (!found) idx = nearestIndex(loop.ring, pb.x, pb.y);
    } else idx = nearestIndex(loop.ring, pb.x, pb.y);
  }
  loop.ring = rotate(loop.ring, idx);
  const p = loop.ring[0];
  hop(pb, job, p.x, p.y, approachZ(job, fromZ, clearance), { travel });
}

const unit = (a, b) => { const d = dist(a, b) || 1; return { x: (b.x - a.x) / d, y: (b.y - a.y) / d }; };

/**
 * @param {object} a
 * @param {{rings:object[][]}[]} a.shapes
 * @param {object} a.tool
 * @param {object} a.job
 * @param {object} a.params validated profile params
 * @param {{progress?:(f:number)=>void}} [ctx]
 * @returns {{moves:object[], warnings:{code:string,message:string}[], passes:number}}
 */
export function profileToolpath({ shapes, tool, job, params }, ctx = {}) {
  const progress = ctx.progress || (() => {});
  const warnings = [];
  const r = tool.diameter / 2 + params.allowance;
  const units = job.units;
  const levels = zLevels(job, params);
  const top = roundZ(surfaceZ(job) - params.startDepth); // where cutting begins (above it is already clear)
  const climb = params.direction === 'climb';
  const reverse = (params.side === 'inside') !== !climb;
  const tabsOn = params.tabs === true;
  const halfW = (params.tabWidth || 0) / 2;
  const tabTop = tabsOn ? roundZ(levels.at(-1) + params.tabHeight) : null;
  const wantLead = (params.leadIn || 'none') !== 'none' || (params.leadOut || 'none') !== 'none';
  const leadsOn = wantLead && params.side !== 'on';
  if (wantLead && params.side === 'on') warnings.push({ code: 'lead-on-line', message: 'Lead-in and lead-out are not used when cutting on the line.' });
  if (leadsOn && params.entry === 'ramp') warnings.push({ code: 'lead-plunge', message: 'With a lead-in or lead-out the cutter plunges beside the part instead of ramping.' });

  const groups = [];
  shapes.forEach((shape, si) => {
    const label = shape.name || `Shape ${si + 1}`;
    let rings;
    if (params.side === 'outside') rings = geo.offset(shape.rings, r, { units });
    else if (params.side === 'inside') {
      rings = geo.offset(shape.rings, -r, { units });
      if (!rings.length && params.allowance === 0) rings = geo.offset(shape.rings, -(r - fitSlack(units)), { units }); // exact-width slot
    }
    else rings = geo.normalize(shape.rings, { units });
    if (!rings.length) {
      warnings.push({ code: 'empty', message: `${label}: the tool (plus allowance) is too large for this inside cut; nothing was generated.` });
      return;
    }
    const loops = rings.map((ring) => ({ ring: reverse ? ring.slice().reverse() : ring.slice(), hole: geo.ringArea(ring) < 0, label }));
    // outside cuts: free-standing parts must be released last, so holes (cut inside the part) go first
    if (params.side === 'outside') loops.sort((a, b) => Number(b.hole) - Number(a.hole));
    const isWaste = leadsOn ? wasteTester(shape.rings, params.side, r, units) : null;
    let tabsShort = false; let tabsNone = false; let leadSkipped = false;
    for (const loop of loops) {
      loop.ring0 = loop.ring;
      loop.table = arcTable(loop.ring0);
      loop.pos = new Map(); loop.ring0.forEach((p, i) => loop.pos.set(p, loop.table.cum[i]));
      if (tabsOn && !loop.hole) {
        const t = tabCenters(loop.ring0, params.tabCount, halfW, params.tabHeight);
        if (t.count === 0) tabsNone = true; else { loop.tabs = t.points; loop.tabArcs = t.points.map((c) => arcPosition(loop.ring0, loop.table, c)); if (t.count < t.wanted) tabsShort = true; }
      }
      if (leadsOn) {
        const edges = loop.ring.map((a, i) => ({ i, len: dist(a, loop.ring[(i + 1) % loop.ring.length]) })).filter((e) => e.len > 0).sort((a, b) => b.len - a.len).slice(0, 8);
        for (const e of edges) {
          const a = loop.ring[e.i]; const b = loop.ring[(e.i + 1) % loop.ring.length];
          const p0 = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
          if (loop.tabs && zoneHit(loop, p0, halfW + params.tabHeight)) continue;
          const plan = planLead({ p0, t: unit(a, b), wasteLeft: !climb, leadIn: params.leadIn, leadOut: params.leadOut, size: params.leadRadius, isWaste, units });
          if (plan) { loop.lead = plan; loop.ring = ringStartingAt(loop.ring, p0); break; }
        }
        if (!loop.lead) leadSkipped = true;
      }
    }
    if (tabsNone) warnings.push({ code: 'tabs-none', message: `${label}: the contour is too short for any tab; none were added.` });
    else if (tabsShort) warnings.push({ code: 'tabs-fewer', message: `${label}: the contour is too short for ${params.tabCount} tabs; fewer were added.` });
    if (leadSkipped) warnings.push({ code: 'lead-skipped', message: `${label}: there is no room on the waste side for the lead-in/out; the cutter enters on the contour.` });
    groups.push(loops);
  });
  if (tabsOn && tabTop !== null && tabTop >= top - 1e-9) warnings.push({ code: 'tabs-high', message: 'The tabs are as tall as the cut, so the part is not cut out at all.' });

  const pb = new PathBuilder();
  const finish = () => {
    pb.liftTo(job.safeZ);
    // where the tabs stand (for the 2D view): centre and unit tangent of the cut line at each tab
    const tabs = [];
    for (const g of groups) for (const loop of g) if (loop.tabArcs) for (const sPos of loop.tabArcs) {
      const L = loop.table.length; const d = Math.min(0.01 * halfW + 1e-4, L / 4); const a = pointAt(loop.ring0, loop.table, sPos - d); const b = pointAt(loop.ring0, loop.table, sPos + d); const c = pointAt(loop.ring0, loop.table, sPos);
      const l = Math.hypot(b.x - a.x, b.y - a.y) || 1; tabs.push({ x: c.x, y: c.y, tx: (b.x - a.x) / l, ty: (b.y - a.y) / l });
    }
    return { moves: pb.moves, warnings, passes: levels.length, tabs };
  };
  if (!groups.length) return finish();

  const total = groups.reduce((n, g) => n + g.length, 0) * levels.length;
  let done = 0;
  const reach = halfW + (params.tabHeight || 0);
  function zoneHit(loop, p, rch) {
    if (!loop.tabArcs && !loop.tabs) return false;
    const arcs = loop.tabArcs || loop.tabs.map((c) => arcPosition(loop.ring0, loop.table, c));
    const s = loop.pos.has(p) ? loop.pos.get(p) : arcPosition(loop.ring0, loop.table, p);
    const L = loop.table.length;
    return arcs.some((c) => { const d = Math.abs(s - c) % L; return Math.min(d, L - d) < rch + 1e-9; });
  }
  const startOk = (loop) => (loop.tabArcs ? (v) => !zoneHit(loop, v, reach) : null);
  const tabbed = (loop, z) => tabsOn && loop.tabArcs && loop.tabArcs.length > 0 && z < tabTop - 1e-9;
  const lap = (loop, ring, z) => { if (tabbed(loop, z)) cutRingWithTabs(pb, ring, z, loop.tabs, halfW, tabTop); else cutRing(pb, ring, z); };

  /** One pass around a loop at depth z. The cutter is already at the loop start when `positioned` (non-lead cuts). */
  function pass(loop, z, startZ, positioned) {
    if (loop.lead) {
      const first = loop.lead.in ? loop.lead.in[0] : loop.lead.p0;
      hop(pb, job, first.x, first.y, approachZ(job, top, params.clearance), params);
      pb.plunge(z);
      if (loop.lead.in) { for (const p of loop.lead.in.slice(1)) pb.cut(p.x, p.y, z); pb.cut(loop.lead.p0.x, loop.lead.p0.y, z); }
      lap(loop, loop.ring, z);
      if (loop.lead.out) for (const p of loop.lead.out) pb.cut(p.x, p.y, z);
    } else if (tabbed(loop, z)) {
      if (pb.z > startZ) pb.plunge(startZ);
      pb.plunge(z); // a ramp would have to cross a tab, so tab passes plunge inside the kerf of the pass above
      lap(loop, loop.ring, z);
    } else {
      enterAndCut(pb, loop, startZ, z, params, warnings, (ring) => lap(loop, ring, z));
    }
    void positioned;
    progress(Math.min(1, ++done / total));
  }

  // Visit loops nearest-first, but within one shape always in its own order (holes before the outer boundary).
  // optimised order: the shapes are visited in the shortest-travel order (holes still before the outline within a shape)
  const seq = params.optimize === true && groups.length > 1
    ? orderItems(groups.map((g) => ({ pts: samplePoints(g[0].ring, 24).concat(g.length > 1 ? samplePoints(g[g.length - 1].ring, 24) : []) })), { start: null })
    : null;
  const visit = (queues, fn, rev = false) => {
    if (seq) { for (const gi of (rev ? seq.slice().reverse() : seq)) for (const loop of queues[gi]) fn(loop); return; }
    const q = queues.map((g) => g.slice());
    for (let left = q.reduce((n, g) => n + g.length, 0); left > 0; left--) {
      let best = -1;
      let bd = Infinity;
      q.forEach((g, i) => {
        if (!g.length) return;
        const first = g[0].lead ? g[0].lead.in ? g[0].lead.in[0] : g[0].lead.p0 : g[0].ring[nearestIndex(g[0].ring, pb.x ?? 0, pb.y ?? 0)];
        const d = pb.x === null ? 0 : Math.hypot(first.x - pb.x, first.y - pb.y);
        if (d < bd) { bd = d; best = i; }
      });
      fn(q[best].shift());
    }
  };
  const approach = (loop, fromZ) => { if (!loop.lead) approachLoop(pb, job, loop, fromZ, params.clearance, startOk(loop), params.travel); };

  if (params.order === 'level') {
    // every contour at each depth before going deeper (parts stay attached until the final pass)
    let startZ = top;
    levels.forEach((z, li) => {
      // alternate the direction of travel so the tool is already near the start of the next depth level
      visit(groups, (loop) => { approach(loop, startZ); pass(loop, z, startZ, true); }, li % 2 === 1);
      startZ = z;
    });
  } else {
    visit(groups, (loop) => {
      approach(loop, top);
      let startZ = top;
      for (const z of levels) { pass(loop, z, startZ, true); startZ = z; }
    });
  }
  return finish();
}

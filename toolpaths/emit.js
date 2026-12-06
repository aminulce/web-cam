/**
 * Move emission helpers shared by profile and pocket generators.
 *
 * A move is {type, x, y, z} meaning "go to":
 *   'rapid'  - positioning at rapid rate
 *   'cut'    - feed move (XY, or XY+Z for ramps)
 *   'plunge' - Z-only feed move (uses the Z feed)
 */

export class PathBuilder {
  constructor() {
    this.moves = [];
    this.x = null;
    this.y = null;
    this.z = null;
  }

  _push(type, x, y, z) {
    if (this.x === x && this.y === y && this.z === z) return; // zero-length
    this.moves.push({ type, x, y, z });
    this.x = x;
    this.y = y;
    this.z = z;
  }

  rapid(x, y, z) { this._push('rapid', x, y, z); }
  cut(x, y, z) { this._push('cut', x, y, z); }
  plunge(z) { this._push('plunge', this.x, this.y, z); }
  /** Rapid straight up to z (no-op if already at or above). */
  liftTo(z) { if (this.z !== null && this.z < z) this._push('rapid', this.x, this.y, z); }
}

/**
 * Move over (x, y) at the approach height `clear`, ready to go down. travel 'clearance' climbs only as high as `clear` (just above
 * the material); 'safe' (the original behaviour) climbs to the job's safe Z first. The very first move always starts from safe Z.
 */
export function hop(pb, job, x, y, clear, params) {
  if (pb.z === null) { pb.rapid(x, y, job.safeZ); pb.rapid(x, y, clear); return; }
  if (params.travel === 'clearance') { pb.liftTo(clear); pb.rapid(x, y, clear); return; }
  pb.liftTo(job.safeZ); pb.rapid(x, y, job.safeZ); pb.rapid(x, y, clear);
}

/** How much a tool may be oversize and still "exactly fit" a slot (about two grid steps). */
export const fitSlack = (units) => (units === 'in' ? 0.0001 : 0.002);

export const roundZ = (v) => {
  const r = Math.round(v * 1e6) / 1e6;
  return r === 0 ? 0 : r;
};

export const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

export function perimeter(ring) {
  let s = 0;
  for (let i = 0; i < ring.length; i++) s += dist(ring[i], ring[(i + 1) % ring.length]);
  return s;
}

export function nearestIndex(ring, x, y) {
  let best = 0;
  let bd = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const d = Math.hypot(ring[i].x - x, ring[i].y - y);
    if (d < bd) { bd = d; best = i; }
  }
  return best;
}

export const rotate = (ring, i) => (i === 0 ? ring : ring.slice(i).concat(ring.slice(0, i)));

/** Ring re-expressed so that point p (on the ring) is the first vertex. */
export function ringStartingAt(ring, p) {
  const n = ring.length;
  let bestEdge = 0;
  let bd = Infinity;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const l2 = dx * dx + dy * dy;
    const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
    const d = Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
    if (d < bd) { bd = d; bestEdge = i; }
  }
  const out = [{ x: p.x, y: p.y }];
  for (let k = 1; k <= n; k++) out.push(ring[(bestEdge + k) % n]); // b ... a
  if (out.length > 1 && dist(out[1], p) < 1e-9) out.splice(1, 1); // p coincides with b
  if (out.length > 1 && dist(out[out.length - 1], p) < 1e-9) out.pop(); // p coincides with a
  return out;
}

/** Cut once around the ring at constant z. Precondition: the tool is at ring[0]. */
export function cutRing(pb, ring, z) {
  for (let i = 1; i < ring.length; i++) pb.cut(ring[i].x, ring[i].y, z);
  pb.cut(ring[0].x, ring[0].y, z);
}

/**
 * Ramp from z0 down to z1 along the ring (starting at ring[0], which is where the tool is),
 * then cut a full lap at z1 so the ramped section is finished at depth.
 * @returns {{x:number,y:number}|null} the point where the lap ended, or null if the ramp was
 *   not possible (ring too short for the angle); nothing is emitted in that case.
 */
export function rampRing(pb, ring, z0, z1, angleDeg, maxLaps = 40, lapFn = null) {
  const n = ring.length;
  const L = perimeter(ring);
  if (!(L > 1e-9)) return null;
  const rampLen = (z0 - z1) / Math.tan((angleDeg * Math.PI) / 180);
  if (rampLen / L > maxLaps) return null;

  let dist0 = 0;
  let idx = 0;
  let end = null;
  let endIdx = 0;
  for (let guard = 0; guard < n * (maxLaps + 2); guard++) {
    const a = ring[idx % n];
    const b = ring[(idx + 1) % n];
    const e = dist(a, b);
    if (e === 0) { idx++; continue; }
    if (dist0 + e >= rampLen - 1e-12) {
      const t = Math.max(0, Math.min(1, (rampLen - dist0) / e));
      end = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      pb.cut(end.x, end.y, z1);
      endIdx = idx + 1;
      break;
    }
    dist0 += e;
    pb.cut(b.x, b.y, roundZ(z0 - (dist0 / rampLen) * (z0 - z1)));
    idx++;
  }
  if (!end) return null;
  if (lapFn) { lapFn(ringStartingAt(ring, end)); return end; }
  for (let k = 0; k < n; k++) {
    const v = ring[(endIdx + k) % n];
    pb.cut(v.x, v.y, z1);
  }
  pb.cut(end.x, end.y, z1);
  return end;
}

/** Statistics for a move list. Rapid rate defaults to 5000 units/min (an estimate only). */
export function toolpathStats(moves, tool, { rapidRate = 5000 } = {}) {
  let rapid = 0; let lifts = 0;
  let cut = 0;
  let plunge = 0;
  let minX = Infinity; let minY = Infinity; let minZ = Infinity;
  let maxX = -Infinity; let maxY = -Infinity; let maxZ = -Infinity;
  let prev = null;
  for (const m of moves) {
    if (m.x < minX) minX = m.x; if (m.x > maxX) maxX = m.x;
    if (m.y < minY) minY = m.y; if (m.y > maxY) maxY = m.y;
    if (m.z < minZ) minZ = m.z; if (m.z > maxZ) maxZ = m.z;
    if (prev) {
      const d = Math.hypot(m.x - prev.x, m.y - prev.y, m.z - prev.z);
      if (m.type === 'rapid') { rapid += d; if (m.z > prev.z + 1e-9 && Math.hypot(m.x - prev.x, m.y - prev.y) < 1e-9) lifts++; }
      else if (m.type === 'plunge') plunge += d;
      else cut += d;
    }
    prev = m;
  }
  const minutes = (cut / tool.feedXY) + (plunge / tool.feedZ) + (rapid / rapidRate);
  return {
    moves: moves.length,
    rapidLength: rapid,
    lifts,
    cutLength: cut,
    plungeLength: plunge,
    minutes,
    bounds: moves.length ? { minX, minY, minZ, maxX, maxY, maxZ } : null,
  };
}

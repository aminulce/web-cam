/**
 * Incremental Delaunay triangulation (Lawson flips). Points 0..2 are the corners of a huge enclosing triangle;
 * real points are numbered from 3. Triangles are stored flat: V[3t..3t+2] are counter-clockwise vertex indices and
 * A[3t+i] is the triangle across the edge opposite vertex i (-1 outside).
 *
 * Callers should perturb points by a tiny amount so no four are exactly co-circular and no three exactly collinear.
 */
const orient = (ax, ay, bx, by, cx, cy) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);

export function createDelaunay(minX, minY, maxX, maxY) {
  const xs = []; const ys = []; const V = []; const A = [];
  const cx = (minX + maxX) / 2; const cy = (minY + maxY) / 2;
  const d = Math.max(maxX - minX, maxY - minY, 1e-6) * 25;
  xs.push(cx - d, cx + d, cx); ys.push(cy - d, cy - d, cy + d * 1.5); // counter-clockwise
  V.push(0, 1, 2); A.push(-1, -1, -1);
  let last = 0;

  const inCircle = (a, b, c, p) => {
    const adx = xs[a] - xs[p]; const ady = ys[a] - ys[p];
    const bdx = xs[b] - xs[p]; const bdy = ys[b] - ys[p];
    const cdx = xs[c] - xs[p]; const cdy = ys[c] - ys[p];
    return (adx * adx + ady * ady) * (bdx * cdy - cdx * bdy) - (bdx * bdx + bdy * bdy) * (adx * cdy - cdx * ady) + (cdx * cdx + cdy * cdy) * (adx * bdy - bdx * ady);
  };

  function locate(px, py) {
    let t = last;
    for (let guard = 0; guard < 4e6; guard++) {
      let moved = false;
      for (let k = 0; k < 3; k++) {
        const i = (k + guard) % 3;
        const a = V[3 * t + ((i + 1) % 3)]; const b = V[3 * t + ((i + 2) % 3)];
        if (orient(xs[a], ys[a], xs[b], ys[b], px, py) < 0) { const n = A[3 * t + i]; if (n < 0) return t; t = n; moved = true; break; }
      }
      if (!moved) return t;
    }
    return t;
  }

  const relink = (n, from, to) => { if (n < 0) return; for (let i = 0; i < 3; i++) if (A[3 * n + i] === from) { A[3 * n + i] = to; return; } };

  function legalize(stack) {
    while (stack.length) {
      const t = stack.pop();
      const a = V[3 * t]; const b = V[3 * t + 1]; const p = V[3 * t + 2];
      const u = A[3 * t + 2];
      if (u < 0) continue;
      let ia = -1; let ib = -1; let id = -1;
      for (let i = 0; i < 3; i++) { const v = V[3 * u + i]; if (v === a) ia = i; else if (v === b) ib = i; else id = i; }
      if (ia < 0 || ib < 0 || id < 0) continue;
      const dd = V[3 * u + id];
      if (inCircle(a, b, p, dd) <= 0) continue;
      const nA = A[3 * t]; const nB = A[3 * t + 1]; const mB = A[3 * u + ib]; const mA = A[3 * u + ia];
      // t' = (a, d, p), u' = (d, b, p)
      V[3 * t] = a; V[3 * t + 1] = dd; V[3 * t + 2] = p;
      A[3 * t] = u; A[3 * t + 1] = nB; A[3 * t + 2] = mB;
      V[3 * u] = dd; V[3 * u + 1] = b; V[3 * u + 2] = p;
      A[3 * u] = nA; A[3 * u + 1] = t; A[3 * u + 2] = mA;
      relink(nA, t, u); relink(mB, u, t);
      stack.push(t, u);
    }
  }

  return {
    xs, ys, V, A,
    get triCount() { return V.length / 3; },
    /** Insert a point; returns its index (the existing index if it coincides with a vertex). */
    insert(px, py) {
      const t = locate(px, py);
      for (let i = 0; i < 3; i++) { const v = V[3 * t + i]; if (Math.abs(xs[v] - px) < 1e-12 && Math.abs(ys[v] - py) < 1e-12) return v; }
      const p = xs.length; xs.push(px); ys.push(py);
      const v0 = V[3 * t]; const v1 = V[3 * t + 1]; const v2 = V[3 * t + 2];
      const n0 = A[3 * t]; const n1 = A[3 * t + 1]; const n2 = A[3 * t + 2];
      const t1 = V.length / 3; const t2 = t1 + 1;
      V[3 * t] = v0; V[3 * t + 1] = v1; V[3 * t + 2] = p; A[3 * t] = t1; A[3 * t + 1] = t2; A[3 * t + 2] = n2;
      V.push(v1, v2, p); A.push(t2, t, n0);
      V.push(v2, v0, p); A.push(t, t1, n1);
      relink(n0, t, t1); relink(n1, t, t2);
      last = t;
      legalize([t, t1, t2]);
      return p;
    },
  };
}

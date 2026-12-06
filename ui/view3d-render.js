/**
 * The two renderers of the 3D view. Both take the same scene (typed arrays from design/mesh-view.js) and camera:
 *   createWebGLRenderer(canvas) -> renderer | null   (null when WebGL or 32-bit indices are unavailable)
 *   createSoftwareRenderer(canvas)                   (2D canvas, painter's algorithm on a coarse mesh; always works)
 * renderer = { name, maxSide, setScene(scene), render(cam, w, h, radius, colors), dispose() }
 * scene = { surfaces:[{positions,normals,height,indices,triangleCount}], stockEdges, stockTop|null, shapes, rapid, feed, contour }
 */
import { viewProj, project, eyeOf } from '../design/camera3d.js';

const LIGHT = (() => { const v = [-0.45, -0.55, 0.7]; const l = Math.hypot(...v); return v.map((x) => x / l); })();
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

const VS_LIT = 'attribute vec3 aPos;attribute vec3 aNor;attribute float aH;uniform mat4 uMVP;varying vec3 vN;varying float vH;varying vec3 vP;void main(){vN=aNor;vH=aH;vP=aPos;gl_Position=uMVP*vec4(aPos,1.0);}';
// Lit surface: key + fill + hemisphere light, a soft specular, depth-darkened pockets (cheap ambient occlusion from the height)
// and a faint stretched grain so wood reads as wood. uTint (when uTintMix > 0) replaces the material colour, used for the tool.
const FS_LIT = [
  'precision highp float;varying vec3 vN;varying float vH;varying vec3 vP;',
  'uniform vec3 uL;uniform vec3 uLo;uniform vec3 uHi;uniform vec3 uEye;uniform vec3 uTint;uniform float uTintMix;',
  'float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}',
  'float vnoise(vec2 p){vec2 i=floor(p);vec2 f=fract(p);f=f*f*(3.0-2.0*f);return mix(mix(hash(i),hash(i+vec2(1.0,0.0)),f.x),mix(hash(i+vec2(0.0,1.0)),hash(i+vec2(1.0,1.0)),f.x),f.y);}',
  'void main(){',
  ' vec3 n=normalize(vN);if(!gl_FrontFacing)n=-n;',
  ' vec3 base=mix(uLo,uHi,vH);',
  ' float grain=vnoise(vec2(vP.x*0.05,vP.y*1.1))*0.6+vnoise(vec2(vP.x*0.2,vP.y*5.0))*0.4;',
  ' float wall=1.0-smoothstep(0.35,0.75,abs(n.z));',
  ' base*=(1.0+(grain-0.5)*0.12*(1.0-uTintMix))*(1.0-0.10*wall*(1.0-uTintMix));',
  ' base=mix(base,uTint,uTintMix);',
  ' float key=max(dot(n,uL),0.0);',
  ' float fill=max(dot(n,normalize(vec3(0.7,0.5,0.25))),0.0)*0.22;',
  ' float hemi=0.30+0.22*n.z;',
  ' float ao=mix(1.0,mix(0.60,1.0,smoothstep(0.0,0.6,vH)),1.0-uTintMix);',
  ' vec3 v=normalize(uEye-vP);vec3 h=normalize(uL+v);',
  ' float spec=pow(max(dot(n,h),0.0),mix(36.0,90.0,uTintMix))*mix(0.10,0.55,uTintMix);',
  ' vec3 col=base*(hemi+0.78*key+fill)*ao+vec3(spec);',
  ' gl_FragColor=vec4(col,1.0);}',
].join('');
const VS_LINE = 'attribute vec3 aPos;uniform mat4 uMVP;void main(){gl_Position=uMVP*vec4(aPos,1.0);}';
const FS_LINE = 'precision mediump float;uniform vec4 uColor;void main(){gl_FragColor=uColor;}';

export function createWebGLRenderer(canvas) {
  let gl = null;
  try { gl = canvas.getContext('webgl', { antialias: true, alpha: false, preserveDrawingBuffer: true }) || canvas.getContext('experimental-webgl'); } catch { gl = null; }
  if (!gl || !gl.getExtension('OES_element_index_uint')) return null;
  const shader = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'shader error'); return s; };
  const program = (vs, fs) => { const p = gl.createProgram(); gl.attachShader(p, shader(gl.VERTEX_SHADER, vs)); gl.attachShader(p, shader(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || 'link error'); return p; };
  let lit; let line;
  try { lit = program(VS_LIT, FS_LIT); line = program(VS_LINE, FS_LINE); } catch { return null; }
  const loc = { lit: { pos: gl.getAttribLocation(lit, 'aPos'), nor: gl.getAttribLocation(lit, 'aNor'), h: gl.getAttribLocation(lit, 'aH'), mvp: gl.getUniformLocation(lit, 'uMVP'), l: gl.getUniformLocation(lit, 'uL'), lo: gl.getUniformLocation(lit, 'uLo'), hi: gl.getUniformLocation(lit, 'uHi'), eye: gl.getUniformLocation(lit, 'uEye'), tint: gl.getUniformLocation(lit, 'uTint'), tintMix: gl.getUniformLocation(lit, 'uTintMix') }, line: { pos: gl.getAttribLocation(line, 'aPos'), mvp: gl.getUniformLocation(line, 'uMVP'), color: gl.getUniformLocation(line, 'uColor') } };
  let buffers = []; let draws = null; let lost = false;
  const buf = (target, data) => { const b = gl.createBuffer(); gl.bindBuffer(target, b); gl.bufferData(target, data, gl.STATIC_DRAW); buffers.push(b); return b; };
  const free = () => { for (const b of buffers) gl.deleteBuffer(b); buffers = []; };
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); lost = true; });
  const r = {
    name: 'WebGL', maxSide: 700, get lost() { return lost; },
    setScene(scene) {
      free();
      draws = {
        surfaces: scene.surfaces.map((s) => ({ pos: buf(gl.ARRAY_BUFFER, s.positions), nor: buf(gl.ARRAY_BUFFER, s.normals), h: buf(gl.ARRAY_BUFFER, s.height), idx: buf(gl.ELEMENT_ARRAY_BUFFER, s.indices), count: s.indices.length, tint: s.tint || null })),
        lines: ['stockEdges', 'shapes', 'rapid', 'feed', 'contour', 'stockTop'].reduce((o, k) => { const a = scene[k]; o[k] = a && a.length ? { b: buf(gl.ARRAY_BUFFER, a), n: a.length / 3 } : null; return o; }, {}),
      };
    },
    render(cam, w, h, radius, colors) {
      if (lost || !draws) return;
      gl.viewport(0, 0, w, h); const bg = colors.bg; gl.clearColor(bg[0], bg[1], bg[2], 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); const m = Float32Array.from(viewProj(cam, w / h, radius));
      if (draws.lines.stockTop) { gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(2, 2); drawLines(m, draws.lines.stockTop, colors.stockTop, gl.TRIANGLES); }
      gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1.5, 1.5);
      gl.useProgram(lit); gl.uniformMatrix4fv(loc.lit.mvp, false, m); gl.uniform3fv(loc.lit.l, LIGHT); gl.uniform3fv(loc.lit.lo, colors.lo); gl.uniform3fv(loc.lit.hi, colors.hi); gl.uniform3fv(loc.lit.eye, eyeOf(cam));
      for (const s of draws.surfaces) {
        gl.uniform1f(loc.lit.tintMix, s.tint ? 1 : 0); gl.uniform3fv(loc.lit.tint, s.tint || [0.7, 0.7, 0.7]);
        for (const [b, l, n] of [[s.pos, loc.lit.pos, 3], [s.nor, loc.lit.nor, 3], [s.h, loc.lit.h, 1]]) { gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, n, gl.FLOAT, false, 0, 0); }
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, s.idx); gl.drawElements(gl.TRIANGLES, s.count, gl.UNSIGNED_INT, 0);
      }
      gl.disable(gl.POLYGON_OFFSET_FILL); gl.disableVertexAttribArray(loc.lit.nor); gl.disableVertexAttribArray(loc.lit.h);
      gl.useProgram(line);
      for (const [k, c] of [['stockEdges', colors.stock], ['shapes', colors.shape], ['rapid', colors.rapid], ['feed', colors.feed], ['contour', colors.contour]]) if (draws.lines[k]) drawLines(m, draws.lines[k], c, gl.LINES);
    },
    dispose() { free(); const e = gl.getExtension('WEBGL_lose_context'); if (e) e.loseContext(); draws = null; },
  };
  function drawLines(m, d, color, mode) {
    gl.useProgram(line); gl.uniformMatrix4fv(loc.line.mvp, false, m); gl.uniform4fv(loc.line.color, color);
    gl.bindBuffer(gl.ARRAY_BUFFER, d.b); gl.enableVertexAttribArray(loc.line.pos); gl.vertexAttribPointer(loc.line.pos, 3, gl.FLOAT, false, 0, 0); gl.drawArrays(mode, 0, d.n);
  }
  return r;
}

export function createSoftwareRenderer(canvas) {
  const g = canvas.getContext('2d'); let scene = null;
  const rgb = (c, l = 1) => `rgb(${Math.round(Math.min(255, c[0] * l * 255))},${Math.round(Math.min(255, c[1] * l * 255))},${Math.round(Math.min(255, c[2] * l * 255))})`;
  const rgba = (c) => `rgba(${Math.round(c[0] * 255)},${Math.round(c[1] * 255)},${Math.round(c[2] * 255)},${c[3]})`;
  return {
    name: 'Software', maxSide: 70,
    setScene(s) { scene = s; },
    render(cam, w, h, radius, colors) {
      g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = rgb(colors.bg); g.fillRect(0, 0, w, h); if (!scene) return;
      const P = (x, y, z) => project(cam, [x, y, z], w, h, radius);
      const px = Math.max(1, w / 800);
      if (scene.stockTop && scene.stockTop.length) { const t = scene.stockTop; g.fillStyle = rgba(colors.stockTop); for (let i = 0; i < t.length; i += 9) { const a = P(t[i], t[i + 1], t[i + 2]); const b = P(t[i + 3], t[i + 4], t[i + 5]); const c = P(t[i + 6], t[i + 7], t[i + 8]); if (a.visible && b.visible && c.visible) { g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.lineTo(c.x, c.y); g.closePath(); g.fill(); } } }
      for (const s of scene.surfaces) {
        const n = s.vertexCount; const sx = new Float32Array(n); const sy = new Float32Array(n); const sd = new Float32Array(n); const ok = new Uint8Array(n);
        for (let i = 0; i < n; i++) { const p = P(s.positions[i * 3], s.positions[i * 3 + 1], s.positions[i * 3 + 2]); sx[i] = p.x; sy[i] = p.y; sd[i] = p.depth; ok[i] = p.visible ? 1 : 0; }
        const T = s.triangleCount; const order = new Uint32Array(T); const key = new Float32Array(T); for (let t = 0; t < T; t++) { order[t] = t; key[t] = sd[s.indices[t * 3]] + sd[s.indices[t * 3 + 1]] + sd[s.indices[t * 3 + 2]]; }
        order.sort((a, b) => key[b] - key[a]);
        for (let q = 0; q < T; q++) {
          const t = order[q]; const a = s.indices[t * 3]; const b = s.indices[t * 3 + 1]; const c = s.indices[t * 3 + 2]; if (!(ok[a] && ok[b] && ok[c])) continue;
          const nx = s.normals[a * 3]; const ny = s.normals[a * 3 + 1]; const nz = s.normals[a * 3 + 2]; const d = Math.max(nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2], 0);
          const col = rgb(s.tint || mix(colors.lo, colors.hi, (s.height[a] + s.height[b] + s.height[c]) / 3), 0.32 + 0.68 * d);
          g.fillStyle = col; g.strokeStyle = col; g.lineWidth = 0.6 * px; g.beginPath(); g.moveTo(sx[a], sy[a]); g.lineTo(sx[b], sy[b]); g.lineTo(sx[c], sy[c]); g.closePath(); g.fill(); g.stroke();
        }
      }
      for (const [k, c] of [['stockEdges', colors.stock], ['shapes', colors.shape], ['rapid', colors.rapid], ['feed', colors.feed], ['contour', colors.contour]]) {
        const a = scene[k]; if (!a || !a.length) continue; g.strokeStyle = rgba(c); g.lineWidth = (k === 'rapid' ? 0.8 : 1.4) * px; g.beginPath();
        for (let i = 0; i < a.length; i += 6) { const p = P(a[i], a[i + 1], a[i + 2]); const q = P(a[i + 3], a[i + 4], a[i + 5]); if (p.visible && q.visible) { g.moveTo(p.x, p.y); g.lineTo(q.x, q.y); } }
        g.stroke();
      }
    },
    dispose() { scene = null; },
  };
}

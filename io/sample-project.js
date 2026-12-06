/**
 * A sample project that uses all four main operations: drilling, V-carve, pocket (with an island) and an outside profile with tabs.
 * Built through the normal store actions so it goes through the same validation as anything the user does.
 */
import { createStore } from '../state/store.js';

const rect = (x, y, w, h) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
const circle = (cx, cy, r, n = 48) => Array.from({ length: n }, (_, i) => ({ x: cx + r * Math.cos((2 * Math.PI * i) / n), y: cy + r * Math.sin((2 * Math.PI * i) / n) }));

export function buildSampleProject() {
  const store = createStore();
  const d = (a) => store.dispatch(a);
  d({ type: 'project/rename', name: 'Sample: plaque' });
  d({ type: 'job/update', patch: { material: { width: 150, height: 100, thickness: 12 }, safeZ: 10 } });
  const add = (name, rings) => { d({ type: 'shapes/add', shape: { name, rings } }); return store.getState().shapes.at(-1).id; };
  const holes = [[8, 8], [142, 8], [8, 92], [142, 92]].map(([x, y], i) => add(`Hole ${i + 1}`, [circle(x, y, 1.5, 24)]));
  const ring = add('Ring', [circle(110, 50, 20), circle(110, 50, 14)]);
  const barA = add('Bar A', [rect(110 - 12, 50 - 1.5, 24, 3)]);
  const barB = add('Bar B', [rect(110 - 1.5, 50 - 12, 3, 24)]);
  const pocket = add('Pocket', [rect(15, 20, 60, 50), circle(45, 45, 8)]);
  const outline = add('Outline', [rect(4, 4, 142, 92)]);
  const tool = (t) => { d({ type: 'tools/add', tool: t }); return store.getState().tools.at(-1).id; };
  const drill = tool({ name: '3 mm drill', type: 'drill', diameter: 3, angle: 118, stepdown: 4, feedXY: 600, feedZ: 150, rpm: 9000 });
  const vbit = tool({ name: '90 deg V-bit', type: 'vbit', diameter: 12.7, angle: 90, tip: 0, stepdown: 1.5, feedXY: 1200, feedZ: 400, rpm: 18000 });
  const mill = tool({ name: '6 mm end mill', type: 'endmill', diameter: 6, stepdown: 3, stepover: 0.4, feedXY: 1500, feedZ: 500, rpm: 18000 });
  const op = (type, shapeIds, toolId, params = {}, name) => d({ type: 'ops/add', op: { type, shapeIds, toolId, params, ...(name ? { name } : {}) } });
  op('drill', holes, drill, { depth: 12.5, stepdown: 4 }, 'Drill corner holes');
  op('vcarve', [ring, barA, barB], vbit, { depth: 6, tolerance: 0.05 }, 'V-carve ring and cross');
  op('pocket', [pocket], mill, { depth: 4, stepdown: 2, strategy: 'raster', rasterAngle: 0, entry: 'ramp' }, 'Pocket with island');
  op('profile', [outline], mill, { depth: 12.5, stepdown: 4, side: 'outside', tabs: true, tabCount: 4, tabWidth: 8, tabHeight: 2, leadIn: 'arc', leadOut: 'arc', entry: 'plunge' }, 'Cut out with tabs');
  return store.getState();
}

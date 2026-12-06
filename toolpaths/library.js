/**
 * Built-in tool templates (no ids) and helpers for the user's tool library.
 * A template is a tool without its id; the library stores templates together with the units they were written in.
 */
import { sanitizeTool, validateTool, defaultTool } from './tool.js';
import { convertTool } from './params.js';

const base = (units) => defaultTool(units);
const mk = (units, over) => ({ ...base(units), ...over });

/** The tools offered the first time the library is opened. */
export function builtinLibrary() {
  const mm = (over) => ({ units: 'mm', tool: mk('mm', over) });
  const inch = (over) => ({ units: 'in', tool: mk('in', over) });
  return [
    mm({ name: '3 mm flat end mill', type: 'endmill', diameter: 3, stepdown: 1.2, stepover: 0.4, feedXY: 1200, feedZ: 400, rpm: 18000 }),
    mm({ name: '6 mm flat end mill', type: 'endmill', diameter: 6, stepdown: 2.5, stepover: 0.4, feedXY: 1500, feedZ: 500, rpm: 18000 }),
    mm({ name: '3 mm ball nose', type: 'ballnose', diameter: 3, stepdown: 1, stepover: 0.15, feedXY: 1000, feedZ: 350, rpm: 18000 }),
    mm({ name: '6 mm ball nose', type: 'ballnose', diameter: 6, stepdown: 2, stepover: 0.15, feedXY: 1300, feedZ: 450, rpm: 18000 }),
    mm({ name: '60° V-bit', type: 'vbit', diameter: 6.35, angle: 60, tip: 0, stepdown: 1, stepover: 0.3, feedXY: 1000, feedZ: 350, rpm: 18000 }),
    mm({ name: '90° V-bit', type: 'vbit', diameter: 12.7, angle: 90, tip: 0, stepdown: 1.5, stepover: 0.3, feedXY: 1200, feedZ: 400, rpm: 18000 }),
    mm({ name: '3 mm drill', type: 'drill', diameter: 3, flutes: 2, angle: 118, stepdown: 3, stepover: 0.4, feedXY: 600, feedZ: 150, rpm: 9000 }),
    inch({ name: '1/8" flat end mill', type: 'endmill', diameter: 0.125, stepdown: 0.05, feedXY: 50, feedZ: 16, rpm: 18000 }),
    inch({ name: '1/4" flat end mill', type: 'endmill', diameter: 0.25, stepdown: 0.1, feedXY: 60, feedZ: 20, rpm: 18000 }),
    inch({ name: '60° V-bit', type: 'vbit', diameter: 0.25, angle: 60, tip: 0, stepdown: 0.04, stepover: 0.3, feedXY: 40, feedZ: 14, rpm: 18000 }),
    inch({ name: '1/8" drill', type: 'drill', diameter: 0.125, flutes: 2, angle: 118, stepdown: 0.125, feedXY: 24, feedZ: 6, rpm: 9000 }),
  ];
}

/** A library entry as a template in the requested units, or null when it is not a valid tool there. */
export function templateIn(entry, units) {
  if (!entry || (entry.units !== 'mm' && entry.units !== 'in') || !entry.tool) return null;
  const { id, ...rest } = entry.tool;
  let t = rest;
  try {
    if (entry.units !== units) t = convertTool(rest, entry.units, units);
    if (validateTool(t, units, { requireId: false }).length) return null;
    const { id: dropped, ...clean } = sanitizeTool({ ...t, id: 'x' }, units);
    void dropped;
    return clean;
  } catch { return null; }
}

/**
 * How the operations chosen for posting are split into G-code files. Pure.
 *   combined   one file with every chosen operation (tool changes between different tools)
 *   operation  one file per operation
 *   tool       one file per tool, its operations in posting order (no tool change inside a file)
 */
export const SPLITS = Object.freeze(['combined', 'operation', 'tool']);

/** Operations grouped by tool, in order of first use: [{tool, ops: [{op, n}]}]; n is the number shown for it (default: position). */
export function toolGroups(ops, tools, numberOf = (op, i) => i + 1) {
  const groups = new Map();
  ops.forEach((op, i) => {
    let g = groups.get(op.toolId);
    if (!g) { g = { tool: tools.find((t) => t.id === op.toolId) || null, toolId: op.toolId, ops: [] }; groups.set(op.toolId, g); }
    g.ops.push({ op, n: numberOf(op, i) });
  });
  return [...groups.values()];
}

/** A sentence about whether the operations share one tool; null when there is nothing chosen. */
export function toolCheck(ops, tools, numberOf) {
  if (!ops.length) return null;
  const g = toolGroups(ops, tools, numberOf);
  const name = (x) => (x.tool ? x.tool.name : `missing tool ${x.toolId}`);
  if (g.length === 1) return { same: true, groups: g, text: ops.length === 1 ? `Uses ${name(g[0])}.` : `All ${ops.length} operations use the same tool: ${name(g[0])}.` };
  const list = g.map((x) => `${name(x)} (${x.ops.map((o) => o.n).join(', ')})`).join('; ');
  return { same: false, groups: g, text: `These operations use ${g.length} different tools: ${list}. A combined file stops for a tool change between them.` };
}

/** The files to write: [{label, ops}] for the chosen split. */
export function splitJobs(ops, tools, split) {
  if (split === 'operation') return ops.map((op, i) => ({ label: `${String(i + 1).padStart(2, '0')} ${op.name}`, ops: [op] }));
  if (split === 'tool') return toolGroups(ops, tools).map((g, i) => ({ label: `${String(i + 1).padStart(2, '0')} ${g.tool ? g.tool.name : g.toolId}`, ops: g.ops.map((o) => o.op) }));
  return [{ label: '', ops: ops.slice() }];
}

/**
 * A posting order with the least travel and tool changes, that still cuts in a safe order:
 *   - an operation that needs another (finishing after its roughing, a V-carve after its clearing) comes after it;
 *   - cut-through operations (`last(op)`, e.g. a profile that frees the part) come after everything else;
 *   - otherwise stay with the current tool, and take the operation that starts nearest where the last one ended
 *     (`ends(op)` = {start:{x,y}, end:{x,y}} or null when not known; unknown keeps the given order).
 * Returns the new order (the same operation objects).
 */
export function leastTravelOrder(ops, { prereq = () => null, last = () => false, ends = () => null } = {}) {
  const left = ops.slice(); const out = []; let tool = null; let at = null;
  const ids = new Set(ops.map((o) => o.id));
  while (left.length) {
    const placed = new Set(out.map((o) => o.id));
    const ready = left.filter((o) => { const p = prereq(o); return !p || placed.has(p) || !ids.has(p); });
    const pool0 = ready.length ? ready : left;
    const early = pool0.filter((o) => !last(o)); const pool = early.length ? early : pool0;
    const same = pool.filter((o) => o.toolId === tool);
    const cands = same.length ? same : pool;
    let pick = cands[0];
    if (at) {
      let bd = Infinity;
      for (const o of cands) { const e = ends(o); const d = e ? Math.hypot(e.start.x - at.x, e.start.y - at.y) : Infinity; if (d < bd) { bd = d; pick = o; } }
    }
    left.splice(left.indexOf(pick), 1); out.push(pick);
    tool = pick.toolId; const e = ends(pick); at = e ? e.end : at;
  }
  return out;
}

/** How many times the tool changes along `ops`. */
export const toolChanges = (ops) => ops.reduce((n, o, i) => n + (i > 0 && o.toolId !== ops[i - 1].toolId ? 1 : 0), 0);

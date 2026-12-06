/**
 * The user's tool library, kept in localStorage (key `cam.toolLibrary.v1`).
 * Entries are `{ units, tool }` where tool has no id. The first read returns the built-in set; it is written back
 * on the first change. Corrupt data is ignored (the built-in set is used) and never thrown.
 */
import { builtinLibrary, templateIn } from '../toolpaths/library.js';
import { validateTool, sanitizeTool } from '../toolpaths/tool.js';

export const LIBRARY_KEY = 'cam.toolLibrary.v1';
export const MAX_LIBRARY = 500;

function clean(entry) {
  if (!entry || typeof entry !== 'object' || (entry.units !== 'mm' && entry.units !== 'in') || !entry.tool || typeof entry.tool !== 'object') return null;
  const { id, ...rest } = entry.tool;
  void id;
  if (validateTool(rest, entry.units, { requireId: false }).length) return null;
  const { id: gone, ...tool } = sanitizeTool({ ...rest, id: 'x' }, entry.units);
  void gone;
  return { units: entry.units, tool };
}

export function createToolLibrary(storage) {
  const read = () => {
    let raw = null;
    try { raw = storage ? storage.getItem(LIBRARY_KEY) : null; } catch { raw = null; }
    if (raw == null) return { entries: builtinLibrary().map(clean).filter(Boolean), stored: false };
    try {
      const data = JSON.parse(raw);
      if (!data || data.version !== 1 || !Array.isArray(data.tools)) throw new Error('bad shape');
      return { entries: data.tools.slice(0, MAX_LIBRARY).map(clean).filter(Boolean), stored: true };
    } catch {
      return { entries: builtinLibrary().map(clean).filter(Boolean), stored: false, damaged: true };
    }
  };
  const write = (entries) => {
    try { storage.setItem(LIBRARY_KEY, JSON.stringify({ version: 1, tools: entries })); return { ok: true }; } catch (err) { return { ok: false, error: `Could not save the tool library: ${err && err.message ? err.message : err}` }; }
  };
  return {
    /** Library tools as templates in `units` (entries that cannot be converted are left out), each with its index. */
    list(units) { return read().entries.map((e, index) => ({ index, name: e.tool.name, template: templateIn(e, units) })).filter((x) => x.template); },
    /** Save a project tool (or any tool object) to the library. A tool with the same name and units is replaced. */
    save(tool, units) {
      const entry = clean({ units, tool });
      if (!entry) return { ok: false, error: 'That tool is not valid and was not saved.' };
      const { entries } = read();
      const i = entries.findIndex((e) => e.units === units && e.tool.name === entry.tool.name);
      if (i >= 0) entries[i] = entry; else if (entries.length >= MAX_LIBRARY) return { ok: false, error: `The library is full (${MAX_LIBRARY} tools).` }; else entries.push(entry);
      const w = write(entries);
      return w.ok ? { ok: true, replaced: i >= 0 } : w;
    },
    remove(index) {
      const { entries } = read();
      if (!Number.isInteger(index) || index < 0 || index >= entries.length) return { ok: false, error: 'That library tool no longer exists.' };
      entries.splice(index, 1);
      return write(entries);
    },
    reset() { return write(builtinLibrary().map(clean).filter(Boolean)); },
    /** The whole library as JSON text (for backup / sharing). */
    exportText() { return JSON.stringify({ version: 1, tools: read().entries }, null, 2); },
    /** Merge tools from exported text. Returns {ok, added} or {ok:false, error}. */
    importText(text) {
      let data;
      try { data = JSON.parse(text); } catch { return { ok: false, error: 'That file is not valid JSON.' }; }
      if (!data || data.version !== 1 || !Array.isArray(data.tools)) return { ok: false, error: 'That file is not a tool library.' };
      const { entries } = read();
      let added = 0;
      for (const raw of data.tools) {
        const e = clean(raw);
        if (!e) continue;
        const i = entries.findIndex((x) => x.units === e.units && x.tool.name === e.tool.name);
        if (i >= 0) entries[i] = e; else if (entries.length < MAX_LIBRARY) { entries.push(e); added++; }
      }
      const w = write(entries);
      return w.ok ? { ok: true, added } : w;
    },
  };
}

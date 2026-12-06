/** G-code settings kept in localStorage (key cam.post.v1): chosen post, options and the user's template edits, per post. */
import { POSTS, POST_IDS, TEMPLATE_KEYS } from '../post/posts.js';

const KEY = 'cam.post.v1';
export const DEFAULTS = Object.freeze({ post: 'grbl', units: 'job', arcs: true, lineNumbers: false, returnHome: false, spindleWait: 2, decimals: null });

function clean(raw) {
  const o = { ...DEFAULTS, templates: {} }; if (!raw || typeof raw !== 'object') return o;
  if (POST_IDS.includes(raw.post)) o.post = raw.post;
  if (['job', 'mm', 'in'].includes(raw.units)) o.units = raw.units;
  for (const k of ['arcs', 'lineNumbers', 'returnHome']) if (typeof raw[k] === 'boolean') o[k] = raw[k];
  if (Number.isFinite(raw.spindleWait) && raw.spindleWait >= 0 && raw.spindleWait <= 60) o.spindleWait = raw.spindleWait;
  if (raw.decimals === null || (Number.isInteger(raw.decimals) && raw.decimals >= 0 && raw.decimals <= 6)) o.decimals = raw.decimals ?? null;
  if (raw.templates && typeof raw.templates === 'object') for (const id of POST_IDS) {
    const t = raw.templates[id]; if (!t || typeof t !== 'object') continue;
    for (const k of TEMPLATE_KEYS) if (typeof t[k] === 'string' && t[k].length < 20000 && t[k] !== POSTS[id].templates[k]) (o.templates[id] || (o.templates[id] = {}))[k] = t[k];
  }
  return o;
}

export function createPostSettings(storage) {
  let s; try { s = clean(storage ? JSON.parse(storage.getItem(KEY) || 'null') : null); } catch { s = clean(null); }
  const save = () => { try { if (storage) storage.setItem(KEY, JSON.stringify(s)); } catch { /* storage full or blocked: settings last for this session only */ } };
  return {
    get: () => s,
    set(patch) { s = clean({ ...s, ...patch, templates: s.templates }); save(); return s; },
    /** The templates to hand to the generator for a post: the user's edits over the built-in text. */
    templatesFor: (id) => ({ ...POSTS[id].templates, ...(s.templates[id] || {}) }),
    isEdited: (id, key) => Boolean(s.templates[id] && key in s.templates[id]),
    setTemplate(id, key, text) {
      if (!POSTS[id] || !TEMPLATE_KEYS.includes(key)) throw new Error('unknown template');
      const next = { ...s.templates, [id]: { ...(s.templates[id] || {}) } };
      if (text === POSTS[id].templates[key]) delete next[id][key]; else next[id][key] = String(text);
      if (!Object.keys(next[id]).length) delete next[id];
      s = clean({ ...s, templates: next }); save(); return s;
    },
    resetTemplate(id, key) { return this.setTemplate(id, key, POSTS[id].templates[key]); },
    resetAll() { s = clean(null); save(); return s; },
  };
}

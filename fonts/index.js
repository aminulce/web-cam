/** Fonts: the bundled ones and the user's own (added from .ttf / .otf / .woff files, kept in the browser), loading and caching. */
import { parseFont, FontError } from './ttf.js';
import { unwrapFont } from './woff.js';

/** Every font is OpenType/TrueType with glyf outlines under the SIL Open Font License (DejaVu: its own free licence); licences are in fonts/files/. Ids are stored in projects, so never rename one. */
export const FONTS = Object.freeze([
  { id: "DejaVu Sans", file: "DejaVuSans.ttf", group: "Sans" },
  { id: "DejaVu Sans Bold", file: "DejaVuSans-Bold.ttf", group: "Sans" },
  { id: "Instrument Sans", file: "InstrumentSans-Regular.ttf", group: "Sans" },
  { id: "Instrument Sans Bold", file: "InstrumentSans-Bold.ttf", group: "Sans" },
  { id: "Instrument Sans Italic", file: "InstrumentSans-Italic.ttf", group: "Sans" },
  { id: "Instrument Sans Bold Italic", file: "InstrumentSans-BoldItalic.ttf", group: "Sans" },
  { id: "Work Sans", file: "WorkSans-Regular.ttf", group: "Sans" },
  { id: "Work Sans Bold", file: "WorkSans-Bold.ttf", group: "Sans" },
  { id: "Work Sans Italic", file: "WorkSans-Italic.ttf", group: "Sans" },
  { id: "Outfit", file: "Outfit-Regular.ttf", group: "Sans" },
  { id: "Outfit Bold", file: "Outfit-Bold.ttf", group: "Sans" },
  { id: "Bricolage Grotesque", file: "BricolageGrotesque-Regular.ttf", group: "Sans" },
  { id: "Bricolage Grotesque Bold", file: "BricolageGrotesque-Bold.ttf", group: "Sans" },
  { id: "Big Shoulders", file: "BigShoulders-Regular.ttf", group: "Condensed and signage" },
  { id: "Big Shoulders Bold", file: "BigShoulders-Bold.ttf", group: "Condensed and signage" },
  { id: "Smooch Sans Medium", file: "SmoochSans-Medium.ttf", group: "Condensed and signage" },
  { id: "Arsenal SC", file: "ArsenalSC-Regular.ttf", group: "Condensed and signage" },
  { id: "DejaVu Serif", file: "DejaVuSerif.ttf", group: "Serif" },
  { id: "Lora", file: "Lora-Regular.ttf", group: "Serif" },
  { id: "Lora Bold", file: "Lora-Bold.ttf", group: "Serif" },
  { id: "Lora Italic", file: "Lora-Italic.ttf", group: "Serif" },
  { id: "Lora Bold Italic", file: "Lora-BoldItalic.ttf", group: "Serif" },
  { id: "Crimson Pro", file: "CrimsonPro-Regular.ttf", group: "Serif" },
  { id: "Crimson Pro Bold", file: "CrimsonPro-Bold.ttf", group: "Serif" },
  { id: "Crimson Pro Italic", file: "CrimsonPro-Italic.ttf", group: "Serif" },
  { id: "IBM Plex Serif", file: "IBMPlexSerif-Regular.ttf", group: "Serif" },
  { id: "IBM Plex Serif Bold", file: "IBMPlexSerif-Bold.ttf", group: "Serif" },
  { id: "IBM Plex Serif Italic", file: "IBMPlexSerif-Italic.ttf", group: "Serif" },
  { id: "IBM Plex Serif Bold Italic", file: "IBMPlexSerif-BoldItalic.ttf", group: "Serif" },
  { id: "Libre Baskerville", file: "LibreBaskerville-Regular.ttf", group: "Serif" },
  { id: "Young Serif", file: "YoungSerif-Regular.ttf", group: "Serif" },
  { id: "Gloock", file: "Gloock-Regular.ttf", group: "Serif" },
  { id: "DejaVu Sans Mono", file: "DejaVuSansMono.ttf", group: "Monospace" },
  { id: "JetBrains Mono", file: "JetBrainsMono-Regular.ttf", group: "Monospace" },
  { id: "JetBrains Mono Bold", file: "JetBrainsMono-Bold.ttf", group: "Monospace" },
  { id: "IBM Plex Mono", file: "IBMPlexMono-Regular.ttf", group: "Monospace" },
  { id: "IBM Plex Mono Bold", file: "IBMPlexMono-Bold.ttf", group: "Monospace" },
  { id: "Red Hat Mono", file: "RedHatMono-Regular.ttf", group: "Monospace" },
  { id: "Red Hat Mono Bold", file: "RedHatMono-Bold.ttf", group: "Monospace" },
  { id: "DM Mono", file: "DMMono-Regular.ttf", group: "Monospace" },
  { id: "Geist Mono", file: "GeistMono-Regular.ttf", group: "Monospace" },
  { id: "Geist Mono Bold", file: "GeistMono-Bold.ttf", group: "Monospace" },
  { id: "Erica One", file: "EricaOne-Regular.ttf", group: "Display" },
  { id: "Boldonse", file: "Boldonse-Regular.ttf", group: "Display" },
  { id: "Tektur", file: "Tektur-Regular.ttf", group: "Display" },
  { id: "Tektur Medium", file: "Tektur-Medium.ttf", group: "Display" },
  { id: "Jura Light", file: "Jura-Light.ttf", group: "Display" },
  { id: "Jura Medium", file: "Jura-Medium.ttf", group: "Display" },
  { id: "National Park", file: "NationalPark-Regular.ttf", group: "Display" },
  { id: "National Park Bold", file: "NationalPark-Bold.ttf", group: "Display" },
  { id: "Italiana", file: "Italiana-Regular.ttf", group: "Display" },
  { id: "Poiret One", file: "PoiretOne-Regular.ttf", group: "Display" },
  { id: "Nothing You Could Do", file: "NothingYouCouldDo-Regular.ttf", group: "Script and pixel" },
  { id: "Silkscreen", file: "Silkscreen-Regular.ttf", group: "Script and pixel" },
  { id: "Pixelify Sans Medium", file: "PixelifySans-Medium.ttf", group: "Script and pixel" },
]);
export const MY_FONTS = 'My fonts';
export const FONT_GROUPS = Object.freeze(["Sans", "Condensed and signage", "Serif", "Monospace", "Display", "Script and pixel"]);
export const DEFAULT_FONT = 'DejaVu Sans';

const cache = new Map();
let loader = async (file) => {
  const res = await fetch(new URL(`./files/${file}`, import.meta.url));
  if (!res.ok) throw new Error(`Could not load font ${file} (HTTP ${res.status})`);
  return res.arrayBuffer();
};

/** Replace how font bytes are fetched (tests read files from disk). */
export function setFontLoader(fn) {
  loader = fn;
  cache.clear();
}

/** Load (once) and parse a font by id: a bundled one or one the user added. */
export function loadFont(id) {
  const own = userFonts.get(id);
  if (own) { if (!cache.has(id)) cache.set(id, Promise.resolve(parseFont(own.bytes))); return cache.get(id); }
  const entry = FONTS.find((f) => f.id === id);
  if (!entry) return Promise.reject(new Error(`The font "${id}" is not on this computer. Add its file with "Add font…" to change this text (the text that is already there keeps its shape).`));
  if (!cache.has(id)) {
    cache.set(id, loader(entry.file).then(parseFont).catch((err) => { cache.delete(id); throw err; }));
  }
  return cache.get(id);
}

// user's own fonts
const userFonts = new Map(); // id -> {id, fileName, bytes: ArrayBuffer, added}
const DB = 'cam-user-fonts'; const STORE = 'fonts';
const MAX_FONT_BYTES = 30 * 1024 * 1024;
let storage = typeof indexedDB !== 'undefined' ? indexedDB : null;
/** Where added fonts are kept (tests pass null: memory only). */
export function setFontStorage(idb) { storage = idb; }
function db() {
  return new Promise((resolve, reject) => {
    if (!storage) { resolve(null); return; }
    let req; try { req = storage.open(DB, 1); } catch { resolve(null); return; }
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result); req.onerror = () => resolve(null); req.onblocked = () => reject(new Error('font storage is blocked'));
  });
}
async function tx(mode, fn) {
  const d = await db(); if (!d) return null;
  return new Promise((resolve, reject) => { const t = d.transaction(STORE, mode); const r = fn(t.objectStore(STORE)); t.oncomplete = () => { d.close(); resolve(r && r.result); }; t.onerror = () => { d.close(); reject(t.error); }; });
}

/** The fonts the user added, sorted by name: [{id, group, fileName}]. */
export function listUserFonts() { return [...userFonts.values()].sort((a, b) => a.id.localeCompare(b.id)).map((f) => ({ id: f.id, group: MY_FONTS, fileName: f.fileName })); }
export const isUserFont = (id) => userFonts.has(id);

/** Read the fonts kept from earlier visits. */
export async function initUserFonts() {
  try {
    const all = await tx('readonly', (st) => st.getAll());
    for (const f of all || []) if (f && typeof f.id === 'string' && f.bytes) userFonts.set(f.id, f);
  } catch { /* no storage: only this session */ }
  return listUserFonts();
}

/** A font id from its name: letters, digits, space, _ . - (what a project may store), not clashing with a bundled font. */
export function fontIdFor(font, fileName = '') {
  const raw = (font.name && (font.name.full || font.name.family)) || fileName.replace(/\.[^.]+$/, '') || 'My font';
  let id = raw.normalize('NFKD').replace(/[^A-Za-z0-9_ .-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 56) || 'My font';
  if (FONTS.some((f) => f.id === id)) id = `${id} (mine)`.slice(0, 64);
  return id;
}

/**
 * Add a font file (.ttf, .otf or .woff). Checks it can be read and has letters, keeps it for later visits.
 * @returns {Promise<{id, replaced: boolean, outlines: string}>}
 */
export async function addUserFont(buffer, fileName = '') {
  if (!(buffer instanceof ArrayBuffer)) throw new FontError('Not a font file.');
  if (buffer.byteLength > MAX_FONT_BYTES) throw new FontError('The font file is too large (over 30 MB).');
  const bytes = await unwrapFont(buffer);
  const font = parseFont(bytes);
  const a = font.glyphIndex(0x41) || font.glyphIndex(0x61) || font.glyphIndex(0x30);
  if (!a) throw new FontError('The font has no Latin letters or digits.');
  if (!font.subpaths(a, [1, 1, 0, 0]).length) throw new FontError('The font\'s letters have no outlines (a bitmap or colour font?).');
  const id = fontIdFor(font, fileName);
  const replaced = userFonts.has(id);
  const rec = { id, fileName: String(fileName).slice(0, 200), bytes, added: Date.now() };
  userFonts.set(id, rec); cache.delete(id);
  try { await tx('readwrite', (st) => st.put(rec)); } catch { /* kept for this session only */ }
  return { id, replaced, outlines: font.outlines };
}

/** Forget a font the user added. */
export async function removeUserFont(id) {
  if (!userFonts.delete(id)) return false;
  cache.delete(id);
  try { await tx('readwrite', (st) => st.delete(id)); } catch { /* nothing kept */ }
  return true;
}

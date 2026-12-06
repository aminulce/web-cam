/**
 * Dynamic input overlay: while a drawing tool is mid-gesture, shows its measurements (length/angle, width/height, radius...) in small
 * boxes next to the cursor. Typing a number (or an expression like 25.4*2) locks that value; Tab moves to the next box, Enter
 * commits, Esc cancels. The logic lives in the tools (`tool.dyn`, see ui/editor/helpers.js); this file is only the DOM.
 */
import { el } from './dom.js';
import { parseNumber, clean } from '../design/dyninput.js';

const START_KEY = /^[0-9.,\-+(]$/;

export function createDynamicInput({ host, canvas, getTool, getView, getUnits, requestDraw, say, signal }) {
  const box = el('div', { class: 'dyn-input', role: 'group', 'aria-label': 'Typed dimensions', hidden: true });
  host.append(box);
  let sig = ''; let inputs = new Map(); let lastTool = null;

  const fmt = (kind, v) => String(clean(v, kind === 'angle' ? 2 : getUnits() === 'in' ? 4 : 3));
  const dyn = () => { const t = getTool(); return t && t.dyn ? t.dyn : null; };

  function hide() { if (!box.hidden) box.hidden = true; if (sig) { box.replaceChildren(); inputs = new Map(); sig = ''; } }

  function build(fields) {
    box.replaceChildren(); inputs = new Map();
    for (const f of fields) {
      const unit = f.kind === 'angle' ? '°' : getUnits();
      const input = el('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', spellcheck: 'false', 'aria-label': `${f.label} (${f.kind === 'angle' ? 'degrees' : getUnits()})`, 'data-dyn': f.id });
      input.addEventListener('input', () => onInput(f, input), { signal });
      input.addEventListener('keydown', (e) => onKey(e, f, input), { signal });
      input.addEventListener('focus', () => input.select(), { signal });
      inputs.set(f.id, input);
      box.append(el('label', {}, el('span', { class: 'dyn-label', text: f.label }), input, el('span', { class: 'dyn-unit', text: unit })));
    }
  }

  function onInput(f, input) {
    const d = dyn(); if (!d) return;
    const txt = input.value.trim();
    if (txt === '') { d.lock(f.id, null); input.setAttribute('aria-invalid', 'false'); requestDraw(); return; }
    const v = parseNumber(txt);
    const ok = v !== null && d.lock(f.id, v);
    input.setAttribute('aria-invalid', ok ? 'false' : 'true');
    if (!ok && v !== null) say(f.kind === 'angle' ? 'Enter a number of degrees.' : 'Enter a length greater than zero.', true);
    requestDraw();
  }

  function leave() { canvas.focus({ preventScroll: true }); }

  function onKey(e, f, input) {
    const d = dyn();
    if (e.key === 'Enter') {
      e.preventDefault(); e.stopPropagation();
      if (!d) return;
      if (input.getAttribute('aria-invalid') === 'true') { say('Fix the highlighted value first.', true); return; }
      const ok = d.accept();
      if (ok) { for (const i of inputs.values()) { i.value = ''; i.setAttribute('aria-invalid', 'false'); } leave(); } else say('Nothing was drawn: check the values.', true);
      requestDraw(); return;
    }
    if (e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation(); const t = getTool(); if (t) t.cancel(); hide(); leave(); requestDraw(); return;
    }
    if (e.key === 'Tab') {
      const list = [...inputs.values()]; const i = list.indexOf(input); const n = list[(i + (e.shiftKey ? list.length - 1 : 1)) % list.length];
      if (list.length > 1) { e.preventDefault(); n.focus(); }
      else { e.preventDefault(); }
    }
  }

  /** Called after every canvas draw: show/hide, fill live values, follow the cursor. */
  function update() {
    const d = dyn(); const t = getTool();
    if (t !== lastTool) { lastTool = t; hide(); }
    const fields = d ? d.fields() : null;
    if (!fields) { hide(); return; }
    const key = `${getUnits()}|${fields.map((f) => f.id).join(',')}`;
    if (key !== sig) { build(fields); sig = key; }
    box.hidden = false;
    for (const f of fields) {
      const input = inputs.get(f.id); if (!input) continue;
      if (document.activeElement === input || f.locked) continue; // never overwrite what the user is typing or has typed
      input.value = fmt(f.kind, f.value);
      input.classList.toggle('live', true);
    }
    for (const f of fields) { const input = inputs.get(f.id); if (input) input.classList.toggle('live', !f.locked); }
    const a = d.anchor();
    if (a) {
      const [sx, sy] = getView().toScreen(a.cur.x, a.cur.y);
      const w = box.offsetWidth || 160; const h = box.offsetHeight || 30; const cw = canvas.clientWidth; const ch = canvas.clientHeight;
      const x = Math.max(4, Math.min(cw - w - 4, sx + 18)); const y = Math.max(4, Math.min(ch - h - 4, sy + 18));
      box.style.left = `${canvas.offsetLeft + x}px`; box.style.top = `${canvas.offsetTop + y}px`;
    }
  }

  /** Keyboard entry point from the global handler: a digit while drawing starts typing in the first box. Returns true when handled. */
  function handleKey(e) {
    if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1 || !START_KEY.test(e.key)) return false;
    const d = dyn(); if (!d || !d.fields()) return false;
    const first = inputs.get([...inputs.keys()][0]); if (!first || box.hidden) return false;
    first.focus(); first.value = e.key === ',' ? '0.' : e.key; first.setSelectionRange(first.value.length, first.value.length);
    onInput(d.fields()[0], first); return true;
  }

  return { update, handleKey, hide, destroy() { box.remove(); } };
}

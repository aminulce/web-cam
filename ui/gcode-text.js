/** A window with the G-code text: line numbers, search, copy and download. */
import { el } from './dom.js';
import { downloadText } from '../io/file-dialog.js';

const MAX_SHOWN = 200000; // lines drawn at once; longer programs are shown in pages

export function openGcodeText({ title = 'G-code', text, fileName = 'program.nc', note = '', onClose = () => {} }) {
  const lines = text.split('\n'); if (lines.length && lines[lines.length - 1] === '') lines.pop();
  const pages = Math.max(1, Math.ceil(lines.length / MAX_SHOWN)); let page = 0;
  const pre = el('pre', { class: 'gcode-text', 'data-role': 'gcode-text', tabindex: '0' });
  const width = String(lines.length).length;
  const render = () => {
    const from = page * MAX_SHOWN; const part = lines.slice(from, from + MAX_SHOWN);
    pre.textContent = part.map((t, i) => `${String(from + i + 1).padStart(width)}  ${t}`).join('\n');
    pager.textContent = pages > 1 ? `Lines ${from + 1}–${from + part.length} of ${lines.length}` : '';
    prev.disabled = page === 0; next.disabled = page >= pages - 1;
    prev.hidden = next.hidden = pages === 1;
  };
  const pager = el('span', { class: 'hint' });
  const prev = el('button', { type: 'button', text: '◀', 'aria-label': 'Previous lines' }); const next = el('button', { type: 'button', text: '▶', 'aria-label': 'Next lines' });
  prev.addEventListener('click', () => { page--; render(); }); next.addEventListener('click', () => { page++; render(); });
  const find = el('input', { type: 'search', placeholder: 'Find (e.g. M6, T2, Z-3)', 'aria-label': 'Find in the G-code', 'data-role': 'gcode-find', style: 'width:14rem' });
  const found = el('span', { class: 'hint', 'data-role': 'gcode-found' });
  let hits = []; let hit = -1;
  const go = () => {
    const q = find.value.trim().toUpperCase(); if (!q) { found.textContent = ''; hits = []; return; }
    if (!hits.q || hits.q !== q) { hits = []; lines.forEach((t, i) => { if (t.toUpperCase().includes(q)) hits.push(i); }); hits.q = q; hit = -1; }
    if (!hits.length) { found.textContent = 'not found'; return; }
    hit = (hit + 1) % hits.length; const ln = hits[hit];
    const pg = Math.floor(ln / MAX_SHOWN); if (pg !== page) { page = pg; render(); }
    found.textContent = `${hit + 1} of ${hits.length} (line ${ln + 1})`;
    const lineH = pre.scrollHeight / Math.max(1, Math.min(MAX_SHOWN, lines.length - page * MAX_SHOWN));
    pre.scrollTop = Math.max(0, (ln - page * MAX_SHOWN) * lineH - pre.clientHeight / 3);
  };
  find.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
  const copy = el('button', { type: 'button', text: 'Copy all', 'data-action': 'gcode-copy' });
  const msg = el('span', { class: 'hint', role: 'status' });
  copy.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(text); msg.textContent = 'Copied.'; }
    catch { const r = document.createRange(); r.selectNodeContents(pre); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); msg.textContent = 'Selected: press Ctrl+C to copy.'; }
  });
  const save = el('button', { type: 'button', text: `Download ${fileName}`, 'data-action': 'gcode-save-text' });
  save.addEventListener('click', () => { downloadText(fileName, text, 'text/plain'); msg.textContent = `Saved ${fileName}.`; });
  const dlg = el('dialog', { class: 'io-dialog gcode-dialog', 'data-role': 'gcode-text-dialog', 'aria-label': title });
  const close = () => { dlg.close(); dlg.remove(); onClose(); };
  const closeBtn = el('button', { type: 'button', text: 'Close', 'data-action': 'gcode-text-close' });
  closeBtn.addEventListener('click', close);
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  dlg.append(
    el('div', { class: 'row' }, el('h2', { text: title }), el('span', { class: 'hint', text: ` ${lines.length} lines` })),
    note ? el('p', { class: 'hint', text: note }) : '',
    el('div', { class: 'row' }, find, found, prev, pager, next),
    pre,
    el('div', { class: 'btn-row' }, copy, save, closeBtn, msg));
  render();
  document.body.append(dlg); dlg.showModal();
  return { close, dialog: dlg };
}

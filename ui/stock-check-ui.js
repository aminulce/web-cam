/**
 * The stock check window: runs the "what's left" check on the calculated toolpaths, colours the result over the drawing
 * (red: material left over, violet: cut too deep) and lists the spots; clicking one zooms to it.
 */
import { el } from './dom.js';
import { checkStock, overlayPixels } from '../sim/stock-check.js';

let overlay = null; // {image, minX, minY, maxX, maxY}
/** For the drawing canvas. */
export const stockOverlays = () => (overlay ? [overlay] : []);

let openDlg = null;
export function closeStockCheck() { if (openDlg) openDlg(); }

/**
 * @param {{state, jobs, zoomTo(bounds), redraw(), say}} o  jobs: [{op, tool, moves}] in cutting order
 */
export function openStockCheck({ state, jobs, zoomTo, redraw, say }) {
  closeStockCheck();
  const res = checkStock(state, jobs);
  const f = res.field; const u = state.job.units; const d = (v) => `${(+v).toFixed(u === 'in' ? 3 : 2)} ${u}`;
  const cv = document.createElement('canvas'); cv.width = f.cols; cv.height = f.rows;
  const g = cv.getContext('2d'); const img = g.createImageData(f.cols, f.rows); img.data.set(overlayPixels(res)); g.putImageData(img, 0, 0);
  overlay = { image: cv, minX: f.minX, minY: f.minY, maxX: f.minX + f.cols * f.cell, maxY: f.minY + f.rows * f.cell, alpha: 1 };
  redraw();

  const { left, gouge } = res.spots;
  const box = el('section', { class: 'stock-check', role: 'dialog', 'aria-label': 'Stock check', 'data-role': 'stock-check' });
  const close = () => { overlay = null; box.remove(); redraw(); if (openDlg === close) openDlg = null; };
  openDlg = close;
  const show = el('input', { type: 'checkbox', checked: true, id: 'stock-show', 'data-role': 'stock-show' });
  show.addEventListener('change', () => { overlay.alpha = show.checked ? 1 : 0; redraw(); });
  const spot = (sp, kind) => {
    const what = kind === 'left' ? `${d(sp.amount)} left` : `${d(sp.amount)} too deep`;
    const b = el('button', { type: 'button', class: `link stock-spot ${kind}`, 'data-role': `spot-${kind}`, text: `${sp.op ? sp.op.name : 'Unknown'}: ${what}, ${(+sp.area).toFixed(u === 'in' ? 4 : 1)} ${u}²` });
    b.addEventListener('click', () => { const pad = Math.max(sp.bounds.maxX - sp.bounds.minX, sp.bounds.maxY - sp.bounds.minY, f.cell * 20); zoomTo({ minX: sp.x - pad, minY: sp.y - pad, maxX: sp.x + pad, maxY: sp.y + pad }); });
    return el('li', {}, b);
  };
  const MAXLIST = 40;
  const advice = [];
  if (left.some((s) => s.op && s.op.type === 'pocket')) advice.push('Pocket corners left: a round bit cannot cut a sharp inside corner. Add Rest machining with a smaller end mill (select the pocket, then Rest), or dog-bone the corners.');
  if (left.some((s) => s.op && s.op.type === 'profile')) advice.push('A profile did not cut all the way: check its depth (and tabs, which are left on purpose up to their height).');
  if (gouge.length) advice.push('Violet: cut deeper or wider than the design allows. Check the side of the profile, the allowance, and the tool size of the operations listed.');
  const summary = !left.length && !gouge.length ? 'All clear: everything the design asks for is cut, and nothing is cut where it should not be.' : `${left.length} spot${left.length === 1 ? '' : 's'} with material left over, ${gouge.length} spot${gouge.length === 1 ? '' : 's'} cut too deep.`;
  const closeBtn = el('button', { type: 'button', text: 'Close', 'data-action': 'stock-close' });
  closeBtn.addEventListener('click', close);
  box.append(
    el('div', { class: 'row' }, el('h2', { text: 'Stock check' }), el('span', { class: 'hint', text: ` ${jobs.length} operation${jobs.length === 1 ? '' : 's'} · grid ${d(res.cell)} · tolerance ${d(res.tol)}` })),
    el('p', { 'data-role': 'stock-summary', text: summary }),
    el('p', { class: 'hint', text: `Removed about ${(res.volume / (u === 'in' ? 1 : 1000)).toFixed(u === 'in' ? 2 : 1)} ${u === 'in' ? 'in³' : 'cm³'}. Blue: cut (darker is deeper). Red: material left over. Violet: cut too deep. Click a spot to zoom to it.` }),
    ...advice.map((t) => el('p', { class: 'hint', text: t })),
    left.length ? el('h3', { text: 'Material left over' }) : '', left.length ? el('ul', { class: 'stock-list' }, ...left.slice(0, MAXLIST).map((s) => spot(s, 'left'))) : '',
    left.length > MAXLIST ? el('p', { class: 'hint', text: `… and ${left.length - MAXLIST} smaller ones.` }) : '',
    gouge.length ? el('h3', { text: 'Cut too deep' }) : '', gouge.length ? el('ul', { class: 'stock-list' }, ...gouge.slice(0, MAXLIST).map((s) => spot(s, 'gouge'))) : '',
    gouge.length > MAXLIST ? el('p', { class: 'hint', text: `… and ${gouge.length - MAXLIST} smaller ones.` }) : '',
    el('div', { class: 'btn-row' }, el('label', { for: 'stock-show', class: 'check' }, show, ' Show on the drawing'), closeBtn));
  box.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
  document.body.append(box);
  closeBtn.focus();
  say(summary, left.length + gouge.length > 0);
  return { close, result: res };
}

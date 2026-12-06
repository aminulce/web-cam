/**
 * Line icons for the ribbon (24 × 24, drawn with currentColor so they follow the theme).
 * applyIcons(root) puts the icon named by data-icon="…" in front of each element's label.
 */
const I = {
  nest: '<rect x="2" y="2" width="20" height="20" rx="1"/><path d="M5 5h6v5H5zM13 5l5 0 0 7-5-2zM5 13l4 0 2 6H5zM13 15h6v4h-6z"/>',
  front: '<rect x="3" y="3" width="11" height="11" stroke-dasharray="2 1.5"/><rect x="9" y="9" width="12" height="12" fill="currentColor" fill-opacity=".3"/>',
  back: '<rect x="9" y="9" width="12" height="12" stroke-dasharray="2 1.5"/><rect x="3" y="3" width="11" height="11" fill="currentColor" fill-opacity=".3"/>',
  forward: '<rect x="4" y="8" width="12" height="12" stroke-dasharray="2 1.5"/><path d="M17 3v8M14 6l3-3 3 3"/>',
  backward: '<rect x="4" y="4" width="12" height="12" stroke-dasharray="2 1.5"/><path d="M17 13v8M14 18l3 3 3-3"/>',
  hide: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/><path d="M4 20 20 4"/>',
  show: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="1.5"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  unlock: '<rect x="5" y="11" width="14" height="10" rx="1.5"/><path d="M8 11V7a4 4 0 0 1 7.5-2"/>',
  stock: '<path d="M3 17l9 4 9-4V7l-9-4-9 4z"/><path d="M3 7l9 4 9-4M12 11v10"/><path d="M7 13l3 1.3" stroke-dasharray="1.5 1.5"/>',
  rest: '<path d="M4 4h16v16H4z"/><path d="M4 9a5 5 0 0 0 5-5M20 9a5 5 0 0 1-5-5" /><circle cx="6" cy="6" r="1.2" fill="currentColor"/><circle cx="18" cy="6" r="1.2" fill="currentColor"/>',
  inlay: '<path d="M3 8h18v12H3z"/><path d="m8 8 2 6h4l2-6"/><path d="m8 4 2-2h4l2 2" stroke-dasharray="2 1.5"/>',
  code: '<rect x="3" y="4" width="18" height="16" rx="1.5"/><path d="m8 10-2 2 2 2M16 10l2 2-2 2M13 9l-2 6"/>',
  calc: '<rect x="5" y="3" width="14" height="18" rx="1.5"/><path d="M8 7h8M8 12h0M12 12h0M16 12h0M8 16h0M12 16h0M16 16h0"/>',
  new: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/><path d="M12 11v6M9 14h6"/>',
  open: '<path d="M3 7V5h6l2 2h9v3"/><path d="M3 7v12h15l3-9H6l-3 9"/>',
  save: '<path d="M5 3h12l3 3v15H4V3z"/><path d="M8 3v5h8V3"/><rect x="7" y="13" width="10" height="6"/>',
  undo: '<path d="M9 7 4 12l5 5"/><path d="M4 12h11a5 5 0 0 1 0 10h-3"/>',
  redo: '<path d="m15 7 5 5-5 5"/><path d="M20 12H9a5 5 0 0 0 0 10h3"/>',
  import: '<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M4 17v4h16v-4"/>',
  export: '<path d="M12 15V3"/><path d="m7 8 5-5 5 5"/><path d="M4 17v4h16v-4"/>',
  model: '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9z"/><path d="m4 7.5 8 4.5 8-4.5M12 12v9"/>',
  trace: '<rect x="3" y="4" width="18" height="16" rx="1"/><circle cx="9" cy="9" r="2"/><path d="m3 18 6-6 4 4 3-3 5 5"/>',
  sample: '<path d="M4 4h7v7H4zM13 13h7v7h-7z"/><circle cx="16.5" cy="7.5" r="3.5"/><path d="m4 20 3.5-6 3.5 6z"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .9-1 1.7v.5"/><path d="M12 17.5v.5"/>',
  keyboard: '<rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h0M10 10h0M14 10h0M18 10h0M7 14h10"/>',
  theme: '<circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor"/>',
  fit: '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/><rect x="8" y="8" width="8" height="8"/>',
  fitsel: '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/><path d="m9 8 7 4-3 1-1 3z"/>',
  zoomin: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5M10.5 7.5v6M7.5 10.5h6"/>',
  zoomout: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5M7.5 10.5h6"/>',
  rotl: '<path d="M4 4v6h6"/><path d="M5 10a8 8 0 1 1 2 6.5"/>',
  rotr: '<path d="M20 4v6h-6"/><path d="M19 10a8 8 0 1 0-2 6.5"/>',
  rot0: '<circle cx="12" cy="12" r="8"/><path d="M12 4v8h6"/>',
  view3d: '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9z"/><path d="m4 7.5 8 4.5 8-4.5M12 12v9"/><path d="M8 5.2l8 4.6" stroke-dasharray="2 2"/>',
  palette: '<rect x="3" y="4" width="18" height="16" rx="1"/><path d="M9 4v16M5 8h2M5 11h2M5 14h2"/>',
  select: '<path d="m5 3 14 8-6 1.5L10 19z"/>',
  hand: '<path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V12M11 11V4.5a1.5 1.5 0 0 1 3 0V12M14 11V6a1.5 1.5 0 0 1 3 0v8a7 7 0 0 1-7 7c-2.5 0-4-1-5.5-3L3 15a1.5 1.5 0 0 1 2.5-1.5L8 16"/>',
  move: '<path d="M12 3v18M3 12h18"/><path d="m9 6 3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3"/>',
  rotate: '<path d="M20 12a8 8 0 1 1-3-6.2"/><path d="M20 4v5h-5"/><rect x="9" y="9" width="6" height="6"/>',
  scale: '<rect x="3" y="11" width="10" height="10"/><path d="M13 11V3h8v8h-8"/><path d="m8 16 9-9M13 7h4v4"/>',
  mirror: '<path d="M12 3v18" stroke-dasharray="2 2"/><path d="M9 6 3 18h6zM15 6l6 12h-6z"/>',
  node: '<path d="M4 18C8 4 16 20 20 6"/><rect x="2.5" y="16.5" width="3" height="3" fill="currentColor"/><rect x="18.5" y="4.5" width="3" height="3" fill="currentColor"/><rect x="10.5" y="10.5" width="3" height="3"/>',
  line: '<path d="M4 20 20 4"/><circle cx="4" cy="20" r="1.5" fill="currentColor"/><circle cx="20" cy="4" r="1.5" fill="currentColor"/>',
  polyline: '<path d="m3 18 5-10 6 7 7-11"/>',
  rect: '<rect x="3" y="6" width="18" height="12"/>',
  circle: '<circle cx="12" cy="12" r="8"/><path d="M12 12h0"/>',
  ellipse: '<ellipse cx="12" cy="12" rx="9" ry="5.5"/>',
  arc: '<path d="M4 18a8 8 0 0 1 16 0"/><circle cx="4" cy="18" r="1.5" fill="currentColor"/><circle cx="20" cy="18" r="1.5" fill="currentColor"/>',
  bezier: '<path d="M4 19C6 6 18 18 20 5"/><path d="M4 19 7 8M20 5l-3 11" stroke-dasharray="2 2"/>',
  polygon: '<path d="m12 3 8.5 6.2-3.3 10H6.8l-3.3-10z"/>',
  text: '<path d="M5 6V4h14v2M12 4v16M9 20h6"/>',
  duplicate: '<rect x="8" y="8" width="12" height="12" rx="1"/><path d="M16 8V4H4v12h4"/>',
  delete: '<path d="M4 7h16M10 7V4h4v3M6 7l1 13h10l1-13"/><path d="M10 11v6M14 11v6"/>',
  selectall: '<path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4" /><rect x="8" y="8" width="8" height="8" fill="currentColor" opacity=".35"/>',
  group: '<rect x="3" y="3" width="18" height="18" stroke-dasharray="3 2"/><rect x="6" y="6" width="6" height="6"/><circle cx="15" cy="15" r="3"/>',
  ungroup: '<rect x="3" y="3" width="9" height="9"/><circle cx="16.5" cy="16.5" r="4.5"/>',
  breakapart: '<path d="M3 17V7h6v10z"/><path d="M13 7h8v10h-8z"/><path d="M16 10h2v4h-2z"/><path d="M11 4v16" stroke-dasharray="2 2"/>',
  union: '<path d="M3 9h7V3h11v12h-7v6H3z" fill="currentColor" fill-opacity=".3"/>',
  subtract: '<path d="M3 9h7V3h11v12h-7v6H3z" stroke-dasharray="2 2"/><path d="M3 9h11v6h-4 0v6H3z" fill="currentColor" fill-opacity=".3"/>',
  intersect: '<rect x="3" y="9" width="11" height="12" stroke-dasharray="2 2"/><rect x="10" y="3" width="11" height="12" stroke-dasharray="2 2"/><rect x="10" y="9" width="4" height="6" fill="currentColor" fill-opacity=".5"/>',
  offsetout: '<rect x="8" y="8" width="8" height="8"/><rect x="3" y="3" width="18" height="18" rx="4" stroke-dasharray="3 2"/>',
  offsetin: '<rect x="3" y="3" width="18" height="18"/><rect x="8" y="8" width="8" height="8" rx="2" stroke-dasharray="3 2"/>',
  'align-left': '<path d="M4 3v18"/><rect x="7" y="6" width="12" height="4"/><rect x="7" y="14" width="7" height="4"/>',
  'align-hcenter': '<path d="M12 3v18"/><rect x="5" y="6" width="14" height="4"/><rect x="8" y="14" width="8" height="4"/>',
  'align-right': '<path d="M20 3v18"/><rect x="5" y="6" width="12" height="4"/><rect x="10" y="14" width="7" height="4"/>',
  'align-top': '<path d="M3 4h18"/><rect x="6" y="7" width="4" height="12"/><rect x="14" y="7" width="4" height="7"/>',
  'align-vcenter': '<path d="M3 12h18"/><rect x="6" y="5" width="4" height="14"/><rect x="14" y="8" width="4" height="8"/>',
  'align-bottom': '<path d="M3 20h18"/><rect x="6" y="5" width="4" height="12"/><rect x="14" y="10" width="4" height="7"/>',
  'dist-x': '<path d="M3 4v16M21 4v16"/><rect x="9" y="8" width="6" height="8"/>',
  'dist-y': '<path d="M4 3h16M4 21h16"/><rect x="8" y="9" width="8" height="6"/>',
  array: '<rect x="3" y="3" width="5" height="5"/><rect x="10" y="3" width="5" height="5"/><rect x="17" y="3" width="4" height="5"/><rect x="3" y="10" width="5" height="5"/><rect x="10" y="10" width="5" height="5"/><rect x="3" y="17" width="5" height="4"/>',
  job: '<path d="m3 9 9-5 9 5-9 5z"/><path d="M3 9v6l9 5 9-5V9"/>',
  bit: '<path d="M9 2h6v7H9z"/><path d="M10 9v9l2 4 2-4V9"/><path d="m10 12 4 2M10 15l4 2"/>',
  ops: '<path d="M8 6h13M8 12h13M8 18h13"/><path d="m3 6 1 1 2-2M3 12l1 1 2-2M3 18l1 1 2-2"/>',
  gcode: '<rect x="3" y="4" width="18" height="16" rx="1"/><path d="m7 10 2 2-2 2M11 14h5"/>',
  preview: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  download: '<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M4 20h16"/>',
  profile: '<rect x="6" y="6" width="12" height="12" fill="currentColor" fill-opacity=".25"/><rect x="3" y="3" width="18" height="18" rx="3"/>',
  pocket: '<rect x="3" y="3" width="18" height="18"/><path d="M6 7h12M6 10h12M6 13h12M6 16h12"/>',
  drill: '<circle cx="7" cy="7" r="2.5"/><circle cx="17" cy="7" r="2.5"/><circle cx="7" cy="17" r="2.5"/><circle cx="17" cy="17" r="2.5"/>',
  engrave: '<path d="M3 17c3-8 5 4 8-3s5 2 10-5"/><path d="M3 20h18" stroke-dasharray="2 2"/>',
  vcarve: '<path d="M3 5h18"/><path d="m6 5 6 14 6-14"/><path d="M9 12h6" stroke-dasharray="2 2"/>',
  shapes: '<rect x="3" y="4" width="8" height="7"/><circle cx="17" cy="7.5" r="3.5"/><path d="M3 15h18M3 19h12"/>',
  closeall: '<rect x="3" y="3" width="13" height="13" rx="1"/><path d="M8 20h12V8"/><path d="m7 7 5 5M12 7l-5 5"/>',
  carve3d: '<path d="M3 18c2-6 4-9 6-9s3 4 5 4 3-6 7-8"/><path d="M3 21h18"/><path d="m14 3 2 4 2-4" />',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  collapse: '<path d="m6 15 6-6 6 6"/>',
};

export const iconSvg = (name) => {
  const body = I[name];
  if (!body) return null;
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); s.setAttribute('class', 'icon');
  s.innerHTML = body;
  return s;
};

export function applyIcons(root) {
  for (const node of root.querySelectorAll('[data-icon]')) {
    if (node.querySelector(':scope > svg.icon')) continue;
    const s = iconSvg(node.dataset.icon);
    if (s) node.prepend(s);
  }
}

export const ICON_NAMES = Object.keys(I);

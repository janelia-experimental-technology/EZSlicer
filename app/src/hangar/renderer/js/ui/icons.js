// Line icons (24 px grid, drawn with currentColor). Static markup only.
const STROKE = 'fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"';

const PATHS = {
  home: '<path d="M3.5 10.5 12 3.5l8.5 7"/><path d="M5.5 9v10.5a1 1 0 0 0 1 1H10v-5.5h4v5.5h3.5a1 1 0 0 0 1-1V9"/>',
  // an aircraft hangar with the paper plane parked in its door (Hangar's own Home)
  hangar: '<path d="M1.8 20.5h20.4"/><path d="M3 20.5v-7a9 8.5 0 0 1 18 0v7"/><path d="M6.8 20.5v-5.8h10.4v5.8"/><path d="M15 16.6 9.2 18.3l2.4.4.4 1.6z"/>',
  more: '<circle cx="5.5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="18.5" cy="12" r="1"/>',
  // the lunch bell
  bell: '<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15z"/><path d="M10 20.5a2.2 2.2 0 0 0 4 0"/><path d="M12 3v2"/>',
  // the jET AI model: a chat bubble with a spark
  ai: '<path d="M20.5 11.6c0 4.2-3.8 7.4-8.5 7.4-1.1 0-2.2-.2-3.2-.5L4 20l1.3-3.6C4.2 15.1 3.5 13.4 3.5 11.6 3.5 7.4 7.3 4.2 12 4.2s8.5 3.2 8.5 7.4Z"/><path d="M12 8.2c.3 1.5 1 2.2 2.5 2.5-1.5.3-2.2 1-2.5 2.5-.3-1.5-1-2.2-2.5-2.5 1.5-.3 2.2-1 2.5-2.5Z"/>',
  print: '<path d="M12 2.8 20 7.3v9.4L12 21.2 4 16.7V7.3z"/><path d="M4 7.3 12 12l8-4.7"/><path d="M12 12v9.2"/>',
  laser: '<rect x="7.5" y="2.5" width="9" height="5.5" rx="1.4"/><path d="M12 8v7.5"/><path d="M3.5 20.5h17"/><path d="M12 18.2v.01"/><path d="M8.3 15.6 6.6 14M15.7 15.6l1.7-1.6M7.6 18.6H5.5M16.4 18.6h2.1"/>',
  vendors: '<path d="M3.6 9.3 5.2 4h13.6l1.6 5.3"/><path d="M3.6 9.3a2.8 2.8 0 0 0 5.6 0 2.8 2.8 0 0 0 5.6 0 2.8 2.8 0 0 0 5.6 0"/><path d="M5.3 12.2v8.3h13.4v-8.3"/><path d="M10 20.5v-4.8h4v4.8"/>',
  materials: '<ellipse cx="6.2" cy="10.4" rx="1.7" ry="2.1"/><ellipse cx="9.8" cy="6.4" rx="1.7" ry="2.2"/><ellipse cx="14.2" cy="6.4" rx="1.7" ry="2.2"/><ellipse cx="17.8" cy="10.4" rx="1.7" ry="2.1"/><path d="M12 11.6c-2.6 0-5.4 3.4-5.4 6 0 1.7 1.3 2.6 2.8 2.6 1.1 0 1.7-.5 2.6-.5s1.5.5 2.6.5c1.5 0 2.8-.9 2.8-2.6 0-2.6-2.8-6-5.4-6Z"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M2.5 12h2M19.5 12h2M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/>',
  moon: '<path d="M20 14.6A8.2 8.2 0 1 1 9.4 4a6.6 6.6 0 0 0 10.6 10.6Z"/>',
  volume: '<path d="M4 9.5h3.4L12 5.6v12.8l-4.6-3.9H4z"/><path d="M15.6 9a4.2 4.2 0 0 1 0 6"/><path d="M18.3 6.4a7.8 7.8 0 0 1 0 11.2"/>',
  mute: '<path d="M4 9.5h3.4L12 5.6v12.8l-4.6-3.9H4z"/><path d="m16 9.5 5 5M21 9.5l-5 5"/>',
  settings: '<path d="M4 6.5h9M17 6.5h3M4 12h3M11 12h9M4 17.5h11M19 17.5h1"/><circle cx="15" cy="6.5" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="17.5" r="2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  edit: '<path d="M4 20h4L19.2 8.8a2.1 2.1 0 0 0-3-3L5 17z"/><path d="m14.6 7.4 3 3"/>',
  trash: '<path d="M4 7h16"/><path d="M9 7V4.5h6V7"/><path d="M6.5 7l1 13h9l1-13"/><path d="M10 11v5.5M14 11v5.5"/>',
  external: '<path d="M14 4h6v6"/><path d="M20 4 11 13"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  star: '<path d="m12 3.3 2.7 5.4 6 .9-4.4 4.2 1.1 6-5.4-2.8-5.4 2.8 1.1-6-4.4-4.2 6-.9z"/>',
  upload: '<path d="M12 15V4.5"/><path d="m7.5 9 4.5-4.5L16.5 9"/><path d="M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4"/>',
  download: '<path d="M12 4.5V15"/><path d="m7.5 10.5 4.5 4.5 4.5-4.5"/><path d="M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  filter: '<path d="M4 5h16l-6.2 7.4V19l-3.6 1.6v-8.2z"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  folder: '<path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>',
  grid: '<rect x="4" y="4" width="7" height="7" rx="1.6"/><rect x="13" y="4" width="7" height="7" rx="1.6"/><rect x="4" y="13" width="7" height="7" rx="1.6"/><rect x="13" y="13" width="7" height="7" rx="1.6"/>',
  rows: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  up: '<path d="m7 14 5-5 5 5"/>',
  down: '<path d="m7 10 5 5 5-5"/>',
  right: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  left: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 8h.01"/>',
  alert: '<path d="M12 4 2.8 19.5h18.4z"/><path d="M12 10v4.5M12 17h.01"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  droplet: '<path d="M12 3.5s6 6.4 6 10.6a6 6 0 0 1-12 0C6 9.9 12 3.5 12 3.5Z"/>',
  // a filament spool from the front: the flange, the filament wound on it, the hub, and the end unwinding off the bottom
  spool: '<circle cx="11" cy="11" r="8"/><circle cx="11" cy="11" r="5" stroke-dasharray="2 1.6"/><circle cx="11" cy="11" r="1.8"/><path d="M11 19h10"/>',
  wrench: '<path d="M14.8 4.2a5 5 0 0 0-5.3 6.6L3.8 16.5a2 2 0 0 0 2.8 2.8l5.7-5.7a5 5 0 0 0 6.6-5.3l-3 3-2.4-.8-.8-2.4z"/>',
  bulb: '<path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-3.6 10.8c.7.6 1.1 1.4 1.1 2.2h5c0-.8.4-1.6 1.1-2.2A6 6 0 0 0 12 3Z"/>',
  sparkle: '<path d="M12 3.5 13.8 10l6.7 2-6.7 2L12 20.5 10.2 14 3.5 12l6.7-2z"/>',
  activity: '<path d="M3 12h4l2.5-6 5 12L17 12h4"/>',
  keyboard: '<rect x="2.5" y="6" width="19" height="12" rx="2"/><path d="M6.5 10h.01M10 10h.01M13.5 10h.01M17 10h.01M7.5 14h9"/>',
  shield: '<path d="M12 3 4.5 6v5.5c0 4.6 3.2 8.2 7.5 9.5 4.3-1.3 7.5-4.9 7.5-9.5V6z"/><path d="m9 12 2 2 4-4"/>',
  cube: '<path d="M12 2.8 20 7.3v9.4L12 21.2 4 16.7V7.3z"/><path d="M4 7.3 12 12l8-4.7"/><path d="M12 12v9.2"/>',
  layers: '<path d="m12 3.5 8.5 4.5-8.5 4.5L3.5 8z"/><path d="m3.5 12.3 8.5 4.5 8.5-4.5"/><path d="m3.5 16.3 8.5 4.5 8.5-4.5"/>',
  // supports under a part: in the part's own material, and with a support material's contact layer
  // (filled with --band when it's set: the support spool's color)
  supportSame: '<rect x="3.5" y="4" width="17" height="5" rx="1"/><path d="M8 9v11.5M12 9v11.5M16 9v11.5"/><path d="M3 20.5h18"/>',
  supportMaterial: '<rect x="3.5" y="3.5" width="17" height="5" rx="1"/><rect x="5" y="10.2" width="14" height="3.4" rx=".6" stroke-width="1.2" style="fill: var(--band, currentColor)"/><path d="M8 13.6v6.9M12 13.6v6.9M16 13.6v6.9"/><path d="M3 20.5h18"/>',
  send: '<path d="M21 3 3.5 10.2l7 2.8 2.8 7z"/><path d="m21 3-10.5 10"/>',
  rotate: '<path d="M20 11.5A8 8 0 1 0 17.7 17"/><path d="M20 5v6.5h-6.5"/>',
  maximize: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  user: '<circle cx="12" cy="8.5" r="3.8"/><path d="M4.5 20.5a7.5 7.5 0 0 1 15 0"/>',
  mail: '<rect x="3" y="5.5" width="18" height="13" rx="2"/><path d="m3.8 7 8.2 6 8.2-6"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1.2"/><circle cx="4.5" cy="12" r="1.2"/><circle cx="4.5" cy="18" r="1.2"/>',
  pin: '<path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11Z"/><circle cx="12" cy="10" r="2.4"/>',
  phone: '<path d="M5 4h3.5l1.6 4-2.2 1.4a10.5 10.5 0 0 0 4.7 4.7l1.4-2.2 4 1.6V17a2 2 0 0 1-2 2A14 14 0 0 1 3 6a2 2 0 0 1 2-2Z"/>',
  zoom: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2M8.5 11h5M11 8.5v5"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  history: '<path d="M4 12a8 8 0 1 0 2.4-5.7L4 8.5"/><path d="M4 4v4.5h4.5"/><path d="M12 8v4.2l2.8 1.8"/>',
  // jET Asset Loan and the console
  loans: '<path d="M3 9.2 10 5.6l7 3.6v6.9L10 19.7l-7-3.6z"/><path d="m3 9.2 7 3.6 7-3.6M10 12.8v6.9"/><path d="M14.5 4.5h6.5M18.5 2l2.5 2.5-2.5 2.5"/>',
  checkout: '<path d="M10 4H6a1.5 1.5 0 0 0-1.5 1.5v13A1.5 1.5 0 0 0 6 20h4"/><path d="M14 8l4 4-4 4"/><path d="M18 12H9"/>',
  return: '<path d="M14 4h4a1.5 1.5 0 0 1 1.5 1.5v13A1.5 1.5 0 0 1 18 20h-4"/><path d="M8 8l-4 4 4 4"/><path d="M4 12h10"/>',
  tag: '<path d="M3.5 12.6V4.5a1 1 0 0 1 1-1h8.1l8 8a1.4 1.4 0 0 1 0 2l-7 7a1.4 1.4 0 0 1-2 0z"/><circle cx="8" cy="8" r="1.4"/>',
  // Purchases: a shopping cart
  cart: '<path d="M2.8 4h2.4l2.2 10.3a1.5 1.5 0 0 0 1.5 1.2h8.2a1.5 1.5 0 0 0 1.4-1.1L20.6 8H6.1"/><circle cx="9.6" cy="19.4" r="1.3"/><circle cx="17" cy="19.4" r="1.3"/>',
  qr: '<rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><path d="M14 14h2.5v2.5H14zM17.5 17.5H20V20h-2.5zM14 18.5V20M20 14v1.5"/>',
  bell: '<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15z"/><path d="M10 20.5a2.2 2.2 0 0 0 4 0"/>',
  console: '<rect x="3.5" y="4.5" width="17" height="12" rx="2"/><path d="M8 20h8M12 16.5V20"/><path d="m7.5 9 2.5 2-2.5 2M12.5 13h4"/>',
  chart: '<path d="M4 4v15.5h16"/><path d="M8 16v-4M12 16V8M16 16v-6.5"/>',
  robot: '<rect x="5" y="7.5" width="14" height="11" rx="3"/><path d="M12 4v3.5"/><circle cx="12" cy="3.5" r="1"/><circle cx="9.3" cy="12.5" r="1.3"/><circle cx="14.7" cy="12.5" r="1.3"/><path d="M9.5 16h5M3 12v3M21 12v3"/>',
  inbox: '<path d="M4 13.5 6.5 5h11l2.5 8.5V19a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z"/><path d="M4 13.5h4.5l1 2h5l1-2H20"/>',
  people: '<circle cx="9" cy="8.5" r="3"/><path d="M3.5 19a5.5 5.5 0 0 1 11 0"/><circle cx="17" cy="9.5" r="2.4"/><path d="M15.5 14.3A4.5 4.5 0 0 1 21 18.6"/>',
  // the rotunda of the US Capitol: ground and steps, the colonnade, the drum, the dome, its lantern and statue (shared apps)
  rotunda: '<path d="M2.5 21h19"/><path d="M4 19h16"/><path d="M5.5 13.5h13"/><path d="M7 13.5V19M9.5 13.5V19M12 13.5V19M14.5 13.5V19M17 13.5V19"/><path d="M7.5 13.5V12h9v1.5"/><path d="M8 12a4 4.6 0 0 1 8 0"/><path d="M11 7.5V6h2v1.5"/><path d="M12 6V3.5"/>',
  box: '<path d="M3.5 8 12 4l8.5 4v8.5L12 20.5 3.5 16.5z"/><path d="M3.5 8 12 12l8.5-4M12 12v8.5"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/>',
  chat: '<path d="M4.5 5.5h15a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H10l-4.5 3.5v-3.5h-1a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1Z"/>',
  // an open book (the jET Library)
  book: '<path d="M12 6.5C10 5 7 4.5 3.5 5v13c3.5-.5 6.5 0 8.5 1.5 2-1.5 5-2 8.5-1.5V5C17 4.5 14 5 12 6.5Z"/><path d="M12 6.5v13"/>',
};

// Does Hangar have an icon by this name? (My apps' app.json picks one; modules/my-app.js)
export const hasIcon = (name) => typeof name === 'string' && Object.hasOwn(PATHS, name);

export function iconSvg(name) {
  return `<svg viewBox="0 0 24 24" ${STROKE} aria-hidden="true">${PATHS[name] ?? PATHS.sparkle}</svg>`;
}

export function icon(name, className = '') {
  const span = document.createElement('span');
  span.className = `ico ${className}`.trim();
  span.innerHTML = iconSvg(name);
  return span;
}

// The paper plane from the jET logo, simplified: filled body plus a fold line.
export const PLANE_SVG = '<svg class="plane-svg" viewBox="0 0 24 24" aria-hidden="true"><path class="body" d="M22 2 2.6 9.9c-.9.4-.8 1.6.1 1.9l7.4 2 2 7.4c.3.9 1.5 1 1.9.1L22 2Z"/><path class="fold" d="M10.1 13.9 22 2"/></svg>';

export function plane(className = '') {
  const span = document.createElement('span');
  span.className = className;
  span.innerHTML = PLANE_SVG;
  return span;
}

// Fills every <span data-icon="name"> in static HTML.
export function hydrateIcons(root = document) {
  for (const el of root.querySelectorAll('[data-icon]')) {
    el.innerHTML = iconSvg(el.dataset.icon);
    el.classList.add('ico');
  }
}

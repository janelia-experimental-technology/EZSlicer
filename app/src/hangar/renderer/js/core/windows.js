// Hangar's own windows: a section torn off the main window (dragged past its edge, or "Open in a new
// window") runs on its own in a window of its own. No DOM here: the main process and the tests import it.
//
// How many of each section can be open at once:
//   'multi'  as many windows as you like, and the main window keeps its own copy too (the shared lists,
//            Ask jET, Devices, Google Workspace, where every Doc, Sheet or Mail gets its own window, and the
//            jET Request System, one window per request)
//   'single' one window, which takes the section out of the main window until it closes: the section
//            keeps state or timers that two copies would fight over (the resin slicer's one preview /
//            slice slot, the laser's live picture and its engine's one job, kiosk and staff state, the
//            console's and Stats' polling, Home's printer hub)
// A section that isn't listed is 'single', the safe choice for one that's added later.
export const TEAR_POLICY = Object.freeze({
  home: 'single',
  print: 'single',
  laser: 'single',
  assets: 'single',
  console: 'single',
  stats: 'single',
  vendors: 'multi',
  materials: 'multi',
  deliver: 'multi',
  team: 'multi',
  ask: 'multi',
  devices: 'multi',
  time: 'single',
  library: 'single',
  workspace: 'multi',
  requests: 'multi',
  purchases: 'multi', // (every window reads and saves through the main process: purchases/ipc.js)
  report: 'single', // (Status Report: one editor, so two windows never save over each other)
});

export function tearPolicy(section) {
  return TEAR_POLICY[section] ?? 'single';
}

// A purchase request in a window of its own: app "request-<id>" (Purchases, purchases/request-tab.js)
export const PURCHASE_REQUEST_APP = /^request-[A-Za-z0-9_-]{1,60}$/;

// What identifies a window, so asking for one that's already open brings that one forward instead of
// opening a second: a 'single' section by its id, a Google file by the file, a purchase request by the
// request. null: always a new window.
export function windowKey({ section, docKey, requestKey, app } = {}) {
  if (!section) return null;
  if (tearPolicy(section) === 'single') return section;
  if (section === 'workspace' && docKey) return `workspace:doc:${docKey}`;
  if (section === 'requests' && requestKey) return `requests:${requestKey}`;
  if (section === 'purchases' && PURCHASE_REQUEST_APP.test(app ?? '')) return `purchases:${app}`;
  return null;
}

// Windows of one kind open the size the last one of that kind was left at.
export function windowKind({ section, app } = {}) {
  if (section === 'purchases' && PURCHASE_REQUEST_APP.test(app ?? '')) return 'purchases:request';
  return section === 'workspace' && app ? `workspace:${app}` : String(section ?? '');
}

// ---- dragging a tab out -------------------------------------------------------------------------
// Pressed on a tab and moved: 'click' (barely moved: an ordinary click), 'drag' (moved, still inside
// the window: nothing happens when it's let go) or 'tear' (let go past the window's edge, e.g. over
// the desktop or another screen: the tab opens in its own window there).
export const DRAG_THRESHOLD = 6;

export function tearDecision({ startX, startY, x, y, width, height, margin = 0 }) {
  const moved = Math.hypot(x - startX, y - startY);
  if (moved < DRAG_THRESHOLD) return 'click';
  const outside = x < -margin || y < -margin || x > width + margin || y > height + margin;
  return outside ? 'tear' : 'drag';
}

// ---- where a new window goes ------------------------------------------------------------------
// at: the screen point it was dropped on (the window's title bar lands under the pointer), else the
// remembered spot for its kind, moved down-right a step for every window of that kind already open.
// Always kept on a screen.
export const DEFAULT_SIZE = Object.freeze({ width: 1100, height: 780 });
export const MIN_SIZE = Object.freeze({ width: 560, height: 420 });
const GRAB = { x: 140, y: 20 }; // where the pointer holds the new window's title bar
const CASCADE = 28;

export function placeWindow({ at, remembered, displays = [], cascade = 0, near } = {}) {
  const width = Math.max(MIN_SIZE.width, Math.round(remembered?.width ?? DEFAULT_SIZE.width));
  const height = Math.max(MIN_SIZE.height, Math.round(remembered?.height ?? DEFAULT_SIZE.height));
  let x;
  let y;
  if (at && Number.isFinite(at.x) && Number.isFinite(at.y)) {
    x = at.x - GRAB.x;
    y = at.y - GRAB.y;
  } else if (remembered && Number.isFinite(remembered.x) && Number.isFinite(remembered.y)) {
    x = remembered.x + cascade * CASCADE;
    y = remembered.y + cascade * CASCADE;
  } else if (near) {
    x = near.x + 60 + cascade * CASCADE;
    y = near.y + 60 + cascade * CASCADE;
  }
  if (x === undefined) return { width, height };
  const point = at ?? { x: x + GRAB.x, y: y + GRAB.y };
  const area = displayFor(displays, point)?.workArea;
  if (!area) return { x: Math.round(x), y: Math.round(y), width, height };
  const w = Math.min(width, area.width);
  const hgt = Math.min(height, area.height);
  return {
    x: Math.round(Math.min(Math.max(x, area.x), area.x + area.width - w)),
    y: Math.round(Math.min(Math.max(y, area.y), area.y + area.height - hgt)),
    width: w,
    height: hgt,
  };
}

function displayFor(displays, p) {
  const inside = displays.find(({ workArea: a }) => p.x >= a.x && p.y >= a.y && p.x < a.x + a.width && p.y < a.y + a.height);
  if (inside) return inside;
  // off every screen: the nearest one
  let best = null;
  let bestD = Infinity;
  for (const d of displays) {
    const a = d.workArea;
    const dx = Math.max(a.x - p.x, 0, p.x - (a.x + a.width));
    const dy = Math.max(a.y - p.y, 0, p.y - (a.y + a.height));
    const dist = Math.hypot(dx, dy);
    if (dist < bestD) {
      bestD = dist;
      best = d;
    }
  }
  return best;
}

// ---- reopening them next time -----------------------------------------------------------------
// settings.openWindows: the windows that were open when Hangar closed, reopened at start. Anything
// that doesn't look like one (an old or hand-edited settings file) is dropped.
export function restorableWindows(list, knownSections = Object.keys(TEAR_POLICY), max = 12) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const keys = new Set();
  for (const w of list) {
    if (!w || typeof w !== 'object' || !knownSections.includes(w.section)) continue;
    const spec = { section: w.section };
    if (typeof w.app === 'string' && (/^[a-z]+$/.test(w.app) || (w.section === 'purchases' && PURCHASE_REQUEST_APP.test(w.app)))) spec.app = w.app;
    if (typeof w.url === 'string' && /^https:\/\//.test(w.url) && w.url.length < 2048) spec.url = w.url;
    const b = w.bounds;
    if (b && ['x', 'y', 'width', 'height'].every((k) => Number.isFinite(b[k]))) spec.bounds = { x: b.x, y: b.y, width: b.width, height: b.height, isMaximized: Boolean(b.isMaximized) };
    const key = tearPolicy(spec.section) === 'single' ? spec.section : null;
    if (key && keys.has(key)) continue;
    if (key) keys.add(key);
    out.push(spec);
    if (out.length >= max) break;
  }
  return out;
}

// The address a section window loads (app.js reads it back with soloFromQuery).
export function soloQuery({ section, app, url, id } = {}) {
  const q = new URLSearchParams({ solo: section });
  if (app) q.set('app', app);
  if (url) q.set('url', url);
  if (id) q.set('wid', String(id));
  return q.toString();
}

export function soloFromQuery(search) {
  const q = new URLSearchParams(search);
  const section = q.get('solo');
  if (!section) return null;
  return { section, app: q.get('app') || null, url: q.get('url') || null, id: q.get('wid') || null };
}

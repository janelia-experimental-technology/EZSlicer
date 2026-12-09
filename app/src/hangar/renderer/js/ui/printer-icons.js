// Line drawings of the team's printers, so they're told apart at a glance: the H2D (wide, two
// nozzles on one gantry), the X1E / X1C (a cube with the AMS on top), the Elegoo Jupiter (a big resin
// printer under a tall tinted hood) and the Mars 5 Ultra (a small resin printer with a tilting hood).
// Drawn in the current text color, like the other icons (ui/icons.js).
import { icon } from './icons.js';

const svg = (body, label) => `<svg class="printer-ico" viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" role="img" aria-label="${label}">${body}</svg>`;

// a nozzle hanging from the gantry at x
const nozzle = (x, y) => `<path d="M${x - 1.6} ${y}h3.2v2.4l-1.6 1.6-1.6-1.6z"/>`;

const DRAWINGS = {
  // wide enclosure, glass lid, two nozzles side by side
  h2d: () => svg(
    '<rect x="2.5" y="6.5" width="27" height="20" rx="2.5"/>'
    + '<path d="M2.5 10.5h27"/>'
    + '<rect x="5.5" y="12.5" width="21" height="11" rx="1"/>'
    + '<path d="M7.5 15h17"/>' + nozzle(13.5, 15) + nozzle(18.5, 15)
    + '<path d="M6 26.5v1.5M26 26.5v1.5"/>',
    'Bambu Lab H2D',
  ),
  // a cube with the AMS (four spools) on top, one nozzle
  x1: () => svg(
    '<rect x="6.5" y="2.5" width="19" height="5" rx="1.2"/>'
    + '<path d="M11.25 2.5v5M16 2.5v5M20.75 2.5v5"/>'
    + '<rect x="5.5" y="8.5" width="21" height="19" rx="2.5"/>'
    + '<rect x="8.5" y="11.5" width="15" height="12" rx="1"/>'
    + '<path d="M10 14h12"/>' + nozzle(16, 14)
    + '<path d="M9 27.5v1.5M23 27.5v1.5"/>',
    'Bambu Lab X1',
  ),
  // big resin printer: base with its screen, a tall tinted hood, the build plate on its rail
  jupiter: () => svg(
    '<rect x="6" y="3.5" width="20" height="18" rx="2" fill="currentColor" fill-opacity=".14"/>'
    + '<rect x="3.5" y="21.5" width="25" height="6.5" rx="1.5"/>'
    + '<path d="M7 24.75h5"/>'
    + '<path d="M21.5 5.5v14"/>'
    + '<path d="M9.5 12.5h12"/><rect x="9.5" y="12.5" width="9" height="2.2" rx=".6"/>',
    'Elegoo Jupiter',
  ),
  // small resin printer with a hood that tilts back
  mars: () => svg(
    '<path d="M9 21V10.5c0-1.5 1-2.5 2.5-2.5h9.5l3 3v10" fill="currentColor" fill-opacity=".14"/>'
    + '<rect x="7" y="21" width="18" height="7" rx="1.5"/>'
    + '<path d="M10 24.5h4"/>'
    + '<path d="M19.5 10v9"/>'
    + '<path d="M12 14.5h7.5"/><rect x="12" y="14.5" width="6" height="2" rx=".5"/>',
    'Elegoo Mars 5 Ultra',
  ),
};

// which drawing a printer model gets
export function printerKind(model) {
  const m = String(model ?? '').toLowerCase();
  if (/h2d|h2s|h2c/.test(m)) return 'h2d';
  if (/x1|p1|p2s/.test(m)) return 'x1';
  if (/jupiter|saturn/.test(m)) return 'jupiter';
  if (/mars/.test(m)) return 'mars';
  return null;
}

// The printer's drawing (a <span class="printer-ico-wrap">), or the plain printer icon for a model
// it doesn't know.
export function printerIcon(model) {
  const kind = printerKind(model);
  if (!kind) return icon('print');
  const span = document.createElement('span');
  span.className = `printer-ico-wrap kind-${kind}`;
  span.innerHTML = DRAWINGS[kind]();
  return span;
}

// Pictures of what each resin support setting changes, shown beside the field while the pointer is
// over it (or it has the keyboard): the part, its supports and the plate side on, with the setting
// itself marked in orange. Drawn here as SVG; colours come from the theme (resin.css, .support-picture).
//
// SUPPORT_PICTURES[key] → SVG markup (240 x 150), for the support profile editor (schemas.js
// resinSupports.pictures, record-editor.js) and 3D Print's Supports card.

const W = 240;
const H = 150;
const PLATE = 132; // the plate's top, picture units

const svg = (body) => `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg" role="img">
<defs><marker id="pic-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" class="pic-mark-fill"/></marker></defs>
${body}</svg>`;

const plate = () => `<line x1="6" y1="${PLATE}" x2="${W - 6}" y2="${PLATE}" class="pic-plate"/>`;
// the part: a slab from x0 to x1 whose underside is at y
const part = (x0 = 40, x1 = 200, y = 58) => `<rect x="${x0}" y="${y - 30}" width="${x1 - x0}" height="30" rx="3" class="pic-part"/>`;
// a post from `from` (the plate) up to its joint, a ball there, and a cone tip up to the part at (x, top)
const post = (x, top = 58, { tip = 12, r = 3.2, tipR = 1.3, from = PLATE, base = null } = {}) => {
  const jy = top + tip;
  const b = base ?? r;
  return `<path d="M${x - b} ${from} L${x - r} ${jy} L${x - tipR} ${top} L${x + tipR} ${top} L${x + r} ${jy} L${x + b} ${from} Z" class="pic-sup"/>
<circle cx="${x}" cy="${jy}" r="${r}" class="pic-sup"/>`;
};
const posts = (xs, opts) => xs.map((x) => post(x, opts?.top ?? 58, opts)).join('');
// a rod from a to b (a brace, a leaning post)
const rod = (ax, ay, bx, by, w = 6) => `<line x1="${ax}" y1="${ay}" x2="${bx}" y2="${by}" class="pic-sup-line" stroke-width="${w}"/>`;
// a measurement: arrows at both ends
const dim = (x1, y1, x2, y2) => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" class="pic-mark" marker-start="url(#pic-arrow)" marker-end="url(#pic-arrow)"/>`;
const guide = (x1, y1, x2, y2) => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" class="pic-guide"/>`;
const text = (x, y, s, anchor = 'middle', cls = 'pic-text') => `<text x="${x}" y="${y}" text-anchor="${anchor}" class="${cls}">${s}</text>`;
const note = (s) => text(W / 2, 146, s, 'middle', 'pic-note');
// an angle's arc at (cx, cy) from a0 to a1 degrees (0 = right, counter-clockwise, y up)
const arc = (cx, cy, r, a0, a1) => {
  const p = (a) => [cx + r * Math.cos((a * Math.PI) / 180), cy - r * Math.sin((a * Math.PI) / 180)];
  const [x0, y0] = p(a0);
  const [x1, y1] = p(a1);
  return `<path d="M${x0.toFixed(1)} ${y0.toFixed(1)} A${r} ${r} 0 0 ${a1 > a0 ? 0 : 1} ${x1.toFixed(1)} ${y1.toFixed(1)}" class="pic-mark"/>`;
};

// A skate side on, close up: a thin pad inside a rim whose outside leans out, so its top is a lip
// over the plate. pad/rim: heights; top: the rim's top width; run: how far the lip reaches out.
const SK = { x0: 22, x1: 218, pad: 10, rim: 46, top: 26, run: 27 };
const skate = (k = SK) => {
  const y = PLATE;
  const { x0, x1, pad, rim, top, run } = k;
  const inner = rim - pad; // the rim's inside slopes down at 45°
  return `<path d="M${x0 + run} ${y} L${x0} ${y - rim} L${x0 + top} ${y - rim} L${x0 + top + inner} ${y - pad} L${x1 - top - inner} ${y - pad} L${x1 - top} ${y - rim} L${x1} ${y - rim} L${x1 - run} ${y} Z" class="pic-sup"/>`;
};
// posts standing on the skate's pad (cut off at the top: the part is above)
const padPosts = (xs, k = SK) => xs.map((x) => `<rect x="${x - 3.5}" y="16" width="7" height="${PLATE - k.pad - 16}" class="pic-sup"/>`).join('');

export const SUPPORT_PICTURES = {
  modelLift: svg(`${plate()}${part()}${posts([70, 120, 170])}${guide(200, 58, 226, 58)}${dim(218, 60, 218, PLATE - 2)}${text(212, 100, 'lift', 'end')}`),
  minDensity: svg(`${plate()}${part(60, 180, 58)}${posts([76, 120, 164])}${guide(76, 58, 76, 104)}${guide(120, 58, 120, 104)}${dim(78, 100, 118, 100)}${text(98, 94, 'fewest')}${note('the fewest supports, on small areas')}`),
  maxDensity: svg(`${plate()}${part(24, 216)}${posts([36, 54, 72, 90, 108, 126, 144, 162, 180, 198])}${guide(90, 58, 90, 104)}${guide(108, 58, 108, 104)}${dim(92, 100, 106, 100)}${text(99, 94, 'most')}${note('the most, under a big flat area: it peels hardest')}`),
  peelDensityEnabled: svg(`${plate()}<rect x="20" y="40" width="50" height="18" rx="3" class="pic-part"/><rect x="96" y="28" width="128" height="30" rx="3" class="pic-part"/>${posts([32, 58])}${posts([104, 120, 136, 152, 168, 184, 200, 216])}${text(45, 30, 'small: fewer', 'middle', 'pic-note')}${text(160, 20, 'big and flat: more', 'middle', 'pic-note')}${note('denser as an area gets bigger')}`),
  overhangAngle: svg(`${plate()}<path d="M24 24 H150 L216 88 V24 Z" class="pic-part"/>${post(190, 63, { tip: 12 })}${guide(150, 24, 222, 24)}${arc(150, 24, 30, 0, -44)}${text(186, 18, 'overhang angle')}${note('surfaces flatter than this get supports')}`),
  maxSupportAngle: svg(`${plate()}<rect x="24" y="24" width="120" height="32" rx="3" class="pic-part"/><rect x="150" y="70" width="70" height="62" class="pic-part-faint"/>${post(130, 56, { from: 70 })}${rod(130, 70, 92, PLATE, 6.4)}${guide(130, 70, 130, PLATE)}${arc(130, 70, 34, -90, -121)}${text(88, 104, 'steepest lean', 'end')}${note('how far a post may lean to get past the part')}`),
  postDiameter: svg(`${plate()}${part()}${post(120, 58, { r: 9, tip: 18, tipR: 3 })}${dim(109, 112, 131, 112)}${text(138, 116, 'post', 'start')}`),
  tipDiameter: svg(`${plate()}${part()}${post(120, 58, { r: 9, tip: 30, tipR: 5 })}${guide(115, 58, 115, 44)}${guide(125, 58, 125, 44)}<line x1="96" y1="40" x2="113" y2="40" class="pic-mark" marker-end="url(#pic-arrow)"/><line x1="144" y1="40" x2="127" y2="40" class="pic-mark" marker-end="url(#pic-arrow)"/>${text(150, 44, 'tip', 'start')}${note('how wide the tip is where it touches the part')}`),
  tipSphereDiameter: svg(`${plate()}${part()}${post(120, 58, { r: 9, tip: 32, tipR: 3 })}<circle cx="120" cy="58" r="8" class="pic-sup"/><circle cx="120" cy="58" r="8" class="pic-mark"/>${dim(108, 40, 132, 40)}${guide(112, 58, 112, 42)}${guide(128, 58, 128, 42)}${text(138, 44, 'ball', 'start')}${note('the ball where the tip meets the part')}`),
  tipSphereDepth: svg(`${plate()}<rect x="40" y="28" width="160" height="30" rx="3" class="pic-part"/>${post(80, 58, { r: 7, tip: 26, tipR: 2.5 })}<circle cx="80" cy="58" r="7" class="pic-sup"/>${post(160, 58, { r: 7, tip: 26, tipR: 2.5 })}<circle cx="160" cy="52" r="7" class="pic-sup"/><circle cx="160" cy="52" r="1.6" class="pic-mark-fill"/><circle cx="80" cy="58" r="1.6" class="pic-mark-fill"/>${guide(60, 58, 186, 58)}${dim(176, 58, 176, 52)}${text(80, 18, '0', 'middle', 'pic-text')}${text(160, 18, '+', 'middle', 'pic-text')}${note('0: centre on the surface · +: into the part · −: out')}${text(184, 50, 'depth', 'start')}`),
  tipLength: svg(`${plate()}${part()}${post(120, 58, { r: 9, tip: 34, tipR: 3 })}${guide(132, 92, 158, 92)}${dim(152, 60, 152, 90)}${text(158, 80, 'tip length', 'start')}`),
  footDiameter: svg(`${plate()}${part()}${post(120, 58, { r: 6 })}<rect x="100" y="${PLATE - 7}" width="40" height="7" rx="1" class="pic-sup"/>${dim(100, PLATE - 16, 140, PLATE - 16)}${text(148, PLATE - 12, 'foot', 'start')}${note('with the base set to Feet')}`),
  baseTaper: svg(`${plate()}${part()}${post(80, 58)}${post(160, 58, { base: 8 })}${text(80, 146, '1×', 'middle', 'pic-note')}${text(160, 146, '2.5× at the plate', 'middle', 'pic-note')}${dim(152, PLATE - 8, 168, PLATE - 8)}`),
  maxBaseReach: svg(`${plate()}<rect x="24" y="24" width="140" height="32" rx="3" class="pic-part"/><rect x="40" y="76" width="90" height="56" class="pic-part-faint"/>${post(110, 56, { from: 70 })}${rod(110, 70, 160, PLATE, 6.4)}${guide(110, 70, 110, PLATE)}${dim(112, 104, 146, 104)}${text(150, 100, 'reach', 'start')}${note('how far from under the tip a post may land')}`),
  treeSupportsEnabled: svg(`${plate()}${part()}${post(90, 58, { from: 96 })}${post(150, 58, { from: 96 })}${rod(90, 96, 118, 110, 6)}${rod(150, 96, 122, 110, 6)}<rect x="115" y="108" width="10" height="${PLATE - 108}" class="pic-sup"/><circle cx="120" cy="110" r="5" class="pic-sup"/>${post(120, 58, { from: 110 })}${note('nearby posts join one trunk')}`),
  primarySupportsEnabled: svg(`${plate()}${part(24, 216)}${posts([40, 64, 88, 112, 136, 160, 184, 208].map((x) => x))}${note('more posts under big flat areas')}`),
  braceEnabled: svg(`${plate()}${part()}${posts([70, 120, 170])}${rod(70, 116, 120, 90, 4)}${rod(120, 116, 170, 90, 4)}<line x1="70" y1="116" x2="120" y2="90" class="pic-mark"/><line x1="120" y1="116" x2="170" y2="90" class="pic-mark"/>${note('braces tie the posts together')}`),
  braceDiameter: svg(`${plate()}${part()}${posts([80, 160])}${rod(80, 112, 160, 84, 8)}${dim(118, 115, 124, 104)}${text(130, 120, 'brace', 'start')}`),
  braceInterval: svg(`${plate()}${part()}${posts([80, 160])}${rod(80, 120, 160, 104, 4)}${rod(80, 98, 160, 82, 4)}${dim(186, 106, 186, 84)}${text(192, 92, 'every', 'start')}${text(192, 104, 'n layers', 'start')}`),
  bedInterface: svg(`${plate()}<path d="M${30 + 12} ${PLATE} L30 ${PLATE - 22} L44 ${PLATE - 22} L56 ${PLATE - 6} L84 ${PLATE - 6} L96 ${PLATE - 22} L110 ${PLATE - 22} L${110 - 12} ${PLATE} Z" class="pic-sup"/><rect x="66" y="40" width="8" height="${PLATE - 46}" class="pic-sup"/><rect x="134" y="${PLATE - 6}" width="80" height="6" class="pic-sup"/><rect x="170" y="40" width="8" height="${PLATE - 46}" class="pic-sup"/>${text(70, 30, 'Skate', 'middle', 'pic-note')}${text(174, 30, 'Raft', 'middle', 'pic-note')}${note('skate: a lip to pry it off by; raft: a flat pad')}`),
  bedInterfaceThickness: svg(`${plate()}${skate()}${padPosts([95, 145])}${dim(120, PLATE - SK.pad, 120, PLATE)}${text(127, PLATE - 16, 'pad', 'start')}`),
  raftOffset: svg(`${plate()}${skate()}${padPosts([110, 150])}${guide(106, 70, 106, PLATE - SK.pad)}${dim(104, 76, SK.x0 + 2, 76)}${text(64, 70, 'past the posts')}`),
  skateRimHeight: svg(`${plate()}${skate()}${padPosts([110, 150])}${guide(6, PLATE - SK.rim, SK.x0 + 4, PLATE - SK.rim)}${dim(12, PLATE - SK.rim + 2, 12, PLATE - 2)}${text(8, PLATE - SK.rim - 6, 'rim height', 'start')}`),
  skateRimWidth: svg(`${plate()}${skate()}${padPosts([110, 150])}${dim(SK.x0 + 1, PLATE - SK.rim - 8, SK.x0 + SK.top - 1, PLATE - SK.rim - 8)}${text(SK.x0 + SK.top + 6, PLATE - SK.rim - 4, 'rim width', 'start')}`),
  raftChamferAngle: svg(`${plate()}${skate()}${padPosts([110, 150])}${guide(SK.x0 + SK.run, PLATE, SK.x0 + SK.run + 40, PLATE)}${arc(SK.x0 + SK.run, PLATE, 20, 180, 120)}${text(SK.x0 + SK.run + 26, PLATE - 16, 'edge angle', 'start')}<path d="M4 ${PLATE - 3} L${SK.x0 + SK.run - 4} ${PLATE - 3}" class="pic-mark" marker-end="url(#pic-arrow)"/>${note('the lip overhangs: a scraper slides under it')}`),
  skateLabel: svg(`${plate()}${skate()}${padPosts([110, 150])}<rect x="${SK.x0 + 3}" y="${PLATE - SK.rim - 5}" width="${SK.top - 6}" height="5" class="pic-mark-fill"/>${text(120, 42, 'BRACKET V2', 'middle', 'pic-label')}${note('the part’s name, raised along the rim’s top')}`),
  skateLabelDepth: svg(`${plate()}${skate()}${padPosts([110, 150])}<rect x="${SK.x0 + 3}" y="${PLATE - SK.rim - 9}" width="${SK.top - 6}" height="9" class="pic-mark-fill"/>${guide(SK.x0 + SK.top, PLATE - SK.rim - 9, SK.x0 + SK.top + 30, PLATE - SK.rim - 9)}${dim(SK.x0 + SK.top + 22, PLATE - SK.rim - 9, SK.x0 + SK.top + 22, PLATE - SK.rim)}${text(SK.x0 + SK.top + 28, PLATE - SK.rim - 2, 'raised by', 'start')}`),
};

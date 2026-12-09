// Paper-plane effects: planes that fly off when something is saved, the "plane storm"
// easter egg (click the logo five times, or the Konami code), and the planes of extreme
// airplane mode. How many fly depends on Settings → Calmness (core/motion.js).
import { PLANE_SVG } from './icons.js';
import { motionLevel } from '../core/motion.js';

// one plane along an arc (also used by 3D Print › Printers to drop details back in). path: an SVG
// path to fly instead of the arc (the sent plate's paper plane hands off to one, slicer/plate-fold.js);
// easing: how it speeds up and slows down along it.
export function flight({ x0, y0, x1, y1, bend = 0.35, duration = 1100, color, delay = 0, size = 26, trail = true, trailLength = 1, path = null, easing = 'cubic-bezier(.45,.05,.35,1)' }) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  // control points arc the path up and over
  const c1x = x0 + dx * 0.3;
  const c1y = y0 - Math.abs(dx) * bend;
  const c2x = x0 + dx * 0.7;
  const c2y = y1 + Math.abs(dy) * 0.2 - Math.abs(dx) * bend * 0.3;
  const d = path ?? `M ${x0} ${y0} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${x1} ${y1}`;

  const planeEl = document.createElement('div');
  planeEl.className = 'fx-plane';
  planeEl.innerHTML = PLANE_SVG;
  planeEl.style.width = `${size}px`;
  planeEl.style.height = `${size}px`;
  planeEl.style.offsetPath = `path("${d}")`;
  if (color) planeEl.style.setProperty('--fx-color', color);

  document.body.append(planeEl);
  const anim = planeEl.animate(
    [
      { offsetDistance: '0%', opacity: 0, transform: 'scale(0.6)' },
      { opacity: 1, transform: 'scale(1)', offset: 0.12 },
      { opacity: 1, offset: 0.85 },
      { offsetDistance: '100%', opacity: 0, transform: 'scale(0.9)' },
    ],
    { duration, delay, easing, fill: 'both' },
  );
  anim.finished.finally(() => planeEl.remove()).catch(() => {});
  if (trail) {
    // the trail is drawn where the plane has been: its head rides the plane's eased progress
    const t = planeTrail(d, { color, scale: trailLength });
    let live = true;
    const follow = () => {
      if (!live) return;
      const p = anim.effect?.getComputedTiming?.().progress;
      if (p != null) t.to(p * t.total);
      requestAnimationFrame(follow);
    };
    requestAnimationFrame(follow);
    anim.finished.then(
      () => { live = false; t.to(t.total); t.finish(t.total / Math.max(1, duration)); },
      () => { live = false; t.remove(); },
    );
  }
  return anim;
}

// A dotted trail along an SVG path that only shows where the plane has already flown, brightest
// right behind it and fading out with distance. to(len) moves the head (px along the path);
// finish(speed) lets the head fly on past the end at speed px/ms until the tail has faded, then
// removes it. Each dash is its own short stroke so it can have its own brightness.
const TRAIL_DASH = 3;
const TRAIL_GAP = 10; // dash + space, as the old 3 7 dasharray
const TRAIL_PEAK = 0.55;
// how far back (px along the path) a trail fades out, for a path this long; scale stretches it
// (the planes that drift across on their own have trails 4x as long)
export const trailFade = (total, scale = 1) => Math.max(120, Math.min(320, total * 0.45)) * scale;
export function planeTrail(d, { color, fadePx, scale = 1 } = {}) {
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('class', 'fx-trail');
  if (color) svg.style.setProperty('--fx-color', color);
  const measure = document.createElementNS(svgNS, 'path');
  measure.setAttribute('d', d);
  measure.setAttribute('class', 'fx-trail-measure');
  svg.append(measure);
  document.body.append(svg);
  const total = measure.getTotalLength();
  const fade = fadePx ?? trailFade(total, scale);
  const dashes = [];
  for (let s = 0; s + TRAIL_DASH <= total; s += TRAIL_GAP) {
    const a = measure.getPointAtLength(s);
    const b = measure.getPointAtLength(s + TRAIL_DASH);
    const el = document.createElementNS(svgNS, 'path');
    el.setAttribute('d', `M ${a.x.toFixed(1)} ${a.y.toFixed(1)} L ${b.x.toFixed(1)} ${b.y.toFixed(1)}`);
    el.style.opacity = '0';
    svg.append(el);
    dashes.push({ el, end: s + TRAIL_DASH, op: 0 });
  }
  measure.remove();
  let head = 0;
  let gone = false;
  const paint = () => {
    for (const dash of dashes) {
      const behind = head - dash.end;
      const k = behind < 0 ? 0 : Math.max(0, 1 - behind / fade);
      const op = Math.round(TRAIL_PEAK * k * k * 100) / 100; // eases off: bright near the plane, a long faint tail
      if (op !== dash.op) { dash.op = op; dash.el.style.opacity = String(op); }
    }
  };
  const remove = () => { gone = true; svg.remove(); };
  return {
    total,
    to(len) { if (!gone) { head = Math.max(head, len); paint(); } },
    finish(speed) {
      const v = Math.max(0.3, speed || 0, fade / 700); // a long tail still clears within about 0.7 s of landing
      return new Promise((resolve) => {
        let last = performance.now();
        const step = (now) => {
          if (gone) return resolve();
          head += (now - last) * v;
          last = now;
          paint();
          if (head - fade >= total) { remove(); resolve(); } else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });
    },
    remove,
  };
}

const STORM_COLORS = ['var(--c-home)', 'var(--c-print)', 'var(--c-laser)', 'var(--c-vendors)', 'var(--c-materials)', 'var(--brand-lavender)'];

// Planes per save, by liveliness: calm and gentle keep them parked, extreme sends a squadron.
const SAVE_PLANES = [0, 0, 1, 2, 3, 7];

// Planes take off from an element (a Save button, say) and fly off to the top right.
export function flyPlane(from, { color } = {}) {
  const level = motionLevel();
  const count = SAVE_PLANES[level] ?? 1;
  if (!count) return;
  const r = from?.getBoundingClientRect?.() ?? { left: innerWidth / 2, top: innerHeight / 2, width: 0, height: 0 };
  const x0 = r.left + r.width / 2;
  const y0 = r.top + r.height / 2;
  for (let i = 0; i < count; i += 1) {
    flight({
      x0: x0 + (i ? (Math.random() - 0.5) * 40 : 0),
      y0: y0 + (i ? (Math.random() - 0.5) * 20 : 0),
      x1: innerWidth + 40,
      y1: -40 + Math.random() * (i ? 260 : 80),
      bend: 0.15 + Math.random() * (level === 5 ? 0.5 : 0.15),
      duration: 1100 + i * 120 + Math.random() * 200,
      delay: i * 90,
      color: level === 5 ? STORM_COLORS[i % STORM_COLORS.length] : color,
      size: i ? 18 + Math.random() * 10 : 26,
      trail: i < 2,
    });
  }
}

export function planeStorm(count = 28) {
  const level = motionLevel();
  if (!level) return;
  count = Math.round(count * (level === 5 ? 2 : level === 4 ? 1.4 : 1));
  for (let i = 0; i < count; i += 1) {
    const fromLeft = Math.random() < 0.7;
    const y0 = innerHeight * (0.35 + Math.random() * 0.75);
    flight({
      x0: fromLeft ? -40 : innerWidth * Math.random(),
      y0: fromLeft ? y0 : innerHeight + 40,
      x1: innerWidth + 60,
      y1: innerHeight * Math.random() * 0.6 - 60,
      bend: 0.1 + Math.random() * 0.4,
      duration: 1400 + Math.random() * 1600,
      delay: Math.random() * 1400,
      color: STORM_COLORS[i % STORM_COLORS.length],
      size: 18 + Math.random() * 22,
      trail: i % 3 === 0,
    });
  }
}

// A small plane from a point (extreme airplane mode: every click launches one).
export function launchFrom(x, y) {
  if (motionLevel() < 5) return;
  const angle = -Math.PI / 2 + (Math.random() - 0.5) * 1.6;
  const reach = 260 + Math.random() * 260;
  flight({
    x0: x,
    y0: y,
    x1: x + Math.cos(angle) * reach,
    y1: y + Math.sin(angle) * reach,
    bend: 0.3 + Math.random() * 0.4,
    duration: 700 + Math.random() * 400,
    color: STORM_COLORS[Math.floor(Math.random() * STORM_COLORS.length)],
    size: 14 + Math.random() * 8,
    trail: false,
  });
}

// Little planes drift across now and then. How often depends on Calmness: never when calm or
// gentle, about once a minute on Normal, every few seconds in extreme airplane mode.
const AMBIENT_EVERY = [null, null, [25, 55], [12, 30], [6, 15], [3, 7]]; // seconds, min-max
let ambientTimer = null;

export function startAmbientPlanes() {
  if (ambientTimer) return;
  const schedule = (first = false) => {
    const range = AMBIENT_EVERY[motionLevel()];
    const [lo, hi] = range ?? [20, 20]; // when calm, just check again later
    const delay = (first ? lo / 2 : lo + Math.random() * (hi - lo)) * 1000;
    ambientTimer = setTimeout(() => {
      if (AMBIENT_EVERY[motionLevel()] && !document.hidden) ambientPlane();
      schedule();
    }, delay);
  };
  schedule(true);
}

// One plane drifting across the screen.
export function ambientPlane() {
  const level = motionLevel();
  if (level < 2) return;
  const leftToRight = Math.random() < 0.6;
  const yStart = 80 + Math.random() * (innerHeight - 160);
  flight({
    x0: leftToRight ? -40 : innerWidth + 40,
    y0: yStart,
    x1: leftToRight ? innerWidth + 40 : -40,
    y1: Math.max(60, yStart - 120 + Math.random() * 240),
    bend: 0.05 + Math.random() * 0.15,
    duration: 3200 + Math.random() * 2600,
    color: level === 5 ? STORM_COLORS[Math.floor(Math.random() * STORM_COLORS.length)] : 'var(--brand-lavender)',
    size: level === 5 ? 18 + Math.random() * 16 : 12 + Math.random() * 8,
    trail: level === 5 ? Math.random() < 0.5 : Math.random() < 0.7,
    trailLength: 4,
  });
}

// Konami code: up up down down left right left right b a
const KONAMI = ['ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ArrowLeft', 'ArrowRight', 'b', 'a'];
export function watchKonami(callback) {
  let i = 0;
  window.addEventListener('keydown', (e) => {
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    i = key === KONAMI[i] ? i + 1 : key === KONAMI[0] ? 1 : 0;
    if (i === KONAMI.length) {
      i = 0;
      callback();
    }
  });
}

// Sent to a printer: the FDM build plate lifts off the stage as a sheet of paper with the plate printed
// on it and is folded, fold by fold, into a paper airplane (the classic dart): creased down the middle,
// the top corners folded in to the crease, the new edges folded in again, folded in half, the wings
// folded down. Then it's thrown to the Printers tab, which lights up as it lands.
//
// Drawn with three.js in a see-through layer over the window. The sheet is cut into flat pieces along
// the fold lines; a fold turns the pieces on one side of its line half a turn about it, and they land
// on top of the stack the way paper does (the last piece under is the first on top). The last two
// folds are turns in 3D about the middle crease and the wing creases.
//
// How much plays follows Settings → Calmness (core/motion.js): Calm only lights the tab; Gentle folds
// the sheet in half (no crease, no wings) and slides it there; Normal and up fold the whole plane and
// throw it. If WebGL isn't there, the old fold (two halves of a picture) plays instead.
import { motionLevel } from '../core/motion.js';
import { flight, planeTrail, trailFade } from '../ui/fx.js';

let H = 2.8;            // the sheet: x from -1 to 1, y from 0 (the tail) to H (the nose): A4, or the plate's shape
const EPS = 0.0035;     // how far apart the layers of paper sit (sheet units)
const WING = 0.4;       // where the wings fold, out from the middle at the tail
const PAPER = '#f7f6f1';
const PAPER_BACK = '#ebe8df';
const PLATE_BACK = '#b8bdc6'; // a build plate's steel back
const LIGHT = [-0.35, 0.55, 0.76]; // from the top left, toward the screen

let THREE = null;
const wait = (anim) => anim.finished.catch(() => {});

function land(target) {
  if (!target) return;
  target.classList.remove('plane-landed');
  void target.offsetWidth; // restart the animation
  target.classList.add('plane-landed');
  setTimeout(() => target.classList.remove('plane-landed'), 1100);
}

// from: the stage element; target: the tab it flies to (Printers or Queue).
// grab: the plate itself (plate-view.js grab(): a picture straight down onto it and the stage's camera);
// the fold then starts exactly where the plate is drawn, and onLift() is called the moment it leaves
// the stage (hide the stage's plate then). Without it, image: a picture of the stage, printed on paper.
// slot: { k, n } when n plates fold at once (Queue all plates): each is folded in its own place across the
// stage, smaller, so the planes don't sit on top of each other.
// Returns true when the plate was lifted off (onLift was called).
export async function foldPlateTo(from, target, { image, grab, onLift, color = 'var(--c-print)', slot = { k: 0, n: 1 } } = {}) {
  const level = motionLevel();
  if (level === 0 || !from) {
    land(target);
    return false;
  }
  let lifted = false;
  const lift = () => {
    lifted = true;
    onLift?.();
  };
  // without the plate itself, the stage under the sheet dims while it's folded
  if (!grab) from.classList.add('folding');
  try {
    THREE ??= await import('/vendor/three/three.module.js');
    await paperPlane(from, target, { image, grab, color, level, onLift: lift, slot });
  } catch (err) {
    console.warn('[fold] no paper plane:', err?.message ?? err);
    await cssFold(from, target, { image: image ?? grab?.image, color, level });
  } finally {
    from.classList.remove('folding');
  }
  return lifted;
}

// The wind that brings the next plate: a few streaks across the stage (like the Printers board's gust).
export function gustAcross(el) {
  if (!el || motionLevel() === 0) return;
  const w = el.clientWidth;
  for (let i = 0; i < 7; i += 1) {
    const streak = document.createElement('span');
    streak.className = 'stage-gust';
    Object.assign(streak.style, { top: `${12 + Math.random() * 76}%`, width: `${22 + Math.random() * 30}%` });
    el.append(streak);
    streak.animate(
      [{ transform: 'translateX(-110%)', opacity: 0 }, { opacity: 0.85, offset: 0.3 }, { transform: `translateX(${w * 1.15}px)`, opacity: 0 }],
      { duration: 420 + Math.random() * 260, delay: i * 70 + Math.random() * 80, easing: 'cubic-bezier(.4,0,.6,1)', fill: 'both' },
    ).finished.finally(() => streak.remove()).catch(() => {});
  }
}

// ---- the sheet's pieces ---------------------------------------------------------------------------
// A piece: flat (where it lies now, folded flat, in sheet units), uv (where it was on the sheet, for
// the picture), layer (stacking order).
const side = (L, q) => L.d[0] * (q[1] - L.p[1]) - L.d[1] * (q[0] - L.p[0]); // > 0: left of the line
const centroid = (poly) => poly.reduce((s, q) => [s[0] + q[0] / poly.length, s[1] + q[1] / poly.length], [0, 0]);
const area2 = (poly) => poly.reduce((s, q, i) => { const r = poly[(i + 1) % poly.length]; return s + q[0] * r[1] - r[0] * q[1]; }, 0);
const line = (p, q) => {
  const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
  return { p, d: [(q[0] - p[0]) / len, (q[1] - p[1]) / len] };
};

// cut a piece along a line: [the part left of it, the part right of it] (null when there's none)
function cut(f, L) {
  const parts = [{ flat: [], uv: [] }, { flat: [], uv: [] }];
  const n = f.flat.length;
  for (let i = 0; i < n; i += 1) {
    const a = f.flat[i];
    const b = f.flat[(i + 1) % n];
    const sa = side(L, a);
    const sb = side(L, b);
    if (sa >= -1e-9) { parts[0].flat.push(a); parts[0].uv.push(f.uv[i]); }
    if (sa <= 1e-9) { parts[1].flat.push(a); parts[1].uv.push(f.uv[i]); }
    if ((sa > 1e-9 && sb < -1e-9) || (sa < -1e-9 && sb > 1e-9)) {
      const t = sa / (sa - sb);
      const ua = f.uv[i];
      const ub = f.uv[(i + 1) % n];
      const q = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      const uq = [ua[0] + (ub[0] - ua[0]) * t, ua[1] + (ub[1] - ua[1]) * t];
      for (const part of parts) { part.flat.push(q); part.uv.push(uq); }
    }
  }
  return parts.filter((part) => part.flat.length >= 3 && Math.abs(area2(part.flat)) > 1e-7);
}

function mirror(q, L) {
  const v = [q[0] - L.p[0], q[1] - L.p[1]];
  const along = v[0] * L.d[0] + v[1] * L.d[1];
  return [L.p[0] + 2 * along * L.d[0] - v[0], L.p[1] + 2 * along * L.d[1] - v[1]];
}

async function paperPlane(from, target, { image, grab, color, level, onLift, slot = { k: 0, n: 1 } }) {
  const T = THREE;
  const slow = Number(globalThis.__hangarFoldSlow) || 1; // smoke tests: slow it down to look at it
  const full = level >= 2;
  const W = innerWidth;
  const Hpx = innerHeight;
  const r = from.getBoundingClientRect();
  const t = target?.getBoundingClientRect?.() ?? { left: W - 60, top: 20, width: 40, height: 20 };

  // the sheet's shape: the plate's own when it was grabbed (its long side the plane's length), else A4
  const bedW = grab?.bed.width ?? 0;
  const bedD = grab?.bed.depth ?? 0;
  const along = bedW >= bedD; // the nose points along the plate's width (X)
  H = grab ? (2 * Math.max(bedW, bedD)) / Math.min(bedW, bedD) : 2.8;

  // ---- the layer over the window ----
  const canvas = document.createElement('canvas');
  canvas.className = 'fold-layer';
  document.body.append(canvas);
  const renderer = new T.WebGLRenderer({ canvas, alpha: true, antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  renderer.setSize(W, Hpx, false);
  renderer.outputColorSpace = T.SRGBColorSpace;
  const scene = new T.Scene();
  // Grabbed: the stage's own camera, its view stretched over the whole window, so the sheet is drawn
  // exactly where the plate was. Else a camera that sees CSS pixels at z = 0.
  let camera;
  let depth; // how far in front of the camera the folding happens
  let mid; // the screen point the camera looks through (the stage's middle, or the window's)
  let pxHeight; // the screen height the camera's view angle covers
  if (grab) {
    const c = grab.camera;
    camera = new T.PerspectiveCamera(c.fov, c.aspect, c.near, c.far);
    camera.position.fromArray(c.position);
    camera.quaternion.fromArray(c.quaternion);
    camera.setViewOffset(c.rect.width, c.rect.height, -c.rect.left, -c.rect.top, W, Hpx);
    camera.updateProjectionMatrix();
    depth = camera.position.distanceTo(new T.Vector3(bedW / 2, bedD / 2, 0));
    mid = [c.rect.left + c.rect.width / 2, c.rect.top + c.rect.height / 2];
    pxHeight = c.rect.height;
  } else {
    const fov = 28;
    depth = Hpx / 2 / Math.tan((fov / 2) * (Math.PI / 180));
    camera = new T.PerspectiveCamera(fov, W / Hpx, depth / 20, depth * 6);
    camera.position.set(0, 0, depth);
    camera.lookAt(0, 0, 0);
    mid = [W / 2, Hpx / 2];
    pxHeight = Hpx;
  }
  camera.updateMatrixWorld();
  // "the screen": a frame facing the camera at that depth, in CSS pixels from mid (y up)
  const screen = new T.Group();
  screen.position.copy(camera.position).add(new T.Vector3(0, 0, -depth).applyQuaternion(camera.quaternion));
  screen.quaternion.copy(camera.quaternion);
  screen.scale.setScalar((2 * depth * Math.tan((camera.fov / 2) * (Math.PI / 180))) / pxHeight);
  scene.add(screen);
  screen.updateMatrixWorld();
  const toWorld = (x, y) => [x - mid[0], mid[1] - y];

  // ---- the sheet's picture ----
  const texCanvas = document.createElement('canvas');
  texCanvas.width = 512;
  texCanvas.height = Math.round((512 * H) / 2);
  const g = texCanvas.getContext('2d');
  g.fillStyle = PAPER;
  g.fillRect(0, 0, texCanvas.width, texCanvas.height);
  const img = new Image();
  if (grab?.image || image) {
    img.src = grab?.image ?? image;
    await img.decode().catch(() => {});
  }
  if (grab && img.naturalWidth) {
    // the plate as it is, straight down: its colors and the parts on it. The sheet's x runs front to
    // back across the plate, its y (tail to nose) along the plate's long side.
    const tw = texCanvas.width;
    const th = texCanvas.height;
    if (along) g.setTransform(0, -th / img.naturalWidth, tw / img.naturalHeight, 0, 0, th);
    else g.setTransform(tw / img.naturalWidth, 0, 0, th / img.naturalHeight, 0, 0);
    g.drawImage(img, 0, 0);
    g.setTransform(1, 0, 0, 1, 0, 0);
  } else if (img.naturalWidth) {
    // a picture of the stage, printed faintly on paper, like ink (its dark background would read as holes)
    const pad = texCanvas.width * 0.1;
    const boxW = texCanvas.width - 2 * pad;
    const boxH = texCanvas.height - 2 * pad;
    const k = Math.max(boxW / img.naturalWidth, boxH / img.naturalHeight);
    const w = img.naturalWidth * k;
    const hh = img.naturalHeight * k;
    g.save();
    g.beginPath();
    g.rect(pad, pad, boxW, boxH);
    g.clip();
    g.filter = 'grayscale(0.35) contrast(1.15)';
    g.drawImage(img, (texCanvas.width - w) / 2, (texCanvas.height - hh) / 2, w, hh);
    g.filter = 'none';
    g.globalCompositeOperation = 'screen';
    g.fillStyle = 'rgba(232, 230, 222, 0.78)';
    g.fillRect(pad, pad, boxW, boxH);
    g.restore();
    g.strokeStyle = 'rgba(90, 86, 76, 0.18)';
    g.lineWidth = 2;
    g.strokeRect(pad, pad, boxW, boxH);
  }
  const texture = new T.CanvasTexture(texCanvas);
  texture.colorSpace = T.SRGBColorSpace;
  texture.anisotropy = 4;
  const backColor = grab ? PLATE_BACK : PAPER_BACK;

  // root: the sheet's middle; paper: the sheet in sheet units (x -1..1, y 0..H)
  const root = new T.Group();
  const paper = new T.Group();
  const n = Math.max(1, slot.n);
  // several at once: each in a column of the stage, no wider than most of it
  const sheetH = n > 1
    ? Math.max(120, Math.min(560, r.height * 0.6, ((r.width / n) * 0.8 * H) / 2))
    : Math.max(240, Math.min(560, r.height * 0.78));
  const across = n > 1 ? (slot.k - (n - 1) / 2) * (r.width / n) : 0; // its column's middle, from the stage's
  const unit = sheetH / H; // CSS pixels per sheet unit, once it's off the plate
  root.add(paper);
  let start;
  let mm = 0; // plate mm per sheet unit, while it’s on the plate
  if (grab) {
    // on the plate, the size of the plate: the nose toward +X (or +Y), the picture side up
    mm = Math.min(bedW, bedD) / 2;
    paper.scale.setScalar(mm);
    paper.position.set(0, (-H / 2) * mm, 0);
    root.position.set(bedW / 2, bedD / 2, 0);
    if (along) root.rotation.z = -Math.PI / 2;
    scene.add(root);
    start = [across, 0];
  } else {
    paper.scale.setScalar(unit);
    paper.position.set(0, (-H / 2) * unit, 0);
    screen.add(root);
    start = toWorld(r.left + r.width / 2, r.top + r.height / 2);
    root.position.set(start[0], start[1], 0);
  }

  const edgeMat = new T.LineBasicMaterial({ color: 0x5a564c, transparent: true, opacity: 0.28 });
  let pieces = [{ flat: [[-1, 0], [1, 0], [1, H], [-1, H]], uv: [[0, 0], [1, 0], [1, 1], [0, 1]], layer: 0 }];

  function build(f) {
    if (f.group) {
      paper.remove(f.group);
      f.group.traverse((o) => o.geometry?.dispose());
    }
    const n = f.flat.length;
    const z = f.layer * EPS;
    const pos = [];
    const uv = [];
    for (let i = 1; i < n - 1; i += 1) for (const k of [0, i, i + 1]) { pos.push(f.flat[k][0], f.flat[k][1], z); uv.push(...f.uv[k]); }
    const geo = new T.BufferGeometry();
    geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
    f.front ??= new T.MeshBasicMaterial({ map: texture, side: T.FrontSide });
    f.back ??= new T.MeshBasicMaterial({ color: backColor, side: T.BackSide });
    const group = new T.Group();
    group.add(new T.Mesh(geo, f.front), new T.Mesh(geo, f.back));
    for (const dz of [EPS * 0.35, -EPS * 0.35]) {
      const pts = [];
      for (const q of f.flat) pts.push(q[0], q[1], z + dz);
      const lg = new T.BufferGeometry();
      lg.setAttribute('position', new T.Float32BufferAttribute(pts, 3));
      group.add(new T.LineLoop(lg, edgeMat));
    }
    group.matrixAutoUpdate = false;
    f.group = group;
    f.facing = area2(f.flat) > 0 ? 1 : -1; // its picture side faces +z (or, folded over, -z)
    paper.add(group);
  }
  for (const f of pieces) build(f);

  function drop(f) {
    if (!f.group) return;
    paper.remove(f.group);
    f.group.traverse((o) => o.geometry?.dispose());
    f.front?.dispose();
    f.back?.dispose();
  }
  // cut the pieces a line goes through; the halves are new pieces (their own look), the rest stay
  function recut(L) {
    pieces = pieces.flatMap((f) => {
      const parts = cut(f, L);
      if (parts.length < 2) return [f];
      drop(f);
      return parts.map((p) => ({ flat: p.flat, uv: p.uv, layer: f.layer }));
    });
    for (const f of pieces) if (!f.group) build(f);
  }

  // light: each piece a little darker the more it turns away from the light (paper, not plastic)
  const light = new T.Vector3(...LIGHT).normalize();
  const nm = new T.Matrix3();
  const nv = new T.Vector3();
  let fade = 1;
  function render() {
    scene.updateMatrixWorld(true);
    for (const f of pieces) {
      nm.getNormalMatrix(f.group.matrixWorld);
      nv.set(0, 0, f.facing).applyMatrix3(nm).normalize(); // the picture side's normal
      const lit = nv.dot(light);
      f.front.color.setScalar(0.72 + 0.28 * Math.max(0, lit));
      f.back.color.set(backColor).multiplyScalar(0.72 + 0.28 * Math.max(0, -lit));
      for (const m of [f.front, f.back]) {
        m.transparent = fade < 1;
        m.opacity = fade;
      }
    }
    edgeMat.opacity = 0.28 * fade;
    renderer.render(scene, camera);
  }

  const easeInOut = (x) => (x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2);
  const tween = (ms, fn, ease = easeInOut) => new Promise((resolve) => {
    const t0 = performance.now();
    const dur = ms * slow;
    const step = (now) => {
      const k = Math.min(1, (now - t0) / dur);
      fn(ease(k), k);
      render();
      if (k < 1) requestAnimationFrame(step);
      else resolve();
    };
    requestAnimationFrame(step);
  });
  const about = (point, axis, angle) => new T.Matrix4().makeTranslation(point.x, point.y, point.z)
    .multiply(new T.Matrix4().makeRotationAxis(axis.clone().normalize(), angle))
    .multiply(new T.Matrix4().makeTranslation(-point.x, -point.y, -point.z));

  // a flat fold (or several at once, on parts that don't meet): every piece on `ref`'s side of each
  // line turns half a turn about it, up toward the screen, and lands on top. back: turn and come back
  // (a crease) instead of staying folded.
  async function fold(folds, ms, { back = false } = {}) {
    for (const F of folds) recut(F.L);
    const top = Math.max(...pieces.map((f) => f.layer));
    const moving = [];
    for (const F of folds) {
      const s = Math.sign(side(F.L, F.ref));
      const set = pieces.filter((f) => Math.sign(side(F.L, centroid(f.flat))) === s);
      const highest = Math.max(...set.map((f) => f.layer));
      // the turn that lifts this side toward the screen
      const n = s > 0 ? [-F.L.d[1], F.L.d[0]] : [F.L.d[1], -F.L.d[0]];
      const up = F.L.d[0] * n[1] - F.L.d[1] * n[0] > 0 ? 1 : -1;
      const axis = new T.Vector3(F.L.d[0] * up, F.L.d[1] * up, 0);
      for (const f of set) {
        const layer = back ? f.layer : top + 1 + (highest - f.layer);
        moving.push({ f, F, axis, layer, at: new T.Vector3(F.L.p[0], F.L.p[1], ((layer + f.layer) / 2) * EPS) });
      }
    }
    await tween(ms, (k) => {
      const a = back ? Math.sin(k * Math.PI) * Math.PI * 0.8 : k * Math.PI;
      for (const m of moving) m.f.group.matrix.copy(about(m.at, m.axis, a));
    });
    if (back) {
      for (const m of moving) m.f.group.matrix.identity();
      return;
    }
    for (const m of moving) {
      m.f.flat = m.f.flat.map((q) => mirror(q, m.F.L));
      m.f.layer = m.layer;
      build(m.f);
    }
  }

  const tx = t.left + t.width / 2;
  const ty = t.top + t.height / 2;
  const end = toWorld(tx, ty);
  const heading0 = Math.atan2(-(end[0] - start[0]), end[1] - start[1]);
  const present = (heading, pitch = -0.95, roll = 0) => new T.Quaternion()
    .setFromAxisAngle(new T.Vector3(0, 0, 1), heading)
    .multiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), pitch))
    .multiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), roll));

  try {
    // 1. the plate lifts off. Grabbed: it rises off the stage toward you, turning to face you, and the
    //    stage's own plate is gone from under it. Else the sheet fades in where the stage is.
    if (grab) {
      fade = 1;
      root.updateMatrixWorld(true);
      const a = { p: new T.Vector3(), q: new T.Quaternion(), s: new T.Vector3() };
      const b = { p: new T.Vector3(), q: new T.Quaternion(), s: new T.Vector3() };
      root.matrixWorld.decompose(a.p, a.q, a.s);
      const ends = new T.Matrix4().compose(new T.Vector3(across, 0, 0), new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 0, 1), (-3 * Math.PI) / 180), new T.Vector3().setScalar(unit / mm));
      screen.matrixWorld.clone().multiply(ends).decompose(b.p, b.q, b.s);
      const rise = new T.Vector3(0, 0, Math.min(bedW, bedD) * 0.35); // up off the plate first
      let lifted = false;
      await tween(560, (k) => {
        root.position.lerpVectors(a.p, b.p, k).addScaledVector(rise, Math.sin(k * Math.PI));
        root.quaternion.slerpQuaternions(a.q, b.q, k);
        root.scale.lerpVectors(a.s, b.s, k);
        if (!lifted) {
          lifted = true;
          onLift?.();
        }
      });
      screen.attach(root);
      // from here on, CSS pixels: the paper's scale takes over from the root's
      paper.scale.setScalar(unit);
      paper.position.set(0, (-H / 2) * unit, 0);
      root.scale.setScalar(1);
      root.position.z = 0;
    } else {
      await tween(360, (k) => {
        fade = k;
        root.scale.setScalar(1.12 - 0.12 * k);
        root.rotation.z = (-3 * Math.PI / 180) * k;
      });
    }
    const crease = line([0, 0], [0, H]);
    // 2. creased down the middle
    if (full) await fold([{ L: crease, ref: [0.5, 1] }], 440, { back: true });
    else recut(crease);
    // 3. the top corners to the crease
    await fold([
      { L: line([0, H], [-1, H - 1]), ref: [-0.9, H - 0.05] },
      { L: line([0, H], [1, H - 1]), ref: [0.9, H - 0.05] },
    ], 460);
    // 4. the new edges to the crease again
    const t225 = Math.tan(Math.PI / 8);
    await fold([
      { L: line([0, H], [-1, H - 1 / t225]), ref: [-0.95, H - 1.2] },
      { L: line([0, H], [1, H - 1 / t225]), ref: [0.95, H - 1.2] },
    ], 460);

    // 5. folded in half (each half stands up off the crease) while it turns to show itself
    const wingL = line([0, H], [-WING, 0]);
    const wingR = line([0, H], [WING, 0]);
    if (full) {
      recut(wingL);
      recut(wingR);
    }
    const yAxis = new T.Vector3(0, 1, 0);
    const origin = new T.Vector3();
    for (const f of pieces) {
      const c = centroid(f.flat);
      f.half = c[0] < 0 ? 1 : -1; // the left half turns up one way, the right the other
      f.wing = full && (f.half > 0 ? side(wingL, c) < 0 : side(wingR, c) > 0);
    }
    const halfTurn = (84 * Math.PI) / 180;
    const q0 = root.quaternion.clone();
    const q1 = present(heading0);
    const s0 = root.scale.x;
    await tween(520, (k) => {
      for (const f of pieces) f.group.matrix.copy(about(origin, yAxis, f.half * halfTurn * k));
      root.quaternion.slerpQuaternions(q0, q1, k);
      root.scale.setScalar(s0 + (0.62 - s0) * k);
    });

    // 6. the wings fold down, out from the keel, a little up at the tips
    if (full) {
      const roots = {};
      for (const h of [1, -1]) {
        const turn = new T.Matrix4().makeRotationAxis(yAxis, h * halfTurn);
        const a = new T.Vector3(0, H, 0);
        const b = new T.Vector3(h > 0 ? -WING : WING, 0, 0).applyMatrix4(turn);
        // which way is "down and out": try a little turn and keep the one that moves the wing outward
        const probe = new T.Vector3(h > 0 ? -0.9 : 0.9, 0.6, 0).applyMatrix4(turn);
        const axis = b.clone().sub(a).normalize();
        const tried = probe.clone().applyMatrix4(about(a, axis, 0.2));
        const out = Math.sign(tried.x - probe.x) === (h > 0 ? -1 : 1) ? 1 : -1;
        roots[h] = { a, axis, out, turn };
      }
      const wingTurn = (76 * Math.PI) / 180;
      await tween(420, (k) => {
        for (const f of pieces) {
          if (!f.wing) continue;
          const w = roots[f.half];
          f.group.matrix.copy(about(w.a, w.axis, w.out * wingTurn * k).multiply(w.turn));
        }
      });
      // a breath before the throw
      await tween(160, (k) => { root.position.y = start[1] + Math.sin(k * Math.PI) * 6; });
    }

    // 7. thrown to the Printers tab
    if (!full) {
      // Gentle: slides there, smaller and smaller
      const p0 = root.position.clone();
      await tween(560, (k) => {
        root.position.set(p0.x + (end[0] - p0.x) * k, p0.y + (end[1] - p0.y) * k, 0);
        root.scale.setScalar(0.62 * (1 - 0.9 * k));
        fade = k > 0.8 ? 1 - (k - 0.8) / 0.2 : 1;
      });
      land(target);
      return;
    }
    // An easy glide off, not a throw: along a long, gentle curve like the little planes that drift
    // across the window (ui/fx.js flight), getting smaller, until it is one of them, and that little
    // plane carries on along the rest of the same curve to the tab, its dotted trail behind it.
    const scr = (q) => [q[0] + mid[0], mid[1] - q[1]]; // our pixels (y up) → the screen's (y down)
    const loc = (p) => [p[0] - mid[0], mid[1] - p[1]];
    const a0 = scr(start);
    const b0 = scr(end);
    const dx = b0[0] - a0[0];
    const dy = b0[1] - a0[1];
    const bend = level >= 5 ? 0.4 : 0.2;
    // the curve the way fx.js flight draws its arcs (screen coordinates), a little lift at the start
    const C = [a0, [a0[0] + dx * 0.3, a0[1] - Math.abs(dx) * bend - 30], [a0[0] + dx * 0.7, b0[1] + Math.abs(dy) * 0.2 - Math.abs(dx) * bend * 0.3], b0];
    const lerp2 = (a, b, k) => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
    const at = (u) => {
      const v = 1 - u;
      return [0, 1].map((i) => v * v * v * C[0][i] + 3 * v * v * u * C[1][i] + 3 * v * u * u * C[2][i] + u * u * u * C[3][i]);
    };
    const tangent = (u) => {
      const v = 1 - u;
      return [0, 1].map((i) => 3 * v * v * (C[1][i] - C[0][i]) + 6 * v * u * (C[2][i] - C[1][i]) + 3 * u * u * (C[3][i] - C[2][i]));
    };
    // where the little plane takes over, and the curve cut there (de Casteljau): its half and ours
    const handoff = 0.45;
    const c01 = lerp2(C[0], C[1], handoff);
    const c12 = lerp2(C[1], C[2], handoff);
    const c23 = lerp2(C[2], C[3], handoff);
    const c012 = lerp2(c01, c12, handoff);
    const c123 = lerp2(c12, c23, handoff);
    const cut = lerp2(c012, c123, handoff);
    const d = (pts) => `M ${pts[0].join(' ')} C ${pts[1].join(' ')}, ${pts[2].join(' ')}, ${pts[3].join(' ')}`;
    // our half's dotted trail, drawn behind us as we go (the little plane draws its own): arc length
    // along the curve at each u, so the trail's head can sit where we are
    const arc = [0];
    for (let i = 1, p = at(0); i <= 128; i++) {
      const q = at(i / 128);
      arc.push(arc[i - 1] + Math.hypot(q[0] - p[0], q[1] - p[1]));
      p = q;
    }
    const arcAt = (u) => {
      const x = Math.max(0, Math.min(1, u)) * 128;
      const i = Math.min(127, Math.floor(x));
      return arc[i] + (arc[i + 1] - arc[i]) * (x - i);
    };
    const trail = planeTrail(d([C[0], c01, c012, cut]), { color, fadePx: trailFade(arc[128]) });
    const toTrail = trail.total / Math.max(1, arcAt(handoff)); // the SVG's measure vs ours
    // small enough at the handoff to pass for the little plane (it's drawn about 34 px)
    const s1 = Math.max(0.05, Math.min(0.3, 44 / (0.6 * sheetH)));
    const glide = (x) => x * x * (2 - x); // eases off the hand, then flies on at speed
    const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
    let lastHeading = heading0;
    await tween(1300, (k) => {
      const u = handoff * glide(k);
      trail.to(arcAt(u) * toTrail);
      const q = loc(at(u));
      const tv = tangent(Math.max(0.01, u));
      // the nose along the curve (our y is up), turning into it from where it pointed at first
      const along = Math.atan2(-tv[0], -tv[1]);
      const blend = Math.min(1, k / 0.25);
      const heading = heading0 + wrap(along - heading0) * blend * blend * (3 - 2 * blend);
      const turn = wrap(heading - lastHeading);
      lastHeading = heading;
      root.position.set(q[0], q[1], 0);
      root.quaternion.copy(present(heading, -0.95 - 0.2 * k, Math.max(-0.45, Math.min(0.45, -turn * 14)) + Math.sin(k * Math.PI * 2) * 0.05));
      root.scale.setScalar(0.62 + (s1 - 0.62) * k ** 0.8);
    }, (x) => x);
    // the little plane takes it from here; ours fades as it rides along with it
    const anim = flight({ path: d([cut, c123, c23, C[3]]), duration: 1700 * slow, color, size: 34, trail: true, easing: 'cubic-bezier(.3,.45,.4,1)' });
    anim.finished.then(() => land(target)).catch(() => land(target));
    // our trail keeps fading as the little plane flies on along the rest of the curve
    const rest = (arc[128] - arcAt(handoff)) * toTrail;
    let following = true;
    const follow = () => {
      if (!following) return;
      const p = anim.effect?.getComputedTiming?.().progress;
      if (p != null) trail.to(trail.total + p * rest);
      requestAnimationFrame(follow);
    };
    requestAnimationFrame(follow);
    anim.finished.catch(() => {}).finally(() => { following = false; trail.finish(rest / (1700 * slow)); });
    const icon = anim.effect?.target;
    await tween(240, (k) => {
      const b = icon?.getBoundingClientRect?.();
      if (b?.width) {
        const q = loc([b.left + b.width / 2, b.top + b.height / 2]);
        root.position.set(q[0], q[1], 0);
      }
      fade = 1 - k;
    }, (x) => x);
  } finally {
    for (const f of pieces) f.group?.traverse((o) => o.geometry?.dispose());
    for (const f of pieces) { f.front?.dispose(); f.back?.dispose(); }
    edgeMat.dispose();
    texture.dispose();
    renderer.dispose();
    renderer.forceContextLoss?.();
    canvas.remove();
  }
}

// ---- without WebGL: the old fold, a picture in two halves -------------------------------------------
async function cssFold(from, target, { image, color, level }) {
  const r = from.getBoundingClientRect();
  const t = target?.getBoundingClientRect?.() ?? { left: innerWidth - 60, top: 20, width: 40, height: 20 };
  const size = Math.round(Math.max(120, Math.min(r.width, r.height) * 0.55));
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  const sheet = document.createElement('div');
  sheet.className = 'fold-sheet';
  Object.assign(sheet.style, { left: `${cx - size / 2}px`, top: `${cy - size / 2}px`, width: `${size}px`, height: `${size}px`, '--fold-color': color });
  const half = (which) => {
    const el = document.createElement('div');
    el.className = `fold-half ${which}`;
    const front = document.createElement('div');
    front.className = 'fold-face front';
    if (image) {
      front.style.backgroundImage = `url("${image}")`;
      front.style.backgroundSize = `${size}px ${size}px`;
      front.style.backgroundPosition = which === 'left' ? '0 0' : `-${size / 2}px 0`;
    }
    const back = document.createElement('div');
    back.className = 'fold-face back';
    el.append(front, back);
    return el;
  };
  const left = half('left');
  sheet.append(left, half('right'));
  document.body.append(sheet);
  await wait(sheet.animate(
    [{ transform: `scale(${Math.max(r.width, r.height) / size})`, opacity: 0, borderRadius: '18px' }, { transform: 'scale(1) rotate(-3deg)', opacity: 1, borderRadius: '3px' }],
    { duration: 320, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'forwards' },
  ));
  await wait(left.animate([{ transform: 'rotateY(0deg)' }, { transform: 'rotateY(180deg)' }], { duration: 380, easing: 'cubic-bezier(.5,0,.3,1)', fill: 'forwards' }));
  const tx = t.left + t.width / 2;
  const ty = t.top + t.height / 2;
  if (level === 1) {
    await wait(sheet.animate(
      [{ transform: 'scale(1) rotate(-3deg)', opacity: 1 }, { transform: `translate(${tx - cx}px, ${ty - cy}px) scale(0.08) rotate(-30deg)`, opacity: 0.2 }],
      { duration: 520, easing: 'cubic-bezier(.4,0,.2,1)', fill: 'forwards' },
    ));
    sheet.remove();
    land(target);
    return;
  }
  const plane = sheet.animate(
    [{ transform: 'scale(1) rotate(-3deg)', opacity: 1 }, { transform: 'translateX(-12%) scale(0.16) rotate(-35deg)', opacity: 0 }],
    { duration: 300, easing: 'cubic-bezier(.5,0,.75,0)', fill: 'forwards' },
  );
  setTimeout(() => {
    const anim = flight({ x0: cx - size * 0.06, y0: cy, x1: tx, y1: ty, bend: 0.32, duration: 950, color, size: 34, trail: true });
    anim.finished.then(() => land(target)).catch(() => {});
  }, 170);
  await wait(plane);
  sheet.remove();
}

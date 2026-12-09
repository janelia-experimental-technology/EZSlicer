// The resin slicer's 3D extras: the supports EZSlicer planned (its preview answer, in screen
// millimetres with the parts already raised by the lift) and a sliced layer's image.
// Every post, tip, ball and brace is one instance of a shared shape, so hundreds stay quick.
//
// EZSlicer 0.4's engine sends each support's real shape: the post narrows from baseRadius at the
// bottom to jointRadius at the bend, a ball (jointSphereRadius) fills the bend, and the tip is a cone
// to the part. Older engines send one postRadius (and trunkScale); those draw as before.

const UP = [0, 1, 0];

// a → b as a cylinder (three's cylinders run along Y): where it is, which way, how big
function place(T, m, a, b, r) {
  const dir = new T.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  const len = dir.length();
  if (len < 1e-4) return false;
  const q = new T.Quaternion().setFromUnitVectors(new T.Vector3(...UP), dir.clone().divideScalar(len));
  m.compose(new T.Vector3((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2), q, new T.Vector3(r, len, r));
  return true;
}

// colorOf(item): a colour per instance (the Peel view), or null for the material's own
function instanced(T, geometry, material, items, set, colorOf = null) {
  if (!items.length) return null;
  const mesh = new T.InstancedMesh(geometry, material, items.length);
  const m = new T.Matrix4();
  let n = 0;
  for (const item of items) {
    if (!set(m, item)) continue;
    if (colorOf) mesh.setColorAt(n, colorOf(item));
    mesh.setMatrixAt(n++, m);
  }
  if (colorOf && mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.count = n;
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere?.();
  mesh.frustumCulled = false;
  return mesh;
}

// Cones of a few top/bottom ratios (narrower at the top), shared by every post with about that taper.
const TAPERS = [1, 1.15, 1.3, 1.5, 1.7, 2, 2.4, 3];
const nearestTaper = (k) => TAPERS.reduce((best, t) => (Math.abs(t - k) < Math.abs(best - k) ? t : best), 1);

// The base's boxes: { r: [x0, y0, x1, y1], z0, z1 } in mm. The engine's tiers (0.5), else its pad's
// strips, the pad's thickness high (0.4), else its outline box.
export function baseSlabs(raft) {
  if (!raft) return [];
  if (Array.isArray(raft.tiers) && raft.tiers.length) {
    return raft.tiers.flatMap((t) => (t.rects ?? []).map((r) => ({ r, z0: t.z0 ?? 0, z1: t.z1 ?? raft.thickness ?? 0.35 })));
  }
  const t = raft.thickness ?? 0.35;
  const rects = raft.rects?.length ? raft.rects : [[raft.x0, raft.y0, raft.x1, raft.y1]];
  return rects.map((r) => ({ r, z0: 0, z1: t }));
}

// The skate's name as bars: { x, y, z (middle), len, width, height, angle } for each line of each stroke,
// a little longer than the line so the bars join at their corners.
export function labelBars(label) {
  if (!label?.strokes?.length) return [];
  const width = 2 * (label.radius ?? 0.07);
  const z0 = label.z0 ?? 0;
  const z1 = label.z1 ?? z0 + 0.3;
  const out = [];
  for (const stroke of label.strokes) {
    for (let i = 0; i + 1 < stroke.length; i++) {
      const [ax, ay] = stroke[i];
      const [bx, by] = stroke[i + 1];
      const len = Math.hypot(bx - ax, by - ay);
      if (len < 1e-6) continue;
      out.push({ x: (ax + bx) / 2, y: (ay + by) / 2, z: (z0 + z1) / 2, len: len + width, width, height: z1 - z0, angle: Math.atan2(by - ay, bx - ax) });
    }
  }
  return out;
}

// The base's surface from the engine's field (EZSlicer 0.5.2+), or null. The field is the signed distance
// v to the outline (mm, inside > 0) on a grid. Over each point the base is solid from lo(v) to hi(v):
// a skate's bottom rises toward the lip (lo = H - v / slope: the outside leans out going up) and its top
// is the rim (H) for the rim's width, then slopes down at 45° to the pad. Points just outside the
// outline are moved onto it (along the field's slope), so the edge is smooth, not stepped by the grid.
export function baseGeometry(T, raft) {
  const f = raft?.field;
  if (!f?.data || !(f.w > 1) || !(f.h > 1)) return null;
  const bin = atob(f.data);
  const { w, h, cell } = f;
  const n = w * h;
  if (bin.length < n * 2) return null;
  const v = new Float32Array(n);
  for (let i = 0; i < n; i++) v[i] = (bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8)) * f.step - f.bias;
  const thick = raft.thickness ?? 0.35;
  const rim = (raft.rimHeight ?? 0) > thick;
  const H = rim ? raft.rimHeight : thick;
  const rimW = raft.rimWidth ?? 0;
  const slope = raft.type === 'skate' ? (raft.slope ?? 0) : 0;
  const lo = (d) => (d <= 0 ? (slope > 0 ? H : thick / 2) : slope > 0 ? Math.min(H, Math.max(0, H - d / slope)) : 0);
  const hi = (d) => (d <= 0 ? (slope > 0 ? H : thick / 2) : rim ? (d <= rimW ? H : Math.max(thick, H - (d - rimW))) : thick);
  // where the base is just a flat pad: drawn as long strips, not cell by cell
  const flatFrom = Math.max(slope * H, rim ? rimW + (H - thick) : 0) + cell;
  const pos = [];
  const index = [];
  const topOf = new Int32Array(n).fill(-1);
  const botOf = new Int32Array(n).fill(-1);
  const at = (i, j) => v[Math.min(h - 1, Math.max(0, j)) * w + Math.min(w - 1, Math.max(0, i))];
  const vertex = (k, top) => {
    const map = top ? topOf : botOf;
    if (map[k] >= 0) return map[k];
    const i = k % w;
    const j = (k - i) / w;
    let x = f.x0 + i * cell;
    let y = f.y0 + j * cell;
    const d = v[k];
    if (d <= 0) {
      // onto the outline, along the field's slope
      const gx = (at(i + 1, j) - at(i - 1, j)) / (2 * cell);
      const gy = (at(i, j + 1) - at(i, j - 1)) / (2 * cell);
      const g = Math.hypot(gx, gy);
      if (g > 1e-6) {
        const move = Math.min(-d, 1.5 * cell) / g;
        x += gx * move;
        y += gy * move;
      }
    }
    map[k] = pos.length / 3;
    pos.push(x, y, top ? hi(d) : lo(d));
    return map[k];
  };
  const quad = (a, b, c, d, up) => (up ? index.push(a, b, c, a, c, d) : index.push(a, c, b, a, d, c));
  const flatStrip = (j, i0, i1) => {
    const [xa, xb, ya, yb] = [f.x0 + i0 * cell, f.x0 + i1 * cell, f.y0 + j * cell, f.y0 + (j + 1) * cell];
    for (const [z, up] of [[thick, true], [0, false]]) {
      const b = pos.length / 3;
      pos.push(xa, ya, z, xb, ya, z, xb, yb, z, xa, yb, z);
      quad(b, b + 1, b + 2, b + 3, up);
    }
  };
  for (let j = 0; j < h - 1; j++) {
    let run = -1;
    for (let i = 0; i < w - 1; i++) {
      const k = [j * w + i, j * w + i + 1, (j + 1) * w + i + 1, (j + 1) * w + i];
      const d = k.map((q) => v[q]);
      const flat = d.every((q) => q >= flatFrom);
      if (flat) {
        if (run < 0) run = i;
        continue;
      }
      if (run >= 0) {
        flatStrip(j, run, i);
        run = -1;
      }
      if (Math.max(...d) <= 0) continue;
      // split along the diagonal whose ends are most alike, so the edge follows the outline
      const alt = Math.abs(d[0] - d[2]) > Math.abs(d[1] - d[3]);
      for (const up of [true, false]) {
        const [a, b, c, e] = k.map((q) => vertex(q, up));
        if (alt) up ? index.push(a, b, e, b, c, e) : index.push(a, e, b, b, e, c);
        else quad(a, b, c, e, up);
      }
    }
    if (run >= 0) flatStrip(j, run, w - 1);
  }
  if (!index.length) return null;
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  g.setIndex(index);
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}

// The Peel view's colours: from the fewest supports per cm² (blue) to the most (red).
const PEEL_STOPS = ['#3b82f6', '#22c55e', '#facc15', '#f97316', '#ef4444'];
export function peelColor(density, min, max) {
  const t = max > min ? Math.max(0, Math.min(1, (density - min) / (max - min))) : 0;
  const k = t * (PEEL_STOPS.length - 1);
  const i = Math.min(PEEL_STOPS.length - 2, Math.floor(k));
  const a = PEEL_STOPS[i];
  const b = PEEL_STOPS[i + 1];
  const mix = (x, y) => Math.round(parseInt(x, 16) + (parseInt(y, 16) - parseInt(x, 16)) * (k - i));
  return `#${[1, 3, 5].map((j) => mix(a.slice(j, j + 2), b.slice(j, j + 2)).toString(16).padStart(2, '0')).join('')}`;
}
export const PEEL_GRADIENT = `linear-gradient(to right, ${PEEL_STOPS.join(', ')})`;

// How hard the supports pull on the skate, for the Peel view. Each later layer's peel goes down the
// supports into the skate, and the skate's hold on the plate takes it. A post standing on the skate
// pulls with its share of the peel: the peel stress on the tips (the plan's report.peelStressMpa) times
// its tip's contact area times the tips it carries (load). That spreads over the skate about `spread`
// mm round its foot (a thin pad spreads a point pull about that far). → { feet, spread, peak } or null.
export function skatePull(preview, spread = 2) {
  const stress = preview?.report?.peelStressMpa;
  if (!(stress > 0)) return null;
  const feet = (preview.supports ?? []).filter((s) => (s.kind ?? 'bed') === 'bed').map((s) => {
    const r = s.tipRadius ?? 0.18;
    return { x: s.baseX ?? s.x, y: s.baseY ?? s.y, force: stress * Math.PI * r * r * (s.load ?? 1) };
  });
  return feet.length ? { feet, spread } : null;
}

// The pull (MPa) at a point on the skate: each foot's force spread as a gaussian `spread` mm wide.
export function pullAt(pull, x, y) {
  const s2 = pull.spread * pull.spread;
  const norm = 1 / (2 * Math.PI * s2);
  let sum = 0;
  for (const f of pull.feet) {
    const d2 = (f.x - x) ** 2 + (f.y - y) ** 2;
    if (d2 < 9 * s2) sum += f.force * norm * Math.exp(-d2 / (2 * s2));
  }
  return sum;
}

function colourByPull(T, geometry, place, pull) {
  const p = geometry.getAttribute('position');
  // the geometry is where the engine made it; the feet are where the supports are now (place moved it)
  const a = place?.angle ?? 0;
  const [tx, ty] = [place?.tx ?? 0, place?.ty ?? 0];
  const local = pull.feet.map((f) => {
    const dx = f.x - tx;
    const dy = f.y - ty;
    return { ...f, x: dx * Math.cos(-a) - dy * Math.sin(-a), y: dx * Math.sin(-a) + dy * Math.cos(-a) };
  });
  const lp = { ...pull, feet: local };
  const values = new Float32Array(p.count);
  let peak = 0;
  for (let i = 0; i < p.count; i++) {
    values[i] = pullAt(lp, p.getX(i), p.getY(i));
    peak = Math.max(peak, values[i]);
  }
  pull.peak = peak;
  const col = new Float32Array(p.count * 3);
  const c = new T.Color();
  for (let i = 0; i < p.count; i++) {
    c.set(peelColor(values[i], 0, peak || 1));
    col[3 * i] = c.r;
    col[3 * i + 1] = c.g;
    col[3 * i + 2] = c.b;
  }
  geometry.setAttribute('color', new T.Float32BufferAttribute(col, 3));
}

// The drain holes (EZSlicer's hollow.holes: x, y, zTop, zBottom, radius mm): a red tube through the wall
// for each, so it's clear where resin will drain from.
export function holesObject(T, holes) {
  const g = new T.Group();
  g.name = 'drain-holes';
  const material = new T.MeshStandardMaterial({ color: new T.Color('#ef4444'), roughness: 0.5, metalness: 0, transparent: true, opacity: 0.85, depthTest: false });
  for (const hole of holes) {
    const len = Math.max(0.05, hole.zTop - hole.zBottom);
    const tube = new T.Mesh(new T.CylinderGeometry(hole.radius, hole.radius, len, 24, 1, true), material);
    tube.rotation.x = Math.PI / 2; // three's cylinders run along y; these stand along z
    tube.position.set(hole.x, hole.y, (hole.zTop + hole.zBottom) / 2);
    tube.renderOrder = 5;
    g.add(tube);
    const ring = new T.Mesh(new T.RingGeometry(hole.radius, hole.radius * 1.25, 32), material);
    ring.position.set(hole.x, hole.y, hole.zBottom - 0.01);
    ring.renderOrder = 5;
    g.add(ring);
  }
  return g;
}

// The Peel view's part: its triangles (baked, screen mm, standing on z = 0) raised by lift and coloured
// by how hard the layer at each height pulls as it peels: its area against the biggest layer's (blue a
// small layer, red the biggest). areas: mm² per layer from the plate up (the plan's layerAreasMm2),
// layerHeight mm. Drawn just in front of the part itself (polygon offset) so the two don't flicker.
export function peelPartObject(T, positions, { lift = 0, areas = [], layerHeight = 0.05 } = {}) {
  const peak = areas.reduce((m, a) => Math.max(m, a), 0);
  if (!peak || !positions?.length) return null;
  const n = positions.length / 3;
  const pos = new Float32Array(positions.length);
  const col = new Float32Array(positions.length);
  const c = new T.Color();
  for (let i = 0; i < n; i++) {
    const z = positions[3 * i + 2] + lift;
    pos[3 * i] = positions[3 * i];
    pos[3 * i + 1] = positions[3 * i + 1];
    pos[3 * i + 2] = z;
    const layer = Math.max(0, Math.min(areas.length - 1, Math.floor(z / layerHeight)));
    c.set(peelColor(areas[layer] / peak, 0, 1));
    col[3 * i] = c.r;
    col[3 * i + 1] = c.g;
    col[3 * i + 2] = c.b;
  }
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new T.Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  const mesh = new T.Mesh(g, new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, metalness: 0, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 }));
  mesh.name = 'peel-part';
  mesh.userData.noClip = true;
  return mesh;
}

// preview: { supports: [...], braces: [...], raft } from the engine. peel: { min, max } (supports per
// cm²) to colour each support by the density peel density gave it (EZSlicer 0.6.3's density), the rest grey.
export function supportsObject(T, preview, { color = '#7fd3c4', clip = null, peel = null } = {}) {
  const group = new T.Group();
  group.name = 'supports';
  if (!preview) return group;
  const shade = peel ? '#ffffff' : color; // instance colours multiply the material's
  const material = () => new T.MeshStandardMaterial({ color: new T.Color(shade), roughness: 0.6, metalness: 0.02, clippingPlanes: clip });
  const grey = new T.Color('#8a94a6');
  const tint = peel ? (item) => (item.density > 0 ? new T.Color(peelColor(item.density, peel.min, peel.max)) : grey) : null;
  const plain = peel ? () => grey : null;
  const postsByTaper = new Map(); // taper → [{ a, b, r }] (r: the top radius)
  const tips = [];
  const balls = [];
  const feet = [];
  for (const s of preview.supports ?? []) {
    const top = s.jointRadius ?? (s.postRadius ?? 0.28) * (s.trunkScale || 1);
    const bottom = s.baseRadius ?? top;
    const base = [s.baseX ?? s.x, s.baseY ?? s.y, s.baseZ ?? 0];
    const joint = [s.jointX ?? s.x, s.jointY ?? s.y, s.jointZ ?? s.z];
    const taper = nearestTaper(bottom / Math.max(1e-6, top));
    if (!postsByTaper.has(taper)) postsByTaper.set(taper, []);
    const density = s.density ?? 0;
    postsByTaper.get(taper).push({ a: base, b: joint, r: top, density });
    tips.push({ a: joint, b: [s.x, s.y, s.z], r: top, tip: s.tipRadius ?? 0.18, density });
    // the ball at the bend (and where a branch or post stands on something)
    if (s.jointSphereRadius) balls.push({ c: joint, r: s.jointSphereRadius, density });
    if (s.jointSphereRadius && s.kind && s.kind !== 'bed') balls.push({ c: base, r: Math.max(bottom, s.jointSphereRadius * 0.8), density });
    // the ball where the tip meets the part (EZSlicer 0.5 sends its size; a sphere tip's is 1.6 times the tip)
    // (EZSlicer 0.6.3 places it: its own size, as deep into the part as the profile says)
    if (s.tipSphereRadius) balls.push({ c: s.tipSphereX != null ? [s.tipSphereX, s.tipSphereY, s.tipSphereZ] : [s.x, s.y, s.z], r: s.tipSphereRadius, density });
    else if (s.tipType === 'sphere') balls.push({ c: [s.x, s.y, s.z], r: (s.tipRadius ?? 0.18) * 1.6, density });
    if (s.kind === 'bed' && preview.raft == null && s.footRadius) feet.push({ x: base[0], y: base[1], r: Math.max(s.footRadius, bottom), t: s.bedInterfaceThickness ?? 0.3 });
  }
  const add = (mesh) => mesh && group.add(mesh);
  for (const [taper, items] of postsByTaper) {
    // radiusTop 1, radiusBottom = taper: scaled by the top radius per instance
    add(instanced(T, new T.CylinderGeometry(1, taper, 1, 20, 1, false), material(), items, (m, p) => place(T, m, p.a, p.b, p.r), tint));
  }
  // tips narrow toward the part; each support has its own tip (thinner on fine detail), so they are
  // drawn in groups of about the same narrowing
  const byRatio = new Map();
  for (const t of tips) {
    const ratio = Math.round(Math.max(0.15, Math.min(1, t.tip / t.r)) * 20) / 20;
    if (!byRatio.has(ratio)) byRatio.set(ratio, []);
    byRatio.get(ratio).push(t);
  }
  for (const [ratio, items] of byRatio) add(instanced(T, new T.CylinderGeometry(ratio, 1, 1, 20, 1, false), material(), items, (m, p) => place(T, m, p.a, p.b, p.r), tint));
  // as many sides as the posts, so a ball as wide as the post meets it without a visible ridge
  const ball = new T.SphereGeometry(1, 20, 14);
  add(instanced(T, ball, material(), balls, (m, b) => {
    m.compose(new T.Vector3(...b.c), new T.Quaternion(), new T.Vector3(b.r, b.r, b.r));
    return true;
  }, tint));
  const rod = new T.CylinderGeometry(1, 1, 1, 10, 1, false);
  add(instanced(T, rod, material(), preview.braces ?? [], (m, b) => place(T, m, [b.x0, b.y0, b.z0 ?? b.z], [b.x1, b.y1, b.z1 ?? b.z], b.radius ?? 0.18), plain));
  add(instanced(T, rod.clone(), material(), feet, (m, f) => place(T, m, [f.x, f.y, 0], [f.x, f.y, f.t], f.r)));
  // the raft or skate: only under the posts. From EZSlicer 0.5.2 the engine sends its shape as a
  // distance field, drawn as one smooth surface (baseGeometry); older engines' strips or slabs as boxes.
  const raft = preview.raft;
  // waiting for the engine to make it again (parts moved apart: plan-follow.js): not drawn meanwhile
  if (raft && !raft.stale) group.add(baseObject(T, raft, peel ? () => new T.MeshStandardMaterial({ color: grey, roughness: 0.6, metalness: 0.02, clippingPlanes: clip }) : material, peel ? skatePull(preview) : null));
  return group;
}

// The raft or skate, and the parts' names on it, as one object. From EZSlicer 0.5.2 the engine sends
// its shape as a distance field, drawn as one smooth surface (baseGeometry, kept with the raft so a
// redraw doesn't build it again); older engines' strips or slabs as boxes. raft.place moves it as a
// whole (its parts moved or turned on the plate since: plan-follow.js).
const builtBases = new WeakMap();
// pull: { feet: [{ x, y, force }], spread } (skatePull) to colour the base by how hard the supports pull
// on it (the Peel view), else its plain colour
function baseObject(T, raft, material, pull = null) {
  const base = new T.Group();
  base.name = 'base';
  const add = (mesh) => mesh && base.add(mesh);
  let smooth = null;
  if (raft.field) {
    smooth = builtBases.get(raft.field);
    if (smooth === undefined) {
      smooth = baseGeometry(T, raft);
      builtBases.set(raft.field, smooth);
    }
  }
  if (smooth && pull?.feet.length) {
    const coloured = smooth.clone();
    colourByPull(T, coloured, raft.place, pull);
    const m = material();
    m.color = new T.Color('#ffffff');
    m.vertexColors = true;
    add(new T.Mesh(coloured, m));
  } else if (smooth) add(new T.Mesh(smooth, material()));
  else {
    const slabs = baseSlabs(raft);
    const box = new T.BoxGeometry(1, 1, 1);
    add(instanced(T, box, material(), slabs, (m, { r: [x0, y0, x1, y1], z0, z1 }) => {
      m.compose(new T.Vector3((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2), new T.Quaternion(), new T.Vector3(Math.max(0.01, x1 - x0), Math.max(0.01, y1 - y0), Math.max(0.01, z1 - z0)));
      return true;
    }));
  }
  // the parts' names, raised on the rim's top (EZSlicer 0.6): each stroke's lines as flat bars
  const label = labelBars(raft.label);
  if (label.length) {
    const box = new T.BoxGeometry(1, 1, 1);
    add(instanced(T, box, material(), label, (m, b) => {
      m.compose(new T.Vector3(b.x, b.y, b.z), new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 0, 1), b.angle), new T.Vector3(b.len, b.width, b.height));
      return true;
    }));
  }
  // the jET logo's paper planes on the skate's floor (EZSlicer 0.6.8): each outline raised from z0 to z1
  // (the engine also leaves a clear ring round each foot; the posts' feet cover it here)
  const logo = raft.logo;
  if (logo?.polygons?.length && logo.z1 > logo.z0) {
    const shapes = logo.polygons.filter((p) => p.length > 2).map((p) => new T.Shape(p.map(([x, y]) => new T.Vector2(x, y))));
    const geo = new T.ExtrudeGeometry(shapes, { depth: logo.z1 - logo.z0, bevelEnabled: false, curveSegments: 1 });
    geo.translate(0, 0, logo.z0);
    // a shade lighter than the skate: only a few layers high, they'd vanish into its floor otherwise
    const m = material();
    if (m.color) m.color = m.color.clone().offsetHSL(0, 0, 0.12);
    add(new T.Mesh(geo, m));
  }
  if (raft.place) {
    base.rotation.z = raft.place.angle;
    base.position.set(raft.place.tx, raft.place.ty, 0);
  }
  return base;
}

// A layer as cured resin: the white of the layer image, in the resin's color, on the screen
// area at height z. (Image row 0 is y = 0, so the texture isn't flipped.)
export function layerObject(T, texture, printer, z, { color = '#ffb347' } = {}) {
  texture.flipY = false;
  texture.colorSpace = T.NoColorSpace;
  texture.magFilter = T.NearestFilter;
  const mesh = new T.Mesh(
    new T.PlaneGeometry(printer.sizeX, printer.sizeY),
    new T.MeshBasicMaterial({ color: new T.Color(color), alphaMap: texture, transparent: true, depthWrite: false, side: T.DoubleSide }),
  );
  // unflipped, image row 0 sits at v = 0, the y = 0 edge of the plate, as in the engine
  mesh.position.set(printer.sizeX / 2, printer.sizeY / 2, z + 0.02);
  mesh.userData.noClip = true;
  mesh.name = 'layer';
  return mesh;
}

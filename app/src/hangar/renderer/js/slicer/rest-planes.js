// "Lay on face": the planes a part can rest on. They are the flat faces of the part's convex hull
// (what a flat bed would touch, so a plane can span a gap, like the top of a U), merged where
// coplanar, kept only when the part would stay put on them (its center of mass is over the face)
// and big enough to click. Pure (no three.js), so it is tested in Node (tests/slicer.test.js).
//
// positions: a triangle soup (x, y, z per corner, 9 numbers per triangle), as plate.js keeps parts.

const NORMAL_COS = 0.99985; // ~1°: hull facets this close in direction are one plane
const BUCKETS = 60;         // normals are grouped in cells about 1° wide to find their plane fast

// ---- each corner once ----------------------------------------------------------------------------------
// A triangle soup has every corner about six times; the hull needs each once. Exact matches only
// (an open-addressing hash on the float bits), as a Float64Array of x y z.
export function uniquePoints(positions) {
  const f32 = positions instanceof Float32Array ? positions : Float32Array.from(positions);
  const bits = new Uint32Array(f32.buffer, f32.byteOffset, f32.length);
  const n = Math.floor(f32.length / 3);
  let size = 1;
  while (size < n * 2) size *= 2;
  const table = new Int32Array(size).fill(-1);
  const mask = size - 1;
  const keep = new Int32Array(n);
  let count = 0;
  for (let i = 0; i < n; i += 1) {
    const a = bits[i * 3];
    const b = bits[i * 3 + 1];
    const c = bits[i * 3 + 2];
    let h = (Math.imul(a, 73856093) ^ Math.imul(b, 19349663) ^ Math.imul(c, 83492791)) & mask;
    for (;;) {
      const j = table[h];
      if (j < 0) { table[h] = i; keep[count++] = i; break; }
      if (bits[j * 3] === a && bits[j * 3 + 1] === b && bits[j * 3 + 2] === c) break;
      h = (h + 1) & mask;
    }
  }
  const out = new Float64Array(count * 3);
  for (let k = 0; k < count; k += 1) {
    out[k * 3] = f32[keep[k] * 3];
    out[k * 3 + 1] = f32[keep[k] * 3 + 1];
    out[k * 3 + 2] = f32[keep[k] * 3 + 2];
  }
  return out;
}

// ---- the convex hull (quickhull) -------------------------------------------------------------------
// Returns its triangles, outward: [{ v: [a, b, c] (point indices), n: [x, y, z], d }] with n·p = d on
// the triangle. [] when the points are flat or too few.
export function convexHull(positions) {
  const p = positions;
  const count = Math.floor(p.length / 3);
  if (count < 4) return [];
  const minI = [0, 0, 0];
  const maxI = [0, 0, 0];
  for (let i = 1; i < count; i += 1) {
    for (let k = 0; k < 3; k += 1) {
      if (p[i * 3 + k] < p[minI[k] * 3 + k]) minI[k] = i;
      if (p[i * 3 + k] > p[maxI[k] * 3 + k]) maxI[k] = i;
    }
  }
  const extent = Math.max(...[0, 1, 2].map((k) => p[maxI[k] * 3 + k] - p[minI[k] * 3 + k]));
  if (!(extent > 0)) return [];
  const eps = Math.max(extent * 1e-7, 1e-9);
  const sub = (a, b) => [p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]];
  const cross = (u, v) => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const len = (u) => Math.hypot(u[0], u[1], u[2]);

  // the first tetrahedron: the two extreme points farthest apart, the point farthest from their
  // line, and the point farthest from that triangle's plane
  const ext = [...minI, ...maxI];
  let i0 = ext[0];
  let i1 = ext[0];
  let far = -1;
  for (const a of ext) {
    for (const b of ext) {
      const dd = len(sub(a, b));
      if (dd > far) { far = dd; i0 = a; i1 = b; }
    }
  }
  const line = sub(i1, i0);
  const lineLen = len(line);
  let i2 = -1;
  far = eps;
  for (let i = 0; i < count; i += 1) {
    const dd = len(cross(line, sub(i, i0))) / lineLen;
    if (dd > far) { far = dd; i2 = i; }
  }
  if (i2 < 0) return [];
  const base = cross(line, sub(i2, i0));
  const baseLen = len(base);
  let i3 = -1;
  far = eps;
  for (let i = 0; i < count; i += 1) {
    const s = sub(i, i0);
    const dd = Math.abs(base[0] * s[0] + base[1] * s[1] + base[2] * s[2]) / baseLen;
    if (dd > far) { far = dd; i3 = i; }
  }
  if (i3 < 0) return [];

  const faces = []; // { v, n, d, out: point indices above it, alive }
  const edges = new Map(); // directed edge a→b (a * count + b) → the face that has it
  const dist = (f, i) => f.n[0] * p[i * 3] + f.n[1] * p[i * 3 + 1] + f.n[2] * p[i * 3 + 2] - f.d;
  const addFace = (a, b, c) => {
    const nRaw = cross(sub(b, a), sub(c, a));
    const l = len(nRaw);
    const n = l > 0 ? nRaw.map((x) => x / l) : [0, 0, 0];
    const f = { v: [a, b, c], n, d: n[0] * p[a * 3] + n[1] * p[a * 3 + 1] + n[2] * p[a * 3 + 2], out: [], alive: true };
    const fi = faces.push(f) - 1;
    edges.set(a * count + b, fi);
    edges.set(b * count + c, fi);
    edges.set(c * count + a, fi);
    return fi;
  };
  // each face of the tetrahedron, turned so the fourth corner is behind it
  const tet = [i0, i1, i2, i3];
  for (const [a, b, c, o] of [[0, 1, 2, 3], [0, 1, 3, 2], [0, 2, 3, 1], [1, 2, 3, 0]]) {
    const n = cross(sub(tet[b], tet[a]), sub(tet[c], tet[a]));
    const s = sub(tet[o], tet[a]);
    if (n[0] * s[0] + n[1] * s[1] + n[2] * s[2] > 0) addFace(tet[a], tet[c], tet[b]);
    else addFace(tet[a], tet[b], tet[c]);
  }
  for (let i = 0; i < count; i += 1) {
    for (const f of faces) {
      if (dist(f, i) > eps) { f.out.push(i); break; }
    }
  }
  const stack = faces.map((_, i) => i).filter((i) => faces[i].out.length);

  while (stack.length) {
    const fi = stack.pop();
    const f = faces[fi];
    if (!f.alive || !f.out.length) continue;
    let eye = -1;
    let best = eps;
    for (const i of f.out) {
      const dd = dist(f, i);
      if (dd > best) { best = dd; eye = i; }
    }
    if (eye < 0) { f.out = []; continue; }
    // the faces the eye point sees, found across edges from this one (they're connected)
    const visible = [fi];
    const seen = new Set([fi]);
    for (let q = 0; q < visible.length; q += 1) {
      const g = faces[visible[q]];
      for (let e = 0; e < 3; e += 1) {
        const nb = edges.get(g.v[(e + 1) % 3] * count + g.v[e]);
        if (nb === undefined || seen.has(nb)) continue;
        seen.add(nb);
        if (dist(faces[nb], eye) > eps) visible.push(nb);
      }
    }
    const isVisible = new Set(visible);
    const horizon = [];
    for (const gi of visible) {
      const g = faces[gi];
      for (let e = 0; e < 3; e += 1) {
        const a = g.v[e];
        const b = g.v[(e + 1) % 3];
        if (!isVisible.has(edges.get(b * count + a))) horizon.push([a, b]);
      }
    }
    const orphans = [];
    for (const gi of visible) {
      const g = faces[gi];
      g.alive = false;
      for (const i of g.out) if (i !== eye) orphans.push(i);
      g.out = [];
      for (let e = 0; e < 3; e += 1) edges.delete(g.v[e] * count + g.v[(e + 1) % 3]);
    }
    const made = horizon.map(([a, b]) => addFace(a, b, eye));
    for (const i of orphans) {
      for (const ni of made) {
        if (dist(faces[ni], i) > eps) { faces[ni].out.push(i); break; }
      }
    }
    for (const ni of made) if (faces[ni].out.length) stack.push(ni);
  }
  return faces.filter((f) => f.alive).map(({ v, n, d }) => ({ v, n, d }));
}

// ---- center of mass ---------------------------------------------------------------------------------
// Of the solid (signed tetrahedra to the origin); the corners' average when the mesh isn't closed.
export function centerOfMass(positions) {
  const p = positions;
  let vol = 0;
  let mx = 0;
  let my = 0;
  let mz = 0;
  for (let o = 0; o + 8 < p.length; o += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = [p[o], p[o + 1], p[o + 2], p[o + 3], p[o + 4], p[o + 5], p[o + 6], p[o + 7], p[o + 8]];
    const v = (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
    vol += v;
    mx += v * (ax + bx + cx) / 4;
    my += v * (ay + by + cy) / 4;
    mz += v * (az + bz + cz) / 4;
  }
  if (Math.abs(vol) > 1e-9) return [mx / vol, my / vol, mz / vol];
  const n = Math.max(1, Math.floor(p.length / 3));
  let sx = 0;
  let sy = 0;
  let sz = 0;
  for (let i = 0; i + 2 < p.length; i += 3) { sx += p[i]; sy += p[i + 1]; sz += p[i + 2]; }
  return [sx / n, sy / n, sz / n];
}

// 2D convex hull (monotone chain), counter-clockwise
function hull2d(pts) {
  const s = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (s.length < 3) return s;
  const turn = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const q of s) {
    while (lower.length >= 2 && turn(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper = [];
  for (let i = s.length - 1; i >= 0; i -= 1) {
    const q = s[i];
    while (upper.length >= 2 && turn(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

// ---- the planes -------------------------------------------------------------------------------------
// [{ normal: [x, y, z] (outward, in the part's own coordinates), polygon: Float32Array (its corners,
// x y z each, in order), area (mm²) }], biggest first. The face the part stands on now (straight
// down) is left out. minArea: smaller planes are left out (default: 1% of the hull's area, at
// least 1 mm²); maxPlanes: at most this many.
export function restingPlanes(positions, { minArea, maxPlanes = 64 } = {}) {
  const com = centerOfMass(positions);
  const p = uniquePoints(positions);
  const facets = convexHull(p);
  if (!facets.length) return [];
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 2 < p.length; i += 3) {
    for (let k = 0; k < 3; k += 1) {
      if (p[i + k] < lo[k]) lo[k] = p[i + k];
      if (p[i + k] > hi[k]) hi[k] = p[i + k];
    }
  }
  const extent = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  const offsetTol = Math.max(0.02, extent * 1e-4);

  // facet areas, biggest first, so each plane takes the direction of its biggest piece
  const corner = (i) => [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]];
  for (const f of facets) {
    const [a, b, c] = f.v.map(corner);
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    f.area = Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
  }
  facets.sort((a, b) => b.area - a.area);
  const hullArea = facets.reduce((s, f) => s + f.area, 0);
  const floor = minArea ?? Math.max(1, hullArea * 0.01);

  // merge coplanar facets: look for a plane in this normal's cell and the cells around it (a
  // number per cell: each coordinate -BUCKETS…BUCKETS shifted to 0…2·BUCKETS)
  const cells = new Map();
  const side = 2 * BUCKETS + 3;
  const groups = [];
  for (const f of facets) {
    if (!(f.area > 0)) continue;
    const cx = Math.round(f.n[0] * BUCKETS) + BUCKETS + 1;
    const cy = Math.round(f.n[1] * BUCKETS) + BUCKETS + 1;
    const cz = Math.round(f.n[2] * BUCKETS) + BUCKETS + 1;
    let g = null;
    for (let dx = -1; dx <= 1 && !g; dx += 1) {
      for (let dy = -1; dy <= 1 && !g; dy += 1) {
        for (let dz = -1; dz <= 1 && !g; dz += 1) {
          const list = cells.get(((cx + dx) * side + cy + dy) * side + cz + dz);
          if (!list) continue;
          for (const c of list) {
            if (c.n[0] * f.n[0] + c.n[1] * f.n[1] + c.n[2] * f.n[2] > NORMAL_COS && Math.abs(c.d - f.d) < offsetTol) { g = c; break; }
          }
        }
      }
    }
    if (!g) {
      g = { n: f.n, d: f.d, points: [], area: 0 };
      groups.push(g);
      const key = (cx * side + cy) * side + cz;
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(g);
    }
    g.points.push(f.v[0], f.v[1], f.v[2]);
    g.area += f.area;
  }

  const out = [];
  for (const g of groups) {
    if (g.area < floor * 0.999) continue; // its facets add up to too little (most of a curved hull)
    g.points = new Set(g.points);
    const n = g.n;
    if (n[2] < -0.9998) continue; // the face it stands on now
    // the plane's own axes: u, v with u × v = n
    const t = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    let u = [n[1] * t[2] - n[2] * t[1], n[2] * t[0] - n[0] * t[2], n[0] * t[1] - n[1] * t[0]];
    const ul = Math.hypot(...u);
    u = u.map((x) => x / ul);
    const v = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
    const flat = [...g.points].map((i) => {
      const q = corner(i);
      return [q[0] * u[0] + q[1] * u[1] + q[2] * u[2], q[0] * v[0] + q[1] * v[1] + q[2] * v[2]];
    });
    const poly = hull2d(flat);
    if (poly.length < 3) continue;
    let area = 0;
    for (let i = 0; i < poly.length; i += 1) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      area += a[0] * b[1] - b[0] * a[1];
    }
    area /= 2;
    if (area < floor) continue;
    // stays put: the center of mass, straight down onto the plane, is inside it
    const c = [com[0] * u[0] + com[1] * u[1] + com[2] * u[2], com[0] * v[0] + com[1] * v[1] + com[2] * v[2]];
    let inside = true;
    for (let i = 0; i < poly.length && inside; i += 1) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      if ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) <= 0) inside = false;
    }
    if (!inside) continue;
    const polygon = new Float32Array(poly.length * 3);
    poly.forEach(([x, y], i) => {
      for (let k = 0; k < 3; k += 1) polygon[i * 3 + k] = u[k] * x + v[k] * y + n[k] * g.d;
    });
    out.push({ normal: [...n], polygon, area });
  }
  return out.sort((a, b) => b.area - a.area).slice(0, maxPlanes);
}

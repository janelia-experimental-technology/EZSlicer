// Smooth shading for a part on the plate. A model comes as a triangle soup (no shared corners), so
// three.js's computeVertexNormals() lights every triangle flat, and a round hole of 100 thin facets
// reads as a fan of lines. Here each corner gets the average of the faces that meet at that point and
// turn less than `crease` degrees from its own face: curved surfaces look round, real edges (a box's,
// a chamfer's) stay sharp. Each face counts by its angle at the point (so how a surface happens to be
// split into triangles doesn't tilt the result). Display only; slicing uses the triangles as they are.
//   npm test (tests/normals.test.js)

// positions: Float32Array, 9 numbers per triangle → Float32Array of normals, 9 per triangle
export function creasedNormals(positions, crease = 30) {
  const tris = Math.floor(positions.length / 9);
  const corners = tris * 3;
  const unit = new Float32Array(tris * 3);
  const weight = new Float32Array(corners); // each corner's angle (radians)
  const v = (c, k) => positions[c * 3 + k];
  for (let t = 0; t < tris; t += 1) {
    const c0 = t * 3;
    const e = [0, 1, 2].map((k) => [v(c0 + ((k + 1) % 3), 0) - v(c0 + k, 0), v(c0 + ((k + 1) % 3), 1) - v(c0 + k, 1), v(c0 + ((k + 1) % 3), 2) - v(c0 + k, 2)]);
    const nx = e[0][1] * -e[2][2] - e[0][2] * -e[2][1];
    const ny = e[0][2] * -e[2][0] - e[0][0] * -e[2][2];
    const nz = e[0][0] * -e[2][1] - e[0][1] * -e[2][0];
    const len = Math.hypot(nx, ny, nz) || 1;
    unit[t * 3] = nx / len;
    unit[t * 3 + 1] = ny / len;
    unit[t * 3 + 2] = nz / len;
    for (let k = 0; k < 3; k += 1) {
      const a = e[k];
      const b = e[(k + 2) % 3]; // the edge arriving at this corner, reversed below
      const la = Math.hypot(...a) || 1;
      const lb = Math.hypot(...b) || 1;
      const d = -(a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / la / lb;
      weight[c0 + k] = Math.acos(Math.max(-1, Math.min(1, d)));
    }
  }
  // the corners at each point (to 0.0001 mm), and per point the faces merged by the way they face: a
  // flat fan of thousands of triangles is one entry, so a corner looks at a handful, not thousands
  const points = new Map();
  const pointOf = new Array(corners);
  for (let c = 0; c < corners; c += 1) {
    const k = `${Math.round(v(c, 0) * 1e4)},${Math.round(v(c, 1) * 1e4)},${Math.round(v(c, 2) * 1e4)}`;
    let p = points.get(k);
    if (!p) points.set(k, (p = new Map()));
    pointOf[c] = p;
    const t = Math.floor(c / 3);
    const dk = `${Math.round(unit[t * 3] * 1e3)},${Math.round(unit[t * 3 + 1] * 1e3)},${Math.round(unit[t * 3 + 2] * 1e3)}`;
    const w = weight[c];
    const d = p.get(dk);
    if (d) {
      d.x += unit[t * 3] * w;
      d.y += unit[t * 3 + 1] * w;
      d.z += unit[t * 3 + 2] * w;
    } else p.set(dk, { ux: unit[t * 3], uy: unit[t * 3 + 1], uz: unit[t * 3 + 2], x: unit[t * 3] * w, y: unit[t * 3 + 1] * w, z: unit[t * 3 + 2] * w });
  }
  const cos = Math.cos((crease * Math.PI) / 180);
  const out = new Float32Array(tris * 9);
  for (let c = 0; c < corners; c += 1) {
    const t = Math.floor(c / 3);
    const ux = unit[t * 3];
    const uy = unit[t * 3 + 1];
    const uz = unit[t * 3 + 2];
    let sx = 0;
    let sy = 0;
    let sz = 0;
    for (const d of pointOf[c].values()) {
      if (d.ux * ux + d.uy * uy + d.uz * uz < cos) continue;
      sx += d.x;
      sy += d.y;
      sz += d.z;
    }
    const len = Math.hypot(sx, sy, sz);
    if (len > 0) {
      out[c * 3] = sx / len;
      out[c * 3 + 1] = sy / len;
      out[c * 3 + 2] = sz / len;
    } else {
      out[c * 3] = ux;
      out[c * 3 + 1] = uy;
      out[c * 3 + 2] = uz;
    }
  }
  return out;
}

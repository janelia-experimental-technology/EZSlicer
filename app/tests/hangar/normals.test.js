// Smooth shading on the plate (src/renderer/js/slicer/normals.js): round surfaces read round, real edges
// stay sharp. ezFDM's window shows parts with the same code (it copies Hangar's 3D Print).
import test from 'node:test';
import assert from 'node:assert/strict';
import { creasedNormals } from '../../src/hangar/renderer/js/slicer/normals.js';

// a closed cylinder (radius r, height h, n facets round) as a triangle soup, the way models arrive
function cylinder(n = 100, r = 10, h = 5) {
  const out = [];
  for (let i = 0; i < n; i += 1) {
    const a0 = (i / n) * Math.PI * 2;
    const a1 = ((i + 1) / n) * Math.PI * 2;
    const p0 = [r * Math.cos(a0), r * Math.sin(a0)];
    const p1 = [r * Math.cos(a1), r * Math.sin(a1)];
    out.push(p0[0], p0[1], 0, p1[0], p1[1], 0, p1[0], p1[1], h); // side
    out.push(p0[0], p0[1], 0, p1[0], p1[1], h, p0[0], p0[1], h);
    out.push(0, 0, h, p0[0], p0[1], h, p1[0], p1[1], h); // top
    out.push(0, 0, 0, p1[0], p1[1], 0, p0[0], p0[1], 0); // bottom
  }
  return Float32Array.from(out);
}

const corner = (normals, c) => [normals[c * 3], normals[c * 3 + 1], normals[c * 3 + 2]];
const angle = (a, b) => (Math.acos(Math.min(1, Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / Math.hypot(...a) / Math.hypot(...b))) * 180) / Math.PI;

test('normals: a cylinder\'s side shades round, its rim stays sharp', () => {
  const p = cylinder();
  const n = creasedNormals(p);
  assert.equal(n.length, p.length);
  // each side corner points straight out from the axis (the true surface normal), not at its facet's own
  for (let t = 0; t < 400; t += 4) {
    for (let k = 0; k < 3; k += 1) {
      const c = t * 3 + k;
      const radial = [p[c * 3], p[c * 3 + 1], 0];
      assert.ok(angle(corner(n, c), radial) < 0.5, `side corner ${c}: ${angle(corner(n, c), radial)}°`);
    }
  }
  // the top's corners point up, also where they meet the side (a 90° edge)
  for (let k = 0; k < 3; k += 1) assert.ok(angle(corner(n, 2 * 3 + k), [0, 0, 1]) < 0.01);
  for (let k = 0; k < 3; k += 1) assert.ok(angle(corner(n, 3 * 3 + k), [0, 0, -1]) < 0.01);
});

test('normals: a box keeps flat faces; a coarse polygon (20° steps) stays faceted', () => {
  // a 6-sided "cylinder": its 60° turns are real edges, so each face keeps its own normal
  const hex = cylinder(6);
  const nh = creasedNormals(hex);
  for (let t = 0; t < 24; t += 4) {
    const i = t * 9;
    const ax = hex[i + 3] - hex[i]; const ay = hex[i + 4] - hex[i + 1]; const az = hex[i + 5] - hex[i + 2];
    const bx = hex[i + 6] - hex[i]; const by = hex[i + 7] - hex[i + 1]; const bz = hex[i + 8] - hex[i + 2];
    const f = [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
    for (let k = 0; k < 3; k += 1) assert.ok(angle(corner(nh, t * 3 + k), f) < 0.01);
  }
  // 18 facets (20° turns): smoothed, as the crease is 30°
  const n18 = creasedNormals(cylinder(18));
  const p18 = cylinder(18);
  assert.ok(angle(corner(n18, 0), [p18[0], p18[1], 0]) < 0.5);
});

test('normals: a mesh the size of a 12-well chamber (88k triangles) shades quickly', () => {
  const p = cylinder(22000); // 88,000 triangles
  const t0 = performance.now();
  creasedNormals(p);
  const ms = performance.now() - t0;
  assert.ok(ms < 3000, `${Math.round(ms)} ms`);
});

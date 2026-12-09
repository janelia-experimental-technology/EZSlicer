// Inventor's Top up on the slicer's bed (src/main/slicer/orient.js): Send to jET Hangar writes its Top view beside
// the model (<file>.jethangar.json) and readModel turns the model with it.   npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { frameFor, frameOf, turnEntries, turnPoints } from '../../src/hangar/main/slicer/orient.js';
import { readModel } from '../../src/hangar/main/slicer/models.js';

// Inventor's default part: Y up, and its Top view has -Z at the top of the screen
const INVENTOR_DEFAULT = { up: [0, 1, 0], back: [0, 0, -1], from: 'Inventor' };

const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 1e-6);
const size = (p) => {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 1) {
    lo[i % 3] = Math.min(lo[i % 3], p[i]);
    hi[i % 3] = Math.max(hi[i % 3], p[i]);
  }
  return hi.map((v, k) => Math.round((v - lo[k]) * 1000) / 1000);
};
// a box as a binary STL triangle soup, w x d x h along x, y, z
function boxSTL(w, d, h) {
  const v = [[0, 0, 0], [w, 0, 0], [w, d, 0], [0, d, 0], [0, 0, h], [w, 0, h], [w, d, h], [0, d, h]];
  const f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  const buf = Buffer.alloc(84 + 50 * f.length);
  buf.writeUInt32LE(f.length, 80);
  f.forEach((t, i) => t.forEach((vi, k) => v[vi].forEach((c, j) => buf.writeFloatLE(c, 84 + 50 * i + 12 + 12 * k + 4 * j))));
  return buf;
}

test("Inventor's default (Y up) is a quarter turn about X: its Y becomes the slicer's Z", () => {
  const frame = frameOf(INVENTOR_DEFAULT);
  assert.ok(near(frame.right, [1, 0, 0]) && near(frame.back, [0, 0, -1]) && near(frame.up, [0, 1, 0]));
  // a point 5 up (Y), 2 to the front (+Z) and 3 right (X) in Inventor
  assert.ok(near([...turnPoints(new Float32Array([3, 5, 2]), frame)], [3, -2, 5]), 'front is -Y, as a slicer looks at its bed');
  // a Z-up part (Top looks down -Z, +Y at the top of the screen): nothing moves
  const zUp = frameOf({ up: [0, 0, 1], back: [0, 1, 0] });
  assert.ok(near([...turnPoints(new Float32Array([3, 5, 2]), zUp)], [3, 5, 2]));
});

test('a frame that makes no sense is ignored (the model as it is)', () => {
  assert.equal(frameOf(null), null);
  assert.equal(frameOf({ up: [0, 1, 0] }), null);
  assert.equal(frameOf({ up: [0, 0, 0], back: [0, 0, -1] }), null);
  assert.equal(frameOf({ up: [0, 1, 0], back: [0, 1, 0.2] }), null, 'not square to each other');
  assert.equal(frameOf({ up: ['0', 1, 0], back: [0, 0, -1] }), null);
  assert.equal(frameFor('nowhere.stp', { read: () => { throw new Error('ENOENT'); } }), null);
  assert.equal(frameFor('bad.stp', { read: () => '{ not json' }), null);
  const entries = [{ name: 'x', positions: new Float32Array([1, 2, 3]) }];
  assert.equal(turnEntries(entries, null), entries);
});

test('a turn keeps each triangle facing out (no mirror)', () => {
  const frame = frameOf(INVENTOR_DEFAULT);
  const tri = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]); // facing +Z
  const t = turnPoints(tri, frame);
  const a = [t[3] - t[0], t[4] - t[1], t[5] - t[2]];
  const b = [t[6] - t[0], t[7] - t[1], t[8] - t[2]];
  const n = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  assert.ok(near(n, [0, -1, 0]), 'its +Z face now faces the slicer front, -Y, the same face Inventor showed from the front');
});

test('readModel turns a model sent from Inventor, and only that one', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hangar-orient-'));
  try {
    // 20 wide (X), 10 tall (Inventor Y), 30 deep (Z)
    const sent = path.join(dir, 'Part1.stl');
    fs.writeFileSync(sent, boxSTL(20, 10, 30));
    fs.writeFileSync(`${sent}.jethangar.json`, JSON.stringify(INVENTOR_DEFAULT));
    const plain = path.join(dir, 'plain.stl');
    fs.writeFileSync(plain, boxSTL(20, 10, 30));
    const [turned] = await readModel(sent);
    assert.deepEqual(size(turned.positions), [20, 30, 10], '10 tall on the bed');
    assert.equal(turned.file, sent);
    const [asIs] = await readModel(plain);
    assert.deepEqual(size(asIs.positions), [20, 10, 30]);
    // a STEP's bodies turn too (turnEntries), each where the file puts it
    const step = turnEntries([{ name: 's', bodies: [{ name: 'a', positions: new Float32Array([0, 7, 0]) }] }], frameOf(INVENTOR_DEFAULT));
    assert.ok(near([...step[0].bodies[0].positions], [0, 0, 7]));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

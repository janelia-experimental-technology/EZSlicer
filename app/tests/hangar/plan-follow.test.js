// Supports that follow their parts (src/renderer/js/slicer/plan-follow.js).   npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { apply, followParts, motion, poseOf, tagParts } from '../../src/hangar/renderer/js/slicer/plan-follow.js';

const close = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-6, `${msg}: ${a} vs ${b}`);
const part = (id, x, y, extra = {}) => ({ id, x, y, rotZ: 0, scale: 1, base: new Float32Array(9), ...extra });
const support = (x, y, kind = 'bed') => ({ x, y, z: 8, jointX: x + 0.5, jointY: y, jointZ: 7, baseX: x + 0.5, baseY: y, baseZ: 0, kind, normal: { x: 0.6, y: 0, z: -0.8 } });

function plate() {
  const a = part(1, 50, 50);
  const b = part(2, 100, 50);
  const plan = { supports: [support(48, 50), support(52, 51), support(101, 49)], braces: [{ x0: 48.5, y0: 50, x1: 52.5, y1: 51, z0: 3, z1: 4 }], raft: { type: 'skate', field: { w: 1 } }, supportCount: 3 };
  tagParts(plan, [{ id: 1, box: { minX: 40, maxX: 60, minY: 40, maxY: 60 } }, { id: 2, box: { minX: 90, maxX: 110, minY: 40, maxY: 60 } }]);
  return { a, b, plan, poses: new Map([a, b].map((o) => [o.id, poseOf(o)])) };
}

test('plan follow: each support and brace is tagged with the part it holds', () => {
  const { plan } = plate();
  assert.deepEqual(plan.supports.map((s) => s.part), [1, 1, 2]);
  assert.equal(plan.braces[0].part, 1);
});

test('plan follow: a part dragged in x and y takes its supports and braces along, and the plan stays good', () => {
  const { a, b, plan, poses } = plate();
  a.x += 10;
  a.y -= 5;
  const r = followParts(plan, poses, [a, b]);
  assert.ok(r.complete && r.dropped.size === 0);
  close(r.plan.supports[0].x, 58, 'tip moved in x');
  close(r.plan.supports[0].baseY, 45, 'foot moved in y');
  close(r.plan.supports[2].x, 101, "the other part's supports stay");
  close(r.plan.braces[0].x1, 62.5, 'brace moved');
  // two parts on the plate, one moved: the skate can't move as one piece, the engine makes it again
  assert.equal(r.raftStale, true);
  // nothing more changed: nothing more to do
  const again = followParts(r.plan, r.poses, [a, b]);
  assert.equal(again.moved.size, 0);
  assert.equal(again.plan, r.plan);
});

test('plan follow: a part turned about z turns its supports (and their lean) about its middle', () => {
  const a = part(1, 50, 50);
  const plan = tagParts({ supports: [support(60, 50)], braces: [], raft: { type: 'skate', field: {} } }, [{ id: 1, box: { minX: 40, maxX: 70, minY: 40, maxY: 60 } }]);
  const poses = new Map([[1, poseOf(a)]]);
  a.rotZ = Math.PI / 2;
  const r = followParts(plan, poses, [a]);
  close(r.plan.supports[0].x, 50, 'turned 90 degrees about (50, 50): x');
  close(r.plan.supports[0].y, 60, 'y');
  close(r.plan.supports[0].normal.y, 0.6, 'the tip leans the new way');
  // one part: the skate turns with it, as one piece
  assert.equal(r.raftStale, false);
  close(r.plan.raft.place.angle, Math.PI / 2, 'skate turned');
  const [x, y] = apply(motion({ x: 50, y: 50, rotZ: 0 }, { x: 50, y: 50, rotZ: Math.PI / 2 }), 60, 50);
  close(r.plan.raft.place.tx + Math.cos(r.plan.raft.place.angle) * 60 - Math.sin(r.plan.raft.place.angle) * 50, x, 'skate place sends the old point where the supports went: x');
  close(r.plan.raft.place.ty + Math.sin(r.plan.raft.place.angle) * 60 + Math.cos(r.plan.raft.place.angle) * 50, y, 'y');
});

test('plan follow: tipping a part over (a new mesh), scaling or removing it drops its supports at once', () => {
  for (const change of [(o) => ({ ...o, base: new Float32Array(9), rot: [[1, 0, 0], [0, 0, -1], [0, 1, 0]] }), (o) => ({ ...o, scale: 1.2 }), () => null]) {
    const { a, b, plan, poses } = plate();
    const next = change(a);
    const r = followParts(plan, poses, next ? [next, b] : [b]);
    assert.deepEqual([...r.dropped], [1]);
    assert.equal(r.complete, false, 'the plan needs generating again for that part');
    assert.deepEqual(r.plan.supports.map((s) => s.part), [2], 'the other part keeps its supports');
    assert.equal(r.plan.braces.length, 0, 'its braces go too');
    assert.equal(r.raftStale, true);
  }
  // the only part tipped: no supports left at all
  const a = part(1, 50, 50);
  const plan = tagParts({ supports: [support(50, 50)], braces: [] }, [{ id: 1, box: { minX: 40, maxX: 60, minY: 40, maxY: 60 } }]);
  const r = followParts(plan, new Map([[1, poseOf(a)]]), [{ ...a, base: new Float32Array(9) }]);
  assert.equal(r.plan, null);
});

test('plan follow: a part added since the plan leaves it incomplete (its supports need generating)', () => {
  const { a, b, plan, poses } = plate();
  const r = followParts(plan, poses, [a, b, part(3, 150, 50)]);
  assert.equal(r.complete, false);
});

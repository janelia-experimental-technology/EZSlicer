// Bodies left off the print: a body of a several-body part that stays on the plate (shown faint) but isn't
// sent to the slicer (slicer/plate.js setBodyOff; modules/print.js leaves it out of the job).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bakedParts, canBeOff, filamentsOf, footprint, hardwareOf, mainIndex, makePart, outOfBounds, setBodyHardware, setBodyOff, splitPart, withMesh,
} from '../../src/hangar/renderer/js/slicer/plate.js';

function box([x0, y0, z0], [x1, y1, z1]) {
  const v = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
  const f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  return Float32Array.from(f.flatMap((t) => t.flatMap((i) => v[i])));
}

// a 40 mm bracket, a small label on it, and a long clamp from the STEP that isn't meant to print
const withClamp = () => makePart('Bracket', [
  { name: 'Bracket', color: null, positions: box([0, 0, 0], [40, 40, 10]) },
  { name: 'Label', color: null, positions: box([10, 10, 10], [30, 20, 10.6]) },
  { name: 'Clamp', color: null, positions: box([-200, 0, 0], [0, 40, 80]) },
], { x: 150, y: 150, filament: 1 });

test('off: any body of a several-body part, but never the last one that prints', () => {
  const part = withClamp();
  assert.equal(canBeOff(part, 2), true);
  assert.equal(setBodyOff(part, 2, true), true);
  assert.equal(part.parts[2].off, true);
  assert.equal(setBodyOff(part, 1, true), true);
  // the bracket is all that's left printing: it can't be left off too
  assert.equal(canBeOff(part, 0), false);
  assert.equal(setBodyOff(part, 0, true), false);
  assert.equal(setBodyOff(part, 1, false), true);
  assert.equal(part.parts[1].off, undefined);
  const lone = makePart('Cube', [{ name: 'Cube', positions: box([0, 0, 0], [10, 10, 10]) }]);
  assert.equal(canBeOff(lone, 0), false);
  assert.equal(setBodyOff(lone, 0, true), false);
});

test('off: no filament, not hardware, never the main body, kept through a reload', () => {
  const part = withClamp();
  part.parts[2].filament = 4;
  assert.ok(filamentsOf(part).includes(4));
  setBodyHardware(part, 1, true);
  setBodyOff(part, 2, true);
  assert.deepEqual(filamentsOf(part), [1]);
  // left off isn't hardware: no pause for it
  setBodyHardware(part, 2, true);
  setBodyOff(part, 2, true);
  assert.equal(part.parts[2].hardware, undefined);
  assert.deepEqual(hardwareOf([part]).map((h) => h.name), ['Label']);
  // a body left off is never the main body, however big (the clamp is the biggest here)
  assert.equal(mainIndex(part), 0);
  const again = withMesh(part, [
    { name: 'Bracket', color: null, positions: box([0, 0, 0], [40, 40, 10]) },
    { name: 'Label', color: null, positions: box([10, 10, 10], [30, 20, 10.6]) },
    { name: 'Clamp', color: null, positions: box([-200, 0, 0], [0, 40, 80]) },
  ]);
  assert.equal(again.parts[2].off, true);
  assert.equal(again.parts[1].hardware, true);
  // turning hardware back on for a body left off prints it again (as hardware)
  setBodyHardware(part, 2, true);
  assert.equal(part.parts[2].off, undefined);
});

test('off: the bodies sent to the slicer leave it out, and the bed check and arrange ignore it', () => {
  const part = withClamp();
  const bed = { width: 256, depth: 256, height: 250 };
  // moved so the bracket is in the middle of the bed: the clamp still reaches past its edge
  part.x = 50;
  assert.equal(outOfBounds(part, bed), true);
  setBodyOff(part, 2, true);
  assert.equal(outOfBounds(part, bed), false);
  const fp = footprint(part);
  assert.ok(fp.minX > 120 && fp.maxX < 180, JSON.stringify(fp));
  assert.ok(fp.maxX - fp.minX < 41 && fp.maxY - fp.minY < 41, JSON.stringify(fp));
  assert.ok(fp.height < 11, `height ${fp.height}`);
  // what print.js sends: bakedParts without the bodies left off
  const sent = bakedParts(part).filter((p) => !p.off).map((p) => p.name);
  assert.deepEqual(sent, ['Bracket', 'Label']);
});

test('off: splitting a part leaves the bodies left off with the main body', () => {
  const part = withClamp();
  setBodyOff(part, 2, true);
  const pieces = splitPart(part, [[1]]);
  assert.equal(pieces.length, 2);
  const home = pieces.find((p) => p.indexes.includes(0));
  assert.ok(home.indexes.includes(2), JSON.stringify(pieces.map((p) => p.indexes)));
  assert.equal(home.part.parts.find((p) => p.name === 'Clamp').off, true);
});

// Inserted hardware from a body's name: HoleX names the solids it makes for hardware "HoleX Insertable
// Hardware". tests/data/holex-insertable-hardware.stp is Inventor's own STEP export of a block with five
// hex nut pockets (PartInsertTest.ipt), its nut bodies renamed as HoleX names them.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readStep, solidNames, stepText } from '../../src/hangar/main/slicer/step.js';
import { HARDWARE_NAME, autoHardware, filamentsOf, groupBodies, hardwareOf, mainIndex, makePart } from '../../src/hangar/renderer/js/slicer/plate.js';

const DATA = path.join(path.dirname(fileURLToPath(import.meta.url)), 'data');

test('auto hardware: the names that count', () => {
  for (const n of ['HoleX Insertable Hardware', 'HoleX Insertable Hardware 3', 'Inserted hardware', 'insertable_hardware', 'M3 nut (Insertable Hardware)']) assert.ok(HARDWARE_NAME.test(n), n);
  for (const n of ['Solid1', 'Hardware', 'Insert', 'Heat-set insert', 'Hardware insert']) assert.ok(!HARDWARE_NAME.test(n), n);
});

test('auto hardware: STEP bodies keep their Inventor names, in the order the reader returns them', async () => {
  const text = fs.readFileSync(path.join(DATA, 'holex-insertable-hardware.stp'), 'latin1');
  assert.deepEqual(solidNames(text), ['Solid1', ...Array(5).fill('HoleX Insertable Hardware')]);
  assert.equal(stepText("It''s \\X2\\00E9\\X0\\"), "It's é");
  // an assembly (two lists of bodies): no names, rather than names on the wrong bodies
  assert.equal(solidNames("#1=MANIFOLD_SOLID_BREP('A',#9);#2=MANIFOLD_SOLID_BREP('B',#9);#3=ADVANCED_BREP_SHAPE_REPRESENTATION('',(#1),#7);#4=ADVANCED_BREP_SHAPE_REPRESENTATION('',(#2),#7);"), null);
  const { bodies } = await readStep(fs.readFileSync(path.join(DATA, 'holex-insertable-hardware.stp')));
  assert.deepEqual(bodies.map((b) => b.name), ['Solid1', ...Array(5).fill('HoleX Insertable Hardware')]);
  // the nuts are the small ones (a hex prism each), the block the big one
  assert.ok(bodies[0].positions.length > bodies[1].positions.length * 20);
});

test('auto hardware: the HoleX bodies are marked when the part comes in, the block stays the printed main body', async () => {
  const { bodies } = await readStep(fs.readFileSync(path.join(DATA, 'holex-insertable-hardware.stp')));
  const groups = groupBodies(bodies);
  assert.equal(groups.length, 1, 'the nuts sit in the block: one part');
  const part = makePart('PartInsertTest', groups[0].map((i) => bodies[i]), { filament: 1 });
  assert.deepEqual(autoHardware(part), Array(5).fill('HoleX Insertable Hardware'));
  assert.equal(part.parts[mainIndex(part)].name, 'Solid1');
  assert.deepEqual(filamentsOf(part), [1]);
  assert.equal(hardwareOf([part]).length, 5);
  // nothing named so: nothing marked; every body named so: nothing marked (something has to print)
  const plain = makePart('P', [{ name: 'Solid1', positions: bodies[0].positions }, { name: 'Solid2', positions: bodies[1].positions }]);
  assert.deepEqual(autoHardware(plain), []);
  const all = makePart('P', [{ name: 'Inserted hardware', positions: bodies[0].positions }, { name: 'Inserted hardware', positions: bodies[1].positions }]);
  assert.deepEqual(autoHardware(all), []);
  assert.deepEqual(autoHardware(makePart('One', [{ name: 'Inserted hardware', positions: bodies[1].positions }])), []);
});

// A model handed to EZSlicer by another program (src/main/handoff.js: ezslicer://open?file=… or --open), and the turn
// that makes a part Inventor sent stand as it does there (src/shared/orient.js).   npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { filesFrom, MODEL_EXTS, PROTOCOL } from '../src/main/handoff.js';

const here = (...p) => path.resolve('C:/parts', ...p);
const exists = (p) => !/missing/i.test(p);

test('the link and the command line hand over model files', () => {
  assert.equal(PROTOCOL, 'ezslicer');
  assert.deepEqual(MODEL_EXTS, ['.stl', '.3mf', '.obj', '.step', '.stp']);
  const link = `ezslicer://open?file=${encodeURIComponent('C:/parts/my part.stp')}&file=${encodeURIComponent('C:/parts/b.stl')}`;
  assert.deepEqual(filesFrom(['EZSlicer.exe', link], { exists }).files, [here('my part.stp'), here('b.stl')]);
  assert.deepEqual(filesFrom(['EZSlicer.exe', '--open', 'C:/parts/a.3mf', '--open=C:/parts/c.obj'], { exists }).files, [here('a.3mf'), here('c.obj')]);
  assert.deepEqual(filesFrom(['EZSlicer.exe', 'ezslicer:open?file=C%3A%5Cparts%5Cx.step'], { exists }).files, [here('x.step')]);
  // the same file twice: once
  assert.equal(filesFrom([link, link], { exists }).files.length, 2);
});

test('nothing else in a link does anything', () => {
  const r = filesFrom([
    'ezslicer://delete?file=C%3A%5Cparts%5Ca.stl', // only "open"
    'ezslicer://open?file=C%3A%5Cparts%5Cnotes.txt', // not a model
    'ezslicer://open?file=C%3A%5Cparts%5Cmissing.stl', // not on this PC
    'jethangar://print?file=C%3A%5Cparts%5Ca.stl', // Hangar's, not ours
    '--smoke',
  ], { exists });
  assert.deepEqual(r.files, []);
  assert.deepEqual(r.rejected.map((x) => x.why), [`not a model EZSlicer opens (${MODEL_EXTS.join(', ')})`, 'not on this PC']);
});


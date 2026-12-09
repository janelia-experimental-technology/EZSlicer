// The Recent tab's files (main/slicer/recent-models.js) and where a dropped part lands (plate.js placeNear).   npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { recentModels, withFolder } from '../../src/hangar/main/slicer/recent-models.js';
import { footprint, makeObject, placeNear } from '../../src/hangar/renderer/js/slicer/plate.js';

const DAY = 24 * 3600e3;

test('recent models: from the usual folders, a recent Inventor file’s folder and Hangar’s own, newest first', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hangar-recent-'));
  const now = Date.now();
  const put = (rel, ageDays) => {
    const file = path.join(home, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'solid x\nendsolid x\n');
    const t = new Date(now - ageDays * DAY);
    fs.utimesSync(file, t, t);
    return file;
  };
  put('Downloads/bracket.stl', 1);
  put('Desktop/old.stl', 90); // too old
  put('Documents/Jobs/lid.STEP', 2); // one level down
  put('Documents/Jobs/deep/far/hidden.stl', 1); // too deep
  put('Documents/notes.txt', 1);
  const ipt = put('Vault/Clamp/Clamp.ipt', 0);
  put('Vault/Clamp/Clamp.stl', 0.5); // next to a recent Inventor file
  put('Vault/Clamp/OldVersions/Clamp.1.stl', 0.2); // Inventor's backups: skipped
  put('Picked/knob.stp', 3); // a folder Hangar opened a model from
  const saved = put('Projects/Rig/Print/Port Plugs.stl', 0.1); // saved from Inventor, nowhere Hangar looks
  put('Projects/Rig/Print/Port Plugs.dwg', 0.1);
  put('Opened/Here/cover.stl', 4); // in a folder opened lately in Explorer
  const photo = put('Pictures/photo.png', 0.1);
  const recentDir = path.join(home, 'Recent');
  fs.mkdirSync(recentDir);
  // Windows names them without the extension, and numbers repeats
  const links = { 'Clamp.lnk': ipt, 'Port Plugs (3).lnk': saved, 'photo.lnk': photo, 'Here.lnk': path.join(home, 'Opened', 'Here'), 'ms-screenclip (2).lnk': null };
  for (const name of Object.keys(links)) fs.writeFileSync(path.join(recentDir, name), '');
  const old = path.join(recentDir, 'Ancient.lnk');
  fs.writeFileSync(old, '');
  fs.utimesSync(old, new Date(now - 200 * DAY), new Date(now - 200 * DAY)); // too old to read
  const read = [];
  const list = recentModels({
    home, recentDir, now, folders: [path.join(home, 'Picked')],
    readShortcut: (lnk) => { read.push(path.basename(lnk)); return links[path.basename(lnk)] ?? null; },
  });
  return list.then((files) => {
    assert.deepEqual(files.map((f) => `${f.name}${f.ext}`), ['Port Plugs.stl', 'Clamp.stl', 'bracket.stl', 'lid.step', 'knob.stp', 'cover.stl']);
    assert.deepEqual(read.sort(), Object.keys(links).sort(), 'every recent shortcut is read, whatever its name');
    const lid = files.find((f) => f.name === 'lid');
    assert.equal(lid.folder, path.join(home, 'Documents', 'Jobs'));
    assert.ok(lid.size > 0 && lid.mtime > 0);
    fs.rmSync(home, { recursive: true, force: true });
  });
});

test('recent models: each tile shows what tells it from the files beside it', async () => {
  const { shortName } = await import('../../src/hangar/renderer/js/slicer/recent-models.js');
  const names = ['Trough Rig - Port Plugs', 'Trough Rig - Modular Poke Panel Slide V8 - Port 4', 'Hook Mnt', 'Fish Shelf Insert - Swim Lane 80mm'];
  assert.equal(shortName(names[0], names), 'Port Plugs', 'the project name they share is left off');
  assert.equal(shortName(names[1], names), 'Modular…V8 - Port 4', 'a long one keeps its end, where the port number is');
  assert.equal(shortName(names[2], names), 'Hook Mnt');
  assert.equal(shortName(names[3], names), 'Fish…Lane 80mm', 'nothing shared: the whole name, shortened between words');
  assert.equal(shortName('MCMASTER_14025A52_Magnet-Mount Hook', names), 'MCMASTER…Mount Hook');
  assert.equal(shortName('Trough Rig - Poke Panel Cover V2', ['Trough Rig - Port Plugs']), 'Poke Panel Cover V2');
  assert.equal(shortName('Bracket', ['Bracket']), 'Bracket');
});

test('recent models: the folders Hangar opened models from, newest first, a dozen kept', () => {
  let folders = [];
  for (let i = 0; i < 14; i += 1) folders = withFolder(folders, `C:\\Parts\\${i}\\part.stl`);
  assert.equal(folders.length, 12);
  assert.equal(folders[0], path.dirname('C:\\Parts\\13\\part.stl'));
  folders = withFolder(folders, 'C:\\PARTS\\5\\other.step');
  assert.equal(folders.filter((d) => d.toLowerCase().endsWith('parts\\5')).length, 1, 'not twice');
  assert.equal(folders[0], path.dirname('C:\\PARTS\\5\\other.step'));
});

// a 20 × 20 × 10 block
function block(name) {
  const p = [];
  const q = (a, b, c, d) => p.push(...a, ...b, ...c, ...a, ...c, ...d);
  const v = (x, y, z) => [x * 20, y * 20, z * 10];
  q(v(0, 0, 0), v(1, 0, 0), v(1, 1, 0), v(0, 1, 0));
  q(v(0, 0, 1), v(1, 0, 1), v(1, 1, 1), v(0, 1, 1));
  q(v(0, 0, 0), v(1, 0, 0), v(1, 0, 1), v(0, 0, 1));
  q(v(0, 1, 0), v(1, 1, 0), v(1, 1, 1), v(0, 1, 1));
  return makeObject(name, new Float32Array(p));
}

test('a dropped part lands where it was dropped, or at the nearest free spot', () => {
  const bed = { width: 256, depth: 256, height: 250, exclude: [] };
  const a = block('a');
  assert.deepEqual(placeNear(a, bed, { x: 100, y: 80 }), { x: 100, y: 80 });
  // next to the edge: pulled in until it's on the bed
  const edge = placeNear(a, bed, { x: 2, y: 128 });
  assert.ok(footprint({ ...a, ...edge }).minX >= 2 && edge.x < 20, JSON.stringify(edge));
  // on top of another part: beside it, not on it, and close by
  const other = footprint({ ...a, x: 100, y: 80 });
  const spot = placeNear(a, bed, { x: 100, y: 80 }, { keepOut: [other] });
  const fp = footprint({ ...a, ...spot });
  const apart = fp.minX >= other.maxX + 6 || fp.maxX + 6 <= other.minX || fp.minY >= other.maxY + 6 || fp.maxY + 6 <= other.minY;
  assert.ok(apart, JSON.stringify({ spot, other }));
  assert.ok(Math.hypot(spot.x - 100, spot.y - 80) < 30, 'the nearest free spot');
  // nowhere to go
  assert.equal(placeNear(a, { width: 15, depth: 15, height: 50, exclude: [] }, { x: 7, y: 7 }), null);
});

// Reads model files for the plate: STL, OBJ and 3MF (including Bambu / Orca / Prusa projects,
// whose meshes live in separate files and are placed with component and build transforms), and
// STEP for the FDM slicer (step.js).
import fs from 'node:fs';
import path from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { parseSTL } from '../../renderer/js/core/stl.js';
import { readStep } from './step.js';
import { frameFor, turnEntries } from './orient.js';

const MAX_BYTES = 400 * 1024 * 1024;

function matrix(attr) {
  if (!attr) return null;
  const m = attr.trim().split(/\s+/).map(Number);
  return m.length === 12 ? m : null;
}

// 3MF matrices are row-major 4x3 (point * M): x' = x*m0 + y*m3 + z*m6 + m9, …
function apply(m, x, y, z) {
  if (!m) return [x, y, z];
  return [x * m[0] + y * m[3] + z * m[6] + m[9], x * m[1] + y * m[4] + z * m[7] + m[10], x * m[2] + y * m[5] + z * m[8] + m[11]];
}

function combine(a, b) {
  // apply a, then b
  if (!a) return b;
  if (!b) return a;
  const r = new Array(12);
  for (let row = 0; row < 4; row += 1) {
    for (let col = 0; col < 3; col += 1) {
      const ax = row < 3 ? a[row * 3] : a[9];
      const ay = row < 3 ? a[row * 3 + 1] : a[10];
      const az = row < 3 ? a[row * 3 + 2] : a[11];
      r[row * 3 + col] = ax * b[col] + ay * b[3 + col] + az * b[6 + col] + (row === 3 ? b[9 + col] : 0);
    }
  }
  return r;
}

export function read3mf(buffer) {
  const zip = unzipSync(new Uint8Array(buffer), { filter: (f) => f.name.endsWith('.model') });
  const files = new Map(Object.entries(zip).map(([name, data]) => [`/${name}`, strFromU8(data)]));
  const objects = new Map(); // "file#id" -> { mesh?, components?, name }
  for (const [file, xml] of files) {
    for (const m of xml.matchAll(/<object\b([^>]*)>([\s\S]*?)<\/object>/g)) {
      const id = m[1].match(/\bid="(\d+)"/)?.[1];
      const name = m[1].match(/\bname="([^"]*)"/)?.[1] ?? '';
      const body = m[2];
      const entry = { name };
      const mesh = body.match(/<mesh>([\s\S]*?)<\/mesh>/);
      if (mesh) {
        const verts = [];
        for (const v of mesh[1].matchAll(/<vertex\s+x="([^"]+)"\s+y="([^"]+)"\s+z="([^"]+)"/g)) verts.push(+v[1], +v[2], +v[3]);
        const tris = [];
        for (const t of mesh[1].matchAll(/<triangle\s+v1="(\d+)"\s+v2="(\d+)"\s+v3="(\d+)"/g)) tris.push(+t[1], +t[2], +t[3]);
        entry.verts = verts;
        entry.tris = tris;
      }
      const comps = [...body.matchAll(/<component\b([^>]*)\/>/g)].map((c) => ({
        id: c[1].match(/objectid="(\d+)"/)?.[1],
        file: c[1].match(/p:path="([^"]+)"/)?.[1] ?? file,
        m: matrix(c[1].match(/transform="([^"]+)"/)?.[1]),
      }));
      if (comps.length) entry.components = comps;
      objects.set(`${file}#${id}`, entry);
    }
  }
  const root = files.has('/3D/3dmodel.model') ? '/3D/3dmodel.model' : [...files.keys()][0];
  const items = [...(files.get(root) ?? '').matchAll(/<item\b([^>]*)\/>/g)].map((i) => ({
    id: i[1].match(/objectid="(\d+)"/)?.[1],
    m: matrix(i[1].match(/transform="([^"]+)"/)?.[1]),
    printable: i[1].match(/printable="([01])"/)?.[1] !== '0',
  }));

  const out = [];
  const collect = (key, m, acc, depth = 0) => {
    const obj = objects.get(key);
    if (!obj || depth > 8) return;
    if (obj.verts) {
      for (let t = 0; t < obj.tris.length; t += 1) {
        const vi = obj.tris[t] * 3;
        acc.push(...apply(m, obj.verts[vi], obj.verts[vi + 1], obj.verts[vi + 2]));
      }
    }
    for (const c of obj.components ?? []) collect(`${c.file}#${c.id}`, combine(c.m, m), acc, depth + 1);
  };
  for (const item of items) {
    if (!item.printable) continue;
    const acc = [];
    collect(`${root}#${item.id}`, item.m, acc);
    if (acc.length) out.push({ name: objects.get(`${root}#${item.id}`)?.name || `Object ${out.length + 1}`, positions: Float32Array.from(acc) });
  }
  if (!out.length) throw new Error('No printable objects in this 3MF.');
  return out;
}

// STEP: [{ name, bodies: [{ name, color, positions }] }], one entry per file,
// its solid bodies where the file puts them; the window makes parts of the bodies that touch.
export const STEP_EXTENSIONS = ['.step', '.stp'];

// Each entry also says where it came from (file, and index: its place in the file), so the slicer can
// read it again when it's saved over (Reload from disk). A model Inventor sent comes turned so its Top is up
// (orient.js: the <file>.jethangar.json beside it).
export async function readModel(file) {
  return turnEntries(await readEntries(file), frameFor(file)).map((o, index) => ({ ...o, file, index }));
}

async function readEntries(file) {
  const stat = fs.statSync(file);
  if (stat.size > MAX_BYTES) throw new Error('That model is over 400 MB.');
  const ext = path.extname(file).toLowerCase();
  const name = path.basename(file, path.extname(file)).replace(/\.gcode$/i, '');
  const data = fs.readFileSync(file);
  if (ext === '.stl') return [{ name, positions: parseSTL(data).positions }];
  if (ext === '.3mf') return read3mf(data).map((o, i, all) => ({ ...o, name: all.length > 1 ? `${o.name || name} ${i + 1}` : (o.name || name) }));
  if (ext === '.obj') return [{ name, text: data.toString('utf8') }]; // parsed in the window
  if (STEP_EXTENSIONS.includes(ext)) return [{ name, ...(await readStep(data)) }];
  throw new Error(`Hangar can’t open ${ext} models yet (STL, STEP, 3MF and OBJ work).`);
}

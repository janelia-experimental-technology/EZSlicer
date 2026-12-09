// STEP files (Inventor's, for a part with several solid bodies, like a logo filled in flush in its
// own bodies) for the FDM slicer: each solid body as a triangle mesh, with its name and color.
// OpenCASCADE does the reading, as WebAssembly (occt-import-js, LGPL-2.1, used unmodified).
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let occt = null;

// Print-grade triangles: at most 0.01 mm off the true surface and 20° per segment, so small holes
// and fillets stay round without making huge meshes (both in mm, whatever unit the file uses).
export const TESSELLATION = { linearUnit: 'millimeter', linearDeflectionType: 'absolute_value', linearDeflection: 0.01, angularDeflection: 0.35 };

async function reader() {
  occt ??= require('occt-import-js')();
  return occt;
}

const hex = (rgb) => (Array.isArray(rgb) && rgb.length >= 3
  ? `#${rgb.slice(0, 3).map((c) => Math.max(0, Math.min(255, Math.round(c * 255))).toString(16).padStart(2, '0')).join('')}`
  : null);

// The color most of a body's faces have, when the body itself has none.
function faceColor(mesh) {
  const counts = new Map();
  for (const f of mesh.brep_faces ?? []) {
    const c = hex(f.color);
    if (c) counts.set(c, (counts.get(c) ?? 0) + (f.last - f.first + 1));
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

// A STEP string's text: '' is a quote; \X2\…\X0\ is UTF-16 in hex (Inventor writes non-ASCII names so).
export function stepText(s) {
  return String(s).replace(/''/g, "'").replace(/\\X2\\([0-9A-F]+)\\X0\\/gi, (_, hex) => String.fromCharCode(...(hex.match(/.{4}/g) ?? []).map((h) => parseInt(h, 16))));
}

// The solid bodies' names, in the order the part lists them (Inventor: MANIFOLD_SOLID_BREP('Solid1', …),
// listed by its ADVANCED_BREP_SHAPE_REPRESENTATION). occt-import-js returns the bodies in that order but
// without the names, so a "HoleX Insertable Hardware" body would arrive as "Body 2". Only for a file with
// one such list (one part): in an assembly the order of the parts is the reader's own. → [name] or null
export function solidNames(text) {
  const solids = new Map();
  for (const m of text.matchAll(/#(\d+)\s*=\s*(?:MANIFOLD_SOLID_BREP|BREP_WITH_VOIDS)\s*\(\s*'((?:[^']|'')*)'/g)) solids.set(m[1], stepText(m[2]));
  if (!solids.size) return null;
  const lists = [...text.matchAll(/=\s*[A-Z_]*SHAPE_REPRESENTATION\s*\(\s*'(?:[^']|'')*'\s*,\s*\(([^)]*)\)/g)]
    .map((m) => m[1].split(',').map((x) => x.trim().replace(/^#/, '')).filter((id) => solids.has(id)))
    .filter((ids) => ids.length);
  if (lists.length !== 1) return null;
  return lists[0].map((id) => solids.get(id));
}

// buffer: the file's bytes. Returns { bodies: [{ name, color: '#rrggbb' | null, positions }] }, the
// bodies where the file puts them (in mm), positions a triangle soup (9 floats per triangle).
export async function readStep(buffer) {
  const lib = await reader();
  const result = lib.ReadStepFile(new Uint8Array(buffer), TESSELLATION);
  if (!result?.success) throw new Error('This STEP file couldn’t be read. Export it again from Inventor (STEP AP214 or AP242).');
  // the bodies' own names from the file, when the reader gives none (see solidNames)
  let names = null;
  try {
    const list = solidNames(Buffer.from(buffer).toString('latin1'));
    if (list && list.length === result.meshes.length) names = list;
  } catch {
    // keep "Body n"
  }
  const bodies = [];
  result.meshes.forEach((m, i) => {
    const p = m.attributes?.position?.array ?? [];
    const idx = m.index?.array ?? [];
    if (!idx.length) return;
    const positions = new Float32Array(idx.length * 3);
    for (let t = 0; t < idx.length; t += 1) {
      positions[t * 3] = p[idx[t] * 3];
      positions[t * 3 + 1] = p[idx[t] * 3 + 1];
      positions[t * 3 + 2] = p[idx[t] * 3 + 2];
    }
    bodies.push({ name: String(m.name ?? '').trim() || names?.[i]?.trim() || `Body ${i + 1}`, color: hex(m.color) ?? faceColor(m), positions });
  });
  if (!bodies.length) throw new Error('This STEP file has no solid bodies to print.');
  return { bodies };
}

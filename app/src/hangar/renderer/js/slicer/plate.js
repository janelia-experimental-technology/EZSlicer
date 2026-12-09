// The build plate's objects: meshes plus where they sit (x, y), their turn about Z and scale.
// Reorienting (90° about X or Y) is baked into the mesh. For slicing, the full transform is baked
// so the slicer (OrcaSlicer) gets every object exactly where it was placed.
import { measure } from '../core/stl.js';

let nextId = 1;

// Center a mesh in XY on the origin and stand it on z = 0.
export function normalize(positions) {
  const m = measure(positions);
  const cx = (m.min[0] + m.max[0]) / 2;
  const cy = (m.min[1] + m.max[1]) / 2;
  const out = new Float32Array(positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    out[i] = positions[i] - cx;
    out[i + 1] = positions[i + 1] - cy;
    out[i + 2] = positions[i + 2] - m.min[2];
  }
  return { positions: out, size: m.size, triangles: m.triangles, volume: m.volume };
}

export function makeObject(name, positions, { x = 0, y = 0, filament = 0 } = {}) {
  const n = normalize(positions);
  return { id: nextId++, name, base: n.positions, size: n.size, triangles: n.triangles, volume: n.volume, x, y, rotZ: 0, scale: 1, filament };
}

// a new part id (a part read back from a project gets one, so it can't clash with the parts already made)
export const freshId = () => nextId++;

export function duplicate(obj) {
  return { ...obj, id: nextId++, x: obj.x + obj.size[0] * obj.scale + 5, base: obj.base, ...(obj.parts ? { parts: obj.parts.map((p) => ({ ...p })) } : {}) };
}

// ---- parts made of several bodies ------------------------------------------------------------------
// A STEP's solid bodies (or Inventor's one STL per body) that belong together: a part with a logo
// filled in flush, say. The bodies are kept as ranges of the part's one mesh,
// parts: [{ name, color (from the CAD file, or null), tri0, tris, filament }], so moving, turning,
// laying on a face and arranging all work on the whole part. Every transform in this file maps the
// mesh triangle for triangle, which keeps the ranges right.

// bodies: [{ name, color, positions }] → one plate object (with parts when there's more than one)
export function makePart(name, bodies, { x = 0, y = 0, filament = 0 } = {}) {
  if (bodies.length === 1) return makeObject(name, bodies[0].positions, { x, y, filament });
  const all = new Float32Array(bodies.reduce((s, b) => s + b.positions.length, 0));
  const parts = [];
  let at = 0;
  for (const b of bodies) {
    all.set(b.positions, at);
    parts.push({ name: b.name, color: b.color ?? null, tri0: at / 9, tris: b.positions.length / 9, filament, bulk: bulkOf(b.positions) });
    at += b.positions.length;
  }
  return { ...makeObject(name, all, { x, y, filament }), parts };
}

// A part's bodies in the groups that usually print in one filament: the main body alone, then the
// rest by their Inventor color (a navy logo, white text), else by name ("Text1", "Text2" → Text;
// "Body 2" … "Body 13" → one group). [{ key, name, indexes, main? }], the main body's group first.
const GENERIC = /^(body|bodies|solid|solid body|part|feature|shell|)$/i;
const stemOf = (name) => String(name ?? '').replace(/[\s_\-.:#(]*\d+\)?$/, '').trim();
export function bodyGroups(obj) {
  const parts = partsOf(obj);
  const main = mainIndex(obj);
  const groups = [{ key: 'main', name: parts[main].name, indexes: [main], main: true }];
  const byKey = new Map();
  parts.forEach((p, i) => {
    if (i === main) return;
    const color = /^#?[0-9a-f]{6}$/i.test(String(p.color ?? '')) ? String(p.color).replace('#', '').toLowerCase() : '';
    const key = color ? `c:${color}` : `n:${stemOf(p.name).toLowerCase()}`;
    if (!byKey.has(key)) {
      const g = { key, indexes: [] };
      byKey.set(key, g);
      groups.push(g);
    }
    byKey.get(key).indexes.push(i);
  });
  let details = 0;
  for (const g of groups.slice(1)) {
    const stems = [...new Set(g.indexes.map((i) => stemOf(parts[i].name)))];
    if (g.indexes.length === 1) g.name = parts[g.indexes[0]].name;
    else if (stems.length === 1 && !GENERIC.test(stems[0])) g.name = stems[0];
    else g.name = 'Details';
  }
  // two groups both called "Details": number them
  const plain = groups.filter((x) => x.name === 'Details');
  if (plain.length > 1) for (const g of plain) g.name = `Details ${++details}`;
  return groups;
}

// ---- splitting a part into separate parts ------------------------------------------------------------
// A STEP's bodies that touch come in as one part. To print them apart: groups are lists of body indexes
// (partsOf); each becomes its own part, standing on the bed the way the part is turned now, its bodies
// keeping their filaments and colors. Bodies in no group stay together as one more part. The part with the
// main body keeps the part's name. Inserted hardware goes with it too: it's put into the main body.
// → [{ part, indexes }] (indexes: which of obj's bodies it has); [] when there's nothing to split.
// numbered(taken): for parts whose bodies have no name of their own ("Solid1"), a function giving the next
// name each call (taken: the names the others got); without it, "<part> 1", "<part> 2" by place.
export function splitPart(obj, groups, { numbered = null } = {}) {
  const parts = partsOf(obj);
  const main = mainIndex(obj);
  const taken = new Set();
  const sets = [];
  for (const g of groups ?? []) {
    const list = [...new Set([].concat(g))].filter((i) => Number.isInteger(i) && i >= 0 && i < parts.length && !taken.has(i) && !parts[i].hardware && !parts[i].off);
    list.forEach((i) => taken.add(i));
    if (list.length) sets.push(list);
  }
  const rest = parts.map((_, i) => i).filter((i) => !taken.has(i) && !parts[i].hardware && !parts[i].off);
  if (rest.length) sets.unshift(rest);
  if (sets.length < 2) return [];
  const hardware = parts.map((p, i) => (p.hardware || p.off ? i : -1)).filter((i) => i >= 0); // and bodies left off
  const home = sets.find((s) => s.includes(main)) ?? sets[0];
  home.push(...hardware);
  home.sort((a, b) => a - b);
  const names = sets.map((indexes) => pieceName(obj, parts, indexes, indexes.includes(main)));
  const next = numbered?.(names.filter(Boolean)) ?? null;
  return sets.map((indexes, k) => {
    const bodies = indexes.map((i) => ({ name: parts[i].name, color: parts[i].color, positions: obj.base.slice(parts[i].tri0 * 9, (parts[i].tri0 + parts[i].tris) * 9) }));
    const made = makePart(names[k] ?? (next ? next() : `${obj.name} ${k + 1}`), bodies, { filament: parts[indexes[0]].filament });
    if (made.parts) {
      made.parts = made.parts.map((p, j) => ({ ...p, filament: parts[indexes[j]].filament, ...(parts[indexes[j]].hardware ? { hardware: true } : {}), ...(parts[indexes[j]].off ? { off: true } : {}) }));
      made.filament = mainBody(made).filament;
    }
    // turned and scaled as the part was (its tilts are in the mesh, so rot carries over for Reload from disk)
    return { part: { ...made, x: obj.x, y: obj.y, rotZ: obj.rotZ, scale: obj.scale, ...(obj.rot ? { rot: obj.rot } : {}) }, indexes };
  });
}

// A split-off part's name: the part's own for the one with its main body; else the body's (or its bodies'
// shared one, "Text1", "Text2" → Text); null when the bodies are only "Solid1", "Body 2" (it gets a number).
function pieceName(obj, parts, indexes, hasMain) {
  if (hasMain) return obj.name;
  const printed = indexes.filter((i) => !parts[i].hardware);
  if (printed.length === 1 && !GENERIC.test(stemOf(parts[printed[0]].name))) return parts[printed[0]].name;
  const stems = [...new Set(printed.map((i) => stemOf(parts[i].name)))];
  return stems.length === 1 && !GENERIC.test(stems[0]) ? stems[0] : null;
}

// How big a body is, to tell the part from its inlays: its volume (mm³), or its box's for a mesh that
// isn't closed. Not its triangles: a logo's curved letters have far more than a plain base.
function bulkOf(p) {
  let v = 0;
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = [p[i], p[i + 1], p[i + 2], p[i + 3], p[i + 4], p[i + 5], p[i + 6], p[i + 7], p[i + 8]];
    v += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
    for (let k = 0; k < 9; k += 1) {
      const j = k % 3;
      lo[j] = Math.min(lo[j], p[i + k]);
      hi[j] = Math.max(hi[j], p[i + k]);
    }
  }
  const box = p.length ? (hi[0] - lo[0]) * (hi[1] - lo[1]) * (hi[2] - lo[2]) : 0;
  return Math.abs(v) > box * 0.01 ? Math.abs(v) : box;
}

// A part's bodies; one that covers the whole mesh when it has no parts.
export function partsOf(obj) {
  return obj.parts?.length ? obj.parts : [{ name: obj.name, color: null, tri0: 0, tris: obj.base.length / 9, filament: obj.filament }];
}

// The filament slots a part prints with (each body's; inserted hardware and bodies left off print with none).
export function filamentsOf(obj) {
  return [...new Set(partsOf(obj).filter((p) => !p.hardware && !p.off).map((p) => p.filament))];
}

// Every body of a part in bed coordinates: [{ name, positions, filament, hardware?, off? }].
export function bakedParts(obj) {
  const all = baked(obj);
  return partsOf(obj).map((p) => ({ name: p.name, filament: p.filament, ...(p.hardware ? { hardware: true } : {}), ...(p.off ? { off: true } : {}), positions: all.slice(p.tri0 * 9, (p.tri0 + p.tris) * 9) }));
}

// ---- bodies left off the print ---------------------------------------------------------------------
// A body of a part made of several can be left off: it stays on the plate (shown faint) but isn't sent to
// the slicer at all, so it prints nothing and needs no filament (a STEP's clamp, a model of the screw, a body
// that's another part's job). Something of the part always prints: the last printed body can't be left off.
export function canBeOff(obj, index) {
  const parts = obj.parts ?? [];
  return parts.length > 1 && Boolean(parts[index]) && parts.some((p, i) => i !== index && !p.off && !p.hardware);
}

export function setBodyOff(obj, index, on) {
  if (!obj.parts?.[index]) return false;
  if (on && !canBeOff(obj, index)) return false;
  if (on) {
    obj.parts[index].off = true;
    delete obj.parts[index].hardware; // left off is not hardware: no pause, no empty space kept
  } else {
    delete obj.parts[index].off;
  }
  obj.filament = mainBody(obj).filament;
  return true;
}

// ---- what a two-nozzle printer's nozzles reach (H2D) -----------------------------------------------
// The machine's extruder areas ("0x0,325x0,325x320,0x320", one per nozzle in the slicer's order) as
// x spans: [{ minX, maxX }]. [] when it doesn't list them.
export function extruderSpans(areas) {
  return (areas ?? []).map((a) => {
    const xs = String(a).split(',').map((pt) => Number(pt.split('x')[0])).filter(Number.isFinite);
    return { minX: Math.min(...xs), maxX: Math.max(...xs) };
  });
}

// Where a part may sit across the plate so every nozzle it prints with reaches all of it, and what
// that nozzle prints around it too. needs: [{ nozzle (1-based), margin (mm) }]: a margin is the brim
// (or the support's own brims) printed around the part by that nozzle. → { minX, maxX }, with
// maxX < minX when it can't fit anywhere; null when no nozzle limits it. OrcaSlicer stops with code
// -102 when anything is out of its nozzle's reach: a 300 mm frame filled the 300 mm both nozzles
// reach, and its 5 mm brim ran past the left nozzle's (2026-11-26).
export function reachSpan(spans, needs) {
  let minX = -Infinity;
  let maxX = Infinity;
  for (const { nozzle, margin = 0 } of needs) {
    const a = spans[nozzle - 1];
    if (!a) continue;
    minX = Math.max(minX, a.minX + margin);
    maxX = Math.min(maxX, a.maxX - margin);
  }
  return Number.isFinite(minX) || Number.isFinite(maxX) ? { minX, maxX } : null;
}

// ---- inserted hardware ---------------------------------------------------------------------------
// A body of a part can be hardware put in during the print (a magnet, a nut, a bearing): it isn't
// printed, its space is kept empty and free of support (project3mf.js), and the print pauses at its
// top so it can be dropped in (hardwarePauses). Only a body of a part made of several: the part's main
// body can't be, and a part on its own would just be a lone piece of hardware on the plate.
export function canBeHardware(obj, index) {
  return Boolean(obj.parts?.length > 1) && index !== mainIndex(obj);
}

export function setBodyHardware(obj, index, on) {
  if (on && !canBeHardware(obj, index)) return false;
  if (!obj.parts?.[index]) return false;
  if (on) {
    obj.parts[index].hardware = true;
    delete obj.parts[index].off; // hardware is part of the print again
  } else delete obj.parts[index].hardware;
  return true;
}

// A body named as inserted hardware: HoleX names the solids it makes for hardware "HoleX Insertable
// Hardware" (and Inventor numbers repeats); "Inserted hardware" or "Insertable hardware" anywhere in a
// name counts too.
export const HARDWARE_NAME = /\binsert(?:ed|able)[\s_-]*hardware\b/i;

// Marks the bodies named as hardware (HARDWARE_NAME) when a part comes in. Never every body of a part
// (something has to be printed); the main body is then the biggest of the rest. → the names marked.
export function autoHardware(obj) {
  if (!(obj.parts?.length > 1)) return [];
  const named = obj.parts.map((p, i) => (HARDWARE_NAME.test(p.name ?? '') ? i : -1)).filter((i) => i >= 0);
  if (!named.length || named.length === obj.parts.length) return [];
  for (const i of named) obj.parts[i].hardware = true;
  obj.filament = mainBody(obj).filament;
  return named.map((i) => obj.parts[i].name);
}

// The hardware bodies of the plate with their top in bed Z (mm): [{ name, top, part }].
export function hardwareOf(objects) {
  const out = [];
  for (const o of objects) {
    if (!o.parts?.some((p) => p.hardware)) continue;
    for (const p of bakedParts(o)) {
      if (!p.hardware) continue;
      let top = -Infinity;
      for (let i = 2; i < p.positions.length; i += 3) top = Math.max(top, p.positions[i]);
      out.push({ name: p.name, top: +top.toFixed(3), part: o.name });
    }
  }
  return out;
}

// Where to pause for each piece of hardware: before the first layer that would close over it. The slicer
// cuts each layer at its middle, so that's the first layer whose middle is above the hardware's top;
// the nozzle then runs at least half a layer above it. layers: [{ z (top of the layer), startGcode? }].
// → [{ z, layer (index), hardware: [names] }], one per layer, in order.
export function hardwarePauses(hardware, layers) {
  const printed = layers.map((L, i) => ({ ...L, i })).filter((L) => !L.startGcode);
  const byLayer = new Map();
  for (const hw of hardware) {
    let prev = 0;
    for (const L of printed) {
      const mid = L.z - (L.z - prev) / 2;
      prev = L.z;
      if (mid > hw.top + 0.001) {
        if (L === printed[0]) break; // under the first layer: nothing to pause for
        const at = byLayer.get(L.i) ?? { z: L.z, layer: L.i, hardware: [] };
        at.hardware.push(hw.name);
        byLayer.set(L.i, at);
        break;
      }
    }
  }
  return [...byLayer.values()].sort((a, b) => a.z - b.z);
}

// The biggest body: the part's own material (the others are inlays, logos and the like).
export function mainBody(obj) {
  return partsOf(obj)[mainIndex(obj)];
}

// Its index in partsOf(obj). By index, not by looking the body up: a one-body part's partsOf() is made
// afresh on every call, so the same body is never the same object twice.
export function mainIndex(obj) {
  const parts = partsOf(obj);
  const size = (p) => p.bulk ?? p.tris; // parts saved before bodies had a size: their triangles
  const printed = (p) => !p.hardware && !p.off; // hardware and bodies left off are never the main body
  let best = parts.findIndex(printed);
  if (best < 0) best = 0;
  for (let i = best + 1; i < parts.length; i += 1) if (printed(parts[i]) && size(parts[i]) > size(parts[best])) best = i;
  return best;
}

// Give body `index` (0 for a one-body part) filament slot `slot`. obj.filament follows the main body.
export function setBodyFilament(obj, index, slot) {
  if (!obj.parts?.length) {
    obj.filament = slot;
    return;
  }
  obj.parts[index].filament = slot;
  obj.filament = mainBody(obj).filament;
}

// Change every body's filament slot with fn(slot) → slot (when slots are removed or reordered).
export function remapFilaments(obj, fn) {
  if (obj.parts?.length) for (const p of obj.parts) p.filament = fn(p.filament);
  obj.filament = fn(obj.filament);
}

// Which bodies belong together: those whose boxes touch or overlap (within gap mm), joined up.
// bodies: [{ positions }] → groups of indices, biggest first. Used for a STEP's bodies (an assembly's
// separate parts come out separate) and for several STLs dropped together.
export function groupBodies(bodies, gap = 0.05) {
  const boxes = bodies.map((b) => {
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    const p = b.positions;
    for (let i = 0; i + 2 < p.length; i += 3) {
      for (let k = 0; k < 3; k += 1) {
        if (p[i + k] < lo[k]) lo[k] = p[i + k];
        if (p[i + k] > hi[k]) hi[k] = p[i + k];
      }
    }
    return { lo, hi };
  });
  const parent = bodies.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let a = 0; a < bodies.length; a += 1) {
    for (let b = a + 1; b < bodies.length; b += 1) {
      const A = boxes[a];
      const B = boxes[b];
      if ([0, 1, 2].every((k) => A.lo[k] <= B.hi[k] + gap && B.lo[k] <= A.hi[k] + gap)) parent[find(a)] = find(b);
    }
  }
  const groups = new Map();
  bodies.forEach((_, i) => {
    const r = find(i);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(i);
  });
  const size = (g) => g.reduce((s, i) => s + bodies[i].positions.length, 0);
  return [...groups.values()].sort((a, b) => size(b) - size(a));
}

// 90° about X or Y (to lay a part down another way), then re-center and re-seat.
export function reorient(obj, axis, quarterTurns = 1) {
  const p = obj.base;
  const out = new Float32Array(p.length);
  const turns = ((quarterTurns % 4) + 4) % 4;
  for (let i = 0; i < p.length; i += 3) {
    let [x, y, z] = [p[i], p[i + 1], p[i + 2]];
    for (let k = 0; k < turns; k += 1) {
      if (axis === 'x') [y, z] = [-z, y];
      else [x, z] = [z, -x];
    }
    out[i] = x;
    out[i + 1] = y;
    out[i + 2] = z;
  }
  const n = normalize(out);
  let m = I3;
  for (let k = 0; k < turns; k += 1) m = mul3(axis === 'x' ? [1, 0, 0, 0, 0, -1, 0, 1, 0] : [0, 0, 1, 0, 1, 0, -1, 0, 0], m);
  return { ...obj, base: n.positions, size: n.size, rot: mul3(m, obj.rot ?? I3) };
}

// ---- what's been done to a part, to do it again to a fresh copy of its file -----------------------
// rot: every turn baked into the mesh since it was read (3×3, row by row); rotZ, scale and where it
// sits are kept apart. A part re-read from disk (Inventor saved over its STL or STEP) gets the same.
export const I3 = Object.freeze([1, 0, 0, 0, 1, 0, 0, 0, 1]);
export function mul3(a, b) {
  const out = new Array(9);
  for (let r = 0; r < 3; r += 1) for (let c = 0; c < 3; c += 1) out[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
  return out;
}

// The part with new bodies (a fresh read of its file): turned the way it was, where it was, its
// bodies keeping their filaments (matched by name, else by place), a new body on the part's own.
export function withMesh(obj, bodies) {
  const made = makePart(obj.name, bodies, { filament: obj.filament });
  const n = normalize(applyRotation(made.base, obj.rot ?? I3));
  const old = obj.parts ?? [];
  const parts = made.parts?.map((p, i) => {
    const same = old.find((q) => q.name === p.name) ?? (old.length === made.parts.length ? old[i] : null);
    return { ...p, filament: same ? same.filament : obj.filament, ...(same?.hardware ? { hardware: true } : {}), ...(same?.off ? { off: true } : {}) };
  });
  const next = { ...obj, base: n.positions, size: n.size, triangles: made.triangles, volume: made.volume };
  if (parts) next.parts = parts;
  else delete next.parts;
  // one body now: it prints with what the main body printed with
  if (!parts && old.length) next.filament = mainBody(obj).filament;
  return next;
}

// ---- turning a part any way -------------------------------------------------------------------
// Rotations are 3×3 matrices, row by row. The mesh (base) holds every tilt; rotZ is the turn
// about the vertical.
export function rotationAbout(axis, angle) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  if (axis === 'x') return [1, 0, 0, 0, c, -s, 0, s, c];
  if (axis === 'y') return [c, 0, s, 0, 1, 0, -s, 0, c];
  return [c, -s, 0, s, c, 0, 0, 0, 1];
}

// The rotation that turns unit vector a onto unit vector b.
export function rotationTaking(a, b) {
  const [ax, ay, az] = a;
  const [bx, by, bz] = b;
  const cx = ay * bz - az * by;
  const cy = az * bx - ax * bz;
  const cz = ax * by - ay * bx;
  const dot = ax * bx + ay * by + az * bz;
  if (dot < -0.999999) {
    // opposite: half a turn about any axis square to a
    const axis = Math.abs(ax) < 0.9 ? [0, -az, ay] : [az, 0, -ax];
    const len = Math.hypot(...axis);
    const [ux, uy, uz] = axis.map((v) => v / len);
    return [2 * ux * ux - 1, 2 * ux * uy, 2 * ux * uz, 2 * ux * uy, 2 * uy * uy - 1, 2 * uy * uz, 2 * ux * uz, 2 * uy * uz, 2 * uz * uz - 1];
  }
  const k = 1 / (1 + dot);
  return [
    cx * cx * k + dot, cx * cy * k - cz, cx * cz * k + cy,
    cy * cx * k + cz, cy * cy * k + dot, cy * cz * k - cx,
    cz * cx * k - cy, cz * cy * k + cx, cz * cz * k + dot,
  ];
}

export function applyRotation(positions, m) {
  const out = new Float32Array(positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i];
    const y = positions[i + 1];
    const z = positions[i + 2];
    out[i] = m[0] * x + m[1] * y + m[2] * z;
    out[i + 1] = m[3] * x + m[4] * y + m[5] * z;
    out[i + 2] = m[6] * x + m[7] * y + m[8] * z;
  }
  return out;
}

// Tilt a part by m (in its own coordinates), then stand it back on the bed where it was.
export function rotated(obj, m) {
  const n = normalize(applyRotation(obj.base, m));
  return { ...obj, base: n.positions, size: n.size, rot: mul3(m, obj.rot ?? I3) };
}

// Turn about the bed's X or Y axis (as you see them), by any angle: the current turn about Z is
// folded into the mesh first so "X" means the bed's X.
export function tilt(obj, axis, angle) {
  const z = rotationAbout('z', obj.rotZ);
  const flat = obj.rotZ ? { ...obj, base: applyRotation(obj.base, z), rotZ: 0, rot: mul3(z, obj.rot ?? I3) } : obj;
  return rotated(flat, rotationAbout(axis, angle));
}

// Lay the part on the face whose outward normal is n (in its own coordinates).
export function layOnFace(obj, n) {
  const len = Math.hypot(...n) || 1;
  return rotated(obj, rotationTaking(n.map((v) => v / len), [0, 0, -1]));
}

// ---- auto orient ---------------------------------------------------------------------------------
// Tries laying the part on each of its big flat faces (and its six sides) and keeps the one that
// sits flattest on the bed with the least overhang to support, a little lower being better.
const OVERHANG_COS = 0.5;   // faces pointing within 60° of straight down need support (30° from flat)
const CONTACT_COS = 0.9986; // ~3°: a face that lies on the bed
const SAMPLE = 250000;      // triangles looked at for a very big mesh

export function orientationScore(positions, down) {
  const [dx, dy, dz] = down;
  const tris = positions.length / 9;
  const step = Math.max(1, Math.ceil(tris / SAMPLE));
  let bottom = -Infinity;
  let top = Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const h = positions[i] * dx + positions[i + 1] * dy + positions[i + 2] * dz;
    if (h > bottom) bottom = h;
    if (h < top) top = h;
  }
  let contact = 0;
  let overhang = 0;
  let total = 0;
  for (let t = 0; t < tris; t += step) {
    const o = t * 9;
    const ux = positions[o + 3] - positions[o];
    const uy = positions[o + 4] - positions[o + 1];
    const uz = positions[o + 5] - positions[o + 2];
    const vx = positions[o + 6] - positions[o];
    const vy = positions[o + 7] - positions[o + 1];
    const vz = positions[o + 8] - positions[o + 2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const twice = Math.hypot(nx, ny, nz);
    if (!twice) continue;
    const area = (twice / 2) * step;
    total += area;
    const facing = (nx * dx + ny * dy + nz * dz) / twice; // 1 = faces straight down
    if (facing < OVERHANG_COS) continue;
    let lowest = Infinity;
    for (let k = 0; k < 3; k += 1) {
      const h = bottom - (positions[o + k * 3] * dx + positions[o + k * 3 + 1] * dy + positions[o + k * 3 + 2] * dz);
      if (h < lowest) lowest = h;
    }
    const onBed = facing > CONTACT_COS && lowest < 0.15;
    if (onBed) contact += area;
    else if (lowest > 0.2) overhang += area * (facing - OVERHANG_COS) / (1 - OVERHANG_COS);
  }
  const height = bottom - top;
  // contact counts most; overhang means support; height a little (taller = slower, wobblier)
  const cost = overhang - 1.4 * contact + 0.05 * height * Math.sqrt(total || 1);
  return { cost, contact, overhang, height, total };
}

// Directions to try as "down": the big flat faces, plus the six sides.
export function candidateDowns(positions, max = 24) {
  const buckets = new Map();
  const tris = positions.length / 9;
  const step = Math.max(1, Math.ceil(tris / SAMPLE));
  for (let t = 0; t < tris; t += step) {
    const o = t * 9;
    const ux = positions[o + 3] - positions[o];
    const uy = positions[o + 4] - positions[o + 1];
    const uz = positions[o + 5] - positions[o + 2];
    const vx = positions[o + 6] - positions[o];
    const vy = positions[o + 7] - positions[o + 1];
    const vz = positions[o + 8] - positions[o + 2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const twice = Math.hypot(nx, ny, nz);
    if (!twice) continue;
    const key = `${Math.round((nx / twice) * 40)},${Math.round((ny / twice) * 40)},${Math.round((nz / twice) * 40)}`;
    const b = buckets.get(key) ?? { area: 0, x: 0, y: 0, z: 0 };
    b.area += twice;
    b.x += nx; // area-weighted: the cross product's length is twice the area
    b.y += ny;
    b.z += nz;
    buckets.set(key, b);
  }
  const faces = [...buckets.values()].sort((a, b) => b.area - a.area).slice(0, max).map((b) => {
    const len = Math.hypot(b.x, b.y, b.z) || 1;
    return [b.x / len, b.y / len, b.z / len];
  });
  return [[0, 0, -1], [0, 0, 1], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], ...faces];
}

// The best way to lay the part down. Returns it re-oriented (unchanged if it's already best).
export function autoOrient(obj) {
  let best = null;
  for (const down of candidateDowns(obj.base)) {
    const s = orientationScore(obj.base, down);
    if (!best || s.cost < best.cost - 1e-6) best = { ...s, down };
  }
  const now = orientationScore(obj.base, [0, 0, -1]);
  // keep the current orientation unless the best one is clearly better
  if (!best || best.cost >= now.cost - Math.max(1, Math.abs(now.cost) * 0.02)) return { obj, changed: false, score: now };
  return { obj: rotated(obj, rotationTaking(best.down, [0, 0, -1])), changed: true, score: best };
}

// Footprint on the bed (after turn and scale), for arranging and the bounds check.
export function footprint(obj) {
  const c = Math.cos(obj.rotZ);
  const s = Math.sin(obj.rotZ);
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const p = obj.base;
  const step = p.length > 600000 ? 9 * 7 : 3; // sample big meshes
  // only what prints: bodies left off don't count (a clamp in the STEP may reach past the bed)
  const ranges = obj.parts?.some((q) => q.off)
    ? obj.parts.filter((q) => !q.off).map((q) => [q.tri0 * 9, (q.tri0 + q.tris) * 9])
    : [[0, p.length]];
  let maxZ = -Infinity;
  for (const [from, to] of ranges) {
    for (let i = from; i < to; i += step) {
      const x = (p[i] * c - p[i + 1] * s) * obj.scale;
      const y = (p[i] * s + p[i + 1] * c) * obj.scale;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (p[i + 2] > maxZ) maxZ = p[i + 2];
    }
  }
  const height = ranges.length === 1 && ranges[0][0] === 0 ? obj.size[2] * obj.scale : Math.max(0, maxZ) * obj.scale;
  return { minX: obj.x + minX, maxX: obj.x + maxX, minY: obj.y + minY, maxY: obj.y + maxY, height };
}

// The part's outline on the bed: the convex hull of what prints (after turn and scale), [[x, y], ...]
// counter-clockwise. The prime tower check goes by it, not by the footprint box: a 245 mm round frame's
// square box reached into the tower's corner when its edge was well clear of it (2026-12-08).
// Kept per mesh for the turn, scale and bodies left off; moving the part only shifts it.
const hulls = new WeakMap();
export function outline(obj) {
  const p = obj.base;
  const offKey = obj.parts?.some((q) => q.off) ? obj.parts.map((q) => (q.off ? 0 : 1)).join('') : '';
  const key = `${obj.rotZ}|${obj.scale}|${offKey}`;
  let got = hulls.get(p);
  if (!got || got.key !== key) {
    const c = Math.cos(obj.rotZ);
    const s = Math.sin(obj.rotZ);
    const step = p.length > 600000 ? 9 * 7 : 3; // as footprint
    const ranges = offKey
      ? obj.parts.filter((q) => !q.off).map((q) => [q.tri0 * 9, (q.tri0 + q.tris) * 9])
      : [[0, p.length]];
    const pts = [];
    for (const [from, to] of ranges) {
      for (let i = from; i < to; i += step) pts.push([(p[i] * c - p[i + 1] * s) * obj.scale, (p[i] * s + p[i + 1] * c) * obj.scale]);
    }
    got = { key, hull: hull2d(pts) };
    hulls.set(p, got);
  }
  return got.hull.map(([x, y]) => [x + obj.x, y + obj.y]);
}

// Andrew's monotone chain: the convex hull of [x, y] points, counter-clockwise, no repeats.
export function hull2d(points) {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const q of pts) {
    while (lower.length >= 2 && cross(lower.at(-2), lower.at(-1), q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const q = pts[i];
    while (upper.length >= 2 && cross(upper.at(-2), upper.at(-1), q) <= 0) upper.pop();
    upper.push(q);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

// Does a convex outline come within `gap` of a box? (separating axes: the box's two and each edge's normal)
export function outlineHits(poly, box, gap = 0) {
  if (!poly.length) return false;
  const b = { minX: box.minX - gap, maxX: box.maxX + gap, minY: box.minY - gap, maxY: box.maxY + gap };
  const xs = poly.map((q) => q[0]);
  const ys = poly.map((q) => q[1]);
  if (Math.min(...xs) >= b.maxX || Math.max(...xs) <= b.minX || Math.min(...ys) >= b.maxY || Math.max(...ys) <= b.minY) return false;
  const corners = [[b.minX, b.minY], [b.maxX, b.minY], [b.maxX, b.maxY], [b.minX, b.maxY]];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const z = poly[(i + 1) % poly.length];
    const nx = z[1] - a[1];
    const ny = a[0] - z[0];
    if (!nx && !ny) continue;
    const proj = (q) => q[0] * nx + q[1] * ny;
    const edge = proj(a);
    // counter-clockwise: the outline is on the side where proj <= edge; the box clear of it if every corner is past
    if (corners.every((q) => proj(q) >= edge)) return false;
  }
  return true;
}

// Mesh in bed coordinates, ready to slice.
export function baked(obj) {
  const c = Math.cos(obj.rotZ);
  const s = Math.sin(obj.rotZ);
  const p = obj.base;
  const out = new Float32Array(p.length);
  for (let i = 0; i < p.length; i += 3) {
    out[i] = (p[i] * c - p[i + 1] * s) * obj.scale + obj.x;
    out[i + 1] = (p[i] * s + p[i + 1] * c) * obj.scale + obj.y;
    out[i + 2] = p[i + 2] * obj.scale;
  }
  return out;
}

// Bed rectangle and keep-out zones from the printer preset.
export function bedOf(machine) {
  const pts = (machine?.printableArea ?? ['0x0', '256x0', '256x256', '0x256']).map((p) => p.split('x').map(Number));
  const exclude = machine?.bedExclude?.length ? [machine.bedExclude.map((p) => p.split('x').map(Number))] : [];
  return {
    width: Math.max(...pts.map((p) => p[0])),
    depth: Math.max(...pts.map((p) => p[1])),
    height: machine?.printableHeight ?? 250,
    exclude: exclude.map((poly) => ({ minX: Math.min(...poly.map((p) => p[0])), maxX: Math.max(...poly.map((p) => p[0])), minY: Math.min(...poly.map((p) => p[1])), maxY: Math.max(...poly.map((p) => p[1])) })),
  };
}

const overlaps = (a, b, gap = 0) => a.minX < b.maxX + gap && a.maxX + gap > b.minX && a.minY < b.maxY + gap && a.maxY + gap > b.minY;

// The first free w × d box scanning rows from (x0, y0) up to (maxX, maxY): a smaller y (then x) is a
// better spot. A box in the way is jumped past, not stepped through 2 mm at a time; a row with no
// room goes on at the lowest height where one of the boxes in its way ends (nothing frees up before).
function firstFit(w, d, { x0, y0, maxX, maxY, obstacles, gap }) {
  let y = y0;
  while (y + d <= maxY + 1e-9) {
    let x = x0;
    let next = Infinity;
    while (x + w <= maxX + 1e-9) {
      const box = { minX: x, maxX: x + w, minY: y, maxY: y + d };
      const hit = obstacles.find((b) => overlaps(box, b, gap));
      if (!hit) return box;
      next = Math.min(next, hit.maxY + gap);
      x = Math.max(x + 0.5, hit.maxX + gap);
    }
    if (!Number.isFinite(next)) return null; // narrower than the part
    y = Math.max(y + 0.5, next);
  }
  return null;
}

// Biggest first, each into the first free spot (a quarter turn too with turn: true, when that packs tighter).
function pack(objects, { x0, y0, maxX, maxY, obstacles = [], gap, turn }) {
  const area = (o) => o.size[0] * o.size[1] * o.scale * o.scale;
  const placed = [...obstacles];
  const result = new Map();
  const boxes = [];
  for (const obj of [...objects].sort((a, b) => area(b) - area(a))) {
    let best = null;
    for (const rotZ of turn ? [obj.rotZ, obj.rotZ + Math.PI / 2] : [obj.rotZ]) {
      const fp0 = footprint({ ...obj, rotZ, x: 0, y: 0 });
      const box = firstFit(fp0.maxX - fp0.minX, fp0.maxY - fp0.minY, { x0, y0, maxX, maxY, obstacles: placed, gap });
      if (!box) continue;
      const reach = box.maxY + box.maxX * 0.001; // keep rows low and tight
      if (!best || reach < best.reach - 0.5) best = { box, fp0, rotZ, reach };
    }
    if (!best) {
      result.set(obj.id, null); // doesn't fit
      continue;
    }
    placed.push(best.box);
    boxes.push({ id: obj.id, ...best.box });
    result.set(obj.id, { x: best.box.minX - best.fp0.minX, y: best.box.minY - best.fp0.minY, rotZ: best.rotZ % (2 * Math.PI) });
  }
  return { result, boxes };
}

const boundsOf = (boxes) => ({
  minX: Math.min(...boxes.map((b) => b.minX)), maxX: Math.max(...boxes.map((b) => b.maxX)),
  minY: Math.min(...boxes.map((b) => b.minY)), maxY: Math.max(...boxes.map((b) => b.maxY)),
});

// How far to move a group of boxes so it sits as near the middle of the plate as it can: on the bed
// (clear of its edges by `edge`) and clear of the keep-out zones. [dx, dy], or null.
function nearCenter(boxes, bed, blocked, { gap, edge }) {
  const bb = boundsOf(boxes);
  const cx = bed.width / 2 - (bb.minX + bb.maxX) / 2;
  const cy = bed.depth / 2 - (bb.minY + bb.maxY) / 2;
  const ok = (dx, dy) => bb.minX + dx >= edge - 1e-9 && bb.maxX + dx <= bed.width - edge + 1e-9
    && bb.minY + dy >= edge - 1e-9 && bb.maxY + dy <= bed.depth - edge + 1e-9
    && !boxes.some((b) => blocked.some((z) => overlaps({ minX: b.minX + dx, maxX: b.maxX + dx, minY: b.minY + dy, maxY: b.maxY + dy }, z, gap)));
  if (ok(cx, cy)) return [cx, cy];
  // rings outward, 2 mm apart; on the first ring with room, the straightest move (straight forward
  // rather than forward and a bit to the side, so the group stays centered the other way)
  const far = Math.hypot(bed.width, bed.depth);
  for (let r = 2; r <= far; r += 2) {
    const steps = Math.max(16, Math.ceil((2 * Math.PI * r) / 0.75));
    let best = null;
    for (let k = 0; k < steps; k += 1) {
      const a = (k / steps) * 2 * Math.PI;
      const dx = r * Math.cos(a);
      const dy = r * Math.sin(a);
      const l1 = Math.abs(dx) + Math.abs(dy);
      if ((!best || l1 < best.l1) && ok(cx + dx, cy + dy)) best = { l1, at: [cx + dx, cy + dy] };
    }
    if (best) return best.at;
  }
  return null;
}

// Packs the parts onto the plate, clear of keep-out zones and each other by `gap`. With turn: true a
// part may be turned a quarter turn if it packs tighter. center: true (Auto arrange) packs them into
// a block about as deep as it is wide and puts the block in the middle of the plate, or as near the
// middle as the keep-out zones let it; when they don't fit as one block (a full plate) they fill the
// plate from the front and the lot is moved toward the middle as far as it goes. Without center, each
// goes to the first free spot from the front-left. Result: id -> { x, y, rotZ } or null (doesn't fit).
export function arrange(objects, bed, { gap = 6, keepOut = [], turn = false, center = false } = {}) {
  const blocked = [...bed.exclude, ...keepOut];
  const edge = Math.min(gap, 3);
  const shifted = (result, [dx, dy]) => {
    for (const spot of result.values()) if (spot) { spot.x = Math.round((spot.x + dx) * 10) / 10; spot.y = Math.round((spot.y + dy) * 10) / 10; }
    return result;
  };
  if (center && objects.length) {
    // the block: packed off the plate in rows of a few widths, the squarest one that fits wins
    const dims = objects.map((o) => {
      const fp = footprint({ ...o, x: 0, y: 0 });
      return [fp.maxX - fp.minX, fp.maxY - fp.minY];
    });
    const usableW = bed.width - 2 * edge;
    const usableD = bed.depth - 2 * edge;
    const area = dims.reduce((s, [w, d]) => s + (w + gap) * (d + gap), 0);
    const widest = Math.max(...dims.map(([w, d]) => (turn ? Math.min(w, d) : w)));
    const widths = [...new Set([1, 1.2, 1.45, 1.8, 2.4].map((k) => Math.sqrt(area) * k).concat(usableW)
      .map((W) => Math.round(Math.min(usableW, Math.max(widest, W)))))];
    let best = null;
    for (const W of widths) {
      const packed = pack(objects, { x0: 0, y0: 0, maxX: W, maxY: usableD, gap, turn });
      if ([...packed.result.values()].some((s) => !s)) continue;
      const bb = boundsOf(packed.boxes);
      const w = bb.maxX - bb.minX;
      const d = bb.maxY - bb.minY;
      if (w > usableW + 1e-9 || d > usableD + 1e-9) continue;
      const score = Math.max(w / usableW, d / usableD) + (w * d) / (usableW * usableD) * 0.01;
      if (!best || score < best.score) best = { ...packed, score };
    }
    const move = best && nearCenter(best.boxes, bed, blocked, { gap, edge });
    if (move) return shifted(best.result, move);
  }
  // the whole plate, from the front-left around the keep-out zones
  const packed = pack(objects, { x0: gap, y0: gap, maxX: bed.width - gap, maxY: bed.depth - gap, obstacles: blocked, gap, turn });
  if (center && packed.boxes.length) {
    const move = nearCenter(packed.boxes, bed, blocked, { gap, edge });
    if (move) shifted(packed.result, move);
  }
  return packed.result;
}

// The free spot nearest a point on the bed (where a part was dropped): { x, y } for the part, or null
// when it fits nowhere. Clear of keep-out zones and other parts by `gap`, of the bed's edges by `edge`.
export function placeNear(obj, bed, at, { gap = 6, edge = 2, keepOut = [] } = {}) {
  const blocked = [...bed.exclude, ...keepOut];
  const fp0 = footprint({ ...obj, x: 0, y: 0 });
  const fits = (x, y) => {
    const box = { minX: x + fp0.minX, maxX: x + fp0.maxX, minY: y + fp0.minY, maxY: y + fp0.maxY };
    if (box.minX < edge || box.minY < edge || box.maxX > bed.width - edge || box.maxY > bed.depth - edge) return false;
    return !blocked.some((b) => overlaps(box, b, gap));
  };
  const x0 = Math.min(Math.max(at.x, 0), bed.width);
  const y0 = Math.min(Math.max(at.y, 0), bed.depth);
  const round = (v) => Math.round(v * 10) / 10;
  if (fits(x0, y0)) return { x: round(x0), y: round(y0) };
  // rings outward, 2 mm apart; the first spot that fits on the nearest ring
  const far = Math.hypot(bed.width, bed.depth);
  for (let r = 2; r <= far; r += 2) {
    const steps = Math.max(8, Math.ceil((2 * Math.PI * r) / 2));
    for (let k = 0; k < steps; k += 1) {
      const a = (k / steps) * 2 * Math.PI;
      const x = x0 + r * Math.cos(a);
      const y = y0 + r * Math.sin(a);
      if (fits(x, y)) return { x: round(x), y: round(y) };
    }
  }
  return null;
}

// ---- the prime tower ----------------------------------------------------------------------------
// A plate with two or more filaments gets a prime tower (the slicer's wipe tower): a w × d box whose
// front-left corner is OrcaSlicer's wipe_tower_x / wipe_tower_y. area: where it may stand, the part
// of the bed every nozzle reaches ({ minX, maxX, minY, maxY }); at: the corner asked for.

// The corner kept inside the area (whole millimetres, as the slicer stores it).
export function clampTower(at, { w, d }, area) {
  const x = Math.round(Math.min(Math.max(Number(at?.x) || 0, area.minX), Math.max(area.minX, area.maxX - w)));
  const y = Math.round(Math.min(Math.max(Number(at?.y) || 0, area.minY), Math.max(area.minY, area.maxY - d)));
  return { x, y };
}

// The tower's box from its corner.
export const towerBox = (at, { w, d }) => ({ minX: at.x, maxX: at.x + w, minY: at.y, maxY: at.y + d });

// Does the tower at this corner sit on any of these boxes (parts, the bed's exclude areas)?
export const towerHits = (at, size, boxes, gap = 3) => boxes.some((b) => overlaps(towerBox(at, size), b, gap));

// The nearest corner to `at` (on a 5 mm grid in the area) where the tower is clear of these boxes;
// null when there's no room anywhere.
export function freeTowerSpot(at, size, area, boxes, { gap = 3, step = 5 } = {}) {
  const start = clampTower(at, size, area);
  if (!towerHits(start, size, boxes, gap)) return start;
  let best = null;
  let bestD = Infinity;
  for (let x = area.minX; x <= area.maxX - size.w + 1e-6; x += step) {
    for (let y = area.minY; y <= area.maxY - size.d + 1e-6; y += step) {
      const d = Math.hypot(x - start.x, y - start.y);
      if (d >= bestD) continue;
      const c = { x: Math.round(x), y: Math.round(y) };
      if (!towerHits(c, size, boxes, gap)) {
        best = c;
        bestD = d;
      }
    }
  }
  return best;
}

export function outOfBounds(obj, bed) {
  const fp = footprint(obj);
  return fp.minX < 0 || fp.minY < 0 || fp.maxX > bed.width || fp.maxY > bed.depth || fp.height > bed.height;
}

// OBJ files (vertices + faces, fan-triangulated).
export function parseOBJ(text) {
  const v = [];
  const out = [];
  for (const line of text.split('\n')) {
    if (line.startsWith('v ')) {
      const [, x, y, z] = line.trim().split(/\s+/);
      v.push([+x, +y, +z]);
    } else if (line.startsWith('f ')) {
      const idx = line.trim().split(/\s+/).slice(1).map((t) => {
        const i = parseInt(t.split('/')[0], 10);
        return i < 0 ? v.length + i : i - 1;
      });
      for (let k = 1; k + 1 < idx.length; k += 1) out.push(...v[idx[0]], ...v[idx[k]], ...v[idx[k + 1]]);
    }
  }
  if (!out.length) throw new Error('No faces in this OBJ.');
  return Float32Array.from(out);
}

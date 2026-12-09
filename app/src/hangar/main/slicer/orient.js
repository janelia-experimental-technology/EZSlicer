// Which way is up, from the program that made the model: <model>.jethangar.json beside it. Inventor's Send to jET
// Hangar writes it (jETHangarInventor TopFrame.cs): its Top view as two directions in the model's axes,
//
//   { "up": [x, y, z], "back": [x, y, z], "from": "Inventor" }
//
// up: towards the eye in the Top view; back: the top of the screen in it. readModel (models.js) turns the model so
// up is the slicer's +Z and back its +Y, so the part stands on the bed as it does in Inventor (whose default is
// Y up), and the slicer's top-down view matches Inventor's Top view. Every reader of the file (the hand-over,
// Recent, Reload from disk) gets the same turn. No file, or one that doesn't make sense: the model as it is.
import fs from 'node:fs';

export const SIDECAR = '.jethangar.json';

const isVec = (v) => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n));
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (v) => {
  const n = Math.hypot(...v);
  return n > 1e-9 ? v.map((x) => x / n) : null;
};

// { up, back } (unit, square to each other) → { right, back, up }, the slicer's x, y and z in the model's axes; else null
export function frameOf(side) {
  if (!side || !isVec(side.up) || !isVec(side.back)) return null;
  const up = unit(side.up);
  const back = unit(side.back);
  if (!up || !back || Math.abs(dot(up, back)) > 0.01) return null;
  const square = unit(back.map((x, k) => x - dot(up, back) * up[k]));
  return { right: cross(square, up), back: square, up };
}

// The frame written beside a model, or null
export function frameFor(file, { read = (f) => fs.readFileSync(f, 'utf8') } = {}) {
  try {
    return frameOf(JSON.parse(read(`${file}${SIDECAR}`)));
  } catch {
    return null;
  }
}

// A triangle soup (9 floats per triangle) in the slicer's axes: x' = p·right, y' = p·back, z' = p·up
export function turnPoints(positions, { right, back, up }) {
  const out = new Float32Array(positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i];
    const y = positions[i + 1];
    const z = positions[i + 2];
    out[i] = x * right[0] + y * right[1] + z * right[2];
    out[i + 1] = x * back[0] + y * back[1] + z * back[2];
    out[i + 2] = x * up[0] + y * up[1] + z * up[2];
  }
  return out;
}

// readModel's entries, turned: meshes (positions) and STEP bodies; an OBJ's text (parsed in the window) as it is
export function turnEntries(entries, frame) {
  if (!frame) return entries;
  return entries.map((o) => ({
    ...o,
    ...(o.positions ? { positions: turnPoints(o.positions, frame) } : {}),
    ...(Array.isArray(o.bodies) ? { bodies: o.bodies.map((b) => ({ ...b, positions: turnPoints(b.positions, frame) })) } : {}),
  }));
}

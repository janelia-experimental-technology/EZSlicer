// Filament calibration (3D Print › Filaments › Calibrate), like jET Fabricator's cut calibration: a test
// plate prints a range of one setting, one numbered tile (or tower tier) per value; after printing,
// the value of the one that came out best is saved into the team filament, so every slice after it
// uses that value. Kept apart from the screen so it's tested in Node (tests/calibration.test.js).
//
// - Temperature: a tower, one tier per temperature (hottest at the bottom), each a bridge between two
//   pillars with its temperature raised on the front. OrcaSlicer has no per-part temperature, so the
//   sliced G-code gets an M104 at each tier (main: slicer/layer-temps.js).
// - Flow: a row of flat tiles, each sliced with its own flow ratio (OrcaSlicer's per-object
//   print_flow_ratio, which multiplies the filament's), its percentage raised on top.
// - Walls: a row of rounded blocks, each with its outer walls at its own speed (per-object
//   outer_wall_speed), the mm/s on top: like OrcaSlicer's VFA test, the fastest that still looks clean.
// - First layer: a row of one-layer tiles, each with its own first-layer flow (per-object
//   first_layer_flow_ratio with set_other_flow_ratios, on top of the filament's flow ratio).
// Temperature and flow are filament settings (entry.overrides). Walls and first layer are print settings,
// kept with the filament as entry.printSettings and sent with the slice of a plate it prints
// (printOverrides), like a support material's supportSettings.
// Checked with OrcaSlicer 2.5 through ezFDM (2026-12-03): per-object print_flow_ratio is honoured (a 1.1
// tile laid 20% more plastic than a 0.9 one on the same layer), and so are outer_wall_speed (20 and 40
// mm/s blocks printed their walls at 20 and 40 next to one at the profile's speed) and first_layer_flow_ratio
// (0.9 and 1.1 tiles laid 0.90× and 1.10× the plastic of a plain one). A support-gap test isn't offered:
// per-object gaps came out right only up to 0.2 mm, and the tree supports prints use round gaps to whole layers.
import { teamOverrides } from './filaments.js';

// ---- raised numbers: seven-segment digits made of boxes ------------------------------------------------
const SEGMENTS = {
  0: 'abcdef', 1: 'bc', 2: 'abged', 3: 'abgcd', 4: 'fgbc', 5: 'afgcd', 6: 'afgedc', 7: 'abc', 8: 'abcdefg', 9: 'abcdfg', '-': 'g',
};

// The boxes of a line of text in its own plane, [u0, v0, u1, v1] (u across, v up, mm), and its width.
// Digits, '-' and '.'; anything else is a space.
export function textBoxes(text, { height = 5 } = {}) {
  const w = height * 0.55;
  const s = Math.max(0.6, height * 0.16); // the stroke: a little over one 0.4 mm line wide
  const gap = height * 0.18;
  const boxes = [];
  let u = 0;
  for (const ch of String(text)) {
    if (ch === '.') {
      boxes.push([u, 0, u + s, s]);
      u += s + gap;
      continue;
    }
    const segs = SEGMENTS[ch];
    if (segs) {
      const h2 = height / 2;
      const seg = {
        a: [0, height - s, w, height], d: [0, 0, w, s], g: [0, h2 - s / 2, w, h2 + s / 2],
        f: [0, h2, s, height], b: [w - s, h2, w, height], e: [0, 0, s, h2], c: [w - s, 0, w, h2],
      };
      for (const k of segs) {
        const [u0, v0, u1, v1] = seg[k];
        boxes.push([u + u0, v0, u + u1, v1]);
      }
    }
    u += w + gap;
  }
  return { boxes, width: Math.max(0, u - gap) };
}

// The text raised on a face of a block, as 3D boxes [x0, y0, z0, x1, y1, z1]. It sinks 0.2 mm into the
// face so it's one with it.
//   'top':   on the face at height z, read from the front: { x, y } is the text's bottom-left corner
//   'front': on the face at y (the front, facing the viewer), standing up: { x, z } is its bottom-left
export function raisedText(text, face, at, { height = 5, depth = 0.6 } = {}) {
  const { boxes } = textBoxes(text, { height });
  return boxes.map(([u0, v0, u1, v1]) => (face === 'top'
    ? [at.x + u0, at.y + v0, at.z - 0.2, at.x + u1, at.y + v1, at.z + depth]
    : [at.x + u0, at.y - depth, at.z + v0, at.x + u1, at.y + 0.2, at.z + v1]));
}

// Boxes → one mesh's triangles (bed coordinates, mm), outward-facing.
export function meshOf(boxes) {
  const out = [];
  const tri = (a, b, c) => out.push(...a, ...b, ...c);
  for (const [x0, y0, z0, x1, y1, z1] of boxes) {
    const v = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
    for (const [a, b, c] of [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]]) tri(v[a], v[b], v[c]);
  }
  return new Float32Array(out);
}

// A block with rounded corners standing on the bed, its front-left corner at (0, 0): flat sides and curved
// corners, where wall ripples show. → its triangles, outward-facing
export function roundedBlock({ width: W, depth: D, radius: R, height: H }, steps = 8) {
  const ring = [];
  const corners = [[W - R, R, -90], [W - R, D - R, 0], [R, D - R, 90], [R, R, 180]]; // anticlockwise from the top
  for (const [cx, cy, from] of corners) {
    for (let i = 0; i <= steps; i += 1) {
      const a = ((from + (90 * i) / steps) * Math.PI) / 180;
      ring.push([cx + R * Math.cos(a), cy + R * Math.sin(a)]);
    }
  }
  const out = [];
  const tri = (a, b, c) => out.push(...a, ...b, ...c);
  const c0 = [W / 2, D / 2, 0];
  const c1 = [W / 2, D / 2, H];
  ring.forEach(([x, y], i) => {
    const [nx, ny] = ring[(i + 1) % ring.length];
    tri(c1, [x, y, H], [nx, ny, H]); // top
    tri(c0, [nx, ny, 0], [x, y, 0]); // bottom
    tri([x, y, 0], [nx, ny, 0], [nx, ny, H]); // side
    tri([x, y, 0], [nx, ny, H], [x, y, H]);
  });
  return new Float32Array(out);
}

const joined = (...meshes) => {
  const all = new Float32Array(meshes.reduce((n, m) => n + m.length, 0));
  let at = 0;
  for (const m of meshes) {
    all.set(m, at);
    at += m.length;
  }
  return all;
};

// ---- the tests --------------------------------------------------------------------------------------
// goal: what it finds; piece: what's picked on the print; look: which pieces are its (on a plate of all
// four); find: where its value is on them; pick: what the best one looks like
export const TESTS = {
  temperature: {
    id: 'temperature',
    name: 'Temperature tower',
    short: 'Temperature',
    goal: 'Finds the best nozzle temperature.',
    piece: 'tier',
    look: 'The tower.',
    find: 'Each tier’s temperature is on its front; the hottest is at the bottom.',
    pick: 'The coolest tier that still bridges cleanly, with its layers well stuck together and no strings between the pillars.',
    what: 'A tower with one tier per temperature, hottest at the bottom, each printed at the temperature on its front. Pick the coolest tier that still bridges cleanly with the layers well stuck together and no stringing between the pillars.',
  },
  flow: {
    id: 'flow',
    name: 'Flow test',
    short: 'Flow',
    goal: 'Finds how much plastic to lay (the flow ratio).',
    piece: 'tile',
    look: 'The 3 mm thick tiles.',
    find: 'The % is on top of each tile.',
    pick: 'The tile with the smoothest top: no gaps between the lines, and no ridges or rough spots from too much.',
    what: 'A row of flat tiles, each printed with a little more or less plastic (the % on it). Pick the tile with the smoothest top: no gaps between the lines, and no ridges or rough spots from too much.',
  },
  walls: {
    id: 'walls',
    name: 'Wall test',
    short: 'Walls',
    goal: 'Finds the fastest outer-wall speed that still looks clean.',
    piece: 'block',
    look: 'The tall rounded blocks.',
    find: 'The speed (mm/s) is on top of each block.',
    pick: 'The fastest block whose sides are smooth and even: no ripples beside the corners, no rough or thin lines.',
    what: 'A row of blocks, each with its outside walls printed at a different speed (the mm/s on top). Pick the block with the best-looking sides: smooth and even, no ripples beside the corners, no rough or thin lines. Faster saves time, so pick the fastest one that looks that good.',
  },
  firstLayer: {
    id: 'firstLayer',
    name: 'First layer test',
    short: 'First layer',
    goal: 'Fine-tunes the first layer on the bed.',
    piece: 'sheet',
    look: 'The thin sheets, one layer thick.',
    find: 'The % is on top of each sheet.',
    pick: 'The sheet whose lines are pressed into one smooth surface: no gaps or see-through lines, and no ridges or a rough, wavy top from too much.',
    what: 'A row of sheets one layer thick, each laid with a little more or less plastic (the % on it). Pick the sheet whose lines are pressed into one smooth surface: no gaps or see-through lines, and no ridges or a rough, wavy top from too much. Do the flow test first: this fine-tunes the first layer on top of it.',
  },
};

// All four on one plate: the longest print, every result from it. The tower stands on legs as tall as the
// other pieces, so its temperatures change only once they're done: they print at the filament's own.
export const ALL = {
  id: 'all',
  name: 'All four tests',
  short: 'All at once',
  goal: 'Every test on one plate: the longest print, every result from it.',
  what: 'The temperature tower, the flow tiles, the wall blocks and the first layer sheets on one plate. The tower stands on legs as tall as the other pieces, so its temperatures only change once they’re done: they all print at the filament’s own temperature. When it’s printed, each test gets its own result.',
};
// The kinds of plate there are, in the order they're offered
export const KINDS = ['temperature', 'flow', 'walls', 'firstLayer', 'all'];
export const kindOf = (kind) => (kind === 'all' ? ALL : TESTS[kind] ?? null);

const round5 = (t) => Math.round(t / 5) * 5;

// The temperatures a tower prints, top-down hottest first: from 10 °C above the filament's temperature to
// 20 below in 5 °C steps, kept inside its range when that's known; at most 7 tiers.
export function temperatureSteps({ current, low = null, high = null }) {
  const c = round5(Number(current) || 220);
  let hot = c + 10;
  let cold = c - 20;
  if (Number.isFinite(Number(high)) && Number(high) > 0) hot = Math.min(hot, Math.floor(Number(high) / 5) * 5);
  if (Number.isFinite(Number(low)) && Number(low) > 0) cold = Math.max(cold, Math.ceil(Number(low) / 5) * 5);
  if (cold > hot) cold = hot;
  const out = [];
  for (let t = hot; t >= cold && out.length < 7; t -= 5) out.push(t);
  return out;
}

// The flow ratios the tiles print with, against the filament's own: −8% to +8% in 4% steps.
export const flowSteps = () => [0.92, 0.96, 1, 1.04, 1.08];

export const TIER = { height: 8, width: 34, depth: 10, pillar: 10, bridge: 1.4 };

// A temperature tower: one tier per temperature, bottom up. start: its first tier's height, on two legs
// below it that print at the filament's own temperature (a plate of all four tests).
// → { positions, layerTemps: [{ z, temp }] }
export function temperatureTower(temps, { start = 0 } = {}) {
  const { height: H, width: W, depth: D, pillar: P, bridge: B } = TIER;
  const z = Math.max(0, Number(start) || 0);
  const boxes = z > 0 ? [[0, 0, 0, P, D, z], [W - P, 0, 0, W, D, z]] : [];
  temps.forEach((t, i) => {
    const z0 = z + i * H;
    boxes.push([0, 0, z0, P, D, z0 + H]); // left pillar
    boxes.push([W - P, 0, z0, W, D, z0 + H]); // right pillar
    boxes.push([P - 0.2, 0, z0 + H - B, W - P + 0.2, D, z0 + H]); // the bridge between them
    const label = textBoxes(String(t), { height: 4.5 });
    boxes.push(...raisedText(String(t), 'front', { x: W - P + (P - label.width) / 2, y: 0, z: z0 + 1.2 }, { height: 4.5 }));
  });
  return { positions: meshOf(boxes), layerTemps: temps.map((t, i) => ({ z: z + i * H, temp: t })) };
}

export const TILE = { width: 26, depth: 20, height: 3 };

// The flow tiles: one per ratio, its percentage on top. → [{ name, positions, settings, value, label }]
export function flowTiles(factors) {
  const { width: W, depth: D, height: H } = TILE;
  return factors.map((f) => {
    const pct = Math.round(f * 100);
    const boxes = [[0, 0, 0, W, D, H], ...raisedText(String(pct), 'top', { x: 1.6, y: 1.6, z: H }, { height: 5 })];
    return { name: `Flow ${pct}%`, positions: meshOf(boxes), settings: { print_flow_ratio: String(f) }, value: f, label: `${pct}%` };
  });
}

// The speeds a print profile can print outer walls at (its own; less when the filament's max volumetric
// speed holds it back), and its first layer, from a slice's settings (main: slicer:presetSettings). A
// per-nozzle-type list gives the Standard nozzle's, like All settings (slice-settings.js usedValue).
export function profileValues(values = {}) {
  const variants = [].concat(values.print_extruder_variant ?? []).map(String);
  const pick = (v) => {
    const list = [].concat(v ?? []).map(String);
    const i = list.length > 1 && variants.length === list.length ? variants.findIndex((n) => /\bStandard$/i.test(n)) : -1;
    return list[Math.max(0, i)];
  };
  const num = (v) => {
    const s = pick(v);
    if (s === undefined || /%$/.test(s)) return null; // a % of the nozzle: not a width here
    const n = Number(s);
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  const layer = num(values.layer_height) ?? 0.2;
  return {
    wallSpeed: num(values.outer_wall_speed) ?? 200,
    layer,
    width: num(values.outer_wall_line_width) ?? num(values.line_width) ?? 0.42,
    firstLayer: num(values.initial_layer_print_height) ?? layer,
  };
}

const floor5 = (v) => Math.floor(v / 5) * 5;

// n speeds from slow to fast, 5 mm/s steps
export function speedsBetween(slow, fast, n = 5) {
  const lo = Math.max(5, round5(Number(slow) || 0));
  const hi = Math.max(lo, round5(Number(fast) || 0));
  const out = [];
  for (let i = 0; i < n; i += 1) out.push(round5(lo + ((hi - lo) * i) / (n - 1)));
  return [...new Set(out)];
}

// The outer wall speeds the blocks print with, slowest first: from about a third of the most the walls can
// print at, up to it. That's the profile's speed, or less where the filament's max volumetric speed holds
// it back (OrcaSlicer's line: width − height × (1 − π/4) by height, times the flow ratio).
export function wallSteps({ speed = 200, maxFlow = null, layer = 0.2, width = 0.42, flow = 1 } = {}) {
  const area = layer * (width - layer * (1 - Math.PI / 4)) * (Number(flow) || 1);
  const cap = Number(maxFlow) > 0 && area > 0 ? Number(maxFlow) / area : Infinity;
  const top = Math.max(20, floor5(Math.min(Number(speed) || 200, cap)));
  return speedsBetween(Math.max(15, top * 0.3), top);
}

export const BLOCK = { width: 25, depth: 25, radius: 5, height: 15 };

// The wall blocks: one per speed, its mm/s on top. → [{ name, positions, settings, value, label }]
export function wallBlocks(speeds) {
  const { width: W, depth: D, height: H } = BLOCK;
  return speeds.map((v) => {
    const s = String(Math.round(v));
    const text = textBoxes(s, { height: 6 });
    const label = meshOf(raisedText(s, 'top', { x: (W - text.width) / 2, y: (D - 6) / 2, z: H }, { height: 6 }));
    return { name: `Walls ${s} mm/s`, positions: joined(roundedBlock(BLOCK), label), settings: { outer_wall_speed: s }, value: Math.round(v), label: `${s} mm/s` };
  });
}

// The first-layer flows the tiles print with, against the filament's own first layer: −10% to +10%.
export const firstLayerSteps = () => [0.9, 0.95, 1, 1.05, 1.1];

export const SHEET = { width: 30, depth: 30 };

// The first-layer tiles: one layer thick (the profile's first layer), each with its own first-layer flow
// (base: the filament's now), its % raised on top. → [{ name, positions, settings, value, label }]
export function firstLayerTiles(factors, { base = 1, height = 0.2 } = {}) {
  const { width: W, depth: D } = SHEET;
  return factors.map((f) => {
    const pct = Math.round(f * 100);
    const boxes = [[0, 0, 0, W, D, height], ...raisedText(String(pct), 'top', { x: 1.6, y: 1.6, z: height }, { height: 5 })];
    return {
      name: `First layer ${pct}%`,
      positions: meshOf(boxes),
      settings: { set_other_flow_ratios: '1', first_layer_flow_ratio: String(+((Number(base) || 1) * f).toFixed(3)) },
      value: f,
      label: `${pct}%`,
    };
  });
}

const topOf = (positions) => {
  let top = 0;
  for (let i = 2; i < positions.length; i += 3) top = Math.max(top, positions[i]);
  return top;
};
const tierChoices = (temps) => temps.map((t, i) => ({ label: `${t} °C`, value: t, where: i === 0 ? 'bottom tier' : i === temps.length - 1 ? 'top tier' : `tier ${i + 1}` }));

// What goes on the plate, and what can be picked after: { kind, objects: [{ name, positions, test,
// settings?, tower? }], layerTemps?, tests: [{ test, choices: [{ label, value, where? }] }], choices (the
// first test's) }. kind: a test, or 'all' with values { temperature, flow, walls, firstLayer } (each test's
// steps). firstLayer: { base, height }
export function calibrationPlate(kind, values, { firstLayer = {} } = {}) {
  const piecesOf = (test, steps) => (test === 'walls' ? wallBlocks(steps) : test === 'firstLayer' ? firstLayerTiles(steps, firstLayer) : flowTiles(steps));
  const asObjects = (test, pieces) => pieces.map(({ name, positions, settings }) => ({ name, positions, settings, test }));
  const asChoices = (pieces) => pieces.map((t) => ({ label: t.label, value: t.value }));
  if (kind === 'all') {
    const v = values ?? {};
    const rows = ['flow', 'walls', 'firstLayer'].filter((t) => v[t]?.length).map((t) => ({ test: t, pieces: piecesOf(t, v[t]) }));
    // the tower's first tier starts a millimetre above the tallest other piece (labels included)
    const start = Math.ceil(Math.max(0, ...rows.flatMap((r) => r.pieces.map((p) => topOf(p.positions))))) + 1;
    const temps = v.temperature ?? [];
    const tower = temps.length ? temperatureTower(temps, { start }) : null;
    const tests = [
      ...(tower ? [{ test: 'temperature', choices: tierChoices(temps) }] : []),
      ...rows.map((r) => ({ test: r.test, choices: asChoices(r.pieces) })),
    ];
    return {
      kind,
      objects: [
        ...(tower ? [{ name: 'Temperature tower', positions: tower.positions, tower: true, test: 'temperature' }] : []),
        ...rows.flatMap((r) => asObjects(r.test, r.pieces)),
      ],
      layerTemps: tower?.layerTemps ?? null,
      tests,
      choices: tests[0]?.choices ?? [],
    };
  }
  if (kind === 'temperature') {
    const tower = temperatureTower(values);
    const choices = tierChoices(values);
    return {
      kind,
      objects: [{ name: 'Temperature tower', positions: tower.positions, tower: true, test: kind }],
      layerTemps: tower.layerTemps,
      tests: [{ test: kind, choices }],
      choices,
    };
  }
  const pieces = piecesOf(kind, values);
  const choices = asChoices(pieces);
  return { kind, objects: asObjects(kind, pieces), layerTemps: null, tests: [{ test: kind, choices }], choices };
}

// ---- test plates waiting for their results ----------------------------------------------------------
// Kept on this PC per filament (settings.calibrations[id]): a list of the plates put on, newest first, each
// { id, kind, at, printer, base, layerTemps, tests: [{ test, choices, saved? }] } (saved: what was saved
// from it). An older Hangar kept one plate of one test ({ test, choices, … }): it reads as a list of one.
export function waitingPlates(raw) {
  const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? [raw] : [];
  return list.filter((p) => p && typeof p === 'object').map((p, i) => ({
    ...p,
    kind: p.kind ?? p.test,
    id: String(p.id ?? `${p.kind ?? p.test ?? 'test'}-${p.at ?? ''}-${i}`),
    tests: (Array.isArray(p.tests) ? p.tests : p.test ? [{ test: p.test, choices: p.choices ?? [] }] : [])
      .filter((t) => TESTS[t?.test] && Array.isArray(t.choices) && t.choices.length),
  })).filter((p) => kindOf(p.kind) && p.tests.length);
}

// A plate put on: first in the list, in place of one of the same kind that's still waiting (the newest is
// the one printed)
export function withPlate(raw, plate) {
  return [plate, ...waitingPlates(raw).filter((p) => p.kind !== plate.kind && p.id !== plate.id)];
}

// A test's result saved (summary: what was saved): marked on its plate; a plate with every result saved
// comes off the list
export function withSaved(raw, plateId, test, summary) {
  return waitingPlates(raw)
    .map((p) => (p.id === plateId ? { ...p, tests: p.tests.map((t) => (t.test === test ? { ...t, saved: summary || 'saved' } : t)) } : p))
    .filter((p) => p.tests.some((t) => !t.saved));
}

// A plate taken off the list (not printed after all, or done with)
export function withoutPlate(raw, plateId) {
  return waitingPlates(raw).filter((p) => p.id !== plateId);
}

// How many results a filament has waiting to be picked
export const resultsWaiting = (raw) => waitingPlates(raw).reduce((n, p) => n + p.tests.filter((t) => !t.saved).length, 0);

// ---- saving the result into the team filament ----------------------------------------------------------
const first = (v) => (Array.isArray(v) ? v[0] : v);
// a filament key as the team keeps it ({ key: ['value'] }), as many values as it had (a two-nozzle preset)
function withKey(overrides, key, value) {
  const had = overrides?.[key];
  return { ...(overrides ?? {}), [key]: Array.isArray(had) && had.length > 1 ? had.map(() => String(value)) : [String(value)] };
}

// The print settings a filament keeps from its wall and first-layer tests (entry.printSettings): only these
// keys, with a good value.
const PRINT_KEYS = ['outer_wall_speed', 'first_layer_flow_ratio'];
export function printSettingsOf(entry) {
  const s = entry?.printSettings && typeof entry.printSettings === 'object' ? entry.printSettings : {};
  return Object.fromEntries(PRINT_KEYS.filter((k) => Number(s[k]) > 0).map((k) => [k, String(s[k])]));
}

// What a filament's print settings add to the slice of a plate it prints (OrcaSlicer only takes a
// first-layer flow with set_other_flow_ratios on; the other flows it brings stay 1).
export function printOverrides(entry) {
  const s = printSettingsOf(entry);
  return {
    ...(s.outer_wall_speed ? { outer_wall_speed: s.outer_wall_speed } : {}),
    ...(s.first_layer_flow_ratio ? { set_other_flow_ratios: '1', first_layer_flow_ratio: s.first_layer_flow_ratio } : {}),
  };
}

// They in words: ['outer walls 60 mm/s', 'first layer flow 1.05']
export function printSettingsWords(entry) {
  const s = printSettingsOf(entry);
  return [s.outer_wall_speed && `outer walls ${s.outer_wall_speed} mm/s`, s.first_layer_flow_ratio && `first layer flow ${s.first_layer_flow_ratio}`].filter(Boolean);
}

const noteLine = (date, text) => `${date ? `${date}: ` : ''}${text}.`;
const withNote = (entry, line) => [String(entry?.notes ?? '').trim(), line].filter(Boolean).join('\n');

// The filament after a test's result is picked: its new overrides, print settings and notes, and what
// changed in words. base: what the filament printed with when the test was made (currentValues); fastest:
// the fastest the walls could print at then (a block at it or faster sets no wall speed: they look best at
// full speed).
export function resultPatch(test, entry, value, { base = {}, date = '', printer = '', fastest = null } = {}) {
  let overrides = entry?.overrides ?? {};
  // a filament setting goes in on top of what the slicer gets now: the list's quick columns (Nozzle °C,
  // Flow ratio …) win over its settings there, so they're written out as settings first
  const effective = entry ? teamOverrides(entry) : {};
  const printSettings = printSettingsOf(entry);
  let summary;
  let was = '';
  if (test === 'temperature') {
    overrides = withKey(effective, 'nozzle_temperature', Math.round(value));
    summary = `nozzle ${Math.round(value)} °C`;
    if (base.temp) was = `${base.temp} °C`;
  } else if (test === 'walls') {
    const v = Math.round(Number(value));
    if (Number(fastest) > 0 && v >= Number(fastest)) {
      delete printSettings.outer_wall_speed;
      summary = `outer walls at the profile's full speed (they looked best at ${v} mm/s, the fastest block)`;
    } else {
      printSettings.outer_wall_speed = String(v);
      summary = `outer walls ${v} mm/s`;
    }
    was = base.wallSpeed ? `${base.wallSpeed} mm/s` : 'full speed';
  } else if (test === 'firstLayer') {
    const from = Number(base.firstLayer) || 1;
    const r = +(from * Number(value)).toFixed(3);
    if (r === 1) delete printSettings.first_layer_flow_ratio;
    else printSettings.first_layer_flow_ratio = String(r);
    summary = `first layer flow ${r} (the ${Math.round(Number(value) * 100)}% tile)`;
    was = String(from);
  } else {
    const from = Number(base.flow) || 1;
    const flow = +(from * Number(value)).toFixed(3);
    overrides = withKey(effective, 'filament_flow_ratio', flow);
    summary = `flow ratio ${flow} (the ${Math.round(Number(value) * 100)}% tile)`;
    was = String(from);
  }
  const line = noteLine(date, `${summary}, from the ${TESTS[test]?.name.toLowerCase() ?? 'test'}${printer ? ` on the ${printer}` : ''}${was ? ` (was ${was})` : ''}`);
  return { overrides, printSettings, notes: withNote(entry, line), summary, line };
}

// A wall or first-layer result taken off again: the profile's own value from then on.
export function resetPatch(test, entry, { date = '' } = {}) {
  const printSettings = printSettingsOf(entry);
  const key = test === 'walls' ? 'outer_wall_speed' : 'first_layer_flow_ratio';
  const had = printSettings[key];
  delete printSettings[key];
  const summary = test === 'walls' ? 'outer walls back to the profile’s speed' : 'first layer flow back to 1';
  const line = noteLine(date, `${summary}${had ? ` (was ${had}${test === 'walls' ? ' mm/s' : ''})` : ''}`);
  return { overrides: entry?.overrides ?? {}, printSettings, notes: withNote(entry, line), summary, line };
}

// What a filament prints with now, for a test's starting point: its own setting (as the slicer gets it,
// quick fields included: filaments.js teamOverrides), else the Bambu preset's.
// presetValues: ezFDM's preset values for its base ({ key: value or [value] }).
export function currentValues(entry, presetValues = {}) {
  const mine = entry ? teamOverrides(entry) : {};
  const own = (k) => first(mine[k]);
  const num = (v) => (v === undefined || v === null || v === '' ? null : Number(v));
  const ps = printSettingsOf(entry);
  return {
    temp: num(own('nozzle_temperature') ?? first(presetValues.nozzle_temperature)),
    flow: num(own('filament_flow_ratio') ?? first(presetValues.filament_flow_ratio)) ?? 1,
    low: num(own('nozzle_temperature_range_low') ?? first(presetValues.nozzle_temperature_range_low)),
    high: num(own('nozzle_temperature_range_high') ?? first(presetValues.nozzle_temperature_range_high)),
    maxFlow: num(own('filament_max_volumetric_speed') ?? first(presetValues.filament_max_volumetric_speed)),
    wallSpeed: num(ps.outer_wall_speed),
    firstLayer: num(ps.first_layer_flow_ratio) ?? 1,
  };
}

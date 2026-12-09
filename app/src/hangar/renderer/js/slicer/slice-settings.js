// A plate's slicer settings, set for one slice (3D Print → Print settings → All settings), laid out like
// OrcaSlicer's print settings: Quality, Walls, Top and bottom, Infill, Speed, Support, Others. Kept apart
// from the screen (slicer/slice-settings-editor.js) so it's tested in Node (tests/slicer.test.js).
//
// They're plain OrcaSlicer process settings, sent with the slice's overrides as they are (ezFDM passes
// them through; AGENTS.md). Nothing here changes a preset or the team's lists: they belong to the plate
// and are dropped when it's cleared. One value is used for every nozzle type: the H2D's presets keep the
// speeds per nozzle type, and OrcaSlicer 2.5 takes one value for all of them (sliced and checked on the
// H2D's left and right nozzles and the X1E, 2026-11-19).
//
// Setting kinds as in filament-settings.js: num (with unit), pct (a number shown with %, kept as "50%"),
// bool ('1' / '0'), select (options: [value, label]); plus speed (mm/s, or a % of another speed).
// Every key and option word was checked against OrcaSlicer 2.5.0-jet.1 (a slice with each one, kept as
// sent). It calls the plain line pattern "rectilinear"; the older "zig-zag" is turned into that.

// the infill patterns OrcaSlicer offers for solid layers, and for sparse infill
const SOLID_PATTERNS = [
  ['monotonic', 'Monotonic'], ['monotonicline', 'Monotonic line'], ['rectilinear', 'Rectilinear'], ['alignedrectilinear', 'Aligned rectilinear'],
  ['concentric', 'Concentric'], ['hilbertcurve', 'Hilbert curve'], ['archimedeanchords', 'Archimedean chords'], ['octagramspiral', 'Octagram spiral'],
];
const SPARSE_PATTERNS = [
  ['grid', 'Grid'], ['gyroid', 'Gyroid'], ['cubic', 'Cubic'], ['adaptivecubic', 'Adaptive cubic'], ['quartercubic', 'Quarter cubic'], ['honeycomb', 'Honeycomb'],
  ['3dhoneycomb', '3D honeycomb'], ['triangles', 'Triangles'], ['tri-hexagon', 'Tri-hexagon'], ['crosshatch', 'Cross hatch'], ['lightning', 'Lightning'],
  ['line', 'Line'], ['rectilinear', 'Rectilinear'], ['alignedrectilinear', 'Aligned rectilinear'], ['concentric', 'Concentric'], ['supportcubic', 'Support cubic'],
];

const speed = (key, label, extra = {}) => ({ key, label, unit: 'mm/s', kind: 'num', ...extra });
const accel = (key, label, extra = {}) => ({ key, label, unit: 'mm/s²', kind: 'num', ...extra });

export const SLICE_TABS = [
  {
    id: 'quality',
    label: 'Quality',
    groups: [
      {
        label: 'Layer height',
        settings: [
          { key: 'layer_height', label: 'Layer height', unit: 'mm', kind: 'num', step: 0.01, hint: 'Quality in Print settings picks it; a value here replaces it for this slice.' },
          { key: 'initial_layer_print_height', label: 'First layer height', unit: 'mm', kind: 'num', step: 0.01 },
        ],
      },
      {
        label: 'Line width',
        settings: [
          { key: 'line_width', label: 'Default', unit: 'mm', kind: 'num', step: 0.01 },
          { key: 'initial_layer_line_width', label: 'First layer', unit: 'mm', kind: 'num', step: 0.01 },
          { key: 'outer_wall_line_width', label: 'Outer wall', unit: 'mm', kind: 'num', step: 0.01 },
          { key: 'inner_wall_line_width', label: 'Inner wall', unit: 'mm', kind: 'num', step: 0.01 },
          { key: 'top_surface_line_width', label: 'Top surface', unit: 'mm', kind: 'num', step: 0.01 },
          { key: 'sparse_infill_line_width', label: 'Sparse infill', unit: 'mm', kind: 'num', step: 0.01 },
          { key: 'internal_solid_infill_line_width', label: 'Solid infill', unit: 'mm', kind: 'num', step: 0.01 },
        ],
      },
      {
        label: 'Seam',
        settings: [
          { key: 'seam_position', label: 'Seam position', kind: 'select', options: [['aligned', 'Aligned'], ['nearest', 'Nearest'], ['back', 'Back'], ['random', 'Random']] },
          { key: 'seam_slope_type', label: 'Scarf seam', kind: 'select', options: [['none', 'Off'], ['external', 'Outer walls'], ['all', 'All walls']], hint: 'Ramps the seam up over a short length, so it hardly shows.' },
          { key: 'seam_gap', label: 'Seam gap', unit: '%', kind: 'pct', hint: 'How far short of the start a loop stops, as a share of the nozzle size.' },
        ],
      },
      {
        label: 'Precision',
        settings: [
          { key: 'xy_hole_compensation', label: 'Holes, X-Y', unit: 'mm', kind: 'num', step: 0.01, hint: 'More than 0 makes holes bigger, for a pin or screw that fits.' },
          { key: 'xy_contour_compensation', label: 'Outside, X-Y', unit: 'mm', kind: 'num', step: 0.01, hint: 'Less than 0 makes the part’s outside smaller.' },
          { key: 'elefant_foot_compensation', label: 'Elephant foot', unit: 'mm', kind: 'num', step: 0.01, hint: 'Shrinks the first layer so it doesn’t squish out wider than the part.' },
          { key: 'resolution', label: 'Resolution', unit: 'mm', kind: 'num', step: 0.001 },
        ],
      },
    ],
  },
  {
    id: 'walls',
    label: 'Walls',
    groups: [
      {
        label: 'Walls',
        settings: [
          { key: 'wall_loops', label: 'Walls', kind: 'num', step: 1, quick: 'walls', hint: 'Strength in Print settings sets this too.' },
          { key: 'wall_sequence', label: 'Order', kind: 'select', options: [['inner wall/outer wall', 'Inner, then outer'], ['outer wall/inner wall', 'Outer, then inner'], ['inner-outer-inner wall', 'Inner, outer, inner']], hint: 'Outer first gives truer sizes; inner first, cleaner overhangs.' },
          { key: 'wall_generator', label: 'Wall generator', kind: 'select', options: [['classic', 'Classic'], ['arachne', 'Arachne']], hint: 'Arachne varies the line width, for thin and tapering walls.' },
          { key: 'only_one_wall_top', label: 'Only one wall on top surfaces', kind: 'bool' },
          { key: 'only_one_wall_first_layer', label: 'Only one wall on the first layer', kind: 'bool' },
          { key: 'detect_thin_wall', label: 'Print thin walls', kind: 'bool', hint: 'Walls too thin for two lines get one.' },
          { key: 'precise_outer_wall', label: 'Precise outer wall', kind: 'bool' },
          { key: 'alternate_extra_wall', label: 'Alternate extra wall', kind: 'bool', hint: 'An extra wall every other layer, for stronger walls.' },
          { key: 'infill_wall_overlap', label: 'Infill and wall overlap', unit: '%', kind: 'pct' },
        ],
      },
      {
        label: 'Overhangs',
        settings: [
          { key: 'detect_overhang_wall', label: 'Slow down for overhangs', kind: 'bool' },
          { key: 'extra_perimeters_on_overhangs', label: 'Extra walls on overhangs', kind: 'bool' },
          { key: 'overhang_reverse', label: 'Reverse on odd layers', kind: 'bool' },
        ],
      },
    ],
  },
  {
    id: 'surfaces',
    label: 'Top and bottom',
    groups: [
      {
        label: 'Top',
        settings: [
          { key: 'top_shell_layers', label: 'Top layers', kind: 'num', step: 1 },
          { key: 'top_shell_thickness', label: 'Top thickness at least', unit: 'mm', kind: 'num', step: 0.1, hint: 'More top layers are added when they’d be thinner than this.' },
          { key: 'top_surface_pattern', label: 'Top pattern', kind: 'select', options: SOLID_PATTERNS },
        ],
      },
      {
        label: 'Bottom',
        settings: [
          { key: 'bottom_shell_layers', label: 'Bottom layers', kind: 'num', step: 1 },
          { key: 'bottom_shell_thickness', label: 'Bottom thickness at least', unit: 'mm', kind: 'num', step: 0.1 },
          { key: 'bottom_surface_pattern', label: 'Bottom pattern', kind: 'select', options: SOLID_PATTERNS },
        ],
      },
      {
        label: 'Inside',
        settings: [
          { key: 'internal_solid_infill_pattern', label: 'Solid infill pattern', kind: 'select', options: SOLID_PATTERNS },
          { key: 'ensure_vertical_shell_thickness', label: 'Keep sloped walls thick', kind: 'select', options: [['none', 'Off'], ['ensure_critical_only', 'Critical spots only'], ['ensure_moderate', 'Moderate'], ['ensure_all', 'Everywhere']] },
        ],
      },
      {
        label: 'Ironing',
        settings: [
          { key: 'ironing_type', label: 'Ironing', kind: 'select', options: [['no ironing', 'Off'], ['top', 'Top surfaces'], ['topmost', 'Topmost surface only'], ['solid', 'All solid layers']], hint: 'Runs the hot nozzle over the top again, for a smooth finish. Adds time.' },
          { key: 'ironing_pattern', label: 'Ironing pattern', kind: 'select', options: [['rectilinear', 'Rectilinear'], ['concentric', 'Concentric']] },
          { key: 'ironing_flow', label: 'Ironing flow', unit: '%', kind: 'pct' },
          { key: 'ironing_spacing', label: 'Ironing line spacing', unit: 'mm', kind: 'num', step: 0.01 },
          speed('ironing_speed', 'Ironing speed'),
        ],
      },
    ],
  },
  {
    id: 'infill',
    label: 'Infill',
    groups: [
      {
        label: 'Sparse infill',
        settings: [
          { key: 'sparse_infill_density', label: 'Density', unit: '%', kind: 'pct', quick: 'infill', hint: 'Strength in Print settings sets this too.' },
          { key: 'sparse_infill_pattern', label: 'Pattern', kind: 'select', options: SPARSE_PATTERNS },
          { key: 'infill_direction', label: 'Direction', unit: '°', kind: 'num', step: 1 },
          { key: 'infill_anchor_max', label: 'Anchor length, at most', unit: 'mm', kind: 'num', step: 1, hint: 'How far an infill line runs along the wall to hold on; 0 for none.' },
          { key: 'minimum_sparse_infill_area', label: 'Fill small areas solid under', unit: 'mm²', kind: 'num', step: 1 },
          { key: 'infill_combination', label: 'Combine infill layers', kind: 'bool', hint: 'Prints sparse infill every other layer, twice as thick: faster.' },
        ],
      },
    ],
  },
  {
    id: 'speed',
    label: 'Speed',
    note: 'mm/s. On the H2D the presets keep a speed per nozzle type; a value here is used for all of them.',
    groups: [
      {
        label: 'First layer',
        settings: [speed('initial_layer_speed', 'First layer'), speed('initial_layer_infill_speed', 'First layer infill')],
      },
      {
        label: 'Other layers',
        settings: [
          speed('outer_wall_speed', 'Outer wall'),
          speed('inner_wall_speed', 'Inner wall'),
          speed('sparse_infill_speed', 'Sparse infill'),
          speed('internal_solid_infill_speed', 'Solid infill'),
          speed('top_surface_speed', 'Top surface'),
          speed('gap_infill_speed', 'Gap infill'),
          speed('bridge_speed', 'Bridges'),
          speed('support_speed', 'Support'),
          speed('support_interface_speed', 'Support contact layers'),
        ],
      },
      {
        label: 'Travel',
        settings: [speed('travel_speed', 'Travel')],
      },
      {
        label: 'Acceleration',
        settings: [
          accel('default_acceleration', 'Normal'),
          accel('outer_wall_acceleration', 'Outer wall'),
          accel('inner_wall_acceleration', 'Inner wall'),
          accel('top_surface_acceleration', 'Top surface'),
          accel('initial_layer_acceleration', 'First layer'),
          accel('travel_acceleration', 'Travel'),
        ],
      },
    ],
  },
  {
    id: 'support',
    label: 'Support',
    note: 'Supports are turned on, and tree or normal picked, in Print settings. A support material brings its own support settings (Team Filaments); a value here wins over them for this slice.',
    groups: [
      {
        label: 'Where',
        settings: [
          { key: 'support_threshold_angle', label: 'Support overhangs steeper than', unit: '°', kind: 'num', step: 1, hint: 'From flat; 0 lets the slicer decide.' },
          { key: 'support_on_build_plate_only', label: 'Only from the plate', kind: 'bool', hint: 'No support standing on the part itself.' },
          { key: 'support_object_xy_distance', label: 'Gap beside the part', unit: 'mm', kind: 'num', step: 0.05 },
        ],
      },
      {
        label: 'Contact layers',
        settings: [
          { key: 'support_top_z_distance', label: 'Top Z distance', unit: 'mm', kind: 'num', step: 0.01, hint: 'The gap under the part. Rounded to whole layers.' },
          { key: 'support_bottom_z_distance', label: 'Bottom Z distance', unit: 'mm', kind: 'num', step: 0.01 },
          { key: 'support_interface_top_layers', label: 'Top contact layers', kind: 'num', step: 1 },
          { key: 'support_interface_bottom_layers', label: 'Bottom contact layers', kind: 'num', step: 1 },
          { key: 'support_interface_spacing', label: 'Contact line spacing', unit: 'mm', kind: 'num', step: 0.1, hint: '0 for solid contact layers.' },
          { key: 'support_interface_pattern', label: 'Contact pattern', kind: 'select', options: [['auto', 'Default'], ['rectilinear', 'Rectilinear'], ['rectilinear_interlaced', 'Rectilinear interlaced'], ['grid', 'Grid'], ['concentric', 'Concentric']] },
        ],
      },
      {
        label: 'Base',
        settings: [
          { key: 'support_style', label: 'Style', kind: 'select', options: [['default', 'Default'], ['grid', 'Grid'], ['snug', 'Snug'], ['tree_slim', 'Tree slim'], ['tree_strong', 'Tree strong'], ['tree_hybrid', 'Tree hybrid'], ['organic', 'Organic']], hint: 'Grid and Snug are for normal support; the tree ones and Organic for tree support.' },
          { key: 'support_base_pattern', label: 'Base pattern', kind: 'select', options: [['default', 'Default'], ['rectilinear', 'Rectilinear'], ['rectilinear-grid', 'Rectilinear grid'], ['honeycomb', 'Honeycomb'], ['lightning', 'Lightning'], ['hollow', 'Hollow']] },
          { key: 'support_base_pattern_spacing', label: 'Base line spacing', unit: 'mm', kind: 'num', step: 0.1 },
          { key: 'tree_support_branch_angle', label: 'Tree branch angle', unit: '°', kind: 'num', step: 1 },
          { key: 'tree_support_branch_diameter', label: 'Tree branch diameter', unit: 'mm', kind: 'num', step: 0.1 },
        ],
      },
    ],
  },
  {
    id: 'others',
    label: 'Others',
    groups: [
      {
        label: 'Brim and skirt',
        settings: [
          { key: 'brim_width', label: 'Brim width', unit: 'mm', kind: 'num', step: 0.5, hint: 'Brim in Print settings says whether there is one.' },
          { key: 'brim_object_gap', label: 'Brim gap to the part', unit: 'mm', kind: 'num', step: 0.05 },
          { key: 'skirt_loops', label: 'Skirt loops', kind: 'num', step: 1 },
          { key: 'skirt_distance', label: 'Skirt distance', unit: 'mm', kind: 'num', step: 0.5 },
        ],
      },
      {
        label: 'Special modes',
        settings: [
          { key: 'spiral_mode', label: 'Spiral vase', kind: 'bool', hint: 'One wall, no top, printed in one continuous spiral.' },
          { key: 'print_sequence', label: 'Print order', kind: 'select', options: [['by layer', 'Layer by layer'], ['by object', 'One part at a time']] },
          { key: 'fuzzy_skin', label: 'Fuzzy skin', kind: 'select', options: [['none', 'Off'], ['external', 'Outside walls'], ['all', 'Outside walls and holes'], ['allwalls', 'All walls']] },
          { key: 'fuzzy_skin_thickness', label: 'Fuzzy skin thickness', unit: 'mm', kind: 'num', step: 0.05 },
          { key: 'fuzzy_skin_point_distance', label: 'Fuzzy skin point distance', unit: 'mm', kind: 'num', step: 0.05 },
        ],
      },
    ],
  },
];

export const SLICE_SETTINGS = SLICE_TABS.flatMap((t) => t.groups.flatMap((g) => g.settings));
const BY_KEY = new Map(SLICE_SETTINGS.map((s) => [s.key, s]));
export const sliceSetting = (key) => BY_KEY.get(key) ?? null;

const NUMBER = /^-?(\d+\.?\d*|\.\d+)$/;

// What a box holds → the value to send ('' when it isn't one): numbers as typed ("," for "."), a %
// setting with its %, an on/off as '1' / '0', a choice only when it's one of its options.
export function cleanValue(s, raw) {
  const v = String(raw ?? '').trim().replace(',', '.');
  if (!s || !v) return '';
  if (s.kind === 'bool') return v === '1' || v === '0' ? v : '';
  if (s.kind === 'select') return s.options.some(([o]) => o === v) ? v : '';
  const n = v.replace(/%$/, '');
  if (!NUMBER.test(n)) return '';
  return s.kind === 'pct' ? `${n}%` : n;
}

// The plate's own settings (key → value) → what goes in the slice's overrides: known keys with a good
// value. Settings Print settings already sends (walls, infill) are kept with it, not here.
export function sliceOverrides(custom) {
  const out = {};
  for (const [k, raw] of Object.entries(custom ?? {})) {
    const s = BY_KEY.get(k);
    if (!s || s.quick) continue;
    const v = cleanValue(s, raw);
    if (v) out[k] = v;
  }
  return out;
}

// How many are set, in all and per tab (for the button and the tabs).
export function countSet(custom, tab = null) {
  const keys = tab ? SLICE_TABS.find((t) => t.id === tab)?.groups.flatMap((g) => g.settings.map((s) => s.key)) ?? [] : [...BY_KEY.keys()];
  const set = sliceOverrides(custom);
  return keys.filter((k) => k in set).length;
}

// A preset's value as a slice holds it (project_settings.config), for the empty boxes; a % setting without its
// %. Some keep a list, one per nozzle type (variants: the slice's print_extruder_variant, e.g. "Direct Drive
// Standard", "Direct Drive High Flow"): the Standard nozzle's is shown (the team's printers have Standard
// nozzles), else the list's different values ("200 / 350").
const STANDARD = /\bStandard$/i;
export function usedValue(s, v, variants = null) {
  if (v === undefined || v === null || v === '') return '';
  let all = [v].flat().map((x) => String(x));
  if (Array.isArray(v) && Array.isArray(variants) && variants.length === v.length && variants.some((n) => STANDARD.test(n))) {
    all = all.filter((_, i) => STANDARD.test(String(variants[i])));
  }
  const list = [...new Set(all.filter((x) => x !== '' && x !== 'nil'))];
  if (!list.length) return '';
  const shown = s?.kind === 'pct' ? list.map((x) => x.replace(/%$/, '')) : list;
  return shown.join(' / ');
}

// A per-nozzle-type list in words, for a box's tooltip: "Standard 200 · High Flow 350" ('' for one value).
export function perNozzleType(v, variants) {
  if (!Array.isArray(v) || !Array.isArray(variants) || variants.length !== v.length) return '';
  const seen = new Map();
  v.forEach((x, i) => {
    const name = String(variants[i]).replace(/^Direct Drive /i, '');
    if (!seen.has(name)) seen.set(name, String(x));
  });
  return new Set(seen.values()).size > 1 ? [...seen].map(([n, x]) => `${n} ${x}`).join(' · ') : '';
}

// The small cube sliced to read a print profile's own values (main: ezfdm.js probeSettings): s mm, standing
// on the bed centred on (cx, cy). Twelve triangles, as an STL's positions.
export function testCube(cx, cy, s = 10) {
  const [x0, x1, y0, y1] = [cx - s / 2, cx + s / 2, cy - s / 2, cy + s / 2];
  const v = [[x0, y0, 0], [x1, y0, 0], [x1, y1, 0], [x0, y1, 0], [x0, y0, s], [x1, y0, s], [x1, y1, s], [x0, y1, s]];
  const faces = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  return new Float32Array(faces.flatMap((f) => f.flatMap((i) => v[i])));
}

// The words a value is shown with: an option's label, On / Off.
export function valueLabel(s, v) {
  if (v === '' || v === undefined || v === null) return '';
  if (s.kind === 'bool') return v === '1' ? 'On' : v === '0' ? 'Off' : String(v);
  if (s.kind === 'select') return s.options.find(([o]) => o === v)?.[1] ?? String(v);
  return String(v);
}

// The team's resin printers, the approved resins' settings, and the request Hangar sends to
// EZSlicer's engine (main: resin/service.js, which runs EZSlicer's headless engine). Plain data and
// functions, no DOM, so the main process and the tests use them too.
//
// The printers are a set list: the screen of each model has to match exactly, or the print comes
// out the wrong size. Their numbers are from UVtools' printer profiles
// (github.com/sn4k3/UVtools, PrusaSlicer/printer/*.ini), which UVtools keeps for Chitubox-format
// printers. File format "ctb" is Chitu's encrypted CTB (EZSlicer writes CTB v5).

export const RESIN_PRINTERS = [
  {
    id: 'jupiter',
    name: 'Elegoo Jupiter',
    short: 'Jupiter',
    machineName: 'ELEGOO Jupiter',
    screen: '12.8″ 6K mono LCD',
    resolutionX: 5448,
    resolutionY: 3064,
    sizeX: 277.848,
    sizeY: 156.264,
    sizeZ: 300,
    format: 'ctb',
    release: 'lift',
    source: 'UVtools printer profile “Elegoo Jupiter”',
    // starting values for a new resin on this printer (UVtools' profile); every resin can change them
    defaults: { layerHeight: '0.05', bottomLayers: '6', transitionLayers: '6', liftDistance: '7', liftSpeed: '100', retractDistance: '7', retractSpeed: '150', bottomLiftDistance: '7', bottomLiftSpeed: '80', waitAfterRetract: '2.5', lightPwm: '255', bottomLightPwm: '255', resinDensity: '1.1' },
  },
  {
    id: 'mars5ultra',
    name: 'Elegoo Mars 5 Ultra',
    short: 'Mars 5 Ultra',
    machineName: 'ELEGOO Mars 5 Ultra',
    screen: '7″ 9K mono LCD',
    resolutionX: 8520,
    resolutionY: 4320,
    sizeX: 153.36,
    sizeY: 77.76,
    sizeZ: 165,
    format: 'ctb',
    // the vat tilts to release each layer: the lift values in the file aren't what moves it
    release: 'tilt',
    source: 'UVtools printer profile “Elegoo Mars 5 Ultra”',
    defaults: { layerHeight: '0.05', bottomLayers: '4', transitionLayers: '4', lightPwm: '255', bottomLightPwm: '255', resinDensity: '1.1' },
  },
];

export const printerById = (id) => RESIN_PRINTERS.find((p) => p.id === id) ?? null;
export const printerByName = (name) => RESIN_PRINTERS.find((p) => p.name === name || p.short === name) ?? null;
export const pixelUm = (p) => Math.round((p.sizeX / p.resolutionX) * 1000);

// ---- a resin's settings ------------------------------------------------------------------------
// Each approved resin is one printer's settings (a resin used on both printers is two entries).
// Values are typed into the team list as text; here they become numbers. Missing ones fall back
// to the printer's starting values; a few can't be left out.
export const SETTINGS = [
  { key: 'layerHeight', label: 'Layer height', unit: 'mm', required: true, min: 0.01, max: 0.2 },
  { key: 'exposure', label: 'Exposure', unit: 's', required: true, min: 0.1, max: 60 },
  { key: 'bottomExposure', label: 'Bottom exposure', unit: 's', required: true, min: 1, max: 300 },
  { key: 'bottomLayers', label: 'Bottom layers', unit: '', required: true, int: true, min: 1, max: 50 },
  { key: 'transitionLayers', label: 'Transition layers', unit: '', int: true, min: 0, max: 50 },
  { key: 'liftDistance', label: 'Lift distance', unit: 'mm', motion: true, min: 0, max: 30 },
  { key: 'liftSpeed', label: 'Lift speed', unit: 'mm/min', motion: true, min: 0.01, max: 600 },
  { key: 'retractDistance', label: 'Retract distance', unit: 'mm', min: 0, max: 30 },
  { key: 'retractSpeed', label: 'Retract speed', unit: 'mm/min', motion: true, min: 0.01, max: 600 },
  { key: 'bottomLiftDistance', label: 'Bottom lift distance', unit: 'mm', min: 0, max: 30 },
  { key: 'bottomLiftSpeed', label: 'Bottom lift speed', unit: 'mm/min', min: 0, max: 600 },
  { key: 'waitAfterRetract', label: 'Wait before exposure', unit: 's', min: 0, max: 60 },
  { key: 'restBeforeLift', label: 'Rest before lift', unit: 's', min: 0, max: 60 },
  { key: 'restAfterLift', label: 'Rest after lift', unit: 's', min: 0, max: 60 },
  { key: 'lightPwm', label: 'Light power (0–255)', unit: '', int: true, min: 1, max: 255 },
  { key: 'bottomLightPwm', label: 'Bottom light power (0–255)', unit: '', int: true, min: 1, max: 255 },
  { key: 'resinDensity', label: 'Density', unit: 'g/ml', min: 0.5, max: 3 },
];

// -> { values, problems } where problems are sentences for whatever can't be used
export function resinSettings(resin, printer) {
  const values = {};
  const problems = [];
  for (const s of SETTINGS) {
    const raw = String(resin?.[s.key] ?? '').trim().replace(',', '.');
    const fallback = printer?.defaults?.[s.key];
    const text = raw || (fallback ?? '');
    // a printer that tilts to release needs the resin's own motion values (from a tested profile)
    const needed = s.required || (s.motion && printer?.release === 'tilt');
    if (!text) {
      if (needed) problems.push(`${s.label} is missing.`);
      continue;
    }
    const n = Number(text);
    if (!Number.isFinite(n) || (s.int && !Number.isInteger(n))) {
      problems.push(`${s.label} “${text}” isn’t ${s.int ? 'a whole number' : 'a number'}.`);
      continue;
    }
    if (n < s.min || n > s.max) {
      problems.push(`${s.label} ${n} ${s.unit} is outside ${s.min}–${s.max}${s.unit ? ` ${s.unit}` : ''}.`);
      continue;
    }
    values[s.key] = n;
  }
  if (values.retractDistance === undefined && values.liftDistance !== undefined) values.retractDistance = values.liftDistance;
  return { values, problems };
}

export const approved = (resins, printer) => resins.filter((r) => r.status === 'Approved' && printerByName(r.printer)?.id === printer?.id)
  .sort((a, b) => String(a.name).localeCompare(String(b.name)));

// A resin the team is still testing: it can be picked when slicing, with a warning that it isn't
// approved yet. Retired ones can't.
export const isTesting = (r) => r?.status === 'Testing';
// what the slicer offers for a printer: the approved resins, then the ones still being tested
export const pickable = (resins, printer) => [
  ...approved(resins, printer),
  ...resins.filter((r) => isTesting(r) && printerByName(r.printer)?.id === printer?.id).sort((a, b) => String(a.name).localeCompare(String(b.name))),
];

export const resinLabel = (r) => [r.brand && !String(r.name).toLowerCase().startsWith(String(r.brand).toLowerCase()) ? r.brand : '', r.name].filter(Boolean).join(' ');

// ---- supports ----------------------------------------------------------------------------------
// Light / Normal / Heavy. With EZSlicer 0.4's engine: nearby posts lean onto shared trunks (trees),
// posts get thicker toward the plate (baseTaper), a ball sits at every bend (jointSphereScale), and
// the base is built only under the posts. Every one prints on a skate unless the base is changed:
// a thin pad (bedInterfaceThickness) inside a thicker rim (skateRimHeight high, skateRimWidth wide at the
// top) whose outside leans OUT at raftChamferAngle from the plate going up, so the rim's top is a lip over
// the plate for a scraper to get under (EZSlicer 0.5.2's engine; 0.5.0 leaned it the wrong way, older
// ones make a flat pad). The ball at each bend is as wide as the post (jointSphereScale 1).
const PRESET_BASE = {
  peelDensityEnabled: true, cupDetectionEnabled: true, tipType: 'cone', sphericalContactEnabled: false, sphericalContactInsetPercent: 50,
  raftChamferAngle: 60, treeSupportsEnabled: true, enforcersEnabled: true, enforcerMinDrop: 1, bedInterface: 'skate', jointSphereScale: 1, skateLabel: true, skateLabelDepth: 0.3,
};
export const SUPPORT_PRESETS = {
  light: { ...PRESET_BASE, label: 'Light', hint: 'Small, light parts: few thin supports, about 5 mm apart', modelLift: 4, overhangAngle: 42, minDensity: 4, maxDensity: 16, primarySupportsEnabled: false, primaryDensityMultiplier: 1.6, primaryAreaDiameter: 6, primaryMaxExtra: 4, postDiameter: 0.42, tipDiameter: 0.26, tipSphereDiameter: 0.32, tipSphereDepth: 0, sphericalContactDiameter: 0.45, tipLength: 0.65, footDiameter: 1.1, baseTaper: 1.5, raftOffset: 0.45, raftChamferWidth: 0.3, bedInterfaceThickness: 0.3, skateRimHeight: 1, skateRimWidth: 0.8, collisionClearance: 0.06, maxSupportAngle: 40, maxBaseReach: 15, enforcerReach: 8, braceEnabled: false, braceDiameter: 0.26, braceHeight: 2.5, braceDistance: 7, braceInterval: 0 },
  normal: { ...PRESET_BASE, label: 'Normal', hint: 'Most parts: tree supports about 4 mm apart, braced', modelLift: 5, overhangAngle: 45, minDensity: 6, maxDensity: 24, primarySupportsEnabled: false, primaryDensityMultiplier: 2, primaryAreaDiameter: 8, primaryMaxExtra: 8, postDiameter: 0.56, tipDiameter: 0.36, tipSphereDiameter: 0.45, tipSphereDepth: 0, sphericalContactDiameter: 0.6, tipLength: 0.8, footDiameter: 1.6, baseTaper: 1.6, raftOffset: 0.6, raftChamferWidth: 0.4, bedInterfaceThickness: 0.35, skateRimHeight: 1.5, skateRimWidth: 1, collisionClearance: 0.08, maxSupportAngle: 35, maxBaseReach: 15, enforcerReach: 10, braceEnabled: true, braceDiameter: 0.36, braceHeight: 3, braceDistance: 8, braceInterval: 10 },
  heavy: { ...PRESET_BASE, label: 'Heavy', hint: 'Big or heavy parts: thick supports about 3 mm apart', modelLift: 6, overhangAngle: 50, minDensity: 11, maxDensity: 44, primarySupportsEnabled: true, primaryDensityMultiplier: 2.4, primaryAreaDiameter: 10, primaryMaxExtra: 12, postDiameter: 0.78, tipDiameter: 0.5, tipSphereDiameter: 0.62, tipSphereDepth: 0, sphericalContactDiameter: 0.8, tipLength: 1, footDiameter: 2.2, baseTaper: 1.8, raftOffset: 0.9, raftChamferWidth: 0.6, bedInterfaceThickness: 0.5, skateRimHeight: 2, skateRimWidth: 1.2, collisionClearance: 0.1, maxSupportAngle: 30, maxBaseReach: 12, enforcerReach: 12, braceEnabled: true, braceDiameter: 0.5, braceHeight: 3.5, braceDistance: 10, braceInterval: 8 },
};

// What the parts stand on (with supports). Skate: a thin pad with a thicker, sloped rim, only under the posts.
export const SUPPORT_BASES = {
  skate: { label: 'Skate', hint: 'A thin pad under the posts inside a thicker rim, whose top overhangs the plate so a scraper gets under it' },
  raft: { label: 'Raft', hint: 'A flat pad under the posts' },
  feet: { label: 'Feet', hint: 'A small foot under each post, no pad' },
};

// ---- the team's support profiles -------------------------------------------------------------------
// The presets above are the starting support profiles of the team's list on jetliquid
// (main: resin/team-profiles.js) and what Hangar uses when it has never reached it. A profile keeps its
// settings as flat keys (typed into the list's editor as text: "0.56", "Yes"); here they become the
// engine's numbers and booleans. A key a profile doesn't have comes from Normal.
export const SUPPORT_KEYS = Object.keys(SUPPORT_PRESETS.normal).filter((k) => k !== 'label' && k !== 'hint');
// limits for the numbers people can type (others are only checked to be numbers)
export const SUPPORT_LIMITS = {
  modelLift: [0, 30], overhangAngle: [10, 89], minDensity: [0.25, 400], maxDensity: [0.25, 400], postDiameter: [0.1, 5], tipDiameter: [0.05, 3], tipLength: [0.1, 5],
  footDiameter: [0.2, 10], baseTaper: [1, 5], maxSupportAngle: [0, 80], maxBaseReach: [0, 60], braceDiameter: [0.05, 3], braceInterval: [0, 100],
  bedInterfaceThickness: [0.05, 3], raftOffset: [0, 5], collisionClearance: [0, 2], jointSphereScale: [1, 3],
  tipSphereDiameter: [0.05, 5], tipSphereDepth: [-2, 2],
  skateRimHeight: [0, 10], skateRimWidth: [0.2, 5], raftChamferAngle: [15, 75], skateLabelDepth: [0.05, 2],
};
const YES = /^(yes|true|1|on)$/i;
const NO = /^(no|false|0|off)$/i;
const DEFAULT_SUPPORT = 'normal';

// the starting profiles: Light, Normal and Heavy, approved, with their values as the editor shows them
export function builtInSupports() {
  return Object.entries(SUPPORT_PRESETS).map(([id, p]) => {
    const { label, hint, ...values } = p;
    const shown = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v)]));
    return { id, name: label, status: 'Approved', hint, ...shown, builtIn: true };
  });
}

// Supports per cm² from a spacing (mm): a grid s apart holds 100 / s² per cm². Profiles saved before
// densities (0.6.12) have a spacing instead; peel density let big flat areas get up to 4 times as dense.
export const densityOf = (spacing) => 100 / (spacing * spacing);
export const spacingOf = (density) => 10 / Math.sqrt(density);
const LEGACY_PEEL_RANGE = 4;

// -> { values, problems }: a profile's engine settings, and sentences for what can't be used
export function supportSettings(profile) {
  const base = SUPPORT_PRESETS[DEFAULT_SUPPORT];
  const values = {};
  const problems = [];
  // an older profile's spacing stands for its densities until it has densities of its own
  const blank = (v) => v === undefined || v === null || String(v).trim() === '';
  const legacy = Number(String(profile?.spacing ?? '').trim().replace(',', '.'));
  // a profile from before the tip ball had its own size: 1.25 times its tip, as the built-in ones
  if (profile && blank(profile.tipSphereDiameter) && Number(String(profile.tipDiameter ?? '').replace(',', '.')) > 0) {
    profile = { ...profile, tipSphereDiameter: +(Number(String(profile.tipDiameter).replace(',', '.')) * 1.25).toFixed(3) };
  }
  if (profile && blank(profile.minDensity) && Number.isFinite(legacy) && legacy > 0) {
    const min = densityOf(legacy);
    profile = { ...profile, minDensity: min, maxDensity: blank(profile.maxDensity) ? min * LEGACY_PEEL_RANGE : profile.maxDensity };
  }
  for (const key of SUPPORT_KEYS) {
    const want = base[key];
    const raw = profile?.[key];
    const text = typeof raw === 'string' ? raw.trim().replace(',', '.') : raw;
    if (text === undefined || text === null || text === '') {
      values[key] = want;
      continue;
    }
    if (typeof want === 'boolean') {
      if (typeof text === 'boolean') values[key] = text;
      else if (YES.test(String(text))) values[key] = true;
      else if (NO.test(String(text))) values[key] = false;
      else problems.push(`${key} “${text}” should be Yes or No.`);
    } else if (typeof want === 'number') {
      const n = Number(text);
      const [lo, hi] = SUPPORT_LIMITS[key] ?? [-Infinity, Infinity];
      if (!Number.isFinite(n)) problems.push(`${key} “${text}” isn’t a number.`);
      else if (n < lo || n > hi) problems.push(`${key} ${n} is outside ${lo}–${hi}.`);
      else values[key] = n;
    } else if (key === 'bedInterface') {
      const v = String(text).toLowerCase();
      if (SUPPORT_BASES[v]) values[key] = v;
      else problems.push(`Base “${text}” should be Skate, Raft or Feet.`);
    } else {
      values[key] = String(text);
    }
  }
  // the ball at each bend is always as wide as the post, so the bend is smooth (profiles made before
  // 0.6.6 say 1.25, which made a bulge)
  values.jointSphereScale = 1;
  if (values.maxDensity < values.minDensity) problems.push(`The most supports (${values.maxDensity} per cm²) is fewer than the fewest (${values.minDensity}).`);
  return { values, problems };
}

// What the Supports card offers: the team's approved profiles, the ones being tested (picked with a
// warning), then this PC's own copies. Retired ones aren't offered.
export function supportChoices(team = [], local = []) {
  const sorted = (rows) => [...rows].sort((a, b) => String(a.name).localeCompare(String(b.name)));
  // Light / Normal / Heavy in that order, then the rest by name
  const order = (rows) => {
    const known = Object.keys(SUPPORT_PRESETS);
    return [...rows.filter((r) => known.includes(r.id)).sort((a, b) => known.indexOf(a.id) - known.indexOf(b.id)), ...sorted(rows.filter((r) => !known.includes(r.id)))];
  };
  return {
    approved: order(team.filter((r) => r.status === 'Approved')),
    testing: sorted(team.filter((r) => r.status === 'Testing')),
    local: sorted(local),
  };
}

// Auto's candidates: the approved profiles from the lightest to the sturdiest, by how much tip they put
// on each cm² at their fewest (tip area x fewest supports per cm²). The engine plans with each in turn
// and keeps the first whose tips hold the biggest layer's peel (EZSlicer 0.6.4, preview candidates).
export function autoCandidates(choices) {
  const grip = (p) => {
    const v = supportSettings(p).values;
    return Math.PI * (v.tipDiameter / 2) ** 2 * v.minDensity;
  };
  return [...choices.approved].sort((a, b) => grip(a) - grip(b));
}

// The profile to use for a remembered choice: that one while it's still offered, else the team's
// approved Normal, else the first approved one. 'none' is no supports.
export function pickSupport(choices, id) {
  if (id === 'none') return null;
  const all = [...choices.approved, ...choices.testing, ...choices.local];
  return all.find((r) => r.id === id) ?? choices.approved.find((r) => r.id === DEFAULT_SUPPORT) ?? choices.approved[0] ?? all[0] ?? null;
}

// choice: { preset: 'none' | a profile's id, lift?, base?: 'skate' | 'raft' | 'feet', trees?, logo? }
// profile: the support profile picked (from the team's list); without one, the built-in preset of that id
export function supportRequest(choice = {}, profile = null) {
  if (!choice.preset || choice.preset === 'none') return { enabled: false, modelLift: 0 };
  let preset;
  if (profile) preset = supportSettings(profile).values;
  else {
    const { label, hint, ...built } = SUPPORT_PRESETS[choice.preset] ?? SUPPORT_PRESETS[DEFAULT_SUPPORT];
    preset = built;
  }
  const out = { ...preset, enabled: true };
  // the densities as the engine's spacing and peel density's densest boost (every engine reads these;
  // 0.6.2+ reads minDensity / maxDensity too)
  if (out.minDensity > 0) {
    out.spacing = +spacingOf(out.minDensity).toFixed(3);
    out.peelMaxBoost = +Math.sqrt(Math.max(1, (out.maxDensity ?? out.minDensity) / out.minDensity)).toFixed(4);
  }
  if (Number.isFinite(choice.lift)) out.modelLift = Math.max(0, Math.min(30, choice.lift));
  if (SUPPORT_BASES[choice.base]) out.bedInterface = choice.base;
  // Tree supports (EZSlicer 0.6.7+): knees, posts merging into thick trunks, stiff posts; off, the
  // classic planner (posts lean onto a neighbour's trunk)
  if (choice.trees) out.perfect = true;
  // the jET logo's planes on the skate's floor (EZSlicer 0.6.8+): on unless turned off
  if (choice.logo === false) out.skateLogo = false;
  return out;
}

// ---- the request ---------------------------------------------------------------------------------
// The engine gets every part already in place: one STL per part in screen millimetres (x 0…sizeX,
// y 0…sizeY, standing on z = 0), written by the main process from `positions`.
export function engineRequest({ printer, resin, values, supports, supportProfile = null, parts }) {
  return {
    printer: {
      machineName: printer.machineName,
      resolutionX: printer.resolutionX,
      resolutionY: printer.resolutionY,
      sizeX: printer.sizeX,
      sizeY: printer.sizeY,
      sizeZ: printer.sizeZ,
      resinName: resinLabel(resin).slice(0, 60),
      ...values,
    },
    support: supportRequest(supports, supportProfile),
    centerModel: false,
    format: printer.format,
    parts,
  };
}

// The layer images are made this many times smaller than the screen (about 1400 px across).
export const previewScale = (p) => Math.max(1, Math.round(p.resolutionX / 1400));

// ---- print time --------------------------------------------------------------------------------
// Light on time plus the motion between layers, from the resin's settings. On a tilt-release
// printer the tilt takes its own time, so that estimate is rougher.
export function printSeconds(layers, values, printer) {
  if (!layers) return 0;
  const v = { liftDistance: 5, liftSpeed: 65, retractSpeed: 150, waitAfterRetract: 0, restBeforeLift: 0, restAfterLift: 0, transitionLayers: 0, ...values };
  const move = (dist, speed) => (dist > 0 && speed > 0 ? (dist / speed) * 60 : 0);
  const tilt = printer?.release === 'tilt' ? 2.5 : 0; // seconds per layer, a rough figure
  const waits = v.waitAfterRetract + v.restBeforeLift + v.restAfterLift;
  const normalMotion = move(v.liftDistance, v.liftSpeed) + move(v.retractDistance ?? v.liftDistance, v.retractSpeed) + tilt;
  const bottomMotion = move(v.bottomLiftDistance || v.liftDistance, v.bottomLiftSpeed || v.liftSpeed) + move(v.retractDistance ?? v.liftDistance, v.retractSpeed) + tilt;
  let total = 0;
  const bottom = Math.min(layers, v.bottomLayers ?? 0);
  const transition = Math.min(layers - bottom, v.transitionLayers);
  total += bottom * (v.bottomExposure + bottomMotion + waits);
  for (let i = 0; i < transition; i += 1) {
    const t = (i + 1) / (transition + 1);
    total += v.bottomExposure + (v.exposure - v.bottomExposure) * t + normalMotion + waits;
  }
  total += (layers - bottom - transition) * (v.exposure + normalMotion + waits);
  return Math.round(total);
}

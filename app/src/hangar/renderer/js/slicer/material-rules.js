// The FDM slicer's material choices (modules/print.js), kept apart from the screen so they're
// tested in Node (tests/fdm-bodies.test.js): which filaments to offer on which printer, what's
// loaded in the AMS, which spool a STEP body starts on (closest to its Inventor color), which
// support material fits, and the strength presets.
import { colorDistance } from './filaments.js';
import { SUPPORT_DEFAULTS, SUPPORT_SETTINGS, supportSettingsOf } from './filament-settings.js';

// ---- materials -------------------------------------------------------------------------------------
const text = (f) => `${f?.type ?? ''} ${f?.base ?? ''} ${f?.name ?? ''}`.toLowerCase();

// A support material (Bambu Support for ABS, Support For PLA/PETG, PVA): offered only for supports.
export function isSupportMaterial(f) {
  return String(f?.type ?? '').toLowerCase() === 'support' || /\bsupport\b|\bpva\b/.test(text(f));
}

// Which family of plastics a filament belongs to, for pairing it with a support material.
export function materialGroup(f) {
  const t = text(f);
  if (/\bpva\b/.test(t)) return 'pla';
  if (/\b(abs|asa)\b|abs-gf/.test(t)) return 'abs';
  if (/\b(pla|petg|pet)\b/.test(t)) return 'pla';
  return null;
}

// "X1E" for a filament tagged X1E / H2D ("Use on"); no tags = every printer.
export function usableOn(f, printerShort) {
  const tags = Array.isArray(f?.printers) ? f.printers.filter(Boolean) : [];
  return !tags.length || !printerShort || tags.includes(printerShort);
}

// The approved materials to build a part from on a printer: team filaments that aren't support
// materials, tagged for that printer (or untagged), and that the slicer has for it (fits(base)).
export function partMaterials(team, { printerShort, fits = () => true } = {}) {
  return team.filter((f) => !isSupportMaterial(f) && usableOn(f, printerShort) && fits(f.base));
}

// The approved support materials that go with a part material.
export function supportMaterials(team, material, { printerShort, fits = () => true } = {}) {
  const group = materialGroup(material);
  if (!group) return [];
  return team.filter((f) => isSupportMaterial(f) && materialGroup(f) === group && usableOn(f, printerShort) && fits(f.base));
}

// ---- what's loaded ---------------------------------------------------------------------------------
// The printer's loaded spools: [{ ams, slot, external, id, family, type, color, nozzle }], nozzle
// in the slicer's numbering (H2D: 1 = left, 2 = right; one-nozzle printers: 1).
export function loadedTrays(status, { nozzles = 1 } = {}) {
  if (!status) return [];
  const unitNozzle = new Map((status.ams ?? []).map((u) => [u.id, u.nozzle]));
  const two = nozzles > 1;
  const nozzleOf = (t) => (!two ? 1 : ((t.external ? t.nozzle : unitNozzle.get(t.ams)) === 1 ? 1 : 2));
  return [...(status.ams ?? []).flatMap((u) => u.trays ?? []), ...(status.external ?? [])]
    .filter((t) => t && !t.empty)
    .map((t) => ({ ...t, nozzle: nozzleOf(t) }));
}

const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

// Is this spool that material? Same Bambu family, or the same plastic type when the family is
// unknown (a third-party spool reads as "Generic PLA").
export function trayHolds(tray, material) {
  if (!tray || !material) return false;
  if (tray.family && material.base && norm(tray.family) === norm(material.base)) return true;
  if (tray.family && /^generic/i.test(tray.family) && tray.type && material.type) return norm(tray.type) === norm(material.type);
  return false;
}

export const trayKey = (t) => (t ? (t.external ? `ext:${t.id ?? 254}` : `${t.ams}:${t.slot}`) : '');

// The spools of a material on the printer.
export function traysOf(trays, material) {
  return trays.filter((t) => trayHolds(t, material));
}

// A loaded spool for a filament on the plate that hasn't got one (slot: { color, nozzle }): that
// material in the slot's color, or, with anyColor (the support material: its color doesn't show), in
// any color, the slot's own color first. The spool on the slot's nozzle comes first. taken: trayKeys
// other filaments already print from. null when there's none.
export function spoolFor(slot, trays, material, { anyColor = false, taken = new Set() } = {}) {
  const color = String(slot?.color ?? '').toUpperCase();
  const sameColor = (t) => String(t.color ?? '').toUpperCase() === color;
  const fits = traysOf(trays, material).filter((t) => !taken.has(trayKey(t)) && (anyColor || sameColor(t)));
  const rank = (t) => (sameColor(t) ? 0 : 2) + (t.nozzle === slot?.nozzle ? 0 : 1);
  return [...fits].sort((a, b) => rank(a) - rank(b))[0] ?? null;
}

// Filaments on the plate that are the same thing (the same team filament, or Bambu family, in the same
// color, on the same nozzle) print as one. Sliced as two, the slicer swaps between their spools on
// every layer: five covers on black ABS-GF from AMS B slots 2 and 4 made 210 filament changes, most of
// a 7 h 40 min plate (2026-11-28). used: the slot indexes the plate prints with; slots: the plate's
// slots; left(slot): how much its spool has left (%), or null. The one kept is the spool with the most
// left, else the first. → Map(slot index → the slot index it prints as), for every used index.
export function mergeSameFilaments(used, slots, left = () => null) {
  const key = (s) => `${s?.team ?? s?.family ?? ''}|${String(s?.color ?? '').toUpperCase()}|${s?.nozzle ?? 1}`;
  const groups = new Map();
  for (const i of used) {
    const k = key(slots[i]);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(i);
  }
  const out = new Map();
  for (const list of groups.values()) {
    const keep = [...list].sort((a, b) => (left(slots[b]) ?? -1) - (left(slots[a]) ?? -1) || a - b)[0];
    for (const i of list) out.set(i, keep);
  }
  return out;
}

const nearest = (trays, color) => (color
  ? [...trays].sort((a, b) => colorDistance(a.color, color) - colorDistance(b.color, color))[0]
  : trays[0]) ?? null;

// Which spool each body prints from. bodies: [{ bulk or tris, color }] (a part's bodies; the biggest
// is the part itself: plate.js mainIndex). The biggest body takes the spool closest to its CAD color (the first one when it
// has none); each other body (a logo, an inlay) takes the spool closest to its own color, but not
// the main body's while there's another. Returns one tray (or null: nothing loaded) per body.
export function bodyTrays(bodies, trays) {
  if (!bodies.length) return [];
  const out = bodies.map(() => null);
  if (!trays.length) return out;
  const size = (b) => b.bulk ?? b.tris;
  const order = bodies.map((_, i) => i).sort((a, b) => size(bodies[b]) - size(bodies[a]));
  const main = order[0];
  out[main] = nearest(trays, bodies[main].color);
  const others = trays.filter((t) => trayKey(t) !== trayKey(out[main]));
  for (const i of order.slice(1)) out[i] = nearest(others.length ? others : trays, bodies[i].color);
  return out;
}

// ---- supports --------------------------------------------------------------------------------------
// Process settings for a support material: on the contact layers only (the part's own material below
// them) or the whole support, with the support settings it brings (filament-settings.js: saved with the
// team filament, else what Bambu recommends). index: the support filament's number in the slice (1-based).
// '' leaves a setting to the print profile.
export function supportMaterialOverrides(index, settings = SUPPORT_DEFAULTS) {
  const s = supportSettingsOf({ supportSettings: settings });
  const out = {
    support_interface_filament: String(index),
    support_filament: s.use === 'all' ? String(index) : '0', // 0 = the part's own filament
  };
  for (const { key } of SUPPORT_SETTINGS) if (key !== 'use' && s[key] !== '') out[key] = s[key];
  return out;
}

// ---- strength ---------------------------------------------------------------------------------------
export const STRENGTH = [
  { id: 'normal', label: 'Normal', walls: 2, infill: 15, text: '2 walls, 15% infill: fixtures, covers, most parts' },
  { id: 'strong', label: 'Strong', walls: 4, infill: 30, text: '4 walls, 30% infill: brackets and parts that take load' },
  { id: 'solid', label: 'Very strong', walls: 6, infill: 60, text: '6 walls, 60% infill: clamps, threads, heavy use' },
];

// Which strength preset walls + infill are, or null (set by hand).
export function strengthOf({ walls, infill }) {
  return STRENGTH.find((s) => s.walls === Number(walls) && s.infill === Number(infill))?.id ?? null;
}

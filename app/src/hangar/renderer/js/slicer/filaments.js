// Filament slots on the plate: each is a team filament (from the shared list) or a plain Bambu
// preset family, plus its color, which H2D nozzle it uses and which AMS tray it's loaded in.

const BED_KEYS = ['hot_plate_temp', 'textured_plate_temp', 'cool_plate_temp', 'eng_plate_temp', 'supertack_plate_temp'];

// Team filament fields -> Bambu filament settings
export function teamOverrides(entry) {
  const o = { ...(entry.overrides ?? {}) }; // raw values imported from OrcaSlicer / Bambu Studio presets
  const n = (v) => String(v ?? '').trim().replace(/[^\d.]/g, '');
  if (n(entry.nozzleTemp)) {
    o.nozzle_temperature = [n(entry.nozzleTemp)];
    o.nozzle_temperature_initial_layer = [n(entry.nozzleTemp)];
  }
  if (n(entry.bedTemp)) {
    for (const k of BED_KEYS) {
      o[k] = [n(entry.bedTemp)];
      o[`${k}_initial_layer`] = [n(entry.bedTemp)];
    }
  }
  if (n(entry.flowRatio)) o.filament_flow_ratio = [n(entry.flowRatio)];
  if (n(entry.maxFlow)) o.filament_max_volumetric_speed = [n(entry.maxFlow)];
  return o;
}

export function engineFilament(slot, teamById) {
  const team = slot.team ? teamById.get(slot.team) : null;
  if (team) {
    return { name: team.name, base: team.base, color: slot.color || team.color || '#FFFFFF', overrides: teamOverrides(team) };
  }
  return { name: slot.family, base: slot.family, color: slot.color || '#FFFFFF', overrides: {} };
}

// The fan speed for support interfaces (support_material_interface_fan_speed, -1 = off) has to be the
// same for every filament on a plate. OrcaSlicer turns the fan up for the interface, and when it switches
// to a filament without one before the interface ends, it never turns it back down: it writes -1 as a
// fan speed of 2383706846 (seen in OrcaSlicer 2.5's CoolingBuffer, an ABS-GF + Support for ABS plate on
// the H2D). Only the filament that prints the interface uses the value, so the others take it too.
// filaments: engineFilament() results. Returns new objects where something changed.
export const INTERFACE_FAN = 'support_material_interface_fan_speed';
export function evenInterfaceFan(filaments) {
  const own = (f) => {
    const v = f?.overrides?.[INTERFACE_FAN];
    const n = Number(Array.isArray(v) ? v[0] : v);
    return Number.isFinite(n) && n >= 0 ? Math.min(100, Math.round(n)) : null;
  };
  const set = filaments.map(own).filter((n) => n !== null);
  if (!set.length) return filaments;
  const fan = String(Math.max(...set));
  return filaments.map((f) => (own(f) === null ? { ...f, overrides: { ...(f.overrides ?? {}), [INTERFACE_FAN]: [fan] } } : f));
}

export function slotName(slot, teamById) {
  return (slot.team && teamById.get(slot.team)?.name) || slot.family || 'Filament';
}

export function familyInfo(catalogue, family) {
  return catalogue?.filaments.find((f) => f.name === family);
}

export function fitsMachine(catalogue, family, machineName) {
  return Boolean(familyInfo(catalogue, family)?.machines.includes(machineName));
}

function rgb(hex) {
  const v = String(hex ?? '').replace('#', '');
  return [parseInt(v.slice(0, 2), 16) || 0, parseInt(v.slice(2, 4), 16) || 0, parseInt(v.slice(4, 6), 16) || 0];
}

export function colorDistance(a, b) {
  const [r1, g1, b1] = rgb(a);
  const [r2, g2, b2] = rgb(b);
  return Math.hypot(r1 - r2, g1 - g2, b1 - b2);
}

// The team filament that best matches what's loaded in an AMS tray.
export function matchTeam(tray, team) {
  const candidates = team.filter((f) => f.base === tray.family || (tray.type && f.type === tray.type));
  if (!candidates.length) return null;
  return candidates
    .map((f) => ({ f, score: (f.base === tray.family ? 0 : 200) + (f.color && tray.color ? colorDistance(f.color, tray.color) : 120) }))
    .sort((a, b) => a.score - b.score)[0].f;
}

// Slot from an AMS tray (keeps which tray it is, for sending).
export function slotFromTray(tray, team, { nozzle = 1 } = {}) {
  const match = matchTeam(tray, team);
  return {
    team: match?.id ?? null,
    family: match ? match.base : tray.family || 'Generic PLA',
    color: tray.color || match?.color || '#FFFFFF',
    nozzle,
    tray: tray.external ? { external: true, id: tray.id } : { ams: tray.ams, slot: tray.slot },
  };
}

// AMS A–D and slots 1–4, as on the printer's screen
export function trayLabel(t) {
  if (!t) return 'Not mapped';
  if (t.external) return t.id === 254 && t.nozzle === 1 ? 'External spool (left)' : t.id === 255 ? 'External spool (right)' : 'External spool';
  return `AMS ${t.ams >= 128 ? `HT${t.ams - 127}` : String.fromCharCode(65 + t.ams)} · slot ${t.slot + 1}`;
}
const trayKey = (t) => (t.external ? `ext:${t.id ?? 254}` : `${t.ams}:${t.slot}`);

// Which nozzle each AMS feeds, chosen by hand for a printer (slicer/ams-sides.js; kept on its entry in
// the Printers list as amsSides: { "0": "left", "1": "right" } by AMS id), over what the printer
// reports (an AMS unit's nozzle: 0 = right, 1 = left). reported: the printer's own (kept, so the
// choice can change or be cleared); sideSet: chosen by hand. One-nozzle printers: as they are.
const NOZZLE_OF = { right: 0, left: 1 };
export const sideOfNozzle = (n) => (Number(n) === 1 ? 'left' : 'right');
export function applySides(status, sides) {
  if (!status?.ams?.length || (status.nozzles?.length ?? 0) < 2) return status;
  const chosen = sides && typeof sides === 'object' ? sides : {};
  return {
    ...status,
    ams: status.ams.map((u) => {
      const { sideSet, ...rest } = u;
      void sideSet;
      const reported = u.reported ?? u.nozzle;
      const pick = chosen[String(u.id)];
      return Object.hasOwn(NOZZLE_OF, pick ?? '') ? { ...rest, reported, nozzle: NOZZLE_OF[pick], sideSet: true } : { ...rest, reported, nozzle: reported };
    }),
  };
}

// The H2D nozzle a tray feeds, in the slicer's numbering (1 = left, 2 = right), from the printer's
// report: its AMS unit's nozzle (or the external spool's). The printer counts the other way round
// (0 = the right nozzle, 1 = the left). null: a one-nozzle printer, or a tray the report hasn't got.
export function trayNozzle(status, tray) {
  if (!tray || (status?.nozzles?.length ?? 0) < 2) return null;
  const n = tray.external
    ? (status.external ?? []).find((t) => t.id === (tray.id ?? 254))?.nozzle
    : (status.ams ?? []).find((u) => u.id === tray.ams)?.nozzle;
  return n === undefined || n === null ? null : Number(n) === 1 ? 1 : 2;
}

// The tray to use for each sliced filament: the one it came from, else the closest loaded one.
// sliced: the nozzle each filament was sliced for (H2D: 1 = left, 2 = right); on a two-nozzle printer
// only the trays that feed that nozzle will do (the printer can't take filament 1 from the other side).
export function suggestMapping(slots, status, sliced = []) {
  const trays = [...(status?.ams ?? []).flatMap((u) => u.trays), ...(status?.external ?? [])].filter((t) => !t.empty);
  const taken = new Set();
  const fits = (t, i) => {
    const want = Number(sliced[i] ?? slots[i]?.nozzle) || null;
    const n = trayNozzle(status, t);
    return !want || n === null || n === want;
  };
  // a slot's external spool counts only while the printer reports it (shop-printers.js hides the empty holder)
  const reported = (t) => !t.external || trays.some((x) => x.external && (x.id ?? 254) === (t.id ?? 254));
  return slots.map((slot, i) => {
    if (slot.tray && reported(slot.tray) && fits(slot.tray, i)) {
      taken.add(trayKey(slot.tray));
      return slot.tray;
    }
    const best = trays
      .filter((t) => !taken.has(trayKey(t)) && fits(t, i))
      .map((t) => ({ t, score: (t.family === slot.family ? 0 : 300) + colorDistance(t.color, slot.color) }))
      .sort((a, b) => a.score - b.score)[0]?.t;
    if (!best) return null;
    taken.add(trayKey(best));
    return best.external ? { external: true, id: best.id } : { ams: best.ams, slot: best.slot };
  });
}

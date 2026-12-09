// What jET Shop gets with a plate (Send and Add to queue), as its docs/API.md asks: filaments[i] is one
// filament the plate uses, with its number in the project (id), and slots[i] is the tray it prints from.
// Kept apart from the screens so it's tested in Node (tests/shop-printers.test.js).
//
// jET Shop checks each tray's material word against filaments[i].type. The slicer's type comes from the
// preset, and Bambu's support filaments say "ABS" there but "ABS-S" on the spool's tag (Bambu Support for
// ABS, GFS06; Support For PLA is "PLA" and "PLA-S"). So when the tray holds that same filament, the type
// sent is the one the tray reports.

const norm = (s) => String(s ?? '').toUpperCase().replace(/-/g, ' ').split(/\s+/).filter(Boolean).join(' ');

// f: a sliced filament { type, filamentId }; tray: the printer's tray it prints from (or null);
// support: f is a support material. → the material word to send.
export function tagType(f, tray, support = false) {
  const type = f?.type ?? '';
  if (!tray?.type || !type || norm(tray.type) === norm(type)) return type;
  const sameFilament = Boolean(f.filamentId) && f.filamentId === tray.filamentId;
  const supportTag = norm(tray.type) === norm(`${type}-S`) && (support || /^GFS/i.test(f.filamentId ?? ''));
  return sameFilament || supportTag ? tray.type : type;
}

const sameTray = (m, t) => (m.external ? Boolean(t.external) && (t.id ?? 254) === (m.id ?? 254) : !t.external && t.ams === m.ams && t.slot === m.slot);

// info: the slice's filaments (gcode3mf.js readSliceInfo); mapping[k]: the tray for project filament k + 1
// ({ams, slot}, {external, id} or null); status: the printer's report, for what its trays hold;
// isSupport(k) / colorOf(k): about project filament k + 1.
// → { filaments, slots }. filaments is null when the slice lists none used: jET Shop then reads the file
// itself, and slots stay one per project filament.
export function shopPlate(info, mapping, { status = null, isSupport = () => false, colorOf = () => '' } = {}) {
  const used = (info ?? []).filter((f) => f.usedG > 0 && f.id >= 1);
  if (!used.length) return { filaments: null, slots: mapping ?? [] };
  const trays = [...(status?.ams ?? []).flatMap((u) => u.trays ?? []), ...(status?.external ?? [])];
  const trayAt = (m) => (m ? trays.find((t) => sameTray(m, t)) ?? null : null);
  return {
    filaments: used.map((f) => ({
      id: f.id,
      type: tagType(f, trayAt(mapping?.[f.id - 1]), isSupport(f.id - 1)),
      color: f.color || colorOf(f.id - 1) || '',
      ...(f.filamentId ? { filamentId: f.filamentId } : {}),
    })),
    slots: used.map((f) => mapping?.[f.id - 1] ?? null),
  };
}

// The nozzles a printer has on (size and flow, per side), so a plate is sliced for them. A plate
// sliced for other nozzles makes the printer stop with "the right nozzle is not matched with the
// slicing profile": an H2D with a High Flow nozzle on the right and a plate sliced for Standard.
// Kept apart from the screen so it's tested in Node (tests/printers.test.js).
//
// The slicer numbers the H2D's extruders 1 = left, 2 = right; the printer's report gives each
// nozzle its side (main/bambu/protocol.js nozzlesOf, with the flow read from its type code).

const sideLabel = (n) => (n.side ? `${n.side[0].toUpperCase()}${n.side.slice(1)} nozzle` : 'Nozzle');

// status → [{ extruder, side, diameter, flow }] in the slicer's order; [] when the printer hasn't said.
// flow: 'Standard' | 'High Flow' | 'TPU High Flow' | 'E3D High Flow' | null (not reported, e.g. X1)
export function installedNozzles(status, extruders = 1) {
  const list = Array.isArray(status?.nozzles) ? status.nozzles : [];
  if (!list.length) return [];
  const pick = (n, extruder) => ({ extruder, side: n.side ?? '', diameter: Number(n.diameter) || null, flow: n.flow ?? null });
  if (extruders > 1) {
    const left = list.find((n) => n.side === 'left');
    const right = list.find((n) => n.side === 'right');
    return left && right ? [pick(left, 1), pick(right, 2)] : [];
  }
  return [pick(list[0], 1)];
}

// Does the report say what's on (a size or flow for some nozzle)? Only then is it worth keeping.
export const knowsNozzles = (installed) => installed.some((n) => n.diameter || n.flow);

// The slicer settings for those nozzles: each extruder's nozzle_volume_type (OrcaSlicer then uses
// the filament and printer values for that flow, and writes it in the plate for the printer to check).
// One per extruder, always on a two-nozzle printer: left to itself the slicer wrote a single
// "Standard" (slice_info nozzle_volume_type "0"), so an H2D plate said nothing about its right
// nozzle; the team's H2D, with Standard nozzles on both sides, then warned that the right nozzle "is
// not matched with the slicing profile" (2026-11-18). A nozzle the printer hasn't reported is
// Standard (the printer preset's default). A one-nozzle printer that doesn't say (X1): nothing.
export function nozzleOverrides(installed, extruders = installed.length) {
  if (extruders > 1) {
    const flows = Array.from({ length: extruders }, (_, i) => installed.find((n) => n.extruder === i + 1)?.flow ?? 'Standard');
    return { nozzle_volume_type: flows };
  }
  if (!installed.length || installed.some((n) => !n.flow)) return {};
  return { nozzle_volume_type: installed.map((n) => n.flow) };
}

// The nozzles that aren't the size the plate is set up for (the printer preset's, '0.4'), as a
// sentence; '' when they all are (or the printer doesn't say). The size is the one set on the printer
// (an X1 doesn't detect its nozzle: it's set on its screen), so it's what the printer "reports".
export function sizeProblem(installed, presetSize, printerName = 'The printer') {
  const want = Number(presetSize);
  if (!want) return '';
  const off = installed.filter((n) => n.diameter && Math.abs(n.diameter - want) > 0.001);
  if (!off.length) return '';
  const which = off.map((n) => `${n.side ? `${n.side} ` : ''}nozzle as ${n.diameter} mm`);
  return `${printerName} reports its ${which.join(' and its ')}, but this plate is set up for ${want} mm nozzles.`;
}

// What to do about it: the printer's own setting is out of date when the nozzles really were changed
// (Hangar's size in Printers is only what the plate is sliced for).
export function sizeFix(presetSize, printerName = 'the printer') {
  return `If ${presetSize} mm nozzles are on it, set the nozzle size on ${printerName}’s own screen too (its nozzle settings), then slice again. If not, change the nozzle size back in 3D Print → Printers.`;
}

// A sliced plate's nozzles (gcode3mf.js readSliceInfo nozzleSetup: [{ extruder, diameter, flow }])
// against the printer's: one line per nozzle that differs. [] when they match or either isn't known.
export function plateMismatch(plate, installed) {
  if (!Array.isArray(plate) || !plate.length || !installed?.length) return [];
  const out = [];
  for (const p of plate) {
    const n = installed.find((x) => x.extruder === p.extruder);
    if (!n) continue;
    if (n.diameter && p.diameter && Math.abs(n.diameter - p.diameter) > 0.001) out.push(`${sideLabel(n)}: sliced for ${p.diameter} mm, the printer has ${n.diameter} mm`);
    else if (n.flow && p.flow && n.flow !== p.flow) out.push(`${sideLabel(n)}: sliced for ${p.flow}, the printer has ${n.flow}`);
  }
  return out;
}

// The last nozzles each printer reported, kept on this PC, for slicing while it's off or not read yet.
const KEY = 'hangar.printerNozzles';
function readKnown() {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {};
  } catch {
    return {};
  }
}
export function rememberNozzles(printerId, installed) {
  if (!printerId || !knowsNozzles(installed)) return;
  try {
    const all = readKnown();
    if (JSON.stringify(all[printerId]) === JSON.stringify(installed)) return;
    all[printerId] = installed;
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch { /* storage off: it's only a fallback */ }
}
export function knownNozzles(printerId) {
  const v = printerId ? readKnown()[printerId] : null;
  return Array.isArray(v) ? v : [];
}

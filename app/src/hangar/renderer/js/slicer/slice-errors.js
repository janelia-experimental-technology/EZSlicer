// What went wrong in a failed slice, in plain words for people, and which parts it was about. Shared:
// the main process words ezFDM's error (main.js 'slicer:slice'), and the window turns the parts it names
// red until one is moved (modules/print.js). No failed slice shows only "The slicer stopped with code N".
//   npm test (tests/slicer.test.js)

const isTower = (name) => /^(prime|wipe)\s*tower$/i.test(String(name).trim());

// OrcaSlicer's "gcode path conflicts found between <A> and <B>" (it stops with code -101): what it
// lays down for two objects (brims, supports, a skirt) or for a part and the prime tower crosses.
// → { a, b } (a name may be "WipeTower"), or null
export function pathConflict(log) {
  const m = String(log ?? '').match(/g-?code path conflicts? found between (.+?) and (.+?)\s*$/im);
  return m ? { a: m[1].trim(), b: m[2].trim() } : null;
}

// The sentence for it, with each part's name in “quotes” (conflictNames reads them back).
export function conflictMessage({ a, b }) {
  const tower = isTower(a) ? b : isTower(b) ? a : null;
  if (tower !== null) return `“${tower}” is too close to the prime tower: its brim or supports run into it. Move the part (or the tower) away, or Auto arrange, and slice again.`;
  return `“${a}” and “${b}” are too close together: their brims or supports run into each other. Move them apart, or Auto arrange, and slice again.`;
}

const CONFLICT_CODE = -101;
// on a two-nozzle printer (H2D), something is printed where its nozzle can't reach
const UNREACHABLE_CODE = -102;
const UNREACHABLE_LOG = /unprintable area of multi[- ]extruder/i;
export const UNREACHABLE_MESSAGE = 'Part of the print is where its nozzle can’t reach: on the H2D the left nozzle can’t reach the strip along the right edge, and the right nozzle the strip along the left. It’s usually a brim or supports around a part at the edge of where both nozzles reach. Move the part in from that edge, turn the brim off (Print settings › Brim: None), or load its filaments and the support material on one side, and slice again.';

const AGAIN = 'Slice again; if it keeps happening, tell the jET team (it’s Hangar’s or ezFDM’s doing, not your model).';
// What each of OrcaSlicer 2.5's exit codes means (its CLI_* list, libslic3r/Utils.hpp, with its own
// words in OrcaSlicer.cpp cli_errors), said for people slicing in Hangar: what went wrong and what to do.
// reason: the slicer's log names the cause better than the code (its line is added, in quotes).
export const CODE_MESSAGES = {
  [-1]: { text: `The slicer couldn’t get started on this PC. ${AGAIN}` },
  [-2]: { text: `Hangar sent the slicer something it didn’t understand. ${AGAIN}`, reason: true },
  [-3]: { text: 'The slicer couldn’t find the model files it was given. Add the part again (if its file has moved, from where it is now) and slice again.' },
  [-4]: { text: `Hangar gave the slicer its files in the wrong order. ${AGAIN}` },
  [-5]: { text: 'The slicer couldn’t read the printer, quality or filament settings: one of them has a value it can’t use. Check the settings of the filaments on the plate (Team Filaments) and All settings, and slice again.', reason: true },
  [-6]: { text: 'The slicer couldn’t read the model. Export it again from Inventor (STEP or STL), add it again and slice.', reason: true },
  [-7]: { text: 'The slicer was given a printer that isn’t an FDM printer. Pick the printer again and slice.' },
  [-8]: { text: `The slicer was asked for something it can’t do: Hangar and ezFDM may not match. Update Hangar, then slice again; if it keeps happening, tell the jET team.` },
  [-9]: { text: 'The slicer couldn’t make the copies of a part. Remove the copies, add them again and slice.' },
  [-10]: { text: 'The slicer couldn’t scale a part to fit the plate. Scale it in Hangar so it fits, and slice again.' },
  [-11]: { text: 'The slicer couldn’t save its copy of the model. Make room on this PC’s drive and slice again.' },
  [-12]: { text: 'The slicer couldn’t save its copy of the model. Make room on this PC’s drive and slice again.' },
  [-13]: { text: 'The slicer couldn’t save the sliced plate. Make room on this PC’s drive and slice again.' },
  [-14]: { text: 'The slicer ran out of memory. Close other programs, or export the model from Inventor a little coarser, and slice again.' },
  [-15]: { text: 'The slicer doesn’t take this printer with these settings. Pick the printer again and slice.' },
  [-16]: { text: 'The slicer doesn’t take this printer with these settings. Pick the printer again and slice.' },
  [-17]: { text: 'The quality picked doesn’t go with this printer or nozzle size. Pick a Quality in Print settings and slice again.' },
  [-18]: { text: 'A setting has a value the slicer can’t use. Look for an odd value in All settings and in the filaments’ settings (Team Filaments), and slice again.', reason: true },
  [-19]: { text: 'A setting asks for a post-processing script, which the slicer can’t run here. Take it out of the settings and slice again.' },
  [-20]: { text: 'The settings are for a bigger plate than this printer has. Pick the printer again and slice.' },
  [-21]: { text: 'The slicer couldn’t arrange the parts. Use Auto arrange in Hangar, or move them yourself, and slice again.' },
  [-22]: { text: 'The slicer couldn’t turn a part to lie flat. Use Auto orient or Lay on face in Hangar, and slice again.' },
  [-23]: { text: 'A printer setting was changed that the slicer won’t take. Take it out of All settings and slice again.', reason: true },
  [-24]: { text: 'The model file is from a version the slicer can’t read. Export it again (STEP or STL), add it again and slice.' },
  [-25]: { text: 'The slicer couldn’t write the print’s time and filament figures. Slice again.' },
  [-50]: { text: 'There’s nothing on the plate the slicer can print: every part is off the plate or too big for the printer. Move the parts onto the plate (or Auto arrange), check none is too tall, and slice again.' },
  [-51]: { text: 'Some settings don’t work together, so the slicer refused them. Check the supports, brim and All settings, and slice again.', reason: true },
  [-52]: { text: 'A part is partly off the plate. Move it all the way onto the plate (or Auto arrange) and slice again.' },
  [-53]: { text: 'The slicer couldn’t keep its working files on this PC. Make room on this PC’s drive and slice again.' },
  [-54]: { text: 'The slicer couldn’t keep its working files on this PC. Make room on this PC’s drive and slice again.' },
  [-55]: { text: 'The slicer lost its working files part way. Slice again.' },
  [-56]: { text: 'The slicer lost its working files part way. Slice again.' },
  [-57]: { text: 'The slicer lost its working files part way. Slice again.' },
  [-58]: { text: 'Slicing took too long. Use a simpler model, or a quality with thicker layers (Print settings › Quality), and slice again.' },
  [-59]: { text: 'The model is too detailed for the slicer. Export it from Inventor a little coarser, add it again and slice.' },
  [-60]: { text: 'There’s nothing left to print once the parts that can’t be printed are left out. Move the parts onto the plate and slice again.' },
  [-61]: { text: 'A filament on this plate can’t print on the plate type picked (ABS on the Cool Plate, for one). Pick another plate in Print settings › More settings › Plate, and slice again.', reason: true },
  [-62]: { text: 'The filaments on this plate print at temperatures too far apart to print together. Use filaments that print at similar temperatures, or put them on separate plates.' },
  [-63]: { text: 'Printing one part at a time, the print head would hit a part it already printed. Move the parts further apart, or print them all together, and slice again.' },
  [-64]: { text: 'A part is too close to something it would run into: another part, the prime tower, or a corner of the plate the printer keeps clear. Move it (or Auto arrange) and slice again.', reason: true },
  [-65]: { text: 'Spiral vase doesn’t work with some of these settings (more than one filament, supports, more than one part …). Turn those off, or turn spiral vase off in All settings.', reason: true },
  [-66]: { text: 'Some filaments can’t go on a nozzle that can print them. Load them in an AMS on the other side, or pick other filaments, and slice again.', reason: true },
  [-67]: { text: 'Only one TPU filament can be on a plate. Use one TPU and slice again.' },
  [-68]: { text: 'A filament can’t print from the nozzle it’s on (it may need a hardened or another kind of nozzle). Load it on the other side, or check the nozzle in 3D Print › Printers, and slice again.', reason: true },
  [-69]: { text: 'A mixed filament is set up wrong: the filaments it mixes are different kinds. Check the filaments on the plate and slice again.' },
  [-100]: { text: 'The slicer couldn’t slice the model. Check it in Inventor (bodies that overlap or have gaps can do it), export it again, and slice again.', reason: true },
  [-101]: { text: 'Two parts, or a part and the prime tower, are too close together: their brims or supports run into each other. Move them apart, or Auto arrange, and slice again.' },
  [-102]: { text: UNREACHABLE_MESSAGE },
};

const signed = (c) => (Number(c) > 0x7fffffff ? Number(c) - 0x100000000 : Number(c));
const BARE = /\b(?:stopped|exited|failed) with (?:exit )?code (-?\d+)\b/i;

// The slicer's own line about what went wrong, from its log: the last line that says something (not
// its progress, its settings chatter or "found error, exit"). '' when there's none.
const NOISE = /^(?:\s*$|cli mode|current orcaslicer version|slic3r::|\[|got warnings:|\d+: not support to slice plate|load_nozzle|start_|finished|filament shrinkage will not be used)|found error|exit\.*$|\bdebug\b|\btrace\b|option .* not found|^\s*;|^\d+%|gcode_result->/i;
export function slicerReason(log) {
  const lines = String(log ?? '').split(/\r?\n/).map((l) => l.trim().replace(/\s*gcode_result->.*$/i, '').replace(/[!\s]+$/, '')).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (NOISE.test(line) || BARE.test(line) || line.length < 8) continue;
    return line.length > 220 ? `${line.slice(0, 217)}…` : line;
  }
  return '';
}

const said = (reason) => (reason ? ` The slicer said: “${reason.replace(/[.!\s]+$/, '')}”.` : '');

// The error to show for a failed slice. err: from ezFDM (err.message, err.details.exitCode, .log) or an
// older runner (err.code, err.log). The parts that are too close, by name, when the log has them; else
// what the exit code means (with the slicer's own line where it says more); else the slicer's message
// when it's words; never a bare code.
export function explainSliceError(err) {
  const log = String(err?.log ?? err?.details?.log ?? '');
  const message = String(err?.message ?? err ?? '').trim();
  const conflict = pathConflict(log) ?? pathConflict(message);
  if (conflict) return conflictMessage(conflict);
  const bare = message.match(BARE);
  const code = [err?.code, err?.details?.exitCode, bare?.[1]].map((c) => (c === undefined || c === null || c === '' ? NaN : signed(c))).find(Number.isFinite);
  if (code === UNREACHABLE_CODE || UNREACHABLE_LOG.test(log) || UNREACHABLE_LOG.test(message)) return UNREACHABLE_MESSAGE;
  if (code === CONFLICT_CODE) return CODE_MESSAGES[CONFLICT_CODE].text;
  // the slicer's own words: its log's last line that says something, else its message when that isn't
  // just the code
  const reason = slicerReason(log) || (bare ? '' : slicerReason(message));
  // OrcaSlicer's own codes are -1 to -102; Windows reports a crash as a code like 0xC0000005
  const slicerCode = Number.isFinite(code) && code < 0 && code >= -1000;
  const crashed = Number.isFinite(code) && (code <= -1000000 || code >= 0xc0000000);
  const known = slicerCode ? CODE_MESSAGES[code] : null;
  if (known) return `${known.text}${known.reason ? said(reason) : ''}`;
  if (crashed) return `The slicer crashed while slicing this plate.${said(reason)} Slice again; if it crashes again, try a simpler model (export it from Inventor a little coarser) or fewer parts, or tell the jET team.`;
  if (!slicerCode && message && !bare) return message; // words already (not the slicer's code: ezFDM missing, and so on)
  return `The slicer couldn’t slice this plate.${said(reason)} Slice again; if it keeps failing, check the parts are on the plate and the settings in All settings, or tell the jET team.`;
}

// The part names in a conflict message (not the prime tower). [] for any other message.
export function conflictNames(message) {
  if (!/too close (together|to the prime tower)/.test(String(message ?? ''))) return [];
  return [...String(message).matchAll(/“([^”]+)”/g)].map((m) => m[1]);
}

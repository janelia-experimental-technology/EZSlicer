// Which sections show in the rail (Settings › General › Sections, and the picker the first time
// Hangar opens on a PC). Each section is Shown (in the rail), More (in the rail's More menu at the
// bottom of the list, one click away) or Hidden. Every section can be hidden; at least one always
// shows in the rail. Sections marked firstRun: false (the Console) are left out of the first-run
// picker and start hidden. The settings are two lists, hiddenSections and moreSections (hidden wins).
// No DOM here (tests import it).

// Sections that start hidden until someone turns them on in Settings › General › Sections, even on a PC
// that had Hangar before they existed: the wrapped web apps, which ask you to sign in (Google Workspace:
// Google; Requests, the jET Request System: Microsoft).
export const OPT_IN_SECTIONS = ['workspace', 'requests'];
export const DEFAULT_HIDDEN = ['console', ...OPT_IN_SECTIONS];
// The section kiosk mode runs in (it always shows there, hidden or not).
export const KIOSK_SECTION = 'assets';

// unavailable: ids whose app doesn't offer them here (a module's available(ctx) said no); never shown.
export function visibleSections(modules, hidden = DEFAULT_HIDDEN, { kiosk = false, unavailable = [] } = {}) {
  const off = new Set(hidden ?? []);
  const gone = new Set(unavailable ?? []);
  const shown = modules.filter((m) => !gone.has(m.id) && (!off.has(m.id) || (kiosk && m.id === KIOSK_SECTION)));
  return shown.length ? shown : modules.slice(0, 1);
}

// Where one section is: 'shown', 'more' or 'hidden'.
export const PLACES = ['shown', 'more', 'hidden'];
export function sectionPlace(id, { hidden = [], more = [] } = {}) {
  if ((hidden ?? []).includes(id)) return 'hidden';
  if ((more ?? []).includes(id)) return 'more';
  return 'shown';
}

// The rail's two groups, each in the modules' order: main (the rail's own buttons) and more (the
// More menu). Ctrl+1–9 count down main, then on into more. In kiosk mode the kiosk's section stays
// in main.
export function railGroups(modules, hidden = DEFAULT_HIDDEN, more = [], { kiosk = false, unavailable = [] } = {}) {
  const shown = visibleSections(modules, hidden, { kiosk, unavailable });
  const extra = new Set(more ?? []);
  const inMore = (m) => extra.has(m.id) && !(kiosk && m.id === KIOSK_SECTION);
  return { main: shown.filter((m) => !inMore(m)), more: shown.filter(inMore) };
}
export function railOrder(modules, hidden, more, options) {
  const { main, more: extra } = railGroups(modules, hidden, more, options);
  return [...main, ...extra];
}

// Put one section in the rail ('shown'), its More menu ('more') or out of sight ('hidden').
// Returns the new { hiddenSections, moreSections }, or null when no section would be left in the rail.
export function placeSection(modules, { hidden = [], more = [] } = {}, id, place) {
  if (!PLACES.includes(place)) return null;
  const off = new Set(hidden ?? []);
  const extra = new Set(more ?? []);
  off.delete(id);
  extra.delete(id);
  if (place === 'hidden') off.add(id);
  if (place === 'more') extra.add(id);
  const ids = modules.map((m) => m.id);
  if (!ids.some((x) => !off.has(x) && !extra.has(x))) return null;
  return { hiddenSections: ids.filter((x) => off.has(x)), moreSections: ids.filter((x) => extra.has(x) && !off.has(x)) };
}

// Hide or show one section; refuses to hide the last one showing.
export function toggleHidden(modules, hidden, id, hide) {
  const off = new Set(hidden ?? []);
  if (hide) off.add(id);
  else off.delete(id);
  const next = modules.map((m) => m.id).filter((x) => off.has(x));
  if (visibleSections(modules, next).length === 0 || next.length >= modules.length) return null;
  return next;
}

// The first-run picker's choice: everything ticked shows; firstRun: false sections keep their state.
export function hiddenFromPicker(modules, chosen, hidden = DEFAULT_HIDDEN) {
  const pick = new Set(chosen);
  const before = new Set(hidden ?? []);
  const next = modules.filter((m) => (m.firstRun === false ? before.has(m.id) : !pick.has(m.id))).map((m) => m.id);
  return next.length >= modules.length ? next.filter((id) => id !== modules[0].id) : next;
}

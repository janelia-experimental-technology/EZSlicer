// Which sections show: Settings › General › Sections and the first-run picker.   npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_HIDDEN, hiddenFromPicker, placeSection, railGroups, railOrder, sectionPlace, toggleHidden, visibleSections } from '../../src/hangar/renderer/js/core/sections.js';
import { DEFAULT_SETTINGS, migrate } from '../../src/hangar/main/settings.js';

const M = ['home', 'print', 'laser', 'vendors', 'materials', 'assets', 'deliver', 'team', 'ask', 'devices', 'console'].map((id) => ({ id, ...(id === 'console' ? { firstRun: false } : {}) }));
const ids = (list) => list.map((m) => m.id);

test('sections: the Console starts hidden; everything else shows', () => {
  assert.deepEqual(DEFAULT_SETTINGS.hiddenSections, DEFAULT_HIDDEN);
  assert.equal(DEFAULT_SETTINGS.sectionsChosen, false);
  assert.deepEqual(ids(visibleSections(M)), ['home', 'print', 'laser', 'vendors', 'materials', 'assets', 'deliver', 'team', 'ask', 'devices']);
  assert.deepEqual(ids(visibleSections(M, [])), ids(M));
  // kiosk mode always has Assets (where the kiosk runs)
  assert.ok(ids(visibleSections(M, ['assets', 'console'], { kiosk: true })).includes('assets'));
  // with everything hidden, the first one still shows
  assert.deepEqual(ids(visibleSections(M, ids(M))), ['home']);
});

test('sections: any section can be hidden or shown, but not the last one', () => {
  assert.deepEqual(toggleHidden(M, ['console'], 'laser', true), ['laser', 'console']);
  assert.deepEqual(toggleHidden(M, ['laser', 'console'], 'console', false), ['laser']);
  assert.deepEqual(toggleHidden(M, ['console'], 'home', true), ['home', 'console']);
  const allButVendors = ids(M).filter((id) => id !== 'vendors');
  assert.equal(toggleHidden(M, allButVendors, 'vendors', true), null);
});

test('sections: the first-run picker shows what was ticked and leaves the Console as it was', () => {
  assert.deepEqual(hiddenFromPicker(M, ['home', 'print', 'vendors'], ['console']), ['laser', 'materials', 'assets', 'deliver', 'team', 'ask', 'devices', 'console']);
  // someone who had turned the Console on keeps it
  assert.deepEqual(hiddenFromPicker(M, ['print', 'assets', 'deliver', 'team', 'ask', 'devices'], []), ['home', 'laser', 'vendors', 'materials']);
  // nothing ticked never hides every section
  assert.ok(hiddenFromPicker(M, [], ['console']).length < M.length);
});

test('sections: settings from before the split (Loans) open on Assets, and hidden Loans hides all four', () => {
  assert.equal(migrate({ lastSection: 'loans' }).lastSection, 'assets');
  assert.equal(migrate({ lastSection: 'vendors' }).lastSection, 'vendors');
  assert.deepEqual(migrate({ hiddenSections: ['loans', 'console'], optInSections: ['workspace', 'requests'] }).hiddenSections, ['assets', 'deliver', 'team', 'ask', 'console']);
  assert.deepEqual(migrate({ hiddenSections: ['console'], optInSections: ['workspace', 'requests'] }).hiddenSections, ['console']);
});

test('sections: Google Workspace and Requests are opt-in, on a new PC and on one that had Hangar before it, and stays on once turned on', () => {
  assert.ok(DEFAULT_SETTINGS.hiddenSections.includes('workspace'));
  assert.ok(DEFAULT_SETTINGS.hiddenSections.includes('requests'));
  // a PC from before Workspace existed: hidden once
  const old = migrate({ hiddenSections: ['console'] });
  assert.deepEqual(old.hiddenSections, ['console', 'workspace', 'requests']);
  assert.deepEqual(old.optInSections, ['workspace', 'requests']);
  // a PC that already had Workspace's opt-in (and turned it on) gets only Requests hidden
  assert.deepEqual(migrate({ hiddenSections: ['console'], optInSections: ['workspace'] }).hiddenSections, ['console', 'requests']);
  // turned on later: it stays on
  assert.deepEqual(migrate({ ...old, hiddenSections: ['console'] }).hiddenSections, ['console']);
  // a first run counts as having been asked
  assert.deepEqual(migrate({ ...DEFAULT_SETTINGS }).optInSections, ['workspace', 'requests']);
  // it's not in the first-run picker, so the picker leaves it hidden
  const mods = [{ id: 'home' }, { id: 'vendors' }, { id: 'workspace', firstRun: false }, { id: 'console', firstRun: false }];
  assert.deepEqual(hiddenFromPicker(mods, ['home', 'vendors'], ['console', 'workspace']), ['workspace', 'console']);
});

test('sections: a settings file from before Workspace gets it hidden when Hangar loads it', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { Settings } = await import('../../src/hangar/main/settings.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hangar-settings-'));
  const file = path.join(dir, 'settings.json');
  fs.writeFileSync(file, JSON.stringify({ hiddenSections: ['console'], sectionsChosen: true }));
  assert.deepEqual(new Settings(file).get('hiddenSections'), ['console', 'workspace', 'requests']);
  // turned on and saved: stays on next start
  const s = new Settings(file);
  s.set({ hiddenSections: ['console'] });
  assert.deepEqual(new Settings(file).get('hiddenSections'), ['console']);
  // a new PC: hidden
  assert.ok(new Settings(path.join(dir, 'none.json')).get('hiddenSections').includes('workspace'));
  assert.ok(new Settings(path.join(dir, 'none.json')).get('hiddenSections').includes('requests'));
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---- Shown / More / Hidden: the rail's More menu ----------------------------------------------

test('sections: settings from before the More menu keep every section where it was', () => {
  assert.deepEqual(DEFAULT_SETTINGS.moreSections, []);
  const old = migrate({ hiddenSections: ['console', 'laser'], optInSections: ['workspace', 'requests'], sectionsChosen: true });
  assert.deepEqual(old.moreSections, []);
  assert.deepEqual(old.hiddenSections, ['console', 'laser']);
  const where = (id) => sectionPlace(id, { hidden: old.hiddenSections, more: old.moreSections });
  assert.equal(where('laser'), 'hidden');
  assert.equal(where('console'), 'hidden');
  assert.equal(where('print'), 'shown');
  assert.equal(where('vendors'), 'shown');
  // and nothing moves in the rail
  const { main, more } = railGroups(M, old.hiddenSections, old.moreSections);
  assert.deepEqual(ids(main), ['home', 'print', 'vendors', 'materials', 'assets', 'deliver', 'team', 'ask', 'devices']);
  assert.deepEqual(more, []);
});

test('sections: the More list is cleaned up on load (Loans split, hidden wins, junk dropped)', () => {
  const opt = { optInSections: ['workspace', 'requests'] };
  assert.deepEqual(migrate({ ...opt, hiddenSections: ['console'], moreSections: ['loans', 'devices'] }).moreSections, ['assets', 'deliver', 'team', 'ask', 'devices']);
  assert.deepEqual(migrate({ ...opt, hiddenSections: ['console', 'laser'], moreSections: ['laser', 'devices', 'devices'] }).moreSections, ['devices']);
  assert.deepEqual(migrate({ ...opt, hiddenSections: ['console'], moreSections: 'devices' }).moreSections, []);
  assert.deepEqual(migrate({ ...opt, hiddenSections: ['console'], moreSections: ['devices', 7, null] }).moreSections, ['devices']);
  // an opt-in section hidden on this PC for the first time leaves the More menu too
  assert.deepEqual(migrate({ hiddenSections: ['console'], moreSections: ['requests', 'devices'], optInSections: ['workspace'] }).moreSections, ['devices']);
});

test('sections: a settings file from before the More menu loads with none, and a More choice is kept', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { Settings } = await import('../../src/hangar/main/settings.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hangar-settings-'));
  const file = path.join(dir, 'settings.json');
  fs.writeFileSync(file, JSON.stringify({ hiddenSections: ['console', 'laser'], optInSections: ['workspace', 'requests'], sectionsChosen: true }));
  const s = new Settings(file);
  assert.deepEqual(s.get('moreSections'), []);
  assert.deepEqual(s.get('hiddenSections'), ['console', 'laser']);
  s.set(placeSection(M, { hidden: s.get('hiddenSections'), more: s.get('moreSections') }, 'devices', 'more'));
  const again = new Settings(file);
  assert.deepEqual(again.get('moreSections'), ['devices']);
  assert.deepEqual(again.get('hiddenSections'), ['laser', 'console']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('sections: More sections leave the rail for its More menu, in order, and Ctrl+1–9 run on into it', () => {
  const { main, more } = railGroups(M, ['console'], ['devices', 'laser']);
  assert.deepEqual(ids(main), ['home', 'print', 'vendors', 'materials', 'assets', 'deliver', 'team', 'ask']);
  assert.deepEqual(ids(more), ['laser', 'devices']);
  assert.deepEqual(ids(railOrder(M, ['console'], ['devices', 'laser'])), ['home', 'print', 'vendors', 'materials', 'assets', 'deliver', 'team', 'ask', 'laser', 'devices']);
  // hidden wins over More
  assert.deepEqual(ids(railGroups(M, ['console', 'laser'], ['laser']).more), []);
  // a section its app doesn't offer here isn't in either
  assert.deepEqual(ids(railGroups(M, ['console'], ['devices', 'laser'], { unavailable: ['laser'] }).more), ['devices']);
  // no More sections: no menu
  assert.deepEqual(railGroups(M, ['console'], []).more, []);
});

test('sections: in kiosk mode the kiosk section stays in the rail even when it is set to More', () => {
  const { main, more } = railGroups(M, ['console'], ['assets', 'devices'], { kiosk: true });
  assert.ok(ids(main).includes('assets'));
  assert.deepEqual(ids(more), ['devices']);
  // hidden and kiosk: still there
  assert.ok(ids(railGroups(M, ['console', 'assets'], [], { kiosk: true }).main).includes('assets'));
});

test('sections: each section is Shown, More or Hidden, and one always stays in the rail', () => {
  const at = { hidden: ['console'], more: [] };
  const toMore = placeSection(M, at, 'devices', 'more');
  assert.deepEqual(toMore, { hiddenSections: ['console'], moreSections: ['devices'] });
  assert.equal(sectionPlace('devices', { hidden: toMore.hiddenSections, more: toMore.moreSections }), 'more');
  // More → Hidden takes it out of the menu
  const toHidden = placeSection(M, { hidden: toMore.hiddenSections, more: toMore.moreSections }, 'devices', 'hidden');
  assert.deepEqual(toHidden, { hiddenSections: ['devices', 'console'], moreSections: [] });
  // Hidden → More
  assert.deepEqual(placeSection(M, { hidden: ['devices', 'console'], more: [] }, 'console', 'more'), { hiddenSections: ['devices'], moreSections: ['console'] });
  // back to Shown
  assert.deepEqual(placeSection(M, { hidden: ['console'], more: ['devices', 'laser'] }, 'devices', 'shown'), { hiddenSections: ['console'], moreSections: ['laser'] });
  // the lists keep the sections' own order
  assert.deepEqual(placeSection(M, { hidden: [], more: ['devices'] }, 'home', 'more').moreSections, ['home', 'devices']);
  // the last section in the rail can't go to More or Hidden
  const allButHome = ids(M).filter((id) => id !== 'home');
  assert.equal(placeSection(M, { hidden: [], more: allButHome }, 'home', 'more'), null);
  assert.equal(placeSection(M, { hidden: ['console'], more: allButHome.filter((id) => id !== 'console') }, 'home', 'hidden'), null);
  assert.ok(placeSection(M, { hidden: [], more: allButHome }, 'devices', 'shown'));
  // not a place
  assert.equal(placeSection(M, at, 'devices', 'sideways'), null);
});

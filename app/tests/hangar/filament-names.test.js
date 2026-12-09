// Team filament names, "<material> - <brand>", and where to buy more (slicer/filament-names.js).   npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { brandName, buyLink, filamentName, materialName, namedLikeTeam } from '../../src/hangar/renderer/js/slicer/filament-names.js';

test('filament names: the team list’s own names come out of their presets and brand', () => {
  // the list as it is (2026-12-03): brand "Bambu Lab", names "… - Bambu Labs"
  const list = [
    ['Bambu ABS', 'ABS - Bambu Labs'],
    ['Bambu ABS-GF', 'ABS GF - Bambu Labs'],
    ['Bambu ASA', 'ASA - Bambu Labs'],
    ['Bambu PLA Basic', 'PLA Basic - Bambu Labs'],
    ['Bambu Support For ABS', 'Support for ABS - Bambu Labs'],
    ['Bambu Support For PLA/PETG', 'Support for PLA/PETG - Bambu Labs'],
  ];
  for (const [base, name] of list) assert.equal(filamentName({ base, brand: 'Bambu Lab' }), name, base);
  // the brand comes from a Bambu preset when it's empty
  assert.equal(filamentName({ base: 'Bambu PETG HF' }), 'PETG HF - Bambu Labs');
  assert.equal(filamentName({ base: 'Bambu PA6-CF', brand: '' }), 'PA6 CF - Bambu Labs');
  assert.equal(filamentName({ base: 'Bambu TPU 95A' }), 'TPU 95A - Bambu Labs');
  assert.equal(filamentName({ base: 'Generic PETG' }), 'PETG - Generic');
  // another brand's preset: its brand isn't said twice
  assert.equal(filamentName({ base: 'Polymaker PolyLite PLA', brand: 'Polymaker' }), 'PolyLite PLA - Polymaker');
  assert.equal(filamentName({ base: 'Bambu PLA Basic', brand: 'Overture' }), 'PLA Basic - Overture');
  assert.equal(filamentName({ base: '' }), '');
  assert.equal(filamentName(), '');
});

test('filament names: the material and the brand', () => {
  assert.equal(materialName('  Bambu   ABS-GF '), 'ABS GF');
  assert.equal(materialName('Bambu Lab PLA Matte'), 'PLA Matte');
  assert.equal(materialName('Generic PLA-CF'), 'PLA CF');
  assert.equal(materialName('Bambu PLA/PETG'), 'PLA/PETG'); // a slash stays
  assert.equal(brandName('Bambu Lab'), 'Bambu Labs');
  assert.equal(brandName('bambu labs'), 'Bambu Labs');
  assert.equal(brandName('', 'Bambu ABS'), 'Bambu Labs');
  assert.equal(brandName('', 'Generic PLA'), 'Generic');
  assert.equal(brandName('Polymaker', 'Bambu ABS'), 'Polymaker'); // its own brand wins
  assert.equal(brandName('', 'Polymaker PolyLite PLA'), '');
});

test('filament names: a typed name gets its brand once', () => {
  const bambu = { base: 'Bambu PLA Basic', brand: 'Bambu Lab' };
  assert.equal(namedLikeTeam('PLA Basic Navy', bambu), 'PLA Basic Navy - Bambu Labs');
  assert.equal(namedLikeTeam('PLA Basic - Bambu Labs', bambu), 'PLA Basic - Bambu Labs');
  assert.equal(namedLikeTeam('PLA Basic - Overture', bambu), 'PLA Basic - Overture'); // it says its own
  assert.equal(namedLikeTeam('  PLA  Basic  ', bambu), 'PLA Basic - Bambu Labs');
  assert.equal(namedLikeTeam('', bambu), 'PLA Basic - Bambu Labs'); // empty: from the preset
  assert.equal(namedLikeTeam('PLA-CF', { base: 'Polymaker PolyLite PLA' }), 'PLA-CF'); // no brand to add
  assert.equal(namedLikeTeam('', {}), '');
});

test('filament names: where to buy more', () => {
  const store = 'https://us.store.bambulab.com/products/';
  assert.equal(buyLink({ base: 'Bambu PLA Basic' }), `${store}pla-basic-filament`);
  assert.equal(buyLink({ base: 'Bambu ABS' }), `${store}abs-filament`);
  assert.equal(buyLink({ base: 'Bambu ABS-GF' }), `${store}abs-gf`);
  assert.equal(buyLink({ base: 'Bambu ASA' }), `${store}asa-filament`);
  assert.equal(buyLink({ base: 'Bambu Support For ABS' }), `${store}support-for-abs`);
  assert.equal(buyLink({ base: 'bambu support for pla/petg' }), `${store}support-for-pla-petg`);
  // another Bambu preset: the store's search for it
  assert.equal(buyLink({ base: 'Bambu PETG HF' }), 'https://us.store.bambulab.com/search?q=PETG%20HF');
  // its own link wins; nothing for another brand without one
  assert.equal(buyLink({ base: 'Bambu ABS', buyUrl: ' https://example.com/abs ' }), 'https://example.com/abs');
  assert.equal(buyLink({ base: 'Generic PETG' }), '');
  assert.equal(buyLink({ base: 'Polymaker PolyLite PLA', buyUrl: 'https://polymaker.com' }), 'https://polymaker.com');
  assert.equal(buyLink(null), '');
});

// Team filament names and where to buy more. The team names its filaments "<material> - <brand>"
// (Sam, 2026-12-03: "ABS GF - Bambu Labs", "Support for PLA/PETG - Bambu Labs"), from the Bambu preset
// it's based on and its brand; new ones (added or imported) are named the same way. Kept apart from the
// screen so it's tested in Node (tests/slicer.test.js).

// brands as the team writes them in names
const BRANDS = { 'bambu lab': 'Bambu Labs', 'bambu labs': 'Bambu Labs', bambu: 'Bambu Labs', bambulab: 'Bambu Labs', generic: 'Generic' };

// The brand in a name: the filament's brand, else the preset's maker ("Bambu ABS" → Bambu Labs).
export function brandName(brand, base = '') {
  const own = String(brand ?? '').trim();
  const from = /^bambu\b/i.test(String(base ?? '')) ? 'Bambu Labs' : /^generic\b/i.test(String(base ?? '')) ? 'Generic' : '';
  const b = own || from;
  return BRANDS[b.toLowerCase()] ?? b;
}

// The material in a name, from the preset: "Bambu ABS-GF" → "ABS GF", "Bambu Support For PLA/PETG" →
// "Support for PLA/PETG", "Generic PETG" → "PETG".
export function materialName(base) {
  return String(base ?? '').trim()
    .replace(/^(bambu(\s+lab)?|generic)\s+/i, '')
    .replace(/(?<=[A-Za-z0-9])-(?=[A-Za-z])/g, ' ')
    .replace(/\bFor\b/g, 'for')
    .replace(/\s+/g, ' ')
    .trim();
}

// "<material> - <brand>" for a preset and brand ('' when there's no preset). A preset that starts with its
// brand loses it from the material ("Polymaker PolyLite PLA" by Polymaker → "PolyLite PLA - Polymaker").
export function filamentName({ base, brand } = {}) {
  const own = String(brand ?? '').trim().toLowerCase();
  let m = materialName(base);
  if (own && m.toLowerCase().startsWith(`${own} `)) m = m.slice(own.length + 1).trim();
  if (!m) return '';
  const b = brandName(brand, base);
  return b ? `${m} - ${b}` : m;
}

// A name typed for a new filament, in the format: one without a " - <brand>" end gets its brand.
export function namedLikeTeam(name, { base, brand } = {}) {
  const n = String(name ?? '').trim().replace(/\s+/g, ' ');
  if (!n) return filamentName({ base, brand });
  if (/\s-\s\S.*$/.test(n)) return n; // it has one already (maybe another brand's)
  const b = brandName(brand, base);
  return b ? `${n} - ${b}` : n;
}

// Bambu Lab's US store page for each preset the team uses (checked 2026-12-03: each opens its product);
// another Bambu preset gets the store's search for it.
const BAMBU_STORE = 'https://us.store.bambulab.com';
const BAMBU_PAGES = {
  'bambu pla basic': 'pla-basic-filament',
  'bambu abs': 'abs-filament',
  'bambu abs-gf': 'abs-gf',
  'bambu asa': 'asa-filament',
  'bambu support for abs': 'support-for-abs',
  'bambu support for pla/petg': 'support-for-pla-petg',
};

// Where to buy more of a filament: its own link, else Bambu Lab's store for a Bambu preset ('' otherwise).
export function buyLink(entry) {
  const own = String(entry?.buyUrl ?? '').trim();
  if (own) return own;
  const base = String(entry?.base ?? '').trim();
  if (!/^bambu\b/i.test(base)) return '';
  const page = BAMBU_PAGES[base.toLowerCase()];
  return page ? `${BAMBU_STORE}/products/${page}` : `${BAMBU_STORE}/search?q=${encodeURIComponent(materialName(base))}`;
}

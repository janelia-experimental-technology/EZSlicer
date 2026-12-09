// Approved Materials, by animal: which species (in which animal type), at which ages, a material is
// approved for, and for what use. Pure (no DOM), so it's unit-tested and the migration script uses it too.
//
// Three small team lists say what there is to choose from; admins and devs add to them in Materials:
//   animal-types    { id, name, emoji, order }                      Rodent, Fish, Invertebrate
//   species         { id, name, latin, type, order, ages: [{ id, label, detail }] }
//   material-uses   { id, name, emoji, text, order }                Implant, Behavior & enrichment, Environment
//
// A material keeps its approvals as one line per species:
//   approvals: [{ species, uses: [useId], ages: [{ age, status, updatedAt, updatedBy }], updatedAt, updatedBy }]
// An age group with no line of its own is "Not yet approved". The material's own `animalTypes` and `uses`
// (names, for the table's filters, search, Excel and older Hangars) are worked out from its approvals.
//
// Materials saved before this (with only `uses`: "Implants", "Rat cages", "Fish", "Behavior & enrichment")
// are read through legacyApprovals() until the migration (scripts/migrate/materials-species.mjs) rewrites them.

export const STATUSES = ['Approved', 'Assumed to be approved', 'Not yet approved', 'Rejected'];
export const NOT_YET = 'Not yet approved';
export const STATUS_TONES = { Approved: 'success', 'Assumed to be approved': 'info', 'Not yet approved': 'neutral', Rejected: 'danger' };
export const STATUS_HINTS = {
  Approved: 'The vivarium approved it for this species at this age.',
  'Assumed to be approved': 'Not approved for this species itself, but for a close one: likely fine. Check with the vivarium.',
  'Not yet approved': 'Nobody has asked yet, or it’s waiting for the vivarium.',
  Rejected: 'The vivarium said no.',
};
// approved or assumed: what "Approved for" counts
export const isYes = (status) => status === 'Approved' || status === 'Assumed to be approved';

export const ALL_AGES = { id: 'all', label: 'All ages', detail: '' };

// ---- the starting lists (src/seed/*.json are built from these: scripts/seed/build-seeds.mjs) ----------
export const DEFAULT_TYPES = [
  { id: 'rodent', name: 'Rodent', emoji: '🐀', order: 10 },
  { id: 'fish', name: 'Fish', emoji: '🐟', order: 20 },
  { id: 'invertebrate', name: 'Invertebrate', emoji: '🪰', order: 30 },
];

export const DEFAULT_USES = [
  { id: 'implant', name: 'Implant', emoji: '🧠', order: 10, text: 'Implanted headbars, cannulas, etc.' },
  { id: 'behavior', name: 'Behavior & enrichment', emoji: '🧩', order: 20, text: 'Behavioral and enrichment equipment: rack-washable or autoclavable.' },
  { id: 'environment', name: 'Environment', emoji: '🏠', order: 30, text: 'Housing: cages, tanks and what goes in them.' },
];

// Janelia's "Guidelines for the Use of Zebrafish in Research" (revised 6/11/2026): its age ranges.
const ZEBRAFISH_AGES = [
  { id: 'dpf-0-3', label: '≤3 dpf', detail: 'Embryos (not hatched). No IACUC protocol needed.' },
  { id: 'dpf-4-7', label: '4–7 dpf', detail: 'Larvae on their yolk. On an IACUC protocol; no pain category.' },
  { id: 'dpf-8-14', label: '8–14 dpf', detail: 'Larvae, fed. Static tanks, slow drip or a petri dish in an incubator.' },
  { id: 'dpf-15-30', label: '15–30 dpf', detail: 'Larvae in tanks with a fast drip. No incubators.' },
  { id: 'dpf-31-up', label: '>30 dpf', detail: 'Juveniles and adults (adult from 90 dpf). Tanks with constant flow.' },
];

// "Guidelines for the Use of Danionella in Research" (revised 12/11/2025): the same ranges for all four species.
const DANIONELLA_AGES = [
  { id: 'dpf-0-3', label: '≤3 dpf', detail: 'Embryos and new larvae. No IACUC protocol needed.' },
  { id: 'dpf-4-7', label: '4–7 dpf', detail: 'Larvae. On an IACUC protocol; no pain category.' },
  { id: 'dpf-8-15', label: '8–15 dpf', detail: 'Larvae, fed. Petri dish or 15 larvae per liter.' },
  { id: 'dpf-16-45', label: '16–45 dpf', detail: 'Larvae and juveniles on a semi- or recirculating system.' },
  { id: 'dpf-46-up', label: '≥46 dpf', detail: 'Juveniles and adults.' },
];

const danionella = (id, epithet, order) => ({ id: `danionella-${id}`, name: `D. ${epithet}`, latin: `Danionella ${epithet}`, type: 'fish', order, ages: DANIONELLA_AGES });

export const DEFAULT_SPECIES = [
  { id: 'rat', name: 'Rat', latin: 'Rattus norvegicus', type: 'rodent', order: 10, ages: [ALL_AGES] },
  { id: 'mouse', name: 'Mouse', latin: 'Mus musculus', type: 'rodent', order: 20, ages: [ALL_AGES] },
  { id: 'zebrafish', name: 'Zebrafish', latin: 'Danio rerio', type: 'fish', order: 30, ages: ZEBRAFISH_AGES },
  danionella('cerebrum', 'cerebrum', 40),
  danionella('translucida', 'translucida', 41),
  danionella('priapus', 'priapus', 42),
  danionella('dracula', 'dracula', 43),
  { id: 'drosophila', name: 'Drosophila', latin: 'Drosophila melanogaster', type: 'invertebrate', order: 50, ages: [ALL_AGES] },
];

// ---- the catalog: the three lists, sorted, with lookups --------------------------------------------
const byOrder = (a, b) => (Number(a.order) || 0) - (Number(b.order) || 0) || String(a.name).localeCompare(String(b.name));

// rows: { types, species, uses } as the lists hold them (empty or missing: the starting lists)
export function catalogOf({ types, species, uses } = {}) {
  const pick = (rows, fallback) => (Array.isArray(rows) && rows.length ? rows : fallback).filter((r) => r && r.id).slice().sort(byOrder);
  const cat = { types: pick(types, DEFAULT_TYPES), species: pick(species, DEFAULT_SPECIES), uses: pick(uses, DEFAULT_USES) };
  cat.type = new Map(cat.types.map((t) => [t.id, t]));
  cat.speciesById = new Map(cat.species.map((s) => [s.id, s]));
  cat.use = new Map(cat.uses.map((u) => [u.id, u]));
  return cat;
}

export const agesOf = (species) => (Array.isArray(species?.ages) && species.ages.length ? species.ages : [ALL_AGES]);
export const typeOf = (cat, species) => cat.type.get(species?.type) ?? { id: species?.type ?? '', name: species?.type || 'Other', emoji: '•' };
export const useName = (cat, id) => cat.use.get(id)?.name ?? id;
export const speciesName = (cat, id) => cat.speciesById.get(id)?.name ?? id;

// ---- reading a material ------------------------------------------------------------------------------
// The old "Approved for" headings, as approvals. The vivarium's 2025 list didn't name species: its implant
// and behavior headings are about rodents, "Rat cages" about rats, "Fish" about adult zebrafish (what was
// approved for fish is approved for zebrafish over 30 dpf; younger zebrafish aren't, and nothing is
// officially approved for the Danionella species). A species' status is one for all its ages, or
// { ages: { ageId: status }, other: status }.
const LEGACY = [
  { match: /^(implants?|implanted|headbars?|cannulas?)$/, use: 'implant', species: { rat: 'Approved', mouse: 'Approved' } },
  { match: /^(rat cages?|(rat )?cage modifications?)$/, use: 'environment', species: { rat: 'Approved' } },
  {
    match: /^(fish|zebra ?fish|aquatic|fish environments?)$/,
    use: 'environment',
    species: { zebrafish: { ages: { 'dpf-31-up': 'Approved' }, other: NOT_YET } },
  },
  { match: /^(behaviou?r(al)?( & | and )?(enrichment)?|enrichment)$/, use: 'behavior', species: { rat: 'Approved', mouse: 'Approved' } },
];

export function legacyApprovals(entry, cat) {
  const at = entry.updatedAt ?? entry.createdAt ?? null;
  const by = entry.updatedBy ?? entry.createdBy ?? null;
  const lines = new Map();
  // (an import may have put the old headings in any of these: "Approved for" is now the animal types' column)
  const list = (v) => (Array.isArray(v) ? v : []);
  const uses = [...list(entry.uses), ...list(entry.animals), ...list(entry.animalTypes), ...list(entry.species)];
  for (const raw of uses) {
    const rule = LEGACY.find((r) => r.match.test(String(raw).trim().toLowerCase()));
    if (!rule) continue;
    for (const [id, rel] of Object.entries(rule.species)) {
      const species = cat.speciesById.get(id);
      if (!species) continue;
      const statusAt = (age) => (typeof rel === 'string' ? rel : rel.ages?.[age] ?? rel.other ?? NOT_YET);
      const line = lines.get(id) ?? { species: id, uses: [], ages: agesOf(species).map((a) => ({ age: a.id, status: statusAt(a.id), updatedAt: at, updatedBy: by })), updatedAt: at, updatedBy: by };
      if (!line.uses.includes(rule.use)) line.uses.push(rule.use);
      // an age approved under one heading and not under another is approved
      for (const a of line.ages) if (statusAt(a.age) === 'Approved') a.status = 'Approved';
      lines.set(id, line);
    }
  }
  const order = cat.uses.map((u) => u.id);
  for (const line of lines.values()) line.uses.sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return [...lines.values()];
}

export const hasApprovals = (entry) => Array.isArray(entry?.approvals);

// The approvals of a material, whichever way it was saved.
export function approvalsOf(entry, cat) {
  return hasApprovals(entry) ? entry.approvals.filter((a) => a && a.species) : legacyApprovals(entry, cat);
}

export function statusOf(line, ageId) {
  const s = line?.ages?.find((a) => a.age === ageId)?.status;
  return STATUSES.includes(s) ? s : NOT_YET;
}

// what the table shows, searches and filters by, from the approvals (names: the types, uses and species
// with at least one age approved or assumed to be)
export function derived(approvals, cat) {
  const types = new Set();
  const uses = new Set();
  const names = new Set();
  for (const line of approvals) {
    const species = cat.speciesById.get(line.species);
    if (!species || !agesOf(species).some((a) => isYes(statusOf(line, a.id)))) continue;
    types.add(species.type);
    names.add(species.id);
    for (const u of line.uses ?? []) uses.add(u);
  }
  return {
    animalTypes: cat.types.filter((t) => types.has(t.id)).map((t) => t.name).concat([...types].filter((t) => !cat.type.has(t))),
    uses: cat.uses.filter((u) => uses.has(u.id)).map((u) => u.name).concat([...uses].filter((u) => !cat.use.has(u))),
    species: cat.species.filter((s) => names.has(s.id)).map((s) => s.name),
  };
}

// A material as the list shows it: approvals filled in (from the old headings if need be), and its
// animal types and uses worked out. (Saving it is what the migration does for that one material.)
export function normalizeMaterial(entry, cat) {
  const approvals = approvalsOf(entry, cat);
  return { ...entry, approvals, ...derived(approvals, cat) };
}

// Who the migration saves as (scripts/migrate/materials-species.mjs): its save isn't a change to the material.
export const MIGRATION_USER = 'Hangar: materials by species';
const byMigration = (entry) => Boolean(entry.migrated) && String(entry.updatedBy ?? '').startsWith(MIGRATION_USER);

// The newest change anywhere in a material's approvals (or the material itself; for one only migrated, when
// it was last changed before that).
export function lastUpdated(entry) {
  const own = byMigration(entry) ? entry.migrated.before : entry.updatedAt;
  const times = [own, ...(entry.approvals ?? []).flatMap((l) => [l.updatedAt, ...(l.ages ?? []).map((a) => a.updatedAt)])].filter(Boolean);
  return times.sort().at(-1) ?? null;
}

// who made that change
export function lastUpdatedBy(entry) {
  const at = lastUpdated(entry);
  const hit = (entry.approvals ?? []).flatMap((l) => [l, ...(l.ages ?? [])]).find((x) => x.updatedAt === at);
  return hit?.updatedBy ?? (byMigration(entry) ? entry.migrated.beforeBy : entry.updatedBy) ?? null;
}

// One material, grouped for the table: [{ type, lines: [{ species, line, ages: [{ age, status, row }] }] }]
export function grouped(entry, cat) {
  const lines = approvalsOf(entry, cat);
  const groups = new Map();
  for (const species of cat.species) {
    const line = lines.find((l) => l.species === species.id);
    if (!line) continue;
    const type = typeOf(cat, species);
    if (!groups.has(type.id)) groups.set(type.id, { type, lines: [] });
    groups.get(type.id).lines.push({
      species,
      line,
      ages: agesOf(species).map((age) => ({ age, status: statusOf(line, age.id), row: line.ages?.find((a) => a.age === age.id) ?? null })),
    });
  }
  // species that are no longer in the species list: still shown, so nothing quietly disappears
  for (const line of lines.filter((l) => !cat.speciesById.has(l.species))) {
    const species = { id: line.species, name: line.species, type: '', ages: (line.ages ?? []).map((a) => ({ id: a.age, label: a.age })) };
    if (!groups.has('')) groups.set('', { type: { id: '', name: 'Other', emoji: '•' }, lines: [] });
    groups.get('').lines.push({ species, line, ages: agesOf(species).map((age) => ({ age, status: statusOf(line, age.id), row: null })) });
  }
  const order = new Map(cat.types.map((t, i) => [t.id, i]));
  return [...groups.values()].sort((a, b) => (order.get(a.type.id) ?? 99) - (order.get(b.type.id) ?? 99));
}

// ---- changing a material (each returns a new entry, ready to save) -------------------------------------
const withLines = (entry, cat, fn) => {
  const lines = approvalsOf(entry, cat).map((l) => ({ ...l, uses: [...(l.uses ?? [])], ages: (l.ages ?? []).map((a) => ({ ...a })) }));
  const next = fn(lines) ?? lines;
  return { ...entry, approvals: next, ...derived(next, cat) };
};

// add a species (uses, and one status for all its ages)
export function addSpecies(entry, cat, speciesId, { uses = [], status = NOT_YET, user = null, at = new Date().toISOString() } = {}) {
  return withLines(entry, cat, (lines) => {
    if (lines.some((l) => l.species === speciesId)) return lines;
    const species = cat.speciesById.get(speciesId);
    const ages = status === NOT_YET ? [] : agesOf(species).map((a) => ({ age: a.id, status, updatedAt: at, updatedBy: user }));
    return [...lines, { species: speciesId, uses: [...uses], ages, updatedAt: at, updatedBy: user }];
  });
}

export function removeSpecies(entry, cat, speciesId) {
  return withLines(entry, cat, (lines) => lines.filter((l) => l.species !== speciesId));
}

export function setUses(entry, cat, speciesId, uses, { user = null, at = new Date().toISOString() } = {}) {
  return withLines(entry, cat, (lines) => lines.map((l) => (l.species === speciesId ? { ...l, uses: [...uses], updatedAt: at, updatedBy: user } : l)));
}

// ageIds: one age group, a list of them, or null for all of the species' ages
export function setStatus(entry, cat, speciesId, ageIds, status, { user = null, at = new Date().toISOString() } = {}) {
  if (!STATUSES.includes(status)) throw new Error(`Unknown approval status: ${status}`);
  return withLines(entry, cat, (lines) => lines.map((l) => {
    if (l.species !== speciesId) return l;
    const species = cat.speciesById.get(speciesId);
    const ids = ageIds == null ? agesOf(species).map((a) => a.id) : [].concat(ageIds);
    const ages = l.ages.filter((a) => !ids.includes(a.age));
    for (const id of ids) if (status !== NOT_YET || l.ages.some((a) => a.age === id)) ages.push({ age: id, status, updatedAt: at, updatedBy: user });
    // in the species' own age order
    const order = agesOf(species).map((a) => a.id);
    ages.sort((a, b) => order.indexOf(a.age) - order.indexOf(b.age));
    return { ...l, ages, updatedAt: at, updatedBy: user };
  }));
}

// ---- the species list ------------------------------------------------------------------------------
export const slugOf = (text) => String(text ?? '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);

// an id for a new age group ("8–14 dpf" -> "dpf-8-14"), unique within the species
export function ageId(label, taken = []) {
  const m = String(label).match(/(\d+)\s*[-–—to]+\s*(\d+)\s*(dpf|d|days?|wk|weeks?|mo|months?|y|years?)?/i);
  let id = m ? `${(m[3] ?? 'age').toLowerCase().replace(/s$/, '')}-${m[1]}-${m[2]}` : slugOf(label) || 'age';
  const base = id;
  for (let i = 2; taken.includes(id); i += 1) id = `${base}-${i}`;
  return id;
}

// ---- migration: what the old materials would become ------------------------------------------------
// rows: the materials list as saved. Returns [{ id, name, from: uses, to: entry }] for the ones that change.
export function migrateMaterials(rows, cat) {
  const changes = [];
  for (const entry of rows) {
    if (hasApprovals(entry)) continue;
    const approvals = legacyApprovals(entry, cat);
    changes.push({ id: entry.id, name: entry.name, from: [...(entry.uses ?? [])], to: { ...entry, approvals, ...derived(approvals, cat) } });
  }
  return changes;
}

// One line per species of a change, for the dry run: "Rat: Environment, Behavior & enrichment (all ages: Approved)"
export function describeApprovals(approvals, cat) {
  return approvals.map((l) => {
    const species = cat.speciesById.get(l.species);
    const statuses = [...new Set(agesOf(species).map((a) => statusOf(l, a.id)))];
    const ages = statuses.length === 1 ? `all ages: ${statuses[0]}` : agesOf(species).map((a) => `${a.label} ${statusOf(l, a.id)}`).join(', ');
    return `${species?.name ?? l.species}: ${(l.uses ?? []).map((u) => useName(cat, u)).join(', ') || 'no use'} (${ages})`;
  });
}

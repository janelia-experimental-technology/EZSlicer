// Maps CSV columns onto a list's fields and converts the values (tags, ratings, dates,
// synonyms like "mice" -> Mouse). Pure: no DOM, so it is unit-tested.
import { normalizeUrl } from './format.js';

export const NOTES = '__notes';
export const IGNORE = '__ignore';

// Common spellings in existing spreadsheets, mapped to the list's own values.
// A synonym is only used when it's one of that field's options.
const SYNONYMS = {
  uses: {
    // (the old headings "Rat cages" and "Fish" stay as they are: Materials reads them as approvals, core/vivarium.js)
    implant: 'Implant', implants: 'Implant', implanted: 'Implant', headbar: 'Implant', headbars: 'Implant', cannula: 'Implant',
    behavior: 'Behavior & enrichment', behavioral: 'Behavior & enrichment', behaviour: 'Behavior & enrichment', enrichment: 'Behavior & enrichment',
    housing: 'Environment', environment: 'Environment', cage: 'Environment', cages: 'Environment', tank: 'Environment', tanks: 'Environment',
  },
  animalTypes: {
    rodent: 'Rodent', rodents: 'Rodent', rat: 'Rodent', rats: 'Rodent', mouse: 'Rodent', mice: 'Rodent',
    fish: 'Fish', zebrafish: 'Fish', danionella: 'Fish', aquatic: 'Fish',
    invertebrate: 'Invertebrate', invertebrates: 'Invertebrate', fly: 'Invertebrate', flies: 'Invertebrate', drosophila: 'Invertebrate',
  },
  status: {
    yes: 'Approved', y: 'Approved', approved: 'Approved', ok: 'Approved',
    conditional: 'Approved with conditions', 'with conditions': 'Approved with conditions', 'approved with conditions': 'Approved with conditions',
    pending: 'Under review', review: 'Under review', 'in review': 'Under review', 'under review': 'Under review', tbd: 'Under review',
    no: 'Not approved', n: 'Not approved', denied: 'Not approved', rejected: 'Not approved', 'not approved': 'Not approved',
    'not allowed': 'Generally not allowed', 'generally not allowed': 'Generally not allowed',
    'frequently used': 'Preferred', 'frequently used / preferred': 'Preferred', preferred: 'Preferred',
    'used but not recently': 'Used, not recently', 'not recently': 'Used, not recently',
    'not confirmed': 'Not confirmed', 'on original list but not confirmed': 'Not confirmed',
  },
  type: { 'service provider': 'Service provider', service: 'Service provider', vendor: 'Vendor', supplier: 'Vendor', both: 'Both' },
};

const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

export function guessMapping(schema, headers) {
  const used = new Set();
  const map = {};
  const names = (f) => [f.key, f.label, ...(f.aliases ?? [])].map(norm).filter(Boolean);
  // 1. exact names ("Website", "Company" for Vendor, …)
  for (const header of headers) {
    const n = norm(header);
    const field = schema.fields.find((f) => !used.has(f.key) && names(f).includes(n));
    if (field) {
      map[header] = field.key;
      used.add(field.key);
    }
  }
  // 2. headings that contain a field's name ("Account / ordering" -> How to order)
  for (const header of headers) {
    if (map[header]) continue;
    const n = norm(header);
    const labels = (f) => [f.label, ...(f.aliases ?? [])].map(norm).filter((x) => x.length >= 5);
    const field = schema.fields.find((f) => !used.has(f.key) && labels(f).some((name) => n.includes(name) || (n.length >= 5 && name.includes(n))));
    if (field) {
      map[header] = field.key;
      used.add(field.key);
    } else {
      map[header] = schema.fields.some((f) => f.key === 'notes') ? NOTES : IGNORE;
    }
  }
  return map;
}

export function convert(field, raw) {
  const value = String(raw ?? '').trim();
  if (!value) return field.type === 'tags' ? [] : '';
  const syn = SYNONYMS[field.key];
  const options = field.options ?? [];
  const canon = (v) => {
    const s = v.trim();
    const synonym = syn?.[s.toLowerCase()];
    const hit = (synonym && options.includes(synonym) ? synonym : null) ?? options.find((o) => o.toLowerCase() === s.toLowerCase());
    return hit ?? s;
  };
  switch (field.type) {
    case 'tags': return [...new Set(value.split(/[;,|\n/]+/).map(canon).filter(Boolean))];
    case 'select': return canon(value);
    case 'rating': {
      const n = Math.round(parseFloat(value));
      return Number.isFinite(n) ? Math.max(0, Math.min(5, n)) || '' : '';
    }
    case 'date': {
      if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
      const t = Date.parse(value);
      if (!Number.isFinite(t)) return value;
      const d = new Date(t);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }
    case 'url': return normalizeUrl(value);
    case 'color': return /^#?[0-9a-f]{6}$/i.test(value) ? `#${value.replace(/^#/, '').toUpperCase()}` : value;
    default: return value;
  }
}

// links: per record, { header: hyperlink } (Excel cells can link somewhere other than their text)
export function buildEntries(schema, records, mapping, links = []) {
  const entries = [];
  for (const [index, record] of records.entries()) {
    const entry = {};
    const extra = [];
    for (const [header, raw] of Object.entries(record)) {
      const target = mapping[header];
      if (!String(raw ?? '').trim() || target === IGNORE) continue;
      if (target === NOTES) {
        extra.push(`${header}: ${raw}`);
        continue;
      }
      const field = schema.fields.find((f) => f.key === target);
      const link = links[index]?.[header];
      if (field) entry[field.key] = convert(field, field.type === 'url' && link ? link : raw);
    }
    if (extra.length) entry.notes = [entry.notes, ...extra].filter(Boolean).join('\n');
    entries.push(entry);
  }
  return entries;
}

// List definitions. The list view, the editor, filters, sorting, search and CSV
// import/export are all generated from these, so adding a column (or a whole new list)
// is a change here, not in the UI code.
//
// Field types: text, longtext, url, date, select, tags, rating.
//   table: show as a table column (value = CSS grid width)
//   filter: offer a filter button for it
//   sortable: allow sorting by it (text/date/rating columns sort by default)
//   options: suggested values; allowCustom lets people type new ones
//   aliases: extra CSV header names that map to this field on import
//   tones (select): value -> badge color (success, warning, info, danger, neutral)
//   emoji (tags/select): value -> emoji shown on its chip
//   (also email, phone: text with a mail / call link)
//
// List options: quick (filter tiles or top-category chips above the list), computed (table
// columns worked out from other fields), contact { name, email, phone } and place (shown on
// cards), bodyFallback (card text when bodyField is empty).

import { SUPPORT_PICTURES } from '../slicer/support-pictures.js';
import { DEFAULT_TYPES, DEFAULT_USES } from './vivarium.js';

// Two-letter state names for compact "City, ST" labels.
const STATE_CODES = {
  Alabama: 'AL', Alaska: 'AK', Arizona: 'AZ', Arkansas: 'AR', California: 'CA', Colorado: 'CO', Connecticut: 'CT', Delaware: 'DE',
  Florida: 'FL', Georgia: 'GA', Hawaii: 'HI', Idaho: 'ID', Illinois: 'IL', Indiana: 'IN', Iowa: 'IA', Kansas: 'KS', Kentucky: 'KY',
  Louisiana: 'LA', Maine: 'ME', Maryland: 'MD', Massachusetts: 'MA', Michigan: 'MI', Minnesota: 'MN', Mississippi: 'MS', Missouri: 'MO',
  Montana: 'MT', Nebraska: 'NE', Nevada: 'NV', 'New Hampshire': 'NH', 'New Jersey': 'NJ', 'New Mexico': 'NM', 'New York': 'NY',
  'North Carolina': 'NC', 'North Dakota': 'ND', Ohio: 'OH', Oklahoma: 'OK', Oregon: 'OR', Pennsylvania: 'PA', 'Rhode Island': 'RI',
  'South Carolina': 'SC', 'South Dakota': 'SD', Tennessee: 'TN', Texas: 'TX', Utah: 'UT', Vermont: 'VT', Virginia: 'VA', Washington: 'WA',
  'West Virginia': 'WV', Wisconsin: 'WI', Wyoming: 'WY', 'District of Columbia': 'DC',
};

export function placeOf(entry) {
  const state = STATE_CODES[entry.state] ?? entry.state ?? '';
  const abroad = entry.country && !/^(usa|us|united states)$/i.test(entry.country) ? entry.country : '';
  return [entry.city, state, abroad].filter(Boolean).join(', ');
}

export const vendors = {
  id: 'vendors',
  section: 'vendors',
  singular: 'vendor',
  plural: 'vendors',
  title: 'Vendors',
  description: 'Shops, suppliers and service providers the team uses.',
  titleField: 'name',
  subtitleField: 'type',
  bodyField: 'about',
  bodyFallback: 'whatWeBuy',
  tagField: 'categories',
  linkField: 'website',
  logoField: 'logo',
  contact: { name: 'contactName', email: 'email', phone: 'phone' },
  place: placeOf,
  // still in business? (shown as a warning badge when it isn't plainly yes)
  standing: { key: 'businessStatus', note: 'statusNote', fine: 'In business' },
  // clicking a vendor opens a read-only page for it (Edit from there)
  viewer: true,
  // pasting an address, website or email signature fills in the new vendor (main: lookup.js)
  quickFill: true,
  favorites: true,
  views: ['directory', 'cards', 'table'],
  defaultView: 'directory',
  defaultSort: { key: 'name', dir: 'asc' },
  // The directory view: what they do down the side, one line per vendor.
  directory: { groupKey: 'categories', label: 'What they do' },
  // Quick filters above the list (cards and table): the most used categories.
  quick: { key: 'categories', top: 12, label: 'Popular categories' },
  // Table-only columns worked out from other fields.
  computed: [
    { key: 'place', label: 'Where', table: 'minmax(130px, 0.9fr)', after: 'categories', get: placeOf },
  ],
  searchPlaceholder: 'Search: “anodizing”, “glass VA”, a name or a city',
  emptyText: 'Add the places you buy from so the next person knows where to get it.',
  fields: [
    { key: 'name', label: 'Vendor', type: 'text', required: true, table: 'minmax(200px, 1.5fr)', placeholder: 'e.g. McMaster-Carr', aliases: ['vendor', 'company', 'supplier', 'vendor name'] },
    {
      key: 'type', label: 'Type', type: 'select', filter: true, table: '124px', allowCustom: false, half: true,
      options: ['Vendor', 'Service provider', 'Both'],
      hint: '',
      aliases: ['type', 'type (service provider, vendor, both)', 'vendor type'],
    },
    {
      key: 'status', label: 'How we use them', type: 'select', filter: true, table: '150px', hideEmpty: true, allowCustom: false, half: true,
      options: ['Preferred', 'Used, not recently', 'Not confirmed'],
      tones: { Preferred: 'success', 'Used, not recently': 'info', 'Not confirmed': 'neutral' },
      hint: '',
      aliases: ['status', 'usage'],
    },
    {
      key: 'categories', label: 'What they do', type: 'tags', filter: true, table: 'minmax(190px, 1.4fr)',
      options: ['Machining', '5-axis machining', 'Wire EDM', 'Sheet metal', 'Waterjet', 'Laser cutting & marking', 'Microfabrication',
        'Anodizing & finishing', 'Metal stock', 'Plastics', 'Glass', 'Ceramics', 'Optics & optomechanics', 'Fasteners & hardware',
        'Springs', 'Gears & drive parts', 'Positioning stages', 'Rapid prototyping', 'Casting', 'Engraving & nameplates',
        'Cage parts', 'Headbars', 'Modification & assembly', 'Large parts', 'Industrial supply', 'Chemicals & lab supplies', 'Electronics', '3D printing',
        'Welding', 'Grinding', 'Tubing', 'Vacuum', 'Gaskets & seals', 'Enclosures'],
      placeholder: 'Add a category and press Enter',
      aliases: ['categories', 'categories (short version)', 'category', 'tags'],
    },
    { key: 'about', label: 'About them', type: 'longtext', placeholder: 'What the company makes or does: processes, materials, what they’re good at…', aliases: ['about', 'description', 'capabilities', 'services'] },
    {
      key: 'businessStatus', label: 'Still in business?', type: 'select', filter: true, allowCustom: false, half: true,
      options: ['In business', 'Closed', 'Acquired', 'Not sure', 'Be careful'],
      tones: { 'In business': 'success', Closed: 'danger', Acquired: 'info', 'Not sure': 'neutral', 'Be careful': 'warning' },
      hint: '',
      aliases: ['business status', 'in business', 'still in business'],
    },
    { key: 'statusNote', label: 'Note on that', type: 'text', half: true, placeholder: 'e.g. Bought by Acme in 2022', aliases: ['status note'] },
    { key: 'whatWeBuy', label: 'What we get there', type: 'longtext', placeholder: 'Shoulder screws, aluminum extrusion, anodized headbars…', aliases: ['products', 'items', 'what', 'used for', 'what we buy'] },
    { key: 'website', label: 'Website', type: 'url', placeholder: 'https://…', aliases: ['url', 'link', 'site', 'web', 'website'] },
    { key: 'logo', label: 'Logo', type: 'logo', hint: 'Paste an image link to use another.', aliases: ['logo'] },
    { key: 'contactName', label: 'Contact', section: 'Contact and address', type: 'text', placeholder: 'Rep name', half: true, aliases: ['vendor contact', 'contact', 'rep', 'contact name'] },
    { key: 'phone', label: 'Phone', type: 'phone', half: true, aliases: ['phone', 'phone num', 'phone number', 'tel'] },
    { key: 'email', label: 'Email', type: 'email', placeholder: 'name@company.com', aliases: ['vendor contact email', 'email', 'e-mail', 'contact email'] },
    { key: 'street', label: 'Street address', type: 'text', aliases: ['street address', 'street', 'address'] },
    { key: 'city', label: 'City', type: 'text', half: true, aliases: ['city', 'town'] },
    { key: 'state', label: 'State', type: 'select', filter: true, allowCustom: true, half: true, options: Object.keys(STATE_CODES), aliases: ['state', 'state/province', 'province'] },
    { key: 'zip', label: 'ZIP', type: 'text', half: true, aliases: ['zip', 'zip code', 'postal code'] },
    { key: 'country', label: 'Country', type: 'text', half: true, aliases: ['country'] },
    { key: 'rating', label: 'Team rating', section: 'Team notes', type: 'rating', aliases: ['stars', 'score', 'rating'] },
    { key: 'leadTime', label: 'Typical lead time', type: 'text', placeholder: 'Next day, 2 weeks…', half: true, aliases: ['lead time', 'shipping'] },
    { key: 'ordering', label: 'How to order', type: 'longtext', placeholder: 'Account, P-card, quote needed, who places the order…', aliases: ['ordering', 'account', 'how to order', 'purchasing'] },
    { key: 'notes', label: 'Notes', type: 'longtext', aliases: ['comments', 'comment', 'note', 'notes'] },
    { key: 'source', label: 'Source', type: 'text', placeholder: 'Where this entry came from', half: true, aliases: ['source', 'reference'] },
    { key: 'oldCategories', label: 'Old category numbers', type: 'text', half: true, hint: '', aliases: ['categories (old)', 'old categories'] },
    { key: 'checked', label: 'Last checked', type: 'longtext', hint: '', aliases: ['checked', 'last checked'] },
  ],
};

// Approved Materials are approved per animal species, age and use (core/vivarium.js). The emoji of the
// animal types and uses come from their lists (Materials fills these in as they load); these are the
// starting ones.
export const ANIMAL_EMOJI = Object.fromEntries(DEFAULT_TYPES.map((t) => [t.name, t.emoji]));
export const USE_EMOJI = Object.fromEntries(DEFAULT_USES.map((u) => [u.name, u.emoji]));

export const materials = {
  id: 'materials',
  section: 'materials',
  singular: 'material',
  plural: 'materials',
  title: 'Approved Materials',
  description: 'Materials the vivarium has approved, for which animals, at which ages and for what.',
  titleField: 'name',
  subtitleField: 'form',
  bodyField: 'conditions',
  bodyFallback: 'notes',
  tagField: 'animalTypes',
  linkField: 'link',
  favorites: false,
  views: ['table', 'cards'],
  defaultView: 'table',
  defaultSort: { key: 'name', dir: 'asc' },
  // (no quick tiles: the Approved for, Species, Use and Status filters do that)
  searchPlaceholder: 'Is it approved? Try “PETG”, “resin”, “zebrafish” or “implant”',
  emptyText: 'Add the materials the vivarium has approved, for which animals and uses, and any conditions.',
  // (no notice banner above the list)
  fields: [
    { key: 'name', label: 'Material', type: 'text', required: true, table: 'minmax(220px, 1.6fr)', placeholder: 'e.g. Stratasys VeroUltraClear', aliases: ['material', 'material name', 'product'] },
    // worked out from the approvals (core/vivarium.js derived), never typed in
    {
      key: 'animalTypes', label: 'Approved for', type: 'tags', filter: true, table: 'minmax(200px, 1.2fr)', emoji: ANIMAL_EMOJI, editor: false,
      options: Object.keys(ANIMAL_EMOJI),
      aliases: ['approved for', 'animal', 'animals', 'animal type', 'animal types'],
    },
    { key: 'species', label: 'Species', type: 'tags', filter: true, editor: false, aliases: ['species', 'animal species'] },
    {
      key: 'uses', label: 'Use', type: 'tags', filter: true, table: 'minmax(200px, 1.2fr)', emoji: USE_EMOJI, editor: false,
      options: Object.keys(USE_EMOJI),
      aliases: ['use', 'uses', 'usage'],
    },
    {
      key: 'status', label: 'Status', type: 'select', filter: true, allowCustom: false,
      hint: 'The material as a whole. Approvals for each animal are set in the list: click the material, then Edit.',
      options: ['Approved', 'Approved with conditions', 'Under review', 'Generally not allowed', 'Not approved'],
      tones: { Approved: 'success', 'Approved with conditions': 'warning', 'Under review': 'info', 'Generally not allowed': 'danger', 'Not approved': 'danger' },
      aliases: ['approval', 'approval status', 'approved', 'status'],
    },
    {
      key: 'form', label: 'Type', type: 'select', filter: true, table: 'minmax(150px, 0.9fr)', allowCustom: true, half: true,
      options: ['Metal', 'Plastic', '3D printing resin', '3D printing filament', 'Rubber / silicone', 'Adhesive / sealant', 'Film / mesh / line', 'Glass', 'Hardware', 'Natural', 'Design rule'],
      aliases: ['form', 'type', 'category', 'process'],
    },
    { key: 'manufacturer', label: 'Manufacturer', type: 'text', table: 'minmax(120px, 0.8fr)', half: true, aliases: ['brand', 'maker', 'vendor', 'supplier', 'manufacturer'] },
    { key: 'conditions', label: 'Conditions / restrictions', type: 'longtext', placeholder: 'e.g. Post-cured 30 min, washed in IPA, no food contact…', aliases: ['conditions', 'restrictions', 'requirements'] },
    { key: 'partNumber', label: 'Product / part #', section: 'Details', type: 'text', half: true, aliases: ['part number', 'part', 'pn', 'sku', 'catalog number', 'cat #'] },
    {
      key: 'sterilization', label: 'Cleaning / sterilization', type: 'tags', half: true,
      options: ['Autoclave', 'Rack wash', 'Ethanol', 'UV', 'Ethylene oxide', 'Gas plasma', 'Chemical disinfectant'],
      aliases: ['sterilization', 'cleaning', 'sterilize', 'disinfection'],
    },
    { key: 'approvedBy', label: 'Approved by', type: 'text', half: true, aliases: ['approver', 'approved by', 'vet', 'iacuc'] },
    { key: 'approvalDate', label: 'Approval date', type: 'date', half: true, aliases: ['date', 'approval date', 'approved on'] },
    { key: 'source', label: 'Source', type: 'text', placeholder: 'e.g. email from the vivarium, 3/2026', aliases: ['source', 'reference'] },
    { key: 'link', label: 'Datasheet / SDS link', type: 'url', placeholder: 'https://…', aliases: ['link', 'url', 'sds', 'datasheet', 'msds'] },
    { key: 'notes', label: 'Notes', type: 'longtext', aliases: ['comments', 'comment', 'note', 'notes'] },
  ],
};

// The team's set filaments for the slicer: a Bambu preset plus the team's tested changes.
// The base is a preset family ("Bambu PLA Basic"); the slicer picks the version for each printer.
export const filaments = {
  id: 'filaments',
  section: 'print',
  singular: 'filament',
  plural: 'filaments',
  title: 'Team Filaments',
  description: 'The team’s filaments, with tested settings.',
  titleField: 'name',
  subtitleField: 'base',
  bodyField: 'notes',
  tagField: 'printers',
  // where to buy more: a "Buy more" button on its card (3D Print fills in Bambu Lab's store page when it's
  // empty: slicer/filament-names.js buyLink)
  linkField: 'buyUrl',
  linkLabel: 'Buy more',
  linkIcon: 'cart',
  linkInSub: false,
  favorites: false,
  views: ['cards', 'table'],
  defaultView: 'cards',
  defaultSort: { key: 'name', dir: 'asc' },
  searchPlaceholder: 'Search filaments, brands, types…',
  emptyText: 'Add the filaments the team uses, or import the ones already set up in Bambu Studio.',
  // the editor's Slicer settings (slicer/filament-settings-editor.js): every Bambu filament setting, and a
  // support material's support settings; kept with the entry (overrides, supportSettings), not as columns
  editorExtra: 'filamentSettings',
  fields: [
    { key: 'name', label: 'Filament', type: 'text', required: true, table: 'minmax(170px, 1.3fr)', placeholder: 'e.g. PLA Basic - Bambu Labs', hint: 'Named “<material> - <brand>”, like the rest of the list. A new one fills it in from the preset and brand.', aliases: ['filament', 'name'] },
    { key: 'color', label: 'Color', type: 'color', table: '90px', half: true, aliases: ['colour', 'hex'] },
    { key: 'type', label: 'Material', type: 'select', filter: true, table: '100px', half: true, allowCustom: true, options: ['PLA', 'PETG', 'ABS', 'ASA', 'TPU', 'PA', 'PC', 'PET', 'PVA', 'HIPS', 'Support'], aliases: ['material', 'type'] },
    { key: 'base', label: 'Based on (Bambu preset)', type: 'select', required: true, allowCustom: true, table: 'minmax(160px, 1.2fr)', options: ['Bambu PLA Basic', 'Bambu PLA Matte', 'Bambu PETG HF', 'Bambu PETG Basic', 'Bambu ABS', 'Bambu ASA', 'Bambu TPU 95A', 'Bambu PA6-CF', 'Generic PLA', 'Generic PETG'], hint: '', aliases: ['base', 'preset', 'inherits'] },
    { key: 'brand', label: 'Brand', type: 'text', half: true, aliases: ['vendor', 'brand', 'manufacturer'] },
    { key: 'printers', label: 'Use on', type: 'tags', filter: true, table: 'minmax(110px, 0.8fr)', half: true, options: ['X1E', 'H2D', 'X1C'], aliases: ['printers', 'printer'] },
    { key: 'buyUrl', label: 'Where to buy more', type: 'url', placeholder: 'https://… (empty: Bambu Lab’s store)', hint: 'Buy more on its card and at the top here. Empty: a Bambu filament’s page in Bambu Lab’s store.', aliases: ['buy', 'buy link', 'store', 'shop', 'purchase link', 'where to buy'] },
    // quick columns for the Excel copy and CSV: the editor sets them from its Slicer settings (editor: false)
    { key: 'nozzleTemp', label: 'Nozzle °C', type: 'text', half: true, editor: false, placeholder: 'preset', aliases: ['nozzle temp', 'nozzle temperature'] },
    { key: 'bedTemp', label: 'Bed °C', type: 'text', half: true, editor: false, placeholder: 'preset', aliases: ['bed temp', 'bed temperature'] },
    { key: 'flowRatio', label: 'Flow ratio', type: 'text', half: true, editor: false, placeholder: 'e.g. 0.98', aliases: ['flow', 'flow ratio'] },
    { key: 'maxFlow', label: 'Max volumetric speed (mm³/s)', type: 'text', half: true, editor: false, placeholder: 'preset', aliases: ['max volumetric speed', 'max flow'] },
    { key: 'notes', label: 'Notes', type: 'longtext', placeholder: 'Dry before use, which spools, what it is good for…', aliases: ['notes', 'comments'] },
  ],
};

// The team's printers, for sending jobs and reading their AMS. LAN access codes are never kept here or on any
// PC: jET Shop on jetliquid holds them and talks to the printers (main: bambu/shop-printers.js).
export const printers = {
  id: 'printers',
  section: 'print',
  singular: 'printer',
  plural: 'printers',
  title: 'Printers',
  description: 'The team’s printers on the network: Bambu (FDM) and Elegoo (resin).',
  titleField: 'name',
  subtitleField: 'model',
  bodyField: 'location',
  tagField: null,
  favorites: false,
  views: ['cards', 'table'],
  defaultView: 'cards',
  defaultSort: { key: 'name', dir: 'asc' },
  searchPlaceholder: 'Search printers…',
  emptyText: 'Add the team’s Bambu printers so jobs can be sent to them and their AMS read.',
  fields: [
    { key: 'name', label: 'Name', type: 'text', required: true, table: 'minmax(150px, 1fr)', placeholder: 'e.g. H2D by the window' },
    { key: 'model', label: 'Model', type: 'select', filter: true, table: 'minmax(150px, 1fr)', allowCustom: false, options: ['Bambu Lab X1 Carbon', 'Bambu Lab H2D', 'Bambu Lab H2D Pro', 'Bambu Lab X1E', 'Bambu Lab P1S', 'Bambu Lab A1', 'Elegoo Jupiter', 'Elegoo Mars 5 Ultra'], required: true },
    // clearable: false: a click on the picked size keeps it (empty would mean 0.4 mm)
    { key: 'nozzle', label: 'Nozzle (mm)', type: 'select', table: '100px', half: true, allowCustom: false, clearable: false, options: ['0.4', '0.2', '0.6', '0.8'] },
    { key: 'location', label: 'Where it is', type: 'text', half: true },
    { key: 'ip', label: 'IP address', type: 'text', table: '130px', half: true, placeholder: '10.0.0.42', hint: 'Printer: Settings > Network' },
    { key: 'serial', label: 'Serial number', type: 'text', half: true, placeholder: '01P00A…', hint: 'Printer: Settings > Device' },
    { key: 'notes', label: 'Notes', type: 'longtext' },
  ],
};

// The team's approved resins for the resin slicer (3D Print → Resin): one printer's settings per
// entry, the way the team has tested them. "Approved" ones can be picked when slicing, and so can
// "Testing" ones, with a warning that they aren't approved yet; "Retired" ones can't.
// Numbers are kept as typed (text); slicer/resin-printers.js reads them.
const num = (key, label, placeholder, extra = {}) => ({ key, label, type: 'text', half: true, placeholder, ...extra });
export const resins = {
  id: 'resins',
  section: 'print',
  singular: 'resin',
  plural: 'resins',
  title: 'Team Resins',
  description: 'The team’s resins for the Jupiter and Mars 5 Ultra, with tested exposure settings, kept on jetliquid.',
  titleField: 'name',
  subtitleField: 'printer',
  bodyField: 'notes',
  tagField: null,
  favorites: false,
  standing: { key: 'status', fine: 'Approved' },
  views: ['cards', 'table'],
  defaultView: 'cards',
  defaultSort: { key: 'name', dir: 'asc' },
  searchPlaceholder: 'Search resins, brands, printers…',
  emptyText: 'Add the resins the team prints with, and the settings that worked for them.',
  fields: [
    { key: 'name', label: 'Resin', type: 'text', required: true, table: 'minmax(160px, 1.3fr)', placeholder: 'e.g. Resione K+', aliases: ['resin', 'name'] },
    { key: 'printer', label: 'Printer', type: 'select', required: true, filter: true, table: 'minmax(130px, 1fr)', half: true, allowCustom: false, options: ['Elegoo Jupiter', 'Elegoo Mars 5 Ultra'], hint: '' },
    {
      key: 'status', label: 'Status', type: 'select', required: true, filter: true, table: '120px', half: true, allowCustom: false,
      options: ['Approved', 'Testing', 'Retired'],
      tones: { Approved: 'success', Testing: 'warning', Retired: 'neutral' },
      hint: '',
    },
    { key: 'brand', label: 'Brand', type: 'text', half: true, aliases: ['brand', 'manufacturer', 'vendor'] },
    { key: 'type', label: 'Kind', type: 'select', half: true, filter: true, allowCustom: true, table: '110px', options: ['Standard', 'ABS-like', 'Tough', 'Flexible', 'High temp', 'Water washable', 'Clear', 'Castable', 'Dental / bio'] },
    { key: 'color', label: 'Color', type: 'color', half: true },
    num('pricePerLiter', 'Price per liter ($)', 'e.g. 45'),
    num('layerHeight', 'Layer height (mm)', '0.05', { section: 'Exposure', required: true, table: '90px' }),
    num('exposure', 'Exposure (s)', 'e.g. 2.5', { required: true, table: '90px' }),
    num('bottomExposure', 'Bottom exposure (s)', 'e.g. 35', { required: true }),
    num('bottomLayers', 'Bottom layers', 'e.g. 6', { required: true }),
    num('transitionLayers', 'Transition layers', 'printer default'),
    num('waitAfterRetract', 'Wait before exposure (s)', 'printer default', { hint: 'Light-off delay: lets the resin settle.' }),
    num('lightPwm', 'Light power (0–255)', '255'),
    num('bottomLightPwm', 'Bottom light power (0–255)', '255'),
    num('liftDistance', 'Lift distance (mm)', 'printer default', { section: 'Motion', hint: 'Required for the Mars 5 Ultra.' }),
    num('liftSpeed', 'Lift speed (mm/min)', 'printer default'),
    num('retractDistance', 'Retract distance (mm)', 'same as lift'),
    num('retractSpeed', 'Retract speed (mm/min)', 'printer default'),
    num('bottomLiftDistance', 'Bottom lift distance (mm)', 'same as lift'),
    num('bottomLiftSpeed', 'Bottom lift speed (mm/min)', 'same as lift'),
    num('restBeforeLift', 'Rest before lift (s)', '0'),
    num('restAfterLift', 'Rest after lift (s)', '0'),
    num('resinDensity', 'Density (g/ml)', '1.1', { section: 'Notes' }),
    { key: 'testedBy', label: 'Tested by', type: 'text', half: true, placeholder: 'Who printed with these settings' },
    { key: 'source', label: 'Where the settings came from', type: 'text', placeholder: 'e.g. Resione’s settings table, our test print 11/2026' },
    { key: 'notes', label: 'Notes', type: 'longtext', placeholder: 'What it’s good for, washing and curing, what to watch out for…' },
  ],
};

// The team's support profiles for the resin slicer (3D Print → Resin → Supports), kept on jetliquid with the
// resins (main: resin/team-profiles.js). Light, Normal and Heavy are the starting ones
// (slicer/resin-printers.js SUPPORT_PRESETS). Values are typed as text; resin-printers.js supportSettings
// turns them into the engine's numbers, and anything not here is kept as it was.
const yesNo = (key, label, extra = {}) => ({ key, label, type: 'select', half: true, allowCustom: false, options: ['Yes', 'No'], ...extra });
export const resinSupports = {
  id: 'resin-supports',
  section: 'print',
  // a picture of what each setting changes, beside the field while it's pointed at (record-editor.js)
  pictures: SUPPORT_PICTURES,
  singular: 'support profile',
  plural: 'support profiles',
  title: 'Team Support Profiles',
  description: 'How the resin slicer supports parts: the team’s approved profiles, and the ones being tested.',
  titleField: 'name',
  subtitleField: 'hint',
  bodyField: 'notes',
  tagField: null,
  favorites: false,
  standing: { key: 'status', fine: 'Approved' },
  views: ['cards', 'table'],
  defaultView: 'cards',
  defaultSort: { key: 'name', dir: 'asc' },
  searchPlaceholder: 'Search support profiles…',
  emptyText: 'The team’s support profiles show here once jetliquid answers.',
  fields: [
    { key: 'name', label: 'Profile', type: 'text', required: true, table: 'minmax(140px, 1fr)', placeholder: 'e.g. Normal, fine detail' },
    {
      key: 'status', label: 'Status', type: 'select', required: true, filter: true, table: '120px', half: true, allowCustom: false,
      options: ['Approved', 'Testing', 'Retired'],
      tones: { Approved: 'success', Testing: 'warning', Retired: 'neutral' },
      hint: 'Approved: everyone gets it. Only staff, devs and admins approve.',
    },
    { key: 'bedInterface', label: 'Stands on', type: 'select', half: true, allowCustom: false, options: ['skate', 'raft', 'feet'], hint: 'What it starts with; each person can change it.' },
    { key: 'hint', label: 'What it’s for', type: 'text', table: 'minmax(200px, 2fr)', placeholder: 'e.g. Most parts: tree supports about 4 mm apart' },
    num('modelLift', 'Raise parts by (mm)', '5', { section: 'Supports' }),
    num('minDensity', 'Fewest supports (per cm²)', '6', { table: '90px', hint: 'On small areas. 6 per cm² is about 4 mm apart.' }),
    num('maxDensity', 'Most supports (per cm²)', '24', { hint: 'On big flat areas, where the peel pulls hardest. 24 per cm² is about 2 mm apart.' }),
    yesNo('peelDensityEnabled', 'Denser on big flat areas', { hint: 'Peel density: from the fewest toward the most as an area gets bigger.' }),
    num('overhangAngle', 'Overhang angle (°)', '45'),
    num('maxSupportAngle', 'Steepest lean (°)', '35'),
    num('postDiameter', 'Post diameter (mm)', '0.56', { table: '90px' }),
    num('tipDiameter', 'Tip diameter (mm)', '0.36'),
    num('tipLength', 'Tip length (mm)', '0.8'),
    num('tipSphereDiameter', 'Tip ball diameter (mm)', '0.45', { hint: 'The ball where the tip meets the part; its own size, apart from the tip’s.' }),
    num('tipSphereDepth', 'Tip ball depth (mm)', '0', { hint: '0: its centre on the part’s surface. Positive: into the part. Negative: out of it.' }),
    num('footDiameter', 'Foot diameter (mm)', '1.6'),
    num('baseTaper', 'Thicker toward the plate (×)', '1.6'),
    num('maxBaseReach', 'Furthest reach (mm)', '15'),
    yesNo('treeSupportsEnabled', 'Tree supports', { section: 'Trees and braces' }),
    yesNo('primarySupportsEnabled', 'Extra posts on big areas'),
    yesNo('braceEnabled', 'Braces'),
    num('braceDiameter', 'Brace diameter (mm)', '0.36'),
    num('braceInterval', 'Brace every (layers)', '10'),
    num('bedInterfaceThickness', 'Base thickness (mm)', '0.35', { section: 'Base' }),
    num('raftOffset', 'Base reaches past posts (mm)', '0.6'),
    num('skateRimHeight', 'Skate rim height (mm)', '1.5'),
    num('skateRimWidth', 'Skate rim width (mm)', '1'),
    num('raftChamferAngle', 'Skate edge angle (°)', '60'),
    yesNo('skateLabel', 'Part name on the skate'),
    num('skateLabelDepth', 'Name raised by (mm)', '0.3'),
    { key: 'testedBy', label: 'Tested by', type: 'text', half: true, placeholder: 'Who printed with these supports', section: 'Notes' },
    { key: 'notes', label: 'Notes', type: 'longtext', placeholder: 'What it’s good for, what to watch out for…' },
  ],
};

// This PC's own copies (not the team's): the same fields, without a status.
const localOf = (schema, title, noun) => ({
  ...schema,
  id: `${schema.id}-local`,
  title,
  singular: noun,
  standing: null,
  description: 'Your own copies, on this PC only. Propose one to the team to have it tested and approved.',
  emptyText: 'Copy a team profile to this PC to change it for yourself.',
  fields: schema.fields.map((f) => (f.key === 'status' ? { ...f, editor: false, required: false } : f)),
});
export const localResins = localOf(resins, 'Resins on this PC', 'copy of a resin');
export const localResinSupports = localOf(resinSupports, 'Support profiles on this PC', 'copy of a support profile');

// (this PC's own copies aren't the team's lists: they're left out, so they never show as team activity)
export const SCHEMAS = { vendors, materials, filaments, printers, resins, 'resin-supports': resinSupports };

export function fieldOf(schema, key) {
  return schema.fields.find((f) => f.key === key);
}

// Searchable text of an entry, for matching and suggestions.
export function textOf(schema, entry) {
  return schema.fields
    .map((f) => (Array.isArray(entry[f.key]) ? entry[f.key].join(' ') : entry[f.key] ?? ''))
    .join(' • ')
    .toLowerCase();
}

// Relevance of an entry for a free-text query (0 = no match). Every word must match
// somewhere; the title, tags and "what we get there" count most.
export function score(schema, entry, query) {
  const words = String(query ?? '').toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (!words.length) return 1;
  const weights = { [schema.titleField]: 6, [schema.tagField]: 4, [schema.bodyField]: 3, [schema.subtitleField]: 2 };
  if (schema.bodyFallback) weights[schema.bodyFallback] = 3;
  let total = 0;
  for (const word of words) {
    let best = 0;
    for (const f of schema.fields) {
      const raw = entry[f.key];
      const value = (Array.isArray(raw) ? raw.join(' ') : String(raw ?? '')).toLowerCase();
      if (!value.includes(word)) continue;
      const w = weights[f.key] ?? 1;
      const boundary = new RegExp(`(^|[^a-z0-9])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(value) ? 1.5 : 1;
      best = Math.max(best, w * boundary);
    }
    if (!best) return 0;
    total += best;
  }
  return total;
}

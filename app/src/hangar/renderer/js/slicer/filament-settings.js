// A team filament's slicer settings, laid out like Bambu Studio's filament settings (Filament,
// Cooling, Setting overrides, Multimaterial, G-code), plus the support settings a support material
// brings with it. Kept apart from the screen (slicer/filament-settings-editor.js) so it's tested in
// Node (tests/slicer.test.js).
//
// A team filament keeps its settings as OrcaSlicer keys in entry.overrides ({ key: ['value'] }, the
// shape filament presets use); a key that isn't there comes from the Bambu preset it's based on.
// One value is used for every nozzle type (the H2D's presets keep one per nozzle type: Standard,
// High Flow); ezFDM's slicer (its src/slicer/orca.js buildFilament) fills them all.
// A support material also keeps entry.supportSettings: process settings applied when it prints the
// supports (material-rules.js supportMaterialOverrides).
import { teamOverrides } from './filaments.js';

// kinds: num (a number, with unit), pct (a number shown with %, kept as "50%"), bool ('1' / '0'),
// select (options: [value, label]), gcode (a G-code block).
// pair: two values on one row (initial layer / other layers, min / max).
const pair = (label, keys, unit, extra = {}) => ({ label, pair: keys, unit, kind: 'num', ...extra });
const PLATE_HEADS = ['Initial layer', 'Other layers'];

export const FILAMENT_TABS = [
  {
    id: 'filament',
    label: 'Filament',
    groups: [
      {
        label: 'Basic information',
        settings: [
          { key: 'filament_flow_ratio', label: 'Flow ratio', kind: 'num', step: 0.01 },
          { key: 'filament_density', label: 'Density', unit: 'g/cm³', kind: 'num', step: 0.01 },
          { key: 'filament_shrink', label: 'Shrinkage (XY)', unit: '%', kind: 'pct', step: 0.1, hint: 'Under 100% when the part shrinks as it cools; the slicer scales the part up to make up for it.' },
          { key: 'filament_diameter', label: 'Diameter', unit: 'mm', kind: 'num', step: 0.01 },
          { key: 'filament_cost', label: 'Price', unit: '$/kg', kind: 'num', step: 0.01 },
          { key: 'temperature_vitrification', label: 'Softening temperature', unit: '°C', kind: 'num' },
          { key: 'required_nozzle_HRC', label: 'Required nozzle HRC', kind: 'num' },
          { key: 'filament_soluble', label: 'Soluble material', kind: 'bool' },
          { key: 'filament_is_support', label: 'Support material', kind: 'bool' },
        ],
      },
      // Not offered: pressure advance (enable_pressure_advance, pressure_advance), activate_chamber_temp_control
      // and enable_overhang_bridge_fan. Bambu's presets don't have them, and a test slice showed a key one
      // filament sets but the others' presets lack is used for every filament on the plate (one filament's
      // pressure advance printed the support material too).
      {
        label: 'Print chamber temperature',
        settings: [
          { key: 'chamber_temperature', label: 'Chamber temperature', unit: '°C', kind: 'num' },
        ],
      },
      {
        label: 'Print temperature',
        heads: PLATE_HEADS,
        settings: [
          pair('Nozzle', ['nozzle_temperature_initial_layer', 'nozzle_temperature'], '°C'),
        ],
      },
      {
        label: 'Recommended nozzle temperature',
        heads: ['Min', 'Max'],
        settings: [
          pair('Range', ['nozzle_temperature_range_low', 'nozzle_temperature_range_high'], '°C'),
        ],
      },
      {
        label: 'Bed temperature',
        heads: PLATE_HEADS,
        note: '0 means the filament can’t be printed on that plate.',
        settings: [
          pair('Cool Plate (SuperTack)', ['supertack_plate_temp_initial_layer', 'supertack_plate_temp'], '°C'),
          pair('Cool Plate', ['cool_plate_temp_initial_layer', 'cool_plate_temp'], '°C'),
          pair('Engineering Plate', ['eng_plate_temp_initial_layer', 'eng_plate_temp'], '°C'),
          pair('Smooth PEI / High Temp Plate', ['hot_plate_temp_initial_layer', 'hot_plate_temp'], '°C'),
          pair('Textured PEI Plate', ['textured_plate_temp_initial_layer', 'textured_plate_temp'], '°C'),
        ],
      },
      {
        label: 'Volumetric speed limitation',
        settings: [
          { key: 'filament_max_volumetric_speed', label: 'Max volumetric speed', unit: 'mm³/s', kind: 'num', step: 0.5 },
          { key: 'filament_adaptive_volumetric_speed', label: 'Adaptive volumetric speed', kind: 'bool' },
        ],
      },
    ],
  },
  {
    id: 'cooling',
    label: 'Cooling',
    groups: [
      {
        label: 'Cooling for specific layers',
        settings: [
          { key: 'close_fan_the_first_x_layers', label: 'No cooling for the first', unit: 'layers', kind: 'num' },
          { key: 'full_fan_speed_layer', label: 'Full fan speed at layer', kind: 'num' },
        ],
      },
      {
        label: 'Part cooling fan',
        settings: [
          { key: 'fan_min_speed', label: 'Min fan speed', unit: '%', kind: 'num' },
          { key: 'fan_cooling_layer_time', label: 'Min fan speed below a layer time of', unit: 's', kind: 'num' },
          { key: 'fan_max_speed', label: 'Max fan speed', unit: '%', kind: 'num' },
          { key: 'slow_down_layer_time', label: 'Max fan speed below a layer time of', unit: 's', kind: 'num' },
          { key: 'reduce_fan_stop_start_freq', label: 'Keep the fan always on', kind: 'bool' },
          { key: 'slow_down_for_layer_cooling', label: 'Slow down for better layer cooling', kind: 'bool' },
          { key: 'slow_down_min_speed', label: 'Min print speed', unit: 'mm/s', kind: 'num' },
          {
            key: 'overhang_fan_threshold', label: 'Cooling overhang threshold', kind: 'select',
            options: [['0%', '0%'], ['10%', '10%'], ['25%', '25%'], ['50%', '50%'], ['75%', '75%'], ['95%', '95%']],
          },
          { key: 'overhang_fan_speed', label: 'Fan speed for overhangs', unit: '%', kind: 'num' },
          // OrcaSlicer's own setting (Bambu Studio has none): the fan while this filament prints the support's
          // contact layers. A support material sets it higher than usual, so the part comes off more easily.
          { key: 'support_material_interface_fan_speed', label: 'Fan speed for support contact layers', unit: '%', kind: 'num', unset: '-1', hint: 'While this filament prints the support layers that touch the part. Higher than usual cools them before the part lands on them, so supports come off more easily. -1 = the usual fan.' },
        ],
      },
      {
        label: 'Auxiliary part cooling fan',
        settings: [
          { key: 'additional_cooling_fan_speed', label: 'Fan speed', unit: '%', kind: 'num' },
          { key: 'close_additional_fan_first_x_layers', label: 'Off for the first', unit: 'layers', kind: 'num' },
        ],
      },
      {
        label: 'Exhaust fan',
        settings: [
          { key: 'activate_air_filtration', label: 'Air filtration (exhaust fan)', kind: 'bool' },
          { key: 'during_print_exhaust_fan_speed', label: 'During the print', unit: '%', kind: 'num' },
          { key: 'complete_print_exhaust_fan_speed', label: 'After the print', unit: '%', kind: 'num' },
        ],
      },
    ],
  },
  {
    id: 'overrides',
    label: 'Setting overrides',
    note: 'Empty boxes use the printer’s own value.',
    groups: [
      {
        label: 'Retraction',
        settings: [
          { key: 'filament_retraction_length', label: 'Length', unit: 'mm', kind: 'num', step: 0.05 },
          { key: 'filament_z_hop', label: 'Z hop', unit: 'mm', kind: 'num', step: 0.05 },
          {
            key: 'filament_z_hop_types', label: 'Z hop type', kind: 'select',
            options: [['Auto Lift', 'Auto'], ['Normal Lift', 'Normal'], ['Slope Lift', 'Slope'], ['Spiral Lift', 'Spiral']],
          },
          { key: 'filament_retraction_speed', label: 'Retraction speed', unit: 'mm/s', kind: 'num' },
          { key: 'filament_deretraction_speed', label: 'Deretraction speed', unit: 'mm/s', kind: 'num' },
          { key: 'filament_retract_restart_extra', label: 'Extra length on restart', unit: 'mm', kind: 'num', step: 0.05 },
          { key: 'filament_retraction_minimum_travel', label: 'Travel distance threshold', unit: 'mm', kind: 'num' },
          { key: 'filament_retract_when_changing_layer', label: 'Retract on layer change', kind: 'bool' },
          { key: 'filament_wipe', label: 'Wipe while retracting', kind: 'bool' },
          { key: 'filament_wipe_distance', label: 'Wipe distance', unit: 'mm', kind: 'num' },
          { key: 'filament_retract_before_wipe', label: 'Retract amount before wipe', unit: '%', kind: 'pct' },
          { key: 'filament_long_retractions_when_cut', label: 'Long retraction when cut', kind: 'bool' },
          { key: 'filament_retraction_distances_when_cut', label: 'Retraction distance when cut', unit: 'mm', kind: 'num' },
        ],
      },
    ],
  },
  {
    id: 'multi',
    label: 'Multimaterial',
    groups: [
      {
        label: 'Prime tower and filament changes',
        settings: [
          { key: 'filament_minimal_purge_on_wipe_tower', label: 'Minimal purge on the prime tower', unit: 'mm³', kind: 'num' },
          { key: 'filament_prime_volume', label: 'Prime volume', unit: 'mm³', kind: 'num' },
          { key: 'filament_flush_temp', label: 'Flush temperature', unit: '°C', kind: 'num', hint: '0: the slicer picks it.' },
          { key: 'filament_flush_volumetric_speed', label: 'Flush volumetric speed', unit: 'mm³/s', kind: 'num', hint: '0: the slicer picks it.' },
        ],
      },
    ],
  },
  {
    id: 'gcode',
    label: 'G-code',
    groups: [
      { label: 'Filament start G-code', settings: [{ key: 'filament_start_gcode', label: 'Start G-code', kind: 'gcode' }] },
      { label: 'Filament end G-code', settings: [{ key: 'filament_end_gcode', label: 'End G-code', kind: 'gcode' }] },
    ],
  },
];

// Every key the tabs above edit.
export const SETTING_KEYS = FILAMENT_TABS.flatMap((t) => t.groups.flatMap((g) => g.settings.flatMap((s) => s.pair ?? [s.key])));
const KNOWN = new Set(SETTING_KEYS);

// Keys that describe the preset, not how it prints: kept as they are, never listed as settings.
const META = new Set(['filament_type', 'filament_vendor', 'default_filament_colour', 'filament_colour', 'filament_settings_id', 'filament_id', 'filament_extruder_variant', 'compatible_printers', 'compatible_printers_condition', 'compatible_prints', 'compatible_prints_condition', 'inherits', 'name', 'from', 'version', 'setting_id', 'instantiation']);

const one = (v) => (Array.isArray(v) ? v[0] : v);
const clean = (v) => String(v ?? '').trim();

// What the boxes show for an entry: its value for each setting (the first one when it keeps one per
// nozzle type), the four quick fields (Nozzle °C, Bed °C, Flow ratio, Max volumetric speed) included
// the way the slicer uses them.
export function settingValues(entry) {
  const o = teamOverrides(entry ?? {});
  const out = {};
  for (const key of SETTING_KEYS) {
    const v = one(o[key]);
    if (v !== undefined && v !== null && clean(v) !== '' && clean(v) !== 'nil') out[key] = String(v);
  }
  return out;
}

// Settings kept per nozzle type that differ between them (shown so nobody loses them unknowingly).
export function perNozzleValues(entry) {
  const o = entry?.overrides ?? {};
  const out = {};
  for (const key of SETTING_KEYS) {
    const v = o[key];
    if (Array.isArray(v) && v.length > 1 && new Set(v.map(String)).size > 1) out[key] = v.map(String);
  }
  return out;
}

// Imported settings the tabs don't show (kept and sent as they are).
export function otherOverrides(entry) {
  return Object.fromEntries(Object.entries(entry?.overrides ?? {}).filter(([k]) => !KNOWN.has(k) && !META.has(k)));
}

// The entry's overrides after editing: the edited settings (a value per key; '' = the preset's),
// the entry's other keys kept (drop: ones removed in the editor). An unchanged setting saved per
// nozzle type keeps all its values; an imported "nil" (the printer's own value) stays while its box is empty.
export function nextOverrides(entry, values, { drop = [] } = {}) {
  const before = entry?.overrides ?? {};
  const out = {};
  for (const [k, v] of Object.entries(before)) if (!KNOWN.has(k) && !drop.includes(k)) out[k] = v;
  for (const key of SETTING_KEYS) {
    const v = key.endsWith('_gcode') ? String(values[key] ?? '') : clean(values[key]);
    const was = before[key];
    if (!v.trim()) {
      if (clean(one(was)) === 'nil' && !drop.includes(key)) out[key] = was;
      continue;
    }
    out[key] = Array.isArray(was) && String(one(was)) === v ? was : [v];
  }
  return out;
}

// The quick fields of the list (Excel / CSV columns), worked out from the settings: a value only when
// it says exactly what the settings do (Nozzle °C: initial layer and other layers the same; Bed °C:
// every plate the same), so the slicer (filaments.js teamOverrides) gets the same settings either way.
const BED = ['supertack_plate_temp', 'cool_plate_temp', 'eng_plate_temp', 'hot_plate_temp', 'textured_plate_temp'];
export function quickFields(overrides) {
  const v = (k) => clean(one(overrides?.[k]));
  const same = (keys) => {
    const vals = keys.map(v);
    return vals.every((x) => x && x === vals[0]) ? vals[0] : '';
  };
  return {
    nozzleTemp: same(['nozzle_temperature_initial_layer', 'nozzle_temperature']),
    bedTemp: same(BED.flatMap((k) => [k, `${k}_initial_layer`])),
    flowRatio: v('filament_flow_ratio'),
    maxFlow: v('filament_max_volumetric_speed'),
  };
}

// How many settings a team filament changes from its preset (shown with it in the slicer).
export function changedCount(entry) {
  return Object.keys(settingValues(entry)).length + Object.keys(otherOverrides(entry)).length;
}

// Labels of the settings an entry changes: "Nozzle initial layer 230 °C", … (for tooltips).
export function changedLabels(entry) {
  const values = settingValues(entry);
  const out = [];
  for (const tab of FILAMENT_TABS) {
    for (const g of tab.groups) {
      for (const s of g.settings) {
        if (s.pair) {
          s.pair.forEach((k, i) => {
            if (values[k] !== undefined) out.push(`${s.label === 'Range' ? 'Recommended nozzle' : s.label} ${(g.heads?.[i] ?? '').toLowerCase()} ${values[k]}${s.unit ? ` ${s.unit}` : ''}`.replace(/\s+/g, ' '));
          });
        } else if (values[s.key] !== undefined) {
          const shown = s.kind === 'bool' ? (values[s.key] === '1' ? 'on' : 'off') : s.kind === 'gcode' ? 'changed' : `${values[s.key]}${s.unit && s.kind !== 'pct' ? ` ${s.unit}` : ''}`;
          out.push(`${s.label}: ${shown}`);
        }
      }
    }
  }
  return out;
}

// ---- support materials --------------------------------------------------------------------------------
// Process settings a support material brings with it. defaults: what Bambu recommends when a support
// filament prints the support interface (Bambu Studio offers the same when you pick one): no gap
// above and below the support, no space between interface lines, interlaced lines, and support layers
// as high as the part's. Support for ABS starts from what printed well instead (SUPPORT_FOR_ABS_DEFAULTS).
// '' = the print profile's own value.
export const SUPPORT_SETTINGS = [
  {
    key: 'use', label: 'Prints', kind: 'select',
    options: [['interface', 'The contact layers only'], ['all', 'All of the support']],
    hint: 'Contact layers only: the support’s body is the part’s own material, which saves support filament.',
  },
  // OrcaSlicer rounds a non-zero gap to whole layers (under half a layer becomes 0); 0.16 is one layer from
  // 0.12 to 0.28 mm layers. Support for ABS bonded to an ABS-GF part with no gap (printed on an H2D, 2026-11-18).
  { key: 'support_top_z_distance', label: 'Top Z distance', unit: 'mm', kind: 'num', step: 0.05, hint: 'The gap between the support and the part above it. 0 gives the smoothest underside but can bond to the part; 0.16 leaves one layer of air, which comes off easily. Rounded to whole layers.' },
  { key: 'support_bottom_z_distance', label: 'Bottom Z distance', unit: 'mm', kind: 'num', step: 0.05, hint: 'The gap where support stands on the part. Rounded to whole layers.' },
  // OrcaSlicer 2.5's tree supports print one fewer of them in the support material (2 → 1, 4 → 3); normal
  // supports print them all (sliced and counted on an H2D plate, 2026-11-18)
  { key: 'support_interface_top_layers', label: 'Top interface layers', unit: 'layers', kind: 'num', hint: 'More layers make a thicker sheet that peels off in one piece. Tree supports print one fewer of them in the support material.' },
  { key: 'support_interface_bottom_layers', label: 'Bottom interface layers', unit: 'layers', kind: 'num' },
  { key: 'support_interface_spacing', label: 'Interface spacing', unit: 'mm', kind: 'num', step: 0.05, hint: 'Space between the interface lines; 0 makes a solid layer.' },
  {
    key: 'support_interface_pattern', label: 'Interface pattern', kind: 'select',
    options: [['auto', 'Auto'], ['rectilinear', 'Rectilinear'], ['concentric', 'Concentric'], ['rectilinear_interlaced', 'Rectilinear interlaced'], ['grid', 'Grid']],
  },
  { key: 'support_interface_speed', label: 'Interface speed', unit: 'mm/s', kind: 'num' },
  // irons only the top interface layer, with the support filament (sliced on an H2D plate: about a minute more)
  { key: 'support_ironing', label: 'Iron the top contact layer', kind: 'bool', hint: 'Smooths the top support layer before the part prints over it, so the part’s underside comes out smoother. Adds a minute or so.' },
  { key: 'support_object_xy_distance', label: 'Support/part XY distance', unit: 'mm', kind: 'num', step: 0.05 },
  { key: 'independent_support_layer_height', label: 'Independent support layer height', kind: 'bool', hint: 'Off keeps the support layers in step with the part’s, which the support material needs.' },
];

export const SUPPORT_DEFAULTS = {
  use: 'interface',
  support_top_z_distance: '0',
  support_bottom_z_distance: '0',
  support_interface_top_layers: '3', // the example in Bambu's wiki; 2 left tree supports one layer of support material
  support_interface_bottom_layers: '2',
  support_interface_spacing: '0',
  support_interface_pattern: 'rectilinear_interlaced',
  support_interface_speed: '',
  support_ironing: '',
  support_object_xy_distance: '',
  independent_support_layer_height: '0',
};

// What printed well with Bambu Support for ABS under an ABS-GF part on an H2D (2026-11-18). With no gap the
// contact layers bonded to the part; one layer of air above and below them popped off cleanly (0.16 mm,
// which OrcaSlicer rounds to one layer from 0.12 to 0.28 mm layers; with two filaments the prime tower keeps
// the gap to whole layers). 4 top layers: tree supports print 3. The team entry also sets the filament's
// support_material_interface_fan_speed to 80.
export const SUPPORT_FOR_ABS_DEFAULTS = {
  ...SUPPORT_DEFAULTS,
  support_top_z_distance: '0.16',
  support_bottom_z_distance: '0.16',
  support_interface_top_layers: '4',
};

// The recommended support settings for a support material (a team filament): Bambu's, or for Support for
// ABS the ones that printed well.
export function supportDefaultsFor(entry) {
  return /support for abs/i.test(`${entry?.base ?? ''} ${entry?.name ?? ''}`) ? SUPPORT_FOR_ABS_DEFAULTS : SUPPORT_DEFAULTS;
}

// One line of what a support material does with its settings (the slicer's Print settings card):
// "Contact layers only · top Z 0 mm · bottom Z 0 mm · interface spacing 0 mm · 2 + 2 interface layers".
export function supportSummary(settings) {
  const s = supportSettingsOf({ supportSettings: settings });
  const mm = (k, label) => (s[k] !== '' ? `${label} ${s[k]} mm` : '');
  const layers = s.support_interface_top_layers !== '' || s.support_interface_bottom_layers !== ''
    ? `${s.support_interface_top_layers || 'profile'} top + ${s.support_interface_bottom_layers || 'profile'} bottom interface layers` : '';
  return [s.use === 'all' ? 'All of the support' : 'Contact layers only', mm('support_top_z_distance', 'top Z'), mm('support_bottom_z_distance', 'bottom Z'), mm('support_interface_spacing', 'interface spacing'), layers].filter(Boolean).join(' · ');
}

// A support material's settings: what was saved with it, the recommended ones for the rest.
export function supportSettingsOf(entry) {
  const saved = entry?.supportSettings && typeof entry.supportSettings === 'object' ? entry.supportSettings : {};
  const out = { ...supportDefaultsFor(entry) };
  for (const { key } of SUPPORT_SETTINGS) if (key in saved) out[key] = clean(saved[key]);
  if (!['interface', 'all'].includes(out.use)) out.use = 'interface';
  return out;
}

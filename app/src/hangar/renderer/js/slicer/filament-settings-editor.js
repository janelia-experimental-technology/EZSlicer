// The slicer settings in a team filament's editor (Team Filaments → a filament), laid out like Bambu
// Studio's filament settings: Filament, Cooling, Setting overrides, Multimaterial and G-code, plus
// Support for a support material. Each empty box shows the Bambu preset's value in grey (for the printer
// picked above the tabs); what's typed goes with the filament whenever it's picked in the slicer.
// The settings and how they're kept: slicer/filament-settings.js. The editor drawer
// (components/record-editor.js) saves values() with the entry.
import { fill, h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { play } from '../core/sounds.js';
import {
  FILAMENT_TABS, SUPPORT_SETTINGS, nextOverrides, supportDefaultsFor, otherOverrides, perNozzleValues, quickFields, settingValues, supportSettingsOf,
} from './filament-settings.js';
import { isSupportMaterial } from './material-rules.js';
import { filamentName, namedLikeTeam } from './filament-names.js';

const one = (v) => (Array.isArray(v) ? v[0] : v);
const NUMBER = /^-?(\d+\.?\d*|\.\d+)$/;
// "Bambu Lab X1 Carbon" -> "X1C", "Bambu Lab H2D" -> "H2D"
const shortModel = (model) => String(model ?? '').replace(/^Bambu Lab /, '').replace(/^X1 Carbon$/, 'X1C');
const TAG_MODEL = { X1C: 'Bambu Lab X1 Carbon', X1E: 'Bambu Lab X1E', H2D: 'Bambu Lab H2D', 'H2D Pro': 'Bambu Lab H2D Pro', P1S: 'Bambu Lab P1S', A1: 'Bambu Lab A1' };

export function filamentSettingsSection({ entry, ctx, form }) {
  const values = settingValues(entry); // key -> what's set ('' / missing: the preset's)
  const perNozzle = perNozzleValues(entry);
  const others = otherOverrides(entry);
  const dropped = [];
  const support = supportSettingsOf(entry);
  let preset = null; // ctx.api.slicer.presetValues(): { values, process, machines, machine, preset }
  let note = '';
  let loading = false;
  let tab = 'filament';
  let machine = null;
  let loadedFor = null;

  const el = h('div', { class: 'fs' });
  const head = h('div', { class: 'fs-head' });
  const tabsEl = h('div', { class: 'seg fs-tabs', role: 'tablist' });
  const panel = h('div', { class: 'fs-panel' });
  el.append(
    h('div', { class: 'field-section' }, 'Slicer settings'),
    h('p', { class: 'faint fs-intro' }, 'Bambu Studio’s filament settings. Empty boxes use the Bambu preset’s value (in grey); what you set goes with this filament whenever it’s picked in the slicer, on every printer.'),
    head, tabsEl, panel);

  const fields = () => ({ type: form.value('type'), base: form.value('base'), name: form.value('name') });
  const isSupport = () => isSupportMaterial(fields()) || values.filament_is_support === '1';
  const presetValue = (key) => {
    const v = preset?.values?.[key];
    return v === undefined || v === null ? '' : String(one(v));
  };
  const processValue = (key) => {
    const v = preset?.process?.values?.[key];
    return v === undefined || v === null ? '' : String(one(v));
  };
  // the preset's own values per nozzle type, when they differ (H2D: Standard / High Flow …)
  const presetPerNozzle = (key) => {
    const v = preset?.values?.[key];
    if (!Array.isArray(v) || v.length < 2 || new Set(v).size < 2) return '';
    const names = preset.values.filament_extruder_variant ?? [];
    return v.map((x, i) => `${String(names[i] ?? `nozzle type ${i + 1}`).replace(/^Direct Drive /, '')} ${x}`).join(' · ');
  };
  const countIn = (t) => t.groups.reduce((n, g) => n + g.settings.reduce((m, s) => m + (s.pair ?? [s.key]).filter((k) => values[k]).length, 0), 0);
  const recommended = () => supportDefaultsFor(fields()); // Support for ABS has its own
  const supportChanged = () => SUPPORT_SETTINGS.filter((s) => support[s.key] !== recommended()[s.key]).length;

  // ---- the printer the preset's values are shown for -------------------------------------------------
  function preferredMachine(list) {
    if (machine && list.some((m) => m.name === machine)) return machine;
    const tags = [form.value('printers')].flat().filter(Boolean);
    const teamModels = ctx.store.peek('printers').map((p) => p.model);
    const wanted = [...tags.map((t) => TAG_MODEL[t]), ...teamModels].filter(Boolean);
    for (const model of wanted) {
      const hit = list.find((m) => m.model === model);
      if (hit) return hit.name;
    }
    return list[0]?.name ?? null;
  }

  async function load({ force = false } = {}) {
    const base = String(form.value('base') ?? '').trim();
    if (!base) {
      preset = null;
      note = 'Pick the Bambu preset it’s based on to see the preset’s values.';
      render();
      return;
    }
    if (!force && loadedFor === `${base}|${machine}`) return;
    loading = true;
    render();
    try {
      let got = await ctx.api.slicer.presetValues({ base, machine: machine ?? undefined });
      const want = preferredMachine(got.machines ?? []);
      if (want && want !== got.machine) got = await ctx.api.slicer.presetValues({ base, machine: want });
      preset = got.values ? got : null;
      machine = got.machine ?? machine;
      note = got.values ? '' : `There’s no Bambu preset called “${base}”, so the boxes have nothing to show. Pick one from the list above.`;
    } catch {
      preset = null;
      note = 'The Bambu preset’s values can’t be read on this PC yet (the slicer sets itself up the first time 3D Print opens). Empty boxes still use them.';
    }
    loadedFor = `${base}|${machine}`;
    loading = false;
    render();
  }

  // ---- boxes -------------------------------------------------------------------------------------------
  const resetBtn = (onClick, title = 'Back to the preset’s value') => h('button', { class: 'icon-btn sm fs-reset', type: 'button', title, onclick: onClick }, icon('undo'));

  // a number (or a % number) for a filament setting
  function numberBox(key, s) {
    const pct = s.kind === 'pct';
    const shown = (v) => (pct ? String(v ?? '').replace(/%$/, '') : v ?? '');
    const pv = presetValue(key);
    const input = h('input', {
      class: 'input fs-input',
      type: 'text',
      inputmode: 'decimal',
      value: shown(values[key]),
      // unset: what the slicer uses when the Bambu preset doesn't have the setting (OrcaSlicer-only ones)
      placeholder: pv === 'nil' ? 'printer’s' : shown(pv) || (preset ? s.unset ?? '—' : 'preset'),
      spellcheck: 'false',
      'aria-label': s.label,
    });
    input.addEventListener('input', () => {
      const v = input.value.trim().replace(',', '.').replace(/%$/, '');
      const ok = !v || NUMBER.test(v);
      input.classList.toggle('invalid', !ok);
      if (!ok) return;
      if (v) values[key] = pct ? `${v}%` : v;
      else delete values[key];
      mark(input);
    });
    return input;
  }

  function choiceBox(key, s) {
    const pv = presetValue(key);
    const options = s.kind === 'bool' ? [['1', 'On'], ['0', 'Off']] : s.options;
    const label = (v) => options.find(([o]) => o === v)?.[1] ?? v;
    const sel = h('select', { class: 'select fs-input', 'aria-label': s.label },
      h('option', { value: '', selected: !values[key] }, pv && pv !== 'nil' ? `Preset (${label(pv)})` : 'Preset'),
      options.map(([v, l]) => h('option', { value: v, selected: values[key] === v }, l)));
    sel.addEventListener('change', () => {
      if (sel.value) values[key] = sel.value;
      else delete values[key];
      mark(sel);
    });
    return sel;
  }

  function gcodeBox(key, s) {
    const pv = presetValue(key);
    const area = h('textarea', { class: 'textarea fs-gcode', rows: 5, spellcheck: 'false', placeholder: pv || '(the preset’s)', value: values[key] ?? '', 'aria-label': s.label });
    area.addEventListener('input', () => {
      if (area.value.trim()) values[key] = area.value;
      else delete values[key];
      mark(area);
    });
    return area;
  }

  const box = (key, s) => (s.kind === 'bool' || s.kind === 'select' ? choiceBox(key, s) : s.kind === 'gcode' ? gcodeBox(key, s) : numberBox(key, s));

  // a row's "set" mark and reset button follow its boxes
  function mark(input) {
    const row = input.closest('.fs-row');
    const keys = (row?.dataset.keys ?? '').split(',');
    row?.classList.toggle('set', keys.some((k) => values[k]));
    renderTabs();
  }

  function settingRow(s, heads) {
    const keys = s.pair ?? [s.key];
    const inputs = keys.map((k) => box(k, s));
    const reset = resetBtn(() => {
      for (const k of keys) delete values[k];
      play('click-soft');
      renderPanel();
      renderTabs();
    });
    const hintBits = [
      s.hint,
      ...keys.map((k) => (perNozzle[k] ? `Saved per nozzle type: ${perNozzle[k].join(' / ')}. A new value sets them all.` : '')),
      ...keys.map((k) => { const p = presetPerNozzle(k); return p ? `The preset’s per nozzle type: ${p}. A value here is used for all of them.` : ''; }),
    ].filter(Boolean);
    if (s.kind === 'gcode') {
      return h('div', { class: `fs-row fs-row-wide${keys.some((k) => values[k]) ? ' set' : ''}`, dataset: { keys: keys.join(',') } },
        h('div', { class: 'fs-row-top' }, h('label', { class: 'fs-label' }, s.label), reset), inputs[0]);
    }
    return h('div', { class: `fs-row${keys.some((k) => values[k]) ? ' set' : ''}`, dataset: { keys: keys.join(',') } },
      h('label', { class: 'fs-label' }, s.label),
      h('div', { class: `fs-boxes${s.pair ? ' two' : ''}` }, inputs.map((input, i) => h('div', { class: 'fs-box' }, heads && s.pair ? h('span', { class: 'fs-box-head' }, heads[i]) : null, input, s.kind === 'bool' || s.kind === 'select' ? null : h('span', { class: 'fs-unit' }, s.unit ?? '')))),
      reset,
      hintBits.length ? h('div', { class: 'fs-hint faint' }, hintBits.join(' ')) : null);
  }

  // ---- Support (a support material's process settings) -------------------------------------------------
  function supportRow(s) {
    const rec = recommended()[s.key];
    const pv = processValue(s.key);
    let input;
    if (s.kind === 'select' || s.kind === 'bool') {
      const options = s.kind === 'bool' ? [['1', 'On'], ['0', 'Off']] : s.options;
      const label = (v) => options.find(([o]) => o === v)?.[1] ?? v;
      input = h('select', { class: 'select fs-input', 'aria-label': s.label },
        s.key === 'use' ? null : h('option', { value: '', selected: !support[s.key] }, pv ? `Print profile’s (${label(pv)})` : 'Print profile’s'),
        options.map(([v, l]) => h('option', { value: v, selected: support[s.key] === v }, l)));
      input.addEventListener('change', () => { support[s.key] = input.value; markSupport(input, s); });
    } else {
      input = h('input', { class: 'input fs-input', type: 'text', inputmode: 'decimal', value: support[s.key] ?? '', placeholder: pv || 'profile’s', spellcheck: 'false', 'aria-label': s.label });
      input.addEventListener('input', () => {
        const v = input.value.trim().replace(',', '.');
        const ok = !v || NUMBER.test(v);
        input.classList.toggle('invalid', !ok);
        if (!ok) return;
        support[s.key] = v;
        markSupport(input, s);
      });
    }
    const recLabel = rec === '' ? 'the print profile’s' : s.options ? s.options.find(([v]) => v === rec)?.[1] : s.kind === 'bool' ? (rec === '1' ? 'on' : 'off') : `${rec}${s.unit ? ` ${s.unit}` : ''}`;
    const reset = resetBtn(() => {
      support[s.key] = rec;
      play('click-soft');
      renderPanel();
      renderTabs();
    }, `Back to the recommended value (${recLabel})`);
    return h('div', { class: `fs-row${support[s.key] !== rec ? ' set' : ''}`, dataset: { support: s.key } },
      h('label', { class: 'fs-label' }, s.label),
      h('div', { class: 'fs-boxes' }, h('div', { class: 'fs-box' }, input, s.kind === 'bool' || s.kind === 'select' ? null : h('span', { class: 'fs-unit' }, s.unit ?? ''))),
      reset,
      h('div', { class: 'fs-hint faint' }, [s.hint, `Recommended: ${recLabel}.`].filter(Boolean).join(' ')));
  }

  function markSupport(input, s) {
    input.closest('.fs-row')?.classList.toggle('set', support[s.key] !== recommended()[s.key]);
    renderTabs();
  }

  // ---- layout -------------------------------------------------------------------------------------------
  function tabsList() {
    const list = FILAMENT_TABS.map((t) => ({ id: t.id, label: t.label, n: countIn(t) }));
    if (isSupport()) list.push({ id: 'support', label: 'Support', n: supportChanged() });
    return list;
  }

  function renderTabs() {
    const list = tabsList();
    if (!list.some((t) => t.id === tab)) tab = 'filament';
    tabsEl.replaceChildren(...list.map((t) => h('button', {
      type: 'button',
      role: 'tab',
      class: tab === t.id ? 'on' : '',
      'aria-selected': tab === t.id ? 'true' : 'false',
      title: t.n ? `${t.n} set here` : '',
      onclick: () => {
        tab = t.id;
        play('click-soft');
        renderTabs();
        renderPanel();
      },
    }, t.label, t.n ? h('span', { class: 'fs-count' }, t.n) : null)));
    renderHead();
  }

  function renderHead() {
    const n = Object.keys(values).length + Object.keys(others).filter((k) => !dropped.includes(k)).length;
    const machines = preset?.machines ?? [];
    const teamModels = new Set([...ctx.store.peek('printers').map((p) => p.model), ...[form.value('printers')].flat().map((t) => TAG_MODEL[t])].filter(Boolean));
    const shownMachines = machines.filter((m) => teamModels.has(m.model) || m.name === machine);
    const picker = shownMachines.length > 1 && h('select', {
      class: 'select fs-machine',
      title: 'The printer the preset’s values are shown for (the settings set here are used on every printer)',
      onchange: (e) => {
        machine = e.target.value;
        load();
      },
    }, shownMachines.map((m) => h('option', { value: m.name, selected: m.name === machine }, shortModel(m.model))));
    fill(head,
      h('div', { class: 'fs-head-row' },
        h('span', { class: 'faint' }, loading ? 'Reading the preset…' : preset ? 'Preset values for' : ''),
        picker || (preset ? h('b', {}, shortModel(machines.find((m) => m.name === machine)?.model)) : null),
        preset ? h('span', { class: 'faint fs-preset', title: preset.preset }, preset.preset) : null,
        h('span', { class: 'spacer' }),
        n > 0 ? h('span', { class: 'chip chip-sec' }, `${n} set`) : null,
        n > 0 ? h('button', {
          class: 'btn btn-sm btn-ghost',
          type: 'button',
          title: 'Clear every setting set here, so the filament prints with its Bambu preset',
          onclick: () => {
            for (const k of Object.keys(values)) delete values[k];
            for (const k of Object.keys(others)) if (!dropped.includes(k)) dropped.push(k);
            // and an imported "use the printer's" (nil): back to the preset's too
            for (const [k, v] of Object.entries(entry?.overrides ?? {})) if (String(one(v)).trim() === 'nil' && !dropped.includes(k)) dropped.push(k);
            play('click-soft');
            renderTabs();
            renderPanel();
          },
        }, icon('undo'), 'Reset all') : null),
      note ? h('div', { class: 'fs-note faint' }, icon('info'), note) : null);
  }

  function renderPanel() {
    if (tab === 'support') {
      fill(panel,
        h('p', { class: 'fs-tab-note faint' }, 'Used whenever this filament prints the supports: these replace the print profile’s support settings. They start at what Bambu recommends for a support material; empty boxes use the print profile’s value (in grey).'),
        h('div', { class: 'fs-group' }, SUPPORT_SETTINGS.map((s) => supportRow(s))));
      return;
    }
    const t = FILAMENT_TABS.find((x) => x.id === tab) ?? FILAMENT_TABS[0];
    const kept = Object.entries(others).filter(([k]) => !dropped.includes(k));
    fill(panel,
      t.note ? h('p', { class: 'fs-tab-note faint' }, t.note) : null,
      ...t.groups.map((g) => h('div', { class: 'fs-group' },
        h('div', { class: 'fs-group-head' }, h('b', {}, g.label), g.note ? h('span', { class: 'faint' }, ` · ${g.note}`) : null),
        g.settings.map((s) => settingRow(s, g.heads)))),
      // imported from OrcaSlicer / Bambu Studio but not shown above: kept and used as they are
      t.id === 'filament' && kept.length ? h('div', { class: 'fs-group' },
        h('div', { class: 'fs-group-head' }, h('b', {}, 'Other imported settings'), h('span', { class: 'faint' }, ' · used as they are')),
        kept.map(([k, v]) => h('div', { class: 'fs-row set fs-other' },
          h('code', { class: 'fs-label' }, k),
          h('span', { class: 'fs-other-value', title: [v].flat().join(' / ') }, [v].flat().join(' / ')),
          h('button', { class: 'icon-btn sm fs-reset', type: 'button', title: 'Remove it (use the preset’s)', onclick: () => { dropped.push(k); play('click-soft'); renderPanel(); renderTabs(); } }, icon('x'))))) : null);
  }

  function render() {
    renderTabs();
    renderPanel();
  }

  // A new filament is named like the rest of the list, "<material> - <brand>" (filament-names.js): its
  // name, and a Bambu preset's brand, fill in from the preset while they're empty or still what was filled
  // in (what's typed stays); a name typed without " - <brand>" gets it on save (values()).
  const filled = { name: '', brand: '' };
  function fillName() {
    if (entry) return;
    const base = String(form.value('base') ?? '').trim();
    const brandNow = String(form.value('brand') ?? '').trim();
    let brand = brandNow;
    if (!brandNow || brandNow === filled.brand) {
      brand = /^bambu\b/i.test(base) ? 'Bambu Lab' : '';
      if (brand !== brandNow) form.set('brand', brand);
      filled.brand = brand;
    }
    const nameNow = String(form.value('name') ?? '').trim();
    if (nameNow && nameNow !== filled.name) return;
    const name = filamentName({ base, brand });
    if (name !== nameNow) form.set('name', name);
    filled.name = name;
  }

  // the preset it's based on changed, or it became a support material: show that preset's values
  form.watch(() => {
    fillName();
    const was = tab;
    renderTabs();
    if (tab !== was) renderPanel();
    if (`${String(form.value('base') ?? '').trim()}|${machine}` !== loadedFor) load();
  });

  return {
    el,
    before: 'notes',
    // the drawer's other fields exist now (the preset it's based on, its material): show the tabs and
    // read the preset's values
    ready() {
      fillName();
      render();
      load();
    },
    // what's saved with the entry: its settings, the list's quick columns worked out from them, and a
    // support material's support settings; a new one's name in the team's format
    values() {
      const overrides = nextOverrides(entry, values, { drop: dropped });
      const out = { overrides, ...quickFields(overrides) };
      if (isSupport() || entry?.supportSettings) out.supportSettings = { ...support };
      if (!entry) out.name = namedLikeTeam(form.value('name'), { base: form.value('base'), brand: form.value('brand') });
      return out;
    },
  };
}

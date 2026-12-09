// 3D Print → Print settings → All settings: every slicer setting of the plate, for this slice, in tabs like
// OrcaSlicer's print settings (the settings: slicer/slice-settings.js). Empty boxes show, in grey, the print
// profile's own value for the printer and quality picked (read off a small test slice: print.js
// openAllSettings). What's typed goes with the next slice and stays with the plate until it's cleared; no
// preset and none of the team's lists change.
// The rows look like the Filaments editor's (slicer/filament-settings-editor.js, .fs-* styles).
import { fill, h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { openModal } from '../ui/popups.js';
import { play } from '../core/sounds.js';
import { SLICE_TABS, cleanValue, countSet, perNozzleType, sliceSetting, usedValue, valueLabel } from './slice-settings.js';

const NUMBER = /^-?(\d+\.?\d*|\.\d+)$/;

// custom: the plate's own settings ({ key: value }, changed in place). quick / setQuick(name, value): walls
// and infill, which Print settings keeps itself (Strength). loading: the profile's values are on their way
// (the window's setUsed(values) or setUsed(null, { error }) brings them); usedFor: the printer and quality
// they're for ("H2D · 0.20mm Standard"). onChange(): after each change.
export function openSliceSettings({ custom, quick, setQuick, loading = false, usedFor = '', onChange = () => {}, tab: firstTab = 'walls' }) {
  let tab = SLICE_TABS.some((t) => t.id === firstTab) ? firstTab : SLICE_TABS[0].id;
  let used = null; // { key: value }: the print profile's
  let error = '';
  const head = h('div', { class: 'fs-head' });
  const tabsEl = h('div', { class: 'seg fs-tabs', role: 'tablist' });
  const panel = h('div', { class: 'fs-panel' });
  const body = h('div', { class: 'fs ss' }, head, tabsEl, panel);

  const usedOf = (s) => usedValue(s, used?.[s.key], used?.print_extruder_variant);
  // the preset's value per nozzle type, when it keeps more than one (the speeds)
  const perType = (s) => {
    const words = perNozzleType(used?.[s.key], used?.print_extruder_variant);
    return words ? `The print profile’s, per nozzle type: ${words}. The Standard one is shown; a value here is used for all of them.` : '';
  };
  const changed = () => {
    renderTabs();
    onChange();
  };
  const resetBtn = (onClick) => h('button', { class: 'icon-btn sm fs-reset', type: 'button', title: 'Back to the preset’s value', onclick: onClick }, icon('undo'));

  // a number (or a % number)
  function numberBox(s) {
    const pct = s.kind === 'pct';
    const shown = (v) => (pct ? String(v ?? '').replace(/%$/, '') : String(v ?? ''));
    const isQuick = Boolean(s.quick);
    const input = h('input', {
      class: 'input fs-input',
      type: 'text',
      inputmode: 'decimal',
      value: isQuick ? String(quick[s.quick] ?? '') : shown(custom[s.key]),
      placeholder: usedOf(s) || 'preset',
      title: perType(s),
      spellcheck: 'false',
      'aria-label': s.label,
    });
    input.addEventListener('input', () => {
      const v = input.value.trim().replace(',', '.').replace(/%$/, '');
      const ok = isQuick ? NUMBER.test(v) : !v || NUMBER.test(v);
      input.classList.toggle('invalid', !ok);
      if (!ok || isQuick) return;
      if (v) custom[s.key] = cleanValue(s, v);
      else delete custom[s.key];
      mark(input, s);
    });
    // Strength's two keep their own value (whole numbers, in range)
    input.addEventListener('change', () => {
      if (isQuick) {
        const n = Math.round(Number(input.value.trim().replace(',', '.').replace(/%$/, '')));
        if (Number.isFinite(n)) setQuick(s.quick, n);
        input.value = String(quick[s.quick] ?? '');
        input.classList.remove('invalid');
      }
      changed();
    });
    return input;
  }

  function choiceBox(s) {
    const options = s.kind === 'bool' ? [['1', 'On'], ['0', 'Off']] : s.options;
    const was = usedOf(s);
    const sel = h('select', { class: 'select fs-input', 'aria-label': s.label },
      h('option', { value: '', selected: !custom[s.key] }, was ? `Preset (${valueLabel(s, was)})` : 'Preset'),
      options.map(([v, l]) => h('option', { value: v, selected: custom[s.key] === v }, l)));
    sel.addEventListener('change', () => {
      if (sel.value) custom[s.key] = sel.value;
      else delete custom[s.key];
      mark(sel, s);
      changed();
    });
    return sel;
  }

  const isSet = (s) => !s.quick && Boolean(cleanValue(s, custom[s.key]));
  function mark(input, s) {
    input.closest('.fs-row')?.classList.toggle('set', isSet(s));
  }

  function settingRow(s) {
    const box = s.kind === 'bool' || s.kind === 'select' ? choiceBox(s) : numberBox(s);
    const reset = s.quick ? h('span') : resetBtn(() => {
      delete custom[s.key];
      play('click-soft');
      renderPanel();
      changed();
    });
    return h('div', { class: `fs-row${isSet(s) ? ' set' : ''}`, dataset: { keys: s.key } },
      h('label', { class: 'fs-label' }, s.label),
      h('div', { class: 'fs-boxes' }, h('div', { class: 'fs-box' }, box, s.kind === 'bool' || s.kind === 'select' ? null : h('span', { class: 'fs-unit' }, s.unit ?? ''))),
      reset,
      s.hint ? h('div', { class: 'fs-hint faint' }, s.hint) : null);
  }

  function renderHead() {
    const n = countSet(custom);
    const says = used ? 'Grey values: the print profile’s, for'
      : loading ? 'Reading the print profile’s values (a few seconds the first time)…'
        : error ? `Couldn’t read the print profile’s values: ${error}`
          : 'Pick a printer and quality to see the print profile’s values.';
    fill(head,
      h('div', { class: 'fs-head-row' },
        h('span', { class: `faint${loading && !used ? ' ss-loading' : ''}` }, says),
        used && usedFor ? h('b', {}, usedFor) : null,
        h('span', { class: 'spacer' }),
        n > 0 ? h('span', { class: 'chip chip-sec' }, `${n} set for this slice`) : null,
        n > 0 ? h('button', {
          class: 'btn btn-sm btn-ghost',
          type: 'button',
          title: 'Clear every setting set here, so the plate slices with the presets again',
          onclick: () => {
            for (const k of Object.keys(custom)) delete custom[k];
            play('click-soft');
            renderPanel();
            changed();
          },
        }, icon('undo'), 'Reset all') : null),
      h('div', { class: 'fs-note faint' }, icon('info'), 'For this plate only: the printer’s presets and the team’s filaments don’t change. They stay with the plate until it’s cleared.'));
  }

  function renderTabs() {
    tabsEl.replaceChildren(...SLICE_TABS.map((t) => {
      const n = countSet(custom, t.id);
      return h('button', {
        type: 'button',
        role: 'tab',
        class: tab === t.id ? 'on' : '',
        'aria-selected': tab === t.id ? 'true' : 'false',
        title: n ? `${n} set for this slice` : '',
        onclick: () => {
          tab = t.id;
          play('click-soft');
          renderTabs();
          renderPanel();
        },
      }, t.label, n ? h('span', { class: 'fs-count' }, n) : null);
    }));
    renderHead();
  }

  function renderPanel() {
    const t = SLICE_TABS.find((x) => x.id === tab) ?? SLICE_TABS[0];
    fill(panel,
      t.note ? h('p', { class: 'fs-tab-note faint' }, t.note) : null,
      ...t.groups.map((g) => h('div', { class: 'fs-group' },
        h('div', { class: 'fs-group-head' }, h('b', {}, g.label)),
        g.settings.map((s) => settingRow(s)))));
    panel.scrollTop = 0;
  }

  renderTabs();
  renderPanel();
  const modal = openModal({
    title: 'All settings for this slice',
    iconName: 'settings',
    wide: true,
    body,
    actions: [{ label: 'Done', primary: true }],
  });
  modal.el.classList.add('ss-modal');
  modal.el.style.setProperty('--sec', 'var(--c-print)');
  // the profile's values arrived: into the empty boxes where they are (what's being typed stays put)
  modal.setUsed = (values, { error: why = '' } = {}) => {
    used = values && Object.keys(values).length ? values : null;
    error = used ? '' : why || 'the slice had none';
    loading = false;
    for (const row of panel.querySelectorAll('.fs-row[data-keys]')) {
      const s = sliceSetting(row.dataset.keys);
      if (!s || s.quick) continue;
      const input = row.querySelector('input');
      if (input) {
        input.placeholder = usedOf(s) || 'preset';
        input.title = perType(s);
      }
      const first = row.querySelector('select option[value=""]');
      if (first) first.textContent = usedOf(s) ? `Preset (${valueLabel(s, usedOf(s))})` : 'Preset';
    }
    renderHead();
  };
  return modal;
}

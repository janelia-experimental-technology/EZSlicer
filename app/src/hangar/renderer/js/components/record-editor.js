// The add / edit drawer for any list, built from its schema.
import { h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { choiceDialog, confirmDialog, openDrawer, toast } from '../ui/popups.js';
import { flyPlane } from '../ui/fx.js';
import { watchLightLogo } from '../ui/light-logo.js';
import { play } from '../core/sounds.js';
import { hue, initials, normalizeUrl, timeAgo } from '../core/format.js';
import { filamentSettingsSection } from '../slicer/filament-settings-editor.js';
import { showsPicture } from './field-picture.js';


// Sections a list adds to its editor (schema.editorExtra): ({ entry, ctx, form }) -> { el, values(), before, ready() }
// ready() is called once every field is built (form.value() works from then on).
const EXTRAS = { filamentSettings: filamentSettingsSection };

// Values already used in the list, most used first.
function valuesInUse(rows, key) {
  const seen = new Map();
  for (const row of rows) {
    const raw = row[key];
    for (const v of Array.isArray(raw) ? raw : raw ? [raw] : []) {
      const s = String(v).trim();
      if (!s) continue;
      const hit = seen.get(s.toLowerCase());
      seen.set(s.toLowerCase(), { value: hit?.value ?? s, n: (hit?.n ?? 0) + 1 });
    }
  }
  return [...seen.values()].sort((a, b) => b.n - a.n).map((x) => x.value);
}

function canonical(field, value) {
  const v = String(value ?? '').trim();
  if (!v) return '';
  const hit = (field.options ?? []).find((o) => o.toLowerCase() === v.toLowerCase());
  return hit ?? v;
}

// ---- field controls ---------------------------------------------------------------------
function textControl(field, value, { multiline = false, type = 'text' } = {}) {
  const el = multiline
    ? h('textarea', { class: 'textarea', rows: 3, placeholder: field.placeholder ?? '', value: value ?? '' })
    : h('input', { class: 'input', type, placeholder: field.placeholder ?? '', value: value ?? '', spellcheck: type === 'text' ? 'true' : 'false' });
  const fit = () => {
    el.style.height = 'auto';
    el.style.height = `${Math.min(320, Math.max(76, el.scrollHeight + 2))}px`;
  };
  if (multiline) {
    el.addEventListener('input', fit);
    requestAnimationFrame(fit);
  }
  return { el, input: el, get: () => el.value.trim(), set: (v) => { el.value = v ?? ''; if (multiline) fit(); }, focus: () => el.focus() };
}

// The logo: shown from the team folder; paste an image link (or find it on the website) to
// change it. A link is downloaded into the team folder when the entry is saved.
function logoControl(field, value, ctx, form) {
  let current = value ?? '';
  const preview = h('div', { class: 'logo-edit-preview' });
  const status = h('span', { class: 'faint logo-edit-status' });
  const input = h('input', { class: 'input', type: 'text', placeholder: 'Paste an image link, or find it on the website', spellcheck: 'false' });
  const show = (src) => {
    const img = h('img', { src, alt: '' });
    img.addEventListener('error', () => { preview.replaceChildren(icon('alert')); status.textContent = 'That image didn’t load.'; });
    preview.classList.remove('on-dark');
    watchLightLogo(img, preview);
    preview.replaceChildren(img);
  };
  const render = () => {
    preview.replaceChildren(icon('vendors'));
    clear.hidden = !current;
    if (!current) return;
    if (!/^https?:/i.test(current)) {
      show(`/team-logos/${encodeURIComponent(current)}?v=${Date.now()}`);
      return;
    }
    // a web image: fetched by Hangar itself (pages can't load images from the web)
    const asked = current;
    ctx.api.data.previewLogo(asked).then((dataUrl) => { if (asked === current && dataUrl) show(dataUrl); }, () => {
      if (asked !== current) return;
      preview.replaceChildren(icon('alert'));
      status.textContent = 'That link isn’t an image Hangar can use.';
    });
  };
  input.addEventListener('change', () => {
    const v = input.value.trim();
    if (/^https?:\/\//i.test(v)) {
      current = v;
      status.textContent = 'Saved into the team folder when you save.';
      render();
    }
  });
  const find = h('button', {
    class: 'btn btn-sm',
    type: 'button',
    title: 'Look for the logo on the website',
    onclick: async () => {
      const site = form.value('website');
      if (!site) {
        status.textContent = 'Add the website first.';
        return;
      }
      find.disabled = true;
      status.textContent = 'Looking…';
      try {
        const r = await ctx.api.data.lookupVendor(site);
        if (r.fields.logoUrl) {
          current = r.fields.logoUrl;
          input.value = '';
          status.textContent = `Found on ${r.found.logoUrl}.`;
          render();
        } else status.textContent = 'No logo found on the website.';
      } catch (err) {
        status.textContent = `Couldn’t look: ${err.message}`;
      }
      find.disabled = false;
    },
  }, icon('search'), 'Find on website');
  const clear = h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => { current = ''; status.textContent = ''; render(); } }, 'Remove');
  render();
  const el = h('div', { class: 'logo-edit' }, preview, h('div', { class: 'logo-edit-main' }, h('div', { style: { display: 'flex', gap: '8px' } }, input, find, clear), status));
  return {
    el,
    input,
    get: () => current,
    set: (v) => { current = v ?? ''; status.textContent = /^https?:/i.test(current) ? 'Saved into the team folder when you save.' : ''; render(); },
    focus: () => input.focus(),
  };
}

function urlControl(field, value, ctx) {
  const input = h('input', { class: 'input', type: 'text', inputmode: 'url', placeholder: field.placeholder ?? 'https://…', value: value ?? '', spellcheck: 'false' });
  const open = h('button', {
    class: 'btn btn-sm',
    type: 'button',
    title: 'Open in your browser',
    onclick: () => {
      const url = normalizeUrl(input.value);
      if (url) ctx.api.shell.openExternal(url);
    },
  }, icon('external'), 'Open');
  const el = h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center' } }, input, open);
  return { el, input, get: () => normalizeUrl(input.value), set: (v) => { input.value = v ?? ''; }, focus: () => input.focus() };
}

function selectControl(field, value, inUse) {
  const options = field.options ?? [];
  if (!field.allowCustom && options.length <= 6) {
    let current = canonical(field, value);
    // Clicking the picked pill again un-picks it, except on a field that must keep a value: a required
    // one, or clearable: false. Printers › Nozzle: an empty size means 0.4 mm, so clicking 0.6 again
    // to make sure it was set quietly saved the X1E as 0.4 (twice, 2026-11-20).
    const keep = Boolean(field.required) || field.clearable === false;
    const group = h('div', { class: 'pill-group', role: 'radiogroup' });
    const render = () => {
      group.replaceChildren(...options.map((opt) => h('button', {
        type: 'button',
        class: `pill${opt === current ? ' on' : ''}`,
        role: 'radio',
        'aria-checked': String(opt === current),
        onclick: () => {
          current = current === opt && !keep ? '' : opt;
          render();
        },
      }, field.emoji?.[opt] && h('span', { class: 'emoji' }, field.emoji[opt]), opt)));
    };
    render();
    return { el: group, get: () => current, set: (v) => { current = canonical(field, v); render(); }, focus: () => group.querySelector('button')?.focus() };
  }
  const listId = `dl-${field.key}-${Math.random().toString(36).slice(2, 8)}`;
  const all = [...new Set([...options, ...inUse])];
  const input = h('input', { class: 'input', type: 'text', list: listId, value: value ?? '', placeholder: field.placeholder ?? `Pick or type a ${field.label.toLowerCase()}` });
  const datalist = h('datalist', { id: listId }, all.map((o) => h('option', { value: o })));
  // long option lists (states): suggest the ones the list already uses most
  const quickPicks = options.length > 12 ? inUse.slice(0, 6) : options.slice(0, 8);
  const quick = h('div', { class: 'suggest' }, quickPicks.map((o) => h('button', {
    type: 'button',
    onclick: () => {
      input.value = o;
      input.dispatchEvent(new Event('input'));
    },
  }, o)));
  return { el: h('div', { style: { display: 'grid', gap: '7px' } }, input, datalist, quick), input, get: () => canonical(field, input.value), set: (v) => { input.value = canonical(field, v); }, focus: () => input.focus() };
}

function tagsControl(field, value, inUse) {
  let tags = (Array.isArray(value) ? value : value ? String(value).split(/[;,]/) : []).map((t) => canonical(field, t)).filter(Boolean);
  const input = h('input', { type: 'text', placeholder: tags.length ? '' : field.placeholder ?? 'Type and press Enter' });
  const box = h('div', { class: 'tag-input', onclick: () => input.focus() });
  const suggest = h('div', { class: 'suggest' });

  const add = (raw) => {
    for (const part of String(raw).split(/[;,]/)) {
      const v = canonical(field, part);
      if (v && !tags.some((t) => t.toLowerCase() === v.toLowerCase())) tags.push(v);
    }
    input.value = '';
    render();
  };
  const removeAt = (i) => {
    tags.splice(i, 1);
    render();
  };
  const render = () => {
    box.replaceChildren(
      ...tags.map((t, i) => h('span', { class: 'chip chip-sec' },
        field.emoji?.[t] && h('span', { class: 'emoji' }, field.emoji[t]),
        t,
        h('button', { class: 'x', type: 'button', title: `Remove ${t}`, onclick: (e) => { e.stopPropagation(); removeAt(i); } }, icon('x')))),
      input,
    );
    input.placeholder = tags.length ? '' : field.placeholder ?? 'Type and press Enter';
    const q = input.value.trim().toLowerCase();
    const pool = [...new Set([...(field.options ?? []), ...inUse])]
      .filter((o) => !tags.some((t) => t.toLowerCase() === o.toLowerCase()))
      .filter((o) => !q || o.toLowerCase().includes(q))
      .slice(0, 14);
    suggest.replaceChildren(...pool.map((o) => h('button', { type: 'button', onclick: () => { add(o); input.focus(); } },
      field.emoji?.[o] ? `${field.emoji[o]} ${o}` : `+ ${o}`)));
  };
  input.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ',' || e.key === ';') && input.value.trim()) {
      e.preventDefault();
      add(input.value);
    } else if (e.key === 'Backspace' && !input.value && tags.length) {
      removeAt(tags.length - 1);
    }
  });
  input.addEventListener('input', render);
  input.addEventListener('blur', () => { if (input.value.trim()) add(input.value); });
  render();
  return { el: h('div', { style: { display: 'grid', gap: '8px' } }, box, suggest), get: () => [...tags], set: (v) => add([].concat(v ?? []).join(',')), focus: () => input.focus() };
}

function colorControl(field, value) {
  const hex = (v) => (/^#?[0-9a-f]{6}$/i.test(String(v ?? '').trim()) ? `#${String(v).trim().replace(/^#/, '').toUpperCase()}` : '');
  const start = hex(value);
  const picker = h('input', { type: 'color', class: 'color-input', value: start || '#FFFFFF' });
  const text = h('input', { class: 'input', type: 'text', value: start, placeholder: '#RRGGBB', spellcheck: 'false', style: { maxWidth: '130px' } });
  picker.addEventListener('input', () => { text.value = picker.value.toUpperCase(); });
  text.addEventListener('input', () => { if (hex(text.value)) picker.value = hex(text.value); });
  return { el: h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center' } }, picker, text), input: text, get: () => hex(text.value), focus: () => text.focus() };
}

function ratingControl(field, value) {
  let current = Math.round(Number(value) || 0);
  const group = h('div', { class: 'rating-input', role: 'radiogroup', 'aria-label': field.label });
  const label = h('span', { class: 'faint', style: { marginLeft: '8px', fontSize: '12.5px' } });
  const words = ['Not rated', 'Avoid', 'Meh', 'Fine', 'Good', 'Great'];
  const render = () => {
    group.replaceChildren(...[1, 2, 3, 4, 5].map((n) => h('button', {
      type: 'button',
      class: n <= current ? 'on' : '',
      title: `${n} star${n > 1 ? 's' : ''}`,
      onclick: () => {
        current = current === n ? 0 : n;
        play('click-soft');
        render();
      },
    }, icon('star'))));
    label.textContent = words[current];
  };
  render();
  return { el: h('div', { style: { display: 'flex', alignItems: 'center' } }, group, label), get: () => current || '', focus: () => group.querySelector('button')?.focus() };
}

// Email or phone: a text box with a button that starts the email or call.
function contactControl(field, value, ctx) {
  const isMail = field.type === 'email';
  const input = h('input', { class: 'input', type: 'text', inputmode: isMail ? 'email' : 'tel', placeholder: field.placeholder ?? '', value: value ?? '', spellcheck: 'false' });
  const go = h('button', {
    class: 'btn btn-sm',
    type: 'button',
    title: isMail ? 'Write an email' : 'Call (opens your phone app)',
    onclick: () => {
      const v = input.value.trim();
      if (!v) return;
      const target = isMail ? v.split(/[;,\s]+/).find((x) => x.includes('@')) : v.replace(/[^\d+]/g, '');
      if (target) ctx.api.shell.openExternal(isMail ? `mailto:${target}` : `tel:${target}`);
    },
  }, icon(isMail ? 'mail' : 'phone'), isMail ? 'Email' : 'Call');
  const el = h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center' } }, input, go);
  return { el, input, get: () => input.value.trim(), set: (v) => { input.value = v ?? ''; }, focus: () => input.focus() };
}

function buildControl(field, value, ctx, inUse, form) {
  switch (field.type) {
    case 'longtext': return textControl(field, value, { multiline: true });
    case 'url': return urlControl(field, value, ctx);
    case 'logo': return logoControl(field, value, ctx, form);
    case 'email':
    case 'phone': return contactControl(field, value, ctx);
    case 'date': return textControl(field, value, { type: 'date' });
    case 'select': return selectControl(field, value, inUse);
    case 'tags': return tagsControl(field, value, inUse);
    case 'rating': return ratingControl(field, value);
    case 'color': return colorControl(field, value);
    default: return textControl(field, value);
  }
}

// ---- editor -------------------------------------------------------------------------------
// actions(entry): the list's own buttons for a saved entry, at the top of the drawer ([{ label, icon, title,
// hint, keepOpen, onClick(entry) }]; 3D Print: a filament's Calibrate and Buy more). The drawer closes
// first (asking about unsaved edits), then onClick runs; keepOpen: it stays open.
// keep: keys a new entry is saved with that aren't fields (a copy's copiedFrom and its other settings).
export function openEditor({ schema, entry = null, prefill = {}, keep = {}, ctx, onSaved, actions = null }) {
  const isNew = !entry;
  const start = { ...(entry ?? prefill) };
  const rows = ctx.store.peek(schema.id);
  const controls = new Map();
  const accent = `var(--c-${schema.section})`;
  const titleOf = (e) => String(e?.[schema.titleField] ?? '').trim();

  const fieldEls = [];
  let pendingHalf = null;
  // watch(fn): fn() after any field changes (a section that depends on other fields); set: fill one in
  const watchers = [];
  const form = { value: (key) => controls.get(key)?.get(), set: (key, v) => controls.get(key)?.set?.(v), watch: (fn) => watchers.push(fn) };
  // a list's own section (schema.editorExtra), placed before the field it names; its values are saved
  // with the entry (keys of their own, not columns of the list)
  const extraMaker = schema.editorExtra ? EXTRAS[schema.editorExtra] : null;
  const extra = extraMaker ? extraMaker({ entry, ctx, form }) : null;
  let extraPlaced = false;
  const placeExtra = () => {
    if (!extra || extraPlaced) return;
    if (pendingHalf) {
      fieldEls.push(pendingHalf);
      pendingHalf = null;
    }
    fieldEls.push(extra.el);
    extraPlaced = true;
  };
  for (const field of schema.fields) {
    if (field.key === extra?.before) placeExtra();
    if (field.editor === false) continue; // kept in the list (and its Excel / CSV), set by the section above
    const inUse = valuesInUse(rows, field.key);
    const control = buildControl(field, start[field.key], ctx, inUse, form);
    controls.set(field.key, control);
    const error = h('div', { class: 'field-error', hidden: true });
    const wrap = h('div', { class: 'field', dataset: { field: field.key } },
      h('label', {}, field.label, field.required && h('span', { class: 'req' }, ' *')),
      control.el,
      field.hint && h('div', { class: 'hint' }, field.hint),
      error);
    control.wrap = wrap;
    control.error = error;
    const picture = schema.pictures?.[field.key];
    if (picture) showsPicture(wrap, picture, field.label);
    if (field.section) {
      if (pendingHalf) {
        fieldEls.push(pendingHalf);
        pendingHalf = null;
      }
      fieldEls.push(h('div', { class: 'field-section' }, field.section));
    }
    if (field.half) {
      if (pendingHalf) {
        fieldEls.push(h('div', { class: 'field-row' }, pendingHalf, wrap));
        pendingHalf = null;
      } else {
        pendingHalf = wrap;
      }
    } else {
      if (pendingHalf) {
        fieldEls.push(pendingHalf);
        pendingHalf = null;
      }
      fieldEls.push(wrap);
    }
  }
  if (pendingHalf) fieldEls.push(pendingHalf);
  pendingHalf = null;
  placeExtra();
  extra?.ready?.(); // every field is built: the section can read them

  // Paste an address, a website or an email signature: Hangar looks it up and fills in the
  // fields that are still empty (main: lookup.js).
  function quickFill() {
    const area = h('textarea', { class: 'textarea quickfill-input', rows: 2, placeholder: 'e.g. “Acme Machine, 12 Main St, Leesburg, VA 20175”, or acme-machine.com, or a whole email signature' });
    const result = h('div', { class: 'quickfill-result' });
    const btn = h('button', { class: 'btn btn-sm btn-primary', type: 'button', title: 'Fill in (Ctrl+Enter)', onclick: () => run() }, icon('sparkle'), 'Fill in');
    async function run() {
      const text = area.value.trim();
      if (!text) {
        area.focus();
        return;
      }
      btn.disabled = true;
      btn.replaceChildren(icon('clock'), 'Looking it up…');
      result.replaceChildren();
      try {
        const r = await ctx.api.data.lookupVendor(text);
        const filled = [];
        for (const [key, value] of Object.entries(r.fields ?? {})) {
          const target = key === 'logoUrl' ? 'logo' : key;
          const control = controls.get(target);
          if (!control?.set || !value) continue;
          const now = control.get();
          if (Array.isArray(now) ? now.length : String(now ?? '').trim()) continue; // only fill what's empty
          control.set(value);
          const label = schema.fields.find((f) => f.key === target)?.label ?? target;
          filled.push(h('span', { class: 'chip chip-sec', title: `From ${r.found?.[key] ?? 'the lookup'}` }, label));
          control.wrap?.classList.add('just-filled');
          setTimeout(() => control.wrap?.classList.remove('just-filled'), 2600);
        }
        play(filled.length ? 'success' : 'click-soft');
        result.replaceChildren(
          filled.length ? h('div', { class: 'quickfill-filled' }, h('span', { class: 'faint' }, 'Filled in:'), ...filled) : h('span', { class: 'faint' }, 'Nothing new to fill in.'),
          ...(r.notes ?? []).map((n) => h('div', { class: 'faint quickfill-note' }, n)));
      } catch (err) {
        play('error');
        result.replaceChildren(h('span', { class: 'faint' }, `Couldn’t look it up: ${err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`));
      }
      btn.disabled = false;
      btn.replaceChildren(icon('sparkle'), 'Fill in');
    }
    area.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        run();
      }
    });
    const inner = [area, h('div', { class: 'quickfill-foot' }, result, btn)];
    const head = h('div', { class: 'quickfill-head' }, icon('sparkle'), h('b', {}, 'Fill in from an address, website or email signature'));
    if (isNew) return h('div', { class: 'quickfill' }, head, ...inner);
    return h('details', { class: 'quickfill' }, h('summary', {}, head), ...inner);
  }

  const meta = !isNew && h('div', { class: 'drawer-meta' },
    `Added by ${entry.createdBy ?? 'someone'} ${timeAgo(entry.createdAt)}`,
    entry.updatedAt !== entry.createdAt ? ` · last edited by ${entry.updatedBy ?? 'someone'} ${timeAgo(entry.updatedAt)}` : '');

  const collect = () => {
    const values = {};
    for (const [key, control] of controls) values[key] = control.get();
    return extra ? { ...values, ...extra.values() } : values;
  };
  const snapshot = (v) => JSON.stringify(Object.keys(v).sort().map((k) => {
    const x = v[k];
    return [k, Array.isArray(x) || (x && typeof x === 'object') ? x : x ?? ''];
  }));
  const initial = snapshot(collect());
  const dirty = () => snapshot(collect()) !== initial;

  const saveBtn = h('button', { class: 'btn btn-primary', type: 'button', title: 'Save (Ctrl+S)', onclick: () => save() }, icon('check'), isNew ? `Add ${schema.singular}` : 'Save changes');
  const deleteBtn = !isNew && h('button', { class: 'btn btn-danger', type: 'button', onclick: () => remove() }, icon('trash'), 'Delete');
  const cancelBtn = h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => drawer.requestClose() }, 'Cancel');

  const lead = isNew
    ? h('div', { class: 'page-icon', style: { width: '42px', height: '42px', borderRadius: '12px', '--sec': accent } }, icon('plus'))
    : h('div', { class: 'monogram', style: { '--h': hue(titleOf(entry)) } }, initials(titleOf(entry)));

  let isClosed = false;
  const own = !isNew && typeof actions === 'function' ? (actions(entry) ?? []) : [];
  const hint = own.find((a) => a.hint)?.hint;
  const actionBar = own.length ? h('div', { class: 'drawer-actions' },
    own.map((a) => h('button', {
      class: 'btn btn-sm', type: 'button', title: a.title ?? '',
      onclick: async () => {
        if (a.keepOpen) return a.onClick(entry);
        await drawer.requestClose();
        if (isClosed) a.onClick(entry);
        return undefined;
      },
    }, a.icon && icon(a.icon), a.label)),
    hint && h('span', { class: 'faint' }, hint)) : null;

  const drawer = openDrawer({
    title: isNew ? `New ${schema.singular}` : titleOf(entry) || `Untitled ${schema.singular}`,
    sub: isNew ? '' : schema.title,
    lead,
    accent,
    body: [actionBar, schema.quickFill && quickFill(), ...fieldEls, meta].filter(Boolean),
    foot: [deleteBtn, h('span', { class: 'spacer' }), cancelBtn, saveBtn],
    onClosed: () => { isClosed = true; },
    onRequestClose: async () => {
      if (!dirty()) return true;
      return confirmDialog({
        title: 'Discard your changes?',
        message: 'You have edits that haven’t been saved.',
        confirmLabel: 'Discard',
        cancelLabel: 'Keep editing',
        destructive: true,
      });
    },
  });

  drawer.el.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'Enter')) {
      e.preventDefault();
      save();
    }
  });
  if (watchers.length) {
    // a field changed (typed, picked, a tag added): tell the sections that follow other fields
    let queued = false;
    const tell = (e) => {
      if (extra?.el.contains(e.target) || queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        for (const fn of watchers) fn();
      });
    };
    for (const type of ['input', 'change', 'click']) drawer.el.addEventListener(type, tell);
  }

  const firstEmpty = schema.fields.find((f) => f.editor !== false && !start[f.key]) ?? schema.fields[0];
  setTimeout(() => (isNew ? controls.get(firstEmpty.key) : controls.get(schema.titleField))?.focus(), 80);

  let saving = false;
  async function save({ force = false } = {}) {
    if (saving) return;
    const values = collect();
    let firstBad = null;
    for (const field of schema.fields) {
      const control = controls.get(field.key);
      if (!control) continue; // not in the editor (editor: false)
      const bad = Boolean(field.required) && !String(values[field.key] ?? '').trim();
      control.error.hidden = !bad;
      control.error.textContent = bad ? `${field.label} is needed.` : '';
      control.input?.classList.toggle('invalid', bad);
      if (bad && !firstBad) firstBad = control;
    }
    if (firstBad) {
      play('error');
      firstBad.focus();
      return;
    }
    saving = true;
    saveBtn.disabled = true;
    try {
      const result = await ctx.store.save(schema.id, { ...(entry ? {} : keep), ...(entry ?? {}), ...values, id: entry?.id }, {
        expectedUpdatedAt: isNew ? undefined : entry.updatedAt,
        force,
      });
      if (result.conflict) {
        play('warning');
        const theirs = result.current;
        const choice = await choiceDialog({
          title: 'Someone else just saved this',
          iconName: 'alert',
          tone: 'warning',
          message: `${theirs.updatedBy ?? 'A teammate'} saved changes to “${titleOf(theirs)}” ${timeAgo(theirs.updatedAt)}, after you opened it.`,
          choices: [
            { label: 'Cancel', value: 'cancel', ghost: true },
            { label: 'See their version', value: 'theirs' },
            { label: 'Save mine anyway', value: 'mine', primary: true },
          ],
        });
        saving = false;
        saveBtn.disabled = false;
        if (choice === 'mine') return save({ force: true });
        if (choice === 'theirs') {
          drawer.close();
          openEditor({ schema, entry: theirs, ctx, onSaved, actions });
        }
        return;
      }
      if (!result.ok) throw new Error(result.message ?? 'The entry could not be saved.');
      play('save');
      flyPlane(saveBtn, { color: accent });
      const name = titleOf(result.entry);
      toast(isNew ? `Added ${name} — the whole team can see it now.` : `Saved ${name}.`, { tone: 'success' });
      drawer.close();
      onSaved?.(result.entry);
    } catch (err) {
      play('error');
      toast(`Couldn’t save: ${err.message}`, { tone: 'error', timeout: 7000 });
      saving = false;
      saveBtn.disabled = false;
    }
  }

  async function remove() {
    const name = titleOf(entry);
    const ok = await confirmDialog({
      title: `Delete ${name}?`,
      message: `It’s removed from the ${schema.plural} list. You can undo right after.`,
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (!ok) return;
    try {
      const result = await ctx.store.remove(schema.id, entry.id);
      if (!result.ok) throw new Error(result.message ?? 'It may already have been deleted.');
      play('delete');
      drawer.close();
      toast(`Deleted ${name}.`, {
        iconName: 'trash',
        timeout: 8000,
        action: {
          label: 'Undo',
          run: async () => {
            const restored = await ctx.store.restore(schema.id, entry.id);
            if (restored.ok) {
              play('undo');
              toast(`${name} is back.`, { tone: 'success' });
            }
          },
        },
      });
    } catch (err) {
      play('error');
      toast(`Couldn’t delete: ${err.message}`, { tone: 'error' });
    }
  }

  return drawer;
}

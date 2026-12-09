// A searchable, filterable, sortable, editable list (cards or table), built from a schema.
// Vendors and Approved Materials are both this component with different schemas.
import { append, h, highlight } from '../ui/dom.js';
import { icon, plane } from '../ui/icons.js';
import { openPopover } from '../ui/popups.js';
import { play } from '../core/sounds.js';
import { fieldOf, score } from '../core/schemas.js';
import { formatDate, hostOf, hue, initials, plural, timeAgo } from '../core/format.js';
import { freshness, markSeen, seenAt } from '../core/seen.js';
import { openEditor } from './record-editor.js';
import { logoOrMonogram, openViewer, standingBadge } from './record-viewer.js';
import { exportCsv, importCsv, importFile, pickAndImport } from './csv-import.js';

const UPDATED = { key: 'updatedAt', label: 'Updated', type: 'meta-date', table: '104px' };
const SORTABLE_TYPES = new Set(['text', 'select', 'date', 'rating', 'tags', 'meta-date', 'computed', 'email', 'phone']);

function loadJson(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
}

function saveJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // storage unavailable: preferences just don't persist
  }
}

function valuesOf(entry, field) {
  const raw = entry[field.key];
  if (Array.isArray(raw)) return raw.filter(Boolean).map(String);
  return raw === undefined || raw === null || raw === '' ? [] : [String(raw)];
}

function stars(n) {
  const v = Math.round(Number(n) || 0);
  return h('span', { class: 'stars', title: v ? `${v} of 5` : 'Not rated' },
    [1, 2, 3, 4, 5].map((i) => icon('star', i <= v ? '' : 'off')));
}

// actions: extra header buttons [{ label, icon, onClick, title }]
// editorActions(entry): buttons at the top of an entry's editor (record-editor.js openEditor actions)
// linkOf(entry): its link when it has none of its own (3D Print: a filament's store page)
// prepare(rows): the rows as the list shows them (Materials: approvals worked out for ones saved the old way)
// tableView(rows, tools): the list's own table instead of the plain one (Materials: approvals by species and age);
//   tools = { query, open, freshBadge, statusBadge, sort, setSort }
export function createRecordList(root, { schema, ctx, iconName, actions = [], editorActions = null, linkOf = null, prepare = null, tableView = null }) {
  const prep = (rows) => (prepare ? prepare(rows) : rows);
  const linkFor = (entry) => String(entry?.[schema.linkField] ?? '').trim() || (linkOf?.(entry) ?? '');
  const prefsKey = `hangar.list.${schema.id}`;
  const favKey = `hangar.favorites.${schema.id}`;
  const prefs = loadJson(prefsKey, {});
  const tagField = fieldOf(schema, schema.tagField);
  const statusField = schema.fields.find((f) => f.tones);
  const ratingField = schema.fields.find((f) => f.type === 'rating');
  const colorField = schema.fields.find((f) => f.type === 'color');
  const computed = (schema.computed ?? []).map((c) => ({ ...c, type: 'computed' }));
  // a stored field or a computed column
  const colOf = (key) => (key === 'updatedAt' ? UPDATED : fieldOf(schema, key) ?? computed.find((c) => c.key === key));
  const me = () => ctx.myName?.() || String(ctx.settings.displayName ?? '').trim() || ctx.info.osUser;
  let seen = seenAt(schema.id);
  let visible = false;

  const state = {
    rows: [],
    loaded: false,
    error: '',
    query: '',
    filters: new Map(),
    favoritesOnly: false,
    freshOnly: false,
    hideGone: Boolean(prefs.hideGone), // directory: leave out the ones that closed
    view: schema.views.includes(prefs.view) ? prefs.view : schema.defaultView,
    sort: prefs.sort ?? schema.defaultSort,
    sortBeforeSearch: null,
    favorites: new Set(loadJson(favKey, [])),
  };

  const persist = () => saveJson(prefsKey, { view: state.view, hideGone: state.hideGone, sort: state.sort.key === '_score' ? state.sortBeforeSearch ?? schema.defaultSort : state.sort });
  const gone = (r) => schema.standing && r[schema.standing.key] === 'Closed';

  // ---- static chrome ------------------------------------------------------------------
  const searchInput = h('input', {
    class: 'input',
    type: 'search',
    placeholder: schema.searchPlaceholder,
    'aria-label': `Search ${schema.plural}`,
  });
  const clearSearch = h('button', { class: 'icon-btn sm', type: 'button', title: 'Clear search', hidden: true, onclick: () => setQuery('') }, icon('x'));
  let searchTimer;
  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => setQuery(searchInput.value), 90);
  });
  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && searchInput.value) {
      e.stopPropagation();
      setQuery('');
    } else if (e.key === 'Enter') {
      const first = visibleRows()[0];
      if (first) open(first);
    }
  });

  const filterBar = h('div', { style: { display: 'contents' } });
  const favToggle = !schema.favorites ? null : h('button', {
    class: 'btn toggle-btn',
    type: 'button',
    title: 'Show only your starred ones',
    onclick: () => {
      state.favoritesOnly = !state.favoritesOnly;
      play(state.favoritesOnly ? 'toggle-on' : 'toggle-off');
      render();
    },
  }, icon('star'), 'Starred');
  const sortBtn = h('button', { class: 'btn', type: 'button', onclick: () => openSortMenu() });
  const viewSeg = h('div', { class: 'seg', role: 'tablist', 'aria-label': 'View' });
  const countEl = h('div', { class: 'count' });
  const activeFilters = h('div', { class: 'active-filters' });
  const results = h('div', { class: 'results' });
  const quickBar = schema.quick ? h('div', { class: `quick-bar${schema.quick.tiles ? ' tiles' : ''}`, role: 'group', 'aria-label': schema.quick.label ?? 'Quick filters' }) : null;
  const freshBtn = h('button', {
    class: 'btn toggle-btn fresh-btn',
    type: 'button',
    hidden: true,
    title: 'Show what teammates added or changed since you last looked',
    onclick: () => {
      state.freshOnly = !state.freshOnly;
      play(state.freshOnly ? 'toggle-on' : 'toggle-off');
      render();
    },
  });

  const headActions = h('div', { class: 'page-actions' },
    actions.map((a) => h('button', { class: 'btn btn-ghost', type: 'button', title: a.title ?? '', onclick: a.onClick }, a.icon && icon(a.icon), a.label)),
    h('button', { class: 'btn btn-ghost', type: 'button', title: 'Import an Excel workbook or CSV', onclick: () => pickAndImport({ schema, ctx }) }, icon('upload'), 'Import Excel / CSV'),
    h('button', { class: 'btn btn-ghost', type: 'button', title: 'Export what is shown to a CSV file', onclick: () => exportCsv({ schema, rows: visibleRows(), ctx }) }, icon('download'), 'Export'),
    h('button', { class: 'btn btn-primary', type: 'button', title: `Add a ${schema.singular} (Ctrl+N)`, onclick: () => add() }, icon('plus'), `Add ${schema.singular}`));

  append(root, [
    h('header', { class: 'page-head' },
      h('div', { class: 'page-icon' }, icon(iconName)),
      h('div', { class: 'page-title' }, h('h1', {}, schema.title), h('p', {}, schema.description)),
      headActions),
    schema.notice && h('div', { class: `notice ${schema.notice.tone ?? ''}` },
      icon(schema.notice.icon ?? 'info'),
      h('div', { class: 'notice-body' }, h('b', {}, schema.notice.title), h('p', {}, schema.notice.text))),
    quickBar,
    h('div', { class: 'toolbar' },
      h('div', { class: 'search' }, icon('search'), searchInput, clearSearch),
      filterBar,
      favToggle,
      freshBtn,
      sortBtn,
      schema.views.length > 1 && viewSeg,
      countEl),
    activeFilters,
    results,
  ]);

  // ---- state changes ----------------------------------------------------------------------
  function setQuery(q) {
    const had = Boolean(state.query.trim());
    state.query = q;
    if (searchInput.value !== q) searchInput.value = q;
    const has = Boolean(q.trim());
    if (has && !had && state.sort.key !== '_score') {
      state.sortBeforeSearch = state.sort;
      state.sort = { key: '_score', dir: 'desc' };
    } else if (!has && had && state.sort.key === '_score') {
      state.sort = state.sortBeforeSearch ?? schema.defaultSort;
      state.sortBeforeSearch = null;
    }
    render();
  }

  function setSort(key) {
    if (state.sort.key === key) {
      state.sort = { key, dir: state.sort.dir === 'asc' ? 'desc' : 'asc' };
    } else {
      const field = colOf(key);
      const startDesc = field && (field.type === 'rating' || field.type === 'date' || field.type === 'meta-date');
      state.sort = { key, dir: startDesc ? 'desc' : 'asc' };
    }
    if (key !== '_score') state.sortBeforeSearch = null;
    persist();
    play('click-soft');
    render();
  }

  function toggleFilter(key, value) {
    const set = state.filters.get(key) ?? new Set();
    if (set.has(value)) set.delete(value);
    else set.add(value);
    if (set.size) state.filters.set(key, set);
    else state.filters.delete(key);
    render();
  }

  function clearAll() {
    state.filters.clear();
    state.favoritesOnly = false;
    state.freshOnly = false;
    setQuery('');
  }

  function toggleFavorite(entry, btn) {
    if (state.favorites.has(entry.id)) state.favorites.delete(entry.id);
    else state.favorites.add(entry.id);
    saveJson(favKey, [...state.favorites]);
    const on = state.favorites.has(entry.id);
    play(on ? 'toggle-on' : 'toggle-off');
    if (btn) {
      btn.classList.toggle('on', on);
      btn.classList.remove('pop');
      void btn.offsetWidth;
      if (on) btn.classList.add('pop');
    }
    if (state.favoritesOnly) render();
  }

  // ---- derived rows -----------------------------------------------------------------------
  // Every word has to match somewhere. For lists with a place, a word may also match the short
  // "City, ST" label, so "anodizing MD" finds anodizers in Maryland.
  function matchScore(entry, q) {
    const whole = score(schema, entry, q);
    if (whole || !schema.place) return whole;
    const place = schema.place(entry).toLowerCase();
    let total = 0;
    for (const word of q.toLowerCase().split(/[\s,]+/).filter(Boolean)) {
      const bare = word.replace(/[^a-z0-9]/g, '');
      const inPlace = bare && new RegExp(`(^|[^a-z])${bare}($|[^a-z])`).test(place) ? 2 : 0;
      const s = Math.max(score(schema, entry, word), inPlace);
      if (!s) return 0;
      total += s;
    }
    return total;
  }

  function compareValues(a, b, type) {
    if (type === 'rating') return (Number(a) || 0) - (Number(b) || 0);
    return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
  }

  function sortValue(entry, key) {
    if (key === 'updatedAt') return entry.updatedAt ?? '';
    const field = colOf(key);
    if (field?.type === 'computed') return field.get(entry) ?? '';
    const raw = entry[key];
    if (Array.isArray(raw)) return raw.join(', ');
    return raw ?? (field?.type === 'rating' ? 0 : '');
  }

  function visibleRows() {
    let rows = state.rows;
    for (const [key, set] of state.filters) {
      const field = fieldOf(schema, key);
      rows = rows.filter((r) => valuesOf(r, field).some((v) => set.has(v)));
    }
    if (state.favoritesOnly) rows = rows.filter((r) => state.favorites.has(r.id));
    if (state.freshOnly) rows = rows.filter((r) => freshness(r, seen, me()));
    if (state.hideGone && state.view === 'directory') rows = rows.filter((r) => !gone(r));
    const q = state.query.trim();
    const scored = rows.map((r) => ({ r, s: q ? matchScore(r, q) : 1 })).filter((x) => x.s > 0);
    const { key, dir } = state.sort;
    const sign = dir === 'desc' ? -1 : 1;
    const byTitle = (a, b) => compareValues(a.r[schema.titleField] ?? '', b.r[schema.titleField] ?? '');
    if (key === '_score') {
      scored.sort((a, b) => b.s - a.s || byTitle(a, b));
    } else {
      const field = colOf(key);
      scored.sort((a, b) => {
        const va = sortValue(a.r, key);
        const vb = sortValue(b.r, key);
        const ea = va === '' || va === 0;
        const eb = vb === '' || vb === 0;
        if (ea !== eb) return ea ? 1 : -1; // empty values always last
        return sign * compareValues(va, vb, field?.type) || byTitle(a, b);
      });
    }
    return scored.map((x) => x.r);
  }

  // ---- rendering ------------------------------------------------------------------------------
  function renderFilterButtons() {
    const filterFields = schema.fields.filter((f) => f.filter);
    filterBar.replaceChildren(...filterFields.map((field) => {
      const n = state.filters.get(field.key)?.size ?? 0;
      const btn = h('button', { class: `btn filter-btn${n ? ' active' : ''}`, type: 'button' },
        icon('filter'), field.label, n ? h('span', { class: 'n' }, n) : null, icon('down', 'chev'));
      btn.addEventListener('click', () => openFilterMenu(field, btn));
      return btn;
    }));
  }

  function openFilterMenu(field, anchor) {
    const counts = new Map();
    for (const row of state.rows) for (const v of valuesOf(row, field)) counts.set(v, (counts.get(v) ?? 0) + 1);
    const values = [...new Set([...(field.options ?? []), ...counts.keys()])];
    const list = h('div', {});
    let filterText = '';
    const draw = () => {
      const selected = state.filters.get(field.key) ?? new Set();
      const shown = values.filter((v) => !filterText || v.toLowerCase().includes(filterText));
      list.replaceChildren();
      append(list, [
        ...shown.map((v) => h('button', {
          class: `popover-item${selected.has(v) ? ' on' : ''}`,
          type: 'button',
          onclick: () => {
            toggleFilter(field.key, v);
            draw();
          },
        },
        h('span', { class: 'check' }, icon('check')),
        field.emoji?.[v] && h('span', { class: 'emoji' }, field.emoji[v]),
        v,
        h('span', { class: 'n' }, counts.get(v) ?? 0))),
        !shown.length && h('div', { class: 'popover-empty' }, 'Nothing matches'),
        selected.size ? h('div', { class: 'popover-sep' }) : null,
        selected.size ? h('button', {
          class: 'popover-item',
          type: 'button',
          onclick: () => {
            state.filters.delete(field.key);
            render();
            draw();
          },
        }, h('span', { class: 'check', style: { border: 0 } }, icon('x')), `Clear ${field.label.toLowerCase()}`) : null,
      ]);
    };
    const content = [
      values.length > 8 && h('div', { class: 'popover-search' }, h('input', {
        class: 'input',
        type: 'search',
        placeholder: `Find a ${field.label.toLowerCase()}…`,
        oninput: (e) => {
          filterText = e.target.value.trim().toLowerCase();
          draw();
        },
      })),
      list,
    ];
    draw();
    const pop = openPopover(anchor, content);
    pop.el.style.setProperty('--sec', `var(--c-${schema.section})`);
    pop.el.querySelector('input')?.focus();
  }

  function sortableFields() {
    const fields = schema.fields.filter((f) => (f.sortable ?? SORTABLE_TYPES.has(f.type)) && (f.table || f.filter || f.key === schema.titleField || f.type === 'rating'));
    return [...fields, ...computed, UPDATED];
  }

  function sortLabel() {
    if (state.sort.key === '_score') return 'Best match';
    return colOf(state.sort.key)?.label ?? 'Name';
  }

  // ---- quick filters (tiles for the vivarium headings, or the most used categories) -------
  function renderQuick() {
    if (!quickBar) return;
    // the directory has its own list of categories down the side
    quickBar.hidden = state.view === 'directory' && Boolean(schema.directory);
    if (quickBar.hidden) return;
    const q = schema.quick;
    const countOf = (key, value) => state.rows.filter((r) => valuesOf(r, fieldOf(schema, key)).includes(value)).length;
    if (q.tiles) {
      quickBar.replaceChildren(...q.tiles.map((t) => {
        const field = fieldOf(schema, t.key);
        const on = state.filters.get(t.key)?.has(t.value) ?? false;
        const n = countOf(t.key, t.value);
        return h('button', {
          class: `quick-tile${on ? ' on' : ''}${t.tone ? ` tone-${t.tone}` : ''}`,
          type: 'button',
          'aria-pressed': String(on),
          title: on ? 'Click to show everything again' : `Show only: ${t.label ?? t.value}`,
          onclick: () => {
            play('click-soft');
            toggleFilter(t.key, t.value);
          },
        },
        h('span', { class: 'quick-emoji', 'aria-hidden': 'true' }, t.emoji ?? field?.emoji?.[t.value] ?? '•'),
        h('span', { class: 'quick-text' },
          h('span', { class: 'quick-label' }, t.label ?? t.value, h('span', { class: 'quick-n' }, n)),
          h('span', { class: 'quick-sub' }, t.text)));
      }));
      return;
    }
    const field = fieldOf(schema, q.key);
    const counts = new Map();
    for (const row of state.rows) for (const v of valuesOf(row, field)) counts.set(v, (counts.get(v) ?? 0) + 1);
    const top = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, q.top ?? 10);
    const selected = state.filters.get(q.key) ?? new Set();
    quickBar.replaceChildren(...[
      h('span', { class: 'quick-caption' }, q.label ?? field.label),
      ...top.map(([v, n]) => h('button', {
        class: `quick-chip${selected.has(v) ? ' on' : ''}`,
        type: 'button',
        'aria-pressed': String(selected.has(v)),
        onclick: () => {
          play('click-soft');
          toggleFilter(q.key, v);
        },
      }, v, h('span', { class: 'n' }, n))),
      counts.size > top.length ? h('button', { class: 'quick-chip more', type: 'button', onclick: (e) => openFilterMenu(field, e.currentTarget) }, `All ${counts.size}…`) : null,
    ].filter(Boolean));
  }

  function openSortMenu() {
    const items = [];
    if (state.query.trim()) {
      items.push(h('button', {
        class: `popover-item${state.sort.key === '_score' ? ' on' : ''}`,
        type: 'button',
        onclick: () => {
          state.sort = { key: '_score', dir: 'desc' };
          pop.close();
          render();
        },
      }, h('span', { class: 'check' }, icon('check')), 'Best match'));
      items.push(h('div', { class: 'popover-sep' }));
    }
    for (const field of sortableFields()) {
      const on = state.sort.key === field.key;
      items.push(h('button', {
        class: `popover-item${on ? ' on' : ''}`,
        type: 'button',
        onclick: () => {
          setSort(field.key);
          pop.close();
        },
      }, h('span', { class: 'check' }, icon('check')), field.label,
      on && h('span', { class: 'n' }, icon(state.sort.dir === 'asc' ? 'up' : 'down'))));
    }
    const pop = openPopover(sortBtn, items);
    pop.el.style.setProperty('--sec', `var(--c-${schema.section})`);
  }

  function renderToolbar(visible) {
    renderFilterButtons();
    renderQuick();
    clearSearch.hidden = !state.query;
    favToggle?.classList.toggle('on', state.favoritesOnly);
    const fresh = state.rows.filter((r) => freshness(r, seen, me())).length;
    freshBtn.hidden = !fresh && !state.freshOnly;
    freshBtn.classList.toggle('on', state.freshOnly);
    freshBtn.replaceChildren(h('span', { class: 'fresh-dot', 'aria-hidden': 'true' }), `${fresh} new since you looked`);
    sortBtn.replaceChildren(icon(state.sort.dir === 'asc' || state.sort.key === '_score' ? 'up' : 'down'), `Sort: ${sortLabel()}`);
    sortBtn.hidden = state.view === 'table' && state.sort.key !== '_score';
    const VIEW = { directory: ['list', 'Directory'], cards: ['grid', 'Cards'], table: ['rows', 'Table'] };
    viewSeg.replaceChildren(...schema.views.map((v) => h('button', {
      type: 'button',
      class: state.view === v ? 'on' : '',
      role: 'tab',
      'aria-selected': String(state.view === v),
      title: VIEW[v][1],
      onclick: () => {
        if (state.view === v) return;
        state.view = v;
        persist();
        play('click-soft');
        render();
      },
    }, icon(VIEW[v][0]), VIEW[v][1])));
    const total = state.rows.length;
    countEl.replaceChildren(visible.length === total
      ? h('span', {}, h('b', {}, total), ` ${total === 1 ? schema.singular : schema.plural}`)
      : h('span', {}, h('b', {}, visible.length), ` of ${total} ${schema.plural}`));

    const chips = [];
    for (const [key, set] of state.filters) {
      const field = fieldOf(schema, key);
      for (const v of set) {
        chips.push(h('span', { class: 'chip chip-sec' },
          `${field.label}: `, field.emoji?.[v] && h('span', { class: 'emoji' }, field.emoji[v]), v,
          h('button', { class: 'x', type: 'button', title: 'Remove filter', onclick: () => toggleFilter(key, v) }, icon('x'))));
      }
    }
    if (state.favoritesOnly) {
      chips.push(h('span', { class: 'chip chip-sec' }, 'Starred only',
        h('button', { class: 'x', type: 'button', onclick: () => { state.favoritesOnly = false; render(); } }, icon('x'))));
    }
    if (state.freshOnly) {
      chips.push(h('span', { class: 'chip chip-sec' }, 'New since you looked',
        h('button', { class: 'x', type: 'button', onclick: () => { state.freshOnly = false; render(); } }, icon('x'))));
    }
    if (chips.length > 1) chips.push(h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: clearAll }, 'Clear all'));
    activeFilters.replaceChildren(...chips);
  }

  function tagChips(entry, max = 4) {
    if (!tagField) return [];
    const values = valuesOf(entry, tagField);
    const chips = values.slice(0, max).map((v) => h('span', { class: tagField.emoji ? 'chip chip-sec' : 'chip' },
      tagField.emoji?.[v] && h('span', { class: 'emoji' }, tagField.emoji[v]), highlight(v, state.query)));
    if (values.length > max) chips.push(h('span', { class: 'chip' }, `+${values.length - max}`));
    return chips;
  }

  function statusBadge(entry) {
    const v = statusField && entry[statusField.key];
    if (!v) return null;
    return h('span', { class: `badge tone-${statusField.tones[v] ?? 'neutral'}` }, v);
  }

  function linkButton(entry) {
    const url = linkFor(entry);
    if (!url) return null;
    return h('button', {
      class: 'btn btn-sm',
      type: 'button',
      title: url,
      onclick: (e) => {
        e.stopPropagation();
        ctx.api.shell.openExternal(url);
      },
    }, icon(schema.linkIcon ?? 'external'), schema.linkLabel ?? (schema.linkField === 'website' ? 'Open site' : 'Open link'));
  }

  function favButton(entry, small = true) {
    if (!schema.favorites) return null;
    const btn = h('button', {
      class: `icon-btn${small ? ' sm' : ''} fav-btn${state.favorites.has(entry.id) ? ' on' : ''}`,
      type: 'button',
      title: 'Star (only for you)',
      onclick: (e) => {
        e.stopPropagation();
        toggleFavorite(entry, btn);
      },
    }, icon('star'));
    return btn;
  }

  function freshBadge(entry) {
    const kind = freshness(entry, seen, me());
    if (!kind) return null;
    const who = kind === 'new' ? entry.createdBy : entry.updatedBy;
    return h('span', { class: `fresh-badge ${kind}`, title: `${kind === 'new' ? 'Added' : 'Changed'} by ${who ?? 'a teammate'} ${timeAgo(kind === 'new' ? entry.createdAt : entry.updatedAt)}` },
      kind === 'new' ? 'New' : 'Updated');
  }

  function mailButton(entry, small = false) {
    const email = schema.contact && String(entry[schema.contact.email] ?? '').split(/[;,\s]+/).find((x) => x.includes('@'));
    if (!email) return null;
    return h('button', {
      class: small ? 'icon-btn sm' : 'btn btn-sm',
      type: 'button',
      title: `Email ${email}`,
      onclick: (e) => {
        e.stopPropagation();
        ctx.api.shell.openExternal(`mailto:${email}`);
      },
    }, icon('mail'), small ? null : 'Email');
  }

  function contactLine(entry) {
    if (!schema.contact) return null;
    const name = entry[schema.contact.name];
    const phone = entry[schema.contact.phone];
    if (!name && !phone) return null;
    return h('div', { class: 'rcard-contact', title: [name, phone, entry[schema.contact.email]].filter(Boolean).join(' · ') },
      icon('user'), h('span', {}, highlight([name, phone].filter(Boolean).join(' · '), state.query)));
  }

  function card(entry, i) {
    const title = entry[schema.titleField] || `Untitled ${schema.singular}`;
    const place = schema.place?.(entry);
    const sub = [entry[schema.subtitleField], place, !place && schema.linkInSub !== false && entry[schema.linkField] && hostOf(entry[schema.linkField])].filter(Boolean).join(' · ');
    const body = entry[schema.bodyField] || (schema.bodyFallback && entry[schema.bodyFallback]);
    const contact = contactLine(entry);
    return h('article', {
      class: `rcard${freshness(entry, seen, me()) ? ' is-fresh' : ''}`,
      tabindex: 0,
      style: { '--i': Math.min(i, 30) },
      onclick: () => open(entry),
      onkeydown: (e) => { if (e.key === 'Enter') open(entry); },
    },
    h('div', { class: 'rcard-head' },
      colorField && entry[colorField.key]
        ? h('div', { class: 'monogram swatch-mono', style: { background: entry[colorField.key] } })
        : schema.logoField ? logoOrMonogram(entry, schema, { size: 42 }) : h('div', { class: 'monogram', style: { '--h': hue(title) } }, initials(title)),
      h('div', { style: { flex: '1', minWidth: '0' } },
        h('div', { class: 'rcard-title' }, h('span', { class: 'rcard-title-text' }, highlight(title, state.query)), freshBadge(entry)),
        sub && h('div', { class: 'rcard-sub' }, highlight(sub, state.query))),
      standingBadge(entry, schema),
      statusBadge(entry),
      favButton(entry)),
    body && h('div', { class: 'rcard-body' }, highlight(body, state.query)),
    tagChips(entry).length ? h('div', { class: 'rcard-tags' }, tagChips(entry)) : null,
    h('div', { class: 'rcard-foot' },
      contact ?? (ratingField && entry[ratingField.key] ? stars(entry[ratingField.key]) : h('span', { class: 'faint', style: { fontSize: '12px' } }, `Edited ${timeAgo(entry.updatedAt)}`)),
      h('span', { class: 'spacer' }),
      mailButton(entry, true),
      linkButton(entry)));
  }

  function cell(field, entry) {
    const value = field.type === 'computed' ? field.get(entry) : entry[field.key];
    if (field.key === schema.titleField) {
      return h('div', { class: 'dt-cell dt-title', title: value ?? '' },
        h('span', { class: 'dt-title-text' }, highlight(value || `Untitled ${schema.singular}`, state.query)), freshBadge(entry));
    }
    switch (field.type) {
      case 'computed':
        return h('div', { class: 'dt-cell muted', title: value ?? '' }, highlight(value ?? '', state.query));
      case 'email':
      case 'phone':
        return h('div', { class: 'dt-cell muted', title: value ?? '' }, highlight(value ?? '', state.query));
      case 'meta-date':
        return h('div', { class: 'dt-cell faint', title: `${entry.updatedBy ?? ''} · ${entry.updatedAt ?? ''}` }, timeAgo(entry.updatedAt));
      case 'rating':
        return h('div', { class: 'dt-cell' }, stars(value));
      case 'color':
        return h('div', { class: 'dt-cell', style: { display: 'flex', alignItems: 'center', gap: '8px' } },
          value && h('span', { class: 'swatch', style: { background: value } }), h('span', { class: 'faint' }, value ?? ''));
      case 'date':
        return h('div', { class: 'dt-cell muted' }, formatDate(value));
      case 'tags': {
        const values = valuesOf(entry, field);
        return h('div', { class: 'dt-cell wrap' }, values.slice(0, 4).map((v) => h('span', { class: field.emoji ? 'chip chip-sec' : 'chip' },
          field.emoji?.[v] && h('span', { class: 'emoji' }, field.emoji[v]), v)), values.length > 4 ? h('span', { class: 'chip' }, `+${values.length - 4}`) : null);
      }
      case 'select':
        if (field.tones && value) return h('div', { class: 'dt-cell' }, h('span', { class: `badge tone-${field.tones[value] ?? 'neutral'}` }, value));
        return h('div', { class: 'dt-cell muted', title: value ?? '' }, highlight(value ?? '', state.query));
      case 'longtext':
        return h('div', { class: 'dt-cell clamp', title: value ?? '' }, highlight(value ?? '', state.query));
      case 'url':
        return h('div', { class: 'dt-cell muted' }, value ? hostOf(value) : '');
      default:
        return h('div', { class: 'dt-cell', title: value ?? '' }, highlight(value ?? '', state.query));
    }
  }

  function tableColumns() {
    // hideEmpty: leave the column out until someone fills it in
    const cols = schema.fields.filter((f) => f.table && (!f.hideEmpty || state.rows.some((r) => valuesOf(r, f).length)));
    for (const c of computed) {
      const at = cols.findIndex((f) => f.key === c.after);
      cols.splice(at >= 0 ? at + 1 : cols.length, 0, c);
    }
    return [...cols, UPDATED];
  }

  function table(rows) {
    const cols = tableColumns();
    const template = `${cols.map((c) => c.table).join(' ')} ${schema.contact ? 96 : 84}px`;
    const sortable = new Set(sortableFields().map((f) => f.key));
    const head = h('div', { class: 'dt-row dt-head', style: { '--cols': template }, role: 'row' },
      cols.map((c) => h('div', { class: 'dt-cell', role: 'columnheader' },
        sortable.has(c.key)
          ? h('button', { class: `sort-btn${state.sort.key === c.key ? ' on' : ''}`, type: 'button', onclick: () => setSort(c.key) },
            c.label, icon(state.sort.key === c.key && state.sort.dir === 'desc' ? 'down' : 'up'))
          : c.label)),
      h('div', { class: 'dt-cell' }));
    const body = rows.map((entry, i) => h('div', {
      class: `dt-row${statusField && statusField.tones?.[entry[statusField.key]] === 'danger' ? ' dt-dim' : ''}`,
      role: 'row',
      tabindex: 0,
      style: { '--cols': template, '--i': Math.min(i, 30) },
      // (cells can be selected to copy: a click that ends a selection doesn't open the entry)
      onclick: () => { if (!String(window.getSelection?.() ?? '').trim()) open(entry); },
      onkeydown: (e) => { if (e.key === 'Enter') open(entry); },
    },
    cols.map((c) => cell(c, entry)),
    h('div', { class: 'dt-cell dt-actions' },
      mailButton(entry, true),
      linkFor(entry) && h('button', {
        class: 'icon-btn sm',
        type: 'button',
        title: schema.linkLabel ? `${schema.linkLabel}: ${linkFor(entry)}` : linkFor(entry),
        onclick: (e) => { e.stopPropagation(); ctx.api.shell.openExternal(linkFor(entry)); },
      }, icon(schema.linkIcon ?? 'external')),
      favButton(entry))));
    return h('div', { class: 'dtable', role: 'table' }, head, body);
  }

  // ---- directory: what they do down the side, one easy-to-scan line per entry -----------------------
  function directory(rows) {
    const d = schema.directory;
    const key = d.groupKey;
    const field = fieldOf(schema, key);
    // counts with every other filter applied (so they add up to what you'd see)
    const chosen = state.filters.get(key);
    state.filters.delete(key);
    const base = visibleRows();
    if (chosen) state.filters.set(key, chosen);
    const counts = new Map();
    for (const r of base) for (const v of valuesOf(r, field)) counts.set(v, (counts.get(v) ?? 0) + 1);
    const pick = (v) => {
      if (v === null) state.filters.delete(key);
      else state.filters.set(key, new Set([v]));
      play('click-soft');
      render();
      root.closest('.view')?.scrollTo({ top: 0 });
    };
    const navItem = (label, n, on, onclick) => h('button', { type: 'button', class: `dir-nav-item${on ? ' on' : ''}`, onclick }, h('span', {}, label), h('span', { class: 'n' }, n));
    const closed = state.rows.filter(gone).length;
    const nav = h('nav', { class: 'dir-nav', 'aria-label': d.label },
      h('div', { class: 'dir-nav-title' }, d.label),
      navItem('Everything', base.length, !chosen?.size, () => pick(null)),
      [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([v, n]) => navItem(v, n, chosen?.size === 1 && chosen.has(v), () => pick(v))),
      closed > 0 && h('label', { class: 'dir-toggle' },
        h('input', { type: 'checkbox', checked: state.hideGone, onchange: (e) => { state.hideGone = e.target.checked; persist(); render(); } }),
        `Hide the ${closed} that closed`));

    const byName = state.sort.key === schema.titleField && !state.query.trim();
    const items = [];
    let letter = null;
    rows.forEach((entry, i) => {
      if (byName) {
        const first = String(entry[schema.titleField] ?? '').trim().charAt(0).toUpperCase();
        const L = /[A-Z]/.test(first) ? first : '#';
        if (L !== letter) {
          letter = L;
          items.push(h('div', { class: 'dir-letter' }, L));
        }
      }
      items.push(dirRow(entry, i));
    });
    return h('div', { class: 'directory' }, nav, h('div', { class: 'dir-list' }, items));
  }

  function dirRow(entry, i) {
    const title = entry[schema.titleField] || `Untitled ${schema.singular}`;
    const about = entry[schema.bodyField] || (schema.bodyFallback && entry[schema.bodyFallback]) || entry.notes || '';
    const place = schema.place?.(entry);
    const tags = tagField ? valuesOf(entry, tagField) : [];
    const site = entry[schema.linkField];
    return h('article', {
      class: `dir-row${gone(entry) ? ' gone' : ''}${freshness(entry, seen, me()) ? ' is-fresh' : ''}`,
      tabindex: 0,
      style: { '--i': Math.min(i, 24) },
      onclick: () => open(entry),
      onkeydown: (e) => { if (e.key === 'Enter') open(entry); },
    },
    logoOrMonogram(entry, schema, { size: 40 }),
    h('div', { class: 'dir-main' },
      h('div', { class: 'dir-title' }, h('span', { class: 'dir-name' }, highlight(title, state.query)), freshBadge(entry), statusBadge(entry), standingBadge(entry, schema)),
      about ? h('div', { class: 'dir-about' }, highlight(about, state.query)) : h('div', { class: 'dir-about faint' }, 'Nothing written about them yet.'),
      tags.length > 0 && h('div', { class: 'dir-tags' }, tags.slice(0, 5).map((t) => h('span', { class: 'chip' }, highlight(t, state.query))), tags.length > 5 ? h('span', { class: 'chip' }, `+${tags.length - 5}`) : null)),
    h('div', { class: 'dir-side' },
      place && h('div', { class: 'dir-place', title: place }, icon('pin'), highlight(place, state.query)),
      h('div', { class: 'dir-actions' },
        site && h('button', { class: 'icon-btn sm', type: 'button', title: `Open ${hostOf(site)}`, onclick: (e) => { e.stopPropagation(); ctx.api.shell.openExternal(site); } }, icon('external')),
        mailButton(entry, true),
        favButton(entry))));
  }

  function emptyArt() {
    return h('div', { class: 'empty-art' },
      h('img', { class: 'logo-mark only-dark', src: '/assets/brand/jet-logo-one-color-white.svg', alt: '' }),
      h('img', { class: 'logo-mark only-light', src: '/assets/brand/jet-logo-one-color.svg', alt: '' }),
      plane('plane-float'));
  }

  function renderResults(rows) {
    const scrollParent = root.closest('.view');
    const keep = scrollParent?.scrollTop ?? 0;
    if (!state.loaded) {
      results.replaceChildren(h('div', { class: 'empty' }, h('p', {}, `Loading ${schema.plural}…`)));
      return;
    }
    if (state.error) {
      results.replaceChildren(h('div', { class: 'empty' }, h('h3', {}, `Couldn’t read the ${schema.plural} list`), h('p', {}, state.error)));
      return;
    }
    if (!state.rows.length && document.body.classList.contains('offline')) {
      results.replaceChildren(h('div', { class: 'empty' },
        emptyArt(),
        h('h3', {}, `The ${schema.plural} will show once the team folder is back`),
        h('p', {}, 'Can’t reach the team lists folder. Connect to the Janelia network or VPN.')));
      return;
    }
    if (!state.rows.length) {
      results.replaceChildren(h('div', { class: 'empty' },
        emptyArt(),
        h('h3', {}, `No ${schema.plural} yet`),
        h('p', {}, schema.emptyText),
        h('div', { class: 'actions' },
          h('button', { class: 'btn btn-primary', type: 'button', onclick: () => add() }, icon('plus'), `Add the first ${schema.singular}`),
          h('button', { class: 'btn', type: 'button', onclick: () => pickAndImport({ schema, ctx }) }, icon('upload'), 'Import Excel / CSV')),
        null));
      return;
    }
    if (!rows.length) {
      const q = state.query.trim();
      results.replaceChildren(h('div', { class: 'empty' },
        emptyArt(),
        h('h3', {}, q ? `Nothing matches “${q}”` : 'Nothing matches these filters'),
        h('p', {}, q ? `Know where to get it? Add it so the next person finds it.` : 'Try removing a filter.'),
        h('div', { class: 'actions' },
          q && h('button', { class: 'btn btn-primary', type: 'button', onclick: () => add({ [schema.titleField]: q }) }, icon('plus'), `Add “${q}” as a ${schema.singular}`),
          h('button', { class: 'btn', type: 'button', onclick: clearAll }, 'Clear search and filters'))));
      return;
    }
    const tools = { query: state.query, open, freshBadge, statusBadge, sort: state.sort, setSort };
    results.replaceChildren(state.view === 'table' ? (tableView ? tableView(rows, tools) : table(rows)) : state.view === 'directory' && schema.directory ? directory(rows) : h('div', { class: 'cards' }, rows.map(card)));
    if (scrollParent) scrollParent.scrollTop = keep;
  }

  function render() {
    const rows = state.loaded ? visibleRows() : [];
    renderToolbar(rows);
    renderResults(rows);
  }

  // ---- actions ------------------------------------------------------------------------------
  function open(entry) {
    play('click-soft');
    if (schema.viewer) openViewer({ schema, entry, ctx });
    else openEditor({ schema, entry, ctx, actions: editorActions });
  }

  function add(prefill = {}) {
    const fromFilters = {};
    for (const [key, set] of state.filters) {
      const field = fieldOf(schema, key);
      if (set.size === 1) fromFilters[key] = field.type === 'tags' ? [...set] : [...set][0];
    }
    openEditor({ schema, entry: null, prefill: { ...fromFilters, ...prefill }, ctx });
  }

  async function load() {
    try {
      state.rows = prep(await ctx.store.all(schema.id));
      state.error = '';
    } catch (err) {
      state.error = err.message;
    }
    state.loaded = true;
    render();
  }

  ctx.store.on(({ list }) => {
    if (list !== schema.id) return;
    state.rows = prep(ctx.store.peek(list));
    state.loaded = true;
    render();
  });

  if (ctx.store.has(schema.id)) {
    state.rows = prep(ctx.store.peek(schema.id));
    state.loaded = true;
  }
  render();
  load();

  // Leaving the list counts as having looked: the "New" marks clear next time.
  const leave = () => {
    if (!visible) return;
    visible = false;
    markSeen(schema.id);
    seen = seenAt(schema.id);
    ctx.updateBadges?.();
    if (state.freshOnly) state.freshOnly = false;
  };
  window.addEventListener('beforeunload', leave);

  return {
    onShow: () => {
      visible = true;
    },
    onHide: () => {
      leave();
      render();
    },
    focusSearch: () => {
      searchInput.focus();
      searchInput.select();
    },
    add,
    open: (id) => {
      const entry = state.rows.find((r) => r.id === id);
      if (entry) open(entry);
    },
    search: (q) => setQuery(q),
    importText: (text, fileName) => importCsv({ schema, text, fileName, ctx }),
    importFile: (file) => importFile({ schema, file, ctx }),
    count: () => state.rows.length,
    // after something prepare() reads has changed (Materials: the species list)
    refresh: () => {
      state.rows = prep(ctx.store.peek(schema.id));
      render();
    },
    rows: () => state.rows,
    summary: () => plural(state.rows.length, schema.singular, schema.plural),
  };
}

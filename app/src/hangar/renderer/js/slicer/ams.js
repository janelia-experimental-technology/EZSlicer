// AMS trays as colored spools: what's loaded in each slot of each AMS (and the external
// spools). On a two-nozzle printer (H2D) every AMS feeds one nozzle, so they're shown under
// the left and right nozzle, the way they sit on the printer.
import { h } from '../ui/dom.js';

// AMS A, B, C, D as on the printer's screen (AMS HT units have ids from 128)
export const amsLetter = (id) => (id >= 128 ? `HT${id - 127}` : String.fromCharCode(65 + (Number(id) || 0)));
export const sideName = (side) => (side ? `${side[0].toUpperCase()}${side.slice(1)}` : '');
export const twoNozzles = (status) => (status?.nozzles?.length ?? 0) > 1;

export function slotLabel(t, status) {
  if (t.external) return twoNozzles(status) ? `Ext ${t.nozzle === 1 ? 'L' : 'R'}` : 'Ext';
  return `${amsLetter(t.ams ?? 0)}${(t.slot ?? 0) + 1}`;
}

// used: a body on the plate prints with it (a dot on the tile); badge: a short mark on the tile (the
// numbers of the filaments that print from it, in the Send dialog)
export function spool(t, { onPick, selected, used, status, badge = '', big = false } = {}) {
  const pct = t.remain === null || t.remain === undefined ? null : Math.max(0, Math.min(100, t.remain));
  const label = slotLabel(t, status);
  return h(onPick ? 'button' : 'div', {
    class: `spool${t.empty ? ' empty' : ''}${selected ? ' on' : ''}${used ? ' used' : ''}${t.feeding ? ' feeding' : ''}${big ? ' big' : ''}`,
    disabled: onPick && t.empty ? true : undefined,
    type: onPick ? 'button' : undefined,
    title: t.empty ? `${label}: empty` : [`${label}: ${t.family || t.type}`, t.brand && t.brand !== t.type ? t.brand : '', t.color, pct !== null ? `${pct}% left` : '', t.feeding ? 'loaded in the nozzle' : ''].filter(Boolean).join(' · '),
    onclick: onPick && !t.empty ? () => onPick(t) : undefined,
  },
  h('span', { class: 'spool-disc', style: { '--spool': t.empty ? 'transparent' : t.color || '#888' } },
    pct !== null && !t.empty ? h('span', { class: 'spool-left', style: { '--left': `${pct}%` } }) : null),
  h('span', { class: 'spool-type' }, t.empty ? '—' : t.type || '?'),
  pct !== null && !t.empty ? h('span', { class: `spool-meter${pct <= 15 ? ' low' : ''}` }, h('i', { style: { width: `${pct}%` } })) : null,
  h('span', { class: 'spool-slot' }, label),
  badge ? h('span', { class: 'spool-badge' }, badge) : null);
}

export function amsHead(u) {
  const bits = [
    u.type && u.type !== 'AMS' ? u.type : '',
    u.humidityPct !== null && u.humidityPct !== undefined ? `${u.humidityPct}% RH` : u.humidity !== '' && u.humidity !== undefined ? `humidity ${u.humidity}/5` : '',
    u.temp ? `${Math.round(Number(u.temp))}°C` : '',
    u.dryMin ? `drying, ${u.dryMin >= 60 ? `${Math.floor(u.dryMin / 60)} h ${u.dryMin % 60} min` : `${u.dryMin} min`} left` : '',
    u.sideSet ? 'side set by hand' : '', // its nozzle was chosen for this printer (ams-sides.js)
  ].filter(Boolean);
  return h('div', { class: 'ams-head' }, h('b', {}, `AMS ${amsLetter(u.id)}`), bits.length ? h('span', { class: 'faint' }, ` · ${bits.join(' · ')}`) : null);
}

const tile = (t, opts) => spool(t, { ...opts, selected: opts.isSelected?.(t), used: opts.isUsed?.(t), badge: opts.badgeOf?.(t) ?? '' });
const unitView = (u, opts) => h('div', { class: 'ams-unit' }, amsHead(u), h('div', { class: 'ams-trays' }, u.trays.map((t) => tile(t, opts))));
const extView = (list, opts) => h('div', { class: 'ams-unit ams-ext' }, h('div', { class: 'ams-head' }, h('b', {}, 'External')), h('div', { class: 'ams-trays' }, list.map((t) => tile(t, opts))));

// The AMS units and external spool(s) feeding one nozzle (or all of them on a one-nozzle printer).
export function feedsOf(status, nozzleId = null) {
  const all = nozzleId === null || !twoNozzles(status);
  return {
    units: (status?.ams ?? []).filter((u) => all || u.nozzle === nozzleId),
    external: (status?.external ?? []).filter((t) => all || t.nozzle === nozzleId),
  };
}

// external: false leaves the external spools out; stacked: the two nozzles one above the other
// (a narrow column, like the FDM slicer's printer card), so each AMS keeps its four slots in a row.
export function amsView(status, { onPick, isSelected, isUsed, badgeOf, external: withExternal = true, stacked = false } = {}) {
  const units = status?.ams ?? [];
  const external = withExternal ? status?.external ?? [] : [];
  if (!units.length && !external.length) return h('div', { class: 'ams-empty' }, 'No AMS reported yet.');
  const opts = { onPick, isSelected, isUsed, badgeOf, status };
  if (twoNozzles(status)) {
    return h('div', { class: `ams ams-sides${stacked ? ' stacked' : ''}` }, status.nozzles.map((n) => {
      const f = feedsOf(status, n.id);
      return h('div', { class: 'ams-side' },
        h('div', { class: 'ams-side-head' }, `${sideName(n.side)} nozzle`),
        f.units.map((u) => unitView(u, opts)),
        withExternal && f.external.length ? extView(f.external, opts) : null);
    }));
  }
  return h('div', { class: 'ams' },
    units.map((u) => unitView(u, opts)),
    external.length ? extView(external, opts) : null);
}

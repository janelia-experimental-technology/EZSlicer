// A read-only page for one entry (vendors use it): what you want to know at a glance, laid
// out like a business card, with Edit one click away. Lists turn it on with schema.viewer.
import { h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { openDrawer, toast } from '../ui/popups.js';
import { watchLightLogo } from '../ui/light-logo.js';
import { play } from '../core/sounds.js';
import { formatDate, hostOf, hue, initials, timeAgo } from '../core/format.js';
import { fieldOf } from '../core/schemas.js';
import { openEditor } from './record-editor.js';

export const logoSrc = (entry, schema) => {
  const file = schema.logoField && entry?.[schema.logoField];
  return file && !/^https?:/i.test(file) ? `/team-logos/${encodeURIComponent(file)}?v=${encodeURIComponent(entry.updatedAt ?? '')}` : '';
};

// The logo, or the monogram when there's none (or it doesn't load).
export function logoOrMonogram(entry, schema, { size = 42, className = '' } = {}) {
  const title = String(entry?.[schema.titleField] ?? '');
  const mono = h('div', { class: `monogram ${className}`, style: { '--h': hue(title), width: `${size}px`, height: `${size}px`, fontSize: `${Math.round(size * 0.4)}px` } }, initials(title));
  const src = logoSrc(entry, schema);
  if (!src) return mono;
  const img = h('img', { class: 'logo-img', src, alt: '', loading: 'lazy', decoding: 'async' });
  const box = h('div', { class: `logo-box ${className}`, style: { width: `${size}px`, height: `${size}px` } }, img);
  img.addEventListener('error', () => box.replaceWith(mono), { once: true });
  watchLightLogo(img, box);
  return box;
}

// "Closed", "Acquired", … as a badge; nothing when it's simply in business.
export function standingBadge(entry, schema) {
  const s = schema.standing;
  const v = s && entry[s.key];
  if (!v || v === s.fine) return null;
  const field = fieldOf(schema, s.key);
  return h('span', { class: `badge tone-${field?.tones?.[v] ?? 'neutral'}`, title: entry[s.note] || v }, v);
}

async function copy(text, what) {
  try {
    await navigator.clipboard.writeText(text);
    play('click-soft');
    toast(`Copied the ${what}.`, { tone: 'success', timeout: 1800 });
  } catch {
    toast('Couldn’t copy.', { tone: 'warning' });
  }
}

const linkify = (text, ctx) => {
  const out = [];
  let last = 0;
  for (const m of String(text ?? '').matchAll(/https?:\/\/[^\s)]+/g)) {
    out.push(text.slice(last, m.index));
    const url = m[0];
    out.push(h('a', { href: '#', onclick: (e) => { e.preventDefault(); ctx.api.shell.openExternal(url); } }, hostOf(url) || url));
    last = m.index + url.length;
  }
  out.push(String(text ?? '').slice(last));
  return out;
};

export function openViewer({ schema, entry, ctx, onEdit }) {
  const accent = `var(--c-${schema.section})`;
  const title = entry[schema.titleField] || `Untitled ${schema.singular}`;
  const s = schema.standing;
  const standing = s ? entry[s.key] : '';
  const note = s ? entry[s.note] : '';
  const place = schema.place?.(entry) ?? '';
  const c = schema.contact ?? {};
  const statusField = schema.fields.find((f) => f.tones && f.key !== s?.key);
  const use = statusField && entry[statusField.key];
  const tags = (entry[schema.tagField] ?? []).filter(Boolean);
  const website = entry[schema.linkField];
  const address = [entry.street, [entry.city, entry.state, entry.zip].filter(Boolean).join(' '), entry.country && !/^(usa|us)$/i.test(entry.country) ? entry.country : ''].filter(Boolean);
  const phone = entry[c.phone];
  const emails = String(entry[c.email] ?? '').split(/[;,\s]+/).filter((x) => x.includes('@'));

  const row = (ic, label, value, actions = []) => value && h('div', { class: 'vrow' },
    h('span', { class: 'vrow-icon' }, icon(ic)),
    h('div', { class: 'vrow-main' }, h('span', { class: 'vrow-label' }, label), h('span', { class: 'vrow-value' }, value)),
    h('div', { class: 'vrow-actions' }, actions.filter(Boolean)));
  const action = (label, ic, onclick, title2) => h('button', { class: 'btn btn-sm', type: 'button', title: title2 ?? label, onclick }, icon(ic), label);
  const ghost = (ic, onclick, title2) => h('button', { class: 'icon-btn sm', type: 'button', title: title2, onclick }, icon(ic));

  const banner = standing && standing !== s?.fine && h('div', { class: `notice ${['Closed', 'Be careful'].includes(standing) ? 'danger' : 'warn'} viewer-banner` },
    icon(standing === 'Acquired' ? 'info' : 'alert'),
    h('div', { class: 'notice-body' },
      h('b', {}, {
        Closed: 'No longer in business',
        Acquired: 'Bought by another company',
        'Be careful': 'Be careful with this one',
        'Not sure': 'Couldn’t confirm they’re still in business',
      }[standing] ?? standing),
      note && h('p', {}, linkify(note, ctx))));

  const extra = (key) => entry[key] && h('section', { class: 'vsec' }, h('h4', {}, fieldOf(schema, key)?.label ?? key), h('p', {}, linkify(entry[key], ctx)));
  const rating = Number(entry.rating) || 0;

  const body = [
    banner,
    entry[schema.bodyField] && h('p', { class: 'viewer-about' }, entry[schema.bodyField]),
    tags.length > 0 && h('div', { class: 'viewer-tags' }, tags.map((t) => h('span', { class: 'chip chip-sec' }, t))),
    h('section', { class: 'vsec contact-card' },
      website && row('external', 'Website', hostOf(website), [action('Open', 'external', () => ctx.api.shell.openExternal(website)), ghost('copy', () => copy(website, 'website'), 'Copy')]),
      row('user', 'Contact', entry[c.name]),
      phone && row('phone', 'Phone', phone, [action('Call', 'phone', () => ctx.api.shell.openExternal(`tel:${phone.replace(/[^\d+]/g, '')}`), 'Call (opens your phone app)'), ghost('copy', () => copy(phone, 'phone number'), 'Copy')]),
      emails.length > 0 && row('mail', 'Email', emails.join(', '), [action('Email', 'mail', () => ctx.api.shell.openExternal(`mailto:${emails[0]}`)), ghost('copy', () => copy(emails.join(', '), 'email'), 'Copy')]),
      address.length > 0 && row('home', 'Address', h('span', {}, address.map((l, i) => [i ? h('br') : null, l])), [
        action('Map', 'external', () => ctx.api.shell.openExternal(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent([title, ...address].join(', '))}`), 'Open in Google Maps'),
        ghost('copy', () => copy(address.join(', '), 'address'), 'Copy')])),
    extra('whatWeBuy'),
    (rating || entry.leadTime || entry.ordering) && h('section', { class: 'vsec' }, h('h4', {}, 'Team notes'),
      rating > 0 && h('div', { class: 'stars', title: `${rating} of 5` }, [1, 2, 3, 4, 5].map((i) => icon('star', i <= rating ? '' : 'off'))),
      entry.leadTime && h('p', {}, h('b', {}, 'Lead time: '), entry.leadTime),
      entry.ordering && h('p', {}, h('b', {}, 'How to order: '), entry.ordering)),
    extra('notes'),
    h('div', { class: 'viewer-meta' },
      entry.checked && h('div', {}, h('b', {}, 'Last checked: '), linkify(entry.checked, ctx)),
      entry.source && h('div', {}, h('b', {}, 'Source: '), entry.source),
      entry.oldCategories && h('div', {}, h('b', {}, 'Old category numbers: '), entry.oldCategories),
      h('div', {}, `Added by ${entry.createdBy ?? 'someone'} ${timeAgo(entry.createdAt)}`,
        entry.updatedAt !== entry.createdAt ? ` · last edited by ${entry.updatedBy ?? 'someone'} ${timeAgo(entry.updatedAt)}` : '',
        entry.approvalDate ? ` · ${formatDate(entry.approvalDate)}` : '')),
  ].filter(Boolean);

  const edit = () => {
    drawer.close();
    if (onEdit) onEdit(entry);
    else openEditor({ schema, entry, ctx });
  };
  const drawer = openDrawer({
    title,
    sub: [entry[schema.subtitleField], place].filter(Boolean).join(' · ') || schema.title,
    lead: h('div', { class: 'viewer-lead' }, logoOrMonogram(entry, schema, { size: 46 })),
    accent,
    body: [h('div', { class: 'viewer-badges' }, use && h('span', { class: `badge tone-${statusField.tones[use] ?? 'neutral'}` }, use), standingBadge(entry, schema)), ...body],
    foot: [h('span', { class: 'spacer' }),
      h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => drawer.close() }, 'Close'),
      h('button', { class: 'btn btn-primary', type: 'button', title: 'Edit (E)', onclick: edit }, icon('edit'), 'Edit')],
  });
  drawer.el.classList.add('record-viewer');
  drawer.el.addEventListener('keydown', (e) => {
    if ((e.key === 'e' || e.key === 'E') && !/^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName)) {
      e.preventDefault();
      edit();
    }
  });
  return drawer;
}

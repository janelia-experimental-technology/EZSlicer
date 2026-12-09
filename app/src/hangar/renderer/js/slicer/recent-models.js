// The FDM slicer's Recent files: a panel docked at the bottom of the right column with a grid of the 30
// newest STL and STEP files this PC used or made lately (main: slicer/recent-models.js), each with a small picture
// (thumb-worker.js). Drag one onto the plate (it lands where it's dropped) or click it. It stays open
// until it's minimized with its header; Hangar starts with it minimized (the files are looked for when
// it's first opened).
import { h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { timeAgo } from '../core/format.js';

export const DRAG_TYPE = 'application/x-hangar-model';
const CACHE_KEY = 'hangar.modelThumbs.v2';
const CACHE_MAX = 60;
const PICTURE_PX = 160;
const STALE_MS = 20e3; // looked again when opened, or when Hangar comes back to the front, after this
// files bigger than this get the type badge, not a picture (a STEP is tessellated to draw it)
const PICTURE_MAX = { '.stl': 30e6, '.step': 6e6, '.stp': 6e6 };

const store = {
  get(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {
      // full or private: only this session remembers
    }
  },
};
const readCache = () => {
  try {
    return JSON.parse(store.get(CACHE_KEY) ?? '{}') ?? {};
  } catch {
    return {};
  }
};
function writeCache(key, url) {
  const cache = readCache();
  cache[key] = { url, at: Date.now() };
  const keys = Object.keys(cache).sort((a, b) => cache[b].at - cache[a].at);
  for (const k of keys.slice(CACHE_MAX)) delete cache[k];
  store.set(CACHE_KEY, JSON.stringify(cache));
}

// A tile's name: what tells it from the files beside it. "Trough Rig - Modular Slide V8 - Port 4" next
// to other "Trough Rig - …" files shows "Modular…V8 - Port 4" (the whole name is in its tooltip).
export function shortName(name, others = []) {
  let out = name;
  const m = /^(.+?) - (.+)$/.exec(name);
  if (m && others.some((o) => o !== name && o.startsWith(`${m[1]} - `))) out = m[2];
  if (out.length <= 20) return out;
  // a little of the start and more of the end (where "Port 4" or "V2" is), cut between words
  const sep = /[\s_-]/;
  let head = out.slice(0, 9);
  const hs = Math.max(...[...head].map((c, i) => (sep.test(c) ? i : -1)));
  if (hs > 3) head = head.slice(0, hs);
  let tail = out.slice(-12);
  if (!sep.test(out[out.length - 13] ?? ' ')) {
    const ts = [...tail].findIndex((c) => sep.test(c));
    if (ts >= 0 && ts < 6) tail = tail.slice(ts + 1);
  }
  return `${head.replace(/[\s_-]+$/, '')}…${tail.replace(/^[\s_-]+/, '')}`;
}

const sizeText = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
const kindOf = (ext) => (ext === '.stl' ? 'STL' : 'STEP');

// host: the column it docks into. api: window.hangar. onAdd(path): add that file to the plate.
export function mountRecentDock(host, { api, onAdd }) {
  let open = false; // minimized until it's opened
  let loadedAt = 0;
  let files = null;
  let tiles = [];
  let worker = null;
  let asked = 0;
  let pass = 0;
  const waiting = new Map();
  const thumbs = new Map(); // key -> data URL, this session

  const count = h('span', { class: 'recent-count' });
  const chevron = h('span', { class: 'recent-chevron' });
  const reload = h('button', {
    class: 'icon-btn sm recent-reload', type: 'button', title: 'Look again',
    onclick: (e) => { e.stopPropagation(); load(); },
  }, icon('rotate'));
  const head = h('div', {
    class: 'recent-head', role: 'button', tabindex: '0',
    onclick: () => setOpen(!open),
    onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen(!open); } },
  }, icon('history'), h('b', {}, 'Recent files'), count, h('span', { class: 'recent-gap' }), reload, chevron);
  const grid = h('div', { class: 'recent-grid' });
  const hint = h('div', { class: 'recent-hint' }, 'Drag onto the plate, or click to add');
  const body = h('div', { class: 'recent-body' }, grid, hint);
  const el = h('section', { class: 'panel recent-dock' }, head, body);
  host.append(el);

  function setOpen(next) {
    open = next;
    render();
    if (open) {
      if (!files || Date.now() - loadedAt > STALE_MS) load();
      else drawPictures();
    }
  }

  function render() {
    el.classList.toggle('open', open);
    head.setAttribute('aria-expanded', String(open));
    head.title = open ? 'Minimize' : 'Show the STL and STEP files on this PC from lately';
    chevron.replaceChildren(icon(open ? 'down' : 'up'));
    body.hidden = !open;
    reload.hidden = !open;
    count.textContent = files?.length ? String(files.length) : '';
  }

  async function load() {
    const mine = ++pass;
    if (!files) grid.replaceChildren(h('div', { class: 'recent-empty' }, 'Looking for STL and STEP files…'));
    reload.classList.add('spin');
    const found = await api.slicer.recentModels().catch(() => []);
    reload.classList.remove('spin');
    if (mine !== pass) return;
    files = found;
    loadedAt = Date.now();
    render();
    if (!files.length) {
      tiles = [];
      grid.replaceChildren(h('div', { class: 'recent-empty' }, 'No STL or STEP files lately in Downloads, Desktop, Documents, the folders of your recent Inventor files, or where you’ve opened models from.'));
      return;
    }
    tiles = files.map(tile);
    grid.replaceChildren(...tiles.map((t) => t.el));
    drawPictures();
  }

  function tile(item) {
    const key = `${item.path}|${item.mtime}`;
    const pic = h('span', { class: 'recent-pic' }, h('span', { class: 'recent-kind' }, kindOf(item.ext)));
    const known = thumbs.get(key) ?? readCache()[key]?.url;
    if (known) {
      thumbs.set(key, known);
      pic.prepend(h('img', { src: known, alt: '' }));
    }
    const el = h('div', {
      class: 'recent-tile',
      draggable: 'true',
      title: `${item.name}${item.ext}\n${item.folder}\n${sizeText(item.size)} · changed ${timeAgo(new Date(item.mtime).toISOString())}\nDrag onto the plate, or click to add it`,
      onclick: () => onAdd(item.path),
      ondragstart: (e) => {
        e.dataTransfer.setData(DRAG_TYPE, item.path);
        e.dataTransfer.setData('text/plain', item.path);
        e.dataTransfer.effectAllowed = 'copy';
        const img = pic.querySelector('img');
        if (img) e.dataTransfer.setDragImage(img, 40, 40);
      },
    },
    pic,
    h('span', { class: 'recent-name' }, shortName(item.name, (files ?? []).map((f) => f.name))),
    h('span', { class: 'recent-sub' }, timeAgo(new Date(item.mtime).toISOString())));
    return { el, pic, item, key, done: Boolean(known) };
  }

  // pictures, one at a time, newest first; stops while minimized and goes on when opened again
  async function drawPictures() {
    const mine = pass;
    for (const t of tiles) {
      if (!open || mine !== pass) return;
      if (t.done) continue;
      t.done = true;
      const url = await picture(t.item, t.key);
      if (url && t.el.isConnected) t.pic.prepend(h('img', { src: url, alt: '' }));
    }
  }

  function draw(positions) {
    if (!worker) {
      worker = new Worker(new URL('./thumb-worker.js', import.meta.url), { type: 'module' });
      worker.onmessage = (e) => {
        const done = waiting.get(e.data.id);
        waiting.delete(e.data.id);
        done?.(e.data.url ?? null);
      };
    }
    return new Promise((resolve) => {
      const id = ++asked;
      waiting.set(id, resolve);
      worker.postMessage({ id, positions, size: PICTURE_PX }, [positions.buffer]);
    });
  }

  async function picture(item, key) {
    if (!(item.size > 0) || item.size > (PICTURE_MAX[item.ext] ?? 0)) return null;
    try {
      const list = await api.slicer.previewModel(item.path);
      const parts = list.flatMap((m) => (m.bodies?.length ? m.bodies.map((b) => b.positions) : m.positions ? [m.positions] : []))
        .map((q) => (q instanceof Float32Array ? q : new Float32Array(q)));
      const total = parts.reduce((s, q) => s + q.length, 0);
      if (!total) return null;
      const all = new Float32Array(total);
      let at = 0;
      for (const q of parts) {
        all.set(q, at);
        at += q.length;
      }
      const url = await draw(all);
      if (url) {
        thumbs.set(key, url);
        writeCache(key, url);
      }
      return url;
    } catch {
      return null;
    }
  }

  // a part just exported from Inventor shows up when Hangar comes back to the front
  window.addEventListener('focus', () => {
    if (open && el.isConnected && Date.now() - loadedAt > STALE_MS) load();
  });

  render();
  if (open) load();
  return { el, open: () => setOpen(true), minimize: () => setOpen(false), isOpen: () => open, reload: load };
}

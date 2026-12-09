// The print queue: what's waiting for each printer, shared with the team (list "print-queue" in
// the team lists file). A plate sliced in Hangar is kept on the PC that queued it and put on
// jetliquid (jET Lists' documents, main: slicer/queue-plates.js), so any PC can send it from here;
// the entry says so (plate: 'jetliquid'). A queued job leaves the queue when its printer starts it.
import { fill, h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { partPic } from '../ui/part-pic.js';
import { confirmDialog, openModal, toast } from '../ui/popups.js';
import { play } from '../core/sounds.js';
import { timeAgo } from '../core/format.js';
import { openSendDialog } from '../slicer/send-dialog.js';
import { shopPlate } from '../slicer/shop-plate.js';
import { isSupportMaterial } from '../slicer/material-rules.js';
import { cleanFileName, rememberName, typedName } from '../slicer/file-name.js';
import { QUEUE, RUNNING } from './printer-hub.js';

export function hm(min) {
  const m = Math.max(0, Math.round(Number(min) || 0));
  if (m < 60) return `${m} min`;
  return m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.floor(m / 60)} h`;
}
// a queue place after any given out before, so plates added in one go stay in plate order
let lastOrder = 0;
const nextOrder = () => (lastOrder = Math.max(Date.now(), lastOrder + 1));
const ordinal = (n) => `${n}${n % 10 === 1 && n % 100 !== 11 ? 'st' : n % 10 === 2 && n % 100 !== 12 ? 'nd' : n % 10 === 3 && n % 100 !== 13 ? 'rd' : 'th'}`;

export function queueView(ctx, p) {
  const hub = ctx.printers;
  const items = hub.queueOf(p.id);
  const st = hub.status(p.id);
  const free = st && !st.error && ['Idle', 'Finished', 'Failed'].includes(st.state);
  const total = items.reduce((sum, q) => sum + (Number(q.minutes) || 0), 0);
  return h('div', { class: 'pq' },
    h('div', { class: 'pq-head' },
      h('h4', {}, icon('list'), 'Queue', h('span', { class: 'pq-count' }, String(items.length))),
      total ? h('span', { class: 'pq-total' }, `about ${hm(total)}`) : null,
      h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => addToQueue(ctx, { printerId: p.id }) }, icon('plus'), 'Add')),
    items.length
      ? h('ol', { class: 'pq-list' }, items.map((q, i) => {
        // its plate is on this PC, or on jetliquid for any PC to fetch
        const local = hub.isLocal(q.id) || q.plate === 'jetliquid';
        const colors = (q.filaments ?? []).map((f) => f.color).filter(Boolean).slice(0, 4);
        return h('li', { class: 'pq-row', dataset: { id: q.id } },
          h('span', { class: 'pq-n' }, String(i + 1)),
          h('div', { class: 'pq-main' },
            h('div', { class: 'pq-name' },
              colors.length ? h('span', { class: 'pq-colors' }, colors.map((c) => h('span', { class: 'swatch', style: { background: c } }))) : null,
              h('b', { title: q.name }, q.name)),
            h('div', { class: 'pq-meta' }, [q.createdBy, q.minutes ? hm(q.minutes) : '', q.grams ? `${Math.round(q.grams)} g` : '', q.createdAt ? timeAgo(q.createdAt) : ''].filter(Boolean).join(' · ')),
            q.note ? h('div', { class: 'pq-note' }, q.note) : null),
          h('div', { class: 'pq-actions' },
            local && h('button', {
              class: `btn btn-sm${free && i === 0 ? ' btn-primary' : ''}`,
              type: 'button',
              disabled: !free,
              title: free ? `Send to ${p.name}` : st && RUNNING.includes(st.state) ? 'It’s still printing' : 'Not connected',
              onclick: () => sendFromQueue(ctx, q, p),
            }, icon('send'), 'Send'),
            h('button', { class: 'icon-btn sm', type: 'button', title: 'Move up', disabled: i === 0, onclick: () => move(ctx, p.id, q.id, -1) }, icon('up')),
            h('button', { class: 'icon-btn sm', type: 'button', title: 'Move down', disabled: i === items.length - 1, onclick: () => move(ctx, p.id, q.id, 1) }, icon('down')),
            h('button', { class: 'icon-btn sm pq-x', type: 'button', title: 'Take off the queue', onclick: () => removeFromQueue(ctx, q) }, icon('x'))));
      }))
      : h('div', { class: 'pq-empty' }, 'Nothing waiting.'));
}

// Add a job to a printer's queue: a plate sliced in Hangar (job + slots), or by hand (minutes: the
// time to fill in, e.g. a resin plate's, which goes on the queue as an entry without its file).
// slice: the sliced plate the entry is for (job, or the resin slicer's), whose name a rename here
// sticks to (slicer/file-name.js).
// plates: [{ job, slots }] — several sliced plates of one job, queued back to back on one printer in this
// order, each named "<name> (plate i of n)". job/slots are then the first plate's.
export function addToQueue(ctx, { printerId = null, job = null, slots = [], machineModel = '', name = '', minutes: given = null, slice = job, plates = null } = {}) {
  if (plates?.length) {
    job = plates[0].job;
    slots = plates[0].slots;
    slice = job;
  }
  const many = plates?.length > 1 ? plates : null;
  const hub = ctx.printers;
  const printers = hub.team().filter((p) => !machineModel || p.model === machineModel);
  if (!printers.length) {
    play('warning');
    toast(machineModel ? `No ${machineModel.replace('Bambu Lab ', '')} in the team’s printers.` : 'Add a printer first.', { tone: 'warning' });
    return Promise.resolve(false);
  }
  let chosen = printers.find((p) => p.id === printerId)?.id ?? printers[0].id;
  const picks = h('div', { class: 'pq-picks' });
  const renderPicks = () => fill(picks, printers.map((p) => {
    const n = hub.queueOf(p.id).length;
    const st = hub.status(p.id);
    return h('button', {
      type: 'button',
      class: `pq-pick${p.id === chosen ? ' on' : ''}`,
      onclick: () => { chosen = p.id; play('click-soft'); renderPicks(); },
    }, icon('print'), h('b', {}, p.name), h('span', {}, n ? `${n} waiting` : st && RUNNING.includes(st.state) ? 'printing, queue empty' : 'queue empty'));
  }));
  renderPicks();
  // a name typed for this slice before (in Send, or here) comes first
  const nameInput = h('input', { class: 'input', value: typedName(slice) || name || job?.name || '', placeholder: 'e.g. Cage lid v3', maxlength: '80', 'aria-label': 'Name' });
  const hours = h('input', { class: 'input', type: 'number', min: '0', max: '200', placeholder: '0' });
  const mins = h('input', { class: 'input', type: 'number', min: '0', max: '59', placeholder: '0' });
  if (!job && Number(given) > 0) {
    hours.value = String(Math.floor(given / 60));
    mins.value = String(Math.round(given % 60));
  }
  const note = h('input', { class: 'input', placeholder: 'Optional', maxlength: '140' });
  const minutes = many ? Math.round(many.reduce((t, pl) => t + (pl.job.seconds ?? 0), 0) / 60) : job ? Math.round((job.seconds ?? 0) / 60) : null;
  const grams = (many ?? (job ? [{ job }] : [])).reduce((t, pl) => t + (pl.job.info?.grams ?? 0), 0);
  // one sliced plate (or an unsliced entry) onto p's queue as `what`; last: it says where it went
  async function one(p, job, slots, what, last) {
    // jET Shop answers: the plate goes there and only there (nothing kept on this PC)
    const shopPrinter = job && ctx.shop?.ok() ? ctx.shop.forTeam(p) : null;
    if (shopPrinter) {
      // one tray per used filament, in step with it, and the material word its tray's tag reports (shop-plate.js)
      const plate = shopPlate(job.info?.filaments, slots.map((s) => s?.tray ?? null), {
        status: ctx.printers?.statuses?.get(p.id) ?? null,
        isSupport: (k) => isSupportMaterial({ base: slots[k]?.family }),
        colorOf: (k) => slots[k]?.color,
      });
      const r = await ctx.api.shop.enqueue(job.id, {
        printer: shopPrinter.id,
        name: what,
        minutes: Math.round((job.seconds ?? 0) / 60),
        grams: Math.round(job.info?.grams ?? 0) || null,
        ...(plate.filaments ? { filaments: plate.filaments } : {}),
        slots: plate.slots,
        machineModel,
        note: note.value.trim(),
      });
      if (!r.ok) {
        play('error');
        toast(r.error ?? 'jET Shop didn’t take it.', { tone: 'error', timeout: 9000 });
        return false;
      }
      if (!last) return true;
      play('confirm');
      const ahead = ctx.shop.queueOf(shopPrinter.id).filter((e) => e.state === 'waiting' && e.id !== r.entry?.id).length;
      toast(`${many ? `All ${many.length} plates are` : `“${what}” is`} on ${p.name}’s queue${ahead && !many ? ` behind ${ahead}` : ''}${many ? ', in order' : ''}. ${many ? 'Each starts' : 'It starts'} once someone clears the bed and presses the printer’s button.`, {
        tone: 'success', timeout: 9000, action: { label: 'Show', run: () => ctx.navigate('print')?.tab?.('queue') },
      });
      return true;
    }
    const typed = (Number(hours.value) || 0) * 60 + (Number(mins.value) || 0);
    const used = (job?.info?.filaments ?? []).filter((f) => f.usedG > 0);
    // the plate first (here and on jetliquid), so the entry can say where it is
    const id = crypto.randomUUID();
    let kept = null;
    let keepError = '';
    if (job) {
      try {
        kept = await ctx.api.queue.keep(job.id, id, { slots, machineModel, name: what });
      } catch (err) {
        keepError = err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
      }
    }
    const res = await ctx.store.save(QUEUE, {
      id,
      printer: p.id,
      name: what,
      minutes: job ? Math.round((job.seconds ?? 0) / 60) : typed || null,
      grams: job ? Math.round(job.info?.grams ?? 0) || null : null,
      filaments: used.map((f) => ({ type: f.type, color: f.color || slots[f.id - 1]?.color || '' })),
      note: note.value.trim(),
      sliced: Boolean(job),
      plate: kept?.shared ? 'jetliquid' : job && kept ? 'pc' : '',
      order: nextOrder(), // plates added in one go keep their order
    });
    if (!res.ok) {
      play('error');
      toast(res.message ?? 'Couldn’t add it to the queue.', { tone: 'error' });
      return false;
    }
    if (job) await hub.refreshLocal();
    if (!last) return true;
    play('success');
    const place = hub.queueOf(p.id).findIndex((q) => q.id === res.entry.id) + 1;
    toast(many ? `All ${many.length} plates are on ${p.name}’s queue, in order (the last ${ordinal(place || 1)} in line).` : `Added to ${p.name}’s queue, ${ordinal(place || 1)} in line.`, { tone: 'success', iconName: 'list' });
    if (keepError) toast(`It’s queued, but the sliced plate couldn’t be kept: ${keepError}`, { tone: 'warning', timeout: 9000 });
    else if (kept && !kept.shared) toast(`The sliced plate stays on this PC only, so it can be sent from here: ${kept.error ?? 'jetliquid didn’t take it'}.`, { tone: 'warning', timeout: 9000 });
    return true;
  }

  const modal = openModal({
    title: many ? `Add ${many.length} plates to the queue` : 'Add to the queue',
    iconName: 'list',
    focus: 'input',
    body: h('div', { class: 'pq-form' },
      printers.length > 1 ? h('div', { class: 'field' }, h('label', {}, 'Printer'), picks) : h('p', { class: 'muted' }, `For ${printers[0].name}.`),
      h('div', { class: 'field' }, h('label', {}, 'Name'), nameInput,
        slice ? h('span', { class: 'hint' }, 'What it’s called on the queue and on the printer. Rename it here if you like.') : null),
      job
        ? h('div', { class: 'pq-sliced' }, job.thumbnail && partPic(job.thumbnail, 'pq-sliced-pic'), h('span', {}, many
          ? `${many.length} plates sliced in Hangar: ${hm(minutes)}${grams ? ` · ${Math.round(grams)} g` : ''} in all. They go on the queue one after another, in plate order.`
          : `Sliced in Hangar: ${hm(minutes)}${job.info?.grams ? ` · ${Math.round(job.info.grams)} g` : ''}. It goes on jetliquid too, so it can be sent from the queue on any PC.`))
        : h('div', { class: 'field' }, h('label', {}, 'About how long'), h('div', { class: 'pq-time' }, hours, h('span', {}, 'h'), mins, h('span', {}, 'min'))),
      h('div', { class: 'field' }, h('label', {}, 'Note'), note)),
    actions: [
      { label: 'Cancel', ghost: true },
      {
        label: many ? `Add ${many.length} plates` : 'Add to queue',
        primary: true,
        icon: 'plus',
        value: 'added', // what the promise gives when it went on a queue (Cancel gives nothing)
        onClick: async () => {
          // a sliced plate's name becomes a file name: made fit for one (slicer/file-name.js)
          const what = slice ? cleanFileName(nameInput.value, { ext: ['.gcode.3mf', '.3mf', '.gcode', '.ctb', '.goo'] }) : nameInput.value.trim();
          if (!what) {
            play('warning');
            nameInput.focus();
            return false;
          }
          rememberName(slice, what);
          const p = printers.find((x) => x.id === chosen);
          const btn = modal.el.querySelector('.modal-actions .btn-primary .label');
          const list = many ?? [{ job, slots }];
          let done = 0;
          for (const [i, pl] of list.entries()) {
            if (btn && pl.job) btn.textContent = many ? `Putting plate ${i + 1} of ${many.length} on jetliquid…` : 'Putting it on jetliquid…';
            const ok = await one(p, pl.job, pl.slots ?? [], many ? `${what} (plate ${i + 1} of ${many.length})` : what, many ? i === many.length - 1 : true);
            if (!ok) {
              if (btn) btn.textContent = many ? `Add ${many.length} plates` : 'Add to queue';
              if (done) toast(`${done} of ${list.length} plates are on the queue; the rest aren’t.`, { tone: 'warning', timeout: 9000 });
              // a plate that's on is on: don't offer to add it twice
              return done ? true : false;
            }
            done++;
          }
          return true;
        },
      },
    ],
  });
  modal.el.style.setProperty('--sec', 'var(--c-print)');
  nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') modal.el.querySelector('.btn-primary')?.click(); });
  return modal.done;
}

async function move(ctx, printerId, id, dir) {
  const list = ctx.printers.queueOf(printerId);
  const i = list.findIndex((q) => q.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]];
  play('click-soft');
  // fresh, evenly spaced places; only the entries whose place changed are saved
  const base = Math.min(...list.map((q) => Number(q.order) || 0)) || Date.now();
  for (const [k, q] of list.entries()) {
    const order = base + k * 1000;
    if (q.order === order) continue;
    const res = await ctx.store.save(QUEUE, { ...q, order });
    if (!res.ok) {
      play('error');
      toast(res.message ?? 'Couldn’t reorder the queue.', { tone: 'error' });
      return;
    }
  }
}

async function removeFromQueue(ctx, q) {
  const mine = q.createdBy === ctx.printers.me();
  if (!mine && !(await confirmDialog({ title: `Take “${q.name}” off the queue?`, message: `${q.createdBy ?? 'A teammate'} added it.`, confirmLabel: 'Take it off', destructive: true }))) return;
  const res = await ctx.store.remove(QUEUE, q.id);
  if (!res.ok) {
    play('error');
    toast(res.message ?? 'Couldn’t change the queue.', { tone: 'error' });
    return;
  }
  play('delete');
  toast(`Took “${q.name}” off the queue.`, { action: { label: 'Undo', run: () => ctx.store.restore(QUEUE, q.id) } });
}

async function sendFromQueue(ctx, q, p) {
  // a plate queued on another PC comes from jetliquid first
  const fetching = !ctx.printers.isLocal(q.id) ? toast(`Fetching “${q.name}” from jetliquid…`, { iconName: 'download', timeout: 20000 }) : null;
  try {
    const kept = await ctx.api.queue.adopt(q.id);
    fetching?.dismiss?.();
    ctx.printers.refreshLocal?.();
    const teamById = new Map(ctx.store.peek('filaments').map((f) => [f.id, f]));
    openSendDialog(ctx, { job: kept.job, slots: kept.slots, teamById, machineModel: kept.machineModel || p.model, statuses: ctx.printers.statuses, printerId: p.id });
  } catch (err) {
    fetching?.dismiss?.();
    play('error');
    toast(err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), { tone: 'error' });
  }
}

// The print queue on jET Shop (main: shop-client.js): queued plates live only on jetliquid, and jET Shop sends the
// next one to its printer once a person confirms the bed is clear (the button by the printer, or "Bed clear, start
// next" here for staff). This module keeps the live view (ctx.shop), raises the alerts (your plate started, a
// planned pause with its note, a fault, a bed to clear), and draws the Queue tab (a row per printer on one time line,
// the way GrabCAD Print shows its queue) and the strip on 3D Print's Start tab.
// When jET Shop doesn't answer (or is still jET Devices 1.0), ctx.shop.ok() is false and Hangar's own queue is used.
import { fill, h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { confirmDialog, openModal, toast } from '../ui/popups.js';
import { play } from '../core/sounds.js';
import { timeAgo } from '../core/format.js';
import { ACTIVE, STATE_TEXT, clockTicks, hm, rowPlan } from '../core/shop-plan.js';
import { notify } from '../core/notify.js';

export { STATE_TEXT, hm, rowPlan };

// ---- the live view --------------------------------------------------------------------------------
export function mountShop(ctx) {
  const api = ctx.api.shop;
  let snap = { reachable: false, supported: false, printers: [], queue: [] };
  const listeners = new Set();
  const account = () => String(ctx.signin?.account ?? '').toLowerCase();
  const roles = () => ctx.signin?.roles ?? [];

  const shop = {
    ok: () => Boolean(snap.reachable && snap.supported),
    snapshot: () => snap,
    printers: () => snap.printers ?? [],
    printer: (id) => (snap.printers ?? []).find((p) => p.id === id) ?? null,
    // the queue of one printer, in order, without the finished ones
    queueOf: (id) => (snap.queue ?? []).filter((e) => e.printer === id && ACTIVE.includes(e.state)).sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
    // a team printer (Hangar's printer list) → its jET Shop printer, by address, then by name
    forTeam: (p) => (snap.printers ?? []).find((x) => p?.ip && String(x.address ?? '').trim() === String(p.ip).trim())
      ?? (snap.printers ?? []).find((x) => p?.name && x.name === p.name) ?? null,
    isMine: (entry) => Boolean(entry?.by) && String(entry.by).toLowerCase() === account(),
    isStaff: () => roles().some((r) => r === 'staff' || r === 'dev'),
    call: (method, path, body) => api.call(method, path, body),
    refresh: () => api.refresh(),
    onChange: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
  };

  // A toast, and a Windows notification too when Hangar isn't the window in front. (Named tell, not notify: a
  // local notify hid the imported one, so with Hangar in the background it called itself with objects, raising
  // "[object Object] [object Object]" toasts until the stack ran out.)
  const tell = (title, body, { tone = 'info', sound = 'notification' } = {}) => {
    play(sound, { volume: 0.7 });
    toast(`${title} ${body}`.trim(), { tone, timeout: 15000, iconName: 'print', action: { label: 'Show', run: () => ctx.navigate('print')?.tab?.('queue') } });
    if (document.hidden || !document.hasFocus()) notify(ctx.api, { title, body, from: '3D Print · Queue', onClick: () => ctx.navigate('print')?.tab?.('queue') });
  };

  // what to tell whom, from jET Shop's events
  function alerts(events) {
    for (const e of events ?? []) {
      const p = shop.printer(e.printer ?? e.id);
      const where = p?.name ?? 'the printer';
      if (e.type === 'queue.started' && shop.isMine(e)) tell(`“${e.name}” started on ${where}.`, '', { tone: 'success' });
      else if (e.type === 'queue.send-failed' && (shop.isMine(e) || shop.isStaff())) tell(`“${e.name}” couldn’t be sent to ${where}.`, e.error ?? e.message ?? '', { tone: 'error', sound: 'error' });
      else if (e.type === 'queue.finished' && shop.isMine(e)) tell(`“${e.name}” ${e.ok === false ? 'stopped on' : 'is done on'} ${where}.`, e.ok === false ? '' : 'Take it off the bed when you can.', { tone: e.ok === false ? 'warning' : 'success' });
      else if (e.type === 'printer.pause' && e.kind === 'planned' && shop.isMine(e)) tell(`${where} paused for you${e.job ? ` (“${e.job}”)` : ''}.`, e.note ? `${e.note} Then press Resume.` : 'Do what the pause is for, then press Resume.', { tone: 'warning' });
      else if (e.type === 'printer.pause' && e.kind === 'fault' && (shop.isMine(e) || shop.isStaff())) tell(`${where} paused: ${e.stage || 'a problem'}${e.job ? ` (“${e.job}”)` : ''}.`, 'Someone needs to look at it.', { tone: 'error', sound: 'error' });
      else if (e.type === 'printer.state' && e.to === 'finished-clear-bed') {
        const next = p?.next;
        if (next && (shop.isMine(next) || (next.by && shop.isMine({ by: next.by })))) tell(`${where} is done, and your “${next.name}” is next.`, 'Clear the bed, then hold its button to start yours.', { tone: 'info' });
      }
    }
  }

  api.onChange((s) => {
    snap = s ?? snap;
    try {
      alerts(s?.events);
    } catch (err) {
      console.error('[shop] alert failed:', err); // an alert going wrong mustn't stop the printers updating
    }
    listeners.forEach((fn) => fn(snap));
  });
  api.snapshot().then((s) => { if (s) { snap = s; listeners.forEach((fn) => fn(snap)); } }).catch(() => {});
  return shop;
}

// ---- actions -----------------------------------------------------------------------------------------
async function act(ctx, method, path, body, done) {
  const r = await ctx.shop.call(method, path, body);
  if (!r.ok) {
    play('error');
    toast(r.data?.error?.message ?? 'jET Shop didn’t take that.', { tone: 'error', timeout: 9000 });
    return false;
  }
  if (done) toast(done, { tone: 'success' });
  ctx.shop.refresh().catch(() => {});
  return r;
}

export async function bedClear(ctx, p) {
  const next = p.next;
  const ok = await confirmDialog({
    title: `Start “${next?.name ?? 'the next plate'}” on ${p.name}?`,
    message: `Only if the bed is clear: nothing left on it from the last print. jET Shop checks the printer and its filaments, then sends it.`,
    confirmLabel: 'Bed is clear, start it',
    iconName: 'send',
  });
  if (!ok) return;
  const r = await act(ctx, 'POST', `/api/v1/printers/${encodeURIComponent(p.id)}/bed-clear`);
  if (r) {
    play('confirm');
    toast(`Sending “${r.data?.entry?.name ?? next?.name ?? 'the plate'}” to ${p.name}…${(r.data?.notes ?? []).length ? ` ${r.data.notes.join(' ')}` : ''}`, { tone: 'success', timeout: 8000 });
  }
}

async function command(ctx, p, name) {
  if (name === 'stop' && !(await confirmDialog({ title: `Stop the print on ${p.name}?`, message: `“${p.job}” can’t be resumed after this.`, confirmLabel: 'Stop it', destructive: true }))) return;
  await act(ctx, 'POST', `/api/v1/printers/${encodeURIComponent(p.id)}/${name}`, undefined, name === 'resume' ? `${p.name} resumed.` : name === 'pause' ? `${p.name} paused.` : `${p.name} stopped.`);
}

async function removeEntry(ctx, e) {
  const mine = ctx.shop.isMine(e);
  if (!(await confirmDialog({ title: `Take “${e.name}” off the queue?`, message: mine ? 'Its sliced plate is deleted from jetliquid.' : `${e.byName ?? 'A teammate'} queued it.`, confirmLabel: 'Take it off', destructive: true }))) return;
  if (await act(ctx, 'DELETE', `/api/v1/queue/${encodeURIComponent(e.id)}`)) play('delete');
}

const moveBefore = (ctx, e, beforeId) => act(ctx, 'PATCH', `/api/v1/queue/${encodeURIComponent(e.id)}`, { before: beforeId ?? null });

// at: the printer the entry is on, when the caller knows it (the printing bar's entry is the printer's own copy of
// the job, which doesn't name its printer)
function entryDialog(ctx, e, at = null) {
  const shop = ctx.shop;
  const p = shop.printer(e.printer) ?? at;
  const printingNow = Boolean(p && p.current?.id === e.id && ['printing', 'paused-planned', 'paused-fault'].includes(p.state));
  const list = shop.queueOf(e.printer);
  const i = list.findIndex((x) => x.id === e.id);
  const can = shop.isMine(e) || shop.isStaff();
  const waiting = e.state === 'waiting';
  const others = shop.printers().filter((x) => x.id !== e.printer && x.model === p?.model);
  const swatches = (e.filaments ?? []).map((f) => h('span', { class: 'swatch', title: `${f.type} ${f.color ?? ''}`, style: { background: f.color || '#888' } }));
  const facts = [
    ['Queued by', `${e.byName ?? e.by ?? 'someone'} · ${e.createdAt ? timeAgo(e.createdAt) : ''}`],
    ['Printer', `${p?.name ?? '?'}${i >= 0 ? ` · ${i + 1} in line` : ''}`],
    ['State', printingNow ? `${STATE_TEXT[p.state] ?? p.state} · ${Math.round(p.progress ?? 0)}%` : e.state],
    printingNow && Number(p.remainingMin) > 0 ? ['Time left', `${hm(p.remainingMin)} · done about ${endsAt(p.remainingMin)}`] : null,
    ['Print time', e.minutes ? hm(e.minutes) : '—'],
    ['Filament', h('span', { class: 'sq-fils' }, swatches, (e.filaments ?? []).map((f) => f.type).join(', ') || '—')],
    e.note ? ['Note', e.note] : null,
    (e.pauses ?? []).length ? ['Pauses', e.pauses.map((x) => `layer ${x.layer ?? '?'}: ${x.note ?? ''}`).join(' · ')] : null,
    e.error ? ['Problem', e.error] : null,
  ].filter(Boolean);
  const modal = openModal({
    title: e.name,
    iconName: 'list',
    body: h('div', { class: 'sq-detail' }, h('dl', {}, facts.map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]))),
    actions: [
      can && waiting && i > 0 ? { label: 'Earlier', icon: 'up', ghost: true, onClick: () => moveBefore(ctx, e, list.at(i - 1).id) } : null,
      can && waiting && i < list.length - 1 ? { label: 'Later', icon: 'down', ghost: true, onClick: () => moveBefore(ctx, e, list.at(i + 2)?.id ?? null) } : null,
      can && waiting && others.length ? { label: `Move to ${others[0].name}`, icon: 'right', ghost: true, onClick: () => act(ctx, 'PATCH', `/api/v1/queue/${encodeURIComponent(e.id)}`, { printer: others[0].id }, `Moved to ${others[0].name}’s queue.`) } : null,
      can && waiting ? { label: 'Take off', icon: 'trash', ghost: true, onClick: () => removeEntry(ctx, e) } : null,
      { label: 'Close', primary: true },
    ].filter(Boolean),
  });
  modal.el.style.setProperty('--sec', 'var(--c-print)');
}

// "4:52 PM", or "tomorrow 9:10 AM": when something this many minutes from now ends
export function endsAt(min) {
  const t = new Date(Date.now() + Math.max(0, Number(min) || 0) * 60000);
  const time = t.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const days = Math.round((new Date(t).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86400000);
  return days === 0 ? time : days === 1 ? `tomorrow ${time}` : `${t.toLocaleDateString(undefined, { weekday: 'short' })} ${time}`;
}

// ---- the Queue tab: one time line, a row per printer ----------------------------------------------------
const MIN_HOURS = 4;
const PAST_MIN = 30;

// Zoom (Ctrl+scroll): how many pixels an hour takes; null fits the board to the window. Kept for the session.
const ZOOM_STEPS = [15, 30, 60, 120, 180, 360, 720, 1440]; // minutes between the labelled ticks, the first that leaves room for a label
const TICK_PX = 64;
const ROW_EDGES = 26; // a row's padding (12 + 12) and border (1 + 1), around its name and lane

// Hangar's own resin queue (team list print-queue; components/printer-hub.js) as a row like jET Shop's: the printer's
// state in jET Shop's words, so rowPlan and the row draw it the same way. Resin entries wait until someone sends them.
function resinRow(ctx, p) {
  const st = ctx.printers?.status?.(p.id) ?? null;
  const state = !st ? 'unknown' : st.state === 'Offline' ? 'offline' : st.state === 'Paused' ? 'paused-planned'
    : ['Printing', 'Preparing'].includes(st.state) ? 'printing' : 'ready';
  return {
    id: p.id, name: p.name, model: p.model, resin: true, state,
    job: st?.job || null, progress: st?.progress ?? 0, remainingMin: st?.remainingMin ?? 0, current: null,
  };
}

export function queueBoard(ctx) {
  const shop = ctx.shop;
  const hub = ctx.printers;
  const root = h('div', { class: 'sq' });
  let dragging = null;
  let zoom = null; // px per hour; null: fit
  let layout = null; // what the last render drew: { nameW, laneW, span } (for zooming about the pointer)

  function render() {
    const shopOk = shop.ok();
    const bambu = shopOk ? shop.printers().filter((p) => p.kind === 'bambu-printer' || /Bambu/.test(p.model ?? '')) : [];
    const resin = (hub?.resinTeam?.() ?? []).map((p) => resinRow(ctx, p));
    if (!bambu.length && !resin.length) {
      fill(root, h('div', { class: 'notice' }, icon('info'), h('div', { class: 'notice-body' },
        h('p', {}, 'The shared print queue lives on jetliquid (jET Shop), and it isn’t answering just now.'),
        h('p', { class: 'faint' }, shop.snapshot().error || 'Each printer’s own queue on the Printers tab still works.'))));
      return;
    }
    const plans = [
      ...bambu.map((p) => ({ p, bars: rowPlan(p, shop.queueOf(p.id)) })),
      // a resin plate waits until someone sends it (Printers tab): never "sending" on its own
      ...resin.map((p) => ({ p, bars: rowPlan(p, (hub.queueOf(p.id) ?? []).map((e) => ({ ...e, state: 'waiting' }))) })),
    ];
    const longest = Math.max(MIN_HOURS * 60, ...plans.flatMap((x) => x.bars.map((b) => b.end)));
    // the width there is for the time line, and how long it shows: all of the queue, and more when zoomed out
    const nameW = 232; // --sq-name (220) + the gap (12)
    const room = Math.max(320, root.clientWidth - nameW - ROW_EDGES);
    const needed = Math.ceil(longest / 60) * 60 + PAST_MIN;
    const span = zoom ? Math.max(needed, (room / zoom) * 60) : needed; // zoomed out: exactly the window's worth
    const laneW = zoom ? Math.round((span / 60) * zoom) : room;
    const pxHour = (laneW / span) * 60;
    const step = ZOOM_STEPS.find((m) => (m / 60) * pxHour >= TICK_PX) ?? 1440; // minutes
    layout = { nameW, laneW, span };
    root.style.setProperty('--sq-w', `${laneW}px`);
    root.classList.toggle('zoomed', Boolean(zoom));
    const x = (min) => `${((min + PAST_MIN) / span) * 100}%`;
    const w = (a, b) => `${((b - a) / span) * 100}%`;
    // the ticks: "now", then the clock times every `step` minutes ("3 PM", "3:30", "Wed" at midnight), none
    // so close to now that its label runs into "now"
    const ticks = clockTicks(Date.now(), step, span - PAST_MIN, ((TICK_PX * 0.75) / pxHour) * 60);
    fill(root,
      h('div', { class: 'sq-head' },
        h('div', { class: 'sq-corner' }, 'Printers',
          zoom ? h('button', { class: 'btn btn-sm btn-ghost sq-fit', type: 'button', title: 'Back to the whole queue on screen', onclick: () => { zoom = null; render(); root.scrollLeft = 0; } }, 'Fit') : null),
        h('div', { class: 'sq-axis' },
          h('span', { class: 'sq-tick now', style: { left: x(0) } }, 'now'),
          ticks.map((t) => h('span', { class: `sq-tick${t.day ? ' day' : ''}`, style: { left: x(t.m) } }, t.text)))),
      plans.map(({ p, bars }) => {
        const q = p.resin ? hub.queueOf(p.id) : shop.queueOf(p.id);
        const waiting = p.resin ? q.length : q.filter((e) => e.state === 'waiting').length;
        const needs = ['finished-clear-bed', 'paused-planned', 'paused-fault'].includes(p.state);
        return h('div', { class: `sq-row${needs ? ' needs' : ''}${p.resin ? ' resin' : ''}`, dataset: { state: p.state } },
          h('div', { class: 'sq-name' },
            h('span', { class: `sq-dot ${p.state}` }),
            h('div', {},
              h('b', {}, p.name),
              // printing: the percent and the time left side by side (when it's done in the hover)
              h('div', { class: 'faint sq-state', title: p.state === 'printing' && Number(p.remainingMin) > 0 ? `Done about ${endsAt(p.remainingMin)}` : '' },
                [STATE_TEXT[p.state] ?? p.state,
                  p.state === 'printing' ? `${Math.round(p.progress ?? 0)}%` : '',
                  p.state === 'printing' && Number(p.remainingMin) > 0 ? h('span', { class: 'sq-left' }, `${hm(p.remainingMin)} left`) : '',
                  waiting ? `${waiting} waiting` : '', p.resin ? 'resin' : ''].filter(Boolean).flatMap((x, i) => (i ? [' · ', x] : [x]))),
              p.resin ? null : h('div', { class: 'sq-actions' },
                shop.isStaff() && p.next && ['finished-clear-bed', 'ready'].includes(p.state)
                  ? h('button', { class: 'btn btn-sm btn-primary', type: 'button', title: 'Only when nothing is left on the bed', onclick: () => bedClear(ctx, p) }, icon('send'), 'Bed clear, start next') : null,
                shop.isStaff() && p.state === 'printing' ? h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => command(ctx, p, 'pause') }, 'Pause') : null,
                (shop.isStaff() || shop.isMine(p.current)) && p.state.startsWith('paused') ? h('button', { class: 'btn btn-sm', type: 'button', onclick: () => command(ctx, p, 'resume') }, 'Resume') : null,
                shop.isStaff() && ['printing', 'paused-planned', 'paused-fault'].includes(p.state) ? h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => command(ctx, p, 'stop') }, 'Stop') : null))),
          h('div', {
            class: 'sq-lane',
            ondragover: (ev) => { if (!p.resin && dragging?.printer === p.id) ev.preventDefault(); },
            ondrop: (ev) => {
              ev.preventDefault();
              if (p.resin || dragging?.printer !== p.id) return;
              const target = ev.target.closest?.('[data-entry]')?.dataset.entry;
              if (target && target !== dragging.id) moveBefore(ctx, dragging, target);
              else if (!target) moveBefore(ctx, dragging, null);
            },
          },
          h('span', { class: 'sq-nowline', style: { left: x(0) } }),
          ticks.map((t) => h('span', { class: `sq-grid${t.minor ? ' minor' : ''}`, style: { left: x(t.m) } })),
          bars.length ? bars.map((b, i) => {
            const e = b.entry;
            const draggable = !p.resin && b.kind === 'waiting' && (shop.isMine(e) || shop.isStaff());
            const byName = e?.byName ?? null;
            const label = b.kind === 'current' ? `${b.name}${byName ? ` · ${byName}` : ''} · ${Math.round((b.done ?? 0) * 100)}% · ${hm(Math.round(b.end))} left` : `${i + (bars[0]?.kind === 'current' ? 0 : 1)} · ${b.name}${byName ? ` · ${byName}` : ''}`;
            // The bar is placed in time (shop-plan.js rowPlan: it started that long ago, ends that long from now),
            // so what's done is the part before the now line, worked out from the time (a print longer ago than
            // the board shows is cut off at its left edge: clipped).
            const from = Math.max(-PAST_MIN, b.start);
            const clipped = b.start < -PAST_MIN;
            const doneAt = b.kind === 'current' ? Math.min(100, Math.max(0, ((0 - from) / Math.max(1e-6, b.end - from)) * 100)) : 0;
            return h('button', {
              type: 'button',
              class: `sq-bar ${b.kind}${b.paused ? ' paused' : ''}${clipped ? ' clipped' : ''}${!p.resin && b.kind === 'waiting' && i === (bars[0]?.kind === 'current' ? 1 : 0) && p.state === 'finished-clear-bed' ? ' next-up' : ''}`,
              style: { left: x(from), width: w(from, b.end), '--done': `${doneAt.toFixed(2)}%` },
              title: `${b.name}${byName ? ` · queued by ${byName}` : ''}${b.kind === 'current' ? ` · ${Math.round((b.done ?? 0) * 100)}% done, about ${hm(Math.round(b.end))} left${clipped ? ` (started ${hm(Math.round(-b.start))} ago)` : ''}` : e?.minutes ? ` · ${hm(e.minutes)}` : ''}${p.resin && b.kind !== 'current' ? ' · send it from the Printers tab' : ''}`,
              draggable: draggable ? 'true' : undefined,
              dataset: e ? { entry: e.id } : {},
              ondragstart: () => { dragging = e; },
              ondragend: () => { dragging = null; },
              // a resin plate is sent (and its details shown) on the Printers tab
              onclick: () => (p.resin ? ctx.navigate('print')?.tab?.('printers') : e ? entryDialog(ctx, e, p) : null),
            }, h('span', { class: 'sq-bar-label' }, label));
          }) : h('span', { class: 'sq-empty faint', style: { left: x(0) } }, p.state === 'offline' ? 'Offline' : 'Nothing queued')));
      }),
      h('div', { class: 'sq-key faint' },
        h('span', {}, h('i', { class: 'k current' }), 'printing (darker: up to now)'),
        h('span', {}, h('i', { class: 'k waiting' }), 'queued, in order'),
        h('span', {}, h('i', { class: 'k next' }), 'next: waits for the bed to be cleared'),
        h('span', {}, h('i', { class: 'k needs' }), 'needs a person'),
        h('span', {}, 'Drag a plate to reorder; click one for details. Scroll sideways through time; Ctrl+scroll to zoom.')));
    keepLabels();
  }

  // A bar that starts left of the window (scrolled past, or a print that started long ago) keeps its words in view:
  // the label slides along inside it, as does "Nothing queued".
  function keepLabels() {
    const name = root.querySelector('.sq-name');
    if (!name) return;
    const edge = name.getBoundingClientRect().right + 12;
    for (const bar of root.querySelectorAll('.sq-bar')) {
      const r = bar.getBoundingClientRect();
      const label = bar.firstChild;
      if (label) label.style.paddingLeft = `${Math.max(0, Math.min(r.width - 60, edge - r.left))}px`;
    }
    for (const empty of root.querySelectorAll('.sq-empty')) {
      empty.style.transform = '';
      const r = empty.getBoundingClientRect();
      empty.style.transform = `translate(${Math.max(0, edge - r.left)}px, -50%)`;
    }
  }
  root.addEventListener('scroll', keepLabels, { passive: true });

  // Ctrl+scroll: zoom about the time under the pointer (it stays under the pointer); a plain scroll is left alone,
  // and Shift+scroll (or a touchpad's sideways swipe) moves along the time line.
  // Zoomed out past the whole queue, the line shows more hours (down to a week across the window); Fit goes back.
  root.addEventListener('wheel', (ev) => {
    if (!ev.ctrlKey || !layout) return;
    ev.preventDefault();
    const box = root.getBoundingClientRect();
    const lane = root.querySelector('.sq-lane');
    if (!lane) return;
    const laneStart = lane.getBoundingClientRect().left - box.left + root.scrollLeft; // where the time line starts, in the board
    const pointer = ev.clientX - box.left; // in the window
    const atMin = (Math.max(0, pointer + root.scrollLeft - laneStart) / layout.laneW) * layout.span;
    const room = Math.max(320, root.clientWidth - layout.nameW - ROW_EDGES);
    const now = zoom ?? (layout.laneW / layout.span) * 60;
    zoom = Math.min(room, Math.max(room / (7 * 24), now * (ev.deltaY < 0 ? 1.25 : 0.8)));
    render();
    root.scrollLeft = Math.max(0, laneStart + (atMin / layout.span) * layout.laneW - pointer);
  }, { passive: false });

  hub?.ready?.();
  render();
  const offs = [shop.onChange(() => render()), hub?.on?.(() => render()), ctx.store?.on?.(({ list }) => { if (list === 'print-queue') render(); })].filter((f) => typeof f === 'function');
  const tick = setInterval(render, 30000);
  // a narrower or wider window fits again when fitting
  const ro = new ResizeObserver(() => { if (!zoom) render(); });
  ro.observe(root);
  root.dispose = () => { for (const off of offs) off(); clearInterval(tick); ro.disconnect(); };
  return root;
}

// ---- the strip on 3D Print's Start tab -------------------------------------------------------------------
export function queueStrip(ctx, { open }) {
  const shop = ctx.shop;
  const root = h('div', { class: 'sq-strip' });
  function render() {
    if (!shop.ok()) return fill(root);
    const printers = shop.printers().filter((p) => p.kind === 'bambu-printer' || /Bambu/.test(p.model ?? ''));
    fill(root,
      h('div', { class: 'sq-strip-head' }, h('b', {}, icon('list'), 'Print queue'), h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: open }, 'Open', icon('right'))),
      h('div', { class: 'sq-strip-rows' }, printers.map((p) => {
        const waiting = shop.queueOf(p.id).filter((e) => e.state === 'waiting');
        return h('button', { type: 'button', class: `sq-strip-row ${p.state}`, onclick: open },
          h('span', { class: `sq-dot ${p.state}` }),
          h('b', {}, p.name),
          h('span', {}, p.job && p.state !== 'ready' && p.state !== 'finished-clear-bed' ? `${STATE_TEXT[p.state] ?? p.state}: ${p.job}${p.state === 'printing' ? ` · ${Math.round(p.progress ?? 0)}%` : ''}` : STATE_TEXT[p.state] ?? p.state),
          h('span', { class: 'faint' }, waiting.length ? `next: ${waiting[0].name}${waiting.length > 1 ? ` +${waiting.length - 1}` : ''}` : 'nothing waiting'));
      })));
  }
  render();
  shop.onChange(() => render());
  return root;
}

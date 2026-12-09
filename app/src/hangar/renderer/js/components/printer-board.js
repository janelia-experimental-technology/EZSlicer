// The team's printers, live: a card per printer (what it's printing, each nozzle and the AMS
// units feeding it, the queue, Refresh) for 3D Print › Printers, and a compact strip for Home
// and the Start tab. Data comes from ctx.printers (printer-hub.js).
import { fill, h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { confirmDialog, openPopover, toast } from '../ui/popups.js';
import { play } from '../core/sounds.js';
import { amsHead, amsLetter, feedsOf, sideName, slotLabel, spool, twoNozzles } from '../slicer/ams.js';
import { RUNNING, isResin } from './printer-hub.js';
import { addToQueue, hm, queueView } from './print-queue.js';
import { flight } from '../ui/fx.js';
import { partPic } from '../ui/part-pic.js';
import { printerIcon } from '../ui/printer-icons.js';

export const SHORT = { 'Bambu Lab X1 Carbon': 'X1C', 'Bambu Lab X1E': 'X1E', 'Bambu Lab X1': 'X1', 'Bambu Lab H2D': 'H2D', 'Bambu Lab H2D Pro': 'H2D Pro', 'Bambu Lab P1S': 'P1S', 'Bambu Lab A1': 'A1', 'Elegoo Jupiter': 'Jupiter', 'Elegoo Mars 5 Ultra': 'Mars 5U' };
const STALE_MS = 2 * 60 * 1000;
const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
function finishAt(min) {
  const t = Date.now() + min * 60000;
  const d = new Date(t);
  if (d.toDateString() === new Date().toDateString()) return clock(t);
  const tomorrow = new Date(Date.now() + 86400000).toDateString() === d.toDateString();
  return `${tomorrow ? 'tomorrow' : d.toLocaleDateString([], { weekday: 'short' })} ${clock(t)}`;
}
// print_error 0x0300400C reads 0300-400C, as in Bambu's error list
const errorCode = (n) => Number(n).toString(16).toUpperCase().padStart(8, '0').replace(/(.{4})/, '$1-');
const deg = (v) => `${Math.round(Number(v) || 0)}°`;
const temp = (now, target) => (target > 0 ? `${deg(now)} / ${deg(target)}` : deg(now));

// The one-line state of a printer: tone (colour), label, and what it's busy with.
export function stateOf(st) {
  if (!st) return { tone: 'idle', label: 'Not connected' };
  if (st.state === 'Offline') return { tone: 'off', label: 'Can’t reach it' };
  if (st.state === 'Connecting') return { tone: 'idle', label: 'Connecting…' };
  if (st.error) return { tone: 'warn', label: 'Connection lost' };
  if (st.updatedAt && Date.now() - st.updatedAt > STALE_MS) return { tone: 'warn', label: `No news since ${clock(st.updatedAt)}` };
  switch (st.state) {
    case 'Printing': return { tone: 'run', label: 'Printing', detail: st.stage };
    case 'Preparing': return { tone: 'run', label: st.stage || 'Getting ready' };
    case 'Slicing': return { tone: 'run', label: 'Slicing' };
    case 'Paused': return { tone: 'warn', label: 'Paused', detail: st.stage };
    case 'Finished': return { tone: 'ok', label: 'Finished' };
    case 'Failed': return { tone: 'bad', label: 'Failed' };
    case 'Idle': return { tone: 'idle', label: 'Ready' };
    default: return { tone: 'idle', label: st.state || 'Unknown' };
  }
}
// has heard from the printer (after "Connection lost" the last report still shows)
const live = (st) => Boolean(st?.updatedAt) && !['Offline', 'Connecting'].includes(st.state);
const busy = (st) => live(st) && RUNNING.includes(st.state);

function pill(st) {
  const s = stateOf(st);
  return h('span', { class: `pstate ${s.tone}`, dataset: { k: 'state' } }, h('span', { class: 'pstate-dot' }), s.label);
}

function loadedText(n, st) {
  if (!n.feed) return n.loaded ? 'Filament loaded' : 'Nothing loaded';
  const t = n.feed.external
    ? (st.external ?? []).find((x) => x.id === n.feed.id || !twoNozzles(st))
    : (st.ams ?? []).find((u) => u.id === n.feed.ams)?.trays.find((x) => x.slot === n.feed.slot);
  if (!t) return n.feed.external ? 'External spool' : `AMS ${amsLetter(n.feed.ams)} · slot ${n.feed.slot + 1}`;
  return { t, text: `${t.family || t.type || 'Filament'}`, where: slotLabel(t, st) };
}

// ---- one printer, full size --------------------------------------------------------------------
// A block per printer, top to bottom: what it's printing and how far along, then each nozzle with
// the AMS feeding it, then the queue. In the simple view the details (class "pd") are hidden and
// the short versions (class "ps") show instead; see mountPrinterBoard for how they come and go.
function jobPart(ctx, p, st) {
  const job = ctx.printers.job(p.id);
  const run = busy(st);
  const has = live(st) && (st.job || st.kind === 'resin') && (run || ['Finished', 'Failed'].includes(st.state));
  if (!has) {
    const next = ctx.printers.queueOf(p.id)[0];
    const failed = live(st) && st.state === 'Failed';
    const finished = live(st) && st.state === 'Finished';
    const last = failed ? `The last print failed${st.printError ? ` (error ${errorCode(st.printError)})` : ''}.` : finished ? 'The last print finished.' : st?.job ? `Last: ${st.job}` : 'The plate is free.';
    return h('section', { class: 'pjob idle' },
      h('div', { class: 'pjob-top' },
        h('div', { class: `pjob-thumb none${failed ? ' bad' : ''}` }, icon(failed ? 'alert' : st?.state === 'Idle' || finished ? 'check' : 'print')),
        h('div', { class: 'pjob-what' },
          h('h4', {}, 'Nothing printing'),
          h('div', { class: 'pjob-sub' }, last),
          next ? h('div', { class: 'pjob-next' }, icon('list'), 'Next up: ', h('b', {}, next.name)) : null)),
      temps(st));
  }
  const s = stateOf(st);
  const fils = job?.filaments ?? [];
  return h('section', { class: 'pjob' },
    h('div', { class: 'pjob-top' },
      job?.thumb ? partPic(job.thumb, 'pjob-thumb') : h('div', { class: `pjob-thumb none${job?.loading ? ' loading' : ''}` }, icon('cube')),
      h('div', { class: 'pjob-what' },
        h('h4', { title: st.job || '' }, st.job || 'Printing'),
        h('div', { class: `pjob-sub${st.state === 'Printing' || st.state === 'Paused' ? ' pd' : ''}` },
          st.state === 'Finished' ? 'Done. Clear the plate for the next one.'
            : st.state === 'Failed' ? (st.printError ? `Error ${errorCode(st.printError)}` : 'The print stopped.')
              : !st.job ? 'The printer doesn’t say which file.'
              : s.detail || (st.state === 'Preparing' ? s.label : [job?.grams ? `${Math.round(job.grams)} g` : '', job?.seconds ? `sliced for ${hm(job.seconds / 60)}` : ''].filter(Boolean).join(' · '))),
        fils.length ? h('div', { class: 'pjob-fils pd' }, fils.slice(0, 4).map((x) => h('span', { class: 'pjob-fil' }, h('span', { class: 'swatch', style: { background: x.color || '#888' } }), x.type, h('i', {}, `${Math.round(x.grams)} g`)))) : null)),
    run || st.state === 'Finished' ? progress(st) : null,
    temps(st));
}

// The progress bar: how far along, time left and when it'll be done, and the layer.
function progress(st) {
  const done = st.state === 'Finished';
  const pct = done ? 100 : Math.max(0, Math.min(100, Number(st.progress) || 0));
  return h('div', { class: `pprog${st.state === 'Paused' ? ' paused' : ''}${done ? ' done' : ''}`, role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(pct), dataset: { k: 'prog' } },
    h('div', { class: 'pprog-top' },
      h('div', { class: 'pprog-pct', dataset: { k: 'pct' } }, String(pct), h('small', {}, '%')),
      done ? h('div', { class: 'pprog-time' }, h('b', {}, 'Finished'))
        : h('div', { class: 'pprog-time' },
          h('b', { dataset: { k: 'left' } }, st.remainingMin ? `${hm(st.remainingMin)} left` : st.state === 'Paused' ? 'Paused' : st.kind === 'resin' ? '' : 'Working it out…'),
          h('span', { class: 'pd', dataset: { k: 'eta' } }, st.remainingMin ? `done at ${finishAt(st.remainingMin)}` : ''))),
    h('div', { class: 'pprog-bar' }, h('span', { class: 'pprog-fill', dataset: { k: 'bar' }, style: { width: `${pct}%` } })),
    h('div', { class: 'pprog-foot pd' },
      h('span', {}, 'Layer ', h('b', { dataset: { k: 'layer' } }, st.totalLayers ? `${st.layer} of ${st.totalLayers}` : '—')),
      st.speed && !done ? h('span', {}, h('b', {}, st.speed), ' speed') : null));
}

function temps(st) {
  if (!live(st) || st.kind === 'resin') return null;
  return h('div', { class: 'ptemps pd' },
    h('span', { class: 'ptemp' }, icon('layers'), 'Bed ', h('b', { dataset: { k: 'bed' } }, temp(st.bedTemp, st.bedTarget))),
    st.chamberTemp ? h('span', { class: 'ptemp' }, icon('box'), 'Chamber ', h('b', { dataset: { k: 'chamber' } }, temp(st.chamberTemp, st.chamberTarget))) : null);
}

// One AMS (or only the external spool) as a row of spools; the external spool rides at the end.
function amsRow(head, trays, external, st) {
  return h('div', { class: 'pams' },
    head,
    h('div', { class: 'pams-row' },
      trays.map((t) => spool(t, { status: st })),
      trays.length && external.length ? h('span', { class: 'pams-sep', 'aria-hidden': 'true' }) : null,
      external.map((t) => spool(t, { status: st }))));
}

// The size Hangar slices for (Printers › Nozzle) when the printer reports another: an X1 doesn't
// detect its nozzle, it reports the size set on its own screen. '' when they agree or either is unknown.
function sizeNote(n, p) {
  const set = Number(p?.nozzle) || 0;
  if (!set || !n.diameter || Math.abs(n.diameter - set) < 0.001) return '';
  return `Hangar slices for ${set} mm`;
}

function nozzlePart(n, st, p) {
  const two = twoNozzles(st);
  const f = feedsOf(st, two ? n.id : null);
  const l = loadedText(n, st);
  const printingHere = busy(st) && n.active;
  const note = sizeNote(n, p);
  const rows = f.units.map((u, i) => amsRow(amsHead(u), u.trays, i === f.units.length - 1 ? f.external : [], st));
  if (!f.units.length && f.external.length) rows.push(amsRow(h('div', { class: 'ams-head' }, h('b', {}, 'External spool')), [], f.external, st));
  return h('div', { class: `pnoz${printingHere ? ' active' : ''}${two ? ` side-${n.side}` : ''}` },
    h('div', { class: 'pnoz-head' },
      h('div', { class: 'pnoz-name' },
        h('h5', {}, two ? `${sideName(n.side)} nozzle` : 'Nozzle', printingHere ? h('span', { class: 'pnoz-badge' }, 'printing') : null),
        h('div', { class: 'pnoz-sub' }, [n.diameter ? `${n.diameter} mm${note ? ' on the printer' : ''}` : '', n.kind].filter(Boolean).join(' · ')),
        note ? h('div', {
          class: 'pnoz-note',
          title: `The printer says ${n.diameter} mm: that's the size set on its own screen. If a ${p.nozzle} mm nozzle is on it, set ${p.nozzle} mm on the printer's screen too (its nozzle settings), or it asks about the nozzle before each print. If not, change the size back in Printer details.`,
        }, icon('alert'), `${note}: set it on the printer’s screen too`) : null),
      h('div', { class: `pnoz-temp${n.target > 0 ? ' hot' : ''}`, dataset: { k: `noz-${n.id}` } }, temp(n.temp, n.target))),
    h('div', { class: 'pnoz-loaded' },
      typeof l === 'string'
        ? h('span', { class: 'faint' }, l)
        : [h('span', { class: 'swatch', style: { background: l.t.color || '#888' } }), h('b', {}, l.text), h('span', { class: 'faint' }, l.where)]),
    rows.length ? rows : h('div', { class: 'ams-empty' }, 'No AMS on this nozzle.'));
}

function filamentPart(st, p) {
  if (!live(st) || st.kind === 'resin') return null;
  const nozzles = st.nozzles?.length ? st.nozzles : [{ id: 0, side: '', temp: st.nozzleTemp, target: 0, feed: null, active: true }];
  return h('section', { class: 'pfil-wrap pd' },
    h('h4', { class: 'pcard-h' }, icon('droplet'), nozzles.length > 1 ? 'Nozzles and AMS' : 'Nozzle and AMS'),
    h('div', { class: `pfil${nozzles.length > 1 ? ' two' : ''}` }, nozzles.map((n) => nozzlePart(n, st, p))));
}

// The simple view of the nozzles: per nozzle what's loaded, and a dot per spool feeding it.
function filamentSimple(st) {
  if (!live(st) || st.kind === 'resin') return null;
  const two = twoNozzles(st);
  const nozzles = st.nozzles?.length ? st.nozzles : [{ id: 0, side: '', feed: null, active: true }];
  return h('section', { class: 'pfil-simple ps' }, nozzles.map((n) => {
    const l = loadedText(n, st);
    const f = feedsOf(st, two ? n.id : null);
    const trays = [...f.units.flatMap((u) => u.trays), ...f.external];
    return h('div', { class: `pfs${busy(st) && n.active ? ' active' : ''}` },
      h('span', { class: 'pfs-side', title: two ? `${sideName(n.side)} nozzle` : 'Nozzle' }, two ? n.side[0].toUpperCase() : icon('droplet')),
      typeof l === 'string' ? h('span', { class: 'pfs-name faint' }, l) : [h('span', { class: 'swatch', style: { background: l.t.color || '#888' } }), h('span', { class: 'pfs-name' }, l.text)],
      h('span', { class: 'pfs-dots' }, trays.map((t) => h('span', {
        class: `pfs-dot${t.empty ? ' void' : ''}${t.feeding ? ' on' : ''}`,
        title: t.empty ? `${slotLabel(t, st)}: empty` : `${slotLabel(t, st)}: ${t.type}${t.remain !== null && t.remain !== undefined ? ` · ${t.remain}% left` : ''}`,
        style: { '--spool': t.color || '#888' },
      }))));
  }));
}

// The simple view of the queue: one line.
function queueSimple(ctx, p) {
  const items = ctx.printers.queueOf(p.id);
  return h('section', { class: 'pq-simple ps' },
    icon('list'),
    items.length ? h('span', { class: 'pq-simple-text' }, h('b', {}, `${items.length} waiting`), ' · next: ', h('span', { title: items[0].name }, items[0].name)) : h('span', { class: 'pq-simple-text faint' }, 'Nothing in the queue'),
    h('button', { class: 'icon-btn sm', type: 'button', title: 'Add to the queue', onclick: () => addToQueue(ctx, { printerId: p.id }) }, icon('plus')));
}

function problemPart(ctx, p, st) {
  if (st?.state === 'Offline') {
    return h('div', { class: 'pcard-problem warn' }, icon('alert'),
      h('div', {}, h('b', {}, isResin(p) ? `Can’t reach ${p.ip || 'the printer'}` : `No word from ${p.name} through jET Shop`), h('p', { class: 'pd' }, `${String(st.error ?? '').replace(/\s*Is it on.*$/, '')} ${isResin(p) ? 'Check it’s on and its network is on (Settings › Network on the printer). Hangar keeps asking.' : 'jET Shop on jetliquid talks to the printer for every PC. Check the printer is on and in LAN mode; Hangar asks again every minute.'}`)),
      h('button', { class: 'btn btn-sm', type: 'button', onclick: () => ctx.printers.refresh(p.id) }, icon('rotate'), 'Try now'));
  }
  if (!st || st.state === 'Connecting') {
    return h('div', { class: 'pcard-problem quiet' }, h('span', { class: 'pstate-dot spin' }), h('div', {}, h('b', {}, 'Connecting…')));
  }
  return null;
}

function moreMenu(ctx, p, st, anchor) {
  const run = busy(st);
  let pop = null;
  const item = (ic, label, fn, cls = '') => h('button', { class: `pmenu-item ${cls}`, type: 'button', onclick: () => { pop.close(); fn(); } }, icon(ic), label);
  const menu = h('div', { class: 'pmenu' },
    item('edit', 'Edit printer details…', () => ctx.navigate('print')?.open?.(p.id, 'printers')),
    run && st.state !== 'Paused' ? item('clock', 'Pause the print', () => command(ctx, p, 'pause')) : null,
    run && st.state === 'Paused' ? item('right', 'Resume the print', () => command(ctx, p, 'resume')) : null,
    run ? item('x', 'Stop the print…', () => command(ctx, p, 'stop'), 'danger') : null);
  pop = openPopover(anchor, menu, { width: 230 });
}

async function command(ctx, p, name) {
  if (name === 'stop' && !(await confirmDialog({ title: `Stop the print on ${p.name}?`, message: 'It can’t be resumed after stopping.', confirmLabel: 'Stop print', destructive: true }))) return;
  try {
    if (isResin(p)) await ctx.printers.controlResin(p, name);
    else await ctx.api.printers.command(p.id, name);
    play('confirm');
  } catch (err) {
    play('error');
    toast(err.message, { tone: 'error' });
  }
}

function card(ctx, p, simple = false) {
  const st = ctx.printers.status(p.id);
  const s = stateOf(st);
  const refreshing = st?.refreshing || st?.connecting;
  const more = h('button', { class: 'icon-btn sm', type: 'button', title: 'More', onclick: (e) => moreMenu(ctx, p, st, e.currentTarget) }, icon('more'));
  const problem = problemPart(ctx, p, st);
  return h('article', { class: `pcard tone-${s.tone}${simple ? ' simple' : ''}${isResin(p) ? ' resin' : ''}`, dataset: { id: p.id } },
    h('header', { class: 'pcard-head' },
      h('div', { class: 'pcard-badge', title: p.model ?? '' }, printerIcon(p.model), SHORT[p.model] ? h('span', { class: 'pcard-badge-name' }, SHORT[p.model]) : null),
      h('div', { class: 'pcard-title' },
        h('h3', {}, p.name),
        h('div', { class: 'pcard-sub pd' }, [p.model, p.location, p.ip].filter(Boolean).join(' · '))),
      pill(st),
      h('button', { class: `btn btn-sm pcard-refresh${refreshing ? ' busy' : ''}`, type: 'button', title: 'Ask the printer for everything again', onclick: () => { play('click-soft'); ctx.printers.refresh(p.id); } }, icon('rotate'), h('span', { class: 'pd' }, 'Refresh')),
      more),
    problem ?? [jobPart(ctx, p, st), filamentPart(st, p), filamentSimple(st)],
    h('section', { class: 'pcard-queue pd' }, queueView(ctx, p)),
    queueSimple(ctx, p));
}

// What changes the card's layout (rebuild); the numbers in between are patched in place.
function shape(ctx, p) {
  const st = ctx.printers.status(p.id);
  const job = ctx.printers.job(p.id);
  return JSON.stringify([p.name, p.model, p.nozzle, p.location, p.ip, st?.state, Boolean(st?.error), st?.stage, st?.speed, st?.job, st?.connecting, st?.refreshing, st?.printError,
    stateOf(st).label, job?.thumb ? job.key : '', job?.grams, job?.loading,
    (st?.nozzles ?? []).map((n) => [n.id, n.active, n.loaded, n.feed, n.diameter, n.kind, n.target > 0]),
    (st?.ams ?? []).map((u) => [u.id, u.type, u.nozzle, u.humidityPct, Math.round(Number(u.temp) || 0), u.dryMin, u.trays.map((t) => [t.empty, t.type, t.color, t.remain, t.feeding])]),
    (st?.external ?? []).map((t) => [t.id, t.type, t.color, t.feeding]), Boolean(st?.chamberTemp),
    ctx.printers.queueOf(p.id).map((q) => [q.id, q.updatedAt, ctx.printers.isLocal(q.id)])]);
}

function patch(el, st) {
  const set = (k, text) => {
    const x = el.querySelector(`[data-k="${k}"]`);
    if (x && x.textContent !== text) x.textContent = text;
  };
  if (!st) return;
  const pct = st.state === 'Finished' ? 100 : Math.max(0, Math.min(100, Number(st.progress) || 0));
  const pctEl = el.querySelector('[data-k="pct"]');
  if (pctEl?.firstChild && pctEl.firstChild.textContent !== String(pct)) pctEl.firstChild.textContent = String(pct);
  const bar = el.querySelector('[data-k="bar"]');
  if (bar) bar.style.width = `${pct}%`;
  el.querySelector('[data-k="prog"]')?.setAttribute('aria-valuenow', String(pct));
  set('layer', st.totalLayers ? `${st.layer} of ${st.totalLayers}` : '—');
  set('left', st.remainingMin ? `${hm(st.remainingMin)} left` : st.state === 'Paused' ? 'Paused' : st.kind === 'resin' ? '' : 'Working it out…');
  set('eta', st.remainingMin ? `done at ${finishAt(st.remainingMin)}` : '');
  set('bed', temp(st.bedTemp, st.bedTarget));
  set('chamber', temp(st.chamberTemp, st.chamberTarget));
  for (const n of st.nozzles ?? []) set(`noz-${n.id}`, temp(n.temp, n.target));
}

// ---- the simple view: details blow away, planes drop them back -------------------------------------
const rand = (lo, hi) => lo + Math.random() * (hi - lo);
const calm = () => document.documentElement.classList.contains('reduce-motion') || matchMedia('(prefers-reduced-motion: reduce)').matches;
const shown = (el) => el.getClientRects().length > 0;

// what flies: a whole detail, or the parts of a big one (each nozzle, each queue row)
function piecesOf(el) {
  if (el.matches('.pfil-wrap')) return [...el.querySelectorAll(':scope > .pcard-h, .pnoz')];
  if (el.matches('.pcard-queue')) return [...el.querySelectorAll('.pq-head, .pq-row, .pq-empty')];
  return [el];
}
const detailPieces = (root) => [...root.querySelectorAll('.pd')].filter(shown).flatMap(piecesOf).filter(shown);

// a gust across a block: a few streaks of wind
function gust(cardEl) {
  const w = cardEl.clientWidth;
  for (let i = 0; i < 5; i += 1) {
    const streak = h('span', { class: 'pgust', style: { top: `${rand(12, 88)}%`, width: `${rand(25, 55)}%` } });
    cardEl.append(streak);
    streak.animate([{ transform: 'translateX(-110%)', opacity: 0 }, { opacity: 0.9, offset: 0.3 }, { transform: `translateX(${w * 1.1}px)`, opacity: 0 }],
      { duration: rand(380, 560), delay: i * 60 + rand(0, 60), easing: 'cubic-bezier(.4,0,.6,1)', fill: 'both' }).finished.finally(() => streak.remove());
  }
}

function blowAway(pieces, topOf) {
  return pieces.map((el) => {
    const r = el.getBoundingClientRect();
    const rot = rand(8, 26) * (Math.random() < 0.8 ? 1 : -1);
    return el.animate([
      { transform: 'none', opacity: 1, filter: 'blur(0)' },
      { transform: `translateX(-8px) rotate(${-rot / 5}deg)`, opacity: 1, offset: 0.18 },
      { transform: `translate(${rand(200, 340)}px, ${rand(-80, 10)}px) rotate(${rot}deg) scale(0.9)`, opacity: 0, filter: 'blur(1.5px)' },
    ], { duration: rand(480, 680), delay: Math.min(220, Math.max(0, r.top - topOf(el)) * 0.3) + rand(0, 90), easing: 'cubic-bezier(.55,0,.85,.35)', fill: 'forwards' });
  });
}

// planes cross the block (one over each half); each detail drops in as a plane passes over it
function planesDrop(cardEl, pieces) {
  const r = cardEl.getBoundingClientRect();
  const crossMs = 1000;
  const lanes = [{ y: 0.3, delay: 80 }, { y: 0.72, delay: 260 }];
  for (const lane of lanes) {
    flight({ x0: r.left - 30, y0: r.top + r.height * lane.y - 14, x1: r.right + 40, y1: r.top + r.height * lane.y + 18, bend: 0.06, duration: crossMs, delay: lane.delay, color: 'var(--c-print)', size: 24, trail: true });
  }
  return pieces.map((el) => {
    const e = el.getBoundingClientRect();
    const lane = (e.top + e.height / 2 - r.top) / r.height < 0.52 ? lanes[0] : lanes[1];
    const across = Math.max(0, Math.min(1, (e.left + e.width / 2 - r.left) / r.width));
    return el.animate([
      { transform: `translateY(-30px) rotate(${rand(-6, 6)}deg) scale(0.96)`, opacity: 0 },
      { transform: 'translateY(5px) rotate(0deg) scale(1)', opacity: 1, offset: 0.65 },
      { transform: 'translateY(-2px)', offset: 0.85 },
      { transform: 'none', opacity: 1 },
    ], { duration: 560, delay: lane.delay + 140 + across * crossMs * 0.82, easing: 'ease-out', fill: 'backwards' });
  });
}

const settle = (anims) => Promise.all(anims.map((x) => x.finished.catch(() => {})));

// A block's height from what it was to what it is now (it shrinks or grows as the details go)
function growFrom(cardEl, before) {
  const after = cardEl.getBoundingClientRect().height;
  if (Math.abs(after - before) < 1) return null;
  return cardEl.animate([{ height: `${before}px` }, { height: `${after}px` }], { duration: 440, easing: 'cubic-bezier(.2,.7,.2,1)' });
}

export function mountPrinterBoard(host, ctx, { details = [] } = {}) {
  const hub = ctx.printers;
  const cards = new Map(); // id -> { el, shape }
  let simple = ctx.settings.printerView === 'simple';
  let fxBusy = false;
  // a section per kind of printer: FDM (Bambu), then resin (Elegoo)
  const section = (key, label, ic) => {
    const grid = h('div', { class: 'pboard' });
    const n = h('span', { class: 'pgroup-count' });
    const wrap = h('section', { class: `pgroup pgroup-${key}` }, h('h3', { class: 'pgroup-head' }, icon(ic), label, n), grid);
    return { grid, n, wrap };
  };
  const groups = { fdm: section('fdm', 'FDM printers', 'layers'), resin: section('resin', 'Resin printers', 'sparkle') };
  const groupOf = (p) => (isResin(p) ? 'resin' : 'fdm');
  const grid = h('div', { class: `pboards${simple ? ' simple' : ''}` }, groups.fdm.wrap, groups.resin.wrap);
  const count = h('span', { class: 'pboard-count' });
  const refreshAllBtn = h('button', { class: 'btn btn-sm', type: 'button', onclick: async () => { play('click-soft'); refreshAllBtn.classList.add('busy'); await hub.refreshAll(); refreshAllBtn.classList.remove('busy'); } }, icon('rotate'), 'Refresh all');
  const sw = h('button', { class: `switch${simple ? ' on' : ''}`, type: 'button', role: 'switch', 'aria-checked': String(simple), 'aria-label': 'Simple view', onclick: () => setSimple(!simple) });
  const toggle = h('label', { class: 'pview', title: 'Less detail: what each printer is doing, at a glance' }, h('span', {}, 'Simple view'), sw);
  host.append(h('div', { class: 'pboard-bar' }, h('h2', { class: 'section-title' }, icon('activity'), 'Live', count), toggle, refreshAllBtn), grid);
  for (const el of details) el.hidden = simple;

  function render() {
    if (fxBusy) return;
    const list = hub.team();
    count.textContent = list.length ? `${list.filter((p) => busy(hub.status(p.id))).length} of ${list.length} printing` : '';
    if (!list.length) {
      fill(groups.fdm.grid, h('p', { class: 'faint' }, 'Add the team’s printers in the list below to see them here.'));
      groups.resin.wrap.hidden = true;
      cards.clear();
      return;
    }
    for (const g of Object.values(groups)) if (!g.grid.querySelector('.pcard')) g.grid.replaceChildren();
    for (const id of [...cards.keys()]) {
      if (list.some((p) => p.id === id)) continue;
      cards.get(id).el.remove();
      cards.delete(id);
    }
    list.forEach((p, i) => update(p, i));
    for (const [key, g] of Object.entries(groups)) {
      const members = list.filter((p) => groupOf(p) === key);
      g.wrap.hidden = !members.length;
      const printing = members.filter((p) => busy(hub.status(p.id))).length;
      g.n.textContent = members.length ? `${members.length}${printing ? ` · ${printing} printing` : ''}` : '';
      // keep them in the hub's order (the X1s first, then by name)
      const want = members.map((p) => cards.get(p.id)?.el).filter(Boolean);
      if (want.some((el, i) => g.grid.children[i] !== el)) g.grid.append(...want);
    }
  }

  function update(p, index = null) {
    const now = shape(ctx, p);
    const had = cards.get(p.id);
    const target = groups[groupOf(p)].grid;
    if (had && (had.shape === now || fxBusy)) {
      patch(had.el, hub.status(p.id));
      if (had.el.parentElement !== target) target.append(had.el); // its model changed kind
      return;
    }
    const el = card(ctx, p, simple);
    el.style.setProperty('--i', String(index ?? 0));
    if (had && had.el.parentElement === target) {
      el.classList.add('no-anim');
      had.el.replaceWith(el);
    } else {
      had?.el.remove();
      target.append(el);
    }
    cards.set(p.id, { el, shape: now });
  }

  async function setSimple(on) {
    if (fxBusy || on === simple) return;
    simple = on;
    sw.classList.toggle('on', on);
    sw.setAttribute('aria-checked', String(on));
    play(on ? 'toggle-on' : 'toggle-off');
    ctx.updateSettings({ printerView: on ? 'simple' : 'detailed' });
    const els = [...grid.querySelectorAll('.pcard')];
    const apply = () => {
      grid.classList.toggle('simple', on);
      for (const el of els) el.classList.toggle('simple', on);
      for (const el of details) el.hidden = on;
    };
    if (calm() || !els.length || host.closest('[hidden]')) {
      apply();
      return;
    }
    fxBusy = true;
    sw.disabled = true;
    try {
      if (on) {
        // a gust blows the details off every block, then the blocks close up
        els.forEach(gust);
        const pieces = [...els.flatMap(detailPieces), ...details.filter(shown).flatMap((d) => [d])];
        const topOf = (el) => (el.closest('.pcard') ?? el).getBoundingClientRect().top;
        const blown = blowAway(pieces, topOf);
        await settle(blown);
        const before = els.map((el) => el.getBoundingClientRect().height);
        apply();
        blown.forEach((x) => x.cancel());
        const grows = els.map((el, i) => growFrom(el, before[i])).filter(Boolean);
        const shorts = els.flatMap((el) => [...el.querySelectorAll('.ps')]).map((el, i) => el.animate(
          [{ opacity: 0, transform: 'translateY(8px) scale(0.98)' }, { opacity: 1, transform: 'none' }],
          { duration: 320, delay: 120 + i * 40, easing: 'cubic-bezier(.2,.7,.2,1)', fill: 'backwards' }));
        await settle([...grows, ...shorts]);
      } else {
        // the short versions slip away, the blocks open up, and planes drop the details back in
        const shorts = els.flatMap((el) => [...el.querySelectorAll('.ps')]).filter(shown);
        const out = shorts.map((el) => el.animate([{ opacity: 1 }, { opacity: 0, transform: 'scale(0.97)' }], { duration: 160, fill: 'forwards' }));
        await settle(out);
        const before = els.map((el) => el.getBoundingClientRect().height);
        apply();
        out.forEach((x) => x.cancel());
        const grows = els.map((el, i) => growFrom(el, before[i])).filter(Boolean);
        const drops = els.flatMap((el) => planesDrop(el, detailPieces(el)));
        const back = details.map((el, i) => el.animate([{ opacity: 0, transform: 'translateY(-24px)' }, { opacity: 1, transform: 'none' }], { duration: 480, delay: 700 + i * 90, easing: 'ease-out', fill: 'backwards' }));
        await settle([...grows, ...drops, ...back]);
      }
    } finally {
      fxBusy = false;
      sw.disabled = false;
      render();
    }
  }

  hub.on((id) => {
    const p = hub.team().find((x) => x.id === id);
    if (p && cards.has(id)) update(p);
    else render();
    const list = hub.team();
    count.textContent = list.length ? `${list.filter((x) => busy(hub.status(x.id))).length} of ${list.length} printing` : '';
  });
  ctx.store.on(({ list }) => {
    if (list === 'printers' || list === 'print-queue') render();
  });
  // "Done at" and "no news since" move on their own
  setInterval(() => {
    if (!host.isConnected || host.closest('[hidden]')) return;
    for (const p of hub.team()) update(p);
  }, 30000);
  hub.ready().then(render);
  render();
  return { render, setSimple, isSimple: () => simple, busy: () => fxBusy };
}

// ---- compact: one row per printer (Home, the 3D Print Start tab) ----------------------------------
function miniRow(ctx, p, onOpen) {
  const st = ctx.printers.status(p.id);
  const job = ctx.printers.job(p.id);
  const s = stateOf(st);
  const run = busy(st);
  const showJob = live(st) && st.job && (run || ['Finished', 'Failed'].includes(st.state));
  const waiting = ctx.printers.queueOf(p.id).length;
  const nozzles = live(st) ? st.nozzles ?? [] : [];
  return h('button', { class: `pmini tone-${s.tone}${isResin(p) ? ' resin' : ''}`, type: 'button', dataset: { id: p.id }, title: `${p.name}: open in 3D Print`, onclick: () => onOpen?.(p) },
    showJob && job?.thumb ? partPic(job.thumb, 'pmini-thumb') : h('span', { class: 'pmini-thumb none', title: p.model ?? '' }, printerIcon(p.model)),
    h('span', { class: 'pmini-main' },
      h('span', { class: 'pmini-top' }, h('b', {}, p.name), h('span', { class: `pstate ${s.tone}` }, h('span', { class: 'pstate-dot' }), s.label)),
      h('span', { class: 'pmini-job' }, showJob ? st.job : waiting ? `${waiting} in the queue` : st?.state === 'Offline' ? p.ip : 'Nothing printing'),
      run ? h('span', { class: 'pbar thin' }, h('span', { style: { width: `${st.progress}%` } })) : null),
    h('span', { class: 'pmini-side' },
      run ? h('b', {}, `${st.progress}%`) : null,
      run && st.remainingMin ? h('span', {}, `${hm(st.remainingMin)} left`) : null,
      nozzles.length ? h('span', { class: 'pmini-noz' }, nozzles.map((n) => {
        const l = loadedText(n, st);
        const color = typeof l === 'string' ? '' : l.t.color;
        return h('span', { class: `pmini-dot${n.active && run ? ' on' : ''}`, title: `${n.side ? `${sideName(n.side)} nozzle` : 'Nozzle'}: ${typeof l === 'string' ? l : `${l.text} (${l.where})`}`, style: color ? { '--spool': color } : undefined }, n.side ? n.side[0].toUpperCase() : '');
      })) : null));
}

export function mountPrinterStrip(host, ctx, { onOpen, visible = () => true } = {}) {
  const hub = ctx.printers;
  const shapes = new Map();
  const list = h('div', { class: 'pstrip' });
  host.append(list);
  const sig = (p) => {
    const st = hub.status(p.id);
    return JSON.stringify([p.name, p.model, stateOf(st).label, st?.job, st?.progress, st?.remainingMin, hub.job(p.id)?.thumb ? hub.job(p.id).key : '', hub.queueOf(p.id).length,
      (st?.nozzles ?? []).map((n) => [n.active, n.feed]), (st?.ams ?? []).map((u) => u.trays.map((t) => t.color))]);
  };
  function render() {
    const team = hub.team();
    host.hidden = !team.length || !visible();
    const rows = team.map((p) => {
      const s = sig(p);
      const old = list.querySelector(`.pmini[data-id="${p.id}"]`);
      if (old && shapes.get(p.id) === s) return old;
      shapes.set(p.id, s);
      return miniRow(ctx, p, onOpen);
    });
    list.replaceChildren(...rows);
  }
  hub.on(render);
  ctx.store.on(({ list: l }) => {
    if (l === 'printers' || l === 'print-queue') render();
  });
  ctx.onSettings(render); // 3D Print hidden or shown
  hub.ready().then(render);
  render();
  return { render };
}

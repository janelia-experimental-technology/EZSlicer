// Send a sliced plate to one of the team's printers: pick the printer, check which AMS tray
// each filament prints from, choose the start-up checks, and hand it to jET Shop on jetliquid, which
// starts it at once when the printer is free and nothing is waiting ahead of it, or keeps it on the
// printer's queue (main: bambu/shop-printers.js). No PC needs a printer's access code.
import { fill, h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { openModal, toast } from '../ui/popups.js';
import { flyPlane } from '../ui/fx.js';
import { play } from '../core/sounds.js';
import { amsView } from './ams.js';
import { slotName, suggestMapping, trayLabel, trayNozzle } from './filaments.js';
import { isResin } from '../components/printer-hub.js';
import { addToQueue } from '../components/print-queue.js';
import { isBusy, sendBlocked } from './send-rule.js';
import { installedNozzles, plateMismatch } from './nozzle-setup.js';
import { shopPlate } from './shop-plate.js';
import { isSupportMaterial } from './material-rules.js';
import { fileNameField, rememberName } from './file-name.js';

export const FDM_EXT = ['.gcode.3mf', '.3mf', '.gcode'];

export function printerTarget(p) {
  return { id: p.id, name: p.name, ip: p.ip, serial: p.serial, model: p.model };
}

// onSent(printer): after it's sent (the FDM slicer folds its plate into a plane); else a plane flies off
export function openSendDialog(ctx, { job, slots, teamById, machineModel, statuses, printerId = null, onSent = null }) {
  const team = ctx.store.peek('printers').filter((p) => !isResin(p)); // the Bambu ones (resin plates go from the resin slicer)
  const fits = team.filter((p) => p.model === machineModel);
  let printer = fits.find((p) => p.id === printerId) ?? fits.find((p) => !isBusy(statuses.get(p.id))) ?? fits[0] ?? null;
  let status = printer ? statuses.get(printer.id) : null;
  const used = (job.info?.filaments ?? []).filter((f) => f.usedG > 0).map((f) => f.id - 1);
  // H2D: the nozzle each filament was sliced for (the G-code's own map, else what the slicer asked
  // for). Its tray has to be in an AMS on that nozzle.
  const sliced = slots.map((s, i) => Number(job.filamentMap?.[i] ?? s?.nozzle) || 1);
  const two = () => (status?.nozzles?.length ?? 0) > 1;
  const side = (n) => (n === 2 ? 'right' : 'left');
  const wrongSide = (t, i) => two() && trayNozzle(status, t) !== null && trayNozzle(status, t) !== sliced[i];
  const suggest = () => suggestMapping(slots, status, sliced);
  let mapping = suggest();
  const options = { bedLevelling: true, flowCali: false, timelapse: false };
  let bedClear = false; // the sender says the last print is off the bed (jET Shop asks only when it's still marked as on it)
  const bedNeedsClearing = () => status?.shopState === 'finished-clear-bed';

  const body = h('div', { class: 'send' });
  // the name it goes to the printer under (made once: the body is drawn again as things change)
  const fileName = fileNameField(job, { ext: FDM_EXT });
  const sendBtnLabel = () => body.closest('.modal')?.querySelector('[data-action="send"] .label');
  // a printer busy with a job: no Send (main.js refuses it too), the queue instead
  const blocked = () => (printer ? sendBlocked(status, printer.name) : null);
  let modal = null;
  let sendingNow = false;
  function lockSend() {
    const btn = modal?.el.querySelector('[data-action="send"]');
    if (!btn || sendingNow) return;
    const why = blocked();
    btn.disabled = Boolean(why);
    btn.title = why ? `${why}.` : '';
  }
  function queueInstead() {
    const name = fileName.value();
    rememberName(job, name);
    modal?.close?.();
    addToQueue(ctx, { job, slots, machineModel, printerId: printer?.id, name });
  }

  async function connect() {
    if (!printer) return;
    render('connecting');
    const res = await ctx.api.printers.connect(printerTarget(printer));
    if (res?.error) {
      status = { state: 'Error', error: res.error };
    } else {
      statuses.set(printer.id, res);
      status = statuses.get(printer.id); // with the AMS sides chosen for this printer (printer-hub.js)
      mapping = suggest();
    }
    render();
  }

  // i: the filament. On the H2D the trays on the other nozzle are listed but can't be picked.
  function trayOptions(current, i) {
    const trays = [...(status?.ams ?? []).flatMap((u) => u.trays), ...(status?.external ?? [])].filter((t) => !t.empty);
    const value = (t) => (t.external ? `ext:${t.id ?? 254}` : `${t.ams}:${t.slot}`);
    const cur = current ? value(current) : '';
    return [h('option', { value: '', selected: !cur }, 'Not mapped'), ...trays.map((t) => {
      const n = two() && !t.external ? trayNozzle(status, t) : null;
      const away = wrongSide(t, i);
      return h('option', { value: value(t), selected: cur === value(t), disabled: away && cur !== value(t) },
        `${trayLabel(t)}${n ? ` (${side(n)})` : ''} — ${t.family || t.type}${t.color ? ` ${t.color}` : ''}${away ? ` · feeds the ${side(trayNozzle(status, t))} nozzle` : ''}`);
    })];
  }

  // The AMS with the trays the filaments print from lit up, each with its filament's number (the one
  // in the nozzle now has a dashed outline). With one filament, a click on a spool maps it.
  const amsBox = h('div', { class: 'send-ams' });
  const shown = () => slots.map((_, i) => i).filter((i) => used.includes(i) || !used.length);
  const keyOf = (t) => (t?.external ? `ext:${t.id ?? 254}` : t ? `${t.ams}:${t.slot}` : '');
  function renderAms() {
    if (!status || status.error) return amsBox.replaceChildren();
    const rows = shown();
    const numbersOn = (t) => rows.filter((i) => mapping[i] && keyOf(mapping[i]) === keyOf(t)).map((i) => i + 1);
    amsBox.replaceChildren(
      amsView(status, {
        isSelected: (t) => numbersOn(t).length > 0,
        badgeOf: (t) => numbersOn(t).join(' '),
        onPick: rows.length === 1 ? (t) => {
          if (wrongSide(t, rows[0])) {
            play('warning');
            toast(`That AMS feeds the ${side(trayNozzle(status, t))} nozzle, and this plate was sliced for the ${side(sliced[rows[0]])} one. Pick a spool on the ${side(sliced[rows[0]])}, or slice it again from a spool on the ${side(trayNozzle(status, t))}.`, { tone: 'warning', timeout: 9000 });
            return;
          }
          mapping[rows[0]] = t.external ? { external: true, id: t.id ?? 254 } : { ams: t.ams, slot: t.slot };
          render();
        } : undefined,
      }),
      h('p', { class: 'send-ams-key faint' }, rows.length === 1 ? 'Lit up: the tray it prints from (click another spool to change it). Dashed: the spool in the nozzle now.' : 'Lit up: the trays the filaments print from, with their numbers. Dashed: the spool in the nozzle now.'));
  }

  function render(phase) {
    const select = h('select', { class: 'select', onchange: (e) => { printer = team.find((p) => p.id === e.target.value) ?? null; status = printer ? statuses.get(printer.id) : null; mapping = suggest(); render(); if (printer && !status) connect(); } },
      team.map((p) => h('option', { value: p.id, selected: p.id === printer?.id, disabled: p.model !== machineModel }, `${p.name} — ${p.model.replace('Bambu Lab ', '')}${p.model !== machineModel ? ' (sliced for another model)' : ''}`)));
    const state = phase === 'connecting'
      ? h('span', { class: 'status' }, h('span', { class: 'status-dot pulse-dot' }), 'Connecting…')
      : status?.error
        ? h('span', { class: 'status bad' }, h('span', { class: 'status-dot' }), status.error)
        : status
          ? (status.state === 'Failed'
            ? h('span', { class: 'status warn' }, h('span', { class: 'status-dot' }), 'Ready (its last print failed)')
            : h('span', { class: 'status ok' }, h('span', { class: 'status-dot' }), `${status.state}${status.state === 'Printing' ? ` · ${status.progress}%` : ''}`))
          : h('span', { class: 'status' }, h('span', { class: 'status-dot' }), 'Not connected');
    const why = blocked();
    // sliced for other nozzles than the ones on (a plate from before a nozzle swap, or from the queue)
    const unlike = status && !status.error ? plateMismatch(job.info?.nozzleSetup, installedNozzles(status, two() ? 2 : 1)) : [];

    const rows = slots.map((slot, i) => (used.includes(i) || !used.length) && h('div', { class: 'map-row' },
      h('span', { class: 'swatch', style: { background: slot.color } }),
      h('span', { class: 'map-name' }, `${i + 1}. ${slotName(slot, teamById)}${two() ? ` · ${side(sliced[i])} nozzle` : ''}`),
      icon('right'),
      h('select', {
        class: 'select',
        disabled: !status || Boolean(status.error),
        onchange: (e) => {
          const v = e.target.value;
          mapping[i] = !v ? null : v.startsWith('ext') ? { external: true, id: Number(v.split(':')[1]) || 254 } : { ams: Number(v.split(':')[0]), slot: Number(v.split(':')[1]) };
          renderAms();
        },
      }, trayOptions(mapping[i], i))));

    const toggle = (key, label, hint) => {
      const sw = h('button', { class: `switch${options[key] ? ' on' : ''}`, type: 'button', role: 'switch', 'aria-checked': String(options[key]) });
      sw.addEventListener('click', () => {
        options[key] = !options[key];
        sw.classList.toggle('on', options[key]);
        sw.setAttribute('aria-checked', String(options[key]));
      });
      return h('div', { class: 'set-row' }, h('div', { class: 'label' }, h('b', {}, label), hint && h('span', {}, hint)), sw);
    };

    fill(body,
      fileName.el,
      !team.length
        ? h('div', { class: 'notice warn' }, icon('alert'), h('div', { class: 'notice-body' }, h('b', {}, 'No printers in the team list yet'), h('p', {}, 'Add your printers under 3D Print → Printers (IP address and serial number), then send.')))
        : h('div', { class: 'field' }, h('label', {}, 'Printer'), h('div', { style: { display: 'flex', gap: '10px', alignItems: 'center' } }, select,
          h('button', { class: 'btn btn-sm', type: 'button', onclick: () => connect() }, icon('rotate'), status ? 'Refresh' : 'Connect')), state),
      status && !status.error ? h('div', { class: 'field' }, h('label', {}, 'Loaded in the AMS'), amsBox) : null,
      h('div', { class: 'field' }, h('label', {}, 'Which tray each filament prints from'), h('div', { class: 'map' }, rows)),
      unlike.length ? h('div', { class: 'notice warn send-nozzles' }, icon('alert'), h('div', { class: 'notice-body' }, h('b', {}, 'Sliced for other nozzles'),
        h('p', {}, `${unlike.join('. ')}. The printer will stop and ask about it before it prints. Slice it again with this printer chosen to match.`))) : null,
      h('div', {}, toggle('bedLevelling', 'Bed leveling', 'Recommended'), toggle('flowCali', 'Flow calibration'), toggle('timelapse', 'Timelapse')),
      status?.waiting && !why ? h('div', { class: 'notice send-ahead' }, icon('list'), h('div', { class: 'notice-body' },
        h('b', {}, `${status.waiting} plate${status.waiting === 1 ? ' is' : 's are'} waiting for ${printer?.name ?? 'this printer'}`),
        h('p', {}, 'Send puts this one on its queue behind them; it starts when its turn comes and someone clears the bed.'))) : null,
      bedNeedsClearing() && !why && !status?.waiting ? h('label', { class: 'notice send-bed' },
        h('input', { type: 'checkbox', checked: bedClear, onchange: (e) => { bedClear = e.target.checked; } }),
        h('div', { class: 'notice-body' }, h('b', {}, 'The bed is clear'),
          h('p', {}, `${printer?.name ?? 'The printer'}’s last print${status?.job ? ` (“${status.job}”)` : ''} is still marked as on the bed. Tick this once it’s off and the plate starts now; otherwise it waits on the queue until someone presses the printer’s button.`))) : null,
      why ? h('div', { class: 'notice warn send-busy' }, icon('alert'), h('div', { class: 'notice-body' }, h('b', {}, 'That printer is busy'), h('p', {}, `${why}.`),
        h('button', { class: 'btn btn-sm btn-primary', type: 'button', 'data-send': 'queue', style: { marginTop: '8px' }, onclick: queueInstead }, icon('list'), 'Add to queue'))) : null,
      h('p', { class: 'faint', style: { fontSize: '12.5px' } }, 'jET Shop on jetliquid sends it to the printer, so this PC needs no access code. Starting jobs needs Developer Mode on the printer (Settings > WLAN > LAN Only Mode > Developer Mode), a Bambu firmware rule since 2025.'),
    );
    renderAms();
    lockSend();
  }

  render();
  if (printer) connect();

  // live: the printer starts (or finishes) a job while this is open
  const offHub = ctx.printers?.on?.((id) => {
    if (id !== printer?.id || sendingNow) return;
    const before = blocked();
    status = statuses.get(id) ?? status;
    if (blocked() !== before) render();
  });

  modal = openModal({
    title: 'Send to a printer',
    iconName: 'send',
    wide: true,
    body,
    onClose: () => offHub?.(),
    actions: [
      { label: 'Cancel', ghost: true },
      {
        id: 'send',
        label: 'Send and print',
        icon: 'send',
        primary: true,
        onClick: async () => {
          if (!printer) return false;
          const why = blocked();
          if (why) {
            play('warning');
            toast(`${why}.`, { tone: 'warning', timeout: 8000 });
            return false;
          }
          const missing = slots.some((s, i) => (used.includes(i) || !used.length) && !mapping[i]);
          if (missing) {
            play('warning');
            toast('Pick an AMS tray for every filament first.', { tone: 'warning' });
            return false;
          }
          const away = shown().find((i) => mapping[i] && wrongSide(mapping[i], i));
          if (away !== undefined) {
            play('warning');
            toast(`Filament ${away + 1} was sliced for the ${side(sliced[away])} nozzle, but ${trayLabel(mapping[away])} feeds the ${side(trayNozzle(status, mapping[away]))} one. Pick a tray on the ${side(sliced[away])}, or slice again.`, { tone: 'warning', timeout: 9000 });
            return false;
          }
          const name = fileName.value();
          rememberName(job, name);
          const btn = modal.el.querySelector('[data-action="send"]');
          btn.disabled = true;
          sendingNow = true;
          const off = ctx.api.printers.onProgress((id, p) => {
            if (id !== printer.id) return;
            const label = sendBtnLabel();
            if (label) label.textContent = p.step === 'upload' ? 'Sending through jET Shop…' : 'Starting…';
          });
          try {
            const fullMapping = slots.map((_, i) => (used.includes(i) || !used.length ? mapping[i] : null));
            // one tray per used filament, in step with it, and the material word its tray's tag reports (shop-plate.js)
            const plate = shopPlate(job.info?.filaments, fullMapping, { status, isSupport: (k) => isSupportMaterial(teamById?.get(slots[k]?.team) ?? { base: slots[k]?.family }), colorOf: (k) => slots[k]?.color });
            const res = await ctx.api.printers.print(printerTarget(printer), job.id, { name, mapping: plate.slots, options, bedClear: bedNeedsClearing() && bedClear, filaments: plate.filaments, machineModel });
            ctx.printers?.markMine?.(printer.id, name); // its pauses and errors come to you
            off();
            ctx.shop?.refresh?.();
            if (res?.queued) {
              // jET Shop kept it on the printer's queue (busy, plates ahead of it, or the bed to clear)
              play('confirm');
              flyPlane(btn, { color: 'var(--c-print)' });
              toast(`“${name}” is on ${printer.name}’s queue. ${res.message}`, { tone: 'info', timeout: 12000, action: { label: 'Show', run: () => ctx.navigate('print')?.tab?.('queue') } });
              return true;
            }
            play('success');
            if (onSent) setTimeout(() => onSent(printer), 180); // once the window has closed
            else flyPlane(btn, { color: 'var(--c-print)' });
            toast(`Sent “${name}” to ${printer.name} through jET Shop. If it doesn’t start within a minute, check Developer Mode on the printer.`, { tone: 'success', timeout: 8000 });
            return true;
          } catch (err) {
            off();
            sendingNow = false;
            play('error');
            // without Electron's "Error invoking remote method …: Error:" in front
            const why = String(err?.message ?? err).replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '');
            btn.disabled = false;
            const label = sendBtnLabel();
            if (label) label.textContent = 'Send and print';
            if (err?.busy || / — add it to the queue/.test(why)) {
              // the printer started a job since this opened (main.js checked it just now)
              status = statuses.get(printer.id) ?? { ...status, state: 'Printing' };
              toast(`${why}`, { tone: 'warning', timeout: 9000 });
              render();
              return false;
            }
            toast(`Couldn’t send: ${why}`, { tone: 'error', timeout: 9000 });
            return false;
          }
        },
      },
    ],
  });
  modal.el.style.setProperty('--sec', 'var(--c-print)');
  lockSend();
  return modal;
}

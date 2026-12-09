// Send a sliced resin plate to one of the team's resin printers over the network: EZSlicer's
// network_printers (ChiTu LAN for the Jupiter, Elegoo SDCP for the Mars 5 Ultra) through Hangar's
// resin bridge. The file is named after the parts (or what's typed in File name) and never replaces one
// already on the printer; a printer that's printing refuses it.
import { fill, h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { confirmDialog, openModal, toast } from '../ui/popups.js';
import { flyPlane } from '../ui/fx.js';
import { play } from '../core/sounds.js';
import { RUNNING } from './printer-hub.js';
import { stateOf } from './printer-board.js';
import { isBusy, sendBlocked } from '../slicer/send-rule.js';
import { fileNameField, rememberName } from '../slicer/file-name.js';

const clean = (msg) => String(msg ?? '').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

// Send is off when every printer this plate fits is busy with a job (the queue instead); the reason,
// else null. One busy and one free: Send, to the free one.
export function resinSendBlocked(ctx, job) {
  const fits = ctx.printers.resinTeam().filter((p) => p.model === job.printer.name);
  if (!fits.length || !fits.every((p) => isBusy(ctx.printers.status(p.id)))) return null;
  return fits.length === 1 ? sendBlocked(ctx.printers.status(fits[0].id), fits[0].name) : `Every ${job.printer.short} is busy with a print — add it to the queue`;
}

export function openResinSend(ctx, job) {
  const hub = ctx.printers;
  const fits = hub.resinTeam().filter((p) => p.model === job.printer.name);
  if (!fits.length) {
    play('warning');
    toast(`No ${job.printer.short} in the team’s printers yet. Add it under 3D Print › Printers.`, { tone: 'warning', timeout: 7000 });
    return null;
  }
  const usable = (p) => {
    const st = hub.status(p.id);
    return Boolean(st?.updatedAt) && !st.error && !RUNNING.includes(st.state) && st.state !== 'Offline';
  };
  let chosen = (fits.find(usable) ?? fits[0]).id;
  let start = false;
  let sending = false;

  const picks = h('div', { class: 'pq-picks' });
  const renderPicks = () => fill(picks, fits.map((p) => {
    const st = hub.status(p.id);
    const s = stateOf(st);
    return h('button', {
      type: 'button',
      class: `pq-pick resin-pick${p.id === chosen ? ' on' : ''}`,
      disabled: sending || !usable(p),
      title: usable(p) ? '' : st?.error ?? (sendBlocked(st, p.name) ? `${sendBlocked(st, p.name)}.` : s.label),
      onclick: () => { chosen = p.id; play('click-soft'); renderPicks(); },
    }, icon('print'), h('b', {}, p.name), h('span', {}, `${s.label} · ${p.ip}`));
  }));
  renderPicks();
  const off = hub.on(() => { if (!sending) renderPicks(); });

  const sw = h('button', { class: 'switch', type: 'button', role: 'switch', 'aria-checked': 'false' });
  sw.addEventListener('click', () => {
    start = !start;
    sw.classList.toggle('on', start);
    sw.setAttribute('aria-checked', String(start));
  });
  const fileName = fileNameField(job, { ext: [`.${job.format ?? 'ctb'}`, '.ctb', '.goo'] });
  const bar = h('i', { style: { width: '0%' } });
  const stepText = h('span', {}, '');
  const progress = h('div', { class: 'resin-send-progress', hidden: true }, h('div', { class: 'setup-bar' }, bar), stepText);

  const modal = openModal({
    title: `Send to a ${job.printer.short}`,
    iconName: 'send',
    body: h('div', { class: 'pq-form' },
      fileName.el,
      h('div', { class: 'field' }, h('label', {}, 'Printer'), picks),
      h('div', { class: 'set-row' },
        h('div', { class: 'label' }, h('b', {}, 'Start printing when it’s there'), h('span', {}, 'Check the vat and the plate first. Starting from Hangar hasn’t been tried on these printers yet.')),
        sw),
      progress),
    onClose: () => off(),
    actions: [
      { label: 'Cancel', ghost: true },
      {
        id: 'send',
        label: 'Send',
        icon: 'send',
        primary: true,
        onClick: async () => {
          const p = fits.find((x) => x.id === chosen);
          if (!p || !usable(p)) {
            play('warning');
            const why = p && sendBlocked(hub.status(p.id), p.name);
            toast(why ? `${why}.` : 'That printer can’t take a file right now.', { tone: 'warning' });
            return false;
          }
          if (start && !(await confirmDialog({ title: `Start printing on ${p.name}?`, message: 'It starts as soon as the file is there. Is the vat filled and the plate clean?', confirmLabel: 'Send and start' }))) return false;
          const name = fileName.value();
          rememberName(job, name);
          const btn = modal.el.querySelector('[data-action="send"]');
          btn.disabled = true;
          sending = true;
          renderPicks();
          progress.hidden = false;
          stepText.textContent = 'Connecting…';
          try {
            const r = await hub.sendResin(p, job.id, {
              name,
              start,
              onProgress: (m) => {
                if (Number.isFinite(m.fraction)) bar.style.width = `${Math.round(m.fraction * 100)}%`;
                stepText.textContent = m.message ? `${m.message}${Number.isFinite(m.fraction) && m.fraction < 1 ? ` · ${Math.round(m.fraction * 100)}%` : ''}` : '';
              },
            });
            play('success');
            flyPlane(btn, { color: 'var(--c-resin)' });
            toast(`Sent to ${p.name} as “${r.remoteName}”${r.started ? ', and it’s starting' : ''}.`, { tone: 'success', iconName: 'send', timeout: 8000 });
            return true;
          } catch (err) {
            play('error');
            toast(`Couldn’t send: ${clean(err.message)}`, { tone: 'error', timeout: 10000 });
            sending = false;
            btn.disabled = false;
            progress.hidden = true;
            renderPicks();
            return false;
          }
        },
      },
    ],
  });
  modal.el.style.setProperty('--sec', 'var(--c-resin)');
  return modal;
}

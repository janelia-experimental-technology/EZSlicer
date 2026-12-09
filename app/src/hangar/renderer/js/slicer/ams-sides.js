// Which nozzle each AMS feeds on a two-nozzle printer (H2D), chosen by hand. The printer reports it
// itself (main/bambu/protocol.js: an AMS unit's nozzle, 0 = right, 1 = left), but what someone set
// for a printer wins: it's kept on the printer's entry in the team's Printers list (amsSides:
// { "0": "left", "1": "right" }, by AMS id), so every Hangar uses the same sides.
// The printer hub (components/printer-hub.js) applies it to every report as it comes in; the slicer,
// the Send dialog and the AMS views then see the chosen sides.
import { h } from '../ui/dom.js';
import { openModal, toast } from '../ui/popups.js';
import { play } from '../core/sounds.js';
import { amsLetter } from './ams.js';
import { sideOfNozzle } from './filaments.js';

// Pick the sides for a printer's AMS units and save them on its entry (for the whole team).
export function openAmsSides(ctx, printer) {
  const status = ctx.printers.statuses.get(printer.id);
  const units = status?.ams ?? [];
  if (!units.length) {
    toast('Read the AMS first (Refresh AMS), then set its sides.', { tone: 'warning' });
    return null;
  }
  const saved = printer.amsSides && typeof printer.amsSides === 'object' ? printer.amsSides : {};
  // the side each one is on now: the one set by hand, else what the printer says
  const pick = Object.fromEntries(units.map((u) => [String(u.id), saved[String(u.id)] ?? sideOfNozzle(u.reported ?? u.nozzle)]));
  const rows = h('div', { class: 'side-pick-rows' });
  const draw = () => rows.replaceChildren(...units.map((u) => {
    const key = String(u.id);
    const says = sideOfNozzle(u.reported ?? u.nozzle);
    return h('div', { class: 'side-pick-row' },
      h('div', { class: 'side-pick-name' }, h('b', {}, `AMS ${amsLetter(u.id)}`), u.type && u.type !== 'AMS' ? h('span', { class: 'faint' }, ` · ${u.type}`) : null,
        h('div', { class: 'faint side-pick-says' }, `The printer reports: ${says} nozzle`)),
      h('div', { class: 'seg' }, ['left', 'right'].map((side) => h('button', {
        type: 'button',
        class: pick[key] === side ? 'on' : '',
        onclick: () => { pick[key] = side; play('click-soft'); draw(); },
      }, `${side === 'left' ? 'Left' : 'Right'} nozzle`))));
  }));
  draw();
  const save = async (sides) => {
    // onto the printer's entry as it is now (only its sides change)
    const current = ctx.store.peek('printers').find((x) => x.id === printer.id) ?? printer;
    const res = await ctx.store.save('printers', { ...current, amsSides: sides }, { expectedUpdatedAt: current.updatedAt });
    if (!res?.ok) {
      play('warning');
      toast(res?.conflict ? 'Someone changed this printer just now: open it again and set the sides.' : 'Couldn’t save the sides.', { tone: 'warning', timeout: 7000 });
      return false;
    }
    ctx.printers.applySides?.(printer.id);
    play('save');
    return true;
  };
  return openModal({
    title: `Which nozzle each AMS feeds · ${printer.name}`,
    iconName: 'print',
    body: h('div', { class: 'side-pick' },
      h('p', {}, 'Look at the printer: each AMS’s tube goes to the left or the right nozzle. Set them here, and every filament from that AMS slices on that side.'),
      rows,
      h('p', { class: 'faint', style: { fontSize: '12.5px' } }, 'Saved on this printer in the team’s Printers list, so every Hangar uses the same sides.')),
    actions: [
      Object.keys(saved).length ? { label: 'Use what the printer reports', ghost: true, onClick: () => save(null) } : null,
      { label: 'Cancel', ghost: true },
      // every AMS it has now (one plugged in later follows the printer's report until it's set too)
      { label: 'Save', primary: true, onClick: () => save({ ...saved, ...pick }) },
    ].filter(Boolean),
  });
}

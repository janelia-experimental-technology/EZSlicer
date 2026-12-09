// 3D Print: the team slicers. FDM: Hangar's own screen (printer, team filaments, plate, preview,
// sending, AMS) on top of OrcaSlicer's slicing engine and its Bambu Lab printer profiles, so the
// X1C and H2D get the same G-code OrcaSlicer would make. Resin: the Elegoo Jupiter and Mars 5
// Ultra with the team's approved resins, on EZSlicer's engine (slicer/resin-pane.js).
// Tabs: FDM slicer · Resin slicer | Team filaments · Team resins · Printers.
import { append, fill, h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { confirmDialog, hasOpenLayer, openModal, openPopover, toast } from '../ui/popups.js';
import {
  KINDS as CALIBRATIONS, TESTS, TIER, calibrationPlate, currentValues, firstLayerSteps, flowSteps, kindOf, printOverrides, printSettingsWords, profileValues, resetPatch, resultPatch,
  resultsWaiting, speedsBetween, temperatureSteps, waitingPlates, wallSteps, withPlate, withSaved, withoutPlate,
} from '../slicer/calibration.js';
import { flyPlane } from '../ui/fx.js';
import { play } from '../core/sounds.js';
import { extOf, plural } from '../core/format.js';
import { filaments as filamentSchema, printers as printerSchema, resinSupports as resinSupportSchema, resins as resinSchema } from '../core/schemas.js';
import { mountResinSlicer } from '../slicer/resin-pane.js';
import { onThemeChange } from '../core/theme.js';
import { createRecordList } from '../components/record-list.js';
import {
  arrange, autoOrient, baked, bakedParts, bedOf, bodyGroups, clampTower, duplicate, filamentsOf, footprint, freeTowerSpot, groupBodies, layOnFace, mainBody, mainIndex, makeObject, makePart,
  outline, outlineHits, outOfBounds, parseOBJ, partsOf, placeNear, remapFilaments, setBodyFilament, splitPart, tilt, towerBox, towerHits, withMesh,
  autoHardware, canBeHardware, hardwareOf, hardwarePauses, setBodyHardware, setBodyOff, extruderSpans, reachSpan, freshId,
} from '../slicer/plate.js';
import { DRAG_TYPE, mountRecentDock } from '../slicer/recent-models.js';
import { engineFilament, evenInterfaceFan, fitsMachine, slotFromTray, slotName, trayLabel, trayNozzle } from '../slicer/filaments.js';
import { buyLink, filamentName } from '../slicer/filament-names.js';
import { changedCount, changedLabels, quickFields, supportSettingsOf, supportSummary } from '../slicer/filament-settings.js';
import { SLICE_SETTINGS, countSet, sliceOverrides, testCube } from '../slicer/slice-settings.js';
import { openSliceSettings } from '../slicer/slice-settings-editor.js';
import {
  STRENGTH, bodyTrays, loadedTrays, mergeSameFilaments, partMaterials, spoolFor, strengthOf, supportMaterialOverrides, supportMaterials, trayKey, traysOf,
} from '../slicer/material-rules.js';
import { foldPlateTo, gustAcross } from '../slicer/plate-fold.js';
import { motionLevel } from '../core/motion.js';
import { amsView, slotLabel } from '../slicer/ams.js';
import { openAmsSides } from '../slicer/ams-sides.js';
import { openSendDialog } from '../slicer/send-dialog.js';
import { mountPrinterBoard, mountPrinterStrip, stateOf } from '../components/printer-board.js';
import { printHistory } from '../components/print-history.js';
import { addToQueue, hm } from '../components/print-queue.js';
import { queueBoard, queueStrip } from '../components/shop-queue.js';
import { isResin } from '../components/printer-hub.js';
import { partPic } from '../ui/part-pic.js';
import { printerIcon, printerKind } from '../ui/printer-icons.js';
import { FEATURE_COLORS } from '../slicer/plate-view.js';
import { sendBlocked } from '../slicer/send-rule.js';
import { installedNozzles, knowsNozzles, knownNozzles, nozzleOverrides, plateMismatch, rememberNozzles, sizeFix, sizeProblem } from '../slicer/nozzle-setup.js';
import { conflictNames } from '../slicer/slice-errors.js';

const SHORT = { 'Bambu Lab X1 Carbon': 'X1C', 'Bambu Lab H2D': 'H2D', 'Bambu Lab H2D Pro': 'H2D Pro', 'Bambu Lab X1E': 'X1E', 'Bambu Lab P1S': 'P1S', 'Bambu Lab P1P': 'P1P', 'Bambu Lab A1': 'A1', 'Bambu Lab A1 mini': 'A1 mini', 'Bambu Lab P2S': 'P2S', 'Bambu Lab X1': 'X1' };
const FEATURE_NAMES = ['Outer wall', 'Inner wall', 'Overhang wall', 'Sparse infill', 'Internal solid infill', 'Top surface', 'Bottom surface', 'Bridge', 'Gap infill', 'Support', 'Support interface', 'Support transition', 'Brim', 'Skirt', 'Prime tower', 'Ironing', 'Start / end', 'Other'];
const WARNINGS = {
  bed_temperature_too_high_than_filament: 'The bed is hotter than this filament’s softening point. For PLA, print with the door or top open.',
  filament_not_compatible_with_bed: 'A filament isn’t meant for this plate type.',
  not_support_traditional_timelapse: 'This plate can’t use the traditional timelapse (it needs a prime tower); pick the smooth timelapse or none when sending.',
};
const ADVICE = new Set(['bed_temperature_too_high_than_filament', 'not_support_traditional_timelapse']);

// The slice's warnings in words: ezFDM 0.1.1+ sends OrcaSlicer's own sentence (warningDetails); otherwise
// Hangar's wording for the codes it knows. Level 3 and below is advice (e.g. "open the door for PLA").
function resultWarnings(job) {
  const details = Array.isArray(job.warningDetails) ? job.warningDetails : [];
  const list = details.length
    ? details.map((d) => ({ text: d.message || WARNINGS[d.code] || d.code, advice: Number(d.level) > 0 && Number(d.level) <= 3 }))
    : (job.info?.warnings ?? job.warnings ?? []).map((w) => ({ text: WARNINGS[w] ?? w, advice: ADVICE.has(w) }));
  // the slicer says some of them once per plate and once per object
  return list.filter((w, i) => list.findIndex((x) => x.text === w.text) === i);
}

function duration(seconds) {
  const m = Math.round(seconds / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

const MODEL_FILES = ['.stl', '.step', '.stp', '.3mf', '.obj'];

export default {
  id: 'print',
  label: '3D Print',
  icon: 'print',
  accent: 'var(--c-print)',
  description: 'FDM and resin slicing for the team’s printers',
  keywords: ['slicer', 'stl', 'bambu', 'h2d', 'x1c', 'filament', 'printer', 'ams', 'slice', '3mf', 'resin', 'jupiter', 'mars', 'elegoo', 'ctb', 'msla', 'ezslicer'],
  accepts: [...MODEL_FILES, '.jetprint'], // .jetprint: a 3D Print project (Save project)
  lists: ['filaments', 'printers', 'resins', 'resin-supports'],
  mount(el, ctx) {
    const api = ctx.api;
    const state = {
      tab: ctx.resinOnly ? 'resin' : 'home', // the Start tab: pick FDM or resin; neither is the default (EZSlicer: resin only)
      engine: null,
      catalogue: null,
      printerId: null,
      model: 'Bambu Lab X1 Carbon',
      nozzle: '0.4',
      process: null,
      bedType: 'Textured PEI Plate',
      // supportSlot: the filament slot for support material on the contact layers (null: the part's own)
      quick: { infill: 15, walls: 2, supports: 'off', supportSlot: null, brim: 'auto', gradient: false },
      // Print settings › All settings: the plate's own slicer settings ({ key: value }, slicer/slice-settings.js),
      // sent with its slices; not remembered, and dropped when the plate is cleared
      custom: {},
      bodySel: null, // the selected part's bodies a spool click sets (indexes; null: its main body)
      openGroups: new Set(), // "partId:groupKey" of body groups shown body by body in On the plate
      pauses: [], // stop before these layers: [{ z, drop (true: the bed goes two thirds of the way down) }] (see writePauses)
      pauseDrop: true, // a new pause drops the bed (the last choice made)
      allFilaments: false, // the filament menus list every OrcaSlicer filament, not just the team's
      moreSettings: false, // Print settings › More settings is open
      // with ezFDM (main: slicer/ezfdm.js): which of its slicers, and PancakeSlicer's non-planar settings
      slicerEngine: 'orcaslicer',
      nonplanar: { mode: 'auto', collisionCheck: 'block' },
      slots: [],
      objects: [],
      // the prime tower's front-left corner on the plate (with 2+ filaments; see tower()), whether it was
      // dragged there (else it follows the usual spot), and the printer model it's for
      tower: null,
      towerDragged: false,
      towerFor: null,
      selected: null,
      allSelected: false, // Ctrl+A: every part (Auto orient turns them all)
      // a calibration plate (Filaments › Calibrate): { test, filamentId, filamentName, choices, layerTemps, base, printer, at }
      calibration: null,
      job: null,
      stale: false,
      slicing: false,
      progress: 0,
      preview: null,
      mode: 'prepare',
      colorBy: 'feature',
      hidden: new Set(), // features left out of the preview (click them in the legend)
      onlyLayer: false,
      facePick: false, // "Lay on face" is on
      layer: 0,
      statuses: ctx.printers.statuses, // live, from the printer hub (components/printer-hub.js)
      // build plates: one job of several plates that share the printer, filaments and print settings; each
      // keeps its own parts, tower, pauses and slice (PLATE_KEYS). The one shown lives in the fields above;
      // the others wait here (null: a new, empty plate). See "build plates" below.
      buildPlates: [null],
      plateNo: 0,
      sliceAll: false, // Slice all plates is running
    };
    let view = null;

    const team = () => ctx.store.peek('filaments');
    const teamById = () => new Map(team().map((f) => [f.id, f]));
    // the team's printers (3D Print › Printers), by name: the only printers the slicer offers
    // the X1s first, then the rest by name
    const printerRank = (p) => (printerKind(p.model) === 'x1' ? 0 : 1);
    const teamPrinters = () => [...ctx.store.peek('printers')].filter((p) => !isResin(p))
      .sort((a, b) => printerRank(a) - printerRank(b) || String(a.name).localeCompare(String(b.name)));
    // "H2D and X1E": the models the team has, for the page text
    const fdmModels = () => {
      const names = [...new Set(teamPrinters().map((p) => SHORT[p.model] ?? String(p.model ?? '').replace('Bambu Lab ', '')))].filter(Boolean);
      if (!names.length) return 'X1C and H2D';
      return names.length > 2 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names.join(' and ');
    };
    const machine = () => {
      const all = state.catalogue?.machines ?? [];
      return all.find((m) => m.model === state.model && m.nozzle === state.nozzle) ?? all.find((m) => m.model === state.model) ?? all[0];
    };
    const nozzles = () => machine()?.extruders ?? 1;
    const bed = () => bedOf(machine());

    // ---- layout --------------------------------------------------------------------------------
    const engineBadge = h('span', { class: 'ribbon' }, h('span', { class: 'pulse' }), 'Starting the engine…');
    const tabs = h('div', { class: 'slicer-tabs', role: 'tablist' }); // a pill per group (renderTabs)
    const homePane = h('section', { class: 'subpane print-home' });
    const slicePane = h('section', { class: 'subpane', hidden: true });
    const resinPane = h('section', { class: 'subpane', hidden: true });
    const filamentPane = h('section', { class: 'subpane', hidden: true });
    const resinsPane = h('section', { class: 'subpane', hidden: true });
    const supportsPane = h('section', { class: 'subpane', hidden: true });
    const printerPane = h('section', { class: 'subpane', hidden: true });
    const queuePane = h('section', { class: 'subpane', hidden: true });
    const historyPane = h('section', { class: 'subpane', hidden: true }); // every print that ended (components/print-history.js)
    const pageText = h('p', {});
    const PAGE_TEXT = {
      home: 'Choose FDM or resin printing.',
      resin: 'Slice for the Elegoo Jupiter and Mars 5 Ultra.',
    };
    PAGE_TEXT.resins = PAGE_TEXT.resin;
    if (ctx.resinOnly) PAGE_TEXT.printers = 'The team’s resin printers, live.';
    PAGE_TEXT.supports = 'The team’s support profiles for the resin slicer, kept on jetliquid.';

    el.append(
      h('header', { class: 'page-head' },
        h('div', { class: 'page-icon' }, icon(ctx.resinOnly ? 'sparkle' : 'print')),
        h('div', { class: 'page-title' }, h('h1', {}, ctx.resinOnly ? 'EZSlicer' : '3D Print', engineBadge), pageText),
        h('div', { class: 'page-actions' }, tabs)),
      homePane, slicePane, resinPane, filamentPane, resinsPane, supportsPane, printerPane, queuePane, historyPane);

    const resinCount = () => ctx.store.peek('resins').length;
    function renderTabs() {
      // in groups, each its own pill: Start · FDM and its filaments · Resin and its resins · the printers and the queue
      const groups = [
        ['start', [['home', 'Start', 'home', 'Choose FDM or resin printing']]],
        ['fdm', [['slice', 'FDM', 'layers', `The FDM slicer: ${fdmModels()}`], ['filaments', `Filaments (${team().length})`, 'spool', 'The team’s filaments for the FDM slicer']]],
        ['resin', [['resin', 'Resin', 'sparkle', 'The resin slicer: Jupiter and Mars 5 Ultra'], ['resins', `Resins (${resinCount()})`, 'droplet', 'The team’s approved resins for the resin slicer'], ['supports', `Supports (${ctx.store.peek('resin-supports').length})`, 'layers', 'The team’s support profiles for the resin slicer']]],
        ['printing', [['printers', `Printers (${ctx.store.peek('printers').length})`, 'print', 'The team’s printers, live'],
          ctx.shop?.ok() ? ['queue', `Queue (${ctx.shop.snapshot().queue.filter((e) => e.state === 'waiting').length})`, 'list', 'The shared print queue on jetliquid'] : null,
          ctx.shop?.ok() ? ['history', 'History', 'history', 'Every print that ended on the Bambu printers (jET Shop’s print history)'] : null]],
      ];
      tabs.replaceChildren(...groups.filter(([group]) => !ctx.resinOnly || !['start', 'fdm'].includes(group)).map(([group, items]) => h('div', { class: 'seg', role: 'presentation', dataset: { group } },
        items.filter((item) => item && !(ctx.resinOnly && ['queue', 'history'].includes(item[0]))).map((item) => h('button', {
          type: 'button',
          class: state.tab === item[0] ? 'on' : '',
          role: 'tab',
          title: item[3],
          'aria-selected': String(state.tab === item[0]),
          dataset: { tab: item[0] },
          onclick: () => setTab(item[0]),
        }, icon(item[2]), item[1])))));
      homePane.hidden = state.tab !== 'home';
      if (state.tab === 'home') renderHome();
      slicePane.hidden = state.tab !== 'slice';
      resinPane.hidden = state.tab !== 'resin';
      filamentPane.hidden = state.tab !== 'filaments';
      resinsPane.hidden = state.tab !== 'resins';
      supportsPane.hidden = state.tab !== 'supports';
      printerPane.hidden = state.tab !== 'printers';
      if ((state.tab === 'queue' || state.tab === 'history') && !ctx.shop?.ok()) state.tab = 'printers';
      historyPane.hidden = state.tab !== 'history';
      if (state.tab === 'history' && !historyPane.firstChild) historyPane.append(printHistory(ctx));
      queuePane.hidden = state.tab !== 'queue';
      if (state.tab === 'queue' && !queuePane.firstChild) queuePane.append(queueBoard(ctx));
      pageText.textContent = PAGE_TEXT[state.tab] ?? `Slice for the Bambu ${fdmModels()}.`;
      // the OrcaSlicer badge is about the FDM side
      engineBadge.hidden = Boolean(ctx.resinOnly) || ['home', 'resin', 'resins', 'supports', 'queue', 'history'].includes(state.tab);
      el.classList.toggle('resin-pane', Boolean(ctx.resinOnly) || ['resin', 'resins', 'supports'].includes(state.tab));
      syncLists();
    }

    function setTab(id) {
      if (state.tab === id) return;
      state.tab = id;
      play('click-soft');
      renderTabs();
      if (id === 'printers') renderLive();
      if (id === 'slice') renderPrinterLive(); // it only follows the printer while it's showing
      if (id === 'resin') resin.show();
    }

    // ---- resin slicer and team resins --------------------------------------------------------------
    const resin = mountResinSlicer(resinPane, ctx, {
      isActive: () => state.tab === 'resin',
      openResins: () => setTab('resins'),
      openSupports: () => setTab('supports'),
      // Move to FDM (the resin plate's parts): read their files again for the FDM slicer, or take their meshes
      toFdm: ctx.resinOnly ? null : async (paths, meshes) => {
        const list = [
          ...(await readFiles(paths.map((p) => ({ name: p.split(/[\\/]/).pop(), path: p, handedOver: true })))),
          ...meshes,
        ];
        if (!list.some((x) => !x.error)) {
          for (const x of list) toast(`${x.name}: ${x.error}`, { tone: 'error' });
          return 0;
        }
        state.tab = 'slice';
        renderTabs();
        await ingest(list, { apart: true });
        toast(`${paths.length + meshes.length === 1 ? (list.find((x) => !x.error)?.name ?? '1 part') : `${paths.length + meshes.length} parts`} moved to the FDM slicer.`, { iconName: 'print', timeout: 5000 });
        return paths.length + meshes.length;
      },
    });
    // The team lists inside 3D Print's tabs. A list marks its entries seen (the New / Updated marks clear) when
    // you leave it, so it has to be told when it's on screen and when it isn't (syncLists): without that it never
    // marked anything seen, and every filament or resin changed since Hangar was first opened stayed New / Updated.
    const lists = new Map(); // tab -> the list's handle (onShow / onHide)
    const listOn = new Set();
    let sectionShown = true; // 3D Print is on screen (app.js onShow / onHide)
    function syncLists() {
      for (const [tab, handle] of lists) {
        const on = sectionShown && state.tab === tab;
        if (on && !listOn.has(tab)) {
          listOn.add(tab);
          handle?.onShow?.();
        } else if (!on && listOn.has(tab)) {
          listOn.delete(tab);
          handle?.onHide?.();
        }
      }
    }
    lists.set('resins', createRecordList(resinsPane, { schema: resinSchema, ctx, iconName: 'droplet' }));
    lists.set('supports', createRecordList(supportsPane, { schema: resinSupportSchema, ctx, iconName: 'layers' }));

    // ---- Start tab: FDM or resin, side by side ------------------------------------------------------
    const KINDS = {
      fdm: {
        tab: 'slice', icon: 'layers', accent: 'var(--c-print)', kind: 'FDM printing', get title() { return `Bambu ${fdmModels()}`; },
        text: 'Strong everyday parts and bigger pieces.',
      },
      resin: {
        tab: 'resin', icon: 'sparkle', accent: 'var(--c-resin)', kind: 'Resin printing', title: 'Elegoo Jupiter and Mars 5 Ultra',
        text: 'Small parts with fine detail and smooth surfaces.',
      },
    };
    const partsOn = (id) => (id === 'fdm' ? state.objects.length : resin.parts().length);
    const facts = (id) => {
      const n = partsOn(id);
      if (n) return `${plural(n, 'part')} waiting on the plate`;
      if (id === 'fdm') return `${plural(team().length, 'team filament')} · ${plural(teamPrinters().length, 'printer')}`;
      const ok = ctx.store.peek('resins').filter((r) => r.status === 'Approved').length;
      const resinPrinters = ctx.store.peek('printers').filter(isResin).length;
      return `${plural(ok, 'approved resin')} · ${plural(resinPrinters || 2, 'printer')}`;
    };

    async function startKind(id, { pick = false } = {}) {
      setTab(KINDS[id].tab);
      if (id === 'resin') await resin.show();
      if (!pick) return;
      if (id === 'resin') resin.open();
      else openModels();
    }

    function renderHome() {
      const card = (id) => {
        const k = KINDS[id];
        const n = partsOn(id);
        return h('article', { class: 'print-choice', style: { '--sec': k.accent }, dataset: { kind: id } },
          h('div', { class: 'print-choice-head' },
            h('div', { class: 'print-choice-icon' }, icon(k.icon)),
            h('div', {}, h('div', { class: 'print-choice-kind' }, k.kind), h('h2', {}, k.title))),
          h('p', {}, k.text),
          h('div', { class: 'print-choice-facts' }, facts(id)),
          h('div', { class: 'print-choice-actions' },
            h('button', { class: 'btn btn-primary', type: 'button', dataset: { start: id }, onclick: () => startKind(id) },
              n ? `Back to the ${id === 'fdm' ? 'FDM' : 'resin'} plate` : `Start ${id === 'fdm' ? 'FDM' : 'resin'} slicing`, icon('right')),
            h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => startKind(id, { pick: true }) }, icon('folder'), 'Open a model…'),
            id === 'fdm' && h('button', { class: 'btn btn-ghost', type: 'button', title: 'A 3D Print project you saved: its plates, parts and settings', onclick: () => openProject() }, icon('file'), 'Open a project…')));
      };
      fill(homePane,
        h('div', { class: 'print-choices' }, card('fdm'), card('resin')),
        h('p', { class: 'print-home-hint' }, icon('upload'), 'Or drop a model anywhere in Hangar.'),
        printerStripHost);
    }
    const printerStripHost = h('section', { class: 'print-home-printers' }, h('h3', {}, icon('print'), 'Printers'));
    mountPrinterStrip(printerStripHost, ctx, { onOpen: () => setTab('printers') });
    printerStripHost.append(queueStrip(ctx, { open: () => setTab('queue') }));
    // the Queue tab comes and goes with jET Shop; its count follows the queue
    let shopWas = ctx.shop?.ok();
    let waitingWas = -1;
    ctx.shop?.onChange((s) => {
      const waiting = (s.queue ?? []).filter((e) => e.state === 'waiting').length;
      if (ctx.shop.ok() !== shopWas || waiting !== waitingWas) { shopWas = ctx.shop.ok(); waitingWas = waiting; renderTabs(); }
    });

    // Dropped parts: FDM or resin? The slicer that's open is offered first (Enter), F or R picks. A STEP model
    // (Inventor's Send to jET Hangar) can also be laser cut (L): the Laser section takes its flat panels.
    const LASER = { icon: 'laser', accent: 'var(--c-laser)', title: 'Epilog: flat panels cut from sheet' };
    const laserOn = () => typeof ctx.navigate === 'function' && ctx.modules.some((m) => m.id === 'laser') && !ctx.accessOff?.has?.('laser') && !ctx.unavailable?.has?.('laser');
    function chooseKind(names) {
      const open = state.tab === 'slice' ? 'fdm' : state.tab === 'resin' ? 'resin' : null;
      const what = names.length === 1 ? names[0] : `${names.length} parts`;
      const laser = laserOn() && names.every((n) => /\.(step|stp)$/i.test(n));
      const LABEL = { fdm: ['FDM', 'F'], resin: ['Resin', 'R'], laser: ['Laser cut', 'L'] };
      let modal = null;
      const option = (id) => {
        const k = id === 'laser' ? LASER : KINDS[id];
        return h('button', {
          type: 'button',
          class: `print-pick${open === id ? ' open' : ''}`,
          style: { '--sec': k.accent },
          dataset: { kind: id },
          autofocus: open === id,
          onclick: () => modal.close(id),
        },
        h('span', { class: 'print-choice-icon' }, icon(k.icon)),
        h('b', {}, LABEL[id][0], h('kbd', {}, LABEL[id][1])),
        h('span', { class: 'print-pick-sub' }, k.title),
        h('small', {}, open === id ? 'Open now' : id !== 'laser' && partsOn(id) ? `${plural(partsOn(id), 'part')} already there` : ''));
      };
      modal = openModal({
        title: `Make ${what}`,
        iconName: 'print',
        wide: true,
        body: h('div', {}, h('p', { class: 'muted' }, laser ? 'Print it, or laser cut its flat panels?' : 'Which kind of printing is it for?'),
          h('div', { class: `print-picks${laser ? ' three' : ''}` }, option('fdm'), option('resin'), laser ? option('laser') : null)),
      });
      modal.el.addEventListener('keydown', (e) => {
        // keep the slicers' own shortcuts (R rotates) from seeing these
        e.stopPropagation();
        const key = e.key.toLowerCase();
        if (key === 'f' || key === 'r' || (laser && key === 'l')) {
          e.preventDefault();
          modal.close(key === 'f' ? 'fdm' : key === 'r' ? 'resin' : 'laser');
        }
      });
      return modal.done.then((v) => v ?? null);
    }

    // ---- slice pane: three columns ----------------------------------------------------------------
    const left = h('div', { class: 'slicer-col' });
    const stageWrap = h('div', { class: 'slicer-stage' });
    const right = h('div', { class: 'slicer-col' });
    const stageTools = h('div', { class: 'stage-tools' });
    const objectTools = h('div', { class: 'object-tools' });
    const plateBar = h('div', { class: 'plate-bar' });
    const layerBox = h('div', { class: 'layer-box', hidden: true });
    const legend = h('div', { class: 'legend', hidden: true });
    const dropHint = h('div', { class: 'dropzone stage-drop' }, icon('upload'), h('b', {}, 'Drop STL or STEP files here'), h('span', { class: 'faint' }, 'STEP keeps Inventor’s bodies apart, for a second color'),
      h('div', { class: 'actions' }, h('button', { class: 'btn btn-primary', type: 'button', onclick: () => openModels() }, icon('file'), 'Open models…')));
    // the part tools sit in a row across the top, under the plate's own tools
    stageWrap.append(dropHint, h('div', { class: 'stage-top' }, stageTools, plateBar, objectTools), layerBox, legend);
    // a file dragged from Recent files (under the right column) onto the plate
    const isRecentDrag = (e) => [...(e.dataTransfer?.types ?? [])].includes(DRAG_TYPE);
    stageWrap.addEventListener('dragover', (e) => {
      if (!isRecentDrag(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      stageWrap.classList.add('drop-target');
    });
    stageWrap.addEventListener('dragleave', (e) => {
      if (!stageWrap.contains(e.relatedTarget)) stageWrap.classList.remove('drop-target');
    });
    stageWrap.addEventListener('drop', (e) => {
      stageWrap.classList.remove('drop-target');
      if (!isRecentDrag(e)) return;
      e.preventDefault();
      const file = e.dataTransfer.getData(DRAG_TYPE);
      if (file) addFile(file, { at: view?.bedAt(e.clientX, e.clientY) });
    });
    const noEngine = h('div', { hidden: true });
    slicePane.append(noEngine, h('div', { class: 'slicer' }, left, stageWrap, right));

    const printerCard = h('section', { class: 'panel sl-card' });
    const settingsCard = h('section', { class: 'panel sl-card' });
    const slotsCard = h('section', { class: 'panel sl-card' });
    left.append(printerCard, settingsCard, slotsCard);
    const objectsCard = h('section', { class: 'panel sl-card' });
    const resultCard = h('section', { class: 'panel sl-card' });
    const sliceBtn = h('button', { class: 'btn btn-primary slice-btn', type: 'button', onclick: () => doSlice() });
    // Slice all, under Slice: shown while more than one plate has parts that aren't sliced yet (renderPlates)
    const sliceAllBtn = h('button', { class: 'btn slice-all-btn', type: 'button', hidden: true, title: 'Slice each plate that isn’t sliced yet, one after another', onclick: () => sliceAllPlates() });
    right.append(objectsCard, resultCard, sliceBtn, sliceAllBtn);
    // Recent STL and STEP files on this PC, docked at the bottom: drag one onto the plate, or click it
    const recent = mountRecentDock(right, { api, onAdd: (file) => addFile(file) });

    const card = (target, title, ic, ...content) => target.replaceChildren(h('h3', {}, icon(ic), title), ...content.flat().filter(Boolean));

    // ---- printer card ------------------------------------------------------------------------------
    // The printer and nozzle pickers are built only when the choice changes. The live part under
    // them (state, AMS) is redrawn on its own, and only when something it shows changed: a printing
    // printer reports about once a second, and rebuilding the dropdown each time closed it while
    // someone was picking a printer.
    const printerLive = h('div', { class: 'printer-live' });
    let liveShape = '';
    function renderPrinter() {
      // only the team's own printers, as tiles with each one's drawing (a menu when there are many);
      // any model only while the team list has none (a new PC, offline)
      const mine = teamPrinters();
      const select = mine.length && mine.length <= 4
        ? h('div', { class: 'printer-picks', role: 'radiogroup', 'aria-label': 'Printer' }, mine.map((p) => h('button', {
          type: 'button',
          role: 'radio',
          'aria-checked': String(state.printerId === p.id),
          class: `printer-pick${state.printerId === p.id ? ' on' : ''}`,
          title: `${p.name}: ${p.model}`,
          onclick: () => { if (state.printerId !== p.id) choosePrinter(`p:${p.id}`); },
        }, printerIcon(p.model), h('b', {}, p.name), (SHORT[p.model] ?? '') !== p.name && h('span', {}, SHORT[p.model] ?? String(p.model ?? '').replace('Bambu Lab ', '')))))
        : h('select', { class: 'select', onchange: (e) => choosePrinter(e.target.value) }, mine.length
          ? mine.map((p) => h('option', { value: `p:${p.id}`, selected: state.printerId === p.id }, `${p.name} (${SHORT[p.model] ?? p.model})`))
          : (state.catalogue?.models ?? ['Bambu Lab X1 Carbon', 'Bambu Lab H2D']).map((m) => h('option', { value: `m:${m}`, selected: state.model === m }, m.replace('Bambu Lab ', ''))));
      // A team printer's nozzle size is kept in Printers (the whole team slices for it): picking one here
      // saves it there, and the list's change brings it back here (ctx.store.on 'printers'). It used to
      // be a locked copy of that setting, which looked broken when the size was wrong.
      const teamPrinter = state.printerId ? teamPrinters().find((x) => x.id === state.printerId) : null;
      const nozzleSel = h('select', {
        class: 'select',
        title: teamPrinter ? `The nozzle on ${teamPrinter.name}. Changing it here changes it in Printers, for the whole team.` : 'The nozzle size to slice for',
        onchange: (e) => {
          const size = e.target.value;
          if (!teamPrinter) {
            state.nozzle = size;
            machineChanged();
            return;
          }
          ctx.store.save('printers', { ...teamPrinter, nozzle: size }).then((r) => {
            if (r && r.ok === false) throw new Error(r.error || 'it wasn’t saved');
          }).catch((err) => {
            toast(`Couldn’t save ${teamPrinter.name}’s nozzle size: ${err.message}`, { tone: 'error', timeout: 8000 });
            renderPrinter(); // back to the size it has
          });
        },
      },
        [...new Set((state.catalogue?.machines ?? []).filter((m) => m.model === state.model).map((m) => m.nozzle))].map((n) => h('option', { value: n, selected: n === state.nozzle }, `${n} mm`)));
      const m = machine();
      card(printerCard, 'Printer', 'print',
        h('div', { class: 'field' }, select),
        h('div', { class: 'field-row' }, nozzleSel, h('div', { class: 'faint', style: { fontSize: '12px', alignSelf: 'center' } }, m ? `${bed().width} × ${bed().depth} × ${bed().height} mm${nozzles() > 1 ? ' · 2 nozzles' : ''}` : '')),
        printerLive);
      liveShape = '';
      renderPrinterLive();
    }

    // The printer's state and its AMS, which is also where filaments are picked: click a spool to use
    // it for the selected body (or part); "Not in the AMS" for a filament that isn't loaded yet.
    function renderPrinterLive() {
      // a spool's filament prints from the nozzle its AMS feeds: redo what depends on it (the reach,
      // the slice) once this is drawn
      if (checkTrays()) queueMicrotask(changed);
      const p = teamPrinters().find((x) => x.id === state.printerId);
      const st = p ? state.statuses.get(p.id) : null;
      const s = stateOf(st);
      const label = `${s.label}${st?.state === 'Printing' ? ` · ${st.progress}%${st.remainingMin ? ` · ${hm(st.remainingMin)} left` : ''}` : ''}`;
      const target = targetLabel();
      const activeKey = activeTrayKey();
      const usedKeys = usedTrayKeys();
      const shape = JSON.stringify([p?.id, label, st?.error ?? '', Boolean(st?.updatedAt),
        (st?.ams ?? []).map((u) => [u.id, u.nozzle, Boolean(u.sideSet), u.humidityPct, Math.round(Number(u.temp) || 0), u.dryMin, u.trays.map((t) => [t.empty, t.type, t.color, t.remain, t.feeding])]),
        st?.nozzles?.length ?? 0, target, activeKey, [...usedKeys], state.slots.map((sl) => [sl.team, sl.color, sl.tray ? trayKey(sl.tray) : '']), team().length]);
      if (shape === liveShape) return;
      liveShape = shape;
      printerLive.hidden = !p;
      if (!p) {
        printerLive.replaceChildren();
        return;
      }
      const hasSpools = (st?.ams ?? []).some((u) => u.trays.some((t) => !t.empty));
      fill(printerLive,
        h('div', { class: 'printer-live-head' },
          h('span', { class: `pstate ${s.tone}`, title: st?.error ?? '' }, h('span', { class: 'pstate-dot' }), label),
          h('div', { class: 'printer-live-actions' },
            // H2D: which nozzle each AMS feeds, set by hand for the whole team (slicer/ams-sides.js)
            nozzles() > 1 && (st?.nozzles?.length ?? 0) > 1 && (st?.ams ?? []).length > 0
              ? h('button', { class: 'btn btn-sm btn-ghost', type: 'button', title: 'Which nozzle each AMS feeds (saved on this printer for the whole team)', onclick: () => openAmsSides(ctx, p) }, icon('wrench'), 'AMS sides')
              : null,
            h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => connectPrinter(p) }, icon('rotate'), st?.updatedAt ? 'Refresh AMS' : 'Read AMS'))),
        state.objects.length > 0 && h('div', { class: 'pick-hint' }, icon('spool'), hasSpools ? `Click a spool for ${target}` : `Filament for ${target}`),
        st?.updatedAt ? amsView(st, {
          external: false,
          stacked: true,
          onPick: state.objects.length ? (t) => useSpool(t) : undefined,
          isSelected: (t) => Boolean(activeKey) && trayKey(t) === activeKey,
          isUsed: (t) => usedKeys.has(trayKey(t)),
        }) : null,
        state.objects.length > 0 && notLoadedPicker());
    }

    // "Not in the AMS": an approved filament that isn't loaded yet, for the selected body
    function notLoadedPicker() {
      const m = machine()?.name;
      // approved filaments for this printer ("Use on"), not the support materials
      const list = partMaterials(team(), { printerShort: SHORT[state.model], fits: (base) => fitsMachine(state.catalogue, base, m) });
      const current = state.slots[activeFilament()];
      const select = h('select', {
        class: 'select',
        'aria-label': 'A filament not in the AMS',
        onchange: (e) => {
          const f = team().find((x) => x.id === e.target.value);
          if (f) useFilament(f);
        },
      },
      h('option', { value: '', selected: !current || Boolean(current.tray) }, 'Not in the AMS…'),
      list.map((f) => h('option', { value: f.id, selected: current && !current.tray && current.team === f.id }, f.name)));
      return h('div', { class: 'not-loaded' }, select,
        current && !current.tray && h('input', {
          type: 'color', class: 'color-input sm', value: current.color || '#FFFFFF', title: 'Its color (load this color before sending)',
          oninput: (e) => { current.color = e.target.value.toUpperCase(); syncPlate(); markStale(); renderSlots(); },
        }));
    }

    function choosePrinter(value, { quiet = false } = {}) {
      const before = state.printerId;
      if (value.startsWith('p:')) {
        const p = teamPrinters().find((x) => x.id === value.slice(2));
        state.printerId = p?.id ?? null;
        state.model = p?.model ?? state.model;
        state.nozzle = p?.nozzle || '0.4';
      } else {
        state.printerId = null;
        state.model = value.slice(2);
      }
      // the spools were the other printer's: find them in this one's AMS (checkTrays)
      if (state.printerId !== before) for (const s of state.slots) if (s.tray) s.checkTray = true;
      if (!quiet) play('click-soft');
      machineChanged();
      updateSendLock();
    }

    async function connectPrinter(p) {
      const st = await ctx.printers.refresh(p.id);
      if (st?.updatedAt && !st.error) play('confirm');
      else if (st?.state === 'Offline') toast(st.error, { tone: 'error', timeout: 7000 });
      renderPrinterLive();
    }

    // ---- which filament each body prints with ------------------------------------------------------
    // A click on a spool (or the "Not in the AMS" menu) sets the picked bodies of the selected part
    // (a group of them, or several Ctrl-clicked); with no part selected, every part's main body.
    function selectedBodies(obj) {
      const n = partsOf(obj).length;
      if (n < 2) return [0];
      const list = [...new Set((state.bodySel ?? []).filter((i) => Number.isInteger(i) && i >= 0 && i < n))];
      return list.length ? list : [mainIndex(obj)];
    }
    function pickTargets() {
      const sel = state.objects.find((o) => o.id === state.selected);
      if (sel) return selectedBodies(sel).map((index) => ({ obj: sel, index }));
      return state.objects.map((o) => ({ obj: o, index: mainIndex(o) }));
    }
    const sameSet = (a, b) => a.length === b.length && a.every((i) => b.includes(i));
    function targetLabel() {
      const targets = pickTargets();
      if (!targets.length) return '';
      if (!state.selected && targets.length > 1) return 'every part';
      const { obj, index } = targets[0];
      const bodies = partsOf(obj);
      if (bodies.length < 2) return obj.name;
      if (targets.length === 1) return `${bodies[index].name} (${obj.name})`;
      const group = bodyGroups(obj).find((g) => sameSet(g.indexes, targets.map((t) => t.index)));
      return group ? `${group.name}: ${plural(targets.length, 'body', 'bodies')}` : `${plural(targets.length, 'body', 'bodies')} of ${obj.name}`;
    }
    // the bodies a click on one picks: its whole group (all of a logo's letters)
    const groupOf = (obj, i) => bodyGroups(obj).find((g) => g.indexes.includes(i))?.indexes ?? [i];
    // the filament slot of the body a click would set, and the spool it's on
    function activeFilament() {
      const t = pickTargets()[0];
      return t ? partsOf(t.obj)[t.index].filament : 0;
    }
    function activeTrayKey() {
      const targets = pickTargets();
      const keys = new Set(targets.map(({ obj, index }) => state.slots[partsOf(obj)[index].filament]?.tray).map((tr) => (tr ? trayKey(tr) : '')));
      return keys.size === 1 ? [...keys][0] : '';
    }
    function usedTrayKeys() {
      return new Set(state.objects.flatMap((o) => filamentsOf(o)).map((f) => state.slots[f]?.tray).filter(Boolean).map(trayKey));
    }
    // the AMS spools (the external spool holders aren't offered)
    const loadedSpools = () => loadedTrays(state.statuses.get(state.printerId), { nozzles: nozzles() }).filter((t) => !t.external);
    // H2D: the nozzle a spool prints from is the one its AMS feeds (1 = left, 2 = right), from the
    // printer's report; fallback when the report doesn't say. One-nozzle printers: 1.
    const spoolNozzle = (tray, fallback = 1) => (nozzles() > 1 ? trayNozzle(state.statuses.get(state.printerId), tray) ?? fallback : 1);
    const sideName = (n) => (n === 2 ? 'right' : 'left');

    function assign(slotIndex, what) {
      const targets = pickTargets();
      if (!targets.length) return;
      for (const { obj, index } of targets) setBodyFilament(obj, index, slotIndex);
      pruneSlots();
      for (const { obj } of targets) intoReach(obj);
      play('click-soft');
      if (!state.selected && targets.length > 1) toast(`Every part now prints in ${what}.`, { iconName: 'spool' });
      else if (targets.length > 1) toast(`${plural(targets.length, 'body', 'bodies')} now print in ${what}.`, { iconName: 'spool' });
      changed();
      renderPrinterLive();
    }

    // a loaded spool: its slot (the one already there for that spool, else a new one)
    // On the H2D it prints from the nozzle that spool's AMS feeds, set here and now (an earlier slot for
    // the same spool too).
    function useSpool(tray) {
      const t = loadedSpools().find((x) => trayKey(x) === trayKey(tray)) ?? tray;
      const side = spoolNozzle(t, t.nozzle ?? 1);
      let i = state.slots.findIndex((s) => s.tray && trayKey(s.tray) === trayKey(t));
      if (i < 0) {
        state.slots.push(slotFromTray(t, team(), { nozzle: side }));
        i = state.slots.length - 1;
      } else state.slots[i].nozzle = side;
      assign(i, `${t.family ?? t.type ?? 'that filament'} (${trayLabel(t)}${nozzles() > 1 ? `, ${sideName(side)} nozzle` : ''})`);
    }

    // A filament that isn't loaded: in its own color. On the H2D, on the side where that material is
    // loaded already (its color gets swapped in there), else the less busy nozzle.
    function useFilament(f) {
      const current = state.slots[activeFilament()];
      const color = current && !current.tray && current.team === f.id ? current.color : f.color || '#FFFFFF';
      let i = state.slots.findIndex((s) => !s.tray && s.team === f.id && String(s.color).toUpperCase() === String(color).toUpperCase());
      if (i < 0) {
        const busy = [1, 2].map((n) => state.slots.filter((s) => s.nozzle === n).length);
        const where = traysOf(loadedSpools(), f)[0];
        const side = where ? spoolNozzle(where, where.nozzle ?? 1) : busy[1] < busy[0] ? 2 : 1;
        state.slots.push({ team: f.id, family: f.base, color: String(color).toUpperCase(), nozzle: nozzles() > 1 ? side : 1, tray: null });
        i = state.slots.length - 1;
      }
      assign(i, f.name);
    }

    // H2D: a part has to sit where the nozzles it prints with reach it, with its brim (reachOf): a part
    // whose bodies print from both nozzles, in the strip both reach. Out of it: move it to the middle of
    // where it may be (it stays out, and red, when it doesn't fit there).
    function intoReach(obj) {
      const r = reachOf(obj);
      if (!r || r.inside) return;
      // too wide with its brim or supports but not without: where the part itself is in reach, so it
      // says what's out of reach ("its brim is outside what the nozzle can reach")
      const s = !r.fits && r.partFits ? r.bare : r.span;
      obj.x += (s.minX + s.maxX) / 2 - (r.fp.minX + r.fp.maxX) / 2;
      Object.assign(obj, keepOnBed(obj));
    }

    // A STEP's bodies with their own Inventor color (a logo) take the loaded spool of the part's
    // material closest to that color, when there is one; the rest stay on the plate's filament.
    function matchCadColors(objs) {
      const base = state.slots[0];
      const material = base?.team ? team().find((f) => f.id === base.team) : null;
      const spools = material ? traysOf(loadedSpools(), material) : [];
      if (!spools.length) return;
      let matched = false;
      for (const o of objs) {
        if (!o.parts?.length || !o.parts.some((p) => p.color)) continue;
        const picks = bodyTrays(o.parts.map((p) => ({ bulk: p.bulk, tris: p.tris, color: p.color })), spools);
        o.parts.forEach((p, i) => {
          if (!picks[i]) return;
          let k = state.slots.findIndex((s) => s.tray && trayKey(s.tray) === trayKey(picks[i]));
          if (k < 0) {
            state.slots.push(slotFromTray(picks[i], team(), { nozzle: spoolNozzle(picks[i], picks[i].nozzle ?? 1) }));
            k = state.slots.length - 1;
          }
          setBodyFilament(o, i, k);
        });
        intoReach(o);
        matched = true;
      }
      if (!matched) return;
      pruneSlots();
      changed();
    }

    // ---- settings card ------------------------------------------------------------------------------
    function processes() {
      const m = machine();
      return (state.catalogue?.processes ?? []).filter((p) => p.compatible.includes(m?.name)).sort((a, b) => a.layerHeight - b.layerHeight || a.name.localeCompare(b.name));
    }

    function renderSettings() {
      const procs = processes();
      const seg = (key, items) => h('div', { class: 'seg' }, items.map(([v, label]) => h('button', {
        type: 'button',
        class: state.quick[key] === v ? 'on' : '',
        onclick: () => { state.quick[key] = v; play('click-soft'); keepInReach(); changed(); }, // the brim counts in what a nozzle has to reach
      }, label)));
      const num = (key, min, max, suffix) => h('div', { class: 'num' }, h('input', {
        class: 'input', type: 'number', min: String(min), max: String(max), value: String(state.quick[key]),
        onchange: (e) => { state.quick[key] = Math.max(min, Math.min(max, Number(e.target.value) || 0)); e.target.value = state.quick[key]; markStale(); renderSettings(); },
      }), h('span', { class: 'faint' }, suffix));
      const q = state.quick;
      // the common things first; the rest under "More settings"
      const strength = strengthOf(q);
      const supportsOn = q.supports !== 'off';
      const material = plateMaterial();
      const fitsHere = (base) => fitsMachine(state.catalogue, base, machine()?.name);
      const supportOptions = material ? supportMaterials(team(), material, { printerShort: SHORT[state.model], fits: fitsHere }) : [];
      const supportEntry = q.supportSlot !== null ? teamById().get(state.slots[q.supportSlot]?.team) ?? null : null;
      const chooseSupport = (id) => {
        const f = team().find((x) => x.id === id);
        if (!f) q.supportSlot = null;
        else {
          const spool = traysOf(loadedSpools(), f)[0] ?? null;
          q.supportSlot = slotFor(f, { tray: spool, color: spool?.color ?? f.color ?? '#FFFFFF' }, 2);
        }
        play('click-soft');
        keepInReach(); // the support material may print from the other nozzle
        changed();
      };
      card(settingsCard, 'Print settings', 'settings',
        h('div', { class: 'field' }, h('label', {}, 'Quality'), h('select', { class: 'select', onchange: (e) => { state.process = e.target.value; markStale(); } },
          procs.map((p) => h('option', { value: p.name, selected: p.name === state.process }, p.name.replace(/\s*@BBL.*$/, ''))))),
        h('div', { class: 'field' }, h('label', {}, 'Strength'),
          h('div', { class: 'seg' }, STRENGTH.map((s) => h('button', {
            type: 'button',
            class: strength === s.id ? 'on' : '',
            title: s.text,
            onclick: () => { q.walls = s.walls; q.infill = s.infill; play('click-soft'); renderSettings(); markStale(); },
          }, s.label))),
          !strength && h('span', { class: 'faint field-note' }, `Set by hand: ${plural(q.walls, 'wall')}, ${q.infill}% infill`)),
        h('div', { class: 'field' }, h('label', {}, 'Supports'),
          h('div', { class: 'seg' },
            h('button', { type: 'button', class: supportsOn ? '' : 'on', onclick: () => { q.supports = 'off'; play('click-soft'); keepInReach(); changed(); } }, 'Off'),
            h('button', { type: 'button', class: supportsOn ? 'on' : '', onclick: () => { if (!supportsOn) q.supports = 'tree'; play('click-soft'); keepInReach(); changed(); } }, 'On'))),
        supportsOn && (supportOptions.length || q.supportSlot !== null) && h('div', { class: 'field' }, h('label', {}, 'Support material'),
          supportPicks(material, supportOptions, supportEntry, chooseSupport),
          // where its spool is, and the support settings it brings with it (set in Team Filaments)
          supportEntry && h('div', { class: 'support-sum' },
            (() => { const p = supportPlace(); return p && h('span', { class: `support-where${p.missing ? ' missing' : ''}` }, p.text); })(),
            h('span', { class: 'faint' }, supportSummary(supportSettingsOf(supportEntry))),
            h('button', { class: 'btn btn-sm btn-ghost', type: 'button', title: `Change ${supportEntry.name}’s support settings (for the whole team)`, onclick: () => editTeamFilament(supportEntry, 'support') }, icon('edit'), 'Change'))),
        h('div', { class: 'field' }, h('label', {}, 'Brim'), seg('brim', [['auto', 'Auto'], ['off', 'None'], ['on', 'Outer']])),
        h('details', { class: 'more-settings', open: state.moreSettings, ontoggle: (e) => { state.moreSettings = e.currentTarget.open; } },
          h('summary', {}, 'More settings'),
          ...slicerFields(seg),
          h('div', { class: 'field-row' }, h('div', { class: 'field' }, h('label', {}, 'Infill'), num('infill', 0, 100, '%')), h('div', { class: 'field' }, h('label', {}, 'Walls'), num('walls', 1, 12, ''))),
          supportsOn && h('div', { class: 'field' }, h('label', {}, 'Support type'), seg('supports', [['tree', 'Tree'], ['normal', 'Normal']])),
          h('div', { class: 'field' }, h('label', {}, 'Plate'), h('select', { class: 'select', onchange: (e) => { state.bedType = e.target.value; markStale(); } },
            (state.catalogue?.bedTypes ?? []).map((b) => h('option', { value: b, selected: b === state.bedType }, b))))));
      // every other setting, for this slice: a small button in the card's heading (with how many are set)
      const n = countSet(state.custom);
      settingsCard.querySelector('h3')?.append(h('button', {
        class: `btn btn-sm btn-ghost right all-settings${n ? ' on' : ''}`,
        type: 'button',
        title: n ? `${n} setting${n === 1 ? '' : 's'} set for this slice. Click to see or change them: walls, top and bottom, infill, speed, support…` : 'Every slicer setting, for this slice only: walls, top and bottom, infill, speed, support…',
        onclick: () => openAllSettings(),
      }, icon('settings'), 'All settings', n ? h('span', { class: 'fs-count' }, String(n)) : null));
    }

    // The support material as a switch like Strength's, so it's clear at a glance what the supports print
    // with: "Same as part" (a part on plain supports) or the support material (the icon's contact layer
    // filled with its spool's color). Where that spool is goes in the line under it (supportPlace). It
    // was a dropdown.
    function supportPicks(material, options, current, choose) {
      const q = state.quick;
      const hex = (c, fallback) => (/^#[0-9A-F]{6}$/i.test(String(c ?? '')) ? String(c) : fallback);
      const button = ({ on, ico, label, color, title, pick }) => h('button', {
        type: 'button',
        role: 'radio',
        'aria-checked': String(on),
        class: on ? 'on' : '',
        title,
        style: color ? { '--band': color } : undefined,
        onclick: () => { if (!on) pick(); },
      }, icon(ico), h('span', { class: 'seg-label' }, label));
      const list = current && !options.some((f) => f.id === current.id) ? [...options, current] : options;
      return h('div', { class: 'seg support-seg', role: 'radiogroup', 'aria-label': 'Support material' },
        button({
          on: q.supportSlot === null,
          ico: 'supportSame',
          label: 'Same as part',
          title: `All of the support in ${material?.name ?? 'the part’s own material'}`,
          pick: () => choose(''),
        }),
        list.map((f) => {
          const chosen = current?.id === f.id ? state.slots[q.supportSlot] : null;
          const tray = chosen ? chosen.tray : traysOf(loadedSpools(), f)[0] ?? null;
          const all = supportSettingsOf(f).use === 'all';
          return button({
            on: Boolean(chosen),
            ico: 'supportMaterial',
            label: f.name.replace(/^Bambu\s+/i, ''),
            color: hex(chosen?.color ?? tray?.color ?? f.color, '#F4F4F4'),
            title: all ? `All of the support in ${f.name}` : `${f.name} on the layers that touch the part (they peel off cleanly), ${material?.name ?? 'the part’s material'} below`,
            pick: () => choose(f.id),
          });
        }));
    }

    // Where the chosen support material's spool is ("AMS A · slot 2 · right nozzle"), or that it isn't
    // loaded; null with no support material.
    function supportPlace() {
      const slot = state.quick.supportSlot !== null ? state.slots[state.quick.supportSlot] : null;
      if (!slot) return null;
      if (!slot.tray) return { text: 'Not loaded: load it before sending', missing: true };
      return { text: `${trayLabel(slot.tray)}${nozzles() > 1 ? ` · ${sideName(spoolNozzle(slot.tray, slot.nozzle ?? 1))} nozzle` : ''}`, missing: false };
    }

    // The small slice that reads the print profile's own values for this printer and quality (main:
    // slicer:presetSettings, kept on this PC per printer and profile, so its filament values aren't to be trusted)
    function profileProbe(slot) {
      const m = machine();
      const b = bed();
      return {
        name: 'Print profile values',
        machine: m.name,
        process: state.process,
        bedType: state.bedType,
        filaments: slot ? [engineFilament(slot, teamById())] : [],
        filamentMap: m.extruders > 1 ? [1] : undefined,
        objects: [{ name: 'cube', positions: testCube(b.width / 2, b.depth / 2), filament: 1 }],
        profiles: state.catalogue?.version ?? '',
        ...(viaEzfdm() ? { engine: state.slicerEngine } : {}),
      };
    }

    // All settings: the plate's own slicer settings (slicer/slice-settings-editor.js). The empty boxes show the
    // print profile's own values for this printer and quality, read off a small test slice the first time
    // (main: slicer:presetSettings, kept on this PC after that).
    function openAllSettings(tab) {
      const m = machine();
      const forWhat = `${String(m?.model ?? '').replace(/^Bambu Lab /, '')} · ${String(state.process ?? '').replace(/\s*@BBL.*$/, '')}`;
      const win = openSliceSettings({
        custom: state.custom,
        quick: state.quick,
        setQuick: (name, v) => {
          state.quick[name] = name === 'walls' ? Math.max(1, Math.min(12, v)) : Math.max(0, Math.min(100, v)); // as More settings
        },
        loading: Boolean(m && state.process),
        usedFor: forWhat,
        onChange: () => {
          renderSettings();
          markStale();
        },
        tab,
      });
      if (!m || !state.process) return win;
      // and which nozzle type each entry of a per-nozzle-type list is for
      api.slicer.presetSettings(profileProbe(state.slots[0]), [...SLICE_SETTINGS.map((s) => s.key), 'print_extruder_variant'])
        .then((values) => win.setUsed(values))
        .catch((err) => win.setUsed(null, { error: String(err.message).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') }));
      return win;
    }

    // ---- ezFDM: OrcaSlicer (jET's build) or PancakeSlicer (non-planar) ----------------------------------
    const viaEzfdm = () => state.engine?.via === 'ezfdm';
    const ezEngine = (id) => (state.engine?.engines ?? []).find((e) => e.id === id) ?? null;
    const hasFeature = (f) => (state.engine?.ezfdm?.features ?? []).includes(f);
    const NONPLANAR_MODES = [['auto', 'Auto'], ['smooth_morph', 'Smooth'], ['nonplanar_top', 'Top only'], ['off', 'Flat']];

    function slicerFields(seg) {
      if (!viaEzfdm()) return [];
      const out = [];
      const pancake = ezEngine('pancakeslicer');
      if (pancake && hasFeature('slice.pancakeslicer')) {
        out.push(h('div', { class: 'field' }, h('label', {}, 'Slicer'),
          h('div', { class: 'seg' },
            h('button', { type: 'button', class: state.slicerEngine === 'orcaslicer' ? 'on' : '', onclick: () => chooseSlicer('orcaslicer') }, 'OrcaSlicer'),
            h('button', { type: 'button', class: state.slicerEngine === 'pancakeslicer' ? 'on' : '', title: pancake.summary ?? '', onclick: () => chooseSlicer('pancakeslicer') }, 'Non-planar'))));
      }
      if (state.slicerEngine === 'pancakeslicer') {
        if (!pancake?.ready) {
          out.push(h('div', { class: 'notice' }, icon('info'), h('div', { class: 'notice-body' },
            h('p', {}, `PancakeSlicer ${pancake?.version ?? ''} isn’t set up on this PC yet (a one-time download, about ${Math.round((pancake?.size ?? 220e6) / 1e6)} MB).`),
            h('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: () => setUpPancake() }, icon('download'), 'Set up PancakeSlicer'))));
          return out;
        }
        const m = machine();
        const np = state.nonplanar;
        const pick = (key, v) => { state.nonplanar = { ...np, [key]: v }; play('click-soft'); renderSettings(); markStale(); };
        out.push(
          h('div', { class: 'field' }, h('label', {}, 'Curved layers'),
            h('div', { class: 'seg' }, NONPLANAR_MODES.map(([v, label]) => h('button', { type: 'button', class: np.mode === v ? 'on' : '', onclick: () => pick('mode', v) }, label)))),
          h('div', { class: 'field' }, h('label', {}, 'Head check'),
            h('div', { class: 'seg' },
              h('button', { type: 'button', class: np.collisionCheck === 'block' ? 'on' : '', title: 'Refuse a plate whose curved moves would hit what’s printed', onclick: () => pick('collisionCheck', 'block') }, 'Block'),
              h('button', { type: 'button', class: np.collisionCheck === 'warn' ? 'on' : '', title: 'Slice it anyway and say what it found', onclick: () => pick('collisionCheck', 'warn') }, 'Warn'))),
          h('p', { class: 'faint np-note' }, icon('alert'),
            `Experimental: one filament per plate, and the print-head models haven’t been measured on a real printer yet.${m?.nonplanarAdvice === 'limited' ? ` On the ${m.model} the idle second nozzle leaves curved layers very little room.` : ''}`));
      } else if (hasFeature('slice.gradient-infill')) {
        out.push(h('div', { class: 'field' }, h('label', {}, 'Gradient infill'),
          h('div', { class: 'seg' },
            h('button', { type: 'button', class: !state.quick.gradient ? 'on' : '', onclick: () => { state.quick.gradient = false; renderSettings(); markStale(); } }, 'Off'),
            h('button', { type: 'button', class: state.quick.gradient ? 'on' : '', title: 'More infill flow next to the walls, less in the middle (CNC Kitchen’s gradient infill, in jET’s OrcaSlicer)', onclick: () => { state.quick.gradient = true; renderSettings(); markStale(); } }, 'On'))));
      }
      return out;
    }

    async function chooseSlicer(id) {
      if (state.slicerEngine === id) return;
      state.slicerEngine = id;
      play('click-soft');
      markStale();
      if (ezEngine(id)?.ready) await loadCatalogue();
      renderSettings();
    }

    async function setUpPancake() {
      renderSettings();
      toast('Setting up PancakeSlicer…', { tone: 'info' });
      try {
        await api.slicer.setup('pancakeslicer');
        state.engine = await api.slicer.status();
        await loadCatalogue();
        play('success');
        toast('PancakeSlicer is ready.', { tone: 'success' });
      } catch (err) {
        play('error');
        toast(`PancakeSlicer couldn’t be set up: ${err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`, { tone: 'error', timeout: 9000 });
      }
      renderSettings();
    }

    // what's slicing: ezFDM and which of its slicers
    function renderBadge() {
      if (!state.catalogue || !state.engine) return;
      engineBadge.replaceChildren(icon('check'), state.engine.via === 'ezfdm'
        ? `ezFDM ${state.engine.ezfdm?.version ?? ''} · ${state.slicerEngine === 'pancakeslicer' ? 'PancakeSlicer' : 'OrcaSlicer'} ${state.catalogue.engineVersion ?? ''}`
        : `${state.engine.mine ? 'Hangar slicer' : 'OrcaSlicer engine'} · profiles ${state.catalogue.version}`);
    }

    async function loadCatalogue() {
      try {
        state.catalogue = await api.slicer.catalogue(viaEzfdm() ? state.slicerEngine : undefined);
        renderBadge();
        machineChanged();
      } catch (err) {
        toast(`Couldn’t read the printer profiles: ${err.message}`, { tone: 'error', timeout: 9000 });
      }
    }

    function overrides() {
      const q = state.quick;
      return {
        ...(viaEzfdm() && state.slicerEngine === 'orcaslicer' && q.gradient && hasFeature('slice.gradient-infill') ? { gradient_infill: '1' } : {}),
        sparse_infill_density: `${q.infill}%`,
        wall_loops: String(q.walls),
        enable_support: q.supports === 'off' ? '0' : '1',
        ...(q.supports === 'off' ? {} : { support_type: q.supports === 'tree' ? 'tree(auto)' : 'normal(auto)' }),
        brim_type: q.brim === 'auto' ? 'auto_brim' : q.brim === 'off' ? 'no_brim' : 'outer_only',
      };
    }

    // ---- filament slots ---------------------------------------------------------------------------
    // The team's approved filaments; every OrcaSlicer filament only after "Other filaments…" (or
    // when a slot already uses one).
    function filamentOptions(slot) {
      const m = machine()?.name;
      const fitTeam = team().filter((f) => fitsMachine(state.catalogue, f.base, m));
      const value = slot.team ? `t:${slot.team}` : `f:${slot.family}`;
      const teamGroup = fitTeam.length ? h('optgroup', { label: 'Approved team filaments' }, fitTeam.map((f) => h('option', { value: `t:${f.id}`, selected: value === `t:${f.id}` }, f.name))) : null;
      if (fitTeam.length && slot.team && !state.allFilaments) return [teamGroup, h('option', { value: 'more:' }, 'Other filaments…')].filter(Boolean);
      const families = (state.catalogue?.filaments ?? []).filter((f) => f.machines.includes(m));
      const bambu = families.filter((f) => f.vendor === 'Bambu Lab');
      const other = families.filter((f) => f.vendor !== 'Bambu Lab');
      return [
        teamGroup,
        h('optgroup', { label: 'Bambu filaments' }, bambu.map((f) => h('option', { value: `f:${f.name}`, selected: value === `f:${f.name}` }, f.name.replace(/^Bambu /, '')))),
        other.length ? h('optgroup', { label: 'Generic and others' }, other.map((f) => h('option', { value: `f:${f.name}`, selected: value === `f:${f.name}` }, f.name))) : null,
      ].filter(Boolean);
    }

    // when the team filaments a slice used were last saved (a change to one makes the slice out of date)
    const teamStamp = (slots) => {
      const tb = teamById();
      return (slots ?? []).map((s) => (s?.team ? tb.get(s.team)?.updatedAt ?? '' : '')).join('|');
    };

    // A team filament's own settings, as a chip on its slot: how many, which (hover), and a click to change them.
    function slotSettings(slot, tb) {
      const f = slot.team ? tb.get(slot.team) : null;
      // with what its wall and first-layer tests set (sent when it prints most of the plate)
      const tested = f ? printSettingsWords(f).map((w) => `${w[0].toUpperCase()}${w.slice(1)} (calibrated)`) : [];
      const n = f ? changedCount(f) + tested.length : 0;
      if (!n) return null;
      const labels = [...changedLabels(f), ...tested];
      return h('button', {
        class: 'chip chip-sec chip-btn',
        type: 'button',
        title: `${f.name}’s tested settings, used when it slices:\n${labels.slice(0, 14).join('\n')}${labels.length > 14 ? `\n… and ${labels.length - 14} more` : ''}\nClick to see or change them.`,
        onclick: () => editTeamFilament(f),
      }, icon('settings'), plural(n, 'setting'));
    }

    // A team filament's editor (its slicer settings) from the slicer; tab: open on that tab ('support').
    async function editTeamFilament(entry, tab) {
      const { openEditor } = await import('../components/record-editor.js');
      const drawer = openEditor({ schema: filamentSchema, entry, ctx, actions: calibrateActions });
      if (tab) requestAnimationFrame(() => [...(drawer?.el?.querySelectorAll('.fs-tabs button') ?? [])].find((b) => b.textContent.startsWith(tab === 'support' ? 'Support' : tab))?.click());
    }

    function renderSlots() {
      const tb = teamById();
      const rows = state.slots.map((slot, i) => {
        const select = h('select', {
          class: 'select',
          onchange: (e) => {
            const v = e.target.value;
            if (v === 'more:') {
              // show every filament, and open the menu again on them
              state.allFilaments = true;
              renderSlots();
              requestAnimationFrame(() => slotsCard.querySelectorAll('.slot select')[i]?.showPicker?.());
              return;
            }
            if (v.startsWith('t:')) {
              const f = tb.get(v.slice(2));
              Object.assign(slot, { team: f.id, family: f.base, color: f.color || slot.color });
            } else {
              const fam = state.catalogue.filaments.find((f) => f.name === v.slice(2));
              Object.assign(slot, { team: null, family: v.slice(2), color: slot.color || fam?.color || '#FFFFFF' });
            }
            slot.tray = null;
            changed();
          },
        }, filamentOptions(slot));
        // a spool in the AMS has its color and nozzle; a filament that isn't loaded gets them here
        const color = !slot.tray && h('input', { type: 'color', class: 'color-input sm', value: slot.color || '#FFFFFF', title: 'Color (load this color before sending)', oninput: (e) => { slot.color = e.target.value.toUpperCase(); syncPlate(); markStale(); renderPrinterLive(); } });
        return h('div', { class: 'slot' },
          h('span', { class: 'slot-n', style: { background: slot.color } }, i + 1),
          h('div', { class: 'slot-main' }, select,
            h('div', { class: 'slot-sub' },
              // a spool prints from the nozzle its AMS feeds (no choice); one that isn't loaded yet gets
              // the side to load it on
              nozzles() > 1 && !slot.tray && h('div', { class: 'seg mini' }, [1, 2].map((n) => h('button', {
                type: 'button', class: slot.nozzle === n ? 'on' : '', title: `Print it from the ${sideName(n)} nozzle: load it in an AMS on that side`,
                onclick: () => { slot.nozzle = n; changed(); },
              }, `${n === 1 ? 'Left' : 'Right'} nozzle`))),
              slot.tray ? h('span', { class: 'chip', title: nozzles() > 1 ? `That AMS feeds the ${sideName(slot.nozzle)} nozzle` : '' }, `${trayLabel(slot.tray)}${nozzles() > 1 ? ` · ${sideName(slot.nozzle)} nozzle` : ''}`) : h('span', { class: 'chip chip-sec' }, 'Not loaded'),
              state.quick.supports !== 'off' && state.quick.supportSlot === i && h('span', { class: 'chip chip-sec' }, supportSettingsOf(tb.get(slot.team)).use === 'all' ? 'Supports' : 'Support contact layers'),
              // the team's settings that come with it
              slotSettings(slot, tb))),
          color,
          state.slots.length > 1 && h('button', { class: 'icon-btn sm', type: 'button', title: 'Remove', onclick: () => removeSlot(i) }, icon('x')));
      });
      // the filaments the plate prints with; they come from clicking spools in the AMS (Printer card)
      card(slotsCard, 'Filaments on the plate', 'spool',
        h('div', { class: 'slots' }, rows),
        h('p', { class: 'faint slots-hint' }, 'To change one, pick a part (or a body) and click a spool in the AMS above.'));
    }

    function defaultSlot() {
      const m = machine();
      const fit = team().find((f) => fitsMachine(state.catalogue, f.base, m?.name));
      if (fit) return { team: fit.id, family: fit.base, color: fit.color || '#FFFFFF', nozzle: 1, tray: null };
      const family = String(m?.defaultFilaments?.[0] ?? 'Bambu PLA Basic').replace(/\s*@.*$/, '');
      return { team: null, family, color: '#FFFFFF', nozzle: 1, tray: null };
    }

    function addSlot() {
      const s = defaultSlot();
      s.color = ['#FFFFFF', '#111111', '#E8473B', '#2E7BF6', '#3BB273', '#F5C431', '#9B59D0', '#F28C28'][state.slots.length % 8];
      s.nozzle = nozzles() > 1 ? ((state.slots.length % 2) + 1) : 1;
      state.slots.push(s);
      play('click-soft');
      changed();
    }

    function removeSlot(i) {
      state.slots.splice(i, 1);
      const shift = (f) => (f === i ? 0 : f > i ? f - 1 : f);
      for (const o of state.objects) remapFilaments(o, shift);
      const q = state.quick;
      if (q.supportSlot !== null) q.supportSlot = q.supportSlot === i ? null : shift(q.supportSlot);
      changed();
    }

    // The slot for a filament in a color (a loaded spool, or just a color): the one already there,
    // else a new one. nozzle: the H2D nozzle when the spool doesn't say.
    function slotFor(filament, { tray = null, color = '#FFFFFF' } = {}, nozzle = 1) {
      const key = tray ? trayKey(tray) : '';
      const found = state.slots.findIndex((s) => s.team === filament.id && (key ? s.tray && trayKey(s.tray) === key : !s.tray && String(s.color).toUpperCase() === String(color).toUpperCase()));
      if (found >= 0) return found;
      state.slots.push({
        team: filament.id,
        family: filament.base,
        color: String(tray?.color ?? color ?? filament.color ?? '#FFFFFF').toUpperCase(),
        nozzle: tray ? spoolNozzle(tray, tray.nozzle ?? nozzle) : nozzles() > 1 ? nozzle : 1,
        tray: tray ? (tray.external ? { external: true, id: tray.id } : { ams: tray.ams, slot: tray.slot }) : null,
      });
      return state.slots.length - 1;
    }

    // Drop the filament slots nothing on the plate uses any more (earlier picks), keeping one.
    function pruneSlots() {
      const used = new Set(state.objects.flatMap((o) => filamentsOf(o)));
      if (state.quick.supports !== 'off' && state.quick.supportSlot !== null) used.add(state.quick.supportSlot);
      if (!used.size) used.add(0);
      const keep = state.slots.map((_, i) => i).filter((i) => used.has(i));
      if (keep.length === state.slots.length) return;
      const to = new Map(keep.map((old, i) => [old, i]));
      state.slots = keep.map((i) => state.slots[i]);
      for (const o of state.objects) remapFilaments(o, (f) => to.get(f) ?? 0);
      if (state.quick.supportSlot !== null) state.quick.supportSlot = to.get(state.quick.supportSlot) ?? null;
    }

    // The team filament most of the plate is made of (the biggest part's main body), for its supports.
    // the filament the biggest part's main body prints with (the first one with no parts yet)
    function plateSlot() {
      const big = [...state.objects].sort((a, b) => b.base.length * b.scale - a.base.length * a.scale)[0];
      return state.slots[big ? mainBody(big).filament : 0] ?? null;
    }
    function plateMaterial() {
      const slot = plateSlot();
      return slot?.team ? team().find((f) => f.id === slot.team) ?? null : null;
    }

    // ---- objects ----------------------------------------------------------------------------------
    // ---- the prime tower ----------------------------------------------------------------------------
    // With two or more filaments (support material counts) the slicer prints a prime tower to purge into
    // at every change; with one there's none. It stands where it's dragged on the plate (state.tower:
    // its front-left corner, the slicer's wipe_tower_x / _y), inside the part of the bed every nozzle
    // reaches; parts are arranged around it, and one left under it is red.
    // the filaments the plate prints with, two spools of the same one counted once (as it's sliced)
    function usedFilaments() {
      const used = new Set(state.objects.flatMap((o) => filamentsOf(o)));
      if (state.quick.supports !== 'off' && state.slots[state.quick.supportSlot]) used.add(state.quick.supportSlot);
      const asOne = mergeSameFilaments([...used], state.slots, spoolLeft);
      return new Set([...used].map((i) => asOne.get(i)));
    }
    // how much a filament's spool has left (%), from the printer's report; null when not known
    function spoolLeft(slot) {
      if (!slot?.tray) return null;
      const t = loadedTrays(state.statuses.get(state.printerId), { nozzles: nozzles() }).find((x) => trayKey(x) === trayKey(slot.tray));
      return Number.isFinite(t?.remain) ? t.remain : null;
    }
    // its width is the presets' (60 mm on the H2D, 35 on the X1s); its depth grows with how much it
    // purges, so this is room for a typical one
    function towerSize() {
      const w = nozzles() > 1 ? 60 : 35;
      return { w, d: Math.min(70, w + 25) };
    }
    // the part of the bed every nozzle reaches (all of it on a one-nozzle printer)
    function towerArea() {
      const m = machine();
      const areas = (m.extruderAreas?.length ? m.extruderAreas : [m.printableArea.join(',')]).map((a) => String(a).split(',').map((pt) => pt.split('x').map(Number)));
      return {
        minX: Math.max(...areas.map((pts) => Math.min(...pts.map((p) => p[0])))),
        maxX: Math.min(...areas.map((pts) => Math.max(...pts.map((p) => p[0])))),
        minY: Math.max(...areas.map((pts) => Math.min(...pts.map((p) => p[1])))),
        maxY: Math.min(...areas.map((pts) => Math.max(...pts.map((p) => p[1])))),
      };
    }
    // where the slicer would put it: toward the back, a little right of the middle (engine.js primeTowerSpot)
    function defaultTower() {
      const a = towerArea();
      const { w } = towerSize();
      return { x: Math.round(a.minX + Math.max(0, (a.maxX - a.minX - w) * 0.55)), y: Math.round(Math.max(a.minY, a.maxY - w - 70)) };
    }
    // { x, y, w, d, box } where it stands, or null when the plate doesn't need one. The first time it's
    // needed it goes to the usual spot, or the free spot nearest it when parts are there already.
    function tower() {
      const m = machine();
      if (!m) return null;
      if (state.towerFor !== m.model) {
        // another printer, another bed
        state.tower = null;
        state.towerDragged = false;
        state.towerFor = m.model;
      }
      if (usedFilaments().size < 2) {
        if (!state.towerDragged) state.tower = null;
        return null;
      }
      const size = towerSize();
      if (!state.tower) {
        const blocked = [...bed().exclude, ...state.objects.map((o) => footprint(o))];
        state.tower = freeTowerSpot(defaultTower(), size, towerArea(), blocked) ?? defaultTower();
      }
      const at = clampTower(state.tower, size, towerArea());
      return { ...at, ...size, box: towerBox(at, size) };
    }
    const keepOut = () => {
      const t = tower();
      return t ? [t.box] : [];
    };
    // the parts the tower stands on
    function underTower() {
      const t = tower();
      if (!t) return new Set();
      // the box first (quick), then the part's outline: a round part's box corner isn't the part
      return new Set(state.objects.filter((o) => towerHits(t, t, [footprint(o)], 1) && outlineHits(outline(o), t.box, 1)).map((o) => o.id));
    }
    // what the plate view draws: the tower, red when it's on a part
    function towerView() {
      const t = tower();
      return t ? { ...t.box, bad: underTower().size > 0 || towerHits(t, t, bed().exclude, 0) } : null;
    }

    // H2D: each nozzle reaches its own strip of the bed (plate.js reachSpan). What a part needs from
    // them: the nozzle of every filament its bodies print with, the support material's, and room for what
    // is printed around the part: the brim (by the first layer's nozzle, the main body's filament) and the
    // supports, which spread a little past the part (by the nozzle of the filament the support's body
    // prints in: the part's own, or the support material when it's for all of the support). The slicer
    // stops with code -102 when any of it is out of that nozzle's reach (2026-11-26): a 300 mm frame filled
    // the 300 mm both nozzles reach, with Support for ABS on the right nozzle; its 5 mm brim ran past the
    // left nozzle's reach, and with no brim its tree supports still did, by 1.3 mm.
    // The part also prints a little bigger than it is: OrcaSlicer scales it up for its filament's
    // shrinkage (filament_shrink: the team's ABS and ABS-GF 99.6%, ASA 99.5%), when every filament on the
    // plate has the same ("Filament shrinkage will not be used because … does not match" otherwise). A
    // 300 mm ABS-GF part at x 25-325 printed its outer wall out to x 325.4.
    // → [{ nozzle, margin }]. brim / supports: what to count (now's, unless asked what if).
    const SUPPORT_SPREAD = 1.5; // mm past the part the tree supports printed (0.7 on that frame), and some
    const brimWidth = () => (state.quick.brim === 'off' ? 0 : Number(state.custom?.brim_width) || 5);
    const shrinkOf = (slot) => {
      const raw = [].concat(teamById().get(slot?.team)?.overrides?.filament_shrink ?? [])[0];
      const pct = parseFloat(String(raw ?? ''));
      return pct > 50 && pct <= 100 ? pct / 100 : 1;
    };
    // how much bigger the slicer prints the parts on this plate (1: not at all)
    function plateGrowth(supports = state.quick.supports !== 'off') {
      const used = new Set(state.objects.flatMap((o) => filamentsOf(o)));
      if (supports && state.quick.supportSlot !== null && state.slots[state.quick.supportSlot]) used.add(state.quick.supportSlot);
      const s = [...used].map((i) => shrinkOf(state.slots[i]));
      return s.length && s.every((x) => Math.abs(x - s[0]) < 1e-6) ? 1 / s[0] : 1;
    }
    function reachNeeds(o, { brim = brimWidth(), supports = state.quick.supports !== 'off' } = {}) {
      const q = state.quick;
      const material = supports && q.supportSlot !== null && state.slots[q.supportSlot] ? q.supportSlot : null;
      const allOfIt = material !== null && supportSettingsOf(teamById().get(state.slots[material].team)).use === 'all';
      const main = mainBody(o).filament;
      const nozzleOf = (f) => state.slots[f]?.nozzle ?? 1;
      const fp = footprint(o);
      const grow = ((fp.maxX - fp.minX) * (plateGrowth(supports) - 1)) / 2; // each side
      const mainMargin = grow + Math.max(brim ? brim + 0.5 : 0, supports && !allOfIt ? SUPPORT_SPREAD : 0);
      const needs = filamentsOf(o).map((f) => ({ nozzle: nozzleOf(f), margin: f === main ? mainMargin : grow }));
      if (material !== null) needs.push({ nozzle: nozzleOf(material), margin: grow + (allOfIt ? SUPPORT_SPREAD : 0) });
      return needs;
    }
    // after the brim, the supports or the support material change what the nozzles have to reach: parts
    // out of it move to where they're in reach (intoReach; one that doesn't fit stays red)
    const keepInReach = () => { for (const o of state.objects) intoReach(o); };
    const reachSpans = () => (nozzles() > 1 && machine()?.extruderAreas?.length ? extruderSpans(machine().extruderAreas) : null);
    // Where a part may sit across the plate and how it's placed: { span, bare (the same with no brim),
    // fp, inside (it's in reach now), fits (it would be somewhere), alone (it's in reach, all but its
    // brim), partFits (it would be, with no brim) }. null when nothing limits it.
    function reachOf(o, spans = reachSpans()) {
      if (!spans) return null;
      const needs = reachNeeds(o);
      const span = reachSpan(spans, needs);
      if (!span) return null;
      const bare = reachSpan(spans, needs.map((n) => ({ ...n, margin: 0 })));
      const fp = footprint(o);
      const eps = 0.01;
      const within = (s) => fp.minX >= s.minX - eps && fp.maxX <= s.maxX + eps;
      const roomFor = (s) => fp.maxX - fp.minX <= s.maxX - s.minX + eps;
      return { span, bare, fp, inside: within(span), fits: roomFor(span), alone: within(bare), partFits: roomFor(bare) };
    }
    function nozzleReachIssues() {
      const spans = reachSpans();
      if (!spans) return new Set();
      return new Set(state.objects.filter((o) => reachOf(o, spans)?.inside === false).map((o) => o.id));
    }
    // a part out of its nozzles' reach that can't be moved into it, with the words for why and what to do
    function cantFit() {
      const spans = reachSpans();
      if (!spans) return null;
      for (const o of state.objects) {
        const r = reachOf(o, spans);
        if (!r || r.inside || r.fits) continue;
        const w = r.fp.maxX - r.fp.minX;
        const wide = Math.round(w);
        const s = r.partFits ? r.span : r.bare;
        const room = Math.max(0, Math.floor((s.maxX - s.minX) * 10) / 10);
        const brim = brimWidth();
        const supports = state.quick.supports !== 'off';
        const both = new Set(reachNeeds(o).map((n) => n.nozzle)).size > 1;
        const reaches = both ? 'both nozzles it prints with' : 'the nozzle it prints with';
        if (!r.partFits) {
          return `“${o.name}” is ${wide} mm wide, but only ${room} mm of the plate is in reach of ${reaches}. ${both ? 'Load its filaments and the support material on one side (one nozzle reaches more of the plate), or scale it down,' : 'Scale it down'} and slice again.`;
        }
        // what would make it fit
        const fitsWith = (what) => {
          const t = reachSpan(spans, reachNeeds(o, what));
          return !t || t.maxX - t.minX + 0.01 >= w;
        };
        const ways = [];
        if (brim && fitsWith({ brim: 0 })) ways.push('turn the brim off (Print settings › Brim: None)');
        else if (supports && fitsWith({ brim: 0, supports: false })) ways.push(brim ? 'turn the brim and the supports off' : 'turn the supports off');
        if (both) ways.push('load its filaments and the support material on one side');
        if (!ways.length) ways.push('scale it down');
        const around = [brim && `its ${brim} mm brim`, supports && 'its supports (they spread a little past it)'].filter(Boolean).join(' and ')
          || 'the little the slicer scales it up for its filament’s shrinkage';
        const fix = ways.join(', or ');
        return `“${o.name}” is ${wide} mm wide, but with ${around} only ${room} mm of the plate is in reach of ${reaches}. ${fix[0].toUpperCase()}${fix.slice(1)}, and slice again.`;
      }
      return null;
    }

    // H2D: the strips along the sides that only one nozzle reaches (the left one can't get to the far
    // right, the right one to the far left), from the printer's extruder areas; drawn on the plate
    function nozzleOnly() {
      const m = machine();
      if (nozzles() < 2 || !m?.extruderAreas?.length) return [];
      const areas = m.extruderAreas.map((a) => {
        const xs = a.split(',').map((pt) => Number(pt.split('x')[0]));
        return { minX: Math.min(...xs), maxX: Math.max(...xs) };
      });
      const left = areas.reduce((a, b) => (b.minX < a.minX ? b : a));
      const right = areas.reduce((a, b) => (b.maxX > a.maxX ? b : a));
      if (left === right) return [];
      return [
        { minX: left.minX, maxX: right.minX, side: 'left', label: 'Left nozzle only area' },
        { minX: left.maxX, maxX: right.maxX, side: 'right', label: 'Right nozzle only area' },
      ].filter((z) => z.maxX - z.minX > 0.5);
    }

    // H2D: the strips of the plate a nozzle the plate prints with can't reach, as keep-out zones for
    // arranging (so Fill the plate doesn't put copies there). extra: parts about to be added.
    // Every part's needs (reachNeeds: its nozzles, the support material's, room for the brim) together.
    function reachZones(extra = []) {
      const spans = reachSpans();
      if (!spans) return [];
      const span = reachSpan(spans, [...state.objects, ...extra].flatMap((o) => reachNeeds(o)));
      if (!span) return [];
      const { minX, maxX } = span;
      const gap = 6; // arrange keeps parts this far from a zone: the zones stop short by as much
      const b = bed();
      const out = [];
      if (minX > 0.5) out.push({ minX: -1e4, maxX: minX - gap, minY: -1e4, maxY: 1e4 });
      if (maxX < b.width - 0.5) out.push({ minX: maxX + gap, maxX: 1e4, minY: -1e4, maxY: 1e4 });
      return out;
    }
    // everything arranging keeps clear of: the prime tower's spot and what a nozzle can't reach
    const arrangeZones = (extra = []) => [...keepOut(), ...reachZones(extra)];

    function problems() {
      const b = bed();
      const out = new Set(state.objects.filter((o) => outOfBounds(o, b)).map((o) => o.id));
      for (const id of nozzleReachIssues()) out.add(id);
      for (const id of underTower()) out.add(id);
      for (const id of tooClose()) out.add(id);
      return out;
    }

    // The parts the slicer said are too close (their brims or supports cross): red until one of them
    // is moved, turned or scaled. state.tooClose: id → where it was then.
    const placeOf = (o) => ({ x: o.x, y: o.y, rotZ: o.rotZ, scale: o.scale, base: o.base });
    const samePlace = (a, b) => a && b && a.x === b.x && a.y === b.y && a.rotZ === b.rotZ && a.scale === b.scale && a.base === b.base;
    function tooClose() {
      const was = state.tooClose ?? new Map();
      const marked = state.objects.filter((o) => was.has(o.id));
      if (marked.some((o) => !samePlace(was.get(o.id), placeOf(o)))) {
        state.tooClose = new Map();
        return [];
      }
      return marked.map((o) => o.id);
    }
    function markTooClose(message) {
      const names = conflictNames(message);
      const hit = state.objects.filter((o) => names.includes(o.name));
      state.tooClose = new Map(hit.map((o) => [o.id, placeOf(o)]));
      if (hit.length) syncPlate();
    }

    // A multi-body part's bodies, in groups (plate.js bodyGroups): the main body, then the rest by
    // their Inventor color or name. A click picks a group (then a spool sets all of it); Ctrl or
    // Shift adds to what's picked; the arrow shows a group body by body, to pick one on its own.
    function bodyList(o, isSel, filamentText) {
      const bodies = partsOf(o);
      const chosen = new Set(isSel ? selectedBodies(o) : []);
      const adding = (e) => e.ctrlKey || e.shiftKey || e.metaKey;
      const row = (indexes, { name, count = 0, cls = '', tag = null, more = null }) => {
        const printed = indexes.filter((i) => !bodies[i].hardware && !bodies[i].off);
        const fils = [...new Set(printed.map((i) => bodies[i].filament))];
        const on = indexes.every((i) => chosen.has(i));
        const some = !on && indexes.some((i) => chosen.has(i));
        // bodies that could be inserted hardware (one, or a group of them): a switch for them
        const hw = indexes.every((i) => bodies[i].hardware);
        // bodies that can be left off the print (never the part's last printed body): a switch for them
        const off = indexes.every((i) => bodies[i].off);
        const offSwitch = (off || (bodies.length > 1 && bodies.some((p, i) => !indexes.includes(i) && !p.off && !p.hardware))) && h('span', {
          class: `obj-body-hw obj-body-off${off ? ' on' : ''}`,
          role: 'switch',
          'aria-checked': String(off),
          title: off ? 'Left off: not printed. Click to print it again.'
            : 'Leave it off: it stays on the plate (faint) but isn’t printed, and needs no filament',
          onclick: (e) => { e.stopPropagation(); toggleOff(o, indexes, !off); },
        }, icon('x'));
        const hwSwitch = !off && indexes.every((i) => bodies[i].hardware || canBeHardware(o, i)) && h('span', {
          class: `obj-body-hw${hw ? ' on' : ''}`,
          role: 'switch',
          'aria-checked': String(hw),
          title: hw ? 'Inserted hardware: not printed; the print pauses at its top for you to put it in. Click to print it again.'
            : 'Make it inserted hardware (a magnet, nut or bearing you put in during the print): it isn’t printed, its space gets no support, and the print pauses at its top',
          onclick: (e) => { e.stopPropagation(); toggleHardware(o, indexes, !hw); },
        }, icon('wrench'));
        return h('button', {
          type: 'button',
          class: `obj-body${cls}${on ? ' on' : some ? ' some' : ''}${hw ? ' hardware' : ''}${off ? ' off' : ''}`,
          title: off ? `${name}: left off, not printed` : hw ? `${name}: inserted hardware` : `${name}${count ? `: ${count} bodies` : ''}. Click, then click a spool in the AMS. Ctrl or Shift-click to pick more than one.`,
          onclick: (e) => { e.stopPropagation(); select(o.id, indexes, { add: adding(e) }); },
        },
        h('span', { class: 'obj-body-sw' }, off ? h('span', { class: 'swatch sm off-swatch' }) : hw ? h('span', { class: 'swatch sm hw-swatch' }) : fils.slice(0, 3).map((f) => h('span', { class: 'swatch sm', style: { background: state.slots[f]?.color ?? '#ccc' } }))),
        h('span', { class: 'obj-body-name' }, name),
        tag && h('span', { class: 'obj-body-tag' }, tag),
        count > 1 && h('span', { class: 'obj-body-count' }, String(count)),
        h('span', { class: 'obj-body-fil' }, off ? 'Off' : hw ? 'Hardware' : !fils.length ? (indexes.some((i) => bodies[i].off) ? 'off' : 'hardware') : fils.length > 1 ? 'mixed' : filamentText(fils[0])),
        hwSwitch,
        offSwitch,
        more);
      };
      const groups = bodyGroups(o);
      return h('div', { class: 'obj-bodies' },
        groups.flatMap((g) => {
          if (g.indexes.length === 1) return [row(g.indexes, { name: bodies[g.indexes[0]].name, cls: g.main ? ' main' : '', tag: g.main ? 'main' : null })];
          const key = `${o.id}:${g.key}`;
          const open = state.openGroups.has(key);
          const more = h('span', {
            class: 'obj-body-more',
            title: open ? 'Hide its bodies' : 'Show its bodies, to pick one on its own',
            onclick: (e) => {
              e.stopPropagation();
              if (open) state.openGroups.delete(key);
              else state.openGroups.add(key);
              renderObjects();
            },
          }, icon(open ? 'up' : 'down'));
          return [
            row(g.indexes, { name: g.name, count: g.indexes.length, cls: ' group', more }),
            ...(open ? g.indexes.map((i) => row([i], { name: bodies[i].name, cls: ' member' })) : []),
          ];
        }),
        isSel && h('div', { class: 'obj-body-hint' },
          h('span', {}, chosen.size > 1 ? `${plural(chosen.size, 'body', 'bodies')} picked: click a spool to set them` : 'Ctrl or Shift-click to pick more than one'),
          splitButtons(o)));
    }

    // under a selected part's bodies: split the picked ones off (together, or each on its own), or with
    // nothing picked, every body into its own part
    function splitButtons(o) {
      const choices = splitChoices(o);
      if (!choices) return null;
      const picked = pickedToSplit(o);
      const btn = (label, title, groups) => h('button', { class: 'obj-body-act', type: 'button', title, onclick: (e) => { e.stopPropagation(); splitObject(o, groups); } }, icon('cube'), label);
      return h('span', { class: 'obj-body-acts' },
        picked.length ? btn('Split off', picked.length > 1 ? 'The picked bodies become one part of their own, beside this one' : 'The picked body becomes a part of its own, beside this one', [picked]) : null,
        picked.length > 1 ? btn('Split off each', 'Each picked body becomes a part of its own', picked.map((i) => [i])) : null,
        !picked.length ? btn('Split into parts', `Every body becomes its own part (${choices.each.length}), laid out on the plate. Right-click the part for more ways.`, choices.each) : null);
    }

    function renderObjects() {
      const bad = problems();
      const under = underTower();
      const reach = nozzleReachIssues();
      // in reach but for the brim around it (reachOf alone): say so, it's not where the part looks to be
      const outside = (id) => {
        const o = state.objects.find((x) => x.id === id);
        if (!reachOf(o)?.alone) return ' · outside what the nozzle can reach';
        const brim = brimWidth();
        const supports = state.quick.supports !== 'off';
        if (!brim && !supports) return ' · too close to the edge of what the nozzle can reach (the slicer scales it up a little for shrinkage)';
        return ` · ${brim && supports ? 'its brim or supports are' : brim ? 'its brim is' : 'its supports are'} outside what the nozzle can reach`;
      };
      const why = (id) => (under.has(id) ? ' · under the prime tower' : reach.has(id) ? outside(id) : bad.has(id) ? ' · off the plate' : '');
      const sel = state.objects.find((o) => o.id === state.selected);
      card(objectsCard, `On the plate${state.objects.length ? ` (${state.objects.length})` : ''}`, 'cube',
        !state.objects.length && h('p', { class: 'faint', style: { fontSize: '13px' } }, 'Nothing yet. Drop models on the plate or open them.'),
        h('div', { class: 'obj-list' }, state.objects.map((o) => {
          const bodies = partsOf(o);
          const tb = teamById();
          // what a body prints with: the AMS spool first (it's what's cut off in a narrow column), then the filament
          const filamentText = (f) => {
            const slot = state.slots[f];
            if (!slot) return '';
            const name = slotName(slot, tb).replace(/^Bambu /, '');
            const side = nozzles() > 1 ? ` · ${sideName(slot.nozzle)}` : '';
            return slot.tray ? `${slotLabel(slot.tray)}${side} · ${name}` : `${name} · not loaded${side}`;
          };
          const isSel = o.id === state.selected;
          return h('div', {
            class: `obj${isSel || state.allSelected ? ' on' : ''}${bad.has(o.id) ? ' bad' : ''}`,
            title: 'Right-click for more: duplicate, clone, fill the plate, reload from disk',
            onclick: () => select(o.id),
            oncontextmenu: (e) => { e.preventDefault(); contextMenu(o.id, e); },
          },
          h('span', { class: 'swatch', style: { background: state.slots[o.filament]?.color ?? '#ccc' } }),
          h('div', { class: 'obj-main' }, h('div', { class: 'obj-name' }, o.name),
            h('div', { class: 'obj-sub' }, `${(o.size[0] * o.scale).toFixed(1)} × ${(o.size[1] * o.scale).toFixed(1)} × ${(o.size[2] * o.scale).toFixed(1)} mm${bodies.length > 1 ? ` · ${plural(bodies.length, 'body', 'bodies')}` : ` · ${filamentText(o.filament)}`}${why(o.id)}`)),
          h('button', { class: 'icon-btn sm', type: 'button', title: 'Remove', onclick: (e) => { e.stopPropagation(); removeObject(o.id); } }, icon('trash')),
          // a part made of several bodies (a logo in a second color, say): click a group, then a spool
          bodies.length > 1 && bodyList(o, isSel, filamentText));
        })));

      objectTools.replaceChildren();
      objectTools.hidden = (!sel && !state.facePick) || state.mode !== 'prepare';
      if (state.facePick) {
        objectTools.append(
          h('span', { class: 'obj-title face-hint' }, icon('layers'), 'Click a plane (or any flat face) to put on the bed'),
          h('button', { class: 'btn btn-sm', type: 'button', title: 'Stop (Esc)', onclick: () => setFacePick(false) }, 'Done'));
      } else if (sel) {
        const scale = h('input', { class: 'input', type: 'number', min: '1', max: '1000', value: String(Math.round(sel.scale * 100)), title: 'Scale %',
          onchange: (e) => { sel.scale = Math.max(0.01, Number(e.target.value) / 100 || 1); changed(); } });
        const rotateBtn = h('button', { class: 'btn btn-sm', type: 'button', title: 'Rotate by any angle about X, Y or Z', onclick: () => openRotate(rotateBtn, sel) }, icon('rotate'), 'Rotate');
        objectTools.append(
          h('span', { class: 'obj-title' }, sel.name),
          h('button', { class: 'btn btn-sm', type: 'button', title: 'Turn 90° (R)', onclick: () => { sel.rotZ += Math.PI / 2; changed(); } }, icon('rotate'), '90°'),
          rotateBtn,
          h('button', { class: 'btn btn-sm', type: 'button', title: 'Lay on face (F): click one of the planes the part can rest on (or any flat face) to put that side on the bed', onclick: () => setFacePick(true) }, icon('layers'), 'Lay on face'),
          h('div', { class: 'num' }, scale, h('span', { class: 'faint' }, '%')),
          h('button', { class: 'btn btn-sm', type: 'button', title: 'Duplicate', onclick: () => addObjects([duplicate(sel)], { at: { x: sel.x, y: sel.y } }) }, icon('copy')),
          h('button', { class: 'btn btn-sm btn-danger', type: 'button', title: 'Remove (Delete)', onclick: () => removeObject(sel.id) }, icon('trash')));
      }
    }

    // ---- turning parts ---------------------------------------------------------------------------
    const DEG = Math.PI / 180;
    const degrees = (rad) => Math.round((((rad / DEG) % 360) + 540) % 360 - 180);

    // Turned with a rotation ring on the plate (plate-view.js): the same as the Rotate fields below.
    function rotateBy(id, axis, angle) {
      const o = state.objects.find((x) => x.id === id);
      if (!o || !angle) return;
      if (axis === 'z') {
        o.rotZ += angle;
        changed();
      } else {
        replace(tilt(o, axis, angle));
      }
      play('click-soft');
    }

    // Rotate: any angle about the bed's X, Y or Z, with quick ±90°.
    function openRotate(anchor, obj) {
      const rows = [['x', 'X', 'Tip forward or back'], ['y', 'Y', 'Tip left or right'], ['z', 'Z', 'Turn on the bed']];
      const inputs = {};
      const apply = (axis, deg) => {
        if (!deg) return;
        const current = state.objects.find((o) => o.id === obj.id);
        if (!current) return;
        if (axis === 'z') {
          current.rotZ += deg * DEG;
          changed();
        } else {
          replace(tilt(current, axis, deg * DEG));
        }
        play('click-soft');
        zNow.textContent = `${degrees(state.objects.find((o) => o.id === obj.id)?.rotZ ?? 0)}°`;
      };
      const zNow = h('b', {}, `${degrees(obj.rotZ)}°`);
      const body = h('div', { class: 'rotate-pop' },
        h('div', { class: 'rotate-head' }, h('b', {}, 'Rotate'), h('span', { class: 'faint' }, 'about the bed’s axes')),
        rows.map(([axis, label, hint]) => {
          const input = h('input', { class: 'input', type: 'number', step: '1', value: '0', 'aria-label': `Degrees about ${label}`,
            onkeydown: (e) => { if (e.key === 'Enter') { apply(axis, Number(input.value)); input.value = '0'; } } });
          inputs[axis] = input;
          return h('div', { class: `rotate-row axis-${axis}` },
            h('span', { class: 'axis', title: hint }, label),
            h('button', { class: 'btn btn-sm', type: 'button', title: `−90° about ${label}`, onclick: () => apply(axis, -90) }, '−90°'),
            input,
            h('button', { class: 'btn btn-sm', type: 'button', title: `Rotate by the degrees typed`, onclick: () => { apply(axis, Number(input.value)); input.value = '0'; } }, 'Apply'),
            h('button', { class: 'btn btn-sm', type: 'button', title: `+90° about ${label}`, onclick: () => apply(axis, 90) }, '+90°'));
        }),
        h('div', { class: 'rotate-foot faint' }, 'Turned on the bed: ', zNow,
          h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => {
            const current = state.objects.find((o) => o.id === obj.id);
            if (!current) return;
            current.rotZ = 0;
            changed();
            zNow.textContent = '0°';
          } }, 'Reset turn')));
      const pop = openPopover(anchor, body, { width: 330 });
      pop.el.style.setProperty('--sec', 'var(--c-print)');
      setTimeout(() => inputs.z?.select(), 30);
    }

    // Lay on face: the view highlights flat faces; clicking one puts it on the bed. after(): called
    // once a face is picked.
    let afterFacePick = null;
    function setFacePick(on, { after } = {}) {
      state.facePick = Boolean(on) && state.objects.length > 0;
      afterFacePick = state.facePick ? after ?? null : null;
      view?.setFacePick(state.facePick, (id, normal) => {
        const obj = state.objects.find((o) => o.id === id);
        if (!obj) return;
        const next = layOnFace(obj, normal);
        state.facePick = false;
        view.setFacePick(false);
        state.selected = id;
        view.select(id);
        replace(keepOnBed(next));
        play('confirm');
        const then = afterFacePick;
        afterFacePick = null;
        then?.();
      });
      if (state.facePick) play('click-soft');
      renderObjects();
    }

    // after a part changes shape on the bed, nudge it back inside if it now hangs off an edge
    function keepOnBed(obj) {
      const b = bed();
      if (!outOfBounds(obj, b)) return obj;
      const others = state.objects.filter((o) => o.id !== obj.id).map((o) => footprint(o));
      const spot = arrange([obj], b, { keepOut: [...others, ...arrangeZones()] }).get(obj.id);
      return spot ? { ...obj, ...spot } : obj;
    }

    // what Auto orient turns: the selected part, else every part (all selected with Ctrl+A, or none)
    function orientTargets() {
      const sel = !state.allSelected && state.objects.find((o) => o.id === state.selected);
      return sel ? [sel] : state.objects;
    }

    function orientObjects(list) {
      let turned = 0;
      for (const o of list) {
        const { obj, changed: moved } = autoOrient(o);
        if (!moved) continue;
        const i = state.objects.findIndex((x) => x.id === o.id);
        state.objects[i] = keepOnBed(obj);
        turned += 1;
      }
      play(turned ? 'confirm' : 'click-soft');
      toast(turned
        ? `${list.length === 1 ? 'Laid it down' : `Laid ${plural(turned, 'part')} down`} the way that sits flattest with the least overhang.`
        : `${list.length === 1 ? 'It’s' : 'They’re'} already sitting the best way.`, { iconName: 'sparkle' });
      changed();
    }

    function replace(next) {
      const i = state.objects.findIndex((o) => o.id === next.id);
      state.objects[i] = next;
      changed();
    }

    // body: which of a multi-body part's bodies a spool click sets, an index or a list (default: the
    // part itself, its biggest body). add (Ctrl or Shift): add them to what's picked, or take them out
    // when they're all picked already.
    function select(id, body, { add = false } = {}) {
      state.allSelected = false;
      const obj = state.objects.find((o) => o.id === id);
      const picked = body === undefined || body === null ? null : [].concat(body);
      if (!obj) state.bodySel = null;
      else if (id !== state.selected) state.bodySel = picked;
      else if (picked && add) {
        const now = new Set(selectedBodies(obj));
        const all = picked.every((i) => now.has(i));
        for (const i of picked) if (all) now.delete(i); else now.add(i);
        state.bodySel = now.size ? [...now] : null;
      } else if (picked) state.bodySel = picked;
      state.selected = id;
      view?.select(id);
      renderObjects();
      syncPlate();
      renderPrinterLive();
      renderStageTools(); // Auto orient says what it turns
    }

    // Ctrl+A: every part on the plate. Auto orient (or O) then turns them all; Auto arrange packs every
    // part anyway. A click on a part, or Escape, goes back to one. A spool clicked now sets every part's
    // main body, as with nothing selected.
    function selectAll() {
      if (!state.objects.length) return;
      state.selected = null;
      state.bodySel = null;
      state.allSelected = true;
      view?.select(null);
      play('click-soft');
      renderObjects();
      syncPlate();
      renderPrinterLive();
      renderStageTools();
    }

    // A body becomes inserted hardware (or is printed again). The pause at its top comes with the slice.
    // index: a body, or a list of them (a group of same-named bodies)
    function toggleHardware(obj, index, on) {
      const list = [].concat(index);
      // never every body of the part: something has to be printed
      if (on && partsOf(obj).every((p, i) => p.hardware || list.includes(i))) return;
      const done = list.map((i) => setBodyHardware(obj, i, on));
      if (!done.some(Boolean)) return;
      play('click-soft');
      if (on) {
        const name = list.length > 1 ? `${list.length} bodies` : partsOf(obj)[list[0]].name;
        toast(state.slicerEngine === 'pancakeslicer' && viaEzfdm()
          ? `${name} ${list.length > 1 ? 'are' : 'is'} inserted hardware now. Non-planar slicing can’t keep support out of it: slice this plate with OrcaSlicer.`
          : `${name} ${list.length > 1 ? 'are' : 'is'} inserted hardware now: ${list.length > 1 ? 'they won’t be printed, and the print will pause at their tops so you can put them in' : 'it won’t be printed, and the print will pause at its top so you can put it in'}.`, { tone: state.slicerEngine === 'pancakeslicer' && viaEzfdm() ? 'warning' : 'info', iconName: 'wrench', timeout: 8000 });
      }
      changed();
    }

    // A body is left off the print (or printed again): it stays on the plate, faint, and isn't sent to the slicer.
    // index: a body, or a list of them (a group of same-named bodies)
    function toggleOff(obj, index, on) {
      const list = [].concat(index);
      // never every body of the part: something has to be printed
      if (on && partsOf(obj).every((p, i) => p.off || p.hardware || list.includes(i))) {
        play('warning');
        toast('Something of a part has to print: to leave all of it off, take the part off the plate.', { tone: 'warning' });
        return;
      }
      const done = list.map((i) => setBodyOff(obj, i, on));
      if (!done.some(Boolean)) return;
      play('click-soft');
      if (on) {
        const name = list.length > 1 ? `${list.length} bodies` : partsOf(obj)[list[0]].name;
        toast(`${name} ${list.length > 1 ? 'are' : 'is'} left off: ${list.length > 1 ? 'they stay' : 'it stays'} on the plate, faint, and won’t be printed.`, { iconName: 'x', timeout: 6000 });
      }
      changed();
    }

    function removeObject(id) {
      state.objects = state.objects.filter((o) => o.id !== id);
      if (state.selected === id) state.selected = null;
      if (!state.objects.length) state.allSelected = false;
      // the last test piece gone: it's no longer a calibration plate (what's to be picked is kept)
      if (state.calibration && !state.objects.some((o) => o.calib)) state.calibration = null;
      play('delete');
      if (!state.objects.length) plateEmptied();
      changed();
    }

    // the plate is empty: what was set for it in All settings goes with it
    function plateEmptied() {
      const own = countSet(state.custom);
      if (!own) return;
      state.custom = {};
      renderSettings();
      toast(`The plate is empty, so the ${own === 1 ? 'setting' : `${own} settings`} set for it in All settings ${own === 1 ? 'is' : 'are'} cleared.`, { iconName: 'settings', timeout: 6000 });
    }

    // Clear plate (the plate's right-click menu): every part off, after a yes, since there's no undo.
    // What a test plate waits for in Calibrate › Enter results stays.
    async function clearPlate() {
      const n = state.objects.length;
      if (!n) return;
      if (!(await confirmDialog({
        title: 'Clear the plate?',
        message: n === 1 ? 'The part on the plate comes off.' : `${n === 2 ? 'Both parts' : `All ${n} parts`} on the plate come off.`,
        confirmLabel: 'Clear plate',
        destructive: true,
      }))) return;
      state.objects = [];
      state.selected = null;
      state.allSelected = false;
      state.calibration = null;
      play('delete');
      plateEmptied();
      changed();
    }

    // at: the bed point a file was dropped on (the Recent tab), or the part a copy was made of: each
    // part goes to the free spot nearest it; without one, the free spot nearest the middle of the plate
    function addObjects(objs, { at } = {}) {
      const b = bed();
      for (const obj of objs) {
        const others = state.objects.map((o) => footprint(o));
        const blocked = [...others, ...arrangeZones(objs)];
        const spot = placeNear(obj, b, at ?? { x: b.width / 2, y: b.depth / 2 }, { keepOut: blocked }) || arrange([obj], b, { keepOut: blocked }).get(obj.id);
        if (spot) Object.assign(obj, spot);
        else Object.assign(obj, { x: b.width / 2, y: b.depth / 2 });
        state.objects.push(obj);
      }
      state.selected = objs.at(-1)?.id ?? state.selected;
      play('drop');
      changed();
    }

    // Auto arrange: packs everything (turning parts a quarter turn where that packs tighter) and
    // centers the group on the plate, clear of keep-out zones.
    function arrangeAll({ quiet = false } = {}) {
      if (!state.objects.length) return;
      const spots = arrange(state.objects, bed(), { keepOut: arrangeZones(), turn: true, center: true });
      let misses = 0;
      for (const o of state.objects) {
        const s = spots.get(o.id);
        if (s) Object.assign(o, s);
        else misses += 1;
      }
      if (!quiet) play('confirm');
      if (misses) toast(`${plural(misses, 'object')} didn’t fit on the plate.`, { tone: 'warning' });
      changed();
    }

    async function openModels() {
      const list = await api.slicer.openModels({ step: true });
      ingest(list);
    }

    // one file from this PC (the Recent tab): read it and put it on the plate, at `at` when dropped there
    async function addFile(file, { at } = {}) {
      const name = file.split(/[\\/]/).pop();
      // a big STEP takes a few seconds: say so if it isn't quick
      let busy = null;
      const slow = setTimeout(() => { busy = toast(`Reading ${name}…`, { iconName: 'file', timeout: 60000 }); }, 500);
      try {
        await ingest(await api.slicer.readModel(file), { at });
      } catch (err) {
        play('error');
        toast(`${name}: ${String(err.message).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`, { tone: 'error' });
      } finally {
        clearTimeout(slow);
        busy?.dismiss();
      }
    }

    // dropped or pasted files (File objects, or a path another program handed over) → what readModel gives
    async function readFiles(list) {
      const out = [];
      for (const f of list) {
        const ext = extOf(f.name);
        const file = api.files.pathFor(f);
        try {
          if (file) out.push(...(await api.slicer.readModel(file)));
          else if (ext === '.obj') out.push({ name: f.name.replace(/\.obj$/i, ''), text: await f.text() });
          else out.push({ name: f.name, error: 'Hangar couldn’t tell where that file is' });
        } catch (err) {
          out.push({ name: f.name, error: err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') });
        }
      }
      return out;
    }

    const f32 = (p) => (p instanceof Float32Array ? p : new Float32Array(p));

    // Several mesh files dropped together that sit in the same place, like Inventor's "one STL per
    // body": one part made of those bodies, or separate parts? (Asked; one part is the first answer.)
    async function groupFiles(meshes) {
      if (meshes.length < 2) return meshes.map((m) => [m]);
      const groups = groupBodies(meshes);
      if (groups.every((g) => g.length === 1)) return meshes.map((m) => [m]);
      const together = groups.find((g) => g.length > 1).map((i) => meshes[i].name);
      const choice = await new Promise((resolve) => {
        const modal = openModal({
          title: 'Bodies of one part?',
          iconName: 'cube',
          body: h('div', {}, h('p', {}, `${together.slice(0, 4).join(', ')}${together.length > 4 ? ` and ${together.length - 4} more` : ''} sit in the same place, like the bodies of one part exported one file per body.`)),
          actions: [
            { label: 'Separate parts', ghost: true, value: 'apart' },
            { label: 'One part, one body each', primary: true, value: 'together' },
          ],
        });
        modal.done.then((v) => resolve(v ?? 'together'));
      });
      return choice === 'apart' ? meshes.map((m) => [m]) : groups.map((g) => g.map((i) => meshes[i]));
    }

    // list: what readModel gave (a STEP: { name, bodies }; else { name, positions } or { name, text }).
    // apart: each mesh is its own part, without asking (parts moved from the resin plate, copies included)
    async function ingest(list, { at, apart = false } = {}) {
      const objs = [];
      const meshes = [];
      for (const item of list ?? []) {
        if (item.error) {
          toast(`${item.name}: ${item.error}`, { tone: 'error' });
          continue;
        }
        try {
          if (item.bodies?.length) {
            // a STEP: the bodies that touch are one part (a part and its logo fill); an assembly's
            // separate pieces come out as separate parts
            const bodies = item.bodies.map((b) => ({ ...b, positions: f32(b.positions) }));
            const groups = groupBodies(bodies);
            groups.forEach((g, k) => objs.push(fromFile(makePart(groups.length > 1 ? `${item.name} ${k + 1}` : item.name, g.map((i) => bodies[i])),
              item.file && { kind: 'step', file: item.file, index: item.index, group: k })));
          } else {
            meshes.push({ name: item.name, positions: item.text ? parseOBJ(item.text) : f32(item.positions), from: item.file ? { file: item.file, index: item.index } : null });
          }
        } catch (err) {
          toast(`${item.name}: ${err.message}`, { tone: 'error' });
        }
      }
      for (const group of apart ? meshes.map((m) => [m]) : await groupFiles(meshes)) {
        objs.push(group.length > 1
          ? fromFile(makePart(commonName(group.map((m) => m.name)), group.map((m) => ({ name: m.name, color: null, positions: m.positions }))),
            group.every((m) => m.from) && { kind: 'meshes', list: group.map((m) => m.from) })
          : fromFile(makeObject(group[0].name, group[0].positions, { filament: 0 }), group[0].from && { kind: 'mesh', ...group[0].from }));
      }
      if (!objs.length) return;
      if (state.mode !== 'prepare') setMode('prepare');
      // bodies named as inserted hardware (HoleX's "HoleX Insertable Hardware") are marked as such
      const marked = objs.flatMap((o) => autoHardware(o));
      addObjects(objs, { at });
      matchCadColors(objs);
      if (marked.length) {
        toast(`${marked.length === 1 ? `${marked[0]} is` : `${marked.length} bodies (${[...new Set(marked)].join(', ')}) are`} inserted hardware, from ${marked.length === 1 ? 'its name' : 'their names'}: not printed, with a pause to put ${marked.length === 1 ? 'it' : 'them'} in. The wrench on a body's row in On the plate changes that.`, { tone: 'info', iconName: 'wrench', timeout: 9000 });
      }
    }

    // where a part came from, to read it again (Reload from disk): { kind: 'step', file, index, group }
    // (one of a STEP's parts), { kind: 'mesh', file, index } (an STL, OBJ or 3MF object) or
    // { kind: 'meshes', list } (several STLs of one part). Copies share it.
    function fromFile(obj, source) {
      if (source) obj.source = source;
      return obj;
    }
    const sourceFile = (src) => (src?.kind === 'meshes' ? src.list[0]?.file : src?.file) ?? '';
    const sameSource = (a, b) => Boolean(a && b) && JSON.stringify(a) === JSON.stringify(b);

    // a part's bodies, read again from its file(s) the way they were read the first time
    async function readSource(src) {
      const read = async (file) => {
        try {
          return await api.slicer.readModel(file);
        } catch (err) {
          const msg = String(err.message).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
          throw new Error(/ENOENT/.test(msg) ? `it isn’t at ${file} anymore` : msg);
        }
      };
      if (src.kind === 'step') {
        const items = await read(src.file);
        const item = items[src.index] ?? items[0];
        if (!item?.bodies?.length) throw new Error('it has no solid bodies now');
        const bodies = item.bodies.map((b) => ({ ...b, positions: f32(b.positions) }));
        const groups = groupBodies(bodies);
        const all = (groups[src.group] ?? groups[0]).map((i) => bodies[i]);
        if (!src.pick) return all;
        // a part split off another (splitObject): only its own bodies
        const own = src.pick.map((i) => all[i]).filter(Boolean);
        if (!own.length) throw new Error('its bodies aren’t in the file anymore');
        return own;
      }
      const one = async (from) => {
        const items = await read(from.file);
        const it = items[from.index] ?? items[0];
        if (!it) throw new Error('it’s empty now');
        return { name: it.name, color: null, positions: it.text ? parseOBJ(it.text) : f32(it.positions) };
      };
      if (src.kind === 'mesh') return [await one(src)];
      const out = [];
      for (const from of src.list) out.push(await one(from));
      return out;
    }

    // Reload from disk: the part (and every copy of it) from its file as it is now, after Inventor
    // saved over it: turned, placed and colored the way it was.
    async function reloadFromDisk(obj) {
      const src = obj.source;
      if (!src) return;
      const name = sourceFile(src).split(/[\\/]/).pop();
      try {
        const bodies = await readSource(src);
        let n = 0;
        state.objects = state.objects.map((o) => {
          if (!sameSource(o.source, src)) return o;
          n += 1;
          return withMesh(o, bodies);
        });
        state.objects = state.objects.map((o) => (sameSource(o.source, src) ? keepOnBed(o) : o));
        // it grew into its neighbours (a full plate of copies, say): arrange the plate again
        const fps = state.objects.map((o) => footprint(o));
        const crowded = fps.some((a, i) => fps.some((b, j) => j > i && a.minX < b.maxX - 0.5 && a.maxX > b.minX + 0.5 && a.minY < b.maxY - 0.5 && a.maxY > b.minY + 0.5));
        if (crowded) arrangeAll({ quiet: true });
        play('confirm');
        toast(`Reloaded ${name}${n > 1 ? ` (all ${n} copies)` : ''}${crowded ? ' and arranged the plate again: it had grown into the parts beside it' : ''}.`, { iconName: 'rotate' });
        changed();
        renderPrinterLive();
      } catch (err) {
        play('error');
        toast(`Couldn’t reload ${name}: ${err.message}.`, { tone: 'error', timeout: 8000 });
      }
    }

    // n more of a part, then the plate arranged (centered) with them; the ones with no room are left
    // off. fill: as many as fit.
    function addCopies(obj, n, { fill = false } = {}) {
      const b = bed();
      if (fill) {
        // enough to be sure the plate is full; arrange says which fit
        const fp = footprint({ ...obj, x: 0, y: 0 });
        const cell = (fp.maxX - fp.minX + 6) * (fp.maxY - fp.minY + 6);
        const taken = state.objects.filter((o) => o.id !== obj.id).reduce((s, o) => {
          const f = footprint(o);
          return s + (f.maxX - f.minX + 6) * (f.maxY - f.minY + 6);
        }, 0);
        n = Math.max(1, Math.min(200, Math.ceil((b.width * b.depth - taken) / Math.max(1, cell)) + 1));
      }
      const copies = Array.from({ length: n }, () => duplicate(obj));
      const all = [...state.objects, ...copies];
      const spots = arrange(all, b, { keepOut: arrangeZones(), turn: true, center: true });
      const fit = copies.filter((c) => spots.get(c.id));
      for (const o of [...state.objects, ...fit]) {
        const s = spots.get(o.id);
        if (s) Object.assign(o, s);
      }
      state.objects.push(...fit);
      play(fit.length ? 'confirm' : 'warning');
      if (!fit.length) toast('There’s no room on the plate for another one.', { tone: 'warning' });
      else if (fill) {
        const same = state.objects.filter((o) => o === obj || (obj.source ? sameSource(o.source, obj.source) : o.name === obj.name)).length;
        toast(`Filled the plate: ${fit.length} more, ${same} in all.`, { iconName: 'grid' });
      }
      else if (fit.length < n) toast(`Only ${plural(fit.length, 'copy', 'copies')} of ${n} fit on the plate.`, { tone: 'warning' });
      else toast(`Added ${plural(n, 'copy', 'copies')} and arranged the plate.`, { iconName: 'copy' });
      changed();
    }

    // ---- splitting a part into separate parts ---------------------------------------------------------
    // A STEP's bodies that touch come in as one part. Split: each body (or each group, or the bodies picked)
    // becomes its own part, laid out on the plate around where the part was (plate.js splitPart).
    const printedBodies = (obj) => partsOf(obj).map((p, i) => (p.hardware || p.off ? -1 : i)).filter((i) => i >= 0);
    // every body on its own; by group (the main body, then the rest by Inventor color or name) when that's different
    function splitChoices(obj) {
      const printed = printedBodies(obj);
      if (printed.length < 2) return null;
      const groups = bodyGroups(obj).map((g) => g.indexes.filter((i) => printed.includes(i))).filter((g) => g.length);
      return { each: printed.map((i) => [i]), groups: groups.length > 1 && groups.length < printed.length ? groups : null };
    }
    // the bodies picked on the selected part (its rows, or clicked on it in 3D), when they're not all of it
    function pickedToSplit(obj) {
      if (obj.id !== state.selected || !state.bodySel?.length) return [];
      const printed = printedBodies(obj);
      const picked = selectedBodies(obj).filter((i) => printed.includes(i));
      return picked.length && picked.length < printed.length ? picked : [];
    }
    // a split-off part reads only its own bodies on Reload from disk
    function pieceSource(src, indexes) {
      if (src?.kind === 'step') return { ...src, pick: src.pick ? indexes.map((i) => src.pick[i]) : indexes };
      if (src?.kind === 'meshes') {
        const list = indexes.map((i) => src.list[i]).filter(Boolean);
        return list.length === 1 ? { kind: 'mesh', ...list[0] } : list.length ? { kind: 'meshes', list } : null;
      }
      return null;
    }
    // "Bracket", "Bracket 2", …: the next names not taken on the plate (the part being split gives its name up)
    const numberedFor = (obj) => (taken) => {
      const stem = obj.name.replace(/\s+\d+$/, '') || obj.name;
      const used = new Set([...state.objects.filter((o) => o.id !== obj.id).map((o) => o.name), ...taken]);
      let n = 1;
      return () => {
        let name = stem;
        while (used.has(name)) name = `${stem} ${++n}`;
        used.add(name);
        return name;
      };
    };
    function splitObject(obj, groups) {
      const pieces = splitPart(obj, groups, { numbered: numberedFor(obj) });
      if (pieces.length < 2) return;
      const objs = pieces.map(({ part, indexes }) => fromFile(part, pieceSource(obj.source, indexes)));
      state.objects = state.objects.filter((o) => o.id !== obj.id);
      state.bodySel = null;
      state.selected = null;
      addObjects(objs, { at: { x: obj.x, y: obj.y } });
      toast(`${obj.name} is ${objs.length} separate parts now.`, { iconName: 'cube' });
    }

    // ---- copy and paste --------------------------------------------------------------------------------
    // Ctrl+C keeps the selected part as it is now; Ctrl+V puts a copy on the plate, where the pointer is
    // when it's over the plate, else beside where it was. Files copied in Explorer (STL, STEP, 3MF, OBJ)
    // paste the way they'd drop. Copying a part replaces what's on the clipboard, so whatever was copied
    // last (a part here, or files in Explorer) is what pastes.
    let copied = null;
    let pointer = null; // the bed point under the pointer, while it's over the plate
    function copyPart(obj) {
      copied = { ...duplicate(obj), x: obj.x, y: obj.y };
      navigator.clipboard?.writeText(`jET Hangar part: ${obj.name}`).catch(() => {});
      play('click-soft');
      toast(`Copied ${obj.name}. Ctrl+V puts a copy on the plate.`, { iconName: 'copy', timeout: 2500 });
    }
    function pastePart(at = null) {
      if (!copied) return;
      const obj = duplicate(copied);
      remapFilaments(obj, (f) => (f < state.slots.length ? f : 0)); // its spool was taken off the list since
      if (state.mode !== 'prepare') setMode('prepare');
      addObjects([obj], { at: at ?? pointer ?? { x: copied.x, y: copied.y } });
    }
    async function pasteFiles(files) {
      const models = files.filter((f) => MODEL_FILES.includes(extOf(f.name)));
      if (models.length < files.length) {
        play('warning');
        toast(`Only STL, STEP, 3MF and OBJ files go on the plate${models.length ? `: left out ${files.length - models.length}` : ''}.`, { tone: 'warning' });
      }
      if (models.length) await ingest(await readFiles(models), { at: pointer ?? undefined });
    }

    // ---- the right-click menu ------------------------------------------------------------------------
    // at: { clientX, clientY }. On a part: duplicate, clone, fill the plate, reload from disk and the
    // rest; on the empty plate: arrange, open models.
    const pointAnchor = ({ clientX, clientY }) => ({ getBoundingClientRect: () => new DOMRect(clientX, clientY, 0, 0), contains: () => false });
    function openPartMenu(obj, at) {
      let pop = null;
      const item = (ic, label, fn, { cls = '', disabled = false, title = '', sub = '' } = {}) => h('button', {
        class: `pmenu-item ${cls}`, type: 'button', disabled, title,
        onclick: () => { pop.close(); fn(); },
      }, icon(ic), h('span', { class: 'pmenu-label' }, label, sub && h('small', {}, sub)));
      const count = h('input', {
        class: 'input', type: 'number', min: '1', max: '100', value: '4', 'aria-label': 'How many copies',
        onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); clone(); } },
      });
      const clone = () => {
        pop.close();
        addCopies(obj, Math.max(1, Math.min(100, Math.round(Number(count.value) || 1))));
      };
      const file = sourceFile(obj.source);
      // a part made of several bodies: split it into separate parts (each body, each group, or the bodies picked)
      const split = splitChoices(obj);
      const picked = pickedToSplit(obj);
      const splitItems = split ? [
        h('div', { class: 'pmenu-sep' }),
        picked.length ? item('cube', picked.length === 1 ? 'Split off the picked body' : `Split off the ${picked.length} picked bodies`, () => splitObject(obj, [picked]), {
          title: 'They become a part of their own, beside this one', sub: picked.map((i) => partsOf(obj)[i].name).join(', '),
        }) : null,
        item('cube', 'Split into separate parts', () => splitObject(obj, split.each), { title: 'Every body becomes its own part, laid out on the plate', sub: `one per body (${split.each.length})` }),
        split.groups ? item('cube', 'Split by color or name', () => splitObject(obj, split.groups), {
          title: 'The main body on its own, and the rest grouped the way On the plate shows them', sub: `${split.groups.length} parts: ${split.groups.map((g) => (g.length > 1 ? bodyGroups(obj).find((x) => x.indexes.includes(g[0]))?.name : partsOf(obj)[g[0]].name)).join(', ')}`,
        }) : null,
      ] : [];
      const menu = h('div', { class: 'pmenu part-menu' },
        h('div', { class: 'pmenu-title', title: obj.name }, obj.name),
        item('copy', 'Copy', () => copyPart(obj), { sub: 'Ctrl+C, then Ctrl+V to paste' }),
        item('copy', 'Duplicate', () => addObjects([duplicate(obj)], { at: { x: obj.x, y: obj.y } })),
        h('div', { class: 'pmenu-item pmenu-clone', title: 'Copies of this part, then the plate arranged' },
          icon('copy'), h('span', { class: 'pmenu-label' }, 'Clone'), count,
          h('button', { class: 'btn btn-sm', type: 'button', onclick: clone }, 'Add')),
        item('grid', 'Fill the plate', () => addCopies(obj, 0, { fill: true }), { title: 'As many copies as fit, arranged' }),
        item('rotate', 'Reload from disk', () => reloadFromDisk(obj), {
          disabled: !obj.source,
          title: obj.source ? `Read ${file} again (after it was saved over), every copy of it too` : 'It wasn’t opened from a file on this PC',
          sub: obj.source ? file.split(/[\\/]/).pop() : 'not from a file',
        }),
        ...splitItems,
        h('div', { class: 'pmenu-sep' }),
        ...moveItems(obj, item),
        item('droplet', 'Move to the resin slicer…', () => pickForResin(state.allSelected ? state.objects : [obj]), {
          title: 'Changed your mind? Take this part (or more) off the FDM plate and put it in the resin slicer',
        }),
        h('div', { class: 'pmenu-sep' }),
        item('sparkle', 'Auto orient', () => orientObjects([state.objects.find((o) => o.id === obj.id) ?? obj])),
        item('layers', 'Lay on face', () => setFacePick(true)),
        item('trash', 'Remove', () => removeObject(obj.id), { cls: 'danger' }));
      pop = openPopover(pointAnchor(at), menu, { width: 250 });
      return pop;
    }
    function openPlateMenu(at) {
      let pop = null;
      const item = (ic, label, fn, disabled = false, cls = '') => h('button', { class: `pmenu-item${cls ? ` ${cls}` : ''}`, type: 'button', disabled, onclick: () => { pop.close(); fn(); } }, icon(ic), h('span', { class: 'pmenu-label' }, label));
      const here = view?.bedAt(at.clientX, at.clientY) ?? null;
      pop = openPopover(pointAnchor(at), h('div', { class: 'pmenu part-menu' },
        item('copy', copied ? `Paste ${copied.name}` : 'Paste', () => pastePart(here), !copied),
        item('grid', 'Auto arrange', () => arrangeAll(), !state.objects.length),
        item('file', 'Open models…', () => openModels()),
        h('div', { class: 'pmenu-sep' }),
        item('trash', 'Clear plate', () => clearPlate(), !state.objects.length, 'danger')), { width: 220 });
      return pop;
    }
    function contextMenu(id, at) {
      if (state.mode !== 'prepare') return null;
      const obj = state.objects.find((o) => o.id === id);
      if (!obj) return openPlateMenu(at);
      if (state.selected !== id) select(id);
      return openPartMenu(obj, at);
    }

    // "Bracket_Solid1", "Bracket_jET Logo Navy" → "Bracket"
    function commonName(names) {
      let p = names[0] ?? 'Part';
      for (const n of names) while (p && !n.startsWith(p)) p = p.slice(0, -1);
      p = p.replace(/[\s_\-.(]+$/, '');
      return p.length >= 3 ? p : names[0];
    }

    // ---- result -------------------------------------------------------------------------------------
    function renderResult() {
      const job = state.job;
      if (!job) {
        card(resultCard, 'Result', 'clock', h('p', { class: 'faint', style: { fontSize: '13px' } }, 'Slice the plate to see the print time and layers.'));
        return;
      }
      const used = (job.info?.filaments ?? []).filter((f) => f.usedG > 0);
      // the slice's own filament list (only what the plate used, in its order), not every slot
      const sliced = job.slots ?? state.slots;
      card(resultCard, 'Result', 'clock',
        state.stale && h('div', { class: 'chip chip-sec', style: { justifySelf: 'start' } }, icon('alert'), 'Plate changed — slice again'),
        h('div', { class: 'result-top' },
          job.thumbnail && partPic(job.thumbnail, 'result-thumb'),
          h('div', {}, h('div', { class: 'result-time' }, duration(job.seconds)), h('div', { class: 'faint' }, `${(job.info?.grams ?? 0).toFixed(1)} g${job.changes ? ` · ${plural(job.changes, 'filament change')}` : ''}${job.nozzleSwitches ? ` · ${plural(job.nozzleSwitches, 'nozzle switch', 'nozzle switches')}` : ''}`))),
        h('div', { class: 'result-fils' }, used.map((f) => h('div', { class: 'result-fil' },
          h('span', { class: 'swatch', style: { background: f.color || sliced[f.id - 1]?.color } }),
          h('span', {}, slotName(sliced[f.id - 1] ?? {}, teamById()) || f.type,
            sliced[f.id - 1]?.tray && h('span', { class: 'faint' }, ` · ${trayLabel(sliced[f.id - 1].tray)}`),
            // H2D: the nozzle it was sliced for (the G-code's own map)
            nozzles() > 1 && h('span', { class: 'faint' }, ` · ${Number(job.filamentMap?.[f.id - 1] ?? sliced[f.id - 1]?.nozzle) === 2 ? 'right' : 'left'} nozzle`),
            state.quick.supportSlot !== null && sliced[f.id - 1] === state.slots[state.quick.supportSlot] && h('span', { class: 'faint' }, ' · supports')),
          h('b', {}, `${f.usedG.toFixed(1)} g`)))),
        resultWarnings(job).map((w) => h('div', { class: `notice ${w.advice ? '' : 'warn '}result-warn` }, icon(w.advice ? 'info' : 'alert'), h('div', { class: 'notice-body' }, h('p', {}, w.text)))),
        // a calibration plate: once it's printed, the best tier, tile, block or sheet of each test is picked
        // (and saved to the filament)
        state.calibration && calibrationWaiting() && h('div', { class: 'notice result-warn calib-note' }, icon('activity'), h('div', { class: 'notice-body' },
          h('p', {}, h('b', {}, `${kindOf(state.calibration.kind)?.name ?? 'Test'} for ${state.calibration.filamentName}`),
            `: print it, then enter the results (the best ${state.calibration.kind === 'all' ? 'piece of each test' : TESTS[state.calibration.kind]?.piece ?? 'piece'}) and they’re saved to the filament for the whole team.`),
          h('button', { class: 'btn btn-sm', type: 'button', onclick: () => openCalibrate(state.calibration.filamentId, { tab: 'results' }) }, icon('activity'), 'Enter the results'))),
        job.nonplanar && nonplanarReport(job.nonplanar),
        // the pauses written into this plate
        (job.pauses ?? []).length > 0 && h('div', { class: 'notice result-warn pause-list' }, icon('clock'), h('div', { class: 'notice-body' },
          h('p', {}, h('b', {}, `The printer pauses ${plural(job.pauses.length, 'time')}`), ': resume on the printer, or Resume in Printers.'),
          h('ul', {}, job.pauses.map((p) => h('li', {}, `Before layer ${p.layer} (${p.z.toFixed(2)} mm)${timeIn(layerAt(p.z)) ? `, ${timeIn(layerAt(p.z))}` : ''}${p.drop ? `, the bed down to ${Math.round(p.to)} mm` : ''}${pauseAt(p.z)?.hardware?.length ? `: put in ${hwList(pauseAt(p.z).hardware)}` : ''}`,
            h('button', { class: 'icon-btn sm', type: 'button', title: 'Take this pause out', onclick: () => setPause(p.z, null) }, icon('x'))))))),
        h('div', { class: 'result-actions' },
          sendBtn = h('button', { class: 'btn btn-primary', type: 'button', 'data-send': 'printer', disabled: state.stale, onclick: async () => { await pausing; if (updateSendLock()) return; openSendDialog(ctx, { job, slots: sliced, teamById: teamById(), machineModel: machine().model, statuses: state.statuses, printerId: state.printerId, onSent: () => sendOff('printers') }); } }, icon('send'), 'Send to printer'),
          queueBtn = h('button', { class: 'btn', type: 'button', 'data-send': 'queue', disabled: state.stale, title: 'Line it up for a printer that’s busy', onclick: async () => { await pausing; if ((await addToQueue(ctx, { job, slots: sliced, machineModel: machine().model, printerId: state.printerId, name: state.objects[0]?.name ?? job.name })) === 'added') sendOff(ctx.shop?.ok() ? 'queue' : 'printers'); } }, icon('list'), 'Add to queue'),
          state.buildPlates.length > 1 && h('button', { class: 'btn', type: 'button', title: 'Every plate of this job onto one printer’s queue, one after another', onclick: async () => { await pausing; queueAllPlates(); } }, icon('list'), `Queue all ${state.buildPlates.length} plates`),
          h('button', { class: 'btn', type: 'button', onclick: async () => { await pausing; saveJob(); } }, icon('download'), 'Save .gcode.3mf'),
          // the plate's project in OrcaSlicer's own window (ezFDM 0.3: jobs.open; not PancakeSlicer, not a queued plate)
          job.engineJob && job.engine !== 'pancakeslicer' && (state.engine?.ezfdm?.features ?? []).includes('jobs.open') && h('button', { class: 'btn btn-ghost', type: 'button', title: 'For anything Hangar doesn’t have a control for yet', onclick: () => api.slicer.openInSlicer(job.id).catch((err) => toast(err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), { tone: 'error' })) }, icon('external'), 'Open in OrcaSlicer')),
        sendHint = h('p', { class: 'send-hint', hidden: true }));
      updateSendLock();
    }

    // The chosen printer is busy with a job: no direct send (main.js refuses it too), the queue is
    // the way, so Add to queue is the coloured button. Live: the printer hub calls it on each status.
    // Gives the reason when Send is off.
    // var: renderResult can run before these lines do (no temporal dead zone, no reset to null)
    // eslint-disable-next-line no-var
    var sendBtn, queueBtn, sendHint;
    function updateSendLock() {
      if (!sendBtn?.isConnected) return null;
      const p = teamPrinters().find((x) => x.id === state.printerId);
      const why = p ? sendBlocked(state.statuses.get(p.id), p.name) : null;
      sendBtn.disabled = Boolean(state.stale || why);
      sendBtn.classList.toggle('btn-primary', !why);
      sendBtn.title = why ? `${why}.` : '';
      queueBtn.classList.toggle('btn-primary', Boolean(why));
      sendHint.hidden = !why;
      sendHint.textContent = why ? `${why}.` : '';
      return why;
    }

    // PancakeSlicer's report: how much of the print is curved, and what the print-head check found or left out
    function nonplanarReport(np) {
      const c = np.clearance ?? {};
      const curved = Number(np.nonplanarSeconds) || 0;
      const hits = Number(c.hitCount) || 0;
      return h('div', { class: `notice ${hits ? 'warn' : ''} result-warn` }, icon(hits ? 'alert' : 'layers'), h('div', { class: 'notice-body' },
        h('p', {}, curved ? `${duration(curved)} of curved moves${np.topPatches ? ` · ${plural(np.topPatches, 'curved top')}` : ''}.` : 'No curved layers came out: this plate printed flat.'),
        h('p', {}, c.checked ? (hits ? `The head check found ${plural(hits, 'possible collision')}${np.collisionCheck === 'warn' ? ' (sliced anyway: Head check is on Warn)' : ''}.` : 'The head check found no collisions.') : 'The head wasn’t checked.'),
        (c.notChecked ?? []).length ? h('details', {}, h('summary', {}, 'What the head check leaves out'), h('ul', {}, c.notChecked.map((t) => h('li', {}, t)))) : null));
    }

    // Sent (or queued): the view backs off to the whole plate, the plate itself is lifted off the stage,
    // folded into a paper plane and thrown to the Printers (or Queue) tab (slicer/plate-fold.js); then a
    // new plate with the same parts blows in on the wind.
    let sending = false;
    async function sendOff(where = 'printers') {
      const target = tabs.querySelector(`[data-tab="${where}"]`) ?? tabs.querySelector('[data-tab="printers"]');
      const level = motionLevel();
      if (!view?.grab || level === 0 || sending || stageWrap.offsetParent === null) {
        foldPlateTo(null, target);
        return;
      }
      sending = true;
      try {
        // nothing picked (no highlight on the picture), the whole plate in view
        if (state.selected !== null) select(null);
        await view.animateHome(level >= 2 ? 480 : 300);
        const grab = view.grab();
        // only this plate lifts off: the job's other plates stay where they are
        const lifted = await foldPlateTo(stageWrap, target, { grab, color: 'var(--c-print)', onLift: () => view.setPlateHidden(state.plateNo, true) });
        if (lifted) {
          await new Promise((r) => setTimeout(r, 300)); // the plane on its way, then the wind
          gustAcross(stageWrap);
          await view.blowIn({ gentle: level < 2 });
        }
      } finally {
        view.setPlateHidden(null);
        sending = false;
      }
    }

    // Queue all plates: every plate folds into its own paper plane, and they all fly off together.
    async function sendOffAll(where = 'printers') {
      if (state.buildPlates.length < 2) return sendOff(where);
      const target = tabs.querySelector(`[data-tab="${where}"]`) ?? tabs.querySelector('[data-tab="printers"]');
      const level = motionLevel();
      if (!view?.grab || level === 0 || sending || stageWrap.offsetParent === null) {
        foldPlateTo(null, target);
        return;
      }
      sending = true;
      const back = state.plateNo;
      try {
        if (state.selected !== null) select(null);
        await view.animateHome(level >= 2 ? 480 : 300, { all: true });
        // each plate's picture, taken with it as the plate being worked on (the camera moves with it,
        // so every sheet starts exactly where its plate is drawn), then back to the one that was
        const grabs = [];
        for (let i = 0; i < state.buildPlates.length; i++) {
          showPlate(i, { quiet: true });
          grabs.push([i, view.grab()]);
        }
        showPlate(back, { quiet: true });
        const flights = grabs.map(([i, grab], k) => foldPlateTo(stageWrap, target, { grab, color: 'var(--c-print)', slot: { k, n: grabs.length }, onLift: () => view.setPlateHidden(i, true) }));
        const lifted = (await Promise.all(flights)).some(Boolean);
        if (lifted) {
          await new Promise((r) => setTimeout(r, 300)); // the planes on their way, then the wind
          gustAcross(stageWrap);
          view.setPlateHidden(null);
          await view.blowIn({ gentle: level < 2 });
        }
      } finally {
        view.setPlateHidden(null);
        sending = false;
      }
    }

    async function saveJob() {
      const file = await api.slicer.save(state.job.id, state.objects[0]?.name ?? 'plate');
      if (file) {
        play('save');
        toast('Saved.', { tone: 'success' });
      }
    }

    function renderSliceButton() {
      const bad = problems();
      const disabled = state.slicing || !state.objects.length || !state.engine?.found || bad.size > 0;
      // not disabled while slicing, or its Stop button couldn't be clicked (doSlice ignores the button then)
      sliceBtn.disabled = disabled && !state.slicing;
      sliceBtn.classList.toggle('busy', state.slicing);
      sliceBtn.replaceChildren(icon('layers'), state.slicing ? `Slicing… ${state.progress ? `${state.progress}%` : ''}` : bad.size ? 'Fix the red objects to slice' : state.job && !state.stale ? 'Slice again' : 'Slice plate');
      renderPlates();
      if (state.slicing) {
        sliceBtn.append(h('span', {
          class: 'slice-stop',
          role: 'button',
          title: 'Stop slicing',
          'aria-label': 'Stop slicing',
          onclick: (e) => {
            e.stopPropagation();
            state.stopReason = 'button';
            state.sliceAll = false;
            api.slicer.cancel();
          },
        }, icon('x')));
      }
    }

    // The chosen printer's nozzles (size and flow per side, slicer order): what it reports now, else
    // the last it reported on this PC (it's off, or not read yet). live: from the printer just now.
    function printerNozzles() {
      if (!state.printerId) return { list: [], live: false };
      const now = installedNozzles(state.statuses.get(state.printerId), nozzles());
      if (knowsNozzles(now)) {
        rememberNozzles(state.printerId, now);
        return { list: now, live: true };
      }
      const known = knownNozzles(state.printerId);
      return { list: known.length === nozzles() ? known : [], live: false };
    }

    async function doSlice() {
      if (state.slicing) return; // the button stays clickable for its Stop button
      const m = machine();
      if (!m || !state.objects.length) return;
      // each spool on the nozzle its AMS feeds, as the printer says right now
      if (checkTrays()) changed();
      if (problems().size) {
        play('warning');
        // a part too wide for where its nozzles reach (with its brim): moving it won't help, so say what will
        const tooWide = cantFit();
        toast(tooWide ?? 'A part is red: it’s off the plate, under the prime tower, too close to another part, or a nozzle its filaments use can’t reach it (or its brim). Move it (or Auto arrange) and slice again.', { tone: 'warning', timeout: tooWide ? 14000 : 8000 });
        return;
      }
      // sliced for the nozzles that are on the printer, or the printer stops and asks about it
      const fitted = printerNozzles();
      const printerName = teamPrinters().find((p) => p.id === state.printerId)?.name;
      const wrongSize = fitted.live ? sizeProblem(fitted.list, m.nozzle, printerName) : '';
      if (wrongSize) {
        play('warning');
        toast(`${wrongSize} ${sizeFix(m.nozzle, printerName)}`, { tone: 'warning', timeout: 16000 });
        return;
      }
      state.slicing = true;
      state.progress = 0;
      renderSliceButton();
      const tb = teamById();
      // support material for the contact layers: a filament of its own, even though no body uses it
      const supportSlot = state.quick.supports !== 'off' && state.slots[state.quick.supportSlot] ? state.quick.supportSlot : null;
      const plateSlots = [...new Set([...state.objects.flatMap((o) => filamentsOf(o)), ...(supportSlot !== null ? [supportSlot] : [])])].sort((a, b) => a - b);
      // two spools of the same filament in the same color print as one (mergeSameFilaments): from the
      // spool with the most left, not swapping between them on every layer
      const asOne = mergeSameFilaments(plateSlots, state.slots, spoolLeft);
      const used = [...new Set(plateSlots.map((i) => asOne.get(i)))].sort((a, b) => a - b);
      const merged = plateSlots.filter((i) => asOne.get(i) !== i);
      if (merged.length) {
        const keep = state.slots[asOne.get(merged[0])];
        const where = (s) => (s.tray ? trayLabel(s.tray) : 'not loaded');
        toast(`${slotName(keep, tb)} was on the plate from ${merged.length + 1} spools of the same color (${[keep, ...merged.map((i) => state.slots[i])].map(where).join(', ')}): it prints from ${where(keep)} only, so it doesn’t swap spools on every layer.`, { tone: 'info', timeout: 9000 });
      }
      // only send the filaments the plate uses, in order
      const remap = new Map(plateSlots.map((slot) => [slot, used.indexOf(asOne.get(slot))]));
      const slots = used.map((i) => state.slots[i]);
      // the print settings from the wall and first-layer tests of the filament most parts print in
      // (slicer/calibration.js printOverrides; a calibration piece's own settings still win for it)
      const perSlot = new Map();
      for (const o of state.objects) perSlot.set(o.filament, (perSlot.get(o.filament) ?? 0) + 1);
      const mainSlot = [...perSlot].sort((a, b) => b[1] - a[1])[0]?.[0];
      const mainTeam = state.slots[mainSlot]?.team ? tb.get(state.slots[mainSlot].team) : null;
      // the prime tower where it stands on the plate (its front-left corner)
      const towerAt = used.length > 1 ? tower() : null;
      const job = {
        name: state.objects.length === 1 ? state.objects[0].name : `${state.objects[0].name} + ${state.objects.length - 1}`,
        machine: m.name,
        process: state.process,
        bedType: state.bedType,
        // one support-contact fan speed for every filament (OrcaSlicer writes a broken fan command otherwise)
        filaments: evenInterfaceFan(slots.map((s) => engineFilament(s, tb))),
        filamentMap: m.extruders > 1 ? slots.map((s) => s.nozzle ?? 1) : undefined,
        overrides: {
          ...overrides(),
          // each nozzle's flow (Standard / High Flow …), as the printer has them
          ...nozzleOverrides(fitted.list, m.extruders ?? 1),
          ...(mainTeam ? printOverrides(mainTeam) : {}),
          // with the support settings the support material brings (Team Filaments → it → Support)
          ...(supportSlot !== null ? supportMaterialOverrides(remap.get(supportSlot) + 1, supportSettingsOf(tb.get(state.slots[supportSlot].team))) : {}),
          // what was set for this plate in All settings: last, so it wins
          ...sliceOverrides(state.custom),
          ...(towerAt ? { wipe_tower_x: [String(towerAt.x)], wipe_tower_y: [String(towerAt.y)] } : {}),
        },
        // a part made of several bodies goes as one object with a part per body, each on its filament
        // a part with settings of its own (a calibration tile's flow ratio) takes them along
        objects: state.objects.map((o) => (o.parts?.length
          ? { name: o.name, filament: remap.get(o.filament) + 1, ...(o.settings ? { settings: o.settings } : {}), parts: bakedParts(o).filter((p) => !p.off).map((p) => (p.hardware
            ? { name: p.name, positions: p.positions, filament: 1, hardware: true } // not printed (project3mf.js)
            : { name: p.name, positions: p.positions, filament: remap.get(p.filament) + 1 })) }
          : { name: o.name, positions: baked(o), filament: remap.get(o.filament) + 1, ...(o.settings ? { settings: o.settings } : {}) })),
        // a calibration temperature tower: each tier's temperature, written by height after slicing
        ...(state.calibration?.layerTemps && state.objects.some((o) => o.tower) ? { layerTemps: state.calibration.layerTemps } : {}),
        ...(viaEzfdm() ? { engine: state.slicerEngine, nonplanar: state.slicerEngine === 'pancakeslicer' ? state.nonplanar : undefined } : {}),
      };
      if (job.engine === 'pancakeslicer' && hardwareOf(state.objects).length) {
        state.slicing = false;
        renderSliceButton();
        toast('Non-planar slicing can’t keep support out of inserted hardware or leave its space empty: slice this plate with OrcaSlicer.', { tone: 'warning', timeout: 8000 });
        return;
      }
      if (job.engine === 'pancakeslicer' && job.filaments.length > 1) {
        state.slicing = false;
        renderSliceButton();
        toast('Non-planar slicing takes one filament per plate: set every part and body to the same filament, with no support material.', { tone: 'warning', timeout: 8000 });
        return;
      }
      try {
        state.stopReason = null;
        state.sliceRunning = true; // markStale stops it if the plate changes meanwhile
        let result;
        try {
          result = await api.slicer.slice(job);
        } finally {
          state.sliceRunning = false;
        }
        result.slotIndex = used;
        // partName: what Send and Add to queue name the file, to start with (slicer/file-name.js)
        state.job = { ...result, slots, teamStamp: teamStamp(slots), partName: state.objects[0]?.name ?? '' };
        // H2D: the slicer should have put each filament on the nozzle its spool feeds
        const off = job.filamentMap && Array.isArray(result.filamentMap) ? job.filamentMap.findIndex((n, i) => result.filamentMap[i] !== undefined && Number(result.filamentMap[i]) !== Number(n)) : -1;
        if (off >= 0) toast(`The slicer put filament ${off + 1} on the ${Number(result.filamentMap[off]) === 2 ? 'right' : 'left'} nozzle, not the ${Number(job.filamentMap[off]) === 2 ? 'right' : 'left'} one asked for. The Send dialog will only offer trays on the nozzle it was sliced for.`, { tone: 'warning', timeout: 10000 });
        // and for the nozzles that are on: the plate says what it was sliced for
        const unlike = plateMismatch(result.info?.nozzleSetup, fitted.list);
        if (unlike.length) toast(`This plate doesn’t match the printer’s nozzles (${unlike.join('; ')}). The printer will ask about it before it prints.`, { tone: 'warning', timeout: 12000 });
        state.sliceSlots = slots;
        // changed just as the slice finished (too late to stop it): it's for the plate as it was
        state.stale = state.stopReason === 'changed';
        state.sharedAt = sharedStamp(); // the shared settings it was sliced with (other plates compare)
        play('success');
        flyPlane(sliceBtn, { color: 'var(--c-print)' });
        await loadPreview();
        // inserted hardware: a pause before the layer that closes over each piece (made afresh each slice)
        const hwPauses = hardwarePauses(hardwareOf(state.objects), state.preview.layers);
        if (state.pauses.length || hwPauses.length) {
          const zs = state.preview.layers.filter((L) => !L.startGcode).map((L) => L.z);
          state.pauses = state.pauses.filter((p) => !p.hardware && zs.some((z) => Math.abs(z - p.z) < 0.0015));
          for (const hp of hwPauses) {
            const same = pauseAt(hp.z);
            if (same) same.hardware = hp.hardware;
            else state.pauses.push({ z: hp.z, drop: state.pauseDrop !== false, hardware: hp.hardware });
          }
          state.pauses.sort((a, b) => a.z - b.z);
          await writePauses();
        }
        setMode('preview');
        // the pauses are in this slice too: say so, so nobody walks away from it
        const paused = state.job.pauses ?? [];
        if (paused.length) {
          const t = timeIn(layerAt(paused[0].z));
          const when = paused.length === 1 ? `before layer ${paused[0].layer}${t ? ` (${t})` : ''}` : `${paused.length} times (first before layer ${paused[0].layer}${t ? `, ${t}` : ''})`;
          const hw = state.pauses.flatMap((p) => p.hardware ?? []);
          toast(`This print pauses ${when}${paused.some((p) => p.drop) ? ', with the bed down' : ''}. Be at the printer to put ${hw.length ? hwList(hw) : 'the parts'} in, then resume it.`, { tone: 'warning', iconName: 'clock', timeout: 10000 });
        }
      } catch (err) {
        const why = err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
        if (why === 'Slicing stopped.') {
          toast(state.stopReason === 'changed' ? 'Slicing stopped: the plate changed. Slice again when it’s ready.' : 'Slicing stopped.', { tone: 'info' });
          return;
        }
        play('error');
        markTooClose(why); // parts too close together: red on the plate
        toast(`Slicing failed: ${why}`, { tone: 'error', timeout: conflictNames(why).length ? 14000 : 10000 });
      } finally {
        state.slicing = false;
        renderSliceButton();
        renderResult();
      }
    }

    async function loadPreview() {
      state.preview = await api.slicer.preview(state.job.id);
      state.layer = Math.max(0, state.preview.layers.length - 1);
      view?.setPreview(state.preview, { colors: state.job.slots.map((s) => s.color), by: state.colorBy });
      renderLayerBox();
    }

    // ---- stage --------------------------------------------------------------------------------------
    function setMode(mode) {
      state.mode = mode;
      if (mode !== 'prepare' && state.facePick) {
        state.facePick = false;
        view?.setFacePick(false);
      }
      view?.setMode(mode);
      renderStageTools();
      renderObjects();
      renderLayerBox();
    }

    function renderStageTools() {
      const canPreview = Boolean(state.preview);
      fill(stageTools,
        h('button', { class: 'btn btn-sm', type: 'button', onclick: () => openModels() }, icon('file'), 'Open…'),
        h('div', { class: 'seg project-seg', role: 'group', 'aria-label': 'Project' },
          h('button', { type: 'button', title: state.projectFile ? `Save to “${state.projectName}” (Shift-click: save as a new project)` : 'Save every plate, its parts and the settings as a project', disabled: !jobHasParts(), onclick: (e) => saveProject({ as: e.shiftKey }) }, icon('download'), 'Save project'),
          h('button', { type: 'button', title: 'Open a 3D Print project you saved', onclick: () => openProject() }, icon('folder'), 'Open project')),
        // Prepare / Preview first, so it stays put when the tools after it change with the mode
        h('div', { class: 'seg' },
          h('button', { type: 'button', class: state.mode === 'prepare' ? 'on' : '', onclick: () => setMode('prepare') }, 'Prepare'),
          h('button', { type: 'button', class: state.mode === 'preview' ? 'on' : '', disabled: !canPreview, title: canPreview ? '' : 'Slice first', onclick: () => setMode('preview') }, 'Preview')),
        // orient first, then arrange: the way round they're done
        state.mode === 'prepare' && h('button', {
          class: 'btn btn-sm',
          type: 'button',
          disabled: !state.objects.length,
          title: state.allSelected ? `Lay all ${state.objects.length} parts the way each sits flattest with the least overhang (O)`
            : state.selected ? 'Lay the selected part the way it sits flattest with the least overhang (O). Ctrl+A selects every part.'
              : 'Lay every part the way it sits flattest with the least overhang (O)',
          onclick: () => orientObjects(orientTargets()),
        }, icon('sparkle'), 'Auto orient'),
        state.mode === 'prepare' && h('button', { class: 'btn btn-sm', type: 'button', disabled: !state.objects.length, title: 'Pack everything on the plate and center it (A)', onclick: () => arrangeAll() }, icon('grid'), 'Auto arrange'),
        state.mode === 'preview' && h('div', { class: 'seg' },
          h('button', { type: 'button', class: state.colorBy === 'feature' ? 'on' : '', onclick: () => { state.colorBy = 'feature'; view.recolorPreview('feature'); renderStageTools(); renderLegend(); } }, 'By feature'),
          h('button', { type: 'button', class: state.colorBy === 'filament' ? 'on' : '', onclick: () => { state.colorBy = 'filament'; view.recolorPreview('filament'); renderStageTools(); renderLegend(); } }, 'By filament')),
        h('button', { class: 'icon-btn', type: 'button', title: 'Reset the view', onclick: () => view?.homeView() }, icon('maximize')));
      // the big "Drop STL or STEP files here" only for a job with no parts yet: an empty extra plate doesn't need it
      // (switching to one says so in a toast)
      dropHint.hidden = state.objects.length > 0 || (state.buildPlates ?? []).some((pl, i) => (i === state.plateNo ? state : pl)?.objects?.length > 0);
      renderLegend();
    }

    // In feature colors, each line type is a button: click to hide or show it (hide the outer
    // walls to look at the infill, for example).
    function renderLegend() {
      legend.hidden = state.mode !== 'preview' || !state.preview;
      if (legend.hidden) return;
      if (state.colorBy === 'filament') {
        legend.replaceChildren(...(state.job?.slots ?? []).map((s, i) => h('span', {}, h('i', { style: { background: s.color } }), `${i + 1}. ${slotName(s, teamById())}`)));
        return;
      }
      const present = new Set(state.preview.features);
      const toggle = (i) => {
        if (state.hidden.has(i)) state.hidden.delete(i);
        else state.hidden.add(i);
        view?.setHiddenFeatures(state.hidden);
        play('click-soft');
        renderLegend();
      };
      legend.replaceChildren(...[
        ...FEATURE_NAMES.map((n, i) => present.has(i) && h('button', {
          type: 'button',
          class: `legend-item${state.hidden.has(i) ? ' off' : ''}`,
          title: state.hidden.has(i) ? `Show ${n.toLowerCase()}` : `Hide ${n.toLowerCase()}`,
          'aria-pressed': String(!state.hidden.has(i)),
          onclick: () => toggle(i),
        }, h('i', { style: { background: FEATURE_COLORS[i] } }), n)),
        state.hidden.size > 0 && h('button', { type: 'button', class: 'legend-item all', onclick: () => { state.hidden.clear(); view?.setHiddenFeatures(state.hidden); renderLegend(); } }, 'Show all'),
      ].filter(Boolean));
    }

    // the preview's layers numbered the way the printer does: the start G-code (purge line) drawn
    // before layer 1 isn't a layer (main: gcode3mf.js marks it startGcode)
    const startOffset = () => (state.preview?.layers[0]?.startGcode ? 1 : 0);
    const printedLayer = (i) => i + 1 - startOffset();
    // How far into the print a layer starts (from pressing print: heating and leveling count), from
    // the slicer's own countdown in the G-code (main: gcode3mf.js, to the minute). null: not known.
    function minutesIn(i) {
      const p = state.preview;
      const L = p?.layers[i];
      return Number.isFinite(p?.minutes) && Number.isFinite(L?.left) ? Math.max(0, p.minutes - L.left) : null;
    }
    function layerAt(z) {
      return state.preview?.layers.findIndex((L) => !L.startGcode && Math.abs(L.z - z) < 0.0015) ?? -1;
    }
    // "1 h 12 min in"; '' when not known
    function timeIn(i) {
      const m = i >= 0 ? minutesIn(i) : null;
      return m === null ? '' : m < 1 ? 'right at the start' : `${hm(m)} in`;
    }

    function renderLayerBox() {
      layerBox.hidden = state.mode !== 'preview' || !state.preview?.layers.length;
      if (layerBox.hidden) return;
      const layers = state.preview.layers;
      const label = h('div', { class: 'layer-label' });
      const show = () => {
        const L = layers[state.layer];
        const t = timeIn(state.layer);
        label.textContent = L.startGcode ? 'Start: the purge line' : `Layer ${printedLayer(state.layer)} / ${layers.length - startOffset()} · ${L.z.toFixed(2)} mm${t ? ` · ${t}` : ''}`;
        view?.showLayer(state.layer);
      };
      const pauseBox = h('div', { class: 'layer-pause' });
      const range = h('input', { type: 'range', class: 'layer-range', min: '0', max: String(layers.length - 1), value: String(state.layer), 'aria-label': 'Layer',
        oninput: (e) => { state.layer = Number(e.target.value); show(); renderPauseControls(pauseBox); } });
      // a mark on the slider at each pause
      const last = Math.max(1, layers.length - 1);
      const marks = state.pauses.map((p) => layers.findIndex((L) => !L.startGcode && Math.abs(L.z - p.z) < 0.0015)).filter((i) => i > 0)
        .map((i) => h('i', { class: `pause-mark${pauseAt(layers[i].z)?.hardware ? ' hw' : ''}`, title: `Pause before layer ${printedLayer(i)}${timeIn(i) ? `, ${timeIn(i)}` : ''}${pauseAt(layers[i].z)?.hardware ? `: put in ${hwList(pauseAt(layers[i].z).hardware)}` : ''}`, style: { bottom: `calc(8px + ${(i / last) * 100}% - ${(i / last) * 16}px)` } }));
      const track = h('div', { class: 'layer-track' }, range, marks);
      // just this layer, or everything up to it
      const only = h('button', {
        type: 'button',
        class: `btn btn-sm layer-only${state.onlyLayer ? ' on' : ''}`,
        title: state.onlyLayer ? 'Show everything up to this layer' : 'Show only this layer',
        'aria-pressed': String(state.onlyLayer),
        onclick: () => {
          state.onlyLayer = !state.onlyLayer;
          view?.setOnlyLayer(state.onlyLayer);
          play('click-soft');
          renderLayerBox();
        },
      }, state.onlyLayer ? 'This layer' : 'All layers');
      // too big to draw whole: the layers above the last one drawn are left out (the slice itself is whole)
      const top = layers.at(-1)?.z;
      const cut = state.preview.truncated && Number.isFinite(top)
        ? h('div', { class: 'layer-cut', title: 'The sliced plate is whole; only the preview stops here.' }, icon('info'), `Preview stops at ${top.toFixed(1)} mm: too much to draw`)
        : null;
      layerBox.replaceChildren(...[track, label, cut, pauseBox, only].filter(Boolean));
      show();
      renderPauseControls(pauseBox);
    }

    // ---- pauses: stop before a layer to drop in magnets or other parts --------------------------------
    // Written into the sliced plate (main: slicer/pauses.js); the printer waits until it's resumed (on
    // the printer, or Resume in 3D Print › Printers). The bed can go down first, for room: two thirds of
    // the way down the printer's Z, the same each time (or a little below a print that's taller already).
    const dropZ = () => Math.round((bed().height * 2) / 3);
    let pausing = Promise.resolve();
    // (declarations, not consts: the result card can use them before these lines run)
    function pauseAt(z) {
      return state.pauses.find((p) => Math.abs(p.z - z) < 0.0015);
    }
    // what to put in at a hardware pause: "Magnet", "Magnet and Nut", "3 × Magnet"
    function hwList(names) {
      const counts = new Map();
      for (const n of names) counts.set(n, (counts.get(n) ?? 0) + 1);
      const parts = [...counts].map(([n, c]) => (c > 1 ? `${c} × ${n}` : n));
      return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0] ?? '';
    }

    function renderPauseControls(box) {
      const L = state.preview?.layers[state.layer];
      if (!L) return box.replaceChildren();
      const n = printedLayer(state.layer);
      const first = L.startGcode || n <= 1;
      const here = !L.startGcode && pauseAt(L.z);
      const t = timeIn(state.layer);
      const text = here ? `Paused before layer ${n}${t ? ` · ${t}` : ''}${here.hardware?.length ? ` · ${hwList(here.hardware)}` : ''}` : 'Pause here';
      // The same size on every layer: the slider above takes the height that's left, so a row that came
      // and went with the pause moved the slider under the mouse while scrubbing through the layers. The
      // bed-drop row is always there (hidden off a pause), and the button is one line (cut short with …).
      box.replaceChildren(
        h('button', {
          type: 'button',
          class: `btn btn-sm pause-btn${here ? ' on' : ''}`,
          disabled: first && !here,
          title: first ? 'There’s nothing below the first layer to pause for' : here ? `${text}. Click to take the pause out.` : `Stop before layer ${n} prints${t ? ` (${t})` : ''}, until you resume it (to drop in magnets or other parts)`,
          onclick: () => setPause(L.z, here ? null : state.pauseDrop !== false),
        }, icon(here ? 'x' : 'clock'), h('span', { class: 'pause-text' }, text)),
        h('label', { class: `pause-drop${here ? '' : ' unused'}`, title: `While it waits the bed goes down to Z ${dropZ()} mm (two thirds of the way), for room to reach in; it comes back up before printing on` },
          h('input', {
            type: 'checkbox',
            checked: here ? Boolean(here.drop) : state.pauseDrop !== false,
            disabled: !here,
            onchange: (e) => { state.pauseDrop = e.target.checked; setPause(L.z, state.pauseDrop); remember(); },
          }),
          'Drop bed at pause'));
    }

    // drop: true lowers the bed while it waits; null takes the pause out
    function setPause(z, drop) {
      const was = pauseAt(z);
      state.pauses = state.pauses.filter((p) => Math.abs(p.z - z) >= 0.0015);
      if (drop !== null) state.pauses.push({ z, drop, ...(was?.hardware ? { hardware: was.hardware } : {}) });
      state.pauses.sort((a, b) => a.z - b.z);
      play('click-soft');
      writePauses();
      renderLayerBox();
    }

    // the pauses into the sliced plate (sending, queueing and saving wait for it)
    function writePauses() {
      const job = state.job;
      if (!job) return pausing;
      const list = state.pauses.map((p) => ({ z: p.z, drop: p.drop }));
      pausing = pausing.then(() => api.slicer.pauses(job.id, list)).then((r) => {
        job.pauses = r.applied;
        if (r.missing?.length) toast(`No layer at ${r.missing.map((z) => `${z} mm`).join(', ')} in this slice: that pause was left out.`, { tone: 'warning' });
        renderResult();
      }, (err) => {
        play('error');
        toast(`The pause couldn’t be added: ${err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`, { tone: 'error', timeout: 9000 });
      });
      return pausing;
    }

    // ---- sync ----------------------------------------------------------------------------------------
    function syncPlate() {
      if (!view) return;
      const sel = state.objects.find((o) => o.id === state.selected);
      view.setObjects(state.objects, { colors: state.slots.map((s) => s.color), badIds: problems(), activeBodies: sel ? selectedBodies(sel) : null, allSelected: state.allSelected && state.objects.length > 0 });
      view.setTower(towerView()); // red while a part is on it
      syncOtherPlates();
    }

    // every build plate in the one view, side by side (plate-view.js setPlates); redrawn only when
    // something on them changed, not on every step of a drag on this plate
    let platesKey = '';
    function syncOtherPlates() {
      if (!view) return;
      const colors = state.slots.map((x) => x.color);
      const list = state.buildPlates.map((pl, i) => (i === state.plateNo
        ? { index: i, sliced: plateFresh(i) }
        : { index: i, objects: pl?.objects ?? [], colors, sliced: plateFresh(i) }));
      const key = JSON.stringify([state.plateNo, colors, document.documentElement.dataset.theme, list.map((x) => [x.index, x.sliced,
        (x.objects ?? []).map((o) => [o.id, o.x, o.y, o.rotZ, o.scale, o.filament, (o.parts ?? []).map((q) => [q.filament, q.off ?? false])])])]);
      if (key === platesKey) return;
      platesKey = key;
      view.setPlates({ active: state.plateNo, list });
    }

    function markStale() {
      // the plate or its settings changed while the slicer works on the old one: stop it
      if (state.sliceRunning) {
        state.sliceRunning = false;
        state.sliceAll = false;
        state.stopReason = 'changed';
        api.slicer.cancel();
      }
      if (state.job) {
        state.stale = true;
        renderResult();
      }
      renderSliceButton();
      remember();
    }

    // ---- build plates ---------------------------------------------------------------------------------
    // A job can have several plates, prepared one at a time and queued back to back (Queue all plates).
    // They share the printer, filaments and print settings; these are each plate's own. Switching plates
    // keeps the shown one's in state.buildPlates and puts the other's in state.
    const PLATE_KEYS = ['objects', 'tower', 'towerDragged', 'selected', 'allSelected', 'bodySel', 'openGroups', 'pauses',
      'calibration', 'job', 'stale', 'preview', 'mode', 'layer', 'sliceSlots', 'sharedAt'];
    const emptyPlate = () => ({ objects: [], tower: null, towerDragged: false, selected: null, allSelected: false, bodySel: null,
      openGroups: new Set(), pauses: [], calibration: null, job: null, stale: false, preview: null, mode: 'prepare', layer: 0,
      sliceSlots: null, sharedAt: null });
    // what every plate's slice depends on: a slice made with other shared settings is out of date
    const sharedStamp = () => JSON.stringify([state.model, state.nozzle, state.process, state.bedType, state.quick, state.custom,
      state.slicerEngine, state.nonplanar, state.slots.map((x) => [x.team, x.family, x.color, x.nozzle ?? null])]);
    const plateOf = (i) => (i === state.plateNo ? state : state.buildPlates[i]);
    // sliced, and nothing changed since (its parts, or the settings all plates share)
    const plateFresh = (i) => {
      const pl = plateOf(i);
      return Boolean(pl?.job) && !pl.stale && pl.sharedAt === sharedStamp();
    };
    function storePlate() {
      state.buildPlates[state.plateNo] = Object.fromEntries(PLATE_KEYS.map((k) => [k, state[k]]));
    }
    // put plate i on show (the one on show must be stored first) and redraw for it
    function loadPlate(i) {
      state.plateNo = i;
      Object.assign(state, state.buildPlates[i] ?? emptyPlate());
      if (state.job && state.sharedAt !== sharedStamp()) state.stale = true;
      if (state.facePick) setFacePick(false);
      view?.setPreview(state.preview, { colors: (state.job?.slots ?? state.slots).map((x) => x.color), by: state.colorBy });
      if (state.preview) view?.showLayer(state.layer);
      setMode(state.preview ? state.mode : 'prepare');
      renderSlots();
      renderSettings();
      renderPrinterLive();
      view?.setBed(bed(), { nozzleOnly: nozzleOnly(), tower: towerView() });
      syncPlate();
      renderSliceButton();
      renderResult();
    }
    function showPlate(i, { quiet = false } = {}) {
      if (i === state.plateNo || i < 0 || i >= state.buildPlates.length) return;
      storePlate();
      loadPlate(i);
      if (!quiet) play('click-soft');
    }
    function addPlate() {
      if (state.slicing) return toast('Wait for the slice to finish, or stop it, before adding a plate.', { tone: 'info' });
      storePlate();
      state.buildPlates.push(null);
      loadPlate(state.buildPlates.length - 1);
      play('click-soft');
      toast(`Plate ${state.plateNo + 1}: open or drop the parts for it. It prints with the same printer, filaments and settings.`, { tone: 'info' });
    }
    async function removePlate(i) {
      if (state.slicing || state.buildPlates.length < 2) return;
      const pl = plateOf(i);
      if (pl?.objects?.length && !(await confirmDialog({
        title: `Remove plate ${i + 1}?`,
        message: `Its ${plural(pl.objects.length, 'part')} come off with it.`,
        confirmLabel: 'Remove the plate',
      }))) return;
      storePlate();
      const shown = state.plateNo;
      state.buildPlates.splice(i, 1);
      loadPlate(i < shown ? shown - 1 : Math.min(shown, state.buildPlates.length - 1));
      play('click-soft');
    }
    // Move parts to another build plate (t: its index, or 'new' for a new one at the end). They come off
    // this plate and go to free spots on that one, which is then shown; both plates' slices go out of date.
    function moveToPlate(objs, t, { at } = {}) {
      if (state.slicing) return toast('Wait for the slice to finish, or stop it, before moving parts.', { tone: 'info' });
      const ids = new Set(objs.map((o) => o.id));
      if (!ids.size || t === state.plateNo) return;
      state.objects = state.objects.filter((o) => !ids.has(o.id));
      if (ids.has(state.selected)) state.selected = null;
      state.allSelected = false;
      if (state.calibration && !state.objects.some((o) => o.calib)) state.calibration = null;
      markStale();
      storePlate();
      const from = state.plateNo + 1;
      if (t === 'new') {
        state.buildPlates.push(null);
        t = state.buildPlates.length - 1;
      }
      loadPlate(t);
      addObjects(objs, { at });
      toast(`${objs.length === 1 ? objs[0].name : plural(objs.length, 'part')} moved from plate ${from} to plate ${t + 1}.`, { tone: 'info' });
    }
    // ---- FDM → resin -------------------------------------------------------------------------------------
    // Changed your mind about a part: it comes off the FDM plate and goes into the resin slicer, turned and
    // sized as it is here (the resin slicer makes one mesh of a part's bodies, as it does for a STEP; bodies
    // left off and inserted hardware stay behind). The window lists the plate's parts with the ones picked
    // ticked, so several can go at once.
    function pickForResin(picked) {
      if (state.slicing) return toast('Wait for the slice to finish, or stop it, before moving parts.', { tone: 'info' });
      if (!state.objects.length) return;
      const on = new Set(picked.map((o) => o.id));
      let modal = null;
      const count = () => on.size;
      const goBtn = () => modal?.el.querySelector('.modal-actions .btn-primary');
      const label = () => (count() === 1 ? 'Move 1 part' : `Move ${count()} parts`);
      const refresh = () => {
        const b = goBtn();
        if (!b) return;
        b.disabled = count() === 0;
        const l = b.querySelector('.label');
        if (l) l.textContent = label();
      };
      const rows = state.objects.map((o) => h('label', { class: 'to-resin-row' },
        h('input', { type: 'checkbox', checked: on.has(o.id), onchange: (e) => { if (e.target.checked) on.add(o.id); else on.delete(o.id); refresh(); } }),
        h('span', {}, o.name),
        h('small', { class: 'faint' }, o.size.map((v) => (v * o.scale).toFixed(1)).join(' × '), ' mm')));
      const all = h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => {
        const every = on.size < state.objects.length;
        on.clear();
        if (every) for (const o of state.objects) on.add(o.id);
        rows.forEach((r, i) => { r.querySelector('input').checked = on.has(state.objects[i].id); });
        refresh();
      } }, 'All / none');
      modal = openModal({
        title: 'Move to the resin slicer',
        iconName: 'droplet',
        body: h('div', { class: 'to-resin' },
          h('p', { class: 'muted' }, 'The parts ticked come off this FDM plate and go onto the resin plate, turned the way they are here.'),
          h('div', { class: 'to-resin-list' }, rows),
          all),
        actions: [
          { label: 'Cancel', ghost: true },
          { label: label(), primary: true, icon: 'droplet', onClick: () => { moveToResin(state.objects.filter((o) => on.has(o.id))); return true; } },
        ],
      });
      refresh();
    }
    async function moveToResin(objs) {
      if (!objs.length) return;
      const items = [];
      const stay = [];
      for (const o of objs) {
        const keep = bakedParts(o).filter((p) => !p.off && !p.hardware);
        if (!keep.length) {
          stay.push(o.name);
          continue;
        }
        const positions = new Float32Array(keep.reduce((n, p) => n + p.positions.length, 0));
        let at = 0;
        for (const p of keep) {
          positions.set(p.positions, at);
          at += p.positions.length;
        }
        // an STL, OBJ or 3MF part keeps its file for the resin slicer's Reload from disk
        const src = o.source?.kind === 'mesh' ? { file: o.source.file, index: o.source.index ?? 0 } : {};
        items.push({ name: o.name, positions, ...src, id: o.id });
      }
      if (!items.length) return toast('Nothing on those parts is printed (left off, or inserted hardware), so nothing moved.', { tone: 'warning' });
      const gone = new Set(items.map((x) => x.id));
      state.objects = state.objects.filter((o) => !gone.has(o.id));
      if (gone.has(state.selected)) state.selected = null;
      state.allSelected = false;
      if (state.calibration && !state.objects.some((o) => o.calib)) state.calibration = null;
      changed();
      setTab('resin');
      await resin.show();
      resin.ingest(items.map(({ id, ...item }) => item));
      play('drop');
      toast(`${items.length === 1 ? items[0].name : plural(items.length, 'part')} moved to the resin slicer.${stay.length ? ` ${stay.join(', ')} stayed: nothing on ${stay.length === 1 ? 'it' : 'them'} is printed.` : ''}`, { tone: 'info', iconName: 'droplet' });
    }

    // the part menu's Move to plate items: every part when all are selected (Ctrl+A), else this one
    function moveItems(obj, item) {
      const objs = state.allSelected ? [...state.objects] : [obj];
      const what = objs.length > 1 ? `the ${objs.length} parts` : 'it';
      const others = state.buildPlates.map((_, i) => i).filter((i) => i !== state.plateNo);
      return [
        ...others.map((i) => item('layers', `Move to plate ${i + 1}`, () => moveToPlate(objs, i), {
          title: `Take ${what} off this plate and put ${objs.length > 1 ? 'them' : 'it'} on plate ${i + 1}`,
          sub: `${plural(plateOf(i)?.objects?.length ?? 0, 'part')} on it`,
        })),
        item('plus', 'Move to a new plate', () => moveToPlate(objs, 'new'), {
          title: `A new plate for ${what}: same printer, filaments and settings`,
          sub: objs.length > 1 ? `${objs.length} parts` : '',
        }),
        h('div', { class: 'pmenu-sep' }),
      ];
    }
    // Slice every plate that isn't sliced (or changed since), one after another; stops at the first that can't be
    async function sliceAllPlates() {
      if (state.slicing) return;
      state.sliceAll = true;
      try {
        for (let i = 0; i < state.buildPlates.length; i++) {
          if (!state.sliceAll) break;
          if (plateFresh(i) || !plateOf(i)?.objects?.length) continue;
          showPlate(i, { quiet: true });
          await doSlice();
          if (!plateFresh(i)) break; // it couldn't slice (a toast says why) or was stopped
        }
      } finally {
        state.sliceAll = false;
        renderPlates();
      }
    }
    function queueAllPlates() {
      storePlate();
      const empty = state.buildPlates.map((pl, i) => (pl?.objects?.length ? -1 : i)).filter((i) => i >= 0);
      if (empty.length) {
        play('warning');
        toast(`Plate ${empty.map((i) => i + 1).join(', ')} ${empty.length > 1 ? 'are' : 'is'} empty: put parts on it or remove it.`, { tone: 'warning' });
        return;
      }
      const unsliced = state.buildPlates.map((_, i) => i).filter((i) => !plateFresh(i));
      if (unsliced.length) {
        play('warning');
        toast(`Plate ${unsliced.map((i) => i + 1).join(', ')} ${unsliced.length > 1 ? 'need' : 'needs'} slicing first (new, or changed since its slice).`, {
          tone: 'warning', timeout: 9000, action: { label: 'Slice all', run: () => sliceAllPlates() },
        });
        return;
      }
      const plates = state.buildPlates.map((pl) => ({ job: pl.job, slots: pl.job.slots ?? state.slots }));
      addToQueue(ctx, { plates, machineModel: machine().model, printerId: state.printerId, name: state.buildPlates[0].objects[0]?.name ?? plates[0].job.name })
        .then((r) => { if (r === 'added') sendOffAll(ctx.shop?.ok() ? 'queue' : 'printers'); });
    }
    function renderPlates() {
      const n = state.buildPlates.length;
      const behind = state.buildPlates.some((_, i) => plateOf(i)?.objects?.length && !plateFresh(i));
      const unsliced = state.buildPlates.filter((_, i) => plateOf(i)?.objects?.length && !plateFresh(i)).length;
      sliceAllBtn.hidden = !(n > 1 && behind);
      sliceAllBtn.disabled = state.slicing;
      sliceAllBtn.replaceChildren(icon('layers'), state.sliceAll ? 'Slicing every plate…' : `Slice all plates (${unsliced} to slice)`);
      fill(plateBar,
        n > 1 && h('div', { class: 'seg plate-tabs', role: 'tablist', 'aria-label': 'Build plates' },
          state.buildPlates.map((_, i) => {
            const pl = plateOf(i);
            const fresh = plateFresh(i);
            return h('button', {
              type: 'button',
              role: 'tab',
              'aria-selected': String(i === state.plateNo),
              class: i === state.plateNo ? 'on' : '',
              title: `Plate ${i + 1}: ${pl?.objects?.length ? plural(pl.objects.length, 'part') : 'empty'}${fresh ? ', sliced' : pl?.job ? ', changed since its slice' : ''}. Right-click to remove it.`,
              onclick: () => (state.slicing ? toast('Wait for the slice to finish, or stop it, before switching plates.', { tone: 'info' }) : showPlate(i)),
              oncontextmenu: (e) => { e.preventDefault(); removePlate(i); },
            }, `Plate ${i + 1}`, fresh && icon('check'));
          })),
        h('button', { class: 'btn btn-sm', type: 'button', disabled: state.slicing, title: 'Another plate for this job: same printer, filaments and settings, queued after this one', onclick: () => addPlate() }, icon('plus'), n > 1 ? 'Plate' : 'Add plate'),
        n > 1 && h('button', { class: 'btn btn-sm', type: 'button', disabled: state.slicing, title: `Remove plate ${state.plateNo + 1}`, 'aria-label': `Remove plate ${state.plateNo + 1}`, onclick: () => removePlate(state.plateNo) }, icon('trash')));
    }

    // ---- projects (.jetprint, main: slicer/project-file.js): every plate's parts and the settings they share ----
    // Saved whole (each part's mesh too), so it opens on any PC. Not saved: slices and previews (slice again),
    // what's selected, the view.
    function jobHasParts() {
      return state.objects.length > 0 || (state.buildPlates ?? []).some((pl, i) => i !== state.plateNo && pl?.objects?.length > 0);
    }
    // a part as plain data: no functions, no id (it gets a new one when it's read back)
    function partData(o) {
      return Object.fromEntries(Object.entries(o).filter(([k, v]) => k !== 'id' && typeof v !== 'function'));
    }
    function projectOf() {
      storePlate();
      return {
        app: `${ctx.appName ?? 'jET Hangar'} 3D Print`,
        savedAt: new Date().toISOString(),
        shared: {
          printerId: state.printerId, model: state.model, nozzle: state.nozzle, process: state.process, bedType: state.bedType,
          quick: { ...state.quick }, custom: { ...state.custom }, slicerEngine: state.slicerEngine, nonplanar: { ...state.nonplanar },
          slots: state.slots.map(slotCopy), allFilaments: Boolean(state.allFilaments), pauseDrop: state.pauseDrop,
        },
        plateNo: state.plateNo,
        plates: state.buildPlates.map((pl) => (pl ? {
          objects: (pl.objects ?? []).map(partData), tower: pl.tower ?? null, towerDragged: Boolean(pl.towerDragged),
          pauses: pl.pauses ?? [], calibration: pl.calibration ?? null,
        } : null)),
      };
    }
    // to the project's file once it has one (Shift: Save as…)
    async function saveProject({ as = false } = {}) {
      if (!jobHasParts()) return toast('Add a part first: there’s nothing to save yet.', { tone: 'info' });
      const name = state.projectName || state.objects[0]?.name || state.buildPlates.find((pl) => pl?.objects?.length)?.objects[0]?.name || 'project';
      try {
        const r = await api.slicer.saveProject(projectOf(), { name, file: as ? null : state.projectFile });
        if (!r) return;
        state.projectFile = r.path;
        state.projectName = r.name;
        play('save');
        toast(`Saved the project “${r.name}”: ${plural(state.buildPlates.length, 'plate')}, ${plural(state.buildPlates.reduce((n, pl, i) => n + (plateOf(i)?.objects?.length ?? 0), 0), 'part')}.`, { tone: 'success', iconName: 'download' });
        renderStageTools();
      } catch (err) {
        play('error');
        toast(`Couldn’t save the project: ${err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`, { tone: 'danger', timeout: 9000 });
      }
    }
    async function openProject(file) {
      if (state.slicing) return toast('Wait for the slice to finish, or stop it, before opening a project.', { tone: 'info' });
      let r;
      try {
        r = await api.slicer.openProject(file || null);
      } catch (err) {
        play('error');
        return toast(err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), { tone: 'danger', timeout: 9000 });
      }
      if (!r?.project) return;
      if (jobHasParts() && !(await confirmDialog({
        title: `Open “${r.name}”?`,
        message: 'It takes the place of the plates you have now, with its own parts and settings. Save these first if you want to keep them.',
        confirmLabel: 'Open project',
        iconName: 'folder',
      }))) return;
      applyProject(r.project);
      state.projectFile = r.path;
      state.projectName = r.name;
      if (state.tab !== 'slice') { state.tab = 'slice'; renderTabs(); }
      renderStageTools();
      play('confirm');
      const missing = state.slots.filter((x) => x.missingTeam).length;
      toast(`Opened “${r.name}”: ${plural(state.buildPlates.length, 'plate')}.${missing ? ` ${plural(missing, 'filament')} isn’t in the team’s list any more; check the filaments.` : ''}`, { tone: missing ? 'warning' : 'success', iconName: 'folder', timeout: missing ? 9000 : 5000 });
    }
    function applyProject(p) {
      const sh = p.shared ?? {};
      const printer = teamPrinters().find((x) => x.id === sh.printerId);
      state.printerId = printer?.id ?? null;
      state.model = printer?.model ?? sh.model ?? state.model;
      state.nozzle = printer ? printer.nozzle || '0.4' : sh.nozzle || state.nozzle;
      if (sh.process) state.process = sh.process; // machineChanged swaps it if this printer hasn't got it
      if (sh.bedType) state.bedType = sh.bedType;
      Object.assign(state.quick, sh.quick ?? {});
      state.custom = { ...(sh.custom ?? {}) };
      if (['orcaslicer', 'pancakeslicer'].includes(sh.slicerEngine)) state.slicerEngine = sh.slicerEngine;
      if (sh.nonplanar) state.nonplanar = { ...state.nonplanar, ...sh.nonplanar };
      if (typeof sh.pauseDrop === 'boolean') state.pauseDrop = sh.pauseDrop;
      state.allFilaments = Boolean(sh.allFilaments);
      // a team filament since taken off the list keeps its kind and color (no team entry)
      const slots = (sh.slots ?? []).map((x) => {
        const slot = { ...slotCopy(x), checkTray: Boolean(x?.tray) };
        if (slot.team && !team().some((f) => f.id === slot.team)) Object.assign(slot, { team: null, missingTeam: true });
        return slot;
      });
      state.slots = slots.length ? slots : [defaultSlot()];
      const plates = (p.plates ?? []).map((pl) => (pl ? {
        ...emptyPlate(),
        objects: (pl.objects ?? []).filter((o) => o?.base?.length).map((o) => ({ ...o, id: freshId() })),
        tower: pl.tower ?? null,
        towerDragged: Boolean(pl.towerDragged),
        pauses: Array.isArray(pl.pauses) ? pl.pauses : [],
        calibration: pl.calibration ?? null,
      } : null));
      state.buildPlates = plates.length ? plates : [null];
      loadPlate(Math.max(0, Math.min(Number(p.plateNo) || 0, state.buildPlates.length - 1)));
      machineChanged();
      view?.homeView?.();
    }

    // ---- the last plate's settings, to start with next time (settings.fdmLast) ---------------------
    // The printer and nozzle, quality, strength (walls, infill), supports and support material, brim,
    // gradient infill, plate type, slicer, non-planar settings, the bed-drop choice for pauses and the
    // filament the last part printed with (its spool too, checked against the AMS when it reads in).
    let restored = false; // nothing is saved until the last settings are back (start)
    let rememberTimer = null;
    const slotCopy = (s) => (s ? { team: s.team ?? null, family: s.family, color: s.color, nozzle: s.nozzle ?? 1, tray: s.tray ? { ...s.tray } : null } : null);
    function lastSettings() {
      const big = [...state.objects].sort((a, b) => b.base.length * b.scale - a.base.length * a.scale)[0];
      const main = state.slots[big ? mainBody(big).filament : 0] ?? state.slots[0];
      const q = state.quick;
      return {
        printerId: state.printerId,
        model: state.model,
        nozzle: state.nozzle,
        process: state.process,
        bedType: state.bedType,
        quick: { infill: q.infill, walls: q.walls, supports: q.supports, brim: q.brim, gradient: q.gradient },
        filament: slotCopy(main),
        support: q.supportSlot !== null ? slotCopy(state.slots[q.supportSlot]) : null,
        slicerEngine: state.slicerEngine,
        nonplanar: { ...state.nonplanar },
        pauseDrop: state.pauseDrop,
      };
    }
    function remember() {
      if (!restored) return;
      clearTimeout(rememberTimer);
      rememberTimer = setTimeout(() => {
        api.settings.set({ fdmLast: lastSettings() }).then((s) => { if (s) ctx.settings = s; }).catch(() => {});
      }, 700);
    }
    // Back to the last plate's settings (anything that no longer fits, like a printer that's gone or a
    // quality this printer doesn't have, falls back to the usual choice).
    function restoreLast() {
      const last = ctx.settings?.fdmLast;
      const p = last && teamPrinters().find((x) => x.id === last.printerId);
      const first = p ?? teamPrinters()[0];
      if (first) {
        state.printerId = first.id;
        state.model = first.model;
        state.nozzle = first.nozzle || '0.4';
      }
      state.slots = [defaultSlot()];
      if (!last) return;
      if (!p && !first && last.model) {
        state.model = last.model;
        state.nozzle = last.nozzle || state.nozzle;
      }
      if (last.process) state.process = last.process; // machineChanged swaps it if this printer hasn't got it
      if (last.bedType) state.bedType = last.bedType;
      Object.assign(state.quick, last.quick ?? {}, { supportSlot: null });
      if (['orcaslicer', 'pancakeslicer'].includes(last.slicerEngine)) state.slicerEngine = last.slicerEngine;
      if (last.nonplanar) state.nonplanar = { ...state.nonplanar, ...last.nonplanar };
      if (typeof last.pauseDrop === 'boolean') state.pauseDrop = last.pauseDrop;
      const usable = (s) => s && (!s.team || team().some((f) => f.id === s.team));
      if (usable(last.filament)) state.slots = [{ ...slotCopy(last.filament), checkTray: Boolean(last.filament.tray) }];
      if (usable(last.support) && state.quick.supports !== 'off') {
        state.slots.push({ ...slotCopy(last.support), checkTray: Boolean(last.support.tray) });
        state.quick.supportSlot = state.slots.length - 1;
      }
    }
    // The spools the filaments come from, against what the printer says is loaded:
    // - a remembered spool (or one from the printer picked before): still that filament and color in
    //   that tray? Else the same filament and color in another tray of this printer, else "not loaded";
    // - a filament with no spool ("Not loaded") that this printer has loaded gets that spool: in the
    //   same color for a part's filament (a white PLA to load stays that next to a black one), any color
    //   for the support material. It was only looked for when the filament was added, so Bambu Support
    //   for ABS picked on the X1E stayed "Not loaded" on the H2D with it in AMS A slot 2 (2026-11-20).
    // - on the H2D, a spool's filament prints from the nozzle its AMS feeds (AMS A may be on the
    //   right), whatever it was set to before.
    // true when something changed.
    function checkTrays() {
      const st = state.statuses.get(state.printerId);
      if (!st?.updatedAt || !(st.ams ?? []).length) return false;
      const spools = loadedTrays(st, { nozzles: nozzles() });
      const same = (t, s, material) => String(t.color ?? '').toUpperCase() === String(s.color ?? '').toUpperCase() && traysOf([t], material).length > 0;
      const materialOf = (s) => team().find((f) => f.id === s.team) ?? { base: s.family };
      let moved = false;
      for (const s of state.slots) {
        if (s.checkTray) {
          delete s.checkTray;
          const material = materialOf(s);
          const t = s.tray && spools.find((x) => trayKey(x) === trayKey(s.tray));
          if (!(t && same(t, s, material))) {
            const other = s.tray && spools.find((x) => !x.external && same(x, s, material));
            const was = s.tray ? trayKey(s.tray) : '';
            s.tray = other ? { ams: other.ams, slot: other.slot } : null;
            if (was !== (s.tray ? trayKey(s.tray) : '')) moved = true;
          }
        }
      }
      const taken = new Set(state.slots.filter((s) => s.tray).map((s) => trayKey(s.tray)));
      state.slots.forEach((s, i) => {
        if (s.tray) return;
        const support = state.quick.supportSlot === i;
        const t = spoolFor(s, spools, materialOf(s), { anyColor: support, taken });
        if (!t) return;
        s.tray = t.external ? { external: true, id: t.id } : { ams: t.ams, slot: t.slot };
        if (t.color) s.color = String(t.color).toUpperCase();
        taken.add(trayKey(t));
        moved = true;
      });
      for (const s of state.slots) {
        if (nozzles() > 1 && s.tray) {
          const n = spoolNozzle(s.tray, null);
          if (n && n !== s.nozzle) {
            s.nozzle = n;
            moved = true;
          }
        }
      }
      return moved;
    }

    function changed() {
      renderSlots();
      renderSettings(); // the support material cards show the part's material and both colors
      renderObjects();
      renderPrinterLive(); // which spools are in use (only redrawn when that changed)
      renderStageTools();
      renderSliceButton();
      view?.setBed(bed(), { nozzleOnly: nozzleOnly(), tower: towerView() });
      syncPlate();
      markStale();
    }

    function machineChanged() {
      const m = machine();
      const procs = processes();
      if (!procs.some((p) => p.name === state.process)) state.process = procs.find((p) => p.name === m?.defaultProcess)?.name ?? procs[0]?.name ?? null;
      // Coming from a one-nozzle printer to the H2D: spread the filaments that aren't loaded over both
      // nozzles, as adding them on the H2D would. A spool's filament keeps the nozzle its AMS feeds
      // (checkTrays sets it from the printer's report).
      const spread = nozzles() > 1 && (state.extruders ?? 1) < 2;
      state.extruders = nozzles();
      // keep slot choices that work on this printer
      state.slots.forEach((s, i) => {
        if (!fitsMachine(state.catalogue, s.family, m?.name)) {
          const d = defaultSlot();
          Object.assign(s, { team: d.team, family: d.family });
        }
        if (nozzles() < 2) s.nozzle = 1;
        else if (spread && !s.tray) s.nozzle = (i % 2) + 1;
      });
      renderPrinter();
      renderSettings();
      changed();
    }

    // ---- team filaments pane ----------------------------------------------------------------------
    lists.set('filaments', createRecordList(filamentPane, {
      schema: filamentSchema,
      ctx,
      iconName: 'spool',
      actions: [
        { label: 'Import from OrcaSlicer', icon: 'download', title: 'Bring in the filament presets made in OrcaSlicer on this PC', onClick: () => importFilaments('orca') },
        { label: 'Import from Bambu Studio', icon: 'download', title: 'Bring in the filament presets made in Bambu Studio on this PC', onClick: () => importFilaments('bambu') },
      ],
      // a filament's own Calibrate and Buy more, at the top of its editor
      editorActions: calibrateActions,
      // Buy more: its own link, else Bambu Lab's store page for a Bambu filament
      linkOf: buyLink,
    }));

    // The buttons at the top of a filament's editor: Calibrate (not for a support material: it prints no
    // part) and Buy more (where to buy more of it, opened in the browser; the editor stays open).
    function calibrateActions(entry) {
      const out = [];
      if (partMaterials(team(), {}).some((x) => x.id === entry?.id)) {
        out.push({
          label: 'Calibrate',
          icon: 'activity',
          title: 'Print a temperature, flow, wall or first layer test of this filament, then save the best result to it for the whole team',
          hint: 'Print a test, then enter which piece came out best: it’s saved here for the team.',
          onClick: (e) => openCalibrate(e.id),
        });
      }
      const url = buyLink(entry);
      if (url) out.push({ label: 'Buy more', icon: 'cart', title: url, keepOpen: true, onClick: () => api.shell.openExternal(url) });
      return out;
    }

    // ---- calibration: a test plate of a filament, then its best results saved to it (slicer/calibration.js) ----
    // The window has two steps: 1 Print a test (one of the four tests, or all four on one plate, put on the
    // plate) and 2 Enter results (each printed plate still waiting, each of its tests with its pieces to pick
    // from). What's waiting is kept on this PC per filament (settings.calibrations, waitingPlates), so the
    // results can be entered once the print is done, even after Hangar was closed.
    const today = () => new Date().toISOString().slice(0, 10);
    const printerLabel = () => teamPrinters().find((p) => p.id === state.printerId)?.name ?? SHORT[state.model] ?? String(state.model ?? '').replace('Bambu Lab ', '');
    const rawPlates = (id) => ctx.settings?.calibrations?.[id] ?? null;
    const platesOf = (id) => waitingPlates(rawPlates(id));
    function setPlates(id, list) {
      const all = { ...(ctx.settings?.calibrations ?? {}) };
      if (list?.length) all[id] = list;
      else delete all[id];
      if (ctx.settings) ctx.settings.calibrations = all;
      return api.settings.set({ calibrations: all }).then((s) => { if (s) ctx.settings = s; }).catch(() => {});
    }
    // the test plate on the plate now still has results to enter (Result › Enter the results)
    const calibrationWaiting = () => Boolean(state.calibration && platesOf(state.calibration.filamentId).some((p) => p.id === state.calibration.id));

    // A test plate on the plate (in place of what's on it): its pieces print with that filament (its spool
    // when it's loaded), supports off. kind: a test, or 'all'. → true when it went on
    async function startCalibration(f, kind, values, base, opts = {}) {
      const K = kindOf(kind);
      if (!K || (kind === 'all' ? !values : !values?.length)) return false;
      if (state.objects.length && !(await confirmDialog({
        title: 'Replace the parts on the plate?',
        message: `This test needs the whole plate: the ${plural(state.objects.length, 'part')} on it now come off.`,
        confirmLabel: 'Put the test on',
      }))) return false;
      const plate = calibrationPlate(kind, values, opts);
      state.objects = [];
      state.selected = null;
      state.allSelected = false;
      state.slots = [];
      const spool = traysOf(loadedSpools(), f)[0] ?? null;
      const slot = slotFor(f, { tray: spool, color: spool?.color ?? f.color ?? '#FFFFFF' }, 1);
      state.quick.supports = 'off';
      state.quick.supportSlot = null;
      const objs = plate.objects.map((t) => {
        const o = makeObject(t.name, t.positions, { filament: slot });
        o.calib = t.test;
        if (t.settings) o.settings = t.settings;
        if (t.tower) o.tower = true;
        return o;
      });
      const record = { id: `${kind}-${Date.now().toString(36)}`, kind, at: today(), printer: printerLabel(), base, layerTemps: plate.layerTemps, tests: plate.tests };
      state.calibration = { ...record, filamentId: f.id, filamentName: f.name };
      setTab('slice');
      addObjects(objs);
      if (objs.length > 1) arrangeAll({ quiet: true });
      renderSettings();
      setPlates(f.id, withPlate(rawPlates(f.id), record));
      toast(`${K.name} for ${f.name} ${kind === 'all' ? 'are' : 'is'} on the plate. Slice it and print it; when it’s printed, enter the results in Calibrate › 2 Enter results.`, { tone: 'info', iconName: 'activity', timeout: 10000 });
      return true;
    }

    // A test's change into the team filament: its settings (and the list's quick columns, worked out from
    // them again when they changed), its print settings (walls, first layer) and the dated note.
    function saveCalibrated(entry, test, patch) {
      const next = { ...entry, overrides: patch.overrides, notes: patch.notes };
      if (test === 'temperature' || test === 'flow') Object.assign(next, quickFields(patch.overrides));
      if (Object.keys(patch.printSettings).length || entry.printSettings) next.printSettings = patch.printSettings;
      return ctx.store.save('filaments', next);
    }
    // the fastest a wall test's walls could print at (a block at it or faster sets no wall speed): the
    // profile's speed, or what the filament allows, when the test was made; else its fastest block
    const fastestOf = (plate, test) => {
      if (test !== 'walls') return null;
      const walls = plate?.tests?.find((t) => t.test === 'walls');
      return Number(plate?.base?.wallTop) || Math.max(...(walls?.choices ?? []).map((c) => Number(c.value)));
    };

    // A picked result into the team filament, for everyone's slices, marked saved on its plate.
    // → { summary, left: results still to enter on that plate }
    async function saveCalibration(f, plateId, test, index) {
      const plate = platesOf(f.id).find((p) => p.id === plateId);
      const choice = plate?.tests.find((t) => t.test === test)?.choices?.[index];
      if (!choice) return null;
      const entry = team().find((x) => x.id === f.id) ?? f;
      const patch = resultPatch(test, entry, choice.value, { base: plate.base ?? {}, date: today(), printer: plate.printer, fastest: fastestOf(plate, test) });
      await saveCalibrated(entry, test, patch);
      const next = withSaved(rawPlates(f.id), plateId, test, patch.summary);
      await setPlates(f.id, next);
      if (state.calibration?.id === plateId) renderResult();
      play('success');
      toast(`${entry.name}: ${patch.summary}, saved for the whole team. Slices from now on use it.`, { tone: 'success', iconName: 'activity', timeout: 8000 });
      const still = next.find((p) => p.id === plateId);
      return { summary: patch.summary, left: still ? still.tests.filter((t) => !t.saved).length : 0 };
    }

    // Filaments › Calibrate (a filament's editor, or Result › Enter the results): 1 Print a test, 2 Enter
    // results. tab: 'print' or 'results' (else Enter results when some are waiting).
    async function openCalibrate(filamentId = null, { tab: startTab = null } = {}) {
      const list = partMaterials(team(), {});
      if (!list.length) {
        toast('Add a team filament first (Filaments), then calibrate it.', { tone: 'info' });
        return;
      }
      let f = list.find((x) => x.id === filamentId) ?? list.find((x) => x.id === state.slots[0]?.team) ?? list[0];
      let tab = startTab ?? (resultsWaiting(rawPlates(f.id)) ? 'results' : 'print');
      let kind = 'temperature'; // the test to print: one of the four, or 'all'
      let base = null; // what the filament prints with now (currentValues)
      let temps = [];
      let profile = null; // the print profile's wall speed, line and first layer (profileValues), for walls and first layer
      let profileNote = '';
      let speeds = [];
      let wallTop = null; // the fastest the walls print at here (the profile's speed, or what the filament allows)
      let saving = false;
      let modal = null;
      const picks = new Map(); // `${plate id}|${test}` -> the picked choice, waiting to be saved
      const body = h('div', { class: 'calib' });
      const needsProfile = (k) => k === 'walls' || k === 'firstLayer' || k === 'all';
      const stepsOf = (t) => ({ temperature: temps, flow: flowSteps(), walls: speeds, firstLayer: firstLayerSteps() }[t] ?? []);
      const values = () => (kind === 'all' ? Object.fromEntries(Object.keys(TESTS).map((t) => [t, stepsOf(t)])) : stepsOf(kind));
      const pct = (v) => `${Math.round(v * 100)}%`;
      const fitSpeeds = () => {
        speeds = profile ? wallSteps({ speed: profile.wallSpeed, maxFlow: base?.maxFlow, layer: profile.layer, width: profile.width, flow: base?.flow }) : [];
        wallTop = speeds.at(-1) ?? null;
      };

      // a wall or first-layer result taken off again
      const resetButton = (which) => h('button', {
        class: 'btn btn-sm btn-ghost', type: 'button', disabled: saving,
        onclick: async () => {
          saving = true;
          render();
          try {
            const entry = team().find((x) => x.id === f.id) ?? f;
            const patch = resetPatch(which, entry, { date: today() });
            await saveCalibrated(entry, which, patch);
            f = team().find((x) => x.id === f.id) ?? { ...entry, printSettings: patch.printSettings, notes: patch.notes };
            toast(`${entry.name}: ${patch.summary}, for the whole team.`, { tone: 'success', iconName: 'activity' });
            await load();
          } catch (err) {
            toast(`Couldn’t save it: ${err.message}`, { tone: 'error' });
          }
          saving = false;
          render();
        },
      }, icon('undo'), 'Use the profile’s');
      const speedInput = (which) => h('input', {
        class: 'input', type: 'number', step: '5', min: '5', value: String(which === 'fast' ? speeds.at(-1) ?? '' : speeds[0] ?? ''), 'aria-label': which === 'fast' ? 'Fastest block' : 'Slowest block',
        onchange: (e) => {
          const v = Number(e.target.value);
          const slow = which === 'slow' ? v : speeds[0];
          const fast = which === 'fast' ? v : speeds.at(-1);
          if (Number.isFinite(slow) && Number.isFinite(fast) && fast >= slow && slow > 0) speeds = speedsBetween(slow, fast);
          render();
        },
      });
      const tempInput = (which) => h('input', {
        class: 'input', type: 'number', step: '5', value: String(which === 'hot' ? temps[0] ?? '' : temps.at(-1) ?? ''), 'aria-label': which === 'hot' ? 'Hottest tier' : 'Coolest tier',
        onchange: (e) => {
          const v = Math.round(Number(e.target.value) / 5) * 5;
          const hot = which === 'hot' ? v : temps[0];
          const cold = which === 'cold' ? v : temps.at(-1);
          if (Number.isFinite(hot) && Number.isFinite(cold) && hot >= cold) {
            temps = [];
            for (let t = hot; t >= cold && temps.length < 9; t -= 5) temps.push(t);
          }
          render();
        },
      });
      const profileWait = () => h('p', { class: 'faint' }, profileNote || 'Reading this printer’s print profile…');

      // A test's range and what it prints against, under "what goes on the plate"
      function settingsOf(t) {
        if (t === 'temperature') {
          return [h('div', { class: 'field-row calib-range' },
            h('label', {}, 'Hottest', tempInput('hot'), '°C'), h('label', {}, 'Coolest', tempInput('cold'), '°C'),
            h('span', { class: 'faint' }, temps.length ? `${plural(temps.length, 'tier')}, 5 °C apart, ${temps.length * TIER.height} mm tall${kind === 'all' ? ', on legs as tall as the other pieces' : ''}` : ''))];
        }
        if (t === 'flow') return [h('p', { class: 'faint' }, `${flowSteps().length} tiles: ${flowSteps().map(pct).join(', ')} of its flow ratio${base ? ` (${base.flow} now)` : ''}.`)];
        if (t === 'walls') {
          if (!profile || !speeds.length) return [profileWait()];
          return [
            h('div', { class: 'field-row calib-range' },
              h('label', {}, 'Slowest', speedInput('slow'), 'mm/s'), h('label', {}, 'Fastest', speedInput('fast'), 'mm/s'),
              h('span', { class: 'faint' }, `${plural(speeds.length, 'block')}: ${speeds.join(', ')} mm/s`)),
            h('p', { class: 'faint' }, `This printer and quality print outer walls at up to ${profile.wallSpeed} mm/s${speeds.at(-1) < profile.wallSpeed - 4 ? `; ${f.name}’s max volumetric speed${base?.maxFlow ? ` (${base.maxFlow} mm³/s)` : ''} holds them to about ${speeds.at(-1)}` : ''}. Picking the fastest block keeps the profile’s speed.`),
            base?.wallSpeed ? h('p', { class: 'calib-saved' }, h('span', {}, `Its outer walls print at ${base.wallSpeed} mm/s now, from a wall test.`), resetButton('walls')) : null,
          ];
        }
        if (t === 'firstLayer') {
          if (!profile) return [profileWait()];
          return [
            h('p', { class: 'faint' }, `${plural(firstLayerSteps().length, 'sheet')}, ${profile.firstLayer} mm thick (this profile’s first layer): ${firstLayerSteps().map(pct).join(', ')} of its first-layer flow${base ? ` (${base.firstLayer} now)` : ''}.`),
            base && base.firstLayer !== 1 ? h('p', { class: 'calib-saved' }, h('span', {}, `Its first layer prints at ${base.firstLayer}× now, from a first layer test.`), resetButton('firstLayer')) : null,
          ];
        }
        return [];
      }
      // what a test's card says the filament prints with now
      const nowOf = (k) => {
        if (k === 'all') return 'The longest print';
        if (!base) return '';
        if (k === 'temperature') return base.temp ? `Now ${base.temp} °C` : '';
        if (k === 'flow') return `Now ${base.flow}`;
        if (k === 'walls') return base.wallSpeed ? `Now ${base.wallSpeed} mm/s` : 'Now the profile’s speed';
        return `Now ${base.firstLayer}×`;
      };

      // 1 Print a test: which one, what goes on the plate, and what comes next
      function printTab() {
        const K = kindOf(kind);
        const replaces = platesOf(f.id).find((p) => p.kind === kind);
        return [
          h('h4', { class: 'calib-ask' }, 'Which test?'),
          h('div', { class: 'calib-tests', role: 'radiogroup', 'aria-label': 'Test' }, CALIBRATIONS.map((k) => {
            const X = kindOf(k);
            return h('button', {
              type: 'button', role: 'radio', 'aria-checked': String(k === kind), class: `calib-test${k === kind ? ' on' : ''}${k === 'all' ? ' all' : ''}`,
              onclick: () => {
                kind = k;
                render();
                if (needsProfile(k) && !profile) loadProfile();
              },
            }, h('b', {}, X.name), h('span', {}, X.goal), h('span', { class: 'faint' }, nowOf(k)));
          })),
          h('div', { class: 'calib-detail' },
            h('h4', {}, `${K.name}: what goes on the plate`),
            h('p', { class: 'calib-what' }, K.what),
            kind === 'all'
              ? Object.keys(TESTS).map((t) => h('div', { class: 'calib-part' }, h('h5', {}, TESTS[t].name), settingsOf(t)))
              : settingsOf(kind)),
          replaces && h('p', { class: 'calib-replace' }, icon('alert'),
            h('span', {}, `${K.name} put on the plate ${replaces.at} ${kind === 'all' ? 'are' : 'is'} still waiting in 2 · Enter results: a new one takes ${kind === 'all' ? 'their' : 'its'} place there.`)),
          h('p', { class: 'calib-next' }, icon('info'),
            h('span', {}, 'Next: slice it and print it. When it’s printed, come back to ', h('b', {}, '2 · Enter results'), ` and pick the best ${kind === 'all' ? 'piece of each test' : K.piece}.`)),
        ];
      }

      // 2 Enter results: each printed plate waiting, newest first, each of its tests on its own
      function resultsTab() {
        const plates = platesOf(f.id);
        if (!plates.length) {
          return [h('div', { class: 'calib-empty' }, icon('activity'), h('div', {},
            h('b', {}, `No printed tests waiting for ${f.name}.`),
            h('p', { class: 'faint' }, 'Print a test first in 1 · Print a test. When it’s printed, come back here to pick the best piece, and it’s saved to the filament for the whole team.')))];
        }
        return plates.map((p) => {
          const many = p.tests.length > 1;
          const done = p.tests.filter((t) => t.saved).length;
          return h('section', { class: 'calib-plate' },
            h('header', { class: 'calib-plate-head' },
              h('div', {},
                h('h4', {}, icon('activity'), kindOf(p.kind)?.name ?? 'Test'),
                h('p', { class: 'faint' }, `Put on the plate ${p.at}${p.printer ? ` for the ${p.printer}` : ''}${many ? ` · ${done} of ${p.tests.length} saved` : ''}`)),
              h('button', {
                class: 'btn btn-sm btn-ghost', type: 'button', title: 'Take it off this list: it wasn’t printed after all, or you’re done with it',
                onclick: async () => {
                  await setPlates(f.id, withoutPlate(rawPlates(f.id), p.id));
                  if (state.calibration?.id === p.id) renderResult();
                  render();
                },
              }, icon('x'), 'Forget it')),
            p.tests.map((t, i) => resultBlock(p, t, many ? i + 1 : null)));
        });
      }
      function resultBlock(p, t, n) {
        const T = TESTS[t.test];
        const key = `${p.id}|${t.test}`;
        const head = h('h5', {}, n ? h('span', { class: 'calib-num sm' }, String(n)) : null, T.name);
        if (t.saved) return h('div', { class: 'calib-result done' }, head, h('p', { class: 'calib-done' }, icon('check'), `Saved: ${t.saved}.`));
        const pick = picks.has(key) ? picks.get(key) : null;
        const choice = pick === null ? null : t.choices[pick];
        return h('div', { class: 'calib-result' },
          head,
          h('p', { class: 'faint' }, [p.tests.length > 1 ? T.look : '', T.find].filter(Boolean).join(' ')),
          h('p', {}, h('b', {}, 'Pick: '), T.pick),
          h('div', { class: 'calib-choices' }, t.choices.map((c, i) => h('button', {
            type: 'button', class: `btn btn-sm${pick === i ? ' on' : ''}`, title: c.where ?? '', 'aria-pressed': String(pick === i),
            onclick: () => {
              picks.set(key, i);
              render();
            },
          }, c.label, c.where ? h('span', { class: 'faint' }, ` · ${c.where}`) : null))),
          choice && h('div', { class: 'calib-save' },
            h('button', {
              class: 'btn btn-primary btn-sm', type: 'button', disabled: saving,
              onclick: async () => {
                saving = true;
                render();
                let finished = false;
                try {
                  const got = await saveCalibration(f, p.id, t.test, pick);
                  picks.delete(key);
                  finished = Boolean(got) && !resultsWaiting(rawPlates(f.id));
                } catch (err) {
                  toast(`Couldn’t save it: ${err.message}`, { tone: 'error' });
                }
                saving = false;
                if (finished) {
                  modal?.close();
                  return;
                }
                f = team().find((x) => x.id === f.id) ?? f;
                load();
              },
            }, icon('check'), `Save ${choice.label} to ${f.name}`),
            h('span', { class: 'faint' }, `For the whole team: ${resultPatch(t.test, f, choice.value, { base: p.base ?? {}, fastest: fastestOf(p, t.test) }).summary}.`)));
      }

      const render = () => {
        const K = kindOf(kind);
        const now = base ? [base.temp ? `${base.temp} °C` : '', `flow ratio ${base.flow}`, ...printSettingsWords(f)].filter(Boolean).join(', ') : 'reading its settings…';
        const waiting = resultsWaiting(rawPlates(f.id));
        const step = (id, n, title, sub, count = 0) => h('button', {
          type: 'button', role: 'tab', 'aria-selected': String(tab === id), class: `calib-step${tab === id ? ' on' : ''}`, dataset: { step: id },
          onclick: () => {
            tab = id;
            render();
            if (id === 'print' && needsProfile(kind) && !profile) loadProfile();
          },
        }, h('span', { class: 'calib-num' }, String(n)), h('span', { class: 'calib-step-text' }, h('b', {}, title), h('small', {}, sub)), count ? h('span', { class: 'calib-count' }, String(count)) : null);
        // (fill skips what isn't there; replaceChildren would write "null")
        fill(body,
          h('div', { class: 'field' }, h('label', {}, 'Filament'),
            h('select', { class: 'select', onchange: (e) => { f = list.find((x) => x.id === e.target.value) ?? f; picks.clear(); load(); } },
              list.map((x) => h('option', { value: x.id, selected: x.id === f.id }, x.name))),
            h('span', { class: 'faint field-note' }, `Prints now at ${now}.`)),
          h('div', { class: 'calib-steps', role: 'tablist' },
            step('print', 1, 'Print a test', 'Put a test plate on, slice it, print it'),
            step('results', 2, 'Enter results', waiting ? `${plural(waiting, 'result')} to enter` : 'Once it’s printed: pick the best piece', waiting)),
          h('div', { class: 'calib-panel', role: 'tabpanel' }, tab === 'print' ? printTab() : resultsTab()));
        // the footer's button puts the test picked in 1 on the plate (none in 2)
        const put = modal?.el.querySelector('[data-action=put]');
        if (put) {
          put.style.display = tab === 'print' ? '' : 'none';
          put.querySelector('.label').textContent = `Put the ${kind === 'all' ? 'four tests' : K.name.toLowerCase()} on the plate`;
        }
      };
      // the print profile's values (walls, first layer): a small slice the first time for a printer and quality
      let reading = null;
      function loadProfile() {
        if (profile || reading) return reading;
        if (!machine() || !state.process) {
          profileNote = 'Pick the printer to calibrate for first (3D Print › Slice), then come back.';
          render();
          return null;
        }
        profileNote = '';
        const slot = { team: f.id, family: f.base, color: f.color || '#FFFFFF' };
        reading = api.slicer.presetSettings(profileProbe(slot), ['outer_wall_speed', 'outer_wall_line_width', 'line_width', 'layer_height', 'initial_layer_print_height', 'print_extruder_variant'])
          .then((v) => {
            profile = profileValues(v);
            fitSpeeds();
          })
          .catch((err) => {
            profileNote = `Couldn’t read the print profile: ${String(err.message).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`;
          })
          .finally(() => {
            reading = null;
            render();
          });
        return reading;
      }
      async function load() {
        base = null;
        render();
        let preset = {};
        try {
          const got = await api.slicer.presetValues({ base: f.base, machine: machine()?.name });
          preset = got?.values ?? {};
        } catch { /* the preset can't be read yet: its own settings, or the defaults */ }
        base = currentValues(f, preset);
        temps = temperatureSteps({ current: base.temp ?? 220, low: base.low, high: base.high });
        fitSpeeds();
        render();
        if (needsProfile(kind)) loadProfile();
      }
      modal = openModal({
        title: 'Calibrate a filament',
        iconName: 'activity',
        body,
        actions: [
          { label: 'Close', ghost: true },
          {
            id: 'put',
            label: 'Put the test on the plate',
            primary: true,
            onClick: async () => {
              if (tab !== 'print' || !base) return false;
              if (needsProfile(kind) && !profile) {
                toast(profileNote || 'Still reading the print profile: a moment.', { tone: 'info' });
                loadProfile();
                return false;
              }
              const opts = { firstLayer: { base: base.firstLayer, height: profile?.firstLayer } };
              return (await startCalibration(f, kind, values(), needsProfile(kind) ? { ...base, wallTop } : base, opts)) ? undefined : false;
            },
          },
        ],
      });
      render();
      load();
    }

    async function importFilaments(source) {
      const app = source === 'bambu' ? 'Bambu Studio' : 'OrcaSlicer';
      const presets = await api.slicer.userFilaments(source);
      // imported before: by the preset's name (importedAs; older imports kept it as their name)
      const importedBefore = new Set(team().flatMap((f) => [f.name, f.importedAs]).filter(Boolean).map((s) => s.toLowerCase()));
      const fresh = presets.filter((p) => !importedBefore.has(p.name.toLowerCase()));
      if (!fresh.length) {
        toast(presets.length ? `Those ${app} filaments are already in the team list.` : `No filament presets found in ${app} on this PC.`, { tone: 'info' });
        return;
      }
      // each is named like the rest of the list, "<material> - <brand>" (slicer/filament-names.js); one whose
      // name the list has already gets a number and starts unticked
      const taken = new Set(team().map((f) => f.name.toLowerCase()));
      const familyOf = (p) => state.catalogue?.filaments.find((f) => f.name === p.base);
      const brandOf = (p) => p.overrides.filament_vendor?.[0] ?? familyOf(p)?.vendor ?? '';
      const named = new Map();
      const clash = new Map(); // preset -> the name that's taken
      for (const p of fresh) {
        const want = filamentName({ base: p.base, brand: brandOf(p) }) || p.name;
        let name = want;
        for (let i = 2; taken.has(name.toLowerCase()); i += 1) name = `${want} (${i})`;
        if (name !== want) clash.set(p.name, want);
        taken.add(name.toLowerCase());
        named.set(p.name, name);
      }
      const picks = new Set(fresh.filter((p) => !clash.has(p.name)).map((p) => p.name));
      const list = h('div', { class: 'pick-list' }, fresh.map((p) => {
        const box = h('input', { type: 'checkbox', checked: picks.has(p.name), onchange: (e) => (e.target.checked ? picks.add(p.name) : picks.delete(p.name)) });
        const was = named.get(p.name) !== p.name ? ` · ${app}’s “${p.name}”` : '';
        return h('label', { class: 'pick' }, box, h('b', {}, named.get(p.name)),
          h('span', { class: 'faint' }, ` based on ${p.basePreset || p.base}${was}${clash.has(p.name) ? ` · the list has “${clash.get(p.name)}” already` : ''}`));
      }));
      openModal({
        title: `Import filaments from ${app}`,
        iconName: 'download',
        body: h('div', {}, h('p', { style: { marginBottom: '10px' } }, `These presets were made in ${app} on this PC. Their settings come along, so everyone gets the same filament.`), list),
        actions: [
          { label: 'Cancel', ghost: true },
          {
            label: 'Import',
            primary: true,
            onClick: async () => {
              let n = 0;
              for (const p of fresh.filter((x) => picks.has(x.name))) {
                const fam = familyOf(p);
                const color = String(p.overrides.default_filament_colour?.[0] ?? '').toUpperCase();
                await ctx.store.save('filaments', {
                  name: named.get(p.name),
                  importedAs: p.name,
                  base: p.base,
                  type: p.overrides.filament_type?.[0] ?? fam?.type ?? '',
                  brand: brandOf(p),
                  color: /^#[0-9A-F]{6}$/.test(color) ? color : '',
                  printers: [],
                  notes: `Imported from ${app}: its preset “${p.name}” (${p.basePreset}).`,
                  overrides: p.overrides,
                });
                n += 1;
              }
              play('success');
              toast(`Imported ${plural(n, 'filament')}. The team can use them now.`, { tone: 'success' });
              return true;
            },
          },
        ],
      });
    }

    // ---- printers pane ----------------------------------------------------------------------------
    const boardHost = h('div', {});
    const printerListHost = h('div', {});
    // the list of printers to edit (hidden in the simple view)
    const printerDetails = h('div', { class: 'printer-details' }, h('h2', { class: 'section-title' }, icon('print'), 'Printer details'), printerListHost);
    printerPane.append(boardHost, printerDetails);
    const board = mountPrinterBoard(boardHost, ctx, { details: [printerDetails] });
    lists.set('printers', createRecordList(printerListHost, { schema: printerSchema, ctx, iconName: 'print' }));
    syncLists();
    const renderLive = () => board.render();

    ctx.printers.on((id) => {
      if (state.printerId === id) updateSendLock();
      if (state.printerId === id && state.tab === 'slice') renderPrinterLive();
      // a nozzle was changed on the printer: the plate was sliced for the old one
      if (state.printerId === id && state.job && !state.stale) {
        const { list, live } = printerNozzles();
        const unlike = live ? plateMismatch(state.job.info?.nozzleSetup, list) : [];
        if (unlike.length) {
          markStale();
          toast(`The printer’s nozzles changed (${unlike.join('; ')}). Slice again for them.`, { tone: 'warning', timeout: 10000 });
        }
      }
    });

    ctx.store.on(({ list }) => {
      if (list === 'filaments') {
        renderTabs();
        renderSlots();
        renderSettings();
        // a team filament the slice used has new settings: the slice is out of date
        if (state.job?.teamStamp !== undefined && !state.stale && state.job.teamStamp !== teamStamp(state.job.slots)) markStale();
      }
      if (list === 'printers') {
        renderTabs();
        // the chosen printer left the list (or the list just arrived): use the first team printer
        const list2 = teamPrinters();
        const chosen = list2.find((p) => p.id === state.printerId);
        if (list2.length && !chosen) choosePrinter(`p:${list2[0].id}`, { quiet: true });
        // its nozzle size (or model) was changed in Printers: slice for that from now on. It used to be
        // read only when a printer was picked, so a 0.6 mm nozzle set on the X1E kept slicing for 0.4.
        else if (chosen && ((chosen.nozzle || '0.4') !== state.nozzle || (chosen.model && chosen.model !== state.model))) {
          const was = state.nozzle;
          choosePrinter(`p:${chosen.id}`, { quiet: true });
          if (state.nozzle !== was) toast(`${chosen.name}: slicing for a ${state.nozzle} mm nozzle now.`, { tone: 'info' });
        } else renderPrinter();
        renderLive();
      }
      if (list === 'resins' || list === 'resin-supports') renderTabs();
    });
    // the support profiles come from jetliquid: their tab's count once they're in
    ctx.store.all('resin-supports').then(() => renderTabs(), () => {});
    api.slicer.onProgress((p) => {
      state.progress = p;
      if (state.slicing) renderSliceButton();
    });
    onThemeChange(() => view?.refreshTheme());

    // copy and paste on the plate: not while typing, selecting text, or with a window or menu open over it
    const typing = () => /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) || Boolean(document.activeElement?.isContentEditable);
    const onPlate = () => !el.closest('.view')?.hidden && state.tab === 'slice' && !hasOpenLayer() && !typing();
    // Ctrl+A: every part on the plate (in a text box it still selects the text)
    window.addEventListener('keydown', (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'a' || !onPlate() || state.mode !== 'prepare' || !state.objects.length) return;
      e.preventDefault();
      selectAll();
    });
    window.addEventListener('keydown', (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'c' || !onPlate() || state.mode !== 'prepare') return;
      if (String(window.getSelection?.() ?? '').trim()) return; // copying text
      const sel = state.objects.find((x) => x.id === state.selected);
      if (!sel) return;
      e.preventDefault();
      copyPart(sel);
    });
    // Ctrl+V: files copied in Explorer come with the paste; else the part copied here
    document.addEventListener('paste', (e) => {
      if (!onPlate()) return;
      const files = [...(e.clipboardData?.files ?? [])];
      if (files.length) {
        e.preventDefault();
        pasteFiles(files);
      } else if (copied) {
        e.preventDefault();
        pastePart();
      }
    });
    stageWrap.addEventListener('pointermove', (e) => { pointer = view?.bedAt(e.clientX, e.clientY) ?? null; });
    stageWrap.addEventListener('pointerleave', () => { pointer = null; });

    window.addEventListener('keydown', (e) => {
      if (el.closest('.view')?.hidden || state.tab !== 'slice' || state.mode !== 'prepare') return;
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const key = e.key.toLowerCase();
      const sel = state.objects.find((x) => x.id === state.selected);
      if (e.key === 'Escape' && state.facePick) {
        e.preventDefault();
        setFacePick(false);
      } else if (e.key === 'Escape' && state.allSelected) {
        e.preventDefault();
        select(null); // back to no part selected
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && sel) {
        e.preventDefault();
        removeObject(sel.id);
      } else if (key === 'r' && sel) {
        sel.rotZ += (e.shiftKey ? -1 : 1) * Math.PI / 2;
        changed();
      } else if (key === 'f' && state.objects.length) {
        setFacePick(!state.facePick); // lay on face
      } else if (key === 'o' && state.objects.length) {
        orientObjects(orientTargets()); // as the Auto orient button
      } else if (key === 'a' && state.objects.length) {
        arrangeAll();
      }
    });

    // ---- start -------------------------------------------------------------------------------------
    // The slicer: ezFDM (jET's OrcaSlicer build and PancakeSlicer), set up once per PC the first time 3D
    // Print opens (main: slicer/ezfdm.js). Nobody installs anything. Hangar has no other slicer.
    let setupRun = null;
    const mb = (n) => `${Math.round(n / 1e6)} MB`;
    function renderSetup(p = {}) {
      const own = state.engine?.own ?? {};
      const failed = p.phase === 'error';
      const pct = p.phase === 'download' && p.total ? Math.min(100, Math.round((p.received / p.total) * 100)) : null;
      const step = {
        start: 'Starting the download…',
        download: pct === null ? 'Downloading…' : `Downloading… ${pct}% (${mb(p.received)} of ${mb(p.total)})`,
        verify: 'Checking the download…',
        unpack: 'Unpacking…',
        done: 'Almost ready…',
      }[p.phase] ?? '';
      engineBadge.replaceChildren(icon(failed ? 'alert' : 'clock'), failed ? 'Slicer not set up' : 'Setting up the slicer');
      noEngine.hidden = false;
      noEngine.replaceChildren(h('div', { class: `notice ${failed ? 'warn' : ''} engine-setup` }, icon(failed ? 'alert' : 'download'),
        h('div', { class: 'notice-body' },
          h('b', {}, failed ? 'Couldn’t set up the slicer' : 'Setting up the slicer (once on this PC)'),
          h('p', {}, failed
            ? p.message
            : `Hangar slices with ezFDM: jET’s build of OrcaSlicer ${own.version ?? ''}, the open-source slicer, with its Bambu Lab printer profiles. It’s downloading it (${mb(own.size ?? 2.2e8)}) and keeps it for this PC. Keep working meanwhile.`),
          !failed && h('div', { class: 'setup-bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(pct ?? 0) },
            h('i', { class: pct === null ? 'busy' : '', style: { width: `${pct ?? 100}%` } })),
          !failed && h('div', { class: 'setup-step' }, step)),
        failed && h('div', { class: 'actions' },
          h('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: () => setUpEngine() }, icon('rotate'), 'Try again'))));
    }
    api.slicer.onSetupProgress((p) => {
      if (setupRun) renderSetup(p);
    });

    function setUpEngine() {
      if (setupRun) return setupRun;
      renderSetup({ phase: 'start' });
      setupRun = api.slicer.setup().then(async () => {
        setupRun = null;
        await loadEngine();
        if (state.catalogue) {
          play('success');
          toast(`The slicer is ready: OrcaSlicer ${state.engine.own?.version ?? ''} with its Bambu Lab profiles.`, { tone: 'success' });
          machineChanged();
          renderResult();
        }
      }, (err) => {
        setupRun = null;
        play('error');
        renderSetup({ phase: 'error', message: err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') });
      });
      return setupRun;
    }

    // Finds the slicer engine and reads its printer / process / filament profiles.
    async function loadEngine() {
      state.engine = await api.slicer.status();
      state.catalogue = null;
      engineBadge.classList.remove('ok');
      noEngine.replaceChildren();
      noEngine.hidden = state.engine.found;
      if (!state.engine.found) {
        setUpEngine();
        return;
      }
      try {
        state.catalogue = await api.slicer.catalogue(state.engine.via === 'ezfdm' ? state.slicerEngine : undefined);
      } catch (err) {
        toast(`Couldn’t read OrcaSlicer’s printer profiles: ${err.message}`, { tone: 'error', timeout: 9000 });
      }
      if (state.catalogue) {
        renderBadge();
        engineBadge.title = state.engine.exe ?? '';
        engineBadge.classList.add('ok');
        const baseField = filamentSchema.fields.find((f) => f.key === 'base');
        baseField.options = state.catalogue.filaments.filter((f) => f.vendor === 'Bambu Lab' || f.name.startsWith('Generic')).map((f) => f.name);
      } else {
        engineBadge.replaceChildren(icon('alert'), 'OrcaSlicer profiles unreadable');
      }
    }

    async function start() {
      renderTabs();
      if (!ctx.resinOnly) await loadEngine();
      await Promise.all(['filaments', 'printers'].map((l) => ctx.store.all(l).catch(() => [])));
      // the last plate's printer, quality, supports, filament … (or the first printer and its defaults)
      restoreLast();
      const { createPlateView } = await import('../slicer/plate-view.js');
      view = await createPlateView(stageWrap, {
        // a click on a body picks its group (every letter of the text); Ctrl or Shift adds it
        onSelect: (id, body, { add = false } = {}) => {
          const obj = state.objects.find((o) => o.id === id);
          select(id, obj && body !== undefined ? groupOf(obj, body) : undefined, { add });
        },
        onMove: (id, x, y) => {
          const o = state.objects.find((x2) => x2.id === id);
          if (!o) return;
          o.x = x;
          o.y = y;
          syncPlate();
        },
        onMoveEnd: () => changed(),
        // build plates side by side: a click on another plate works on it; a part let go on it goes there
        onPlatePick: (i) => (state.slicing ? toast('Wait for the slice to finish, or stop it, before switching plates.', { tone: 'info' }) : showPlate(i)),
        onPlateDrop: (id, i, x, y) => {
          const o = state.objects.find((x2) => x2.id === id);
          if (o) moveToPlate([o], i, { at: { x, y } });
        },
        onContextMenu: (id, at) => contextMenu(id, at),
        // the prime tower, dragged: at = where its front-left corner would go
        onTowerMove: (at) => {
          const t = tower();
          if (!t) return;
          state.tower = clampTower(at, t, towerArea());
          state.towerDragged = true;
          view.setTower(towerView());
          renderObjects();
        },
        onTowerMoveEnd: () => {
          play('click-soft');
          changed();
          if (underTower().size) toast('The prime tower is on a part now: move the part (or Auto arrange, which works around the tower).', { tone: 'warning', timeout: 7000 });
        },
        // a rotation ring dragged: the part turns about the bed's X, Y or Z through its middle
        onRotate: (id, axis, angle) => rotateBy(id, axis, angle),
      });
      // The selected part's rotation rings (X red, Y green, Z blue), as in the resin slicer: drag one to
      // turn the part (5° steps, Shift for 1°). The view shows them only in Prepare, not while picking a
      // face for Lay on face. They were only ever switched on for resin.
      view.setRings(true);
      renderTabs();
      machineChanged();
      restored = true;
      setMode('prepare');
      renderResult();
    }
    start();

    return {
      // 3D Print on screen or not: the list on its tab is told (its New / Updated marks clear when you leave it)
      onShow() {
        sectionShown = true;
        syncLists();
      },
      onHide() {
        sectionShown = false;
        syncLists();
      },
      // kind: 'fdm' | 'resin' | 'laser' skips the question (scripted tests, the Start tab's own buttons).
      // A STEP (what Inventor's Send to jET Hangar hands over) can go to either: the FDM slicer keeps its
      // bodies apart (a logo in a second color), the resin slicer prints them as one mesh (slicer/step-mesh.js).
      // wasOpen: 3D Print was already on screen. With its FDM or resin slicer showing, a part handed over
      // (Inventor's Send to jET Hangar) or dropped loads straight into it, as the Laser section does; from
      // the Start tab, the Filaments list or another section, it still asks which kind.
      async onFiles(files, { kind, wasOpen = false } = {}) {
        if (!files.length) return;
        if (!kind && wasOpen && (state.tab === 'slice' || state.tab === 'resin')) kind = state.tab === 'slice' ? 'fdm' : 'resin';
        const project = [...files].find((f) => /\.jetprint$/i.test(f.name));
        if (project) {
          if (state.tab !== 'slice') { state.tab = 'slice'; renderTabs(); }
          await openProject(api.files.pathFor(project));
          return;
        }
        const chosen = kind ?? (await chooseKind(files.map((f) => f.name)));
        if (!chosen) return;
        if (chosen === 'laser') {
          const laser = ctx.navigate('laser');
          await laser?.onFiles?.(files);
          return;
        }
        if (chosen === 'resin') {
          if (state.tab !== 'resin') setTab('resin');
          await resin.show();
          resin.ingest(await readFiles(files));
          return;
        }
        if (state.tab !== 'slice') {
          state.tab = 'slice';
          renderTabs();
        }
        await ingest(await readFiles(files));
      },
      open(id, list) {
        if (list === 'filaments' || list === 'printers' || list === 'resins') {
          state.tab = list;
          renderTabs();
          const schema = list === 'filaments' ? filamentSchema : list === 'resins' ? resinSchema : printerSchema;
          const entry = ctx.store.peek(list).find((r) => r.id === id);
          if (entry) import('../components/record-editor.js').then(({ openEditor }) => openEditor({ schema, entry, ctx, actions: list === 'filaments' ? calibrateActions : null }));
          return;
        }
        // a model: into the slicer that's open, else the Start tab to pick one
        if (state.tab === 'slice') openModels();
        else if (state.tab === 'resin') resin.open();
        else setTab(ctx.resinOnly ? 'resin' : 'home');
      },
      openModel: (kind) => startKind(kind === 'resin' ? 'resin' : 'fdm', { pick: true }),
      search() {},
      addObjects: (items) => ingest(items),
      // for scripted tests: each part's bodies with their filament slots
      bodies: () => state.objects.map((o) => ({ name: o.name, bodies: partsOf(o).map((b) => ({ name: b.name, color: b.color, filament: b.filament, slot: state.slots[b.filament] ? { team: state.slots[b.filament].team, color: state.slots[b.filament].color, nozzle: state.slots[b.filament].nozzle } : null })) })),
      quick: () => ({ ...state.quick, process: state.process, printerId: state.printerId, slots: state.slots.length }),
      fly: (where = 'printers') => sendOff(where), // the "sent" fold, without sending
      toResin: (ids) => moveToResin(state.objects.filter((o) => ids.includes(o.id))), // FDM → resin without the window (scripted tests)
      pickForResin: (ids) => pickForResin(state.objects.filter((o) => ids.includes(o.id))),
      resinState: () => resin.state(),
      flyAll: (where = 'queue') => sendOffAll(where), // every build plate's fold at once (Queue all), without queueing
      // the resin slicer (for scripted tests): tab('resin') opens it
      tab: (id) => ((id === 'queue' || id === 'history') && !ctx.shop?.ok() ? setTab('printers') : setTab(id)),
      printersBoard: () => board, // for scripted tests: setSimple(on), isSimple(), busy()
      resin,
      state: () => ({ tab: state.tab, objects: state.objects.length, slots: state.slots.length, machine: machine()?.name, process: state.process, job: state.job ? { seconds: state.job.seconds, grams: state.job.info?.grams } : null, mode: state.mode, layers: state.preview?.layers.length ?? 0 }),
      slice: () => doSlice(),
      // a sliced plate already on this PC (e.g. from queue.adopt) in the preview, as if just sliced
      showSliced: async (job, slots) => { state.job = { ...job, slots }; await loadPreview(); setMode('preview'); return state.preview.layers.length; },
      projectOf: () => projectOf(),
      applyProject: (p) => applyProject(p),
      openProject: (file) => openProject(file),
      saveProject: () => saveProject(),
      setPrinterModel: (model) => choosePrinter(`m:${model}`),
      addSlot: () => addSlot(),
      setObjectFilament: (index, slot) => { state.objects[index].filament = slot; changed(); },
      // for scripted tests: the plate's parts and the 3D view
      parts: () => state.objects.map((o) => ({ id: o.id, name: o.name, x: o.x, y: o.y, rotZ: +o.rotZ.toFixed(3), size: o.size.map((v) => +(v * o.scale).toFixed(1)) })),
      select: (id, bodies) => select(id, bodies),
      selection: () => ({ selected: state.selected, all: state.allSelected, lit: [...el.querySelectorAll('.obj-list .obj.on')].length }),
      // calibration (for scripted tests): the window, what's on the plate, and what's waiting to be picked
      openCalibrate: (id, opts) => openCalibrate(id, opts),
      calibration: () => (state.calibration ? { ...state.calibration } : null),
      pendingCalibration: (id) => platesOf(id),
      objectSettings: () => state.objects.map((o) => ({ name: o.name, settings: o.settings ?? null, tower: Boolean(o.tower) })),
      // Print settings › All settings: open it, the plate's own settings, and the last slice's id
      allSettings: (tab) => openAllSettings(tab),
      custom: () => ({ ...state.custom }),
      jobId: () => state.job?.id ?? null,
      screenOf: (x, y, z) => view?.screenOf(x, y, z),
      layOnFace: (on) => setFacePick(on),
      restPlanes: () => view?.restPlanes(),
      // the right-click menu, copies, Reload from disk and where each part came from
      menu: (id, clientX, clientY) => contextMenu(id, { clientX, clientY }),
      copies: (id, n, fill = false) => addCopies(state.objects.find((o) => o.id === id), n, { fill }),
      reload: (id) => reloadFromDisk(state.objects.find((o) => o.id === id)),
      sources: () => state.objects.map((o) => o.source ?? null),
      arrange: () => arrangeAll(),
      // the Recent tab (open(), close()) and what a drop on the plate does: a file at a bed point
      recent: () => recent,
      addFile: (file, at) => addFile(file, { at }),
      dropAt: (file, clientX, clientY) => addFile(file, { at: view?.bedAt(clientX, clientY) }),
      pauses: () => ({ pauses: state.pauses, drop: state.pauseDrop, job: state.job?.pauses ?? null }),
      // the prime tower: where it stands (null: one filament), which parts it's on
      tower: () => { const t = tower(); return t ? { x: t.x, y: t.y, w: t.w, d: t.d, dragged: state.towerDragged, under: [...underTower()] } : null; },
      // the box the preview's toolpaths of one feature cover ('Prime tower'), in bed mm
      featureBox: (name) => {
        const p = state.preview;
        const f = FEATURE_NAMES.indexOf(name);
        if (!p || f < 0) return null;
        let b = null;
        for (let i = 0; i < p.features.length; i += 1) {
          if (p.features[i] !== f) continue;
          for (const k of [0, 3]) {
            const x = p.positions[i * 6 + k];
            const y = p.positions[i * 6 + k + 1];
            b = b ? { minX: Math.min(b.minX, x), maxX: Math.max(b.maxX, x), minY: Math.min(b.minY, y), maxY: Math.max(b.maxY, y) } : { minX: x, maxX: x, minY: y, maxY: y };
          }
        }
        return b && Object.fromEntries(Object.entries(b).map(([k, v]) => [k, Math.round(v * 10) / 10]));
      },
      // the nozzle each sliced filament printed with (the G-code's map) and the slots it was sliced from
      sliced: () => ({ filamentMap: state.job?.filamentMap ?? null, slots: (state.job?.slots ?? []).map((s) => ({ family: s.family, nozzle: s.nozzle, tray: s.tray })) }),
    };
  },
};

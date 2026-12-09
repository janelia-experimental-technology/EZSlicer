// 3D Print → Resin: Hangar's resin slicer for the team's Elegoo Jupiter and Mars 5 Ultra, on top
// of EZSlicer's engine (github.com/janelia-experimental-technology/EZSlicer, main: resin/service.js). Same layout as
// the FDM slicer: printer, approved resin and supports on the left; the plate in 3D in the middle
// (supports appear as you place parts); the parts, result and Slice on the right. After slicing,
// Preview walks through the actual layer images the printer will show.
import { fill, h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { choiceDialog, hasOpenLayer, openModal, openPopover, toast } from '../ui/popups.js';
import { flyPlane } from '../ui/fx.js';
import { play } from '../core/sounds.js';
import { extOf, plural, timeAgo } from '../core/format.js';
import { onThemeChange } from '../core/theme.js';
import { localResins, localResinSupports, resins as resinSchema } from '../core/schemas.js';
import { arrange, baked, duplicate, footprint, layOnFace, makeObject, parseOBJ, placeNear, tilt, withMesh } from './plate.js';
import { resinOrient } from './resin-orient.js';
import { DRAG_TYPE, mountRecentDock } from './recent-models.js';
import { RESIN_PRINTERS, SUPPORT_BASES, SUPPORT_PRESETS, autoCandidates, engineRequest, supportRequest, isTesting, pickSupport, pickable, pixelUm, previewScale, printSeconds, printerById, printerByName, resinLabel, resinSettings, supportChoices, supportSettings } from './resin-printers.js';
import { PEEL_GRADIENT, holesObject, layerObject, peelPartObject, pullAt, skatePull, supportsObject } from './resin-supports.js';
import { followParts, poseOf, tagParts } from './plan-follow.js';
import { openResinSend, resinSendBlocked } from '../components/resin-send.js';
import { asOneMesh } from './step-mesh.js';
import { addToQueue } from '../components/print-queue.js';
import { showsPicture } from '../components/field-picture.js';
import { SUPPORT_PICTURES } from './support-pictures.js';

const DEG = Math.PI / 180;
const MODEL_COLOR = '#b9a7f2';
const SUPPORT_COLOR = '#8fd8c9';
// a support setting's picture beside it while it's pointed at (support-pictures.js)
const pictured = (el, key, label) => {
  if (SUPPORT_PICTURES[key]) showsPicture(el, SUPPORT_PICTURES[key], label);
  return el;
};
const CHECK_DELAY_MS = 650; // without supports: the floating-parts check, a moment after a change
const clean = (msg) => String(msg ?? '').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const degrees = (rad) => Math.round((((rad / DEG) % 360) + 540) % 360 - 180);
const MODEL_FILES = ['.stl', '.step', '.stp', '.3mf', '.obj'];
const f32 = (p) => (p instanceof Float32Array ? p : new Float32Array(p));

function duration(seconds) {
  const m = Math.round(seconds / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

// remembered per PC (the last printer, resin and supports used)
const remember = {
  get(key, fallback) {
    try {
      const v = localStorage.getItem(`hangar.resin.${key}`);
      return v === null ? fallback : JSON.parse(v);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(`hangar.resin.${key}`, JSON.stringify(value));
    } catch {
      // not kept
    }
  },
};

// toFdm(files, meshes): put parts on the FDM plate instead (Move to FDM): files are paths to read again, meshes
// { name, positions } for parts that weren't opened from a file; resolves to how many it took
export function mountResinSlicer(pane, ctx, { isActive = () => true, openResins = () => {}, openSupports = () => {}, toFdm = null } = {}) {
  const api = ctx.api;
  const state = {
    engine: null,
    printerId: printerById(remember.get('printer', 'jupiter')) ? remember.get('printer', 'jupiter') : 'jupiter',
    resinId: remember.get('resin', null),
    // what the parts stand on: a skate unless changed (every print with supports needs one)
    supports: { preset: 'normal', lift: SUPPORT_PRESETS.normal.modelLift, base: 'skate', ...remember.get('supports', {}) },
    // hollowing (EZSlicer 0.6.5): a shell, gyroid infill inside it, drain holes; off unless turned on
    hollow: { enabled: false, wall: 2, infill: 'gyroid', cell: 8, infillWall: 0.8, drain: true, drainDiameter: 3, ...remember.get('hollow', {}) },
    // without supports: bits of the parts that would start in mid-air (engine's island check)
    floating: null, // { version, count } once checked
    layerMain: false, // the layer picture big in the middle, the 3D view small in the corner
    objects: [],
    selected: null,
    facePick: false,
    mode: 'prepare',
    version: 0, // goes up with every change; a plan or a slice remembers the one it was made for
    plan: null,
    planVersion: -1,
    // the parts' poses when the plan was made, and what else it was made for (plan-follow.js: moving
    // or turning a part moves its supports; tipping it drops them)
    planPoses: null,
    planKey: '',
    // the parts picked for the Supports card (Ctrl / Shift click adds); none: the card sets every part
    picked: new Set(),
    // what Auto kept for each part on Auto: id -> { id, name, stress, holds, limit, tried } (or { unknown })
    autoPicks: new Map(),
    planning: false,
    planError: '',
    job: null,
    jobVersion: -1,
    slicing: false,
    percent: 0,
    layer: 0,
  };
  let view = null;
  let planTimer = null;

  const printer = () => printerById(state.printerId) ?? RESIN_PRINTERS[0];
  const bed = () => ({ width: printer().sizeX, depth: printer().sizeY, height: printer().sizeZ, exclude: [] });
  // the approved resins first, then the ones still being tested (picked with a warning), then this PC's copies
  const isLocal = (r) => Boolean(r?.local);
  const localResinsHere = () => ctx.store.peek('resins-local').filter((r) => printerByName(r.printer)?.id === printer().id)
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const choices = () => [...pickable(ctx.store.peek('resins'), printer()), ...localResinsHere()];
  // the team's support profiles (on jetliquid, or the last copy of them), then this PC's own
  const supportList = () => supportChoices(ctx.store.peek('resin-supports'), ctx.store.peek('resin-supports-local'));
  // ---- supports per part ----
  // Each part has its own choice: 'none', 'auto' or a profile's id (o.supportChoice; a part from before
  // takes the last choice, state.supports.preset, which new parts take too).
  const choiceOf = (o) => o.supportChoice ?? state.supports.preset;
  // the parts the Supports card sets: the picked ones, else all of them
  const targets = () => {
    const sel = state.objects.filter((o) => state.picked.has(o.id));
    return sel.length ? sel : state.objects;
  };
  // the targets' choice, or 'mixed' when they differ
  const targetChoice = () => {
    if (!state.objects.length) return state.supports.preset;
    const set = new Set(targets().map(choiceOf));
    return set.size === 1 ? [...set][0] : 'mixed';
  };
  const autoOn = () => targetChoice() === 'auto';
  // the profile a part prints with: its own, or what Auto kept for it (null: none, or not decided yet)
  const partProfile = (o) => {
    const c = choiceOf(o);
    if (c === 'none') return null;
    if (c === 'auto') return autoCandidates(supportList()).find((p) => p.id === state.autoPicks.get(o.id)?.id) ?? null;
    return pickSupport(supportList(), c);
  };
  // the plate's profile (its base, lift and the rest that's one per plate): the last choice when that's
  // a profile, else the first part's, else Normal
  const supportProfile = () => {
    if (!supportsOn()) return null;
    const last = state.supports.preset;
    if (last !== 'none' && last !== 'auto') return pickSupport(supportList(), last);
    for (const o of state.objects) {
      const p = partProfile(o);
      if (p) return p;
    }
    return pickSupport(supportList(), 'normal');
  };
  // whether the parts need supports of their own (they differ, or Auto picks per part)
  const perPart = () => state.objects.some((o) => choiceOf(o) === 'auto') || new Set(state.objects.map(choiceOf)).size > 1;
  const supportProblems = () => (supportProfile() ? supportSettings(supportProfile()).problems : []);
  // where the profiles came from: { resins: { source: 'live' | 'share' | 'copy' | 'built-in', at, denied }, supports, canApprove }
  let profileStatus = null;
  const refreshStatus = async () => {
    profileStatus = (await api.profiles?.status?.().catch(() => null)) ?? null;
  };
  const canApprove = () => Boolean(profileStatus?.canApprove);
  const resin = () => choices().find((r) => r.id === state.resinId) ?? choices()[0] ?? null;
  const settings = () => (resin() ? resinSettings(resin(), printer()) : { values: {}, problems: ['No resin for this printer.'] });
  const supportsOn = () => (state.objects.length ? state.objects.some((o) => choiceOf(o) !== 'none') : state.supports.preset !== 'none');
  const planCurrent = () => Boolean(state.plan) && state.planVersion === state.version;
  // what a plan depends on besides where the parts are: the support settings, the printer, the layer height
  const planKey = () => JSON.stringify([printer().id, settings().values?.layerHeight ?? null, supportRequest(state.supports, supportProfile()), hollowRequest(),
    state.objects.map((o) => [o.id, choiceOf(o), state.autoPicks.get(o.id)?.id ?? null])]);
  // what the engine gets for hollowing, or null when it's off
  const hollowRequest = () => {
    const x = state.hollow;
    if (!x.enabled) return null;
    return { enabled: true, wallThickness: x.wall, infill: x.infill, infillCell: x.cell, infillWall: x.infillWall, drainHoles: x.drain, drainDiameter: x.drainDiameter };
  };
  const jobCurrent = () => Boolean(state.job) && state.jobVersion === state.version;
  // how far the parts sit above the plate (the supports' height)
  const lift = () => {
    if (!supportsOn()) return 0;
    if (planCurrent()) return state.plan.materialLiftMm ?? 0;
    return state.supports.lift;
  };
  const modelColor = () => resin()?.color || MODEL_COLOR;

  // ---- layout ----------------------------------------------------------------------------------
  const left = h('div', { class: 'slicer-col' });
  const stageWrap = h('div', { class: 'slicer-stage resin-stage' });
  const right = h('div', { class: 'slicer-col' });
  const stageTools = h('div', { class: 'stage-tools' });
  const objectTools = h('div', { class: 'object-tools' });
  const planBadge = h('div', { class: 'resin-plan', hidden: true });
  // the Peel view's key: which colour is how many supports per cm²
  const peelKey = h('div', { class: 'peel-key', hidden: true });
  const layerBox = h('div', { class: 'layer-box', hidden: true });
  // the layer image itself, turned to match the 3D view from above (its first row is the front edge)
  // Click it (or the small 3D view, once swapped) to swap the layer picture and the 3D view.
  const layerImg = h('img', { class: 'resin-layer-img', alt: 'This layer’s image, seen from above', title: 'This layer’s image, seen from above. Click to swap it with the 3D view.', hidden: true, onclick: () => swapLayerView() });
  function swapLayerView(main = !state.layerMain) {
    state.layerMain = main && state.mode === 'preview';
    stageWrap.classList.toggle('layer-main', state.layerMain);
    layerImg.title = state.layerMain ? 'The layer the printer shows. Click to swap back to the 3D view.' : 'This layer’s image, seen from above. Click to swap it with the 3D view.';
    play('click-soft');
  }
  // while swapped, a click on the small 3D view swaps back (not a pick on the plate)
  stageWrap.addEventListener('pointerdown', (e) => {
    if (state.layerMain && e.target instanceof HTMLCanvasElement && e.target.parentElement === stageWrap) {
      e.stopPropagation();
      e.preventDefault();
      swapLayerView(false);
    }
  }, true);
  const dropHint = h('div', { class: 'dropzone stage-drop' }, icon('upload'), h('b', {}, 'Drop STL, 3MF or OBJ files here'), h('span', {}, 'or'),
    h('div', { class: 'actions' }, h('button', { class: 'btn btn-primary', type: 'button', onclick: () => openModels() }, icon('file'), 'Open models…')));
  stageWrap.append(dropHint, stageTools, objectTools, planBadge, peelKey, layerBox, layerImg);
  const setupBox = h('div', { hidden: true });
  pane.classList.add('resin-pane');
  pane.append(setupBox, h('div', { class: 'slicer' }, left, stageWrap, right));

  const printerCard = h('section', { class: 'panel sl-card' });
  const resinCard = h('section', { class: 'panel sl-card' });
  const supportCard = h('section', { class: 'panel sl-card' });
  const hollowCard = h('section', { class: 'panel sl-card' });
  left.append(printerCard, resinCard, supportCard, hollowCard);
  const objectsCard = h('section', { class: 'panel sl-card' });
  const resultCard = h('section', { class: 'panel sl-card' });
  const sliceBtn = h('button', { class: 'btn btn-primary slice-btn', type: 'button', onclick: () => doSlice() });
  // supports are made when asked for, not after every change
  const supportBtn = h('button', { class: 'btn slice-btn support-btn', type: 'button', onclick: () => generateSupports() });
  right.append(objectsCard, resultCard, supportBtn, sliceBtn);
  // Recent STL and STEP files on this PC, docked at the bottom as on the FDM plate: drag one onto the
  // plate (it lands where it's dropped), or click it
  mountRecentDock(right, { api, onAdd: (file) => addFile(file) });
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
  const card = (target, title, ic, ...content) => target.replaceChildren(h('h3', {}, icon(ic), title), ...content.flat().filter(Boolean));

  // ---- printer -----------------------------------------------------------------------------------
  function renderPrinter() {
    const p = printer();
    card(printerCard, 'Printer', 'print',
      h('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Printer' }, RESIN_PRINTERS.map((x) => h('button', {
        type: 'button',
        class: x.id === p.id ? 'on' : '',
        role: 'radio',
        'aria-checked': String(x.id === p.id),
        onclick: () => choosePrinter(x.id),
      }, x.short))),
      h('div', { class: 'resin-spec faint' },
        h('span', {}, `${p.sizeX.toFixed(1)} × ${p.sizeY.toFixed(1)} × ${p.sizeZ} mm`),
        h('span', {}, `${p.screen} · ${pixelUm(p)} µm pixels`),
        h('span', {}, `Saves .${p.format}${p.release === 'tilt' ? ' · tilt release' : ''}`)));
  }

  function choosePrinter(id) {
    if (id === state.printerId) return;
    state.printerId = id;
    remember.set('printer', id);
    state.resinId = remember.get(`resin.${id}`, null);
    play('click-soft');
    view?.setBed(bed());
    renderPrinter();
    renderResin();
    changed();
  }

  // ---- the team's profiles: read-only when jetliquid can't be reached ------------------------------
  function sourceNote(kind) {
    const st = profileStatus?.[kind];
    if (!st || st.source === 'live') return null;
    const when = st.at ? ` from ${timeAgo(st.at)}` : '';
    const text = st.denied
      ? `Showing the team’s copy${when}: changing the team’s profiles takes a jET Roles staff role. Your own copies on this PC still work.`
      : st.source === 'built-in'
        ? 'Hangar hasn’t reached jetliquid yet, so these are the starting profiles, read-only.'
        : `jetliquid can’t be reached: the team’s profiles as they were${when}, read-only.`;
    return h('div', { class: 'resin-source faint', title: st.error || '' }, icon('alert'), h('span', {}, text));
  }

  // Copy a team profile to this PC, to change it for yourself (and maybe propose it back).
  async function copyToPc(kind, entry) {
    const { openEditor } = await import('../components/record-editor.js');
    const { id, status, createdAt, createdBy, updatedAt, updatedBy, approvedBy, approvedAt, builtIn, previous, replaces, proposedBy, proposedAt, local, proposedAs, ...rest } = entry;
    // which team profile it would replace when proposed: an approved one itself, a tested one what it replaces
    const copiedFrom = local ? entry.copiedFrom ?? '' : status === 'Approved' ? id : replaces ?? '';
    openEditor({
      schema: kind === 'resins' ? localResins : localResinSupports,
      prefill: { ...rest, name: `${entry.name} (my copy)` },
      keep: { ...rest, copiedFrom },
      ctx,
      onSaved: (saved) => {
        if (kind === 'resins') {
          state.resinId = saved.id;
          remember.set(`resin.${state.printerId}`, saved.id);
        } else {
          state.supports.preset = saved.id;
          remember.set('supports', state.supports);
        }
        changed();
      },
    });
    toast('Your copy stays on this PC. Propose it to the team when it prints well.', { iconName: 'info' });
  }

  async function editLocal(kind, entry) {
    const { openEditor } = await import('../components/record-editor.js');
    openEditor({ schema: kind === 'resins' ? localResins : localResinSupports, entry, ctx });
  }

  async function propose(kind, entry) {
    const result = await api.profiles.propose(kind, entry.id);
    if (!result?.ok) {
      play('error');
      toast(result?.message ?? 'It couldn’t be proposed.', { tone: 'warning', timeout: 9000 });
      return result;
    }
    play('success');
    toast(`“${entry.name}” is on jetliquid as Testing. Staff can approve it${entry.copiedFrom ? ' to replace the one you copied' : ''}.`, { tone: 'success', timeout: 7000 });
    return result;
  }

  async function approve(kind, entry) {
    const list = kind === 'resins' ? ctx.store.peek('resins') : ctx.store.peek('resin-supports');
    const target = entry.replaces ? list.find((r) => r.id === entry.replaces && r.status === 'Approved') : null;
    let replace = '';
    if (target) {
      const choice = await choiceDialog({
        title: `Approve “${entry.name}”`,
        iconName: 'check',
        message: `${entry.proposedBy || 'A teammate'} proposed it as a new version of “${target.name}”. Replacing gives everyone using “${target.name}” these settings.`,
        choices: [
          { label: 'Cancel', value: null, ghost: true },
          { label: 'Approve as its own', value: 'own' },
          { label: `Replace “${target.name}”`, value: 'replace', primary: true },
        ],
      });
      if (!choice) return null;
      if (choice === 'replace') replace = target.id;
    }
    const result = await api.profiles.approve(kind, entry.id, { replace });
    if (!result?.ok) {
      play('error');
      toast(result?.message ?? 'It couldn’t be approved.', { tone: 'warning', timeout: 9000 });
      return result;
    }
    play('success');
    if (kind === 'resins' && replace) state.resinId = replace;
    if (kind === 'supports' && replace) {
      state.supports.preset = replace;
      remember.set('supports', state.supports);
    }
    toast(replace ? `“${target.name}” now has the new settings, for everyone.` : `“${entry.name}” is approved: everyone gets it now.`, { tone: 'success', timeout: 7000 });
    return result;
  }

  const actionRow = (...buttons) => {
    const shown = buttons.filter(Boolean);
    return shown.length ? h('div', { class: 'resin-actions' }, shown) : null;
  };
  const linkBtn = (label, title, onclick) => h('button', { class: 'link-btn', type: 'button', title, onclick }, label);

  // ---- resin -------------------------------------------------------------------------------------
  function renderResin() {
    const p = printer();
    const list = choices();
    const r = resin();
    if (!list.length) {
      card(resinCard, 'Resin', 'droplet',
        h('div', { class: 'notice warn result-warn' }, icon('alert'), h('div', { class: 'notice-body' },
          h('p', {}, h('b', {}, `No approved resin for the ${p.short} yet.`)))),
        h('button', { class: 'btn btn-sm', type: 'button', onclick: () => addResin() }, icon('plus'), `Add a resin for the ${p.short}`),
        h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => openResins() }, icon('list'), 'Team resins'));
      return;
    }
    const { values, problems } = settings();
    const chip = (text, title) => h('span', { class: 'chip', title }, text);
    const option = (x) => h('option', { value: x.id, selected: x.id === r?.id }, `${resinLabel(x)}${isTesting(x) ? ' (testing)' : isLocal(x) ? ' (this PC)' : ''}`);
    const ok = list.filter((x) => !isTesting(x) && !isLocal(x));
    const testing = list.filter((x) => isTesting(x));
    const mine = list.filter((x) => isLocal(x));
    card(resinCard, 'Resin', 'droplet',
      h('div', { class: 'field' }, h('select', {
        class: 'select',
        'aria-label': 'Resin',
        onchange: (e) => {
          state.resinId = e.target.value;
          remember.set('resin', state.resinId);
          remember.set(`resin.${state.printerId}`, state.resinId);
          const now = resin();
          if (isTesting(now)) {
            play('warning');
            toast(`${resinLabel(now)} isn’t approved yet: the team is still testing it on the ${p.short}. Check the print.`, { tone: 'warning', timeout: 7000 });
          } else play('click-soft');
          renderResin();
          changed();
        },
      },
      testing.length || mine.length ? [
        ok.length && h('optgroup', { label: 'Approved' }, ok.map(option)),
        testing.length && h('optgroup', { label: 'Still testing: not approved yet' }, testing.map(option)),
        mine.length && h('optgroup', { label: 'Your copies on this PC' }, mine.map(option)),
      ] : list.map(option))),
      isLocal(r) && h('div', { class: 'notice warn result-warn resin-testing' }, icon('alert'), h('div', { class: 'notice-body' },
        h('p', {}, h('b', {}, 'Your copy, on this PC only. '), r.proposedAs ? 'You proposed it to the team; it’s used here as you saved it.' : 'Not the team’s approved settings: propose it once it prints well.'))),
      isTesting(r) && h('div', { class: 'notice warn result-warn resin-testing' }, icon('alert'), h('div', { class: 'notice-body' },
        h('p', {}, h('b', {}, 'Not approved yet. '), `The team is still testing ${resinLabel(r)} on the ${p.short}, so these settings may not print well. Check the print, and set it to Approved in Team resins once it works.`))),
      problems.length
        ? h('div', { class: 'notice warn result-warn' }, icon('alert'), h('div', { class: 'notice-body' }, h('p', {}, h('b', {}, 'These settings can’t be used: '), problems.join(' '))))
        : h('div', { class: 'resin-chips' },
          chip(`${values.layerHeight} mm layers`, 'Layer height'),
          chip(`${values.exposure} s`, 'Exposure per layer'),
          chip(`bottom ${values.bottomExposure} s × ${values.bottomLayers}`, 'Bottom exposure × bottom layers'),
          values.liftDistance !== undefined && chip(`lift ${values.liftDistance} mm @ ${values.liftSpeed ?? '–'}`, 'Lift distance @ mm/min'),
          values.waitAfterRetract !== undefined && chip(`wait ${values.waitAfterRetract} s`, 'Wait before each exposure')),
      h('div', { class: 'resin-meta faint' },
        r.testedBy ? `Tested by ${r.testedBy}. ` : '',
        h('button', { class: 'link-btn', type: 'button', onclick: () => openResin(r) }, problems.length ? 'Fix these settings' : isLocal(r) ? 'Change my copy' : 'See or change these settings')),
      actionRow(
        !isLocal(r) && linkBtn('Copy to this PC', 'Your own copy of these settings, on this PC only', () => copyToPc('resins', r)),
        isLocal(r) && linkBtn(r.proposedAs ? 'Propose again' : 'Propose to the team', 'Put it on jetliquid as Testing, for staff to approve', () => propose('resins', r)),
        isTesting(r) && canApprove() && linkBtn('Approve', 'Make it the team’s approved settings: everyone gets them', () => approve('resins', r))),
      sourceNote('resins'));
  }

  async function openResin(r) {
    if (isLocal(r)) return editLocal('resins', r);
    const { openEditor } = await import('../components/record-editor.js');
    openEditor({ schema: resinSchema, entry: r, ctx });
  }

  async function addResin() {
    const p = printer();
    const { openEditor } = await import('../components/record-editor.js');
    openEditor({ schema: resinSchema, prefill: { printer: p.name, status: 'Testing', ...p.defaults }, ctx });
    toast(`Set it to Approved once a test print on the ${p.short} has worked.`, { iconName: 'info' });
  }

  // ---- supports ----------------------------------------------------------------------------------
  function renderSupports() {
    const s = state.supports;
    const groups = supportList();
    // what the card shows: the picked parts' (or all parts') choice; 'mixed' when they differ
    const tc = targetChoice();
    const preset = tc === 'none' || tc === 'auto' || tc === 'mixed' ? null : pickSupport(groups, tc);
    // set the choice on the card's parts (and remember it for new ones)
    const setChoice = (id) => {
      for (const o of targets()) o.supportChoice = id;
      s.preset = id;
    };
    const pick = (p) => {
      const id = p ? p.id : 'none';
      if (tc === id) return;
      setChoice(id);
      if (p) s.lift = supportSettings(p).values.modelLift;
      remember.set('supports', s);
      if (p?.status === 'Testing') {
        play('warning');
        toast(`${p.name} isn’t approved yet: the team is still testing it. Check the print.`, { tone: 'warning', timeout: 7000 });
      } else play('click-soft');
      changed();
    };
    const pickAuto = () => {
      if (autoOn()) return;
      setChoice('auto');
      remember.set('supports', s);
      play('click-soft');
      changed();
    };
    // the approved ones as buttons (up to four), anything else in a list beside them
    const inSeg = groups.approved.slice(0, 4);
    const more = [...groups.approved.slice(4), ...groups.testing, ...groups.local];
    const moreGroups = [
      ['Approved', groups.approved.slice(4)],
      ['Still testing: not approved yet', groups.testing],
      ['Your copies on this PC', groups.local],
    ].filter(([, rows]) => rows.length);
    const offSeg = !autoOn() && Boolean(preset) && !inSeg.some((p) => p.id === preset.id);
    const moreSelect = more.length > 0 && h('div', { class: 'field resin-more' }, h('select', {
      class: `select${offSeg ? ' on' : ''}`,
      'aria-label': 'More support profiles',
      onchange: (e) => pick(more.find((p) => p.id === e.target.value) ?? null),
    }, h('option', { value: '', selected: !offSeg, disabled: true }, `More profiles (${more.length})…`),
    moreGroups.map(([label, rows]) => h('optgroup', { label }, rows.map((p) => h('option', { value: p.id, selected: preset?.id === p.id }, `${p.name}${p.status === 'Testing' ? ' (testing)' : p.local ? ' (this PC)' : ''}`))))));
    const sp = supportProblems();
    const liftInput = h('input', {
      class: 'input', type: 'number', min: '0', max: '30', step: '0.5', value: String(s.lift), disabled: !supportsOn(), 'aria-label': 'Raise the parts by, mm',
      onchange: (e) => {
        s.lift = Math.max(0, Math.min(30, Number(e.target.value) || 0));
        e.target.value = s.lift;
        remember.set('supports', s);
        changed();
      },
    });
    const report = planCurrent() ? state.plan.report : null;
    const floats = floatingCount();
    const status = !supportsOn()
      ? (floats > 0
        ? h('span', { class: 'status bad' }, h('span', { class: 'status-dot' }), `${plural(floats, 'bit')} would start in mid-air: add supports`)
        : h('span', { class: 'faint' }, 'Parts sit right on the plate.'))
      : !state.objects.length ? h('span', { class: 'faint' }, 'Add a part, then generate supports.')
        : !resin() || settings().problems.length ? h('span', { class: 'faint' }, 'Set the resin, then generate supports.')
        : state.planning ? h('span', { class: 'status' }, h('span', { class: 'status-dot pulse-dot' }), 'Generating supports…')
          : state.planError ? h('span', { class: 'status bad' }, h('span', { class: 'status-dot' }), state.planError)
            : planCurrent() ? h('span', { class: 'status ok' }, h('span', { class: 'status-dot' }), `${plural(state.plan.supportCount ?? 0, 'support')}${state.plan.braces?.length ? `, ${plural(state.plan.braces.length, 'brace')}` : ''}${state.plan.raft ? `, ${state.plan.raft.type}` : ''}`)
              : state.plan ? h('span', { class: 'status warn' }, h('span', { class: 'status-dot' }), 'The plate changed: generate supports again.')
                : h('span', { class: 'faint' }, 'Generate supports when the parts are placed.');
    const baseSeg = supportsOn() && h('div', { class: 'field-row resin-base' }, h('label', {}, 'Stands on'),
      h('div', { class: 'seg seg-sm', role: 'radiogroup', 'aria-label': 'What the supports stand on' }, Object.entries(SUPPORT_BASES).map(([k, v]) => h('button', {
        type: 'button',
        class: (s.base ?? 'skate') === k ? 'on' : '',
        role: 'radio',
        'aria-checked': String((s.base ?? 'skate') === k),
        title: v.hint,
        onclick: () => {
          if (s.base === k) return;
          s.base = k;
          remember.set('supports', s);
          play('click-soft');
          changed();
        },
      }, v.label))));
    card(supportCard, 'Supports', 'layers',
      h('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Support profile' },
        ['none', 'auto', ...inSeg].map((p) => {
          const auto = p === 'auto';
          const none = p === 'none';
          const on = auto ? tc === 'auto' : none ? tc === 'none' : tc === p.id;
          return h('button', {
            type: 'button',
            class: on ? 'on' : '',
            role: 'radio',
            'aria-checked': String(on),
            dataset: { profile: auto ? 'auto' : none ? 'none' : p.id },
            title: auto ? 'Let each part decide: the lightest of the team’s profiles whose tips hold its biggest layer’s peel' : none ? 'Print straight on the plate' : p.hint || p.name,
            onclick: () => (auto ? pickAuto() : pick(none ? null : p)),
          }, auto ? 'Auto' : none ? 'None' : p.name);
        })),
      moreSelect,
      // which parts the card sets, and when they differ
      state.objects.length > 1 && h('p', { class: 'faint resin-hint resin-targets' }, state.picked.size && targets().length < state.objects.length
        ? `For the ${plural(targets().length, 'picked part')} (Ctrl or Shift click picks more).`
        : 'For every part on the plate: click one in the list (Ctrl or Shift for more) to give it its own.'),
      tc === 'mixed' && h('p', { class: 'resin-mixed' }, h('b', {}, 'Mixed: '), mixedSummary(), '. Pick one to set them all.'),
      autoOn() && autoNote(),
      !autoOn() && preset && h('p', { class: 'faint resin-hint' }, preset.hint),
      preset?.status === 'Testing' && h('div', { class: 'notice warn result-warn resin-testing' }, icon('alert'), h('div', { class: 'notice-body' },
        h('p', {}, h('b', {}, 'Not approved yet. '), `The team is still testing ${preset.name}${preset.proposedBy ? ` (proposed by ${preset.proposedBy})` : ''}: check the print.`))),
      preset?.local && h('div', { class: 'notice warn result-warn resin-testing' }, icon('alert'), h('div', { class: 'notice-body' },
        h('p', {}, h('b', {}, 'Your copy, on this PC only. '), preset.proposedAs ? 'You proposed it to the team.' : 'Propose it to the team once it prints well.'))),
      sp.length > 0 && h('div', { class: 'notice warn result-warn' }, icon('alert'), h('div', { class: 'notice-body' }, h('p', {}, h('b', {}, 'This profile can’t be used: '), sp.join(' ')))),
      pictured(h('div', { class: 'field-row resin-lift' }, h('label', {}, 'Raise parts by'), h('div', { class: 'num' }, liftInput, h('span', { class: 'faint' }, 'mm'))), 'modelLift', 'Raise parts by'),
      baseSeg && pictured(baseSeg, 'bedInterface', 'Stands on'),
      supportsOn() && h('label', { class: 'check resin-trees', title: 'Posts stand straight under a knee instead of leaning all the way to the plate, merge into thick trunks, and are made stiff where they\u2019d be long and thin. Off: the classic supports.' },
        h('input', { type: 'checkbox', checked: Boolean(s.trees), onchange: (e) => {
          s.trees = e.target.checked;
          remember.set('supports', s);
          play('click-soft');
          changed();
        } }), 'Tree supports (posts merge into trunks)'),
      supportsOn() && (s.base ?? 'skate') === 'skate' && h('label', { class: 'check resin-logo', title: 'The jET paper plane, a few layers high, in a pattern on the skate\u2019s floor between the supports' },
        h('input', { type: 'checkbox', checked: s.logo !== false, onchange: (e) => {
          s.logo = e.target.checked;
          remember.set('supports', s);
          play('click-soft');
          changed();
        } }), 'jET planes on the skate'),
      h('div', { class: 'resin-plan-status' }, status),
      report?.residualIslandCount > 0 && h('div', { class: 'notice warn result-warn' }, icon('alert'), h('div', { class: 'notice-body' }, h('p', {}, `${plural(report.residualIslandCount, 'spot')} may still print without support. Tilt the part or use Heavy.`))),
      report?.suctionCupCount > 0 && h('div', { class: 'notice warn result-warn' }, icon('alert'), h('div', { class: 'notice-body' }, h('p', {}, `${plural(report.suctionCupCount, 'cup-shaped hollow')} facing the screen: ${report.suctionCupCount === 1 ? 'it' : 'they'} pull on every layer. Tilt the part or add a drain hole.`))),
      actionRow(
        preset && !preset.local && linkBtn('Copy to this PC', 'Your own copy of this profile, to change for yourself', () => copyToPc('supports', preset)),
        preset?.local && linkBtn('Change my copy', 'Change your copy on this PC', () => editLocal('supports', preset)),
        preset?.local && linkBtn(preset.proposedAs ? 'Propose again' : 'Propose to the team', 'Put it on jetliquid as Testing, for staff to approve', () => propose('supports', preset)),
        preset?.status === 'Testing' && canApprove() && linkBtn('Approve', 'Make it one of the team’s approved profiles', () => approve('supports', preset)),
        linkBtn('Team profiles', 'The team’s support profiles on jetliquid', () => openSupports())),
      sourceNote('supports'));
  }

  // Supports are made when Generate supports is pressed (not after every change). Until then, and
  // after the plate changes, the parts would hang in the air, so Slice waits for them.
  const canPlan = () => supportsOn() && state.objects.length > 0 && Boolean(state.engine?.found) && !problems().size && !settings().problems.length && !supportProblems().length && Boolean(resin());

  function generateSupports() {
    if (state.planning) {
      api.resin.cancel('preview');
      return;
    }
    if (!canPlan()) return;
    play('click-crisp');
    // Auto decides again for every part on it, for the plate as it is
    for (const o of state.objects) if (choiceOf(o) === 'auto') state.autoPicks.delete(o.id);
    runPlan();
  }

  async function runPlan() {
    const version = state.version;
    state.planning = true;
    state.planError = '';
    renderSupports();
    renderPlanBadge();
    renderSliceButton();
    try {
      const req = request({ auto: true });
      const answer = await api.resin.preview(req);
      if (answer?.canceled || version !== state.version) return;
      if (req.autoCandidates) {
        // which profile Auto kept for each part on Auto, and how the lighter ones did
        const list = autoCandidates(supportList());
        state.objects.forEach((o, k) => {
          if (choiceOf(o) !== 'auto') return;
          const at = answer.parts?.[k];
          if (at?.choice === 'auto' && list[at.picked]) {
            const tried = (at.tried ?? []).map((t) => ({ id: list[t.index]?.id, name: list[t.index]?.name, stress: t.peelStressMpa, holds: t.holds }));
            const kept = tried.find((t) => t.id === list[at.picked].id);
            state.autoPicks.set(o.id, { id: list[at.picked].id, name: list[at.picked].name, stress: kept?.stress ?? null, holds: Boolean(kept?.holds), limit: 3, tried });
          } else state.autoPicks.set(o.id, { unknown: true });
        });
      }
      // which support holds which part, and where the parts were (so the supports can follow them)
      state.plan = tagParts(answer, state.objects.map((o) => ({ id: o.id, box: footprint(o) })));
      state.planPoses = new Map(state.objects.map((o) => [o.id, poseOf(o)]));
      state.planKey = planKey();
      state.planVersion = version;
      play('success');
    } catch (err) {
      if (version === state.version && !err.canceled) state.planError = `Couldn’t generate supports: ${clean(err.message)}`;
    } finally {
      state.planning = false;
      renderSupports();
      renderHollow();
      renderObjects(); // each part's supports (what Auto kept) in the list
      renderPlanBadge();
      syncPlate();
      renderSliceButton();
    }
  }

  // Without supports: which bits of the parts start in mid-air (they'd print as loose resin). Cheap,
  // so it runs a moment after each change; Slice waits for the answer.
  function scheduleFloatCheck() {
    clearTimeout(planTimer);
    if (supportsOn() || !state.objects.length || !state.engine?.found || problems().size || settings().problems.length) return;
    planTimer = setTimeout(async () => {
      const version = state.version;
      try {
        const answer = await api.resin.preview({ ...request(), checkIslands: true });
        if (answer?.canceled || version !== state.version) return;
        state.floating = { version, count: answer.report?.residualIslandCount ?? 0, islands: answer.report?.residualIslands ?? [] };
      } catch {
        if (version === state.version) state.floating = { version, count: 0, islands: [], failed: true };
      }
      renderSupports();
      renderSliceButton();
    }, CHECK_DELAY_MS);
  }
  // how many bits float, for the plate as it is now (null: not checked yet)
  function floatingCount() {
    if (supportsOn()) return planCurrent() ? (state.plan.report?.residualIslandCount ?? 0) : 0;
    return state.floating?.version === state.version ? state.floating.count : null;
  }

  function renderSupportButton() {
    const on = supportsOn();
    supportBtn.hidden = !on;
    if (!on) return;
    const fresh = planCurrent();
    supportBtn.disabled = !state.planning && (!canPlan() || state.slicing);
    supportBtn.classList.toggle('btn-primary', !fresh && !state.planning && canPlan());
    supportBtn.classList.toggle('busy', state.planning);
    supportBtn.replaceChildren(icon('layers'), state.planning ? 'Generating supports…' : fresh ? 'Generate supports again' : state.plan ? 'Generate supports (plate changed)' : 'Generate supports');
    if (state.planning) supportBtn.append(h('span', { class: 'slice-stop', role: 'button', title: 'Stop' }, icon('x')));
  }

  function renderPlanBadge() {
    planBadge.hidden = !state.planning || state.mode !== 'prepare';
    planBadge.replaceChildren(h('span', { class: 'pulse' }), 'Generating supports…');
  }

  // ---- parts --------------------------------------------------------------------------------------
  function problems() {
    const b = bed();
    const bad = new Set();
    for (const o of state.objects) {
      const fp = footprint(o);
      if (fp.minX < 0 || fp.minY < 0 || fp.maxX > b.width || fp.maxY > b.depth || fp.height + lift() > b.height) bad.add(o.id);
    }
    return bad;
  }

  function renderObjects() {
    const bad = problems();
    const sel = state.objects.find((o) => o.id === state.selected);
    card(objectsCard, `On the plate${state.objects.length ? ` (${state.objects.length})` : ''}`, 'cube',
      !state.objects.length && h('p', { class: 'faint', style: { fontSize: '13px' } }, 'Nothing yet. Drop models on the plate or open them.'),
      h('div', { class: 'obj-list' }, state.objects.map((o) => h('div', {
        class: `obj${o.id === state.selected || state.picked.has(o.id) ? ' on' : ''}${bad.has(o.id) ? ' bad' : ''}`,
        title: 'Ctrl or Shift click to pick several (the Supports card sets them all). Right-click for more: copy, duplicate, clone, fill the plate, reload from disk',
        onclick: (e) => select(o.id, { add: e.ctrlKey || e.shiftKey || e.metaKey }),
        oncontextmenu: (e) => { e.preventDefault(); contextMenu(o.id, e); },
      },
      h('span', { class: 'swatch', style: { background: modelColor() } }),
      h('div', { class: 'obj-main' }, h('div', { class: 'obj-name' }, o.name),
        h('div', { class: 'obj-sub' }, `${(o.size[0] * o.scale).toFixed(1)} × ${(o.size[1] * o.scale).toFixed(1)} × ${(o.size[2] * o.scale).toFixed(1)} mm${bad.has(o.id) ? ' · doesn’t fit the screen' : ''} · ${supportLabel(o)}`)),
      h('button', { class: 'icon-btn sm', type: 'button', title: 'Remove', onclick: (e) => { e.stopPropagation(); removeObject(o.id); } }, icon('trash'))))));

    objectTools.replaceChildren();
    objectTools.hidden = (!sel && !state.facePick) || state.mode !== 'prepare';
    if (state.facePick) {
      objectTools.append(
        h('span', { class: 'obj-title face-hint' }, icon('layers'), 'Click a plane (or any flat face) to put toward the plate'),
        h('button', { class: 'btn btn-sm', type: 'button', title: 'Stop (Esc)', onclick: () => setFacePick(false) }, 'Done'));
    } else if (sel) {
      const scale = h('input', { class: 'input', type: 'number', min: '1', max: '1000', value: String(Math.round(sel.scale * 100)), title: 'Scale %',
        onchange: (e) => { sel.scale = Math.max(0.01, Number(e.target.value) / 100 || 1); changed(); } });
      const rotateBtn = h('button', { class: 'btn btn-sm', type: 'button', title: 'Rotate by any angle about X, Y or Z', onclick: () => openRotate(rotateBtn, sel) }, icon('rotate'), 'Rotate');
      objectTools.append(
        h('span', { class: 'obj-title' }, sel.name),
        h('button', { class: 'btn btn-sm', type: 'button', title: 'Turn 90° (R)', onclick: () => { sel.rotZ += Math.PI / 2; changed(); } }, icon('rotate'), '90°'),
        rotateBtn,
        h('button', { class: 'btn btn-sm', type: 'button', title: 'Tip it 30° so each layer is smaller (T)', onclick: () => replace(keepOnBed(tilt(sel, 'x', 30 * DEG))) }, '30° tilt'),
        h('button', { class: 'btn btn-sm', type: 'button', title: 'Lay on face (F): click one of the planes the part can rest on (or any flat face) to put that side toward the plate', onclick: () => setFacePick(true) }, icon('layers'), 'Lay on face'),
        h('div', { class: 'num' }, scale, h('span', { class: 'faint' }, '%')),
        h('button', { class: 'btn btn-sm', type: 'button', title: 'Duplicate', onclick: () => addObjects([duplicate(sel)], { at: { x: sel.x, y: sel.y }, frame: false }) }, icon('copy')),
        toFdm ? h('button', { class: 'btn btn-sm', type: 'button', title: 'Move to the FDM slicer: slice it (and any other parts you pick) in the FDM slicer instead', onclick: () => moveToFdm([sel.id]) }, icon('print'), 'To FDM') : '',
        h('button', { class: 'btn btn-sm btn-danger', type: 'button', title: 'Remove (Delete)', onclick: () => removeObject(sel.id) }, icon('trash')));
    }
  }

  function openRotate(anchor, obj) {
    const rows = [['x', 'X', 'Tip forward or back'], ['y', 'Y', 'Tip left or right'], ['z', 'Z', 'Turn on the plate']];
    const zNow = h('b', {}, `${degrees(obj.rotZ)}°`);
    const apply = (axis, deg) => {
      const current = state.objects.find((o) => o.id === obj.id);
      if (!current || !deg) return;
      if (axis === 'z') {
        current.rotZ += deg * DEG;
        changed();
      } else replace(keepOnBed(tilt(current, axis, deg * DEG)));
      play('click-soft');
      zNow.textContent = `${degrees(state.objects.find((o) => o.id === obj.id)?.rotZ ?? 0)}°`;
    };
    const inputs = {};
    const body = h('div', { class: 'rotate-pop' },
      h('div', { class: 'rotate-head' }, h('b', {}, 'Rotate'), h('span', { class: 'faint' }, 'about the plate’s axes')),
      rows.map(([axis, label, hint]) => {
        const input = h('input', { class: 'input', type: 'number', step: '1', value: '0', 'aria-label': `Degrees about ${label}`,
          onkeydown: (e) => { if (e.key === 'Enter') { apply(axis, Number(input.value)); input.value = '0'; } } });
        inputs[axis] = input;
        return h('div', { class: `rotate-row axis-${axis}` },
          h('span', { class: 'axis', title: hint }, label),
          h('button', { class: 'btn btn-sm', type: 'button', onclick: () => apply(axis, -90) }, '−90°'),
          input,
          h('button', { class: 'btn btn-sm', type: 'button', onclick: () => { apply(axis, Number(input.value)); input.value = '0'; } }, 'Apply'),
          h('button', { class: 'btn btn-sm', type: 'button', onclick: () => apply(axis, 90) }, '+90°'));
      }),
      h('div', { class: 'rotate-foot faint' }, 'Turned on the plate: ', zNow));
    const pop = openPopover(anchor, body, { width: 330 });
    pop.el.style.setProperty('--sec', 'var(--c-resin)');
    setTimeout(() => inputs.x?.select(), 30);
  }

  function setFacePick(on) {
    state.facePick = Boolean(on) && state.objects.length > 0;
    view?.setFacePick(state.facePick, (id, normal) => {
      const obj = state.objects.find((o) => o.id === id);
      if (!obj) return;
      state.facePick = false;
      view.setFacePick(false);
      state.selected = id;
      view.select(id);
      replace(keepOnBed(layOnFace(obj, normal)));
      play('confirm');
    });
    if (state.facePick) play('click-soft');
    renderObjects();
  }

  // a part that grew past an edge after turning is nudged back on
  function keepOnBed(obj) {
    const fp = footprint(obj);
    const b = bed();
    if (fp.minX >= 0 && fp.minY >= 0 && fp.maxX <= b.width && fp.maxY <= b.depth) return obj;
    const others = state.objects.filter((o) => o.id !== obj.id).map((o) => footprint(o));
    const spot = arrange([obj], b, { gap: 3, keepOut: others }).get(obj.id);
    return spot ? { ...obj, ...spot } : obj;
  }

  function replace(next) {
    const i = state.objects.findIndex((o) => o.id === next.id);
    if (i >= 0) state.objects[i] = next;
    changed();
  }

  // add: Ctrl / Shift click, to pick several parts for the Supports card
  function select(id, { add = false } = {}) {
    if (add && id != null) {
      if (state.picked.has(id) && state.picked.size > 1) state.picked.delete(id);
      else state.picked.add(id);
      if (state.selected == null || !state.picked.has(state.selected)) state.selected = id;
    } else {
      state.selected = id;
      state.picked = id == null ? new Set() : new Set([id]);
    }
    view?.select(state.selected);
    renderObjects();
    renderSupports();
    syncPlate();
  }

  // ---- move to FDM ------------------------------------------------------------------------------
  // Pick parts on this plate (the one asked from is ticked) and put them on the FDM plate instead. A part
  // opened from a file is read again from it (a STEP keeps its bodies apart there, for a second color,
  // and stands as it did in Inventor); one that wasn't goes as its mesh. They leave this plate.
  async function moveToFdm(ids) {
    if (!toFdm || !state.objects.length) return;
    const ticked = new Set(ids.length ? ids : state.objects.map((o) => o.id));
    let go = null;
    const count = () => {
      const n = ticked.size;
      if (go) {
        go.disabled = !n;
        go.querySelector('.label').textContent = n ? `Move ${plural(n, 'part')}` : 'Move';
      }
      all.checked = n === state.objects.length;
      all.indeterminate = n > 0 && n < state.objects.length;
    };
    const boxes = new Map();
    const all = h('input', { type: 'checkbox', onchange: (e) => {
      for (const o of state.objects) { if (e.target.checked) ticked.add(o.id); else ticked.delete(o.id); }
      for (const [id, box] of boxes) box.checked = ticked.has(id);
      count();
    } });
    const rows = state.objects.map((o) => {
      const box = h('input', { type: 'checkbox', checked: ticked.has(o.id), onchange: (e) => {
        if (e.target.checked) ticked.add(o.id); else ticked.delete(o.id);
        count();
      } });
      boxes.set(o.id, box);
      return h('label', { class: 'pick' }, box,
        h('div', { class: 'obj-main' }, h('div', { class: 'obj-name' }, o.name),
          h('div', { class: 'obj-sub faint' }, o.source ? `From ${o.source.file.split(/[\\/]/).pop()}` : 'Its mesh (not opened from a file)')));
    });
    const modal = openModal({
      title: 'Move to the FDM slicer',
      iconName: 'print',
      body: h('div', {},
        h('p', { class: 'muted' }, 'These parts go to the FDM slicer and leave the resin plate.'),
        h('label', { class: 'pick' }, all, h('b', {}, 'All parts')),
        h('div', { class: 'pick-list', style: { marginTop: '6px' } }, rows)),
      actions: [
        { label: 'Cancel', ghost: true, value: null },
        { label: 'Move', primary: true, icon: 'print', value: 'go', id: 'to-fdm' },
      ],
    });
    modal.el.style.setProperty('--sec', 'var(--c-resin)');
    go = modal.el.querySelector('[data-action="to-fdm"]');
    count();
    if ((await modal.done) !== 'go' || !ticked.size) return;
    const moving = state.objects.filter((o) => ticked.has(o.id));
    const files = moving.filter((o) => o.source?.file).map((o) => o.source.file);
    const meshes = moving.filter((o) => !o.source?.file).map((o) => ({ name: o.name, positions: o.base }));
    const took = await toFdm(files, meshes);
    if (!took) return;
    state.objects = state.objects.filter((o) => !ticked.has(o.id));
    if (ticked.has(state.selected)) state.selected = null;
    changed();
  }

  function removeObject(id) {
    state.objects = state.objects.filter((o) => o.id !== id);
    if (state.selected === id) state.selected = null;
    play('delete');
    changed();
  }

  // at: where on the plate to put them (dropped there, pasted under the pointer, a copy beside its
  // part), else the middle of the screen; each goes in the nearest free spot to that.
  // frame: the view closes in on the parts (not for a copy of a part already on screen).
  function addObjects(objs, { at = null, frame = true } = {}) {
    const b = bed();
    for (const obj of objs) {
      const others = state.objects.map((o) => footprint(o));
      const spot = placeNear(obj, b, at ?? { x: b.width / 2, y: b.depth / 2 }, { gap: 3, keepOut: others })
        || (state.objects.length ? arrange([obj], b, { gap: 3, keepOut: others }).get(obj.id) : null);
      Object.assign(obj, spot ?? { x: b.width / 2, y: b.depth / 2 });
      obj.supportChoice ??= state.supports.preset; // the last choice, as the plate was set
      state.objects.push(obj);
    }
    state.selected = objs.at(-1)?.id ?? state.selected;
    play('drop');
    if (state.mode !== 'prepare') setMode('prepare');
    changed();
    if (frame) frameParts();
  }

  // ---- auto orient -------------------------------------------------------------------------------
  // Each part laid the best way (slicer/resin-orient.js: flattest side down; on supports, tipped 30°
  // too), then, if turning them left parts on top of each other or off the screen, the plate arranged:
  // orient first, then arrange.
  function orientObjects(list) {
    let turned = 0;
    for (const o of list) {
      const { obj, changed: moved } = resinOrient(o, { supports: supportsOn() });
      if (!moved) continue;
      const i = state.objects.findIndex((x) => x.id === o.id);
      if (i >= 0) state.objects[i] = keepOnBed(obj);
      turned += 1;
    }
    const tidy = turned > 0 && crowded();
    if (tidy) arrangeAll({ quiet: true });
    play(turned ? 'confirm' : 'click-soft');
    const how = supportsOn() ? 'flattest side down, tipped 30° so its layers peel off more gently' : 'flattest side down on the plate, with the least overhang';
    toast(turned
      ? `${list.length === 1 ? 'Turned it' : `Turned ${plural(turned, 'part')}`}: ${how}${tidy ? '. Then arranged the plate so they don’t overlap' : ''}.`
      : `${list.length === 1 ? 'It’s' : 'They’re'} already turned the best way.`, { iconName: 'sparkle' });
    changed();
  }

  // parts on top of each other, or off the screen
  function crowded() {
    if (problems().size) return true;
    const fps = state.objects.map((o) => footprint(o));
    return fps.some((a, i) => fps.some((b, j) => j > i && a.minX < b.maxX - 0.5 && a.maxX > b.minX + 0.5 && a.minY < b.maxY - 0.5 && a.maxY > b.minY + 0.5));
  }

  // turned with the rotation rings (plate-view.js): about the plate's X, Y or Z through its middle
  function rotateBy(id, axis, angle) {
    const o = state.objects.find((x) => x.id === id);
    if (!o || !angle) return;
    replace(keepOnBed(axis === 'z' ? { ...o, rotZ: o.rotZ + angle } : tilt(o, axis, angle)));
    play('click-soft');
  }

  // the view closes in on the parts (a 40 mm part is small on the Jupiter's 278 mm screen)
  function frameParts() {
    if (!view) return;
    if (!state.objects.length) {
      view.homeView();
      return;
    }
    const boxes = state.objects.map((o) => footprint(o));
    view.frame({
      minX: Math.min(...boxes.map((f) => f.minX)),
      maxX: Math.max(...boxes.map((f) => f.maxX)),
      minY: Math.min(...boxes.map((f) => f.minY)),
      maxY: Math.max(...boxes.map((f) => f.maxY)),
      maxZ: Math.max(...boxes.map((f) => f.height)) + lift(),
    });
  }

  function arrangeAll({ quiet = false } = {}) {
    if (!state.objects.length) return;
    const spots = arrange(state.objects, bed(), { gap: 3, turn: true, center: true });
    let misses = 0;
    for (const o of state.objects) {
      const s = spots.get(o.id);
      if (s) Object.assign(o, s);
      else misses += 1;
    }
    if (!quiet) play('confirm');
    if (misses) toast(`${plural(misses, 'part')} didn’t fit on the ${printer().short}’s screen.`, { tone: 'warning' });
    changed();
  }

  async function openModels() {
    ingest(await api.slicer.openModels());
  }

  // list: what readModel gives (a STEP: { name, bodies }; else { name, positions } or { name, text }),
  // with the file it came from (file, index) when it's on this PC, for Reload from disk
  function ingest(list, { at } = {}) {
    const objs = [];
    for (const item of (list ?? []).map(asOneMesh)) { // a STEP's bodies as one mesh
      if (item.error) {
        toast(`${item.name}: ${item.error}`, { tone: 'error' });
        continue;
      }
      try {
        const obj = makeObject(item.name, item.text ? parseOBJ(item.text) : f32(item.positions));
        if (item.file) obj.source = { file: item.file, index: item.index ?? 0 }; // copies share it
        objs.push(obj);
      } catch (err) {
        toast(`${item.name}: ${err.message}`, { tone: 'error' });
      }
    }
    if (objs.length) addObjects(objs, { at });
  }

  // one file from this PC (Recent files): read it and put it on the plate, at `at` when dropped there
  async function addFile(file, { at } = {}) {
    const name = file.split(/[\\/]/).pop();
    // a big STEP takes a few seconds: say so if it isn't quick
    let busy = null;
    const slow = setTimeout(() => { busy = toast(`Reading ${name}…`, { iconName: 'file', timeout: 60000 }); }, 500);
    try {
      ingest(await api.slicer.readModel(file), { at });
    } catch (err) {
      play('error');
      toast(`${name}: ${clean(err.message)}`, { tone: 'error' });
    } finally {
      clearTimeout(slow);
      busy?.dismiss();
    }
  }

  // ---- reload from disk ---------------------------------------------------------------------------
  // The part (and every copy of it) read again from its file, after Inventor saved over it: turned,
  // placed and sized the way it was.
  const sameSource = (a, b) => Boolean(a && b) && a.file === b.file && a.index === b.index;
  async function reloadFromDisk(obj) {
    const src = obj?.source;
    if (!src) return;
    const name = src.file.split(/[\\/]/).pop();
    try {
      let items;
      try {
        items = await api.slicer.readModel(src.file);
      } catch (err) {
        const msg = clean(err.message);
        throw new Error(/ENOENT/.test(msg) ? `it isn’t at ${src.file} anymore` : msg);
      }
      const item = asOneMesh(items?.[src.index] ?? items?.[0]);
      if (!item || item.error) throw new Error(item?.error ?? 'it’s empty now');
      const positions = item.text ? parseOBJ(item.text) : f32(item.positions);
      if (!positions.length) throw new Error('it’s empty now');
      let n = 0;
      state.objects = state.objects.map((o) => {
        if (!sameSource(o.source, src)) return o;
        n += 1;
        return withMesh(o, [{ name: o.name, color: null, positions }]);
      });
      state.objects = state.objects.map((o) => (sameSource(o.source, src) ? keepOnBed(o) : o));
      // it grew into its neighbours (a full plate of copies, say): arrange the plate again
      const tidy = crowded();
      if (tidy) arrangeAll({ quiet: true });
      play('confirm');
      toast(`Reloaded ${name}${n > 1 ? ` (all ${n} copies)` : ''}${tidy ? ' and arranged the plate again: it had grown into the parts beside it' : ''}.`, { iconName: 'rotate' });
      changed();
    } catch (err) {
      play('error');
      toast(`Couldn’t reload ${name}: ${err.message}.`, { tone: 'error', timeout: 8000 });
    }
  }

  // n more of a part, then the plate arranged (centered) with them; the ones with no room are left
  // off. fill: as many as fit.
  function addCopies(obj, n, { fill: full = false } = {}) {
    const b = bed();
    if (full) {
      // enough to be sure the screen is full; arrange says which fit
      const fp = footprint({ ...obj, x: 0, y: 0 });
      const cell = (fp.maxX - fp.minX + 3) * (fp.maxY - fp.minY + 3);
      const taken = state.objects.filter((o) => o.id !== obj.id).reduce((s, o) => {
        const f = footprint(o);
        return s + (f.maxX - f.minX + 3) * (f.maxY - f.minY + 3);
      }, 0);
      n = Math.max(1, Math.min(200, Math.ceil((b.width * b.depth - taken) / Math.max(1, cell)) + 1));
    }
    const copies = Array.from({ length: n }, () => duplicate(obj));
    const spots = arrange([...state.objects, ...copies], b, { gap: 3, turn: true, center: true });
    const fit = copies.filter((c) => spots.get(c.id));
    for (const o of [...state.objects, ...fit]) {
      const s = spots.get(o.id);
      if (s) Object.assign(o, s);
    }
    state.objects.push(...fit);
    play(fit.length ? 'confirm' : 'warning');
    if (!fit.length) toast(`There’s no room on the ${printer().short}’s screen for another one.`, { tone: 'warning' });
    else if (full) {
      const same = state.objects.filter((o) => o === obj || (obj.source ? sameSource(o.source, obj.source) : o.name === obj.name)).length;
      toast(`Filled the screen: ${fit.length} more, ${same} in all.`, { iconName: 'grid' });
    } else if (fit.length < n) toast(`Only ${plural(fit.length, 'copy', 'copies')} of ${n} fit on the screen.`, { tone: 'warning' });
    else toast(`Added ${plural(n, 'copy', 'copies')} and arranged the plate.`, { iconName: 'copy' });
    changed();
  }

  // ---- copy and paste ----------------------------------------------------------------------------
  // Ctrl+C keeps the selected part as it is now; Ctrl+V puts a copy on the plate, where the pointer is
  // when it's over the plate, else beside where it was. Files copied in Explorer (STL, STEP, 3MF, OBJ)
  // paste the way they'd drop. As on the FDM plate.
  let copied = null;
  let pointer = null; // the plate point under the pointer, while it's over the plate
  function copyPart(obj) {
    copied = { ...duplicate(obj), x: obj.x, y: obj.y };
    navigator.clipboard?.writeText(`jET Hangar part: ${obj.name}`).catch(() => {});
    play('click-soft');
    toast(`Copied ${obj.name}. Ctrl+V puts a copy on the plate.`, { iconName: 'copy', timeout: 2500 });
  }
  function pastePart(at = null) {
    if (!copied) return;
    addObjects([duplicate(copied)], { at: at ?? pointer ?? { x: copied.x, y: copied.y }, frame: false });
  }
  async function pasteFiles(files) {
    const models = files.filter((f) => MODEL_FILES.includes(extOf(f.name)));
    if (models.length < files.length) {
      play('warning');
      toast(`Only STL, STEP, 3MF and OBJ files go on the plate${models.length ? `: left out ${files.length - models.length}` : ''}.`, { tone: 'warning' });
    }
    const list = [];
    for (const f of models) {
      const file = api.files.pathFor(f);
      try {
        if (file) list.push(...(await api.slicer.readModel(file)));
        else if (extOf(f.name) === '.obj') list.push({ name: f.name.replace(/\.obj$/i, ''), text: await f.text() });
        else list.push({ name: f.name, error: 'Hangar couldn’t tell where that file is' });
      } catch (err) {
        list.push({ name: f.name, error: clean(err.message) });
      }
    }
    if (list.length) ingest(list, { at: pointer ?? undefined });
  }

  // ---- the right-click menu ----------------------------------------------------------------------
  // at: { clientX, clientY }. On a part: copy, duplicate, clone, fill the plate, reload from disk and
  // the ways to turn it; on the empty plate: paste, orient, arrange, open models. As on the FDM plate.
  const pointAnchor = ({ clientX, clientY }) => ({ getBoundingClientRect: () => new DOMRect(clientX, clientY, 0, 0), contains: () => false });
  const menuItem = (close, ic, label, fn, { cls = '', disabled = false, title = '', sub = '' } = {}) => h('button', {
    class: `pmenu-item ${cls}`, type: 'button', disabled, title,
    onclick: () => { close(); fn(); },
  }, icon(ic), h('span', { class: 'pmenu-label' }, label, sub && h('small', {}, sub)));
  function openPartMenu(obj, at) {
    let pop = null;
    const close = () => pop.close();
    const item = (...args) => menuItem(close, ...args);
    const count = h('input', {
      class: 'input', type: 'number', min: '1', max: '100', value: '4', 'aria-label': 'How many copies',
      onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); clone(); } },
    });
    const clone = () => {
      close();
      addCopies(obj, Math.max(1, Math.min(100, Math.round(Number(count.value) || 1))));
    };
    const current = () => state.objects.find((o) => o.id === obj.id) ?? obj;
    const menu = h('div', { class: 'pmenu part-menu' },
      h('div', { class: 'pmenu-title', title: obj.name }, obj.name),
      item('copy', 'Copy', () => copyPart(obj), { sub: 'Ctrl+C, then Ctrl+V to paste' }),
      item('copy', 'Duplicate', () => addObjects([duplicate(obj)], { at: { x: obj.x, y: obj.y }, frame: false })),
      h('div', { class: 'pmenu-item pmenu-clone', title: 'Copies of this part, then the plate arranged' },
        icon('copy'), h('span', { class: 'pmenu-label' }, 'Clone'), count,
        h('button', { class: 'btn btn-sm', type: 'button', onclick: clone }, 'Add')),
      item('grid', 'Fill the plate', () => addCopies(obj, 0, { fill: true }), { title: 'As many copies as fit on the screen, arranged' }),
      item('rotate', 'Reload from disk', () => reloadFromDisk(obj), {
        disabled: !obj.source,
        title: obj.source ? `Read ${obj.source.file} again (after it was saved over), every copy of it too` : 'It wasn’t opened from a file on this PC',
        sub: obj.source ? obj.source.file.split(/[\\/]/).pop() : 'not from a file',
      }),
      h('div', { class: 'pmenu-sep' }),
      item('sparkle', 'Auto orient', () => orientObjects([current()]), { sub: supportsOn() ? 'flattest side down, tipped 30°' : 'flattest side down' }),
      item('rotate', 'Turn 90°', () => { const o = current(); o.rotZ += Math.PI / 2; changed(); }),
      item('rotate', '30° tilt', () => replace(keepOnBed(tilt(current(), 'x', 30 * DEG))), { title: 'Tip it 30° so each layer is smaller' }),
      item('layers', 'Lay on face', () => setFacePick(true)),
      h('div', { class: 'pmenu-sep' }),
      toFdm ? item('print', 'Move to the FDM slicer…', () => moveToFdm([obj.id]), { title: 'Slice it (and any other parts you pick) in the FDM slicer instead' }) : null,
      item('trash', 'Remove', () => removeObject(obj.id), { cls: 'danger' }));
    pop = openPopover(pointAnchor(at), menu, { width: 250 });
    pop.el.style.setProperty('--sec', 'var(--c-resin)');
    return pop;
  }
  function openPlateMenu(at) {
    let pop = null;
    const item = (ic, label, fn, disabled = false) => menuItem(() => pop.close(), ic, label, fn, { disabled });
    const here = view?.bedAt(at.clientX, at.clientY) ?? null;
    pop = openPopover(pointAnchor(at), h('div', { class: 'pmenu part-menu' },
      item('copy', copied ? `Paste ${copied.name}` : 'Paste', () => pastePart(here), !copied),
      item('sparkle', 'Auto orient', () => orientObjects(state.objects), !state.objects.length),
      item('grid', 'Auto arrange', () => arrangeAll(), !state.objects.length),
      item('file', 'Open models…', () => openModels()),
      toFdm ? item('print', 'Move parts to the FDM slicer…', () => moveToFdm([]), !state.objects.length) : null), { width: 220 });
    pop.el.style.setProperty('--sec', 'var(--c-resin)');
    return pop;
  }
  function contextMenu(id, at) {
    if (state.mode !== 'prepare') return null;
    const obj = state.objects.find((o) => o.id === id);
    if (!obj) return openPlateMenu(at);
    if (state.selected !== id) select(id);
    return openPartMenu(obj, at);
  }

  // The card's parts when their choices differ: "Light on 2, Heavy on 1".
  function mixedSummary() {
    const counts = new Map();
    for (const o of targets()) {
      const c = choiceOf(o);
      const name = c === 'none' ? 'None' : c === 'auto' ? 'Auto' : pickSupport(supportList(), c)?.name ?? c;
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return [...counts].map(([n, k]) => `${n} on ${k}`).join(', ');
  }

  // A part's supports, for the plate list: none, its profile, or what Auto kept.
  function supportLabel(o) {
    const c = choiceOf(o);
    if (c === 'none') return 'no supports';
    if (c === 'auto') {
      const pick = state.autoPicks.get(o.id);
      return pick?.name ? `Auto: ${pick.name}` : 'Auto';
    }
    return pickSupport(supportList(), c)?.name ?? c;
  }

  // What Auto picked for each part on it and why, or what it will do.
  function autoNote() {
    const mine = targets().filter((o) => choiceOf(o) === 'auto');
    const picks = mine.map((o) => [o, state.autoPicks.get(o.id)]).filter(([, p]) => p);
    const mpa = (v) => (v == null ? '?' : `${(+v).toFixed(1)} MPa`);
    if (!picks.length) {
      return h('p', { class: 'faint resin-hint' }, 'Generate supports: for each part, Auto tries the team’s profiles from the lightest and keeps the first whose tips hold that part’s biggest layer’s peel.');
    }
    if (picks.some(([, p]) => p.unknown)) return h('p', { class: 'faint resin-hint' }, 'Auto per part needs EZSlicer 0.6.5 or later; this plan used one profile for the plate.');
    const weak = picks.filter(([, p]) => !p.holds);
    return h('div', { class: `notice ${weak.length ? 'warn result-warn' : ''} resin-auto` }, icon(weak.length ? 'alert' : 'check'), h('div', { class: 'notice-body' },
      picks.map(([o, p]) => {
        const others = (p.tried ?? []).filter((t) => t.id !== p.id).map((t) => `${t.name} ${mpa(t.stress)}`);
        return h('p', {}, h('b', {}, `${o.name}: ${p.name}. `),
          p.holds ? `Its tips hold the part’s biggest layer’s peel at ${mpa(p.stress)} (they take ${mpa(p.limit)}).` : `Even its tips take ${mpa(p.stress)}, over the ${mpa(p.limit)} they hold: tilt the part.`,
          others.length ? ` Lighter: ${others.join(', ')}.` : '');
      })));
  }



  // ---- hollowing ---------------------------------------------------------------------------------
  // The part keeps a shell (wall), a gyroid lattice inside holds it and lets resin through, and each
  // cavity gets a drain hole and a vent through its floor (EZSlicer 0.6.5 makes all three).
  function renderHollow() {
    const x = state.hollow;
    const set = (patch) => {
      Object.assign(x, patch);
      remember.set('hollow', x);
      play('click-soft');
      changed();
    };
    const num = (key, label, { min, max, step, hint }) => h('div', { class: 'field-row hollow-row' },
      h('label', {}, label),
      h('div', { class: 'num' }, h('input', {
        class: 'input', type: 'number', min: String(min), max: String(max), step: String(step), value: String(x[key]), disabled: !x.enabled, 'aria-label': label, title: hint,
        onchange: (e) => {
          const v = Number(e.target.value);
          if (Number.isFinite(v) && v >= min && v <= max) set({ [key]: v });
          else e.target.value = String(x[key]);
        },
      }), h('span', { class: 'faint' }, 'mm')));
    const plan = state.plan && planCurrent() ? state.plan : null;
    const got = plan?.hollow;
    const saved = got ? `${plural(got.cavities, 'cavity', 'cavities')}, ${(got.removedMm3 / 1000).toFixed(1)} ml less resin, ${plural(got.holes?.length ?? 0, 'drain hole')}` : null;
    card(hollowCard, 'Hollow', 'cube',
      h('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Hollow' }, [false, true].map((on) => h('button', {
        type: 'button', class: x.enabled === on ? 'on' : '', role: 'radio', 'aria-checked': String(x.enabled === on),
        title: on ? 'Keep a shell and empty the inside: less resin, less peel' : 'Print the parts solid',
        onclick: () => x.enabled !== on && set({ enabled: on }),
      }, on ? 'Hollow' : 'Solid'))),
      x.enabled && num('wall', 'Shell', { min: 0.3, max: 20, step: 0.1, hint: 'How thick the shell is, all round (top and bottom too)' }),
      x.enabled && h('div', { class: 'field-row hollow-row' }, h('label', {}, 'Infill'),
        h('div', { class: 'seg seg-sm', role: 'radiogroup', 'aria-label': 'Infill' }, [['gyroid', 'Gyroid'], ['none', 'None']].map(([k, label]) => h('button', {
          type: 'button', class: x.infill === k ? 'on' : '', role: 'radio', 'aria-checked': String(x.infill === k),
          title: k === 'gyroid' ? 'A gyroid lattice inside: holds the shell’s inner ceilings up and lets resin drain through' : 'Empty inside: the shell’s inner ceilings print unsupported',
          onclick: () => x.infill !== k && set({ infill: k }),
        }, label)))),
      x.enabled && x.infill === 'gyroid' && num('cell', 'Gyroid cell', { min: 1, max: 50, step: 0.5, hint: 'The lattice’s size: how far one repeat of it reaches' }),
      x.enabled && x.infill === 'gyroid' && num('infillWall', 'Gyroid wall', { min: 0.2, max: 10, step: 0.1, hint: 'How thick the lattice’s walls are' }),
      x.enabled && h('label', { class: 'check hollow-check' }, h('input', { type: 'checkbox', checked: x.drain, onchange: (e) => set({ drain: e.target.checked }) }), 'Drain holes (a drain and a vent per cavity)'),
      x.enabled && x.drain && num('drainDiameter', 'Hole diameter', { min: 0.5, max: 10, step: 0.5, hint: 'Each drain hole’s diameter' }),
      x.enabled && x.infill === 'none' && h('div', { class: 'notice warn result-warn' }, icon('alert'), h('div', { class: 'notice-body' }, h('p', {}, 'Without infill, a cavity’s ceiling prints with nothing under it: keep cavities small or use the gyroid.'))),
      x.enabled && (saved ? h('p', { class: 'faint resin-hint' }, saved)
        : plan && !got ? h('p', { class: 'faint resin-hint' }, 'Hollowing needs EZSlicer 0.6.5 or later.')
        : h('p', { class: 'faint resin-hint' }, 'Generate supports to see the cavities and drain holes.')));
  }

  // ---- the request -----------------------------------------------------------------------------
  // With Auto and no pick yet for this plate, the team's profiles go as candidates (lightest first)
  // and the engine keeps one; after that, the pick is what's sent (and sliced).
  function request({ auto = false } = {}) {
    const r = resin();
    const { values } = settings();
    const req = engineRequest({
      printer: printer(),
      resin: r,
      values,
      supports: state.supports,
      supportProfile: supportProfile(),
      parts: state.objects.map((o) => ({ name: o.name, positions: baked(o) })),
    });
    const hollow = hollowRequest();
    if (hollow) req.hollow = hollow;
    // the plate's settings (its base, lift, names) come from the plate's profile when any part has
    // supports, whatever the last choice was (None on one part mustn't turn the plate's off)
    if (supportsOn() && (state.supports.preset === 'none' || state.supports.preset === 'auto')) {
      const p = supportProfile();
      if (p) req.support = supportRequest({ ...state.supports, preset: p.id }, p);
    }
    if (supportsOn() && perPart()) {
      // each part's own supports (EZSlicer 0.6.5): None, a profile, or Auto's candidates when it's
      // deciding (generating supports) or what it kept (slicing)
      const list = autoCandidates(supportList());
      const candidates = list.map((p) => supportRequest({ ...state.supports, preset: p.id }, p));
      const own = (o) => {
        const c = choiceOf(o);
        if (c === 'none') return { enabled: false };
        if (c === 'auto') {
          const kept = !auto && partProfile(o);
          return kept ? supportRequest({ ...state.supports, preset: kept.id }, kept) : { candidates };
        }
        return supportRequest({ ...state.supports, preset: c }, pickSupport(supportList(), c));
      };
      req.parts = req.parts.map((p, k) => ({ ...p, support: own(state.objects[k]) }));
      if (auto && state.objects.some((o) => choiceOf(o) === 'auto')) req.autoCandidates = list.map((p) => p.id); // for the answer (not read by the engine)
    }
    return req;
  }

  // ---- slicing and the result -------------------------------------------------------------------
  function blocker() {
    if (!state.engine?.found) return 'Setting up the resin slicer…';
    if (!state.objects.length) return 'Add a part to slice';
    if (!resin()) return 'Needs a resin';
    if (settings().problems.length) return 'Fix the resin’s settings';
    if (problems().size) return 'Fix the red parts to slice';
    // nothing may print floating in the resin
    if (supportsOn()) {
      if (state.planning) return 'Generating supports…';
      if (!planCurrent()) return state.plan ? 'Generate supports again to slice' : 'Generate supports to slice';
      const n = state.plan.report?.residualIslandCount ?? 0;
      if (n > 0) return `${plural(n, 'spot')} would float: tilt the part or use Heavy`;
    } else {
      const n = floatingCount();
      if (n === null) return 'Checking the parts…';
      if (n > 0) return `${plural(n, 'bit')} would float: add supports`;
    }
    return '';
  }

  function renderSliceButton() {
    renderSupportButton();
    const why = blocker();
    sliceBtn.disabled = state.slicing || Boolean(why);
    sliceBtn.classList.toggle('busy', state.slicing);
    sliceBtn.replaceChildren(icon('layers'), state.slicing
      ? `Slicing… ${state.percent ? `${state.percent}%` : ''}`
      : why || (jobCurrent() ? 'Slice again' : `Slice for the ${printer().short}`));
    if (state.slicing) sliceBtn.append(h('span', { class: 'slice-stop', role: 'button', title: 'Stop slicing', onclick: (e) => { e.stopPropagation(); api.resin.cancel('slice'); } }, icon('x')));
  }

  async function doSlice() {
    if (blocker() || state.slicing) return;
    const version = state.version;
    const p = printer();
    const r = resin();
    const { values } = settings();
    state.slicing = true;
    state.percent = 0;
    renderSliceButton();
    // with supports, always exactly the ones on screen (Slice waits for them: blocker)
    const usePlan = planCurrent() && supportsOn();
    const name = state.objects.length === 1 ? state.objects[0].name : `${state.objects[0].name} + ${state.objects.length - 1}`;
    try {
      const job = await api.resin.slice({
        ...request(),
        name,
        previewScale: previewScale(p),
        // slice exactly the supports on screen
        ...(usePlan ? { previewPlan: { supports: state.plan.supports, braces: state.plan.braces } } : {}),
      });
      if (job?.canceled) {
        toast('Stopped slicing.', { iconName: 'info' });
        return;
      }
      state.job = {
        ...job,
        partName: state.objects[0]?.name ?? '', // what Send and Add to queue name the file, to start with (slicer/file-name.js)
        printer: p,
        resin: r,
        values,
        lift: !supportsOn() ? 0 : usePlan ? (state.plan.materialLiftMm ?? 0) : job.supports > 0 ? state.supports.lift : 0,
        plan: usePlan ? state.plan : null,
        printSeconds: printSeconds(job.layers, values, p),
      };
      state.jobVersion = version;
      state.layer = Math.max(0, job.layers - 1);
      play('success');
      flyPlane(sliceBtn, { color: 'var(--c-resin)' });
      setMode('preview');
    } catch (err) {
      play('error');
      toast(`Slicing failed: ${clean(err.message)}`, { tone: 'error', timeout: 10000 });
    } finally {
      state.slicing = false;
      renderSliceButton();
      renderResult();
    }
  }

  function renderResult() {
    const job = state.job;
    if (!job) {
      card(resultCard, 'Result', 'clock', h('p', { class: 'faint', style: { fontSize: '13px' } }, 'Slice to see the print time, resin and layers.'));
      return;
    }
    const ml = job.materialMl ?? 0;
    const grams = ml * (job.values.resinDensity ?? 1.1);
    const price = Number(String(job.resin?.pricePerLiter ?? '').replace(/[$,\s]/g, ''));
    const report = job.report ?? job.plan?.report;
    card(resultCard, 'Result', 'clock',
      !jobCurrent() && h('div', { class: 'chip chip-sec', style: { justifySelf: 'start' } }, icon('alert'), 'Plate changed — slice again'),
      isTesting(job.resin) && h('div', { class: 'chip chip-sec', style: { justifySelf: 'start' }, title: 'The team is still testing this resin: check the print' }, icon('alert'), 'Testing resin: not approved yet'),
      h('div', { class: 'result-top' },
        h('div', {}, h('div', { class: 'result-time', title: job.printer.release === 'tilt' ? 'Rough: the tilt release takes its own time' : 'From the layers, exposure and lift settings' }, `${job.printer.release === 'tilt' ? '≈ ' : ''}${duration(job.printSeconds)}`),
          h('div', { class: 'faint' }, `${plural(job.layers, 'layer')} · ${plural(job.supports ?? 0, 'support')}`))),
      h('div', { class: 'result-fils' },
        h('div', { class: 'result-fil' }, h('span', { class: 'swatch', style: { background: job.resin?.color || MODEL_COLOR } }), h('span', {}, resinLabel(job.resin ?? {})), h('b', {}, `${ml.toFixed(1)} ml`)),
        h('div', { class: 'result-fil faint' }, h('span', {}, `about ${grams.toFixed(0)} g${price > 0 ? ` · $${((ml / 1000) * price).toFixed(2)}` : ''}`))),
      report?.residualIslandCount > 0 && h('div', { class: 'notice warn result-warn' }, icon('alert'), h('div', { class: 'notice-body' }, h('p', {}, `${plural(report.residualIslandCount, 'spot')} print without support.`))),
      h('div', { class: 'result-actions' },
        sendBtn = h('button', { class: 'btn btn-primary', type: 'button', 'data-send': 'printer', disabled: !jobCurrent(), onclick: () => { if (!updateSendLock()) openResinSend(ctx, state.job); } }, icon('send'), `Send to a ${job.printer.short}`),
        queueBtn = h('button', { class: 'btn', type: 'button', 'data-send': 'queue', disabled: !jobCurrent(), title: 'Line it up for a printer that’s busy', onclick: () => addToQueue(ctx, { machineModel: job.printer.name, name: job.partName || job.name, minutes: Math.round((job.printSeconds ?? 0) / 60), slice: job }) }, icon('list'), 'Add to queue'),
        h('button', { class: 'btn', type: 'button', disabled: !jobCurrent(), onclick: () => saveJob() }, icon('download'), `Save .${job.format}`)),
      sendHint = h('p', { class: 'send-hint', hidden: true }),
      h('p', { class: 'faint resin-hint' }, 'Hangar’s resin slicing is new: check the first print on each printer (raised lettering should read the right way round).'));
    updateSendLock();
  }

  // Every printer this plate fits is busy with a job: no direct send (main.js refuses it too), Add to
  // queue is the coloured button. Live: the printer hub calls it on each status. Gives the reason.
  // var: renderResult can run before these lines do
  // eslint-disable-next-line no-var
  var sendBtn, queueBtn, sendHint;
  function updateSendLock() {
    if (!sendBtn?.isConnected || !state.job) return null;
    const why = resinSendBlocked(ctx, state.job);
    sendBtn.disabled = Boolean(!jobCurrent() || why);
    sendBtn.classList.toggle('btn-primary', !why);
    sendBtn.title = why ? `${why}.` : 'Over the network to one of the team’s printers';
    queueBtn.classList.toggle('btn-primary', Boolean(why));
    sendHint.hidden = !why;
    sendHint.textContent = why ? `${why}.` : '';
    return why;
  }
  ctx.printers?.on?.(() => updateSendLock());

  async function saveJob() {
    try {
      const file = await api.resin.save(state.job.id, state.job.name);
      if (!file) return;
      play('save');
      toast('Saved. Copy it to the printer’s USB stick.', { tone: 'success', timeout: 7000, action: { label: 'Show in folder', run: () => api.shell.showItem(file) } });
    } catch (err) {
      play('error');
      toast(clean(err.message), { tone: 'error' });
    }
  }

  // ---- the stage -------------------------------------------------------------------------------
  function setMode(mode) {
    // prepare: place parts; preview (Layers): the sliced layers; peel: the supports coloured by the
    // density peel density gave them
    state.mode = mode === 'preview' && state.job ? 'preview' : mode === 'peel' ? 'peel' : 'prepare';
    if (state.mode !== 'preview' && state.layerMain) {
      state.layerMain = false;
      stageWrap.classList.remove('layer-main');
    }
    if (state.mode !== 'prepare' && state.facePick) {
      state.facePick = false;
      view?.setFacePick(false);
    }
    renderStageTools();
    renderObjects();
    renderPlanBadge();
    syncPlate();
  }

  // The skate's part of the key: the strongest pull of the supports on it (the most of any foot's
  // spread pull, the same sum the view colours by).
  function skateKey(plan) {
    const pull = plan?.raft ? skatePull(plan) : null;
    if (!pull) return [];
    const peak = Math.max(...pull.feet.map((f) => pullAt(pull, f.x, f.y)));
    return [
      h('div', { class: 'peel-title' }, 'The skate: how hard the supports pull on it'),
      h('div', { class: 'peel-bar', style: `background: ${PEEL_GRADIENT}` }),
      h('div', { class: 'peel-ends' }, h('span', {}, 'little'), h('span', {}, `the most, ${peak.toFixed(2)} MPa`)),
    ];
  }

  // The Peel view's key, from the profile's densities; what to do when there's nothing to colour.
  function renderPeelKey() {
    peelKey.hidden = state.mode !== 'peel';
    if (peelKey.hidden) return;
    const p = supportProfile();
    const { minDensity: min, maxDensity: max, peelDensityEnabled: on } = p ? supportSettings(p).values : {};
    const plan = state.plan && planCurrent() ? state.plan : null;
    const known = plan?.supports?.some((s) => s.density > 0);
    const n = (v) => (v == null ? '?' : +(+v).toFixed(1));
    const why = !supportsOn() ? 'Supports are off.'
      : !plan ? 'Generate supports to see where peel density put them closer.'
      : !known ? 'Needs EZSlicer 0.6.3 or later (it says each support’s density).'
      : !on ? 'Peel density is off in this profile: every area gets the fewest.'
      : 'Big flat areas pull hardest on each peel, so they get supports closer together.';
    const areas = plan?.report?.layerAreasMm2;
    const peak = areas?.length ? Math.max(...areas) : 0;
    peelKey.replaceChildren(
      h('div', { class: 'peel-title' }, 'Supports: how close together'),
      h('div', { class: 'peel-bar', style: `background: ${PEEL_GRADIENT}` }),
      h('div', { class: 'peel-ends' }, h('span', {}, `${n(min)} per cm² (fewest)`), h('span', {}, `${n(max)} (most)`)),
      peak > 0 && h('div', { class: 'peel-title' }, 'The part: how hard each layer pulls'),
      peak > 0 && h('div', { class: 'peel-bar', style: `background: ${PEEL_GRADIENT}` }),
      peak > 0 && h('div', { class: 'peel-ends' }, h('span', {}, 'a small layer'), h('span', {}, `the biggest, ${Math.round(peak)} mm²`)),
      ...skateKey(plan),
      h('div', { class: 'peel-why faint' }, why));
  }

  function renderStageTools() {
    fill(stageTools,
      h('button', { class: 'btn btn-sm', type: 'button', onclick: () => openModels() }, icon('file'), 'Open…'),
      h('div', { class: 'seg' },
        h('button', { type: 'button', class: state.mode === 'prepare' ? 'on' : '', onclick: () => setMode('prepare') }, 'Prepare'),
        h('button', { type: 'button', class: state.mode === 'preview' ? 'on' : '', disabled: !state.job, title: state.job ? 'Walk through the sliced layers' : 'Slice first', onclick: () => setMode('preview') }, 'Layers'),
        h('button', { type: 'button', class: state.mode === 'peel' ? 'on' : '', title: 'The supports coloured by how close together peel density put them: blue the fewest per cm², red the most', onclick: () => setMode('peel') }, 'Peel')),
      // orient first, then arrange: only in Prepare, after the mode switch so it never moves
      state.mode === 'prepare' && h('button', {
        class: 'btn btn-sm', type: 'button', disabled: !state.objects.length,
        title: `Turn every part the best way: flattest side down${supportsOn() ? ', tipped 30° on its supports' : ''}; the plate is arranged after if they'd overlap (O: the selected part)`,
        onclick: () => orientObjects(state.objects),
      }, icon('sparkle'), 'Auto orient'),
      state.mode === 'prepare' && h('button', { class: 'btn btn-sm', type: 'button', disabled: !state.objects.length, title: 'Pack everything on the screen and center it (A)', onclick: () => arrangeAll() }, icon('grid'), 'Auto arrange'),

      h('button', { class: 'icon-btn', type: 'button', title: 'Look at the parts (double-click empty space: the whole screen)', onclick: () => frameParts() }, icon('maximize')));
    dropHint.hidden = state.objects.length > 0;
  }

  function renderLayerBox() {
    const job = state.job;
    const show = state.mode === 'preview' && job;
    layerBox.hidden = !show;
    layerImg.hidden = !show;
    if (!show) return;
    const label = h('div', { class: 'layer-label' });
    const range = h('input', { type: 'range', class: 'layer-range', min: '0', max: String(job.layers - 1), value: String(state.layer), 'aria-label': 'Layer',
      title: 'Drag, scroll the wheel (Shift: 10 at a time) or use ↑ ↓, Page Up / Down, Home and End',
      oninput: (e) => { state.layer = Number(e.target.value); showLayer(); } });
    const step = (d, title, text) => h('button', { class: 'icon-btn sm layer-step', type: 'button', title, 'aria-label': title, onclick: () => stepLayer(d) }, text);
    layerBox.replaceChildren(step(1, 'Up a layer (↑)', '+'), range, step(-1, 'Down a layer (↓)', '−'), label);
    layerBox.label = label;
    layerBox.range = range;
    showLayer();
  }

  // Move through the layers: by d layers, or to the first (-Infinity) or last (Infinity).
  function stepLayer(d) {
    const job = state.job;
    if (!job || state.mode !== 'preview') return;
    const next = Math.max(0, Math.min(job.layers - 1, d === Infinity ? job.layers - 1 : d === -Infinity ? 0 : state.layer + d));
    if (next === state.layer) return;
    state.layer = next;
    if (layerBox.range) layerBox.range.value = String(next);
    showLayer();
  }
  // the wheel over the slider or the layer picture (in either place) steps through the layers;
  // over the 3D view it still zooms
  const layerWheel = (e) => {
    if (state.mode !== 'preview' || !state.job) return;
    // (Shift + wheel comes as a sideways scroll in Chromium: deltaX)
    const delta = e.deltaY || e.deltaX;
    if (!delta) return;
    e.preventDefault();
    stepLayer((delta < 0 ? 1 : -1) * (e.shiftKey ? 10 : 1));
  };
  layerBox.addEventListener('wheel', layerWheel, { passive: false });
  layerImg.addEventListener('wheel', layerWheel, { passive: false });

  // ---- the 3D view -----------------------------------------------------------------------------
  let extras = null; // { supports, layer } in the view
  let pendingLayer = null;

  function syncPlate() {
    if (!view) return;
    const previewing = Boolean(state.mode === 'preview' && state.job);
    // the cut first: the parts' and supports' materials pick it up when they're made
    view.setClip(previewing ? (state.layer + 1) * state.job.values.layerHeight : null);
    view.select(state.selected); // a part just added is selected too (lit, with its rotation rings)
    view.setObjects(state.objects, { colors: [modelColor()], badIds: previewing ? new Set() : problems() });
    // parts on None stand on the plate while the others are raised on their supports
    const onPlate = !previewing && supportsOn() ? new Set(state.objects.filter((o) => choiceOf(o) === 'none').map((o) => o.id)) : null;
    view.setLift(previewing ? state.job.lift : lift(), { onPlate });
    // the selected part's rotation rings, while parts can be placed
    view.setRings(!previewing && state.mode === 'prepare' && !state.facePick);
    const T = view.three;
    const plan = previewing ? state.job.plan : (supportsOn() && state.plan && (planCurrent() || state.planning) ? state.plan : null);
    const group = new T.Group();
    const peel = !previewing && state.mode === 'peel' && supportProfile() ? (({ minDensity: min, maxDensity: max }) => ({ min, max }))(supportSettings(supportProfile()).values) : null;
    const supports = supportsObject(T, plan, { color: SUPPORT_COLOR, clip: view.clipPlanes(), peel });
    if (!previewing && plan && !planCurrent()) supports.traverse((o) => { if (o.material) { o.material.transparent = true; o.material.opacity = 0.35; } });
    group.add(supports);
    // the drain holes, as red rings where they come out (and through the wall)
    if (!previewing && plan?.hollow?.holes?.length) group.add(holesObject(T, plan.hollow.holes));
    // Peel: the parts too, coloured by how hard each layer pulls (the plan's layer areas)
    const areas = state.mode === 'peel' && plan && planCurrent() ? plan.report?.layerAreasMm2 : null;
    if (areas?.length) {
      for (const o of state.objects) {
        const part = peelPartObject(T, baked(o), { lift: plan.materialLiftMm ?? lift(), areas, layerHeight: settings().values?.layerHeight ?? 0.05 });
        if (part) group.add(part);
      }
    }
    extras = { group, supports, layer: null };
    view.setExtras(group);
    renderLayerBox();
    renderPeelKey();
  }

  function showLayer() {
    const job = state.job;
    if (!job || !view || state.mode !== 'preview') return;
    const z = (state.layer + 1) * job.values.layerHeight;
    if (layerBox.label) layerBox.label.textContent = `Layer ${state.layer + 1} / ${job.layers} · ${z.toFixed(2)} mm`;
    view.setClip(z);
    const url = api.resin.layerUrl(job.id, state.layer + 1);
    layerImg.src = url;
    // the newest layer asked for wins; older loads are dropped
    pendingLayer = url;
    new view.three.TextureLoader().load(url, (texture) => {
      if (pendingLayer !== url || state.mode !== 'preview') {
        texture.dispose();
        return;
      }
      if (extras.layer) {
        extras.group.remove(extras.layer);
        extras.layer.geometry.dispose();
        extras.layer.material.alphaMap?.dispose();
        extras.layer.material.dispose();
      }
      extras.layer = layerObject(view.three, texture, job.printer, z, { color: job.resin?.color || getComputedStyle(document.documentElement).getPropertyValue('--c-resin').trim() || '#c58cff' });
      extras.group.add(extras.layer);
    });
  }

  // ---- changes ---------------------------------------------------------------------------------
  function changed() {
    state.version += 1;
    follow(true);
    renderHollow();
    lastResin = resinKey();
    renderObjects();
    renderStageTools();
    renderSupports();
    renderSliceButton();
    if (state.job) renderResult();
    if (state.mode === 'preview') setMode('prepare');
    else syncPlate();
    if (state.planning) api.resin.cancel('preview'); // planned for a plate that's gone
    scheduleFloatCheck();
  }

  // The plan after the parts changed (plan-follow.js): a part moved or turned about z takes its supports,
  // braces and skate with it and the plan stays as good as new; a part tipped over, laid on a face,
  // scaled or removed loses its supports at once. Other changes (the support settings, the printer)
  // leave the plan out of date, as before. bump: called from changed() (the plate's version moved on).
  function follow(bump) {
    if (!state.plan || !state.planPoses) return;
    if (state.planKey !== planKey()) return;
    const wasCurrent = state.planVersion === state.version - (bump ? 1 : 0);
    const r = followParts(state.plan, state.planPoses, state.objects);
    if (!r) return;
    state.plan = r.plan;
    state.planPoses = r.plan ? r.poses : null;
    if (!r.plan) return; // every part's supports dropped: Generate supports again
    if (bump && wasCurrent && r.complete) state.planVersion = state.version;
    if (r.raftStale) scheduleBaseRefresh();
  }

  // The skate when parts on one plate moved apart (it can't move as one piece): the engine makes it
  // again from the supports as they are now, without planning them again (EZSlicer 0.6.0+; slicing
  // makes it from them anyway).
  let baseRefresh = null;
  const engineHas = (min) => {
    const v = String(state.engine?.engine?.version ?? '0').split('.').map(Number);
    const m = min.split('.').map(Number);
    for (let i = 0; i < 3; i++) if ((v[i] ?? 0) !== m[i]) return (v[i] ?? 0) > m[i];
    return true;
  };
  function scheduleBaseRefresh() {
    clearTimeout(baseRefresh);
    if (!engineHas('0.6.0')) return;
    baseRefresh = setTimeout(async () => {
      if (!state.plan || state.planning || !planCurrent()) return;
      const version = state.version;
      try {
        const answer = await api.resin.preview({ ...request(), previewPlan: { supports: state.plan.supports, braces: state.plan.braces } });
        if (version !== state.version || !state.plan || answer?.canceled) return;
        state.plan = { ...state.plan, raft: answer.raft ?? null };
        syncPlate();
      } catch {
        // the skate stays hidden until supports are generated again; slicing still makes it
      }
    }, 350);
  }

  // ---- engine setup ----------------------------------------------------------------------------
  let setupRun = null;
  const mb = (n) => `${Math.round(n / 1e6)} MB`;
  function renderSetup(p = {}) {
    const own = state.engine?.own ?? {};
    const failed = p.phase === 'error';
    const pct = p.phase === 'download' && p.total ? Math.min(100, Math.round((p.received / p.total) * 100)) : null;
    const step = { start: 'Starting the download…', download: pct === null ? 'Downloading…' : `Downloading… ${pct}%`, verify: 'Checking the download…', unpack: 'Unpacking…', done: 'Almost ready…' }[p.phase] ?? '';
    setupBox.hidden = false;
    setupBox.replaceChildren(h('div', { class: `notice ${failed ? 'warn' : ''} engine-setup` }, icon(failed ? 'alert' : 'download'),
      h('div', { class: 'notice-body' },
        h('b', {}, failed ? 'Couldn’t set up the resin slicer' : 'Setting up the resin slicer (once on this PC)'),
        h('p', {}, failed
          ? `${p.message} Hangar needs the internet once to fetch it.`
          : `The resin slicer is EZSlicer’s engine, which runs on Python. Hangar is downloading its own Python ${own.version ?? ''} from python.org (${mb(own.size ?? 1.3e7)}) and keeps it for this PC.`),
        !failed && h('div', { class: 'setup-bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(pct ?? 0) },
          h('i', { class: pct === null ? 'busy' : '', style: { width: `${pct ?? 100}%` } })),
        !failed && h('div', { class: 'setup-step' }, step)),
      h('div', { class: 'actions' },
        failed && h('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: () => setUp() }, icon('rotate'), 'Try again'),
        h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => choosePython(), title: 'Use a Python 3.10 or newer that is already on this PC' }, icon('file'), 'Use python.exe…'))));
  }
  api.resin.onSetupProgress((p) => {
    if (setupRun) renderSetup(p);
  });

  function setUp() {
    if (setupRun) return setupRun;
    renderSetup({ phase: 'start' });
    setupRun = api.resin.setup().then(async () => {
      setupRun = null;
      await loadEngine();
      if (state.engine?.found) {
        play('success');
        toast(`The resin slicer is ready: EZSlicer ${state.engine.engine.commit} on Python ${state.engine.python}.`, { tone: 'success' });
        changed();
      }
    }, (err) => {
      setupRun = null;
      play('error');
      renderSetup({ phase: 'error', message: clean(err.message) });
    });
    return setupRun;
  }

  async function choosePython() {
    try {
      const status = await api.resin.choosePython();
      if (status?.canceled) return;
      await loadEngine();
      if (state.engine?.found) {
        toast(`Using Python ${state.engine.python}. Ready to slice.`, { tone: 'success' });
        changed();
      } else if (state.engine?.error) toast(state.engine.error, { tone: 'error' });
    } catch (err) {
      toast(clean(err.message), { tone: 'error' });
    }
  }

  async function loadEngine() {
    state.engine = await api.resin.status();
    if (state.engine.found) {
      setupBox.hidden = true;
      setupBox.replaceChildren();
    } else if (state.engine.error && !state.engine.exe?.includes('jET Hangar')) {
      renderSetup({ phase: 'error', message: state.engine.error });
    } else {
      setUp();
    }
    renderSliceButton();
  }

  // ---- events ----------------------------------------------------------------------------------
  api.resin.onProgress((p) => {
    if (p.kind === 'slice' && state.slicing && p.percent !== null && p.percent !== undefined) {
      state.percent = p.percent;
      renderSliceButton();
    }
  });
  // A teammate changed the resins: only the one in use being changed (or going away) makes the
  // plan and the slice out of date.
  const resinKey = () => JSON.stringify([resin()?.id ?? null, settings().values, resin()?.color ?? '']);
  let lastResin = resinKey();
  ctx.store.on(({ list }) => {
    if (list !== 'resins' && list !== 'resins-local') return;
    refreshStatus().then(() => renderResin());
    const now = resinKey();
    if (now === lastResin) return;
    lastResin = now;
    changed();
  });
  // the same for the support profiles: the one in use getting new settings (approved for everyone) makes
  // the supports out of date
  const supportKey = () => JSON.stringify([supportProfile()?.id ?? null, supportProfile() ? supportSettings(supportProfile()).values : null]);
  let lastSupport = supportKey();
  ctx.store.on(({ list }) => {
    if (list !== 'resin-supports' && list !== 'resin-supports-local') return;
    refreshStatus().then(() => renderSupports());
    const now = supportKey();
    if (now === lastSupport) return;
    lastSupport = now;
    changed();
  });
  onThemeChange(() => view?.refreshTheme());

  // copy and paste on the plate: not while typing, selecting text, or with a window or menu open over it
  const typing = () => /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) || Boolean(document.activeElement?.isContentEditable);
  // (offsetParent: this screen is drawn, not tucked away under a hidden parent)
  const onPlate = () => !pane.closest('.view')?.hidden && !pane.hidden && pane.offsetParent !== null && isActive() && !hasOpenLayer() && !typing();
  window.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'c' || !onPlate() || state.mode !== 'prepare') return;
    if (String(window.getSelection?.() ?? '').trim()) return; // copying text
    const sel = state.objects.find((x) => x.id === state.selected);
    if (!sel) return;
    e.preventDefault();
    copyPart(sel);
  });
  // Ctrl+V: files copied in Explorer come with the paste; else the part copied here
  // (a picture or other file on the clipboard doesn't stop a copied part from pasting)
  document.addEventListener('paste', (e) => {
    if (!onPlate()) return;
    const files = [...(e.clipboardData?.files ?? [])];
    const models = files.some((f) => MODEL_FILES.includes(extOf(f.name)));
    if (models || (files.length && !copied)) {
      e.preventDefault();
      pasteFiles(files);
    } else if (copied) {
      e.preventDefault();
      pastePart();
    }
  });
  stageWrap.addEventListener('pointermove', (e) => { pointer = view?.bedAt(e.clientX, e.clientY) ?? null; });
  stageWrap.addEventListener('pointerleave', () => { pointer = null; });

  // the layers, by keyboard, while they're shown
  window.addEventListener('keydown', (e) => {
    if (pane.closest('.view')?.hidden || pane.hidden || !isActive() || state.mode !== 'preview' || !state.job) return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) || hasOpenLayer?.()) return; // the slider moves itself
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const d = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 10, PageDown: -10, Home: -Infinity, End: Infinity }[e.key];
    if (d === undefined) return;
    e.preventDefault();
    stepLayer(e.shiftKey && Number.isFinite(d) ? d * 10 : d);
  });

  window.addEventListener('keydown', (e) => {
    if (pane.closest('.view')?.hidden || pane.hidden || !isActive() || state.mode !== 'prepare') return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName)) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const key = e.key.toLowerCase();
    const sel = state.objects.find((x) => x.id === state.selected);
    if (e.key === 'Escape' && state.facePick) {
      e.preventDefault();
      setFacePick(false);
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && sel) {
      e.preventDefault();
      removeObject(sel.id);
    } else if (key === 'r' && sel) {
      sel.rotZ += (e.shiftKey ? -1 : 1) * Math.PI / 2;
      changed();
    } else if (key === 't' && sel) {
      replace(keepOnBed(tilt(sel, 'x', 30 * DEG)));
    } else if (key === 'f' && state.objects.length) {
      setFacePick(!state.facePick);
    } else if (key === 'o' && sel) {
      orientObjects([sel]);
    } else if (key === 'a' && state.objects.length) {
      arrangeAll();
    }
  });

  // ---- start -----------------------------------------------------------------------------------
  let started = null;
  async function start() {
    renderPrinter();
    renderResin();
    renderSupports();
    renderHollow();
    renderObjects();
    renderStageTools();
    renderResult();
    renderSliceButton();
    await Promise.all(['resins', 'resins-local', 'resin-supports', 'resin-supports-local'].map((l) => ctx.store.all(l).catch(() => [])));
    await refreshStatus();
    lastResin = resinKey();
    lastSupport = supportKey();
    renderResin();
    renderSupports();
    const { createPlateView } = await import('./plate-view.js');
    view = await createPlateView(stageWrap, {
      onSelect: (id, _face, opts) => select(id, { add: Boolean(opts?.add) }),
      onMove: (id, x, y) => {
        const o = state.objects.find((x2) => x2.id === id);
        if (!o) return;
        o.x = x;
        o.y = y;
        follow(false); // its supports come along while it's dragged
        syncPlate();
      },
      onMoveEnd: () => changed(),
      onContextMenu: (id, at) => contextMenu(id, at),
      onRotate: (id, axis, angle) => rotateBy(id, axis, angle),
    });
    view.setBed(bed());
    syncPlate();
    await loadEngine();
    renderSliceButton();
  }

  return {
    // the first time the Resin tab is shown
    show() {
      started ??= start();
      return started;
    },
    ready: () => started,
    ingest,
    open: () => openModels(),
    state: () => ({ printer: printer().id, resin: resin()?.id ?? null, objects: state.objects.length, supports: state.supports.preset, planning: state.planning, plan: planCurrent() ? { supports: state.plan.supportCount, braces: state.plan.braces?.length ?? 0, lift: state.plan.materialLiftMm } : null, planError: state.planError, job: state.job ? { layers: state.job.layers, ml: +(state.job.materialMl ?? 0).toFixed(2), seconds: state.job.printSeconds, current: jobCurrent(), format: state.job.format } : null, mode: state.mode, engine: state.engine?.found ?? null, layer: state.layer }),
    slice: () => doSlice(),
    // test hooks for supports made on request, the base, the floating check and the layer swap
    generateSupports: () => (canPlan() ? runPlan() : Promise.resolve(false)),
    setBase: (base) => { state.supports.base = base; changed(); },
    addPath: (file) => addFile(file),
    swapLayer: (main) => swapLayerView(main),
    flow: () => ({
      supportButton: supportBtn.hidden ? null : supportBtn.textContent, supportDisabled: supportBtn.disabled,
      sliceButton: sliceBtn.textContent, sliceDisabled: sliceBtn.disabled, blocker: blocker(), floating: floatingCount(),
      base: state.supports.base, layerMain: state.layerMain,
      plan: state.plan ? { current: planCurrent(), supports: state.plan.supportCount, trees: (state.plan.supports ?? []).filter((s) => s.kind === 'tree').length, raft: state.plan.raft?.type ?? null, report: state.plan.report } : null,
    }),
    setPrinter: (id) => choosePrinter(id),
    setSupports: (preset) => { state.supports.preset = preset; const p = supportProfile(); if (p) state.supports.lift = supportSettings(p).values.modelLift; changed(); },
    // test hooks for the team's profiles on jetliquid and this PC's copies
    profiles: () => {
      const g = supportList();
      const row = (p) => ({ id: p.id, name: p.name, status: p.status, local: Boolean(p.local), proposedAs: p.proposedAs ?? null, replaces: p.replaces ?? null });
      return {
        status: profileStatus,
        supports: { approved: g.approved.map(row), testing: g.testing.map(row), local: g.local.map(row) },
        picked: supportProfile() ? row(supportProfile()) : null,
        resins: choices().map((r) => ({ ...row(r), testing: isTesting(r) })),
        request: request().support,
        buttons: [...supportCard.querySelectorAll('.seg[aria-label="Support profile"] button')].map((b) => b.textContent),
      };
    },
    copyToPc: (kind, id) => copyToPc(kind, [...ctx.store.peek(kind === 'resins' ? 'resins' : 'resin-supports'), ...(kind === 'supports' ? supportList().approved : [])].find((p) => p.id === id)),
    proposeSupport: (id) => propose('supports', ctx.store.peek('resin-supports-local').find((p) => p.id === id)),
    approveSupport: (id, replace = '') => api.profiles.approve('supports', id, { replace }),
    refreshProfiles: async () => {
      await Promise.all(['resins', 'resins-local', 'resin-supports', 'resin-supports-local'].map((l) => ctx.store.refresh(l)));
      await refreshStatus();
      renderResin();
      renderSupports();
      return true;
    },
    setLayer: (n) => { state.layer = Math.max(0, Math.min((state.job?.layers ?? 1) - 1, n)); renderLayerBox(); },
    stepLayer: (d) => { stepLayer(d); return state.layer; },
    // the request's support parts (no meshes), for tests
    requestSupports: (auto = true) => { const r = request({ auto }); return { plate: Boolean(r.support?.enabled), parts: r.parts.map((p) => (p.support ? (p.support.enabled === false ? 'none' : p.support.candidates ? `auto(${p.support.candidates.length})` : `profile ${p.support.tipDiameter}`) : null)) }; },
    setMode: (m) => setMode(m),
    parts: () => state.objects.map((o) => ({ id: o.id, name: o.name, x: o.x, y: o.y, rotZ: +o.rotZ.toFixed(3), size: o.size.map((v) => +(v * o.scale).toFixed(1)) })),
    select: (id) => select(id),
    moveToFdm: (ids = []) => moveToFdm(ids),
    tiltSelected: (deg) => { const sel = state.objects.find((o) => o.id === state.selected); if (sel) replace(keepOnBed(tilt(sel, 'x', deg * DEG))); },
    screenOf: (x, y, z) => view?.screenOf(x, y, z),
    frame: (box) => view?.frame(box),
    // a drag of a part by (dx, dy) mm, as the plate view does it (each move, then the end)
    moveBy: (id, dx, dy, steps = 4) => {
      const o = state.objects.find((x) => x.id === id);
      if (!o) return false;
      for (let i = 0; i < steps; i++) {
        o.x += dx / steps;
        o.y += dy / steps;
        follow(false);
        syncPlate();
      }
      changed();
      return true;
    },
    // the plan's supports, briefly: how many, which parts they hold, the first one's tip and foot
    planSupports: () => (state.plan ? { current: planCurrent(), count: state.plan.supports?.length ?? 0, parts: [...new Set((state.plan.supports ?? []).map((s) => s.part))], first: state.plan.supports?.[0] ? { x: +state.plan.supports[0].x.toFixed(3), y: +state.plan.supports[0].y.toFixed(3), baseX: +(state.plan.supports[0].baseX ?? 0).toFixed(3) } : null } : null),
    // the planned base: its kind, and its name's strokes (count, and where the first one starts)
    base: () => {
      const raft = state.plan?.raft;
      if (!raft) return null;
      const pts = (raft.label?.strokes ?? []).flat();
      const box = pts.length ? { minX: Math.min(...pts.map((p) => p[0])), maxX: Math.max(...pts.map((p) => p[0])), minY: Math.min(...pts.map((p) => p[1])), maxY: Math.max(...pts.map((p) => p[1])) } : null;
      return { type: raft.type, strokes: raft.label?.strokes?.length ?? 0, label: box, z1: raft.label?.z1 ?? null, place: raft.place ?? null, stale: Boolean(raft.stale), logo: raft.logo?.polygons?.length ?? 0 };
    },
    // test hooks for the plate tools
    orient: (ids = null) => orientObjects(ids ? state.objects.filter((o) => ids.includes(o.id)) : state.objects),
    rotate: (id, axis, deg) => rotateBy(id, axis, deg * DEG),
    rings: () => view?.rings() ?? null,
    copy: () => { const sel = state.objects.find((o) => o.id === state.selected); if (sel) copyPart(sel); },
    paste: (at) => pastePart(at ?? null),
    menu: (id, at) => contextMenu(id, at),
    addFile: (file, at) => addFile(file, { at }),
    resinChoices: () => choices().map((r) => ({ id: r.id, name: r.name, testing: isTesting(r) })),
    setResin: (id) => { state.resinId = id; renderResin(); changed(); },
    tilts: () => state.objects.map((o) => ({ id: o.id, height: +(o.size[2] * o.scale).toFixed(2), rot: (o.rot ?? []).map((v) => +v.toFixed(3)) })),
  };
}

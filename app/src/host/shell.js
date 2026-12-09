// EZSlicer's desktop window: jET Hangar's 3D Print section (src/hangar/, copied by tools/sync-hangar.mjs) mounted on
// its own with only its resin side (ctx.resinOnly), as Hangar shows it in a torn-off window, in the resin slicer's
// purple. This builds the ctx Hangar's app shell (renderer/js/app.js) gives a section — the lists store, settings,
// theme, sounds, Windows sign-in, the printers' hub — and nothing else. Files dropped on the window or handed over
// go to the resin slicer.
import { h, $ } from '/js/ui/dom.js';
import { hydrateIcons, icon } from '/js/ui/icons.js';
import { hasOpenLayer, openModal, toast } from '/js/ui/popups.js';
import { applyMotion } from '/js/core/motion.js';
import { applyTheme, currentTheme, onThemeChange } from '/js/core/theme.js';
import { initSounds, play, setSoundsEnabled, setVolume } from '/js/core/sounds.js';
import { Store } from '/js/core/store.js';
import { extOf } from '/js/core/format.js';
import { isResin, mountPrinterHub } from '/js/components/printer-hub.js';
import { mountShop } from '/js/components/shop-queue.js';
import print from '/js/modules/print.js';

const api = window.hangar;

// The team lists as EZSlicer sees them: only the resin printers (the Bambu ones are EZSlicer's), so the others are on
// no tab, board, count or menu here. Saving a printer still saves it in the shared list.
class ResinStore extends Store {
  peek(list) {
    const rows = super.peek(list);
    return list === 'printers' ? rows.filter((p) => isResin(p)) : rows;
  }

  async all(list) {
    const rows = await super.all(list);
    return list === 'printers' ? rows.filter((p) => isResin(p)) : rows;
  }
}

// the models the resin slicer opens (3D Print's own list, without its .jetprint projects, which are FDM plates)
const RESIN_FILES = ['.stl', '.step', '.stp', '.3mf', '.obj'];

async function boot() {
  hydrateIcons();
  const [settings, info] = await Promise.all([api.settings.get(), api.info()]);
  applyMotion(settings);
  applyTheme(settings.theme, { dark: settings.darkColors });
  await initSounds({ enabled: settings.sounds, volume: settings.volume });
  document.documentElement.classList.add('solo-window');

  const settingsListeners = new Set();
  let handle = {};
  const ctx = {
    api,
    info,
    settings,
    store: new ResinStore(api.data),
    allModules: [print],
    solo: { section: 'print', id: 'ezslicer' },
    // 3D Print's resin side only (tools/sync-hangar.mjs PATCHES): FDM printing is ezFDM's (and jET Hangar's)
    resinOnly: true,
    unavailable: new Set(),
    get modules() {
      return [print];
    },
    isHidden: (id) => id !== 'print',
    // 3D Print is the only section: anything else is in jET Hangar
    navigate: (id) => (id === 'print' ? handle : null),
    current: () => 'print',
    handle: (id) => (id === 'print' ? handle : undefined),
    openSettings: () => openSettings(),
    openPalette: () => {},
    planeStorm: () => play('success'),
    onSettings: (fn) => {
      settingsListeners.add(fn);
      return () => settingsListeners.delete(fn);
    },
    notifySettings: () => settingsListeners.forEach((fn) => fn(ctx.settings)),
    async updateSettings(patch) {
      ctx.settings = await api.settings.set(patch);
      if ('liveliness' in patch) applyMotion(ctx.settings);
      ctx.notifySettings();
      return ctx.settings;
    },
    async setTheme(theme, from) {
      applyTheme(theme, { from });
      play(theme === 'light' ? 'toggle-on' : 'toggle-off');
      await ctx.updateSettings({ theme });
    },
    toggleTheme(from) {
      return ctx.setTheme(currentTheme() === 'dark' ? 'light' : 'dark', from ?? $('#themeBtn'));
    },
    async toggleSounds() {
      const on = !ctx.settings.sounds;
      setSoundsEnabled(on);
      await ctx.updateSettings({ sounds: on });
      if (on) play('toggle-on');
      return on;
    },
    setVolume,
    tornWindow: () => null,
    updateBadges: () => {},
    checkAvailable: () => {},
  };
  // You, signed in with Windows through the jET Gateway (as in Hangar)
  ctx.signin = { state: 'unknown' };
  ctx.hasRole = (role) => ctx.signin?.state === 'signed-in' && (ctx.signin.roles ?? []).includes(role);
  ctx.signedInName = () => (ctx.signin.state === 'signed-in' && String(ctx.signin.name ?? '').trim()) || '';
  ctx.myName = () => String(ctx.settings.displayName ?? '').trim() || ctx.signedInName() || info.osUser;
  api.signin.onChanged((s) => { ctx.signin = s; ctx.notifySettings(); });
  api.signin.whoami().then((s) => { ctx.signin = s; ctx.notifySettings(); }).catch(() => {});
  api.settings.onChanged((s) => { ctx.settings = s; ctx.notifySettings(); });

  // the team's printers, live through jET Shop, and the shared print queue
  ctx.printers = mountPrinterHub(ctx);
  ctx.printers.ready();
  ctx.shop = mountShop(ctx);

  // ---- the title bar: Hangar's torn-off window, with EZSlicer's name ----
  $('#soloTitle').append(icon('sparkle'), h('span', {}, 'Resin printing'));
  const themeBtn = $('#themeBtn');
  const soundBtn = $('#soundBtn');
  const renderThemeBtn = (theme) => {
    themeBtn.replaceChildren(icon(theme === 'dark' ? 'sun' : 'moon'));
    themeBtn.title = theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
  };
  const renderSoundBtn = () => {
    soundBtn.replaceChildren(icon(ctx.settings.sounds ? 'volume' : 'mute'));
    soundBtn.title = ctx.settings.sounds ? 'Sounds on — click to mute' : 'Sounds off — click to turn on';
  };
  renderThemeBtn(currentTheme());
  renderSoundBtn();
  onThemeChange(renderThemeBtn);
  ctx.onSettings(renderSoundBtn);
  themeBtn.addEventListener('click', () => ctx.toggleTheme(themeBtn));
  soundBtn.addEventListener('click', () => ctx.toggleSounds());
  $('#settingsBtn').replaceChildren(icon('settings'));
  $('#settingsBtn').addEventListener('click', () => ctx.openSettings());
  api.window.onSystemTheme(() => {
    if (ctx.settings.theme === 'system') applyTheme('system');
  });

  // ---- 3D Print's resin slicer, in its purple (the accent Hangar gives its resin tabs) ----
  const stage = $('#stage');
  const view = h('section', { class: 'view', dataset: { view: print.id }, style: { '--sec': 'var(--c-resin)' } });
  const inner = h('div', { class: 'view-inner' });
  view.append(inner);
  stage.append(view);
  try {
    handle = print.mount(inner, ctx) ?? {};
  } catch (err) {
    console.error('3D Print failed to start', err);
    inner.replaceChildren(h('div', { class: 'empty' }, h('h3', {}, '3D Print couldn’t start'), h('p', {}, err.message)));
  }
  handle.onShow?.();
  // the resin slicer starts when it's first shown (Hangar does this when its Resin tab is picked)
  handle.resin?.show?.();
  for (const list of print.lists ?? []) ctx.store.all(list).catch(() => {});

  // ---- models: dropped on the window, or handed over by another program ----
  const ACCEPTS = RESIN_FILES;
  const takeFiles = async (files) => {
    const ok = files.filter((f) => ACCEPTS.includes(extOf(f.name)));
    const others = files.filter((f) => !ok.includes(f));
    if (others.length) {
      play('warning');
      toast(`EZSlicer opens ${ACCEPTS.join(', ')} models; not ${others.map((f) => f.name).join(', ')}.`, { tone: 'warning' });
    }
    if (!ok.length) return;
    play('drop');
    try {
      await handle.onFiles?.(ok, { kind: 'resin' });
    } catch (err) {
      play('error');
      toast(`Couldn’t open ${ok[0].name}: ${err.message}`, { tone: 'error' });
    }
  };
  const overlay = $('#dropOverlay');
  let dragDepth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files');
  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e) || hasOpenLayer()) return;
    dragDepth += 1;
    overlay.hidden = false;
  });
  window.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });
  window.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) overlay.hidden = true;
  });
  window.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    overlay.hidden = true;
    // a drop on the plate itself is 3D Print's own (it places the part where it's dropped)
    if (e.defaultPrevented && e.target.closest?.('.view')) return;
    const files = [...e.dataTransfer.files];
    if (files.length && !hasOpenLayer()) takeFiles(files);
  });
  const baseName = (p) => String(p).split('/').pop().split(String.fromCharCode(92)).pop();
  const handedOver = (paths) => {
    const list = (paths ?? []).map((p) => ({ name: baseName(p), path: p, handedOver: true }));
    if (list.length) takeFiles(list);
  };
  api.incoming.onFiles(handedOver);
  setTimeout(() => { api.incoming.take().then(handedOver).catch(() => {}); }, 600);

  // ---- Settings: what 3D Print's window has of Hangar's (the rest is in Hangar) ----
  function openSettings() {
    play('modal-open');
    const name = h('input', { class: 'input', type: 'text', value: ctx.settings.displayName ?? '', placeholder: ctx.signedInName() || info.osUser });
    const theme = h('select', { class: 'input' }, ...[['dark', 'Dark'], ['light', 'Light'], ['system', 'Same as Windows']].map(([v, l]) => h('option', { value: v, selected: ctx.settings.theme === v }, l)));
    const view = h('select', { class: 'input' }, ...[['detailed', 'Detailed'], ['simple', 'Simple']].map(([v, l]) => h('option', { value: v, selected: ctx.settings.printerView === v }, l)));
    const folder = h('p', { class: 'hint' }, 'Team lists: …');
    api.data.status().then((s) => { folder.textContent = `Team lists: ${s.path}${s.online ? '' : ' (can’t be reached; showing the last copy)'}. The same lists as jET Hangar's.`; }).catch(() => {});
    const hangar = info.hangar?.commit ? `the resin slicer from jET Hangar ${info.hangar.commit.slice(0, 7)}` : '';
    openModal({
      title: 'EZSlicer settings',
      iconName: 'settings',
      body: h('div', { class: 'settings-mini' },
        h('label', {}, h('span', {}, 'Your name on the lists and the queue'), name),
        h('label', {}, h('span', {}, 'Theme'), theme),
        h('label', {}, h('span', {}, 'Printers'), view),
        folder,
        h('p', { class: 'hint' }, `EZSlicer ${info.version}${hangar ? ` · ${hangar}` : ''}`),
        updateRow()),
      actions: [
        { label: 'Cancel' },
        {
          label: 'Save',
          primary: true,
          // Hangar's openModal runs an action's onClick (and closes after it)
          onClick: async () => {
            if (theme.value !== ctx.settings.theme) applyTheme(theme.value);
            await ctx.updateSettings({ displayName: name.value.trim(), theme: theme.value, printerView: view.value });
            play('save');
          },
        },
      ],
    });
  }

  // ---- EZSlicer's own updates (jET Releases), like jET Hangar's: an Update button when a newer version is out ----
  let updateInfo = null;
  const updateBtn = h('button', { class: 'btn btn-sm btn-primary update-btn', type: 'button', hidden: true, onclick: () => confirmUpdate() });
  $('.titlebar-actions').prepend(updateBtn);
  const renderUpdate = () => {
    const u = updateInfo?.update;
    updateBtn.hidden = !u;
    if (u) {
      updateBtn.replaceChildren(icon('download'), h('span', {}, `Update to ${u.version}${u.channel === 'dev' ? ' (dev)' : ''}`));
      updateBtn.title = `EZSlicer ${u.version} is in jET Releases (you have ${updateInfo.current}).`;
    }
  };
  async function checkUpdates({ quiet = true } = {}) {
    try {
      updateInfo = await api.updates.check();
    } catch (err) {
      updateInfo = { ok: false, error: err.message, current: info.version };
    }
    renderUpdate();
    if (!quiet) {
      if (!updateInfo.ok) toast(`Couldn’t ask jET Releases: ${updateInfo.error}`, { tone: 'warning' });
      else if (!updateInfo.listed) toast('EZSlicer isn’t in jET Releases yet.', { tone: 'info' });
      else if (!updateInfo.update) toast(`EZSlicer ${updateInfo.current} is the newest.`, { tone: 'success' });
    }
    return updateInfo;
  }
  let updating = false;
  async function startUpdate(u) {
    if (updating) return;
    updating = true;
    updateBtn.disabled = true;
    play('click-soft');
    toast(`Getting EZSlicer ${u.version}… EZSlicer restarts on it when it’s ready.`, { iconName: 'download', timeout: 6000 });
    const off = api.updates.onProgress((p) => {
      const pct = p.total ? Math.round((p.received / p.total) * 100) : null;
      updateBtn.replaceChildren(icon('download'), h('span', {}, p.phase === 'unpack' ? 'Unpacking…' : p.phase === 'verify' ? 'Checking…' : `Downloading${pct !== null ? ` ${pct}%` : '…'}`));
    });
    try {
      await api.updates.install(u.channel);
    } catch (err) {
      off();
      updating = false;
      updateBtn.disabled = false;
      renderUpdate();
      play('error');
      toast(`The update didn’t go in: ${err.message}`, { tone: 'error', timeout: 9000 });
    }
  }
  function confirmUpdate() {
    const u = updateInfo?.update;
    if (!u) return;
    play('modal-open');
    openModal({
      title: `Update EZSlicer to ${u.version}`,
      iconName: 'download',
      body: h('div', { class: 'settings-mini' },
        h('p', {}, `You have ${updateInfo.current}. EZSlicer downloads ${u.version}${u.channel === 'dev' ? ' (the dev version)' : ''} from jET Releases, closes and opens again on it. A plate you haven’t sliced or saved is lost.`),
        u.notes ? h('pre', { class: 'update-notes' }, u.notes) : null),
      actions: [{ label: 'Later' }, { label: 'Update now', primary: true, onClick: () => { startUpdate(u); } }],
    });
  }
  function updateRow() {
    const line = h('p', { class: 'hint' }, updateInfo ? updateText(updateInfo) : 'Updates: …');
    const btn = h('button', { class: 'btn btn-sm', type: 'button', onclick: async () => {
      line.textContent = 'Asking jET Releases…';
      line.textContent = updateText(await checkUpdates({ quiet: false }));
    } }, icon('rotate'), 'Check for updates');
    return h('div', { class: 'update-row' }, line, btn);
  }
  const updateText = (u) => (!u.ok ? `Updates: jET Releases didn’t answer (${u.error}).`
    : !u.listed ? 'Updates: EZSlicer isn’t in jET Releases yet.'
      : u.update ? `Updates: ${u.update.version} is ready (Update in the title bar).` : `Updates: ${u.current} is the newest${u.safe ? ` (safe: ${u.safe})` : ''}.`);
  if (!api.smoke?.config) {
    setTimeout(() => checkUpdates(), 8000);
    setInterval(() => checkUpdates(), 4 * 60 * 60 * 1000);
  } else if (api.smoke.config.updateUi) {
    setTimeout(() => checkUpdates(), 500); // the off-screen check of the Update button
  }

  // ---- the off-screen check (main.js --smoke): what a person would do, through 3D Print's own code ----
  if (api.smoke?.config) runSmoke(api.smoke.config, ctx, () => handle);
}

async function runSmoke(config, ctx, handleOf) {
  const report = { ok: false, title: document.title, steps: [] };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (test, ms = 60000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      try {
        if (await test()) return true;
      } catch {
        // not yet
      }
      await wait(250);
    }
    return false;
  };
  try {
    const handle = handleOf();
    // --smoke-update-ui: the way a person does it: the Update button in the title bar, then Update now in its
    // dialog (clicked in the page; nothing on the desktop). EZSlicer then restarts off-screen on the new version.
    if (config.updateUi) {
      const shown = await until(() => !document.querySelector('.update-btn')?.hidden, 60000);
      report.updateButton = shown ? document.querySelector('.update-btn').textContent : null;
      if (shown) {
        document.querySelector('.update-btn').click();
        await until(() => document.querySelector('.modal-actions .btn-primary'), 5000);
        report.dialog = document.querySelector('.modal-head h2')?.textContent ?? null;
        report.updating = report.updateButton;
        report.ok = Boolean(report.dialog);
        await window.hangar.smoke.report(report);
        document.querySelector('.modal-actions .btn-primary').click();
        return;
      }
      report.steps.push('no Update button');
    }
    // --smoke-settings: Settings › Save, through its dialog (a name saved and read back)
    if (config.settings) {
      document.querySelector('#settingsBtn').click();
      await until(() => document.querySelector('.settings-mini input'), 5000);
      const input = document.querySelector('.settings-mini input');
      input.value = 'Smoke Test';
      document.querySelector('.modal-actions .btn-primary').click();
      await wait(800);
      report.savedName = (await window.hangar.settings.get()).displayName;
      report.steps.push(`settings saved: ${report.savedName}`);
    }
    // --smoke-update: ask jET Releases and, when it has a newer EZSlicer, install it (EZSlicer restarts off-screen on it)
    if (config.update) {
      report.updateCheck = await window.hangar.updates.check();
      if (report.updateCheck.update) {
        report.updating = report.updateCheck.update.version;
        report.ok = true;
        await window.hangar.smoke.report(report);
        await window.hangar.updates.install(report.updateCheck.update.channel);
        return;
      }
    }
    const lists = await Promise.all(['resins', 'resin-supports', 'printers'].map((l) => ctx.store.all(l).catch(() => [])));
    report.team = { resins: lists[0].map((r) => r.name), supports: lists[1].map((r) => r.name), printers: lists[2].map((p) => p.name) };
    report.tabs = [...document.querySelectorAll('.slicer-tabs [data-tab]')].map((b) => b.dataset.tab);
    report.accent = getComputedStyle(document.querySelector('.view')).getPropertyValue('--sec').trim();
    const resin = handle.resin;
    // the engine set up (downloaded the first time) and found
    report.engineReady = await until(() => resin.state().engine === true, 180000);
    report.steps.push(`engine ready: ${report.engineReady}`);
    report.start = { tab: handle.state().tab, ...resin.state() };
    if (config.model) {
      const name = String(config.model).split(/[\\/]/).pop();
      report.steps.push(`opening ${name}`);
      await Promise.race([handle.onFiles([{ name, path: config.model, handedOver: true }], { kind: 'resin' }), wait(60000)]);
      await until(() => resin.state().objects > 0, 60000);
      report.parts = resin.parts();
      report.steps.push(`on the plate: ${report.parts.length}`);
    }
    if (config.slice && config.model) {
      // --smoke-supports=Heavy (or None, Light…): that support profile's button, clicked in the page
      if (config.supports) {
        const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === config.supports && b.closest('.seg'));
        btn?.click();
        await wait(500);
        report.steps.push(`supports ${btn ? config.supports : `${config.supports} not found`}`);
      }
      // supports first (Generate supports), as a person does: Slice waits for the ones on screen
      if (resin.state().supports !== 'none') {
        report.steps.push('generating supports');
        await Promise.race([resin.generateSupports(), wait(240000)]);
        await until(() => resin.state().plan, 30000);
        report.plan = resin.state().plan;
        report.steps.push(`supports: ${report.plan?.supports ?? 'none'}`);
      }
      report.steps.push('slicing');
      await Promise.race([resin.slice(), wait(240000)]);
      await until(() => resin.state().job, 30000);
      report.sliced = resin.state();
      report.steps.push(report.sliced?.job ? 'sliced' : 'slice failed');
    }
    if (config.tab) {
      handle.tab(config.tab);
      await wait(2500);
      report.steps.push(`showed ${config.tab}`);
    }
    report.end = { tab: handle.state().tab, ...resin.state() };
    report.text = document.body.innerText.length;
    report.ok = report.start.tab === 'resin' && (!config.model || report.end.objects > 0) && (!config.slice || Boolean(report.sliced?.job));
  } catch (err) {
    report.error = err.stack ?? String(err);
  }
  await window.hangar.smoke.report(report);
}

boot().catch((err) => {
  console.error(err);
  document.body.append(h('div', { class: 'empty' }, h('h3', {}, 'EZSlicer didn’t start'), h('p', {}, err.message)));
});

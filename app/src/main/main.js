// EZSlicer's desktop window: jET Hangar's resin slicer (3D Print's resin side, with the team's resins, support
// profiles and resin printers), copied into src/hangar/ by tools/sync-hangar.mjs and run here on EZSlicer's engine
// the way Hangar runs it. This file is the part of Hangar's main process the resin slicer needs, answering its
// window.hangar calls with the same channels (src/preload.cjs): the team lists (the same file Hangar uses, saved
// the same way), the team's resin and support profiles on jET Lists, EZSlicer's engine (the package Hangar pins,
// run by Hangar's own Python), the resin printers on the network, and the Windows sign-in through the jET Gateway.
//
//   npm start
//   EZSlicer.exe --open FILE / ezslicer://open?file=FILE     a model handed over (handoff.js)
//   electron . --smoke --smoke-out=DIR [--smoke-model=FILE] [--smoke-slice] [--smoke-tab=resins|supports|printers]
//                                      off-screen check: the window opens off the screen, the resin slicer takes
//                                      the model and slices it through its own code (nothing clicked or typed),
//                                      then DIR/smoke.json and DIR/window.png, and it quits. --user-data=DIR keeps
//                                      its settings apart; --data=DIR uses another lists folder.
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, net, protocol, screen, shell } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Settings } from '../hangar/main/settings.js';
import { RecordStore } from '../hangar/main/store.js';
import { expandEnv, findSharePointFolder } from '../hangar/main/sharepoint.js';
import { setUpNotify } from '../hangar/main/notify.js';
import { ALLOWED_HOSTS, DEFAULT_GATEWAY_HOST, SignIn } from '../hangar/main/signin.js';
import { ShopApp } from '../hangar/main/shop-client.js';
import { EngineHost } from '../hangar/main/engines/manager.js';
import { ENGINE_PACKAGE, ResinService } from '../hangar/main/resin/service.js';
import { TeamProfiles } from '../hangar/main/resin/team-profiles.js';
import { DEFAULT_LISTS_HOST, JetLists } from '../hangar/main/assetloan/jet-lists.js';
import { builtInSupports } from '../hangar/renderer/js/slicer/resin-printers.js';
import { refuseBusy, resinState } from '../hangar/renderer/js/slicer/send-rule.js';
import { readModel } from '../hangar/main/slicer/models.js';
import { MODEL_EXT, recentModels, withFolder } from '../hangar/main/slicer/recent-models.js';
import { ShopPrinters, forgetAccessCodes } from '../hangar/main/bambu/shop-printers.js';
import { csvToObjects } from '../hangar/renderer/js/core/csv.js';
import { Releases } from '../hangar/main/updates/releases.js';
import { filesFrom, registerProtocol } from './handoff.js';
import { SelfUpdate } from './self-update.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(here, '..');
const APP_ROOT = path.resolve(SRC, '..');
const HANGAR = path.join(SRC, 'hangar');
const ICON = path.join(SRC, 'assets', 'app', 'app-icon.ico');
const APP_ID = 'org.janelia.jet.ezslicer';
// Hangar's lists, all of them, so the file is read and saved as Hangar does (the resin slicer uses printers
// and resins; a list this doesn't know is kept as it is in any case, store.js)
const LISTS = ['vendors', 'materials', 'filaments', 'printers', 'resins', 'maintenance', 'animal-types', 'species', 'material-uses'];
// the team's resin and support profiles (on jET Lists, resin/team-profiles.js), read and saved like a list
const PROFILE_LISTS = {
  resins: { kind: 'resins' },
  'resin-supports': { kind: 'supports' },
  'resins-local': { kind: 'resins', local: true },
  'resin-supports-local': { kind: 'supports', local: true },
};
const TITLEBAR_HEIGHT = 46;
const OFF_SCREEN = -32000;

function argValue(name) {
  const hit = process.argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return undefined;
  const eq = hit.indexOf('=');
  return eq === -1 ? '' : hit.slice(eq + 1);
}
const cli = {
  userData: argValue('user-data'),
  data: argValue('data'),
  smoke: process.argv.includes('--smoke'),
  smokeUpdate: process.argv.includes('--smoke-update'),
  smokeOut: argValue('smoke-out'),
};

app.setName('EZSlicer');
// EZSlicer's engine and Python: %LOCALAPPDATA%/EZSlicer/engine, apart from jET Hangar's (hangar/main/engines/install.js)
process.env.HANGAR_ENGINE_ROOT ||= path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'EZSlicer', 'engine');
// %APPDATA%/jET EZSlicer: apart from the older EZSlicer window's own %APPDATA%/EZSlicer
if (cli.userData) app.setPath('userData', path.resolve(cli.userData));
else if (cli.smoke) app.setPath('userData', path.join(app.getPath('temp'), 'ezslicer-app-smoke'));
else app.setPath('userData', path.join(app.getPath('appData'), 'jET EZSlicer'));
// Windows sign-in (signin.js) is offered to jET hosts only; it has to be set before the app is ready
app.commandLine.appendSwitch('auth-server-allowlist', ALLOWED_HOSTS);
app.commandLine.appendSwitch('auth-server-whitelist', ALLOWED_HOSTS);
if (cli.smoke) {
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
  app.commandLine.appendSwitch('disable-background-timer-throttling');
}
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true } },
]);
app.setAppUserModelId(APP_ID);
Menu.setApplicationMenu(null);
if (!cli.smoke && !app.requestSingleInstanceLock()) app.exit(0);

let settings;
let store;
let sharePoint = null;
let mainWindow = null;
let splash = null;
let engines = null;
let resin = null; // the resin slicer: EZSlicer's engine (hangar/main/resin/service.js)
let profiles = null; // the team's resin and support profiles on jET Lists (hangar/main/resin/team-profiles.js)
let signin = null;
let shop = null;
let printers = null;
let selfUpdate = null; // EZSlicer's own updates from jET Releases (self-update.js)
// models handed over (handoff.js) before the window took them
const incoming = { ready: false, pending: filesFrom(process.argv).files };

// ---- the team lists folder (as Hangar finds it) -----------------------------------------------------
// --data, the folder picked in Settings, team-config.json's dataFolder (next to the exe, in resources/, or this
// app's folder; the same file as Hangar's), its SharePoint folder, then a folder on this PC.
function readTeamConfig() {
  for (const dir of [path.dirname(app.getPath('exe')), process.resourcesPath, APP_ROOT].filter(Boolean)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'team-config.json'), 'utf8'));
      if (cfg && typeof cfg === 'object') return { ...cfg, file: path.join(dir, 'team-config.json') };
    } catch {
      // not here
    }
  }
  return {};
}

function dataFolder() {
  if (cli.data) return { path: path.resolve(cli.data), source: 'command line' };
  const own = settings.get('dataFolder');
  if (own) return { path: own, source: 'settings' };
  const team = readTeamConfig();
  if (team.dataFolder) return { path: expandEnv(team.dataFolder), source: 'team' };
  if (sharePoint?.path) return { path: sharePoint.path, source: 'sharepoint' };
  return { path: path.join(app.getPath('userData'), 'data'), source: 'local' };
}

function currentUser() {
  const name = String(settings.get('displayName') ?? '').trim() || (signin?.state?.state === 'signed-in' ? String(signin.state.name ?? '').trim() : '');
  if (name) return name;
  try {
    return os.userInfo().username;
  } catch {
    return 'someone';
  }
}

// When the team folder can't be reached (off the network), the last copy of each list is shown, read-only,
// and the folder is checked again every 20 seconds (as in Hangar's main.js).
const PROBE_TIMEOUT_MS = 4500;
const LIST_TIMEOUT_MS = 20000;
const RECHECK_MS = 20000;
const OFFLINE_MESSAGE = 'EZSlicer canâ€™t reach the team lists folder right now (off the Janelia network or VPN?). Nothing was changed. You can save again once itâ€™s back; EZSlicer reconnects by itself.';
let folderOnline = true;
let offlineSince = null;
let folderReady = Promise.resolve();
let pendingCheck = null;
// a stuck network call would hold EZSlicer open: the share is checked in a small process that's killed if it hangs
const PROBE_SCRIPT = "const fs=require('fs');const r=process.argv[1];try{fs.mkdirSync(r,{recursive:true});fs.accessSync(r,fs.constants.W_OK);process.exit(0)}catch{process.exit(1)}";

function probeInChild(root) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(process.execPath, ['-e', PROBE_SCRIPT, root], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, stdio: 'ignore' });
    } catch {
      resolve(false);
      return;
    }
    const timer = setTimeout(() => {
      child.kill();
      resolve(false);
    }, PROBE_TIMEOUT_MS);
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve(code === 0);
    });
    child.on('error', () => {
      clearTimeout(timer);
      resolve(false);
    });
  });
}

const isNetworkPath = (p) => /^\\\\|^\/\//.test(p);
function checkFolder() {
  const root = dataFolder().path;
  if (!pendingCheck) {
    pendingCheck = (isNetworkPath(root)
      ? probeInChild(root)
      : fs.promises.mkdir(root, { recursive: true }).then(() => fs.promises.access(root, fs.constants.W_OK)).then(() => true, () => false))
      .finally(() => { pendingCheck = null; });
  }
  return pendingCheck;
}

function folderStatus() {
  return { online: folderOnline, offlineSince, path: dataFolder().path, copyAt: offlineSince ? copyTime() : null };
}

async function setFolderOnline(on) {
  if (folderOnline === on) return;
  folderOnline = on;
  if (on) {
    offlineSince = null;
    try {
      store.ensure();
    } catch {
      // shown when a save is tried
    }
    store.startWatching();
  } else {
    offlineSince = new Date().toISOString();
    store.stopWatching();
  }
  sendToRenderer('data:status', folderStatus());
  for (const list of LISTS) sendToRenderer('data:changed', list);
}

async function folderTrouble() {
  if (folderOnline && !(await checkFolder())) await setFolderOnline(false);
}

const COPY_DIR = () => path.join(app.getPath('userData'), 'team-copy');
const lastCopied = new Map();
function saveCopy(list, rows) {
  const key = `${dataFolder().path}|${list}`;
  const body = JSON.stringify(rows);
  if (lastCopied.get(key) === body) return;
  lastCopied.set(key, body);
  const json = JSON.stringify({ folder: dataFolder().path, savedAt: new Date().toISOString(), rows });
  fs.promises.mkdir(COPY_DIR(), { recursive: true }).then(() => fs.promises.writeFile(path.join(COPY_DIR(), `${list}.json`), json)).catch(() => {});
}
function readCopy(list) {
  try {
    const copy = JSON.parse(fs.readFileSync(path.join(COPY_DIR(), `${list}.json`), 'utf8'));
    return copy.folder === dataFolder().path && Array.isArray(copy.rows) ? copy : null;
  } catch {
    return null;
  }
}
function copyTime() {
  return LISTS.map((l) => readCopy(l)?.savedAt).filter(Boolean).sort()[0] ?? null;
}

// ---- app:// (the page and its files) ------------------------------------------------------------------
const ROUTES = [
  ['/vendor/three/', path.join(APP_ROOT, 'node_modules', 'three', 'build')],
  ['/assets/app/', path.join(SRC, 'assets', 'app')], // EZSlicer's own icon
  ['/assets/', path.join(HANGAR, 'assets')],
  ['/host/', path.join(SRC, 'host')],
  ['/', path.join(HANGAR, 'renderer')],
];

function registerAppProtocol() {
  protocol.handle('app', (request) => {
    const url = new URL(request.url);
    if (url.host !== 'hangar') return new Response('Not found', { status: 404 });
    const pathname = decodeURIComponent(url.pathname);
    if (pathname === '/' || pathname === '/index.html') return net.fetch(pathToFileURL(path.join(SRC, 'host', 'index.html')).toString());
    // a sliced resin layer: /resin-layers/<job id>/<layer number, from 1> (as in Hangar)
    const layer = /^\/resin-layers\/([\w-]+)\/(\d+)$/.exec(pathname);
    if (layer) {
      const file = resin?.layerFile(layer[1], layer[2]);
      return file ? net.fetch(pathToFileURL(file).toString()) : new Response('Not found', { status: 404 });
    }
    for (const [prefix, base] of ROUTES) {
      if (!pathname.startsWith(prefix)) continue;
      const target = path.resolve(base, pathname.slice(prefix.length));
      if (target !== base && !target.startsWith(base + path.sep)) return new Response('Forbidden', { status: 403 });
      return net.fetch(pathToFileURL(target).toString());
    }
    return new Response('Not found', { status: 404 });
  });
}

// ---- windows ------------------------------------------------------------------------------------------
const THEME_CHROME = {
  dark: { background: '#070b16', titlebar: '#0a1020', symbol: '#c9cfe3' },
  light: { background: '#f3f4f9', titlebar: '#f8f9fc', symbol: '#2a3352' },
};
const DARK_CHROME = {
  graphite: { background: '#141518', titlebar: '#111214', symbol: '#d4d7dc' },
  slate: { background: '#1a1f2a', titlebar: '#161a23', symbol: '#d6dce6' },
};
function resolvedTheme() {
  const theme = settings.get('theme');
  if (theme === 'system') return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
  return theme === 'light' ? 'light' : 'dark';
}
const darkColors = () => (settings.get('darkColors') in DARK_CHROME ? settings.get('darkColors') : 'midnight');
const themeChrome = (theme) => (theme === 'dark' && DARK_CHROME[darkColors()]) || THEME_CHROME[theme];
const isWebLink = (url) => /^https?:\/\//i.test(String(url ?? '')) || /^mailto:/i.test(String(url ?? ''));

function savedBounds() {
  const saved = settings.get('window');
  if (!saved) return {};
  const onScreen = screen.getAllDisplays().some(({ workArea: a }) => saved.x >= a.x - 40 && saved.y >= a.y - 40 && saved.x < a.x + a.width - 80 && saved.y < a.y + a.height - 80);
  return onScreen ? saved : { width: saved.width, height: saved.height };
}

function sendToRenderer(channel, ...args) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, ...args);
}

function createSplash() {
  splash = new BrowserWindow({
    width: 420, height: 260, frame: false, resizable: false, show: false, skipTaskbar: true,
    alwaysOnTop: !cli.smoke, backgroundColor: '#140f26', icon: ICON,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  if (cli.smoke) splash.setPosition(OFF_SCREEN, OFF_SCREEN);
  splash.loadFile(path.join(SRC, 'splash', 'splash.html'));
  splash.once('ready-to-show', () => (cli.smoke ? splash.showInactive() : splash.show()));
}

function createMain() {
  const saved = cli.smoke ? {} : savedBounds();
  const theme = resolvedTheme();
  const chrome = themeChrome(theme);
  mainWindow = new BrowserWindow({
    width: saved.width ?? 1480,
    height: saved.height ?? 940,
    x: cli.smoke ? OFF_SCREEN : saved.x,
    y: cli.smoke ? OFF_SCREEN : saved.y,
    minWidth: 980,
    minHeight: 640,
    show: false,
    title: 'EZSlicer',
    icon: ICON,
    backgroundColor: chrome.background,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: chrome.titlebar, symbolColor: chrome.symbol, height: TITLEBAR_HEIGHT },
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
      preload: path.join(SRC, 'preload.cjs'),
      backgroundThrottling: !cli.smoke,
      additionalArguments: cli.smoke ? [`--ezslicer-smoke=${JSON.stringify({
        model: argValue('smoke-model') ?? null,
        slice: process.argv.includes('--smoke-slice'),
        tab: argValue('smoke-tab') ?? null,
        supports: argValue('smoke-supports') ?? null,
        update: process.argv.includes('--smoke-update'),
        updateUi: process.argv.includes('--smoke-update-ui'),
        settings: process.argv.includes('--smoke-settings'),
      })}`] : [],
    },
  });
  mainWindow.once('ready-to-show', () => {
    if (cli.smoke) mainWindow.showInactive();
    else {
      if (saved.isMaximized) mainWindow.maximize();
      mainWindow.show();
      mainWindow.focus();
    }
    setTimeout(() => {
      if (splash && !splash.isDestroyed()) splash.close();
    }, 1800);
  });
  const remember = () => {
    if (cli.smoke || !mainWindow || mainWindow.isDestroyed()) return;
    settings.set({ window: { ...mainWindow.getNormalBounds(), isMaximized: mainWindow.isMaximized() } });
  };
  mainWindow.on('close', remember);
  mainWindow.on('resized', remember);
  mainWindow.on('moved', remember);
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isWebLink(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith('app://hangar/')) return;
    event.preventDefault();
    if (isWebLink(url)) shell.openExternal(url);
  });
  mainWindow.loadURL(`app://hangar/index.html?theme=${theme}&dark=${darkColors()}`);
  if (cli.smoke) runSmoke().catch((err) => {
    try {
      fs.writeFileSync(path.join(app.getPath('temp'), 'ezslicer-app-smoke-error.txt'), String(err.stack ?? err));
    } catch {
      // nowhere to say it
    }
    quit(1);
  });
}

// ---- IPC: what the resin slicer asks of Hangar's main process ------------------------------------------------
function registerIpc() {
  ipcMain.handle('app:info', () => ({
    name: 'EZSlicer',
    version: app.getVersion(),
    user: currentUser(),
    osUser: os.userInfo().username,
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    platform: process.platform,
    smoke: cli.smoke,
    hangar: (() => {
      try {
        return JSON.parse(fs.readFileSync(path.join(HANGAR, 'VENDORED.json'), 'utf8')).hangar;
      } catch {
        return null;
      }
    })(),
  }));
  ipcMain.handle('settings:get', () => settings.get());
  ipcMain.handle('settings:set', (_e, patch) => {
    // EZSlicer doesn't do kiosk mode
    const { kiosk: _kiosk, kioskPin: _pin, ...allowed } = patch ?? {};
    return settings.set(allowed);
  });
  setUpNotify({
    ipcMain,
    clicked: (id) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
      }
      sendToRenderer('notify:clicked', id);
    },
  });
  ipcMain.handle('window:focus', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });
  ipcMain.handle('window:zoom', () => ({ factor: mainWindow?.webContents.getZoomFactor() ?? 1, auto: true, autoFactor: 1 }));
  ipcMain.handle('window:titlebar', (_e, { color, symbolColor } = {}) => {
    try {
      mainWindow?.setTitleBarOverlay({ color, symbolColor, height: Math.round(TITLEBAR_HEIGHT * mainWindow.webContents.getZoomFactor()) });
      mainWindow?.setBackgroundColor(color);
    } catch {
      // not on this platform
    }
  });
  ipcMain.handle('incoming:take', () => {
    incoming.ready = true;
    return incoming.pending.splice(0);
  });

  // ---- the team lists (Hangar's store.js, the same file and lock as Hangar) ----
  ipcMain.handle('data:list', async (_e, list) => {
    await folderReady;
    const prof = PROFILE_LISTS[list];
    if (prof) return prof.local ? profiles.localList(prof.kind) : profiles.list(prof.kind);
    if (folderOnline) {
      const reading = store.listAsync(list);
      try {
        const rows = await Promise.race([
          reading,
          new Promise((_, reject) => setTimeout(() => reject(Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' })), LIST_TIMEOUT_MS)),
        ]);
        if (!store.damaged) saveCopy(list, rows);
        return rows;
      } catch (err) {
        if (err.code === 'EDAMAGED') return readCopy(list)?.rows ?? [];
        // a slow share (the first read after logging on can take longer): when the list does come, the window
        // is told and reads it again (data:changed), instead of keeping the empty answer
        if (err.code === 'ETIMEDOUT') {
          reading.then((rows) => {
            if (!store.damaged) saveCopy(list, rows);
            sendToRenderer('data:changed', list);
          }).catch(() => {});
          const copy = readCopy(list);
          if (copy) return copy.rows;
        }
        if (await checkFolder()) return [];
        await setFolderOnline(false);
      }
    }
    return readCopy(list)?.rows ?? [];
  });
  const change = async (list, run) => {
    await folderReady;
    if (!folderOnline && !(await checkFolder())) return { ok: false, offline: true, message: OFFLINE_MESSAGE };
    if (!folderOnline) await setFolderOnline(true);
    try {
      return run();
    } catch (err) {
      if (!(await checkFolder())) {
        await setFolderOnline(false);
        return { ok: false, offline: true, message: OFFLINE_MESSAGE };
      }
      if (['EPERM', 'EACCES'].includes(err.code)) {
        return { ok: false, message: `Your Windows account canâ€™t save to ${dataFolder().path}. Ask to be added to the jET group (HHMI\\jet), which can.` };
      }
      return { ok: false, message: err.message };
    }
  };
  ipcMain.handle('data:save', async (_e, list, entry, options = {}) => {
    const prof = PROFILE_LISTS[list];
    if (prof) {
      const opts = { expectedUpdatedAt: options.expectedUpdatedAt, force: Boolean(options.force) };
      const result = prof.local ? await profiles.localSave(prof.kind, entry, opts) : await profiles.save(prof.kind, entry, opts);
      if (result.ok && list === 'resins') mirrorResin('save', result.entry);
      return result;
    }
    return change(list, () => store.save(list, entry, { user: currentUser(), expectedUpdatedAt: options.expectedUpdatedAt, force: Boolean(options.force) }));
  });
  ipcMain.handle('data:remove', async (_e, list, id) => {
    const prof = PROFILE_LISTS[list];
    if (!prof) return change(list, () => store.remove(list, id, { user: currentUser() }));
    const result = prof.local ? profiles.localRemove(prof.kind, id) : await profiles.remove(prof.kind, id);
    if (result.ok && list === 'resins') mirrorResin('remove', { id });
    return result;
  });
  ipcMain.handle('data:restore', async (_e, list, id) => {
    const prof = PROFILE_LISTS[list];
    if (!prof) return change(list, () => store.restore(list, id, { user: currentUser() }));
    const result = prof.local ? profiles.localRestore(prof.kind, id) : await profiles.restore(prof.kind, id);
    if (result.ok && list === 'resins') mirrorResin('save', result.entry);
    return result;
  });
  // Team resins also stay in the lists file as a copy (Ask jET and the Excel copy read it there), as Hangar keeps
  // them; the team's own list is the one on jetliquid. A copy that can't be written now is caught up on a later save.
  const mirrorResin = (what, entry) => {
    if (!folderOnline) return;
    try {
      if (what === 'remove') store.remove('resins', entry.id, { user: currentUser() });
      else store.save('resins', entry, { user: currentUser(), force: true });
    } catch (err) {
      console.warn(`[profiles] the lists file's copy of the resins wasn't updated: ${err.message}`);
    }
  };
  // ---- the team's resin and support profiles on jetliquid (hangar/main/resin/team-profiles.js) ----
  const PROFILE_KINDS = { resins: ['resins', 'resins-local'], supports: ['resin-supports', 'resin-supports-local'] };
  const profileChanged = (kind) => { for (const list of PROFILE_KINDS[kind] ?? []) sendToRenderer('data:changed', list); };
  ipcMain.handle('profiles:status', () => profiles.status());
  ipcMain.handle('profiles:approve', async (_e, kind, id, options = {}) => {
    const result = await profiles.approve(kind, id, { replace: String(options?.replace ?? '') });
    if (result.ok) {
      profileChanged(kind);
      if (kind === 'resins') mirrorResin('save', result.entry);
    }
    return result;
  });
  ipcMain.handle('profiles:propose', async (_e, kind, localId) => {
    const result = await profiles.propose(kind, localId);
    if (result.ok) profileChanged(kind);
    return result;
  });
  ipcMain.handle('data:status', async () => {
    await folderReady;
    return folderStatus();
  });
  ipcMain.handle('data:retry', async () => {
    if (await checkFolder()) await setFolderOnline(true);
    return folderStatus();
  });
  ipcMain.handle('data:folder', async () => {
    await folderReady;
    const folder = dataFolder();
    return { ...(folderOnline ? store.folderInfo() : { path: folder.path, exists: false, writable: false, error: 'Canâ€™t be reached right now' }), ...folderStatus(), source: folder.source };
  });

  // a CSV of filaments or printers (the lists' Import); Excel workbooks are imported in jET Hangar
  const readTable = (file) => {
    const ext = path.extname(file).toLowerCase();
    if (ext !== '.csv' && ext !== '.txt') throw new Error('EZSlicer imports CSV files. Import Excel workbooks in jET Hangar, or save the sheet as CSV.');
    if (fs.statSync(file).size > 50 * 1024 * 1024) throw new Error('That file is over 50 MB.');
    const t = csvToObjects(fs.readFileSync(file, 'utf8'));
    return [{ sheet: path.basename(file), ...t, links: t.records.map(() => ({})) }];
  };
  ipcMain.handle('files:openTable', async (_e, { title } = {}) => {
    const result = await dialog.showOpenDialog(mainWindow, { title, filters: [{ name: 'CSV', extensions: ['csv'] }], properties: ['openFile'] });
    if (result.canceled || !result.filePaths[0]) return null;
    const file = result.filePaths[0];
    return { name: path.basename(file), path: file, tables: readTable(file), original: '' };
  });
  ipcMain.handle('files:readTable', (_e, file) => ({ name: path.basename(file), path: file, tables: readTable(file), original: '' }));
  ipcMain.handle('file:saveText', async (_e, { title, defaultName, filters, text } = {}) => {
    const result = await dialog.showSaveDialog(mainWindow, { title, defaultPath: path.join(app.getPath('documents'), defaultName ?? 'export.csv'), filters });
    if (result.canceled || !result.filePath) return null;
    fs.writeFileSync(result.filePath, `${String.fromCharCode(0xfeff)}${text ?? ''}`, 'utf8');
    return { path: result.filePath, name: path.basename(result.filePath) };
  });
  ipcMain.handle('shell:openExternal', (_e, url) => {
    if (!isWebLink(url)) return false;
    shell.openExternal(url);
    return true;
  });
  ipcMain.handle('shell:showItem', (_e, file) => {
    if (typeof file === 'string' && fs.existsSync(file)) shell.showItemInFolder(file);
  });

  // ---- jET Shop (the printers' live state and the shared queue) and the Windows sign-in ----
  const noShop = { ok: false, status: 0, data: { error: { code: 'unreachable', message: 'jET Shop isnâ€™t set up.' } } };
  ipcMain.handle('shop:snapshot', () => shop?.snapshot ?? null);
  ipcMain.handle('shop:refresh', () => shop?.refresh() ?? null);
  ipcMain.handle('shop:call', (_e, method, apiPath, body) => shop?.call(String(method), String(apiPath), body) ?? noShop);
  // the shared queue is the Bambu printers' (jET Shop): resin plates go straight to a resin printer
  ipcMain.handle('shop:enqueue', () => ({ ok: false, error: 'The print queue is for the Bambu printers: send a resin plate to a resin printer.' }));
  ipcMain.handle('signin:whoami', (_e, force) => signin?.whoami({ force: Boolean(force) }) ?? { state: 'unknown' });

  // ---- the resin slicer: EZSlicer's engine run by Hangar's own Python (hangar/main/resin/service.js) ----
  const plain = (err) => new Error(String(err?.message ?? err));
  ipcMain.handle('resin:status', () => resin.status());
  ipcMain.handle('resin:setup', () => resin.setup({
    fetch: (url, options) => net.fetch(url, options),
    onProgress: (p) => sendToRenderer('resin:setupProgress', p),
  }));
  ipcMain.handle('resin:preview', (_e, request) => resin.preview(request).catch((err) => {
    if (err.canceled) return { canceled: true };
    throw plain(err);
  }));
  ipcMain.handle('resin:slice', (_e, request) => resin.slice(request).catch((err) => {
    if (err.canceled) return { canceled: true };
    throw plain(err);
  }));
  ipcMain.handle('resin:cancel', (_e, kind) => resin.cancel(kind === 'preview' || kind === 'slice' ? kind : undefined));
  ipcMain.handle('resin:save', async (_e, id, name) => {
    const job = resin.job(id);
    if (!job) throw new Error('That slice is gone; slice again.');
    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'Save the sliced plate (for a USB stick)',
      defaultPath: path.join(app.getPath('documents'), `${String(name ?? 'plate').replace(/[^\w\- .()]/g, '_')}.${job.format}`),
      filters: [{ name: job.format === 'goo' ? 'Elegoo GOO file' : 'Chitu CTB file', extensions: [job.format] }],
    });
    if (result.canceled || !result.filePath) return null;
    return resin.saveTo(id, result.filePath);
  });
  ipcMain.handle('resin:choosePython', async () => {
    const result = await dialog.showOpenDialog(mainWindow, { title: 'Find python.exe (3.10 or newer)', filters: [{ name: 'Python', extensions: ['exe'] }], properties: ['openFile'] });
    if (result.canceled || !result.filePaths[0]) return { canceled: true };
    settings.set({ resinPython: result.filePaths[0] });
    return resin.status();
  });
  // ---- the resin printers on the network (EZSlicer's engine: /api/v1/printers/...), as in Hangar ----
  // printer: { id, ip, protocol: 'chitu' | 'sdcp', mainboardId }
  const resinTarget = (p) => ({ id: String(p?.id ?? ''), ip: String(p?.ip ?? '').trim(), protocol: p?.protocol ?? '', mainboardId: p?.mainboardId ?? '' });
  ipcMain.handle('resinPrinters:discover', async (_e, ips) => {
    const reply = await resin.run('printer-discover', 'printer-discover', { targets: (Array.isArray(ips) ? ips : []).map(String), timeout: 2.5 });
    return reply.printers ?? [];
  });
  ipcMain.handle('resinPrinters:status', async (_e, list) => {
    const reply = await resin.run('printer-status', 'printer-status-all', { printers: (Array.isArray(list) ? list : []).map(resinTarget) });
    return reply.statuses ?? [];
  });
  // Upload a sliced plate (named after the part; never over a file already there) and, if asked, start it.
  // The printer refuses while it's printing.
  ipcMain.handle('resinPrinters:send', async (_e, printer, jobId, { name = '', start = false } = {}) => {
    const job = resin.job(jobId);
    if (!job) throw new Error('That slice is gone; slice again.');
    // never over a print on it (asked just now, not the window's view)
    const check = await resin.run(`printer-check-${printer?.id}`, 'printer-status-all', { printers: [resinTarget(printer)] }).catch(() => null);
    const now = check?.statuses?.[0];
    if (now?.ok) refuseBusy({ state: resinState(now), job: String(now.filename ?? '').split('/').pop() }, printer?.name || 'That printer');
    const safe = `${String(name || job.name || 'plate').replace(/[^\w\- .()]/g, '_').trim().slice(0, 60) || 'plate'}.${job.format}`;
    const dir = path.join(path.dirname(job.file), 'send');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, safe);
    fs.copyFileSync(job.file, file);
    try {
      const sent = await resin.run(`printer-send-${printer?.id}`, 'printer-send', { printer: resinTarget(printer), path: file, start: Boolean(start) }, {
        onMessage: (msg) => sendToRenderer('resinPrinters:progress', printer?.id, { message: msg.message, fraction: msg.fraction }),
      });
      // the plate's picture, for the Printers tab's card while it prints (never stops a send)
      try {
        if (sent?.remoteName) resin.recordSent({ printerId: printer?.id, name: sent.remoteName, file });
      } catch {
        // no picture on the card, that's all
      }
      return sent;
    } catch (err) {
      throw new Error(String(err.message ?? err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
    }
  });
  ipcMain.handle('resinPrinters:picture', (_e, printerId, name) => resin.sentPicture(printerId, name));
  ipcMain.handle('resinPrinters:control', async (_e, printer, action) => {
    if (!['pause', 'resume', 'stop'].includes(action)) throw new Error(`Unknown action ${action}`);
    const reply = await resin.run(`printer-control-${printer?.id}`, 'printer-control', { printer: resinTarget(printer), action });
    return reply.status ?? null;
  });

  // ---- models (Hangar's reader: STL, 3MF, OBJ, STEP with Inventor's orientation) ----
  const rememberFolder = (file) => {
    try {
      settings.set({ modelFolders: withFolder(settings.get('modelFolders'), file) });
    } catch {
      // not worth failing over
    }
  };
  ipcMain.handle('models:read', async (_e, file) => {
    const out = await readModel(file);
    rememberFolder(file);
    return out;
  });
  ipcMain.handle('models:preview', (_e, file) => {
    if (!MODEL_EXT.has(path.extname(String(file)).toLowerCase())) throw new Error('Not an STL or STEP file.');
    return readModel(file);
  });
  ipcMain.handle('models:recent', () => recentModels({
    readShortcut: (lnk) => {
      try {
        return shell.readShortcutLink(lnk).target || null;
      } catch {
        return null;
      }
    },
    folders: settings.get('modelFolders') ?? [],
    standard: ['downloads', 'desktop', 'documents'].map((name) => {
      try {
        return app.getPath(name);
      } catch {
        return null;
      }
    }).filter(Boolean),
  }));
  ipcMain.handle('models:open', async (_e, options) => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Open models',
      filters: [{ name: '3D models', extensions: ['stl', ...(options?.step ? ['step', 'stp'] : []), '3mf', 'obj'] }],
      properties: ['openFile', 'multiSelections'],
    });
    if (result.canceled) return [];
    const out = [];
    for (const file of result.filePaths) {
      try {
        out.push(...(await readModel(file)));
        rememberFolder(file);
      } catch (err) {
        out.push({ name: path.basename(file), error: err.message });
      }
    }
    return out;
  });

  // ---- printers (through jET Shop) and the print queue ----
  ipcMain.handle('printers:connect', async (_e, printer) => {
    try {
      return await printers.connect(printer);
    } catch (err) {
      return { error: err.message };
    }
  });
  ipcMain.handle('printers:refresh', (_e, id) => printers.refresh(id));
  ipcMain.handle('printers:jobInfo', (_e, id, options) => printers.jobInfo(id, { force: Boolean(options?.force) }));
  ipcMain.handle('printers:command', (_e, id, name) => printers.command(id, name));
  ipcMain.handle('printers:disconnect', (_e, id) => printers.disconnect(id));
  ipcMain.handle('printers:print', () => {
    throw new Error('EZSlicer slices for the resin printers; print on the Bambu printers from ezFDM or jET Hangar.');
  });

  // ---- EZSlicer's own updates (jET Releases app ezslicer-app) ----
  ipcMain.handle('updates:check', async () => {
    try {
      return await selfUpdate.check();
    } catch (err) {
      return { ok: false, error: err.message, current: app.getVersion() };
    }
  });
  ipcMain.handle('updates:install', (_e, channel) => selfUpdate.install(channel === 'dev' ? 'dev' : 'safe'));

  // ---- the off-screen check ----
  ipcMain.handle('smoke:report', (_e, r) => smokeReport.resolve(r));
}

// ---- the off-screen check (--smoke) -------------------------------------------------------------------
const smokeReport = (() => {
  let done;
  const promise = new Promise((r) => { done = r; });
  return { promise, resolve: (r) => { done(r); return true; } };
})();

async function runSmoke() {
  const out = path.resolve(cli.smokeOut ?? path.join(app.getPath('temp'), 'ezslicer-app-smoke-out'));
  fs.mkdirSync(out, { recursive: true });
  const wc = mainWindow.webContents;
  const errors = [];
  wc.on('console-message', (e) => {
    if (e.level === 'error') errors.push(e.message);
  });
  wc.on('render-process-gone', (_e, d) => errors.push(`renderer gone: ${d.reason}`));
  const started = Date.now();
  // the shell runs the check itself (host/shell.js) and reports here
  const report = await Promise.race([smokeReport.promise, new Promise((r) => setTimeout(() => r({ ok: false, error: 'no report in 10 minutes' }), 600000))]);
  // an update is going in: the report now, and the update's restart quits (and runs the check again, off-screen)
  if (report?.updating) {
    fs.writeFileSync(path.join(out, 'smoke.json'), JSON.stringify({ ...report, version: app.getVersion(), execPath: process.execPath }, null, 2));
    return;
  }
  await new Promise((r) => setTimeout(r, 1500));
  fs.writeFileSync(path.join(out, 'window.png'), (await wc.capturePage()).toPNG());
  const snap = shop?.snapshot;
  const result = {
    ...report,
    ms: Date.now() - started,
    menuBar: Menu.getApplicationMenu() === null ? 'none' : 'present',
    splashSeen: Boolean(splash),
    consoleErrors: errors,
    dataFolder: dataFolder(),
    folderOnline,
    shop: snap ? { reachable: snap.reachable, printers: (snap.printers ?? []).length } : null,
    engine: await resin?.status().catch((err) => ({ error: err.message })),
    profiles: await profiles?.status().catch((err) => ({ error: err.message })),
    signin: signin?.state ?? null,
    version: app.getVersion(),
    execPath: process.execPath,
  };
  fs.writeFileSync(path.join(out, 'smoke.json'), JSON.stringify(result, null, 2));
  quit(report?.ok && !errors.length ? 0 : 1);
}

// Stops EZSlicer's engine and jET Shop's polling first: Electron doesn't finish exiting while a piped child runs.
function quit(code) {
  try {
    shop?.stop?.();
    resin?.cancel?.(); // a slice still running would keep its Python going
    engines?.stopAll?.();
  } catch {
    // quitting anyway
  }
  setTimeout(() => app.exit(code), 500);
}

// ---- start ---------------------------------------------------------------------------------------------
app.whenReady().then(async () => {
  settings = new Settings(path.join(app.getPath('userData'), 'settings.json'));
  if (!cli.data) {
    const team = readTeamConfig();
    sharePoint = team.sharepoint ? await findSharePointFolder(team.sharepoint).catch(() => null) : null;
  }
  store = new RecordStore({
    getRoot: () => dataFolder().path,
    lists: LISTS,
    onChange: (list) => sendToRenderer('data:changed', list),
    onConflict: (list, info) => sendToRenderer('data:conflict', list, { id: info.id, keptBy: info.kept?.updatedBy ?? '', keptAt: info.kept?.updatedAt ?? '', parked: info.parked }),
    onTrouble: () => folderTrouble(),
  });
  registerAppProtocol();
  registerIpc();
  if (!cli.smoke) registerProtocol(app, { root: APP_ROOT, isPackaged: app.isPackaged });
  createSplash();
  folderReady = (async () => {
    folderOnline = await checkFolder();
    offlineSince = folderOnline ? null : new Date().toISOString();
    if (folderOnline) {
      try {
        store.ensure();
      } catch (err) {
        console.error(`[data] can't use ${dataFolder().path}: ${err.message}`);
      }
      store.startWatching();
    }
  })();
  setInterval(async () => {
    if (store && !folderOnline && (await checkFolder())) await setFolderOnline(true);
  }, RECHECK_MS).unref();

  const gatewayHost = () => process.env.HANGAR_GATEWAY_HOST?.trim() || settings.get('gatewayHost') || DEFAULT_GATEWAY_HOST;
  signin = new SignIn({ host: gatewayHost, fetch: (u, o) => net.fetch(String(u), o), onChange: (s) => sendToRenderer('signin:changed', s) });
  shop = new ShopApp({
    host: () => process.env.HANGAR_SHOP_HOST?.trim() || settings.get('shopHost') || `${gatewayHost().replace(/\/+$/, '')}/shop`,
    fetch: (u, o) => net.fetch(String(u), o),
    onChange: (s) => {
      sendToRenderer('shop:changed', s);
      printers?.changed();
    },
  });
  if (!cli.smoke || process.env.HANGAR_SMOKE_SIGNIN) folderReady.then(() => signin.whoami().catch(() => {})).then(() => shop.start());
  engines = new EngineHost({ fetch: (u, o) => net.fetch(String(u), o), log: (m) => console.log(m) });
  // EZSlicer's engine: the package jET Hangar pins (src/hangar/integrations.json, the version its resin slicer is
  // tested with), downloaded on first use and run by Hangar's own Python, exactly as in Hangar
  resin = new ResinService({
    userData: app.getPath('userData'),
    pythonOverride: () => settings.get('resinPython') ?? '',
    onProgress: (p) => sendToRenderer('resin:progress', p),
    engines,
    enginePackage: () => ENGINE_PACKAGE,
    fetch: (url, options) => net.fetch(url, options),
  });
  // the team's resin and support profiles: jET Lists on jetliquid, through the jET Gateway's Windows sign-in (an
  // off-screen check stays off it unless HANGAR_SMOKE_SIGNIN=1), with this PC's copies when it can't be reached
  const env = (name) => process.env[name]?.trim() || '';
  const lists = new JetLists({
    host: () => env('HANGAR_LISTS_HOST') || settings.get('loanListsHost') || DEFAULT_LISTS_HOST,
    key: () => env('HANGAR_LISTS_KEY'),
    shareDir: () => {
      if (!folderOnline) return '';
      const dir = path.join(dataFolder().path, 'jET Asset Loan');
      return fs.existsSync(dir) ? dir : '';
    },
    gateway: () => (env('HANGAR_LISTS_HOST') || settings.get('loanListsHost') ? '' : `${gatewayHost().replace(/\/+$/, '')}/lists`),
    fetch: (u, o) => net.fetch(String(u), o),
  });
  profiles = new TeamProfiles({
    lists: () => (cli.smoke && !env('HANGAR_LISTS_HOST') && !env('HANGAR_SMOKE_SIGNIN') ? null : lists),
    dir: path.join(app.getPath('userData'), 'team-profiles'),
    me: async () => {
      const roles = signin?.state?.state === 'signed-in' ? signin.state.roles ?? [] : [];
      return { name: currentUser(), roles, viaKey: false };
    },
    seeds: {
      // the first time: the resins from the lists file, and Light / Normal / Heavy
      resins: async () => (folderOnline ? await store.listAsync('resins').catch(() => []) : []),
      supports: () => builtInSupports(),
    },
    offline: () => false,
  });
  // another PC changed a profile: the window reloads that list (every two minutes while EZSlicer runs)
  setInterval(async () => {
    for (const kind of ['resins', 'supports']) {
      try {
        if (await profiles.changed(kind)) sendToRenderer('data:changed', kind === 'resins' ? 'resins' : 'resin-supports');
      } catch { /* next time */ }
    }
  }, 120000).unref?.();
  forgetAccessCodes(app.getPath('userData'));
  const releases = new Releases({
    host: () => process.env.EZSLICER_RELEASES_HOST?.trim() || settings.get('releasesHost') || `${gatewayHost().replace(/\/+$/, '')}/releases`,
    fetch: (u, o) => net.fetch(String(u), o),
  });
  selfUpdate = new SelfUpdate({
    releases,
    version: app.getVersion(),
    isPackaged: app.isPackaged,
    isDev: () => Boolean(signin?.has('dev')),
    // packages come through the gateway: send the Windows sign-in's session cookie
    fetch: (u, o) => net.fetch(String(u), { credentials: 'include', ...o }),
    logDir: app.getPath('userData'),
    quit: () => quit(0),
    // an off-screen check's restart stays off-screen (and keeps its own settings)
    relaunchArgs: () => (cli.smoke ? ['--smoke', `--smoke-out=${path.resolve(cli.smokeOut ?? '')}-after`, ...(cli.userData ? [`--user-data=${cli.userData}`] : [])]
      : process.argv.slice(1).filter((a) => /^--(user-data|data)=/.test(a))),
    onProgress: (p) => sendToRenderer('updates:progress', p),
  });
  printers = new ShopPrinters({ shop: () => shop, onStatus: (id, status) => sendToRenderer('printers:status', id, status) });
  createMain();
});

app.on('second-instance', (_event, argv) => {
  const { files } = filesFrom(argv);
  if (files.length) {
    if (incoming.ready) sendToRenderer('incoming:files', files);
    else incoming.pending.push(...files);
  }
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
});
nativeTheme.on('updated', () => sendToRenderer('theme:system', nativeTheme.shouldUseDarkColors ? 'dark' : 'light'));
app.on('window-all-closed', () => app.quit());
let quitting = false;
app.on('before-quit', (e) => {
  if (quitting) return;
  quitting = true;
  e.preventDefault();
  quit(0);
});

// window.hangar for jET Hangar's resin slicer (3D Print, src/hangar/, copied by tools/sync-hangar.mjs): the calls
// it makes, with Hangar's own channel names, answered by src/main/main.js. The FDM slicer's calls say it's ezFDM's;
// sections 3D Print doesn't use aren't here.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

function subscribe(channel, callback) {
  const handler = (_event, ...args) => callback(...args);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('hangar', {
  info: () => ipcRenderer.invoke('app:info'),
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    set: (patch) => ipcRenderer.invoke('settings:set', patch),
    onChanged: (callback) => subscribe('settings:changed', callback),
  },
  // EZSlicer has one window: 3D Print can't tear anything off
  windows: {
    open: async () => ({ ok: false, error: 'EZSlicer has one window.' }),
    list: async () => ({ windows: [], self: null }),
    focus: async () => false,
    close: async () => false,
    closeAll: async () => false,
    showInMain: async () => false,
    setLiveUrl: async () => {},
    menu: async () => null,
    onChanged: () => () => {},
    onShow: () => () => {},
  },
  notify: {
    show: (msg) => ipcRenderer.invoke('notify:show', msg),
    onClicked: (callback) => subscribe('notify:clicked', callback),
  },
  window: {
    setTitleBarColors: (colors) => ipcRenderer.invoke('window:titlebar', colors),
    focus: () => ipcRenderer.invoke('window:focus'),
    zoom: (step) => ipcRenderer.invoke('window:zoom', step),
    onSystemTheme: (callback) => subscribe('theme:system', callback),
    onNav: () => () => {},
  },
  data: {
    list: (list) => ipcRenderer.invoke('data:list', list),
    save: (list, entry, options) => ipcRenderer.invoke('data:save', list, entry, options),
    remove: (list, id) => ipcRenderer.invoke('data:remove', list, id),
    restore: (list, id) => ipcRenderer.invoke('data:restore', list, id),
    folder: () => ipcRenderer.invoke('data:folder'),
    status: () => ipcRenderer.invoke('data:status'),
    retry: () => ipcRenderer.invoke('data:retry'),
    onStatus: (callback) => subscribe('data:status', callback),
    onChanged: (callback) => subscribe('data:changed', callback),
    // vendors' and logos' helpers are Hangar's (its Vendors section): not in EZSlicer
    lookupVendor: async () => ({ ok: false, error: 'Look vendors up in jET Hangar.' }),
    previewLogo: async () => '',
    onConflict: (callback) => subscribe('data:conflict', callback),
  },
  // the team's resin and support profiles on jetliquid (main: hangar/main/resin/team-profiles.js); kind: 'resins' | 'supports'.
  // Reading and saving them goes through data:* like any list ('resins', 'resin-supports', and '-local' for this PC's).
  profiles: {
    status: () => ipcRenderer.invoke('profiles:status'),
    approve: (kind, id, options) => ipcRenderer.invoke('profiles:approve', kind, id, options),
    propose: (kind, localId) => ipcRenderer.invoke('profiles:propose', kind, localId),
  },
  // models another program handed over (main: handoff.js)
  incoming: {
    take: () => ipcRenderer.invoke('incoming:take'),
    onFiles: (callback) => subscribe('incoming:files', callback),
  },
  files: {
    openTable: (options) => ipcRenderer.invoke('files:openTable', options),
    readTable: (file) => ipcRenderer.invoke('files:readTable', file),
    saveText: (options) => ipcRenderer.invoke('file:saveText', options),
    pathFor: (file) => {
      if (file && typeof file === 'object' && typeof file.path === 'string' && file.handedOver) return file.path;
      try {
        return webUtils.getPathForFile(file);
      } catch {
        return '';
      }
    },
  },
  shell: {
    openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
    showItem: (file) => ipcRenderer.invoke('shell:showItem', file),
  },
  // the FDM slicer is ezFDM's (or jET Hangar's 3D Print): EZSlicer says so. Models are read with Hangar's reader.
  slicer: {
    status: async () => ({ via: 'none', found: false, own: {}, error: 'FDM printing is in ezFDM or jET Hangar. EZSlicer slices resin plates.' }),
    catalogue: async () => null,
    userFilaments: async () => [],
    presetValues: async () => ({}),
    setup: async () => { throw new Error('FDM printing is in ezFDM or jET Hangar.'); },
    onSetupProgress: () => () => {},
    slice: async () => { throw new Error('FDM printing is in ezFDM or jET Hangar.'); },
    cancel: async () => false,
    preview: async () => null,
    presetSettings: async () => ({}),
    pauses: async () => ({ applied: [] }),
    recentModels: () => ipcRenderer.invoke('models:recent'),
    previewModel: (file) => ipcRenderer.invoke('models:preview', file),
    save: async () => null,
    saveProject: async () => null,
    openProject: async () => null,
    openInSlicer: async () => false,
    onProgress: () => () => {},
    readModel: (file) => ipcRenderer.invoke('models:read', file),
    openModels: (options) => ipcRenderer.invoke('models:open', options),
  },
  // the resin slicer: EZSlicer's engine (main: hangar/main/resin/service.js)
  resin: {
    status: () => ipcRenderer.invoke('resin:status'),
    setup: () => ipcRenderer.invoke('resin:setup'), // download + unpack Hangar's own Python
    onSetupProgress: (callback) => subscribe('resin:setupProgress', callback),
    choosePython: () => ipcRenderer.invoke('resin:choosePython'),
    preview: (request) => ipcRenderer.invoke('resin:preview', request), // supports for the 3D view
    slice: (request) => ipcRenderer.invoke('resin:slice', request),
    cancel: (kind) => ipcRenderer.invoke('resin:cancel', kind),
    save: (id, name) => ipcRenderer.invoke('resin:save', id, name),
    onProgress: (callback) => subscribe('resin:progress', callback),
    layerUrl: (id, n) => `app://hangar/resin-layers/${encodeURIComponent(id)}/${n}`,
  },
  printers: {
    connect: (printer) => ipcRenderer.invoke('printers:connect', printer),
    refresh: (id) => ipcRenderer.invoke('printers:refresh', id),
    command: (id, name) => ipcRenderer.invoke('printers:command', id, name),
    disconnect: (id) => ipcRenderer.invoke('printers:disconnect', id),
    print: (printer, jobId, options) => ipcRenderer.invoke('printers:print', printer, jobId, options),
    jobInfo: (id, options) => ipcRenderer.invoke('printers:jobInfo', id, options),
    onStatus: (callback) => subscribe('printers:status', callback),
    onProgress: (callback) => subscribe('printers:progress', callback),
  },
  // the resin printers on the network (Jupiter: ChiTu LAN, Mars 5 Ultra: Elegoo SDCP)
  resinPrinters: {
    discover: (ips) => ipcRenderer.invoke('resinPrinters:discover', ips),
    status: (list) => ipcRenderer.invoke('resinPrinters:status', list),
    send: (printer, jobId, options) => ipcRenderer.invoke('resinPrinters:send', printer, jobId, options),
    control: (printer, action) => ipcRenderer.invoke('resinPrinters:control', printer, action),
    picture: (printerId, name) => ipcRenderer.invoke('resinPrinters:picture', printerId, name),
    onProgress: (callback) => subscribe('resinPrinters:progress', callback),
  },
  // the Bambu printers' shared queue isn't EZSlicer's (no Queue tab here)
  queue: {
    keep: async () => null,
    local: async () => [],
    adopt: async () => { throw new Error('The print queue is in ezFDM and jET Hangar.'); },
    tidy: async () => 0,
  },
  shop: {
    snapshot: () => ipcRenderer.invoke('shop:snapshot'),
    refresh: () => ipcRenderer.invoke('shop:refresh'),
    call: (method, path, body) => ipcRenderer.invoke('shop:call', method, path, body),
    enqueue: (jobId, meta) => ipcRenderer.invoke('shop:enqueue', jobId, meta),
    onChange: (callback) => subscribe('shop:changed', callback),
  },
  // EZSlicer's own updates from jET Releases (main: self-update.js)
  updates: {
    check: () => ipcRenderer.invoke('updates:check'), // { ok, current, safe, dev, update: { channel, version, notes } | null, mode }
    install: (channel) => ipcRenderer.invoke('updates:install', channel), // downloads, then EZSlicer restarts on it
    onProgress: (callback) => subscribe('updates:progress', callback),
  },
  signin: {
    whoami: (force) => ipcRenderer.invoke('signin:whoami', force),
    onChanged: (callback) => subscribe('signin:changed', callback),
  },
  // the off-screen check (main.js --smoke) only
  smoke: {
    config: (() => {
      const arg = process.argv.find((a) => a.startsWith('--ezslicer-smoke='));
      try {
        return arg ? JSON.parse(arg.slice('--ezslicer-smoke='.length)) : null;
      } catch {
        return null;
      }
    })(),
    report: (r) => ipcRenderer.invoke('smoke:report', r),
  },
});

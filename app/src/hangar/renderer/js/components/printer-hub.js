// The team's printers, live, for the whole app (ctx.printers): every Bambu printer in the team list
// as jET Shop on jetliquid sees it (main: bambu/shop-printers.js; no access codes on PCs), asks the resin printers how
// they're doing every few seconds (EZSlicer's network_printers through the resin bridge), keeps
// their status, fetches what each one is printing, and keeps the shared print queue tidy.
import { toast } from '../ui/popups.js';
import { play } from '../core/sounds.js';
import { printerAlerts } from './printer-alerts.js';
import { applySides as withSides } from '../slicer/filaments.js';
import { notify } from '../core/notify.js';
import { printerKind } from '../ui/printer-icons.js';

export const QUEUE = 'print-queue';
const RETRY_MS = 60 * 1000;
const EMIT_MS = 900;
export const RUNNING = ['Printing', 'Preparing', 'Paused', 'Slicing'];

export const jobBase = (name) => String(name ?? '').replace(/\.gcode\.3mf$|\.3mf$|\.gcode$/i, '').trim().toLowerCase();
export const target = (p) => ({ id: p.id, name: p.name, ip: String(p.ip ?? '').trim(), serial: String(p.serial ?? '').trim(), model: p.model });

// Elegoo resin printers: the protocol each model speaks (discovery confirms it)
export const RESIN_MODELS = { 'Elegoo Jupiter': 'chitu', 'Elegoo Mars 5 Ultra': 'sdcp' };
export const isResin = (p) => /^Elegoo\b/i.test(String(p?.model ?? ''));
const RESIN_IDLE_MS = 20 * 1000;
const RESIN_BUSY_MS = 8 * 1000;

export function mountPrinterHub(ctx) {
  const api = ctx.api.printers;
  const statuses = new Map(); // printer id -> status from jET Shop, or { state: 'Connecting' | 'Offline' }
  // Each AMS on the nozzle chosen for that printer (its amsSides, set in 3D Print: slicer/ams-sides.js),
  // over what the printer reports. Every status is stored through here, whoever stores it (the Send
  // dialog too), so the slicer, the Send dialog and the AMS views all see the same sides.
  const putStatus = statuses.set.bind(statuses);
  statuses.set = (id, st) => putStatus(id, withSides(st, ctx.store.peek('printers').find((p) => p.id === id)?.amsSides));
  const jobs = new Map(); // printer id -> { key, name, thumb, seconds, grams, filaments }
  const listeners = new Set();
  const timers = new Map();
  const connected = new Map(); // printer id -> the target it's connected with
  let local = new Set(); // queue entries whose sliced plate is on this PC
  let ready = null;

  // FDM (Bambu) printers first, the X1s leading (as in the slicer's printer list), then the resin ones; each by name
  const rank = (p) => (isResin(p) ? 2 : printerKind(p.model) === 'x1' ? 0 : 1);
  const team = () => [...ctx.store.peek('printers')].sort((x, y) => rank(x) - rank(y) || String(x.name).localeCompare(String(y.name)));
  const me = () => ctx.myName?.() || String(ctx.settings.displayName ?? '').trim() || ctx.info?.osUser || '';
  const queueOf = (printerId) => ctx.store.peek(QUEUE)
    .filter((q) => q.printer === printerId)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || String(a.createdAt).localeCompare(String(b.createdAt)));

  // tell the views, at most about once a second per printer (a printing H2D reports every second)
  function emit(id, now = false) {
    if (now) {
      clearTimeout(timers.get(id));
      timers.delete(id);
      for (const fn of listeners) fn(id);
      return;
    }
    if (timers.has(id)) return;
    timers.set(id, setTimeout(() => {
      timers.delete(id);
      for (const fn of listeners) fn(id);
    }, EMIT_MS));
  }

  // nothing to load: jET Shop holds the printers' access codes (kept as a no-op for the callers below)
  async function loadCodes() {}

  async function connect(p, { quiet = false } = {}) {
    if (!p) return null;
    if (isResin(p)) {
      await pollResin();
      return statuses.get(p.id);
    }
    const before = statuses.get(p.id);
    if (!quiet || !before) {
      statuses.set(p.id, { ...(before ?? {}), state: before && !before.error ? before.state : 'Connecting', connecting: true });
      emit(p.id, true);
    }
    const res = await api.connect(target(p));
    if (res?.error) {
      statuses.set(p.id, { state: 'Offline', error: res.error, triedAt: Date.now() });
      connected.delete(p.id);
    } else {
      statuses.set(p.id, res);
      connected.set(p.id, JSON.stringify(target(p)));
      fetchJob(p.id, res);
    }
    emit(p.id, true);
    return statuses.get(p.id);
  }

  async function fetchJob(id, status, { force = false } = {}) {
    const key = status?.jobKey;
    if (!key) return;
    if (!force && jobs.get(id)?.key === key) return;
    if (!force) jobs.set(id, { key, name: status.job, loading: true });
    const info = await api.jobInfo(id, { force }).catch(() => null);
    if (statuses.get(id)?.jobKey !== key) return;
    const tries = (jobs.get(id)?.key === key ? jobs.get(id).tries ?? 0 : 0) + 1;
    jobs.set(id, { key, name: status.job, ...(info ?? {}), loading: false, tries });
    emit(id);
    // the printer's storage didn't answer (it's busy, or another app is on it): try again in a minute, a few times
    if ((!info || info.error) && tries < 5) {
      setTimeout(() => {
        const now = statuses.get(id);
        if (now?.jobKey === key && !jobs.get(id)?.thumb) fetchJob(id, now, { force: true });
      }, 60 * 1000);
    }
  }

  async function refresh(id) {
    const p = team().find((x) => x.id === id);
    if (!p) return null;
    const st = statuses.get(id);
    if (isResin(p)) {
      if (st) {
        statuses.set(id, { ...st, refreshing: true });
        emit(id, true);
      }
      await pollResin();
      return statuses.get(id);
    }
    if (!connected.has(id) || !st || st.error || st.state === 'Offline') {
      await loadCodes();
      return connect(p);
    }
    statuses.set(id, { ...st, refreshing: true });
    emit(id, true);
    try {
      const res = await api.refresh(id);
      statuses.set(id, { ...res, refreshing: false });
      fetchJob(id, res, { force: jobs.get(id)?.found === false || Boolean(jobs.get(id)?.error) });
    } catch {
      return connect(p);
    }
    refreshLocal();
    emit(id, true);
    return statuses.get(id);
  }

  async function refreshAll() {
    await loadCodes();
    await Promise.all([...team().filter((p) => !isResin(p)).map((p) => refresh(p.id)), pollResin()]);
  }

  // printers added, changed or removed in the team list
  async function sync() {
    await loadCodes();
    const list = team();
    for (const id of [...statuses.keys()]) {
      if (list.some((p) => p.id === id)) continue;
      api.disconnect(id).catch(() => {});
      statuses.delete(id);
      jobs.delete(id);
      connected.delete(id);
    }
    if (list.some(isResin)) pollResin().then(scheduleResin);
    await Promise.all(list.filter((p) => !isResin(p)).map((p) => {
      const now = JSON.stringify(target(p));
      if (connected.get(p.id) === now && !statuses.get(p.id)?.error) return null;
      if (connected.has(p.id)) api.disconnect(p.id).catch(() => {});
      connected.delete(p.id);
      return connect(p);
    }));
  }

  // ---- resin printers -----------------------------------------------------------------------------
  // The Jupiter speaks ChiTu's LAN protocol, the Mars 5 Ultra Elegoo's SDCP. Hangar asks all of them
  // at once (one bridge run), every 20 s, or every 8 s while one is printing.
  const resinApi = ctx.api.resinPrinters;
  const resinInfo = new Map(); // ip -> what discovery said: protocol, mainboard_id, model, firmware
  const sending = new Set(); // printers getting a file are left alone until it's there
  let resinTimer = null;
  let resinPoll = null;
  const resinTeam = () => team().filter(isResin);
  const ipOf = (p) => String(p.ip ?? '').trim();
  const resinTarget = (p) => {
    const info = resinInfo.get(ipOf(p));
    return { id: p.id, name: p.name, ip: ipOf(p), protocol: info?.protocol ?? RESIN_MODELS[p.model] ?? '', mainboardId: info?.mainboard_id ?? '' };
  };

  async function discoverResin(list) {
    const ips = list.map(ipOf).filter((ip) => /^\d{1,3}(\.\d{1,3}){3}$/.test(ip) && !resinInfo.has(ip));
    if (!ips.length) return;
    try {
      for (const r of await resinApi.discover(ips)) resinInfo.set(r.ip, r);
    } catch {
      // the status check tries with what the model says
    }
  }

  function resinStatus(r, p) {
    if (!r.ok) {
      const quiet = /did not answer|timed out|No printer answered|refused|unreachable|WinError/i.test(String(r.error));
      return { kind: 'resin', state: 'Offline', error: quiet ? `No answer from the printer at ${ipOf(p)}.` : String(r.error), triedAt: Date.now() };
    }
    const info = r.raw?.status?.PrintInfo ?? {};
    const ticksLeft = Number(info.TotalTicks) > 0 ? Math.max(0, Number(info.TotalTicks) - Number(info.CurrentTicks || 0)) : 0; // ms
    return {
      kind: 'resin',
      state: { idle: 'Idle', printing: 'Printing', paused: 'Paused', busy: 'Preparing' }[r.state] ?? 'Idle',
      stage: r.state === 'busy' ? 'Busy' : '',
      progress: Math.round((Number(r.progress) || 0) * 100),
      layer: r.current_layer ?? 0,
      totalLayers: r.total_layers ?? 0,
      remainingMin: Math.round(ticksLeft / 60000),
      job: String(r.filename ?? '').split('/').pop() ?? '',
      nozzles: [],
      ams: [],
      external: [],
      updatedAt: Date.now(),
    };
  }

  function pollResin() {
    if (resinPoll) return resinPoll;
    const list = resinTeam().filter((p) => !sending.has(p.id));
    if (!list.length) return Promise.resolve();
    resinPoll = (async () => {
      await discoverResin(list);
      let results;
      try {
        results = await resinApi.status(list.map(resinTarget));
      } catch (err) {
        results = list.map((p) => ({ id: p.id, ok: false, error: err.message }));
      }
      for (const r of results) {
        const p = list.find((x) => x.id === r.id);
        if (!p) continue;
        const before = statuses.get(r.id);
        let now = resinStatus(r, p);
        // one missed answer: keep what it last said, marked as not current
        if (now.state === 'Offline' && before?.updatedAt && Date.now() - before.updatedAt < 90 * 1000) now = { ...before, error: now.error, refreshing: false };
        statuses.set(r.id, now);
        settleQueue(r.id, before, now);
        emit(r.id, true);
        resinPicture(r.id, now);
      }
    })().finally(() => {
      resinPoll = null;
    });
    return resinPoll;
  }

  // A resin printer printing a plate this PC sent: its picture for the card (main: resin/service.js
  // sentPicture), looked up once per file. A print it can't name gets the plain icon.
  async function resinPicture(id, status) {
    if (status.error) return;
    if (!status.job) {
      if (jobs.get(id)?.resin) jobs.delete(id);
      return;
    }
    const key = `resin|${status.job}`;
    if (jobs.get(id)?.key === key) return;
    jobs.set(id, { key, resin: true, name: status.job, loading: true });
    const thumb = await resinApi.picture?.(id, status.job).catch(() => null);
    if (jobs.get(id)?.key !== key) return;
    jobs.set(id, { key, resin: true, name: status.job, thumb: thumb || null, found: Boolean(thumb), loading: false });
    emit(id, true);
  }

  function scheduleResin() {
    clearTimeout(resinTimer);
    if (!resinTeam().length) return;
    const busy = resinTeam().some((p) => RUNNING.includes(statuses.get(p.id)?.state));
    resinTimer = setTimeout(() => pollResin().finally(scheduleResin), busy ? RESIN_BUSY_MS : RESIN_IDLE_MS);
  }

  // Send a sliced resin plate to a printer (and start it, if asked).
  async function sendResin(p, jobId, { name = '', start = false, onProgress } = {}) {
    await resinPoll;
    sending.add(p.id);
    const off = resinApi.onProgress((id, m) => {
      if (id === p.id) onProgress?.(m);
    });
    try {
      return await resinApi.send(resinTarget(p), jobId, { name, start });
    } finally {
      off();
      sending.delete(p.id);
      pollResin();
    }
  }

  async function controlResin(p, action) {
    await resinPoll;
    const status = await resinApi.control(resinTarget(p), action);
    pollResin();
    return status;
  }

  // ---- the queue -------------------------------------------------------------------------------
  async function refreshLocal() {
    const ids = ctx.store.peek(QUEUE).map((q) => q.id);
    try {
      local = new Set(await ctx.api.queue.local(ids));
    } catch {
      local = new Set();
    }
  }

  // A queued job the printer has started leaves the queue (whichever Hangar sees it first).
  function settleQueue(id, before, now) {
    if (!now || now.error) return;
    if (RUNNING.includes(now.state) && now.job) {
      const started = queueOf(id).find((q) => jobBase(q.name) === jobBase(now.job));
      if (started && !started.leaving) {
        started.leaving = true;
        if (started.createdBy === me()) markMine(id, now.job); // your queue entry: your print
        ctx.store.remove(QUEUE, started.id).catch(() => {});
      }
    }
    // it just finished: tell whoever is next, if that's this person
    const wasBusy = before && RUNNING.includes(before.state);
    if (wasBusy && ['Finished', 'Failed', 'Idle'].includes(now.state)) {
      const next = queueOf(id)[0];
      const p = team().find((x) => x.id === id);
      if (next && p && next.createdBy === me()) {
        play('notification', { volume: 0.6 });
        toast(`${p.name} is free. Your “${next.name}” is next in its queue.`, {
          iconName: 'print',
          timeout: 15000,
          action: { label: 'Show', run: () => ctx.navigate('print')?.tab?.('printers') },
        });
      }
    }
  }

  // ---- alerts: a Bambu printer stopped at a pause, for a problem, failed, or reports an error ----
  // (components/printer-alerts.js says what's worth telling). Whose: Settings › 3D printing ›
  // Printer alerts: the prints sent from this PC (and your queue entries) by default, every team
  // printer, or none. A notice here (with Show) and a Windows notification, with a sound.
  const MINE_KEY = 'hangar.myPrints';
  const mine = (() => {
    try {
      return new Map(Object.entries(JSON.parse(localStorage.getItem(MINE_KEY) ?? '{}')));
    } catch {
      return new Map();
    }
  })();
  function markMine(id, job) {
    if (!id || !job) return;
    mine.set(id, { job, at: Date.now() });
    try {
      localStorage.setItem(MINE_KEY, JSON.stringify(Object.fromEntries(mine)));
    } catch {
      // private or full: only this session remembers
    }
  }
  const isMine = (id, st) => Boolean(st?.job) && jobBase(mine.get(id)?.job) === jobBase(st.job);
  const seen = new Map(); // printer id -> keys already told
  function alertFor(id, before, now) {
    const who = ctx.settings.printerAlerts ?? 'mine';
    if (who === 'off') return;
    const p = team().find((x) => x.id === id);
    if (!p || isResin(p) || (who === 'mine' && !isMine(id, now))) return;
    const told = seen.get(id) ?? new Set();
    seen.set(id, told);
    for (const a of printerAlerts(p.name, before, now, told)) {
      told.add(a.key);
      tell(a);
    }
    if (told.size > 200) seen.set(id, new Set([...told].slice(-100)));
  }
  function tell(a) {
    play(a.tone === 'error' ? 'error' : 'notification', { volume: 0.7 });
    const show = () => ctx.navigate('print')?.tab?.('printers');
    toast(`${a.title}. ${a.body}`, { tone: a.tone, iconName: a.kind === 'pause' ? 'clock' : 'alert', timeout: 30000, action: { label: 'Show', run: show } });
    // Windows heads it "jET Hangar"; the section goes underneath (core/notify.js)
    notify(ctx.api, { title: a.title, body: a.body, from: '3D Print · Printers', onClick: show });
  }

  api.onStatus((id, status) => {
    if (!status?.updatedAt) return; // it hasn't answered yet: connect() reports that
    const before = statuses.get(id);
    statuses.set(id, status);
    if (status.jobKey && jobs.get(id)?.key !== status.jobKey) fetchJob(id, status);
    settleQueue(id, before, status);
    alertFor(id, before, status);
    emit(id);
  });

  // the sides chosen for a printer's AMS, on what's known of it now
  function applySides(id) {
    if (!statuses.has(id)) return;
    statuses.set(id, statuses.get(id));
    emit(id, true);
  }

  ctx.store.on(({ list }) => {
    if (list === 'printers') {
      sync();
      for (const p of team()) applySides(p.id); // sides set on another PC
    }
    if (list === QUEUE) {
      refreshLocal().then(() => {
        for (const p of team()) emit(p.id);
      });
    }
  });

  // printers that couldn't be reached: try again every minute, without flashing "Connecting"
  setInterval(() => {
    for (const p of team()) {
      if (isResin(p)) continue; // asked every few seconds anyway
      const st = statuses.get(p.id);
      if (st?.state === 'Offline' && Date.now() - (st.triedAt ?? 0) >= RETRY_MS - 1000) connect(p, { quiet: true });
    }
  }, RETRY_MS / 2);

  async function start() {
    await Promise.all(['printers', QUEUE].map((l) => ctx.store.all(l).catch(() => [])));
    await refreshLocal();
    await sync();
    // sliced plates of entries that have left the queue (only when the queue really loaded)
    if (ctx.store.has(QUEUE)) ctx.api.queue.tidy(ctx.store.peek(QUEUE).map((q) => q.id)).catch(() => {});
  }

  return {
    statuses,
    jobs,
    ready: () => (ready ??= start()),
    team,
    resinTeam,
    sendResin,
    controlResin,
    queueOf,
    isLocal: (entryId) => local.has(entryId),
    me,
    status: (id) => statuses.get(id),
    job: (id) => jobs.get(id),
    connect: async (p) => {
      await loadCodes();
      return connect(p);
    },
    refresh,
    refreshAll,
    refreshLocal,
    markMine, // a print sent from this PC: its alerts are yours (send dialog)
    applySides, // after its AMS sides were set (slicer/ams-sides.js)
    alertFor, // for scripted tests: as if a report came in
    on(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

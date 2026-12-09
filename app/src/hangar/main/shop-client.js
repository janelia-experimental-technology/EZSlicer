// jET Shop (janelia-experimental-technology/jETShop, was jET Devices): the shop's printers, the print queue and
// what each resin printer has loaded, on jetliquid behind the jET Gateway at /shop. Hangar signs in through the
// gateway (signin.js), so these calls carry its session cookie and no key. Its docs/API.md is the reference;
// Hangar needs API 1.1 or newer (printers, queue, panel).
//
// The watcher keeps a snapshot for the window: every printer's live state and the whole queue, refreshed on each
// batch of events from a long poll on /api/v1/changes and every 20 s (progress and remaining time change all the
// time without being events). Queued plates live only on jetliquid: enqueue() uploads one and keeps no copy here.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ApiClient, apiUrl, parseApiVersion } from './api/client.js';

const SNAPSHOT_EVERY = 20000;
const RETRY_AFTER = 30000;
export const NEEDS = [1, 1]; // API 1.1: printers, queue, bed-clear, panel

// What the window may call: the app's own v1 API, nothing else.
export const shopAllowed = (method, p) => typeof p === 'string' && p.startsWith('/api/') && !p.includes('..')
  && ['GET', 'POST', 'PATCH', 'DELETE'].includes(method);

// A multipart body (the plate + its details as one JSON part), built by hand so it goes through Electron's net
// stack with the gateway's cookie.
export function multipart(fields, file) {
  const boundary = `----jethangar${crypto.randomBytes(12).toString('hex')}`;
  const parts = [];
  for (const [name, value] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(value)}\r\n`));
  }
  if (file) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name.replace(/"/g, '')}"\r\nContent-Type: application/octet-stream\r\n\r\n`));
    parts.push(file.bytes, Buffer.from('\r\n'));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(parts), type: `multipart/form-data; boundary=${boundary}` };
}

export class ShopApp {
  // host(): the app's address through the gateway, e.g. http://jetliquid-ww1.hhmi.org:8040/shop
  constructor({ host, fetch, onChange = () => {}, clock = Date.now }) {
    this.host = host;
    this.fetch = fetch;
    this.api = new ApiClient({ id: 'shop', name: 'jET Shop', host, fetch, timeout: 20000 });
    this.onChange = onChange;
    this.clock = clock;
    this.snapshot = { reachable: false, supported: false, printers: [], queue: [], error: '', at: '' };
    this.cursor = null;
    this.stopped = true;
    this.timers = [];
    this.poll = null;
  }

  // { ok, status, data } — never throws. Sends the gateway's session cookie.
  call(method, apiPath, body, { timeout } = {}) {
    if (!shopAllowed(method, apiPath)) return Promise.resolve({ ok: false, status: 400, data: { error: { code: 'invalid', message: 'Hangar doesn’t make that call.' } } });
    return this.api.request(method, apiPath, body, { credentials: 'include', ...(timeout ? { timeout } : {}) }).then((r) => ({
      ok: r.ok,
      status: r.status,
      data: r.data ?? (r.status ? { error: { code: 'internal', message: r.text.slice(0, 300) || r.error } } : { error: { code: 'unreachable', message: r.error } }),
    }));
  }

  contract(options) {
    return this.api.contract(options);
  }

  // Is this jET Shop new enough for the queue? (1.0 = jET Devices: devices only)
  async supported() {
    const c = await this.contract();
    const v = parseApiVersion(c?.api);
    return Boolean(v && (v[0] > NEEDS[0] || (v[0] === NEEDS[0] && v[1] >= NEEDS[1])));
  }

  async refresh() {
    const [printers, queue] = await Promise.all([this.call('GET', '/api/v1/printers'), this.call('GET', '/api/v1/queue')]);
    const at = new Date(this.clock()).toISOString();
    if (printers.ok && queue.ok) {
      if (this.cursor === null) this.cursor = printers.data.cursor ?? queue.data.cursor ?? null;
      this.snapshot = { reachable: true, supported: true, printers: printers.data.printers ?? [], queue: queue.data.entries ?? [], error: '', at };
    } else {
      const bad = printers.ok ? queue : printers;
      this.snapshot = { ...this.snapshot, reachable: false, error: bad.data?.error?.message ?? `jET Shop answered ${bad.status}`, code: bad.data?.error?.code ?? '', at };
    }
    this.onChange(this.snapshot);
    return this.snapshot;
  }

  // Printers, queue and events as they happen; each batch refreshes the snapshot and is passed on (for alerts).
  async longPoll() {
    while (!this.stopped) {
      if (this.cursor === null) {
        await this.refresh();
        if (this.cursor === null) return this.later(() => this.longPoll(), RETRY_AFTER);
      }
      const stop = new AbortController();
      this.poll = stop;
      const r = await this.api.request('GET', `/api/v1/changes?since=${encodeURIComponent(this.cursor)}&wait=25`, undefined, { credentials: 'include', timeout: 40000, signal: stop.signal });
      this.poll = null;
      if (this.stopped) return undefined;
      if (!r.ok) {
        this.cursor = null;
        return this.later(() => this.longPoll(), RETRY_AFTER);
      }
      this.cursor = r.data?.cursor ?? this.cursor;
      const events = (r.data?.events ?? []).filter((e) => /^(printer|queue|material)\./.test(String(e.type ?? '')));
      if (r.data?.reset || events.length) {
        await this.refresh();
        this.onChange({ ...this.snapshot, events, reset: Boolean(r.data?.reset) });
      }
    }
    return undefined;
  }

  // Put a sliced plate on the queue. file: a .gcode.3mf on this PC; meta: { printer, name, slots, machineModel,
  // minutes, grams, note, pauses }. → { ok, entry } | { ok: false, status, error, code }
  async enqueue(file, meta) {
    let bytes;
    try {
      bytes = fs.readFileSync(file);
    } catch (err) {
      return { ok: false, status: 0, error: `The sliced plate isn’t on this PC any more (${err.message}). Slice it again.` };
    }
    const { body, type } = multipart({ meta }, { name: path.basename(file), bytes });
    try {
      const res = await this.fetch(apiUrl(this.host(), '/api/v1/queue'), {
        method: 'POST', body, headers: { 'Content-Type': type }, credentials: 'include', signal: AbortSignal.timeout(180000),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) return { ok: false, status: res.status, error: data?.error?.message ?? `jET Shop answered ${res.status}`, code: data?.error?.code ?? '' };
      this.refresh().catch(() => {});
      return { ok: true, entry: data };
    } catch (err) {
      return { ok: false, status: 0, error: `Can’t reach jET Shop (${err?.name === 'TimeoutError' ? 'timed out' : err.message}).`, code: 'unreachable' };
    }
  }

  later(fn, ms) {
    const t = setTimeout(() => { if (!this.stopped) fn(); }, ms);
    t.unref?.();
    this.timers.push(t);
  }

  async start() {
    if (!this.stopped) return;
    this.stopped = false;
    if (!(await this.supported())) {
      // jET Devices 1.0, or not reachable yet: the queue stays Hangar's own until jET Shop answers
      this.snapshot = { ...this.snapshot, reachable: false, supported: false, error: 'jET Shop isn’t answering (or is still jET Devices 1.0).' };
      this.onChange(this.snapshot);
      this.stopped = true;
      const t = setTimeout(() => this.start(), 5 * 60 * 1000);
      t.unref?.();
      this.timers.push(t);
      return;
    }
    await this.refresh();
    this.longPoll();
    const tick = setInterval(() => { if (!this.stopped) this.refresh(); }, SNAPSHOT_EVERY);
    tick.unref?.();
    this.timers.push(tick);
  }

  stop() {
    this.stopped = true;
    this.poll?.abort();
    this.timers.forEach((t) => { clearTimeout(t); clearInterval(t); });
    this.timers = [];
  }
}

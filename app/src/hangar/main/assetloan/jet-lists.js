// jET Lists: the asset system's lists (Loaned Assets, Managed Assets, jET Offices…) kept on
// jetliquid. It speaks a small part of the Microsoft Graph API, the same calls the kiosk tablet,
// the service and the jET Lists app make. Each person signs in with their own key ("jl-…"), so
// the change log shows who changed what. The key stays in the main process.
//
// Without a key (or while jetliquid is down) the lists can still be read from the copy the
// system writes to the share every few minutes: <team folder>\jET Asset Loan\Lists\Export.
// That copy is read-only: changes always go through jET Lists.
import fs from 'node:fs';
import path from 'node:path';
import { ApiClient, apiUrl } from '../api/client.js';
import { ViaGateway } from './via-gateway.js';

// who jET Lists lets in through the gateway (the lists server's rule, mirrored here)
export const LIST_WRITERS = ['staff', 'dev', 'kiosk'];

export const DEFAULT_LISTS_HOST = 'http://jetliquid-ww1.hhmi.org:8030';
export const SITE = 'jet';
const TOKEN_PATH = '/jet/oauth2/v2.0/token';

// The "jl-…" part of whatever was pasted or picked (a key file has a title line above it).
export const findKey = (text) => (String(text ?? '').match(/jl-[A-Za-z0-9_-]{16,}/) ?? [''])[0];

// The jET keys people get handed, told apart so a wrong one can be named (the value itself is never
// repeated back, logged or kept): "jl-…" for jET Lists, "jet-…" for the AI model gateway (made with
// jetconsole.keys on jetliquid; it only reaches the model, not the lists or the console).
export const isModelKey = (text) => /(^|[^A-Za-z0-9_-])jet-[A-Za-z0-9_-]{20,}/.test(String(text ?? ''));
export const MODEL_KEY_FOR_LISTS = 'That’s a key for the jET AI model (it starts with jet-), not for jET Lists. Ask the system’s owner for a jET Lists key: it starts with jl-.';

// Only calls into the lists, the change log and documents are passed through from the window.
export function allowedPath(p) {
  return typeof p === 'string' && (p.startsWith(`/v1.0/sites/${SITE}/`) || p.startsWith('/ui/')) && !p.includes('..');
}

// An exported list (the share's copy) in the shape the live API gives items.
export function exportedItems(data) {
  return (data?.items ?? []).map((it) => ({
    id: String(it.id),
    createdDateTime: it.created,
    lastModifiedDateTime: it.modified,
    fields: { ...it.fields, id: String(it.id), Created: it.created, Modified: it.modified },
  }));
}

export class JetLists {
  // host(): the address; key(): this person's key; shareDir(): the share's "jET Asset Loan" folder or ''.
  // gateway(): jET Lists on the jET Gateway (sign-in with Windows, no key), or '' (via-gateway.js).
  constructor({ host, key, shareDir, gateway = () => '', fetch = globalThis.fetch }) {
    this.host = host;
    this.key = key;
    // only staff, devs and the kiosk get into jET Lists (anyone else: 403 on everything but whoami)
    this.gateway = new ViaGateway({
      id: 'lists', name: 'jET Lists', base: gateway, probe: '/ui/whoami', fetch,
      accept: (me) => !Array.isArray(me.roles) || me.roles.some((x) => LIST_WRITERS.includes(x)),
    });
    this.shareDir = shareDir;
    this.fetch = fetch;
    this.token = null; // { value, until, for }
    this.api = new ApiClient({ id: 'lists', name: 'jET Lists', host, fetch, timeout: 20000 });
  }

  // GET /api/version and /api/capabilities (api/client.js)
  contract(options) {
    return this.api.contract(options);
  }

  forget() {
    this.token = null;
    this.gateway.forget();
  }

  // 'gateway' (signed in with Windows), 'key' (this PC's key) or '' (the share's read-only copy)
  async via() {
    if (await this.gateway.ok()) return 'gateway';
    return this.key() ? 'key' : '';
  }

  // signed in with Windows, but not in jET Roles as staff / dev / kiosk
  notStaff() {
    return Boolean(this.gateway.last?.refused);
  }

  async signIn(secret = this.key(), host = this.host()) {
    if (!secret) return { ok: false, status: 401, error: 'No jET Lists key on this PC yet.' };
    const at = new ApiClient({ id: 'lists', name: 'jET Lists', host: () => host, fetch: this.fetch });
    const r = await at.request('POST', TOKEN_PATH, new URLSearchParams({ grant_type: 'client_credentials', client_secret: secret }), { timeout: 10000 });
    if (r.status === 0) throw new Error(r.reason); // the callers word it ("Can't reach … On the Janelia network or VPN?")
    if (r.status === 401) return { ok: false, status: 401, error: 'jET Lists refused this key. Check it was copied whole, or ask for a new one.' };
    if (!r.ok) return { ok: false, status: r.status, error: `jET Lists answered ${r.status}.` };
    const data = r.data ?? {};
    return { ok: true, token: data.access_token, until: Date.now() + (Number(data.expires_in ?? 3600) - 120) * 1000 };
  }

  // { ok, status, data } — never throws; a network problem is status 0.
  async call(method, apiPath, body, retried = false) {
    if (await this.gateway.ok()) {
      const r = await this.gateway.request(method, apiPath, body, { headers: { 'Content-Type': 'application/json' } });
      if (r.status !== 401) {
        if (r.status === 0) return { ok: false, status: 0, data: { error: { message: `Can’t reach jET Lists through the jET Gateway (${r.reason ?? r.error}). On the Janelia network or VPN?` } } };
        return { ok: r.ok, status: r.status, data: r.data ?? { error: { message: r.text.slice(0, 300) } } };
      }
      // it stopped taking the gateway's sign-in: use the key, if there is one
    }
    const host = this.host();
    try {
      if (!this.token || this.token.until < Date.now() || this.token.for !== host) {
        const got = await this.signIn(this.key(), host);
        if (!got.ok) return { ok: false, status: got.status, data: { error: { message: got.error } } };
        this.token = { value: got.token, until: got.until, for: host };
      }
      const r = await this.api.request(method, apiPath, body, { headers: { Authorization: `Bearer ${this.token.value}`, 'Content-Type': 'application/json' } });
      if (r.status === 0) throw new Error(r.reason);
      if (r.status === 401 && !retried) {
        this.token = null;
        return this.call(method, apiPath, body, true);
      }
      return { ok: r.ok, status: r.status, data: r.data ?? { error: { message: r.text.slice(0, 300) } } };
    } catch (err) {
      const why = err?.name === 'TimeoutError' ? 'timed out' : err?.message ?? String(err);
      return { ok: false, status: 0, data: { error: { message: `Can’t reach jET Lists at ${host} (${why}). On the Janelia network or VPN?` } } };
    }
  }

  // Tries a key without saving it: whose it is, or why it didn't work.
  async test(pasted, host = this.host()) {
    const k = findKey(pasted);
    if (!k) return { ok: false, error: isModelKey(pasted) ? MODEL_KEY_FOR_LISTS : 'That doesn’t look like a jET Lists key: it starts with jl-.' };
    try {
      const got = await this.signIn(k, host);
      if (!got.ok) return { ok: false, error: got.error };
      const me = await (await this.fetch(new URL('/ui/whoami', host), { headers: { Authorization: `Bearer ${got.token}` }, signal: AbortSignal.timeout(10000) })).json();
      return { ok: true, key: k, name: me.name };
    } catch (err) {
      return { ok: false, error: `Can’t reach ${host} (${err?.name === 'TimeoutError' ? 'timed out' : err?.message}). On the Janelia network or VPN?` };
    }
  }

  // Every item of a list, following the pages. { ok, items, source: 'live' | 'share', at? , error? }
  async items(list, { fallback = true } = {}) {
    if (this.key() || (await this.gateway.ok())) {
      const out = [];
      let next = `/v1.0/sites/${SITE}/lists/${encodeURIComponent(list)}/items?expand=fields&$top=999`;
      let failed = null;
      while (next) {
        const r = await this.call('GET', next.replace(/^https?:\/\/[^/]+/, ''));
        if (!r.ok) {
          failed = r;
          break;
        }
        out.push(...(r.data.value ?? []));
        next = r.data['@odata.nextLink'];
      }
      if (!failed) return { ok: true, items: out, source: 'live' };
      if (!fallback || failed.status === 404) return { ok: false, status: failed.status, error: failed.data?.error?.message ?? `HTTP ${failed.status}` };
      const copy = this.fromShare(list);
      return copy.ok ? { ...copy, liveError: failed.data?.error?.message } : { ok: false, status: failed.status, error: failed.data?.error?.message };
    }
    return fallback ? this.fromShare(list) : { ok: false, status: 401, error: 'jET Lists doesn’t take the Windows sign-in yet, and this PC has no key.' };
  }

  exportFile(list) {
    const dir = this.shareDir();
    return dir ? path.join(dir, 'Lists', 'Export', `${list}.json`) : '';
  }

  fromShare(list) {
    const file = this.exportFile(list);
    if (!file) return { ok: false, status: 0, error: 'The team folder isn’t reachable, so not even the shared copy of the lists can be read.' };
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      return { ok: true, items: exportedItems(data), source: 'share', at: fs.statSync(file).mtime.toISOString(), labels: data.labels ?? {}, columns: data.columns ?? [] };
    } catch (err) {
      return { ok: false, status: 0, error: err?.code === 'ENOENT' ? `The shared copy has no list called ${list}.` : `The shared copy of ${list} couldn’t be read (${err?.message}).` };
    }
  }

  // The lists there are, with counts: live, or from the shared copy.
  async lists() {
    if (this.key()) {
      const r = await this.call('GET', '/ui/lists');
      if (r.ok) return { ok: true, lists: r.data.lists ?? [], source: 'live' };
      if (r.status !== 0) return { ok: false, status: r.status, error: r.data?.error?.message };
    }
    const dir = this.shareDir();
    if (!dir) return { ok: false, status: 0, error: 'Neither jET Lists nor the shared copy can be reached.' };
    try {
      const folder = path.join(dir, 'Lists', 'Export');
      const lists = fs.readdirSync(folder).filter((f) => f.endsWith('.json')).map((f) => {
        const data = JSON.parse(fs.readFileSync(path.join(folder, f), 'utf8'));
        return { id: data.id ?? f.slice(0, -5), name: data.list ?? f.slice(0, -5), columns: data.columns ?? [], labels: data.labels ?? {}, hidden: false, count: (data.items ?? []).length };
      });
      return { ok: true, lists, source: 'share' };
    } catch (err) {
      return { ok: false, status: 0, error: `The shared copy of the lists couldn’t be read (${err?.message}).` };
    }
  }

  // ---- files in jET Lists' document store, as bytes (the print queue's sliced plates) ------------------
  // One request, in or out: through the gateway (Windows sign-in), else with this PC's key.
  // { ok, status, bytes, data, error } — never throws; a network problem is status 0.
  async fileRequest(method, apiPath, { body, contentType = 'application/octet-stream', timeout = 120000 } = {}) {
    const go = async (base, headers, credentials) => {
      const res = await this.fetch(apiUrl(base, apiPath), {
        method,
        body,
        headers: { ...(body === undefined ? {} : { 'Content-Type': contentType }), ...headers },
        signal: AbortSignal.timeout(timeout),
        ...(credentials ? { credentials } : {}),
      });
      const bytes = Buffer.from(await res.arrayBuffer());
      let data = null;
      if (/json/.test(res.headers.get('content-type') ?? '')) {
        try { data = JSON.parse(bytes.toString('utf8')); } catch { /* not JSON */ }
      }
      return { ok: res.ok, status: res.status, bytes, data, error: res.ok ? null : data?.error?.message ?? `jET Lists answered ${res.status}.` };
    };
    try {
      if (await this.gateway.ok()) {
        const r = await go(this.gateway.base(), {}, 'include');
        if (r.status !== 401) return r;
      }
      if (this.notStaff() && !this.key()) return { ok: false, status: 403, bytes: null, data: null, error: 'jET Lists is for staff: ask to be added to jET Roles.' };
      const host = this.host();
      if (!this.token || this.token.until < Date.now() || this.token.for !== host) {
        const got = await this.signIn(this.key(), host);
        if (!got.ok) return { ok: false, status: got.status, bytes: null, data: null, error: got.error };
        this.token = { value: got.token, until: got.until, for: host };
      }
      return await go(host, { Authorization: `Bearer ${this.token.value}` });
    } catch (err) {
      const why = err?.name === 'TimeoutError' ? 'timed out' : err?.message ?? String(err);
      return { ok: false, status: 0, bytes: null, data: null, error: `Can’t reach jET Lists (${why}). On the Janelia network or VPN?` };
    }
  }

  static drivePath(filePath, op = '') {
    const clean = String(filePath ?? '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!clean || clean.split('/').includes('..')) throw new Error('Not a document path.');
    return `/v1.0/sites/${SITE}/drive/root:/${clean.split('/').map(encodeURIComponent).join('/')}:${op ? `/${op}` : ''}`;
  }

  putFile(filePath, bytes) {
    return this.fileRequest('PUT', JetLists.drivePath(filePath, 'content'), { body: bytes });
  }

  getFile(filePath) {
    return this.fileRequest('GET', JetLists.drivePath(filePath, 'content'));
  }

  // [{ id, name, size, lastModifiedDateTime }] in a folder, or null when it can't be listed
  async listFiles(folder) {
    const r = await this.fileRequest('GET', JetLists.drivePath(folder, 'children'), { timeout: 30000 });
    return r.ok ? (r.data?.value ?? []) : null;
  }

  deleteFile(id) {
    return this.fileRequest('DELETE', `/v1.0/sites/${SITE}/drive/items/${encodeURIComponent(id)}`, { timeout: 30000 });
  }

  // A document (label PDFs): from jET Lists, else the shared copy.
  async download(filePath) {
    const clean = String(filePath ?? '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!clean || clean.split('/').includes('..')) throw new Error('Not a document path.');
    try {
      const res = await this.fetch(new URL(`/files/${clean.split('/').map(encodeURIComponent).join('/')}`, this.host()), { signal: AbortSignal.timeout(20000) });
      if (res.ok) return Buffer.from(await res.arrayBuffer());
    } catch {
      // try the share
    }
    const dir = this.shareDir();
    if (dir) {
      const file = path.join(dir, 'Documents', ...clean.split('/'));
      if (fs.existsSync(file)) return fs.readFileSync(file);
    }
    throw new Error(`${path.basename(clean)} couldn’t be fetched from jET Lists or the share.`);
  }

  // Label documents: live, or listed from the share's Documents folder.
  async documents(folder = 'Asset Labels') {
    if (this.key()) {
      const r = await this.call('GET', `/v1.0/sites/${SITE}/drive/root:/${encodeURIComponent(folder)}:/children`);
      if (r.ok) return { ok: true, source: 'live', files: (r.data.value ?? []).map((f) => ({ name: f.name, size: f.size, at: f.lastModifiedDateTime, path: `${folder}/${f.name}` })) };
    }
    const dir = this.shareDir();
    try {
      const full = path.join(dir, 'Documents', folder);
      const files = fs.readdirSync(full).map((name) => {
        const st = fs.statSync(path.join(full, name));
        return { name, size: st.size, at: st.mtime.toISOString(), path: `${folder}/${name}` };
      });
      return { ok: true, source: 'share', files };
    } catch (err) {
      return { ok: false, error: `The label documents couldn’t be listed (${err?.message}).` };
    }
  }
}

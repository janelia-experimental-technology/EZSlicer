// One way to talk to every jET app's HTTP API (the Asset Loan Service, jET Lists, the console agent, and
// later each app on jetliquid and each engine on this PC), and the contract they share:
//
//   GET /api/version       { app, version, commit, api: "1.3" }
//   GET /api/capabilities  { api: "1.3", features: ["assets.list", …] }
//
// An app that doesn't answer those yet is "legacy": Hangar uses it exactly as before, with no feature
// gating. One that answers with an API major Hangar doesn't support is "unsupported": Hangar says it needs
// updating (integrations.json "api.majors" lists what this Hangar speaks).
//
// request() never throws: { ok, status, data, text, error, aborted? }, status 0 = couldn't reach it.

export const CONTRACT_MAX_AGE = 60 * 60 * 1000; // re-ask hourly; an app updates on jetliquid without Hangar knowing

// "1.3" or "v1.3.0" → [1, 3]; null when it isn't a version.
export function parseApiVersion(text) {
  const m = String(text ?? '').match(/(\d+)(?:\.(\d+))?/);
  return m ? [Number(m[1]), Number(m[2] ?? 0)] : null;
}

// What a contract means for this Hangar: 'legacy' | 'ok' | 'unsupported' | 'unreachable'.
export function contractState(contract, majors = []) {
  if (!contract || contract.state === 'unreachable') return 'unreachable';
  if (contract.state === 'legacy') return 'legacy';
  const v = parseApiVersion(contract.api);
  if (!v) return 'legacy';
  return !majors.length || majors.includes(v[0]) ? 'ok' : 'unsupported';
}

// An app behind the gateway lives under a prefix (http://gw:8040/devices): its paths go after it, not
// in place of it, which is what new URL('/api/x', base) would do.
export function apiUrl(host, apiPath) {
  const base = String(host).endsWith('/') ? String(host) : `${host}/`;
  return new URL(String(apiPath).replace(/^\/+/, ''), base);
}

const reason = (err) => (err?.name === 'TimeoutError' ? 'timed out' : err?.message ?? String(err));

export class ApiClient {
  // host(): the base address. headers(): extra headers for every call (a key, a token), may be async.
  constructor({ id, name = id, host, fetch = globalThis.fetch, headers = () => ({}), timeout = 15000 }) {
    this.id = id;
    this.name = name;
    this.host = host;
    this.fetch = fetch;
    this.headers = headers;
    this.timeout = timeout;
    this.cached = null; // { at, host, contract }
  }

  // body: an object (sent as JSON), a URLSearchParams (sent as a form), or undefined.
  // credentials: 'include' = send and keep this app's cookies (Electron's net.fetch; the gateway's session).
  async request(method, apiPath, body, { timeout = this.timeout, signal, headers = {}, auth = true, credentials } = {}) {
    const host = this.host();
    const form = body instanceof URLSearchParams;
    try {
      const res = await this.fetch(apiUrl(host, apiPath), {
        method,
        signal: signal ?? AbortSignal.timeout(timeout),
        headers: {
          ...(body === undefined ? {} : { 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json' }),
          ...(auth ? await this.headers() : {}),
          ...headers,
        },
        body: body === undefined ? undefined : form ? body.toString() : JSON.stringify(body),
        ...(credentials ? { credentials } : {}),
      });
      const text = await res.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        data = null; // not JSON: callers word it from `text`
      }
      return { ok: res.ok, status: res.status, data, text, error: res.ok ? null : `${this.name} answered ${res.status}.` };
    } catch (err) {
      if (err?.name === 'AbortError' && signal?.aborted) return { ok: false, status: 0, data: null, text: '', aborted: true, error: 'stopped' };
      return { ok: false, status: 0, data: null, text: '', reason: reason(err), error: `Can’t reach ${this.name} at ${host} (${reason(err)}).` };
    }
  }

  // The app's version and capabilities, cached for an hour (and per address, so a changed setting re-asks).
  async contract({ force = false, now = Date.now() } = {}) {
    const host = this.host();
    if (!force && this.cached && this.cached.host === host && now - this.cached.at < CONTRACT_MAX_AGE) return this.cached.contract;
    const version = await this.request('GET', '/api/version', undefined, { timeout: 8000 });
    let contract;
    if (version.status === 0) {
      contract = { state: 'unreachable', error: version.error };
    } else if (!version.ok || !version.data || !version.data.api) {
      contract = { state: 'legacy' }; // an app from before the contract (404, or an /api/version without "api")
    } else {
      const caps = await this.request('GET', '/api/capabilities', undefined, { timeout: 8000 });
      contract = {
        state: 'contract',
        app: version.data.app ?? this.id,
        version: version.data.version ?? '',
        commit: version.data.commit ?? '',
        api: String(version.data.api),
        features: caps.ok && Array.isArray(caps.data?.features) ? caps.data.features.map(String) : null,
      };
    }
    contract.checkedAt = new Date(now).toISOString();
    contract.host = host;
    // a moment of network trouble shouldn't forget what the app said last time
    if (contract.state === 'unreachable' && this.cached?.host === host && this.cached.contract.state !== 'unreachable') {
      return { ...this.cached.contract, stale: true, error: contract.error };
    }
    this.cached = { at: now, host, contract };
    return contract;
  }

  // Does the app offer this feature? A legacy (or unreachable) app is taken to offer everything it always did.
  async can(feature) {
    const c = await this.contract();
    return c.state !== 'contract' || !c.features || c.features.includes(feature);
  }
}

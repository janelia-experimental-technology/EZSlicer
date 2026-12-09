// Signing in to an app through the jET Gateway with Windows, instead of the app's own key.
//
// The apps behind the gateway (jetliquid-ww1:8040/<app>) trust its X-Jet-User / X-Jet-Roles headers once
// they've been updated to; until then they still answer 401 and want their key. So a client asks the
// gateway first, remembers the answer for a few minutes, and falls back to the key it has (if any).
// No key boxes are needed for an app that takes the gateway's sign-in.
import { ApiClient } from '../api/client.js';

export const RECHECK_MS = 5 * 60 * 1000;

export class ViaGateway {
  // base(): the app's address on the gateway (http://jetliquid-ww1:8040/lists), or '' to never use it.
  // probe: a cheap signed-in GET that the app answers 200 to when it takes the gateway's sign-in.
  // accept(data): whether that answer lets this person use the app (e.g. their roles), default yes.
  constructor({ id, name, base, probe, accept = () => true, fetch = globalThis.fetch, now = () => Date.now() }) {
    this.base = base;
    this.probe = probe;
    this.accept = accept;
    this.now = now;
    this.api = new ApiClient({ id, name, host: base, fetch, timeout: 20000 });
    this.last = null; // { base, ok, at, data }
  }

  // true when this app answers the signed-in person through the gateway
  async ok({ force = false } = {}) {
    const base = this.base();
    if (!base) return false;
    if (!force && this.last && this.last.base === base && this.now() - this.last.at < RECHECK_MS) return this.last.ok;
    const r = await this.api.request('GET', this.probe, undefined, { timeout: 8000, credentials: 'include' });
    const ok = r.ok && Boolean(this.accept(r.data ?? {}));
    // refused: signed in, but not someone this app lets in (jET Roles)
    this.last = { base, ok, refused: r.ok && !ok, at: this.now(), data: r.ok ? r.data : null };
    return ok;
  }

  // a call through the gateway; a 401 means the app stopped taking its sign-in (recheck next time)
  async request(method, apiPath, body, options = {}) {
    const r = await this.api.request(method, apiPath, body, { ...options, credentials: 'include' });
    if (r.status === 401 || r.status === 403 && /sign|gateway|token/i.test(r.text)) this.last = null;
    return r;
  }

  forget() {
    this.last = null;
  }
}

// Signing in to the jET apps with your Windows account, through the jET Gateway on jetliquid
// (janelia-experimental-technology/jETGateway). Nobody types or pastes anything: Electron answers the
// gateway's "Negotiate" with this PC's Windows sign-in (Kerberos, or NTLM), for the allow-listed hosts
// only (ALLOWED_HOSTS, set before the app is ready), and the gateway leaves an 8-hour session cookie in
// Hangar's own cookie store.
//
// GET /gateway/whoami → { user, domain, name, via, roles }. Roles: everyone is a borrower; staff and dev
// come from the gateway's roles list. The apps behind the gateway read who you are from it; until each
// app does, Hangar keeps using its own keys for that app as before.
import { ApiClient } from './api/client.js';

export const DEFAULT_GATEWAY_HOST = 'http://jetliquid-ww1.hhmi.org:8040';
// Integrated Windows sign-in is offered to these hosts and no others.
export const ALLOWED_HOSTS = '*.hhmi.org,jetliquid-ww1';
const RECHECK_MS = 30 * 60 * 1000;

export class SignIn {
  // host(): the gateway's address. fetch: Electron's net.fetch (it does the Windows sign-in and keeps the cookie).
  constructor({ host, fetch, onChange = () => {}, clock = Date.now }) {
    this.host = host;
    this.api = new ApiClient({ id: 'gateway', name: 'the jET Gateway', host, fetch, timeout: 15000 });
    this.onChange = onChange;
    this.clock = clock;
    this.state = { state: 'unknown' };
    this.at = 0;
    this.busy = null;
  }

  // { state: 'signed-in', user, domain, name, roles, via } | { state: 'refused' | 'unreachable', error }
  whoami({ force = false } = {}) {
    if (!force && this.state.state === 'signed-in' && this.clock() - this.at < RECHECK_MS) return Promise.resolve(this.state);
    if (this.busy) return this.busy;
    this.busy = (async () => {
      const r = await this.api.request('GET', '/gateway/whoami', undefined, { credentials: 'include' });
      let next;
      if (r.ok && r.data?.user) {
        next = {
          state: 'signed-in',
          user: r.data.user,
          domain: r.data.domain ?? '',
          account: r.data.domain ? `${r.data.domain}\\${r.data.user}` : r.data.user,
          name: r.data.name ?? '',
          roles: Array.isArray(r.data.roles) ? r.data.roles : [],
          via: r.data.via ?? '',
          host: this.host(),
        };
      } else if (r.status === 401) {
        next = { state: 'refused', error: r.data?.error?.message ?? 'The jET Gateway didn’t accept this PC’s Windows sign-in.', host: this.host() };
      } else {
        next = { state: 'unreachable', error: r.error ?? `The jET Gateway answered ${r.status}.`, host: this.host() };
      }
      const changed = JSON.stringify(next) !== JSON.stringify(this.state);
      this.state = next;
      this.at = this.clock();
      if (changed) this.onChange(next);
      return next;
    })().finally(() => { this.busy = null; });
    return this.busy;
  }

  has(role) {
    return this.state.state === 'signed-in' && this.state.roles.includes(role);
  }
}

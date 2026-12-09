// Where every Hangar gets its app versions: jET Releases on jetliquid (janelia-experimental-technology/
// jETReleases), behind the jET Gateway at /releases. It keeps each app's safe version, its dev version (if
// any) and the last few safe ones, with their packages; devs publish, promote, roll back and deploy there.
//
//   GET  /api/v1/apps                                   [{ id, name, kind, safe, dev, previous, deployed? }]
//   GET  /api/v1/apps/{id}/packages/{version}/{asset}   the file
//   POST /api/v1/apps/{id}/channels  { safe?, dev? }    dev: promote / roll back
//   POST /api/v1/apps/{id}/deploy    { version }        dev: install a server app's version on jetliquid
//   GET  /api/v1/access                                 (1.1) who gets which Hangar app (core/access.js)
//   PUT  /api/v1/access/{id}         { roles, users? }  dev: change it (the Dev App); 1.2: users (named people), and
//                                                       a shared app's owner may set its users
//   GET  /api/v1/shared                                 (1.2) shared apps you may see: someone's own app for named people
//   PUT  /api/v1/shared/{name}       { title, repo, owner, users?, tagPrefix?, what? }   dev: register shared-{name}
//   DELETE /api/v1/shared/{name}                        dev: take it away
//   GET  /api/v1/people                                 (1.2) who has signed in: devs and shared apps' owners
//
// A version: { version, tag, publishedAt, notes, assets: [{ name, size, sha256 }] }.
import { ApiClient, apiUrl } from '../api/client.js';
import { compareRelease } from './versions.js';

export class Releases {
  constructor({ host, fetch }) {
    this.host = host;
    this.api = new ApiClient({ id: 'releases', name: 'jET Releases', host, fetch, timeout: 15000 });
    this.last = null; // the last good /apps answer
  }

  async call(method, apiPath, body) {
    const r = await this.api.request(method, apiPath, body, { credentials: 'include' });
    return { ok: r.ok, status: r.status, data: r.data, error: r.data?.error?.message ?? r.error };
  }

  // { ok, apps: { id: app }, at } — the last good answer (marked stale) when jetliquid can't be reached
  async apps() {
    const r = await this.call('GET', '/api/v1/apps');
    if (r.ok && Array.isArray(r.data?.apps ?? r.data)) {
      const list = r.data.apps ?? r.data;
      this.last = { ok: true, apps: Object.fromEntries(list.map((a) => [a.id, a])), at: new Date().toISOString() };
      return this.last;
    }
    return this.last ? { ...this.last, stale: true, error: r.error } : { ok: false, apps: {}, error: r.error };
  }

  packageUrl(id, version, asset) {
    return String(apiUrl(this.host(), `/api/v1/apps/${encodeURIComponent(id)}/packages/${encodeURIComponent(version)}/${encodeURIComponent(asset)}`));
  }

  setChannel(id, channel, version) {
    return this.call('POST', `/api/v1/apps/${encodeURIComponent(id)}/channels`, { [channel]: version });
  }

  // { ok, view } — the last good answer when jetliquid can't be reached; view null before there's been one
  async access() {
    const r = await this.call('GET', '/api/v1/access');
    if (r.ok && r.data && typeof r.data.apps === 'object') {
      this.lastAccess = { ok: true, view: r.data, at: new Date().toISOString() };
      return this.lastAccess;
    }
    return this.lastAccess ? { ...this.lastAccess, stale: true, error: r.error } : { ok: false, view: null, error: r.error, status: r.status };
  }

  // change: { roles?, users? } (either may be left out: kept as it is); an array is roles alone (1.1)
  setAccess(id, change) {
    const body = Array.isArray(change) || change === null ? { roles: change } : change;
    return this.call('PUT', `/api/v1/access/${encodeURIComponent(id)}`, body);
  }

  shared() {
    return this.call('GET', '/api/v1/shared');
  }

  putShared(name, body) {
    return this.call('PUT', `/api/v1/shared/${encodeURIComponent(name)}`, body);
  }

  deleteShared(name) {
    return this.call('DELETE', `/api/v1/shared/${encodeURIComponent(name)}`);
  }

  people() {
    return this.call('GET', '/api/v1/people');
  }

  deploy(id, version) {
    return this.call('POST', `/api/v1/apps/${encodeURIComponent(id)}/deploy`, { version });
  }

  contract(options) {
    return this.api.contract(options);
  }
}

// A version's package for this PC: the asset that ends in .zip (Hangar and engines ship one).
export function zipAsset(version) {
  return (version?.assets ?? []).find((a) => /\.zip$/i.test(a.name)) ?? null;
}

const short = (v) => String(v ?? '').replace(/^v(?=\d)/, '');

// The Updates panel's rows: every app, ones with an update first, then by name.
// apps: integrations.json's list plus jET Hangar; store: Releases.apps().apps; current(id) → this PC's
// version of it ('' unknown); dev: the person has the dev role.
// early: offered dev versions (testers and devs; core/access.js). may(sectionId): the person has that Hangar app
// (an app's row shows when any of its sections is theirs; Hangar's own always does).
export function updateRows({ apps, store, current, dev = false, supports = () => true, early = true, may = () => true }) {
  const rows = apps.filter((it) => it.kind === 'hangar' || !(it.sections ?? [it.section]).filter(Boolean).length || (it.sections ?? [it.section]).filter(Boolean).some((s) => may(s))).map((it) => {
    const rel = store[it.id] ?? null;
    const kind = it.kind;
    const have = short(current(it.id) ?? '');
    // a program Hangar installs can only go to a version that has its package
    const usable = (v) => Boolean(v) && ((kind !== 'installed' && kind !== 'shared') || Boolean(zipAsset(v)));
    const safe = usable(rel?.safe) ? short(rel.safe.version) : '';
    const devVersion = usable(rel?.dev) ? short(rel.dev.version) : '';
    const previous = (rel?.previous ?? []).filter(usable).map((v) => short(v.version)).filter((v) => v && v !== safe);
    const choose = (version, channel) => ({
      version,
      channel,
      label: channel === 'dev' ? `${version} (dev)` : channel === 'previous' ? `Go back to ${version}` : `${version} (safe)`,
      current: Boolean(have) && version === have,
      ok: supports(it.id, version),
    });
    const choices = [
      ...(safe ? [choose(safe, 'safe')] : []),
      ...(early && devVersion && devVersion !== safe ? [choose(devVersion, 'dev')] : []),
      ...previous.map((v) => choose(v, 'previous')),
    ];
    // Hangar's own screens for an app have no version of their own on this PC: they come with Hangar
    // a device that hasn't reported its version never shows as an update (it updates itself anyway)
    const newer = kind !== 'bundled' && Boolean(safe) && (kind === 'device' ? Boolean(have) && compareRelease(safe, have) > 0 : !have || compareRelease(safe, have) > 0);
    let action = 'install';
    let note = '';
    if (kind === 'bundled') {
      action = 'none';
      note = 'Comes with jET Hangar';
    } else if (kind === 'device') {
      action = 'none';
      note = 'Updates on the kiosk tablet';
    } else if (kind === 'server' && !dev) {
      action = 'none';
      note = 'Updated on jetliquid by the jET devs';
    } else if (!rel) {
      action = 'none';
      note = 'Not in jET Releases yet';
    } else if ((kind === 'installed' || kind === 'shared') && !zipAsset(rel.safe) && !zipAsset(rel.dev)) {
      // listed, but not as a program Hangar can install (no package yet)
      action = 'none';
      note = 'No package in jET Releases yet';
    }
    return {
      id: it.id,
      name: it.name,
      kind,
      sections: it.sections ?? [it.section],
      current: have,
      safe,
      dev: devVersion,
      newVersion: newer && !((kind === 'installed' || kind === 'shared') && action === 'none') ? safe : '',
      ...(kind === 'shared' ? { owner: it.owner ?? rel?.owner ?? '', shared: true } : {}),
      update: newer && action !== 'none' ? true : newer,
      action,
      note,
      choices: action === 'none' ? [] : choices,
      // promoting is for a dev version newer than the safe one (going back uses the previous versions)
      canPromote: dev && Boolean(devVersion) && (!safe || compareRelease(devVersion, safe) > 0),
    };
  });
  return rows.sort((a, b) => Number(Boolean(b.newVersion)) - Number(Boolean(a.newVersion)) || a.name.localeCompare(b.name));
}

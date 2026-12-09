// The team's resin profiles and support profiles, kept on jetliquid so everyone gets the same ones.
//
// They live in jET Lists' document store (assetloan/jet-lists.js), one JSON document per profile:
//
//   Hangar Profiles/Resins/<id>.json      a resin's settings on one printer (schemas.js resins)
//   Hangar Profiles/Supports/<id>.json    a support profile (schemas.js resinSupports)
//   Hangar Profiles/seeded-<kind>.json    the starting profiles were added once (never again, so a
//                                         profile the team deleted doesn't come back)
//
// jET Lists takes the Windows sign-in through the jET Gateway (or this PC's jl- key), so there's no
// key of Hangar's own. Each profile has a status: Approved is the stable release everyone gets by
// default; Testing can be picked with a warning; Retired isn't offered. Only staff, devs and admins
// approve (jET Lists itself only lets staff, devs and the kiosk change anything).
//
// When jetliquid can't be reached (or jET Lists turns this person away), the profiles come from, in
// order: the share's copy of jET Lists' documents (<team folder>\jET Asset Loan\Documents, written
// every few minutes on jetliquid), this PC's last copy, then the starting profiles. Those are read-only.
//
// Anyone can also keep their own copies on this PC (local-<kind>.json in Hangar's settings folder) and
// propose one to the team: it goes in as Testing, saying which team profile it would replace.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const ROOT = 'Hangar Profiles';
export const KINDS = {
  resins: { folder: 'Resins', noun: 'resin' },
  supports: { folder: 'Supports', noun: 'support profile' },
};
export const STATUSES = ['Approved', 'Testing', 'Retired'];
// who may approve (and change an approved profile): jET Roles' staff, dev and admin
export const APPROVERS = ['staff', 'dev', 'admin'];
export const mayApprove = (me) => Boolean(me?.viaKey) || (me?.roles ?? []).some((r) => APPROVERS.includes(r));

const ENTRY_ID = /^[A-Za-z0-9_-]{1,80}$/;
const LOCAL_ONLY = ['local', 'proposedAs', 'proposedAt'];
const STAMPS = ['createdAt', 'createdBy', 'updatedAt', 'updatedBy'];

export const OFFLINE = 'Hangar can’t reach jetliquid right now (off the Janelia network or VPN?), so the team’s profiles are read-only. Nothing was changed: save again once it’s back, or keep a copy on this PC.';
export const NOT_STAFF = 'Changing the team’s profiles takes a jET Roles staff role (jET Lists turned this sign-in away). Keep a copy on this PC, and ask staff to propose or approve it.';

const slug = (text) => String(text ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
export const newId = (name, prefix = '') => `${prefix}${slug(name) || 'profile'}-${crypto.randomBytes(3).toString('hex')}`;
const byName = (a, b) => String(a.name ?? '').localeCompare(String(b.name ?? ''));
const strip = (entry, keys) => Object.fromEntries(Object.entries(entry ?? {}).filter(([k]) => !keys.includes(k)));

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

export class TeamProfiles {
  // lists(): the jET Lists client, or null (smoke tests, or no client yet)
  // dir: where this PC keeps its copies; me(): { name, roles, viaKey } of who's signed in
  // seeds: { resins: async () => rows, supports: () => rows }: the starting profiles
  // offline(): true while a test pretends the network is gone
  constructor({ lists, dir, me, seeds = {}, offline = () => false, clock = () => new Date() }) {
    this.lists = lists;
    this.dir = dir;
    this.me = me;
    this.seeds = seeds;
    this.offline = offline;
    this.clock = clock;
    this.files = { resins: new Map(), supports: new Map() }; // name -> { id, modified, entry }
    this.removed = { resins: new Map(), supports: new Map() }; // for Undo
    this.state = {}; // kind -> { source, at, error, denied }
    this.signature = {};
  }

  client() {
    return this.offline() ? null : this.lists?.() ?? null;
  }

  folder(kind) {
    if (!KINDS[kind]) throw new Error(`Not a kind of profile: ${kind}`);
    return `${ROOT}/${KINDS[kind].folder}`;
  }

  docPath(kind, id) {
    if (!ENTRY_ID.test(String(id))) throw new Error(`Bad profile id: ${id}`);
    return `${this.folder(kind)}/${id}.json`;
  }

  copyFile(kind) {
    return path.join(this.dir, `team-${kind}.json`);
  }

  localFile(kind) {
    return path.join(this.dir, `local-${kind}.json`);
  }

  // ---- reading the team's profiles -----------------------------------------------------------------
  // { ok, rows, status, error }: every profile in the folder on jetliquid (only changed ones are fetched)
  async fetchLive(kind) {
    const c = this.client();
    if (!c) return { ok: false, status: 0, error: 'offline' };
    const listed = await c.fileRequest('GET', c.constructor.drivePath(this.folder(kind), 'children'), { timeout: 20000 });
    if (!listed.ok) return { ok: false, status: listed.status, error: listed.error };
    const known = this.files[kind];
    const docs = (listed.data?.value ?? []).filter((f) => /\.json$/i.test(f.name ?? ''));
    const next = new Map();
    const todo = [];
    for (const f of docs) {
      const had = known.get(f.name);
      if (had && had.modified === f.lastModifiedDateTime && had.size === f.size) next.set(f.name, had);
      else todo.push(f);
    }
    // a few at a time
    for (let i = 0; i < todo.length; i += 6) {
      const got = await Promise.all(todo.slice(i, i + 6).map(async (f) => {
        const r = await c.getFile(`${this.folder(kind)}/${f.name}`);
        if (!r.ok) return r.status === 404 ? null : { failed: r };
        try {
          const entry = JSON.parse(r.bytes.toString('utf8'));
          return ENTRY_ID.test(String(entry?.id ?? '')) ? { f, entry } : null;
        } catch {
          return null; // not a profile: skipped
        }
      }));
      const failed = got.find((g) => g?.failed);
      if (failed) return { ok: false, status: failed.failed.status, error: failed.failed.error };
      for (const g of got) if (g) next.set(g.f.name, { id: g.f.id, modified: g.f.lastModifiedDateTime, size: g.f.size, entry: g.entry });
    }
    this.files[kind] = next;
    return { ok: true, rows: [...next.values()].map((x) => x.entry).sort(byName) };
  }

  // The profiles to show: live when jetliquid answers, else the last copy we have (read-only).
  async list(kind) {
    const live = await this.fetchLive(kind);
    if (live.ok) {
      let rows = live.rows;
      if (!rows.length) rows = (await this.seed(kind)) ?? rows;
      writeJson(this.copyFile(kind), { at: this.clock().toISOString(), rows });
      this.state[kind] = { source: 'live', at: this.clock().toISOString() };
      return rows;
    }
    const denied = live.status === 401 || live.status === 403;
    const why = live.status === 0 ? '' : live.error;
    // the share's copy or this PC's, whichever is newer (the share's is a few minutes behind jetliquid)
    const share = this.fromShare(kind);
    const copy = readJson(this.copyFile(kind), null);
    const hasCopy = Array.isArray(copy?.rows);
    if (share && (!hasCopy || String(share.at) >= String(copy.at ?? ''))) {
      this.state[kind] = { source: 'share', at: share.at, denied, error: why };
      return share.rows;
    }
    if (hasCopy) {
      this.state[kind] = { source: 'copy', at: copy.at, denied, error: why };
      return copy.rows;
    }
    this.state[kind] = { source: 'built-in', at: null, denied, error: why };
    return kind === 'supports' ? (await this.seeds.supports?.()) ?? [] : [];
  }

  // The share's copy of jET Lists' documents (written on jetliquid every few minutes), or null.
  fromShare(kind) {
    const base = this.lists?.()?.shareDir?.();
    if (!base) return null;
    const folder = path.join(base, 'Documents', ROOT, KINDS[kind].folder);
    try {
      const names = fs.readdirSync(folder).filter((n) => n.toLowerCase().endsWith('.json'));
      let at = 0;
      const rows = [];
      for (const n of names) {
        const file = path.join(folder, n);
        const entry = readJson(file, null);
        if (!ENTRY_ID.test(String(entry?.id ?? ''))) continue;
        at = Math.max(at, fs.statSync(file).mtimeMs);
        rows.push(entry);
      }
      return rows.length ? { rows: rows.sort(byName), at: new Date(at).toISOString() } : null;
    } catch {
      return null;
    }
  }

  // The first time the folder is empty: the starting profiles go in (once: a marker remembers it).
  async seed(kind) {
    const c = this.client();
    const marker = `${ROOT}/seeded-${kind}.json`;
    const had = await c.getFile(marker);
    if (had.ok || had.status !== 404) return null;
    const rows = (await this.seeds[kind]?.()) ?? [];
    const me = await this.me();
    const now = this.clock().toISOString();
    const out = [];
    for (const row of rows) {
      if (!ENTRY_ID.test(String(row.id ?? ''))) continue;
      const entry = { ...row, status: STATUSES.includes(row.status) ? row.status : 'Testing', createdAt: row.createdAt ?? now, createdBy: row.createdBy ?? me?.name ?? 'jET Hangar', updatedAt: now, updatedBy: row.updatedBy ?? me?.name ?? 'jET Hangar' };
      const r = await c.putFile(this.docPath(kind, entry.id), Buffer.from(JSON.stringify(entry, null, 2), 'utf8'));
      if (!r.ok) return null;
      out.push(entry);
    }
    await c.putFile(marker, Buffer.from(JSON.stringify({ seededAt: now, by: me?.name ?? '', count: out.length }), 'utf8'));
    this.files[kind] = new Map(); // fetched again next time
    return out.sort(byName);
  }

  // { kind: { source, at, error, denied } } plus whether this person may approve
  async status() {
    const me = await this.me();
    return { ...this.state, canApprove: mayApprove(me), name: me?.name ?? '' };
  }

  // true when the folder changed since the last look (another PC saved): the window reloads it
  async changed(kind) {
    const c = this.client();
    if (!c) return false;
    const listed = await c.fileRequest('GET', c.constructor.drivePath(this.folder(kind), 'children'), { timeout: 20000 });
    if (!listed.ok) return false;
    const sig = (listed.data?.value ?? []).map((f) => `${f.name}@${f.lastModifiedDateTime}`).sort().join('|');
    const before = this.signature[kind];
    this.signature[kind] = sig;
    return before !== undefined && before !== sig;
  }

  // ---- changing the team's profiles ----------------------------------------------------------------
  refusal(status, error) {
    if (status === 0) return { ok: false, offline: true, message: OFFLINE };
    if (status === 401 || status === 403) return { ok: false, denied: true, message: NOT_STAFF };
    return { ok: false, message: error ?? `jET Lists answered ${status}.` };
  }

  // the profile as it is on jetliquid now: { ok, entry (null when there's none) } or a refusal
  async current(kind, id) {
    const c = this.client();
    if (!c) return this.refusal(0);
    const r = await c.getFile(this.docPath(kind, id));
    if (r.status === 404) return { ok: true, entry: null };
    if (!r.ok) return this.refusal(r.status, r.error);
    try {
      return { ok: true, entry: JSON.parse(r.bytes.toString('utf8')) };
    } catch {
      return { ok: true, entry: null };
    }
  }

  async put(kind, entry) {
    const r = await this.client().putFile(this.docPath(kind, entry.id), Buffer.from(JSON.stringify(entry, null, 2), 'utf8'));
    return r.ok ? null : this.refusal(r.status, r.error);
  }

  // Like RecordStore.save: { ok, entry, created } | { ok: false, conflict, current } | { ok: false, message }
  async save(kind, entry, { expectedUpdatedAt, force = false } = {}) {
    if (!this.client()) return this.refusal(0);
    const me = await this.me();
    const id = entry?.id || newId(entry?.name);
    const now = await this.current(kind, id);
    if (!now.ok) return now;
    const cur = now.entry;
    if (cur && !force && expectedUpdatedAt && cur.updatedAt !== expectedUpdatedAt) return { ok: false, conflict: true, current: cur };
    const status = STATUSES.includes(entry?.status) ? entry.status : 'Testing';
    const noun = KINDS[kind].noun;
    if (!mayApprove(me)) {
      if (cur?.status === 'Approved') return { ok: false, message: `Only staff, devs and admins change an approved ${noun}. Copy it to this PC and propose your version instead.` };
      if (status === 'Approved') return { ok: false, message: `Only staff, devs and admins approve a ${noun}: save it as Testing, and ask one of them to approve it.` };
    }
    const at = this.clock().toISOString();
    const out = {
      ...strip(entry, [...LOCAL_ONLY, ...STAMPS]),
      id,
      status,
      createdAt: cur?.createdAt ?? at,
      createdBy: cur?.createdBy ?? me?.name ?? '',
      updatedAt: at,
      updatedBy: me?.name ?? '',
    };
    if (status === 'Approved' && cur?.status !== 'Approved') Object.assign(out, { approvedBy: me?.name ?? '', approvedAt: at });
    const failed = await this.put(kind, out);
    if (failed) return failed;
    this.removed[kind].delete(id);
    return { ok: true, entry: out, created: !cur };
  }

  async remove(kind, id) {
    if (!this.client()) return this.refusal(0);
    const me = await this.me();
    const now = await this.current(kind, id);
    if (!now.ok) return now;
    if (!now.entry) return { ok: true };
    if (now.entry.status === 'Approved' && !mayApprove(me)) return { ok: false, message: `Only staff, devs and admins delete an approved ${KINDS[kind].noun}.` };
    const c = this.client();
    const files = await c.listFiles(this.folder(kind));
    if (!files) return this.refusal(0);
    const f = files.find((x) => x.name === `${id}.json`);
    if (f) {
      const r = await c.deleteFile(f.id);
      if (!r.ok && r.status !== 404) return this.refusal(r.status, r.error);
    }
    this.removed[kind].set(id, now.entry);
    return { ok: true };
  }

  async restore(kind, id) {
    const entry = this.removed[kind].get(id);
    if (!entry) return { ok: false, message: 'That one can’t be brought back any more.' };
    if (!this.client()) return this.refusal(0);
    const failed = await this.put(kind, entry);
    if (failed) return failed;
    this.removed[kind].delete(id);
    return { ok: true, entry };
  }

  // Approve a profile being tested. replace: the id of the approved profile it takes the place of (its
  // settings go into that one, which keeps its name and id, so everyone using it gets them; the tested
  // one is then deleted). Without it, it becomes an approved profile of its own.
  async approve(kind, id, { replace = '' } = {}) {
    if (!this.client()) return this.refusal(0);
    const me = await this.me();
    if (!mayApprove(me)) return { ok: false, message: `Only staff, devs and admins approve a ${KINDS[kind].noun}.` };
    const got = await this.current(kind, id);
    if (!got.ok) return got;
    if (!got.entry) return { ok: false, message: 'That profile isn’t on jetliquid any more.' };
    const at = this.clock().toISOString();
    if (!replace) return this.save(kind, { ...got.entry, status: 'Approved' }, { force: true });
    const target = await this.current(kind, replace);
    if (!target.ok) return target;
    if (!target.entry) return this.save(kind, { ...got.entry, status: 'Approved' }, { force: true });
    const keep = { id: target.entry.id, name: target.entry.name, createdAt: target.entry.createdAt, createdBy: target.entry.createdBy };
    const merged = {
      ...strip(got.entry, ['replaces', 'proposedBy', 'proposedAt', 'copiedFrom']),
      ...keep,
      status: 'Approved',
      updatedAt: at,
      updatedBy: me?.name ?? '',
      approvedBy: me?.name ?? '',
      approvedAt: at,
      previous: { updatedAt: target.entry.updatedAt, updatedBy: target.entry.updatedBy, from: got.entry.proposedBy ?? got.entry.createdBy ?? '' },
    };
    const failed = await this.put(kind, merged);
    if (failed) return failed;
    await this.remove(kind, id);
    this.removed[kind].delete(id);
    return { ok: true, entry: merged, replaced: replace };
  }

  // ---- this PC's own copies --------------------------------------------------------------------------
  localData(kind) {
    const data = readJson(this.localFile(kind), null);
    return { rows: Array.isArray(data?.rows) ? data.rows : [], deleted: Array.isArray(data?.deleted) ? data.deleted : [] };
  }

  localList(kind) {
    return this.localData(kind).rows.sort(byName);
  }

  async localSave(kind, entry, { expectedUpdatedAt, force = false } = {}) {
    const data = this.localData(kind);
    const me = await this.me();
    const id = entry?.id || newId(entry?.name, 'local-');
    if (!ENTRY_ID.test(id)) return { ok: false, message: `Bad profile id: ${id}` };
    const i = data.rows.findIndex((r) => r.id === id);
    const cur = i >= 0 ? data.rows[i] : null;
    if (cur && !force && expectedUpdatedAt && cur.updatedAt !== expectedUpdatedAt) return { ok: false, conflict: true, current: cur };
    const at = this.clock().toISOString();
    const out = { ...strip(entry, STAMPS), id, status: 'Local', local: true, createdAt: cur?.createdAt ?? at, createdBy: cur?.createdBy ?? me?.name ?? '', updatedAt: at, updatedBy: me?.name ?? '' };
    if (i >= 0) data.rows[i] = out;
    else data.rows.push(out);
    writeJson(this.localFile(kind), data);
    return { ok: true, entry: out, created: !cur };
  }

  localRemove(kind, id) {
    const data = this.localData(kind);
    const gone = data.rows.find((r) => r.id === id);
    data.rows = data.rows.filter((r) => r.id !== id);
    if (gone) data.deleted = [gone, ...data.deleted.filter((r) => r.id !== id)].slice(0, 20);
    writeJson(this.localFile(kind), data);
    return { ok: true };
  }

  localRestore(kind, id) {
    const data = this.localData(kind);
    const entry = data.deleted.find((r) => r.id === id);
    if (!entry) return { ok: false, message: 'That copy can’t be brought back any more.' };
    data.deleted = data.deleted.filter((r) => r.id !== id);
    data.rows = [...data.rows.filter((r) => r.id !== id), entry];
    writeJson(this.localFile(kind), data);
    return { ok: true, entry };
  }

  // Put a copy from this PC on jetliquid as Testing, for the team to try and approve. It says which team
  // profile it came from (replaces), so approving it can update that one. The copy here stays.
  async propose(kind, localId) {
    const data = this.localData(kind);
    const local = data.rows.find((r) => r.id === localId);
    if (!local) return { ok: false, message: 'That copy isn’t on this PC any more.' };
    const me = await this.me();
    const at = this.clock().toISOString();
    const id = local.proposedAs || newId(local.name);
    const entry = {
      ...strip(local, [...LOCAL_ONLY, ...STAMPS, 'id', 'status', 'approvedBy', 'approvedAt', 'previous']),
      id,
      status: 'Testing',
      proposedBy: me?.name ?? '',
      proposedAt: at,
      ...(local.copiedFrom ? { replaces: local.copiedFrom } : {}),
    };
    const result = await this.save(kind, entry, { force: true });
    if (!result.ok) return result;
    await this.localSave(kind, { ...local, proposedAs: id, proposedAt: at }, { force: true });
    return { ok: true, entry: result.entry };
  }
}

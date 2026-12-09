// Shared list storage: every list lives in one file in the lists folder,
//
//   <data folder>/jET Hangar lists.json
//     lists     the entries of each list (vendors, materials, filaments, printers)
//     deleted   deleted entries, so Undo works and the starting lists never bring them back
//     history   the last versions of each entry
//     seeded    which starting entries were added to this folder
//
// plus, next to it, _backups/ (one copy of the file a day, kept two weeks) and, only for the
// moment of a save, "jET Hangar lists.json.lock".
//
// Several PCs save to the same file on a network share. A save takes the lock, reads the file
// as it is now, changes the one entry and writes it back (a temp file swapped in), so two
// people adding or editing different entries never lose each other's work. Editing the same
// entry is caught by comparing updatedAt (the caller gets the newer version back instead of
// silently losing it). Folders in the old layout (one small JSON file per entry, before
// 2026-11-12) are folded into the file and packed away in _backups/ by ensure().
//
// The folder is often on a network share, so reading the lists and checking for changes are
// asynchronous (listAsync, the poll) and never hold up the app; only saves are synchronous.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

export const LISTS_FILE = 'jET Hangar lists.json';
export const BACKUP_DIR = '_backups';
const KNOWN_LISTS = ['vendors', 'materials', 'filaments', 'printers'];
const LIST_NAME = /^[a-z][a-z0-9-]{0,40}$/;
const ENTRY_ID = /^[A-Za-z0-9_-]{1,80}$/;
const HISTORY_KEEP = 10;
const BACKUPS_KEEP = 14;
const META_KEYS = ['id', 'createdAt', 'createdBy', 'updatedAt', 'updatedBy'];
const SIGNATURE_TIMEOUT_MS = 8000;
const LOCK_WAIT_MS = 8000;
const LOCK_STALE_MS = 30000; // a lock left by a PC that crashed mid-save
// OneDrive / SharePoint sync keeps both versions when two PCs changed the file while one was
// offline: "jET Hangar lists-<PC name>.json"
const CONFLICT_COPY = /^jET Hangar lists-.+\.json$/;

const isEntry = (e) => e && typeof e === 'object' && ENTRY_ID.test(String(e.id ?? ''));
const newer = (a, b) => String(a ?? '') > String(b ?? '');
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');

function assertList(list) {
  if (!LIST_NAME.test(String(list))) throw new Error(`Bad list name: ${list}`);
}

function assertId(id) {
  if (!ENTRY_ID.test(String(id))) throw new Error(`Bad entry id: ${id}`);
}

// The file exists but isn't readable JSON (cut short, or edited by hand): Hangar never saves
// over it, it shows the last good copy and says so.
class DamagedFile extends Error {
  constructor(file, cause) {
    super(`The team lists file can’t be read (${cause.message}), so Hangar won’t save over it. A copy from each day is in ${path.join(path.dirname(file), BACKUP_DIR)}: put the newest good one back as “${LISTS_FILE}”.`);
    this.code = 'EDAMAGED';
  }
}

export function emptyData() {
  return { about: 'jET Hangar’s team lists. Change them in Hangar (or the Excel copies); Hangar rewrites this file on every save.', format: 1, savedAt: null, savedBy: null, lists: {}, deleted: {}, history: {}, seeded: {} };
}

// Whatever was read, in the shape the rest of the store expects (unknown keys are kept).
function normalize(raw) {
  const data = { ...emptyData(), ...(raw && typeof raw === 'object' ? raw : {}) };
  for (const key of ['lists', 'deleted', 'history', 'seeded']) if (!data[key] || typeof data[key] !== 'object' || Array.isArray(data[key])) data[key] = {};
  for (const key of ['lists', 'deleted']) {
    for (const [list, rows] of Object.entries(data[key])) data[key][list] = Array.isArray(rows) ? rows.filter(isEntry) : [];
  }
  return data;
}

const rowsOf = (data, list) => (data.lists[list] ??= []);
const deletedOf = (data, list) => (data.deleted[list] ??= []);
const findIn = (rows, id) => rows.findIndex((r) => r.id === id);

function putRow(rows, entry) {
  const i = findIn(rows, entry.id);
  if (i >= 0) rows[i] = entry;
  else rows.push(entry);
}

function dropRow(rows, id) {
  const i = findIn(rows, id);
  return i >= 0 ? rows.splice(i, 1)[0] : null;
}

function keepVersion(data, list, entry) {
  const byId = (data.history[list] ??= {});
  const versions = (byId[entry.id] ??= []);
  if (versions.some((v) => v.updatedAt === entry.updatedAt && JSON.stringify(v) === JSON.stringify(entry))) return;
  versions.push(entry);
  versions.sort((a, b) => String(a.updatedAt ?? '').localeCompare(String(b.updatedAt ?? '')));
  if (versions.length > HISTORY_KEEP) versions.splice(0, versions.length - HISTORY_KEEP);
}

// Brings `from` into `into`, entry by entry: the newer edit wins and the other goes into the
// history; a deletion wins over edits made before it. Returns what changed and the entries both
// sides had edited (for the "two edits met" message).
export function mergeData(into, from, { lists = null, deletions = true, history = true, seeds = true } = {}) {
  const names = lists ?? [...new Set([...Object.keys(from.lists), ...Object.keys(from.deleted), ...Object.keys(from.history)])];
  let changed = 0;
  const conflicts = [];
  for (const list of names) {
    const rows = rowsOf(into, list);
    const gone = deletedOf(into, list);
    for (const entry of from.lists[list] ?? []) {
      const cur = rows[findIn(rows, entry.id)];
      const del = gone[findIn(gone, entry.id)];
      if (del && !newer(entry.updatedAt, del.deletedAt)) continue;
      if (cur && !newer(entry.updatedAt, cur.updatedAt)) {
        if (cur.updatedAt !== entry.updatedAt && history) keepVersion(into, list, entry);
        continue;
      }
      if (cur) {
        keepVersion(into, list, cur);
        if (cur.updatedBy !== entry.updatedBy) conflicts.push({ list, id: entry.id, kept: entry, other: cur });
      }
      if (del) dropRow(gone, entry.id);
      putRow(rows, entry);
      changed += 1;
    }
    if (deletions) {
      for (const d of from.deleted[list] ?? []) {
        const cur = rows[findIn(rows, d.id)];
        if (cur && newer(d.deletedAt, cur.updatedAt)) {
          dropRow(rows, d.id);
          putRow(gone, d);
          changed += 1;
        } else if (!cur && findIn(gone, d.id) < 0) {
          putRow(gone, d);
          changed += 1;
        }
      }
    }
    if (history) {
      for (const [id, versions] of Object.entries(from.history[list] ?? {})) {
        for (const v of Array.isArray(versions) ? versions.filter(isEntry) : []) {
          const before = into.history[list]?.[id]?.length ?? 0;
          keepVersion(into, list, { ...v, id });
          if ((into.history[list]?.[id]?.length ?? 0) !== before) changed += 1;
        }
      }
    }
    if (seeds && from.seeded[list]) {
      const a = into.seeded[list] ?? { ids: [] };
      const b = from.seeded[list];
      const ids = [...new Set([...(a.ids ?? []), ...(b.ids ?? [])])];
      if (ids.length !== (a.ids ?? []).length || (b.version ?? 0) > (a.version ?? 0)) {
        into.seeded[list] = { ...a, ...((b.version ?? 0) >= (a.version ?? 0) ? b : {}), version: Math.max(a.version ?? 0, b.version ?? 0), ids };
        changed += 1;
      }
    }
  }
  return { changed, conflicts };
}

// ---- the old layout (one small JSON file per entry) -------------------------------------------
const OLD_DIRS = ['_trash', '_history', '_seed', '_conflicts'];
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const jsonNames = (dir) => {
  try {
    return fs.readdirSync(dir).filter((n) => n.endsWith('.json') && !n.startsWith('~$') && !n.startsWith('.'));
  } catch {
    return [];
  }
};
const subdirs = (dir) => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && LIST_NAME.test(d.name)).map((d) => d.name);
  } catch {
    return [];
  }
};

// The lists the old layout has in this folder (Hangar's own and any other list it finds).
function oldLists(root, lists) {
  const names = new Set([...KNOWN_LISTS, ...lists]);
  for (const d of ['_trash', '_history', '_conflicts']) for (const n of subdirs(path.join(root, d))) names.add(n);
  for (const n of jsonNames(path.join(root, '_seed'))) names.add(n.replace(/\.json$/, ''));
  return [...names].filter((n) => LIST_NAME.test(n));
}

export function hasOldLayout(root, lists = []) {
  if (OLD_DIRS.some((d) => fs.existsSync(path.join(root, d)))) return true;
  return oldLists(root, lists).some((list) => jsonNames(path.join(root, list)).length > 0);
}

// Everything in the old layout, as one file's worth of data. Copies made by OneDrive
// ("<id>-<PC>.json") and _conflicts are settled the same way: newest edit kept, the rest history.
export function readOldLayout(root, lists = []) {
  const data = emptyData();
  const names = oldLists(root, lists);
  for (const list of names) {
    const rows = rowsOf(data, list);
    const extra = [];
    for (const name of jsonNames(path.join(root, list))) {
      let e;
      try {
        e = readJson(path.join(root, list, name));
      } catch {
        continue; // half-written: the history has its last version
      }
      if (!isEntry(e)) continue;
      if (name === `${e.id}.json`) putRow(rows, e);
      else extra.push(e);
    }
    for (const name of jsonNames(path.join(root, '_trash', list))) {
      try {
        const e = readJson(path.join(root, '_trash', list, name));
        if (isEntry(e)) putRow(deletedOf(data, list), e);
      } catch {
        // unreadable: skip
      }
    }
    for (const id of fs.existsSync(path.join(root, '_history', list)) ? fs.readdirSync(path.join(root, '_history', list)) : []) {
      if (!ENTRY_ID.test(id)) continue;
      for (const name of jsonNames(path.join(root, '_history', list, id)).sort()) {
        try {
          const v = readJson(path.join(root, '_history', list, id, name));
          if (isEntry(v)) keepVersion(data, list, v);
        } catch {
          // skip
        }
      }
    }
    for (const name of jsonNames(path.join(root, '_conflicts', list))) {
      try {
        const v = readJson(path.join(root, '_conflicts', list, name));
        if (isEntry(v)) extra.push(v);
      } catch {
        // skip
      }
    }
    for (const e of extra) {
      const cur = rows[findIn(rows, e.id)];
      if (!cur || newer(e.updatedAt, cur.updatedAt)) {
        if (cur) keepVersion(data, list, cur);
        putRow(rows, e);
      } else keepVersion(data, list, e);
    }
    try {
      const marker = readJson(path.join(root, '_seed', `${list}.json`));
      if (marker && Array.isArray(marker.ids)) data.seeded[list] = marker;
    } catch {
      // never seeded
    }
  }
  return { data, lists: names };
}

// After the old files are in the one file: pack them into one zip in _backups (Windows' own
// tar.exe), then remove them. Anything that isn't Hangar's (not .json) is left where it is.
function packOldLayout(root, lists) {
  const tops = [...lists, ...OLD_DIRS].filter((d) => fs.existsSync(path.join(root, d)) && fs.statSync(path.join(root, d)).isDirectory());
  if (!tops.length) return '';
  const dir = path.join(root, BACKUP_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const zip = path.join(dir, `Hangar lists before the one file ${stamp()}.zip`);
  let packed = '';
  try {
    const run = spawnSync('tar', ['-a', '-c', '-f', zip, '-C', root, ...tops], { windowsHide: true, timeout: 120000 });
    if (run.status === 0 && fs.statSync(zip).size > 0) packed = zip;
  } catch {
    // no tar here: moved instead, below
  }
  if (!packed) {
    fs.rmSync(zip, { force: true });
    const moved = path.join(dir, `Hangar lists before the one file ${stamp()}`);
    fs.mkdirSync(moved, { recursive: true });
    for (const t of tops) fs.cpSync(path.join(root, t), path.join(moved, t), { recursive: true });
    packed = moved;
  }
  const clear = (d) => {
    for (const item of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, item.name);
      if (item.isDirectory()) clear(p);
      else if (/\.(json|tmp)$/i.test(item.name)) fs.rmSync(p, { force: true });
    }
    try {
      fs.rmdirSync(d); // only when empty
    } catch {
      // something else is in there: leave it
    }
  };
  for (const t of tops) clear(path.join(root, t));
  return packed;
}

// Write to a temp file, then swap it in. On a network share the swap can fail for a moment while
// another PC is reading the file (EPERM / EBUSY / EACCES): try again a few times.
function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, text);
  for (let attempt = 0; ; attempt += 1) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (err) {
      if (attempt >= 8 || !['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) {
        fs.rmSync(tmp, { force: true });
        throw err;
      }
      pause(40 * (attempt + 1));
    }
  }
}

const sigOf = (st) => (st ? `${st.mtimeMs}:${st.size}` : 'none');
const digest = (rows) => crypto.createHash('sha1').update(JSON.stringify(rows ?? [])).digest('hex');

export class RecordStore {
  // onTrouble: the folder stopped answering (the poll couldn't read it); the caller checks
  // whether it's offline. onConflict(list, {id, kept, parked}): two edits of one entry met.
  constructor({ getRoot, onChange, onConflict, onTrouble, lists = [] }) {
    this.getRoot = getRoot;
    this.onChange = onChange ?? (() => {});
    this.onConflict = onConflict;
    this.onTrouble = onTrouble ?? (() => {});
    this.lists = lists;
    this.watchers = [];
    this.pollTimer = null;
    this.debounce = null;
    this.cache = null; // { root, sig, data } as last read or written by this PC
    this.digests = new Map(); // list -> what the PC last showed, to tell which lists changed
    this.lastSig = null;
    this.checking = null; // the change check running now
    this.inflight = 0; // reads of the folder still waiting for an answer
    this.damaged = null; // the message when the file can't be read
  }

  get root() {
    return this.getRoot();
  }

  get file() {
    return path.join(this.root, LISTS_FILE);
  }

  // The folder is there, and anything in the old layout (or a sync conflict copy) is in the file.
  ensure() {
    fs.mkdirSync(this.root, { recursive: true });
    const root = this.root;
    if (hasOldLayout(root, this.lists)) {
      const old = readOldLayout(root, this.lists);
      this.transact((data) => ({ changed: mergeData(data, old.data).changed > 0 }), { user: 'Hangar (one-file move)' });
      const packed = packOldLayout(root, old.lists);
      if (packed) console.log(`[data] moved the old per-entry files into ${LISTS_FILE}; they are packed in ${packed}`);
    }
    this.settleConflictCopies();
  }

  settleConflictCopies() {
    let names = [];
    try {
      names = fs.readdirSync(this.root).filter((n) => CONFLICT_COPY.test(n));
    } catch {
      return;
    }
    for (const name of names) {
      const copyFile = path.join(this.root, name);
      let copy;
      try {
        copy = normalize(readJson(copyFile));
      } catch {
        continue; // still syncing
      }
      const parked = path.join(this.root, BACKUP_DIR, `${name.replace(/\.json$/, '')} ${stamp()}.json`);
      const met = [];
      this.transact((data) => {
        const r = mergeData(data, copy);
        met.push(...r.conflicts);
        return { changed: r.changed > 0 };
      }, { user: 'Hangar (sync copy)' });
      fs.mkdirSync(path.dirname(parked), { recursive: true });
      fs.renameSync(copyFile, parked);
      for (const c of met) this.onConflict?.(c.list, { id: c.id, kept: c.kept, parked });
    }
  }

  folderInfo() {
    const root = this.root;
    let exists = false;
    let writable = false;
    let error = '';
    try {
      fs.mkdirSync(root, { recursive: true });
      exists = true;
      const probe = path.join(root, `.write-test-${process.pid}`);
      fs.writeFileSync(probe, 'ok');
      fs.rmSync(probe, { force: true });
      writable = true;
    } catch (err) {
      error = err.message;
    }
    return { path: root, file: this.file, exists, writable, error, damaged: this.damaged };
  }

  // ---- reading ---------------------------------------------------------------------------
  // The file's data, read again only when it changed (its time and size). A missing file in a
  // folder that's there is an empty set of lists; a folder that can't be reached throws.
  readSync() {
    const root = this.root;
    const file = this.file;
    let st = null;
    try {
      st = fs.statSync(file);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      fs.statSync(root); // throws when the folder itself is gone
    }
    return this.take(root, st, () => fs.readFileSync(file, 'utf8'));
  }

  async readAsync() {
    this.inflight += 1;
    try {
      const root = this.root;
      const file = this.file;
      let st = null;
      try {
        st = await fsp.stat(file);
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
        await fsp.stat(root);
      }
      if (this.cache?.root === root && this.cache.sig === sigOf(st)) return this.cache.data;
      const text = st ? await fsp.readFile(file, 'utf8') : '';
      return this.take(root, st, () => text);
    } finally {
      this.inflight -= 1;
    }
  }

  take(root, st, readText) {
    const sig = sigOf(st);
    if (this.cache?.root === root && this.cache.sig === sig) return this.cache.data;
    if (!st) {
      this.cache = { root, sig, data: emptyData() };
      this.damaged = null;
      return this.cache.data;
    }
    try {
      const data = normalize(JSON.parse(readText()));
      this.cache = { root, sig, data };
      this.damaged = null;
      return data;
    } catch (err) {
      const damaged = new DamagedFile(this.file, err);
      this.damaged = damaged.message;
      // keep showing what was there before
      if (this.cache?.root === root) return this.cache.data;
      const backup = this.newestBackup();
      if (backup) return backup;
      throw damaged;
    }
  }

  newestBackup() {
    const dir = path.join(this.root, BACKUP_DIR);
    for (const name of jsonNames(dir).filter((n) => n.startsWith('jET Hangar lists ')).sort().reverse()) {
      try {
        return normalize(readJson(path.join(dir, name)));
      } catch {
        // try an older one
      }
    }
    return null;
  }

  list(list) {
    assertList(list);
    try {
      return [...(this.readSync().lists[list] ?? [])];
    } catch (err) {
      if (err.code === 'EDAMAGED') throw err;
      return [];
    }
  }

  // The same as list(), without holding up the app while a network folder answers. Throws when
  // the folder can't be read at all (so the caller can tell "offline" from "empty").
  async listAsync(list) {
    assertList(list);
    const data = await this.readAsync();
    this.digests.set(list, digest(data.lists[list]));
    return [...(data.lists[list] ?? [])];
  }

  // The rows last read, without going to the folder (falls back to reading it).
  snapshot(list) {
    if (this.cache?.root === this.root) return [...(this.cache.data.lists[list] ?? [])];
    return this.list(list);
  }

  get(list, id) {
    assertList(list);
    assertId(id);
    try {
      return this.readSync().lists[list]?.find((r) => r.id === id) ?? null;
    } catch {
      return null;
    }
  }

  // ---- saving ----------------------------------------------------------------------------
  // Only one PC changes the file at a time: the lock is a file made with "create, fail if it's
  // there", which network shares honor. A lock older than LOCK_STALE_MS was left by a crash.
  lock() {
    const file = `${this.file}.lock`;
    const deadline = Date.now() + LOCK_WAIT_MS;
    for (;;) {
      try {
        const fd = fs.openSync(file, 'wx');
        try {
          fs.writeSync(fd, JSON.stringify({ pc: os.hostname(), pid: process.pid, at: new Date().toISOString() }));
        } finally {
          fs.closeSync(fd);
        }
        return () => fs.rmSync(file, { force: true });
      } catch (err) {
        if (err.code !== 'EEXIST') throw err;
      }
      try {
        if (Date.now() - fs.statSync(file).mtimeMs > LOCK_STALE_MS) {
          fs.rmSync(file, { force: true });
          continue;
        }
      } catch {
        continue; // just released
      }
      if (Date.now() > deadline) throw Object.assign(new Error('Someone else is saving to the team lists right now. Try again in a moment.'), { code: 'ELOCKED' });
      pause(50 + Math.random() * 70);
    }
  }

  // Runs change(data) on the file as it is now, and writes it if change() says so.
  transact(change, { user } = {}) {
    const release = this.lock();
    try {
      this.cache = null; // read it fresh: another PC may have just saved
      const st = (() => {
        try {
          return fs.statSync(this.file);
        } catch (err) {
          if (err.code === 'ENOENT') return null;
          throw err;
        }
      })();
      let data;
      if (st) {
        try {
          data = normalize(JSON.parse(fs.readFileSync(this.file, 'utf8')));
        } catch (err) {
          const damaged = new DamagedFile(this.file, err);
          this.damaged = damaged.message;
          throw damaged;
        }
      } else data = emptyData();
      this.cache = { root: this.root, sig: sigOf(st), data };
      const out = change(data) ?? {};
      if (out.changed) {
        data.savedAt = new Date().toISOString();
        data.savedBy = user ?? '';
        for (const rows of Object.values(data.lists)) rows.sort((a, b) => String(a.id).localeCompare(String(b.id)));
        if (st) this.backUp();
        writeAtomic(this.file, JSON.stringify(data, null, 1));
        const now = fs.statSync(this.file);
        this.cache = { root: this.root, sig: sigOf(now), data };
        // this PC's own save isn't news to it
        this.lastSig = this.cache.sig;
        for (const list of Object.keys(data.lists)) this.digests.set(list, digest(data.lists[list]));
      }
      return out.result;
    } finally {
      release();
    }
  }

  // One copy of the file a day in _backups, the last BACKUPS_KEEP days.
  backUp() {
    try {
      const dir = path.join(this.root, BACKUP_DIR);
      const name = `jET Hangar lists ${new Date().toISOString().slice(0, 10)}.json`;
      if (fs.existsSync(path.join(dir, name))) return;
      fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(this.file, path.join(dir, name));
      const all = jsonNames(dir).filter((n) => /^jET Hangar lists \d{4}-\d\d-\d\d\.json$/.test(n)).sort();
      for (const old of all.slice(0, Math.max(0, all.length - BACKUPS_KEEP))) fs.rmSync(path.join(dir, old), { force: true });
    } catch {
      // a backup is a convenience; never block a save on it
    }
  }

  // Saves an entry. expectedUpdatedAt is the updatedAt the editor started from; when the
  // entry in the file has moved on since, nothing is written and the current version comes back.
  save(list, input, { user, expectedUpdatedAt, force = false } = {}) {
    assertList(list);
    if (!input || typeof input !== 'object') throw new Error('Nothing to save');
    const id = input.id ? String(input.id) : crypto.randomUUID();
    assertId(id);
    return this.transact((data) => {
      const rows = rowsOf(data, list);
      const current = rows[findIn(rows, id)] ?? null;
      if (current && !force && expectedUpdatedAt !== undefined && current.updatedAt !== expectedUpdatedAt) {
        return { result: { ok: false, conflict: true, current } };
      }
      const fields = {};
      for (const [key, value] of Object.entries(input)) if (!META_KEYS.includes(key)) fields[key] = value;
      if (current) keepVersion(data, list, current);
      const now = new Date().toISOString();
      const entry = {
        id,
        ...fields,
        createdAt: current?.createdAt ?? now,
        createdBy: current?.createdBy ?? user,
        updatedAt: now,
        updatedBy: user,
      };
      putRow(rows, entry);
      dropRow(deletedOf(data, list), id);
      return { changed: true, result: { ok: true, entry, created: !current } };
    }, { user });
  }

  remove(list, id, { user } = {}) {
    assertList(list);
    assertId(id);
    return this.transact((data) => {
      const current = dropRow(rowsOf(data, list), id);
      if (!current) return { result: { ok: false, missing: true } };
      putRow(deletedOf(data, list), { ...current, deletedAt: new Date().toISOString(), deletedBy: user });
      return { changed: true, result: { ok: true } };
    }, { user });
  }

  restore(list, id, { user } = {}) {
    assertList(list);
    assertId(id);
    return this.transact((data) => {
      const trashed = dropRow(deletedOf(data, list), id);
      if (!trashed) return { result: { ok: false, missing: true } };
      const { deletedAt, deletedBy, ...entry } = trashed;
      entry.updatedAt = new Date().toISOString();
      entry.updatedBy = user;
      putRow(rowsOf(data, list), entry);
      return { changed: true, result: { ok: true, entry } };
    }, { user });
  }

  // The deleted entries of a list (newest first), and an entry's earlier versions.
  deletedEntries(list) {
    assertList(list);
    return [...(this.readSync().deleted[list] ?? [])].sort((a, b) => String(b.deletedAt ?? '').localeCompare(String(a.deletedAt ?? '')));
  }

  history(list, id) {
    assertList(list);
    assertId(id);
    return [...(this.readSync().history[list]?.[id] ?? [])];
  }

  // Adds a starting list (src/seed/<list>.json) to the folder. Each entry is added once per
  // folder: "seeded" remembers which ids were added, so an entry someone deleted or changed is
  // never put back. Ids are fixed, so two PCs seeding at once add the same entries once.
  seed(list, { version = 1, source = '', entries = [] } = {}, { user } = {}) {
    assertList(list);
    return this.transact((data) => {
      const marker = data.seeded[list] ?? {};
      const done = new Set(Array.isArray(marker.ids) ? marker.ids : []);
      const rows = rowsOf(data, list);
      const gone = deletedOf(data, list);
      let added = 0;
      for (const entry of entries) {
        if (!isEntry(entry) || done.has(entry.id)) continue;
        if (findIn(rows, entry.id) < 0 && findIn(gone, entry.id) < 0) {
          rows.push(entry);
          added += 1;
        }
        done.add(entry.id);
      }
      const markerChanged = done.size !== (marker.ids?.length ?? 0) || marker.version !== version;
      if (markerChanged) data.seeded[list] = { version, source, by: user, at: new Date().toISOString(), ids: [...done] };
      return { changed: added > 0 || markerChanged, result: added };
    }, { user });
  }

  // Copies the entries of another lists folder (e.g. the one on this PC, used before the team
  // folder was set up; either layout) that this folder doesn't have yet, or has an older edit
  // of. Entries deleted here stay deleted.
  mergeFrom(otherRoot, list) {
    assertList(list);
    let other;
    try {
      other = normalize(readJson(path.join(otherRoot, LISTS_FILE)));
    } catch {
      other = emptyData();
    }
    if (hasOldLayout(otherRoot, [list])) mergeData(other, readOldLayout(otherRoot, [list]).data, { lists: [list] });
    if (!other.lists[list]?.length) return 0;
    return this.transact((data) => {
      const { changed } = mergeData(data, other, { lists: [list], deletions: false, history: false, seeds: false });
      return { changed: changed > 0, result: changed };
    }, { user: 'Hangar (copied from this PC)' });
  }

  // ---- change notifications -------------------------------------------------------------
  // fs.watch for quick updates, plus a light poll because watching network shares is
  // unreliable on Windows. The poll is asynchronous: on a slow share it never holds up the app.

  // The file's time and size; null when the folder can't be read or doesn't answer within
  // SIGNATURE_TIMEOUT_MS. One check at a time, so a share that stopped answering doesn't pile
  // up waiting reads.
  signature() {
    if (!this.checking) {
      this.inflight += 1;
      const file = this.file;
      const root = this.root;
      this.checking = fsp.stat(file).then(sigOf, (err) => (err.code === 'ENOENT' ? fsp.stat(root).then(() => 'none') : Promise.reject(err)))
        .catch(() => null)
        .finally(() => {
          this.inflight -= 1;
          this.checking = null;
        });
    }
    const read = this.checking;
    return Promise.race([read, new Promise((resolve) => setTimeout(() => resolve(null), SIGNATURE_TIMEOUT_MS))]);
  }

  // Something may have changed: when the file did, tell which lists changed.
  emit() {
    clearTimeout(this.debounce);
    this.debounce = setTimeout(() => this.check(), 250);
  }

  async check() {
    const sig = await this.signature();
    if (sig === null) {
      this.onTrouble();
      return;
    }
    if (sig === this.lastSig) return;
    let data;
    try {
      data = await this.readAsync();
    } catch {
      this.onTrouble();
      return;
    }
    this.lastSig = sig;
    for (const list of new Set([...this.lists, ...Object.keys(data.lists)])) {
      const d = digest(data.lists[list]);
      if (this.digests.has(list) && this.digests.get(list) === d) continue;
      const known = this.digests.has(list);
      this.digests.set(list, d);
      if (known || data.lists[list]?.length) this.onChange(list);
    }
    try {
      if (fs.readdirSync(this.root).some((n) => CONFLICT_COPY.test(n))) this.settleConflictCopies();
    } catch {
      // next time
    }
  }

  startWatching({ pollMs = 15000 } = {}) {
    this.stopWatching();
    try {
      this.ensure();
    } catch {
      return;
    }
    const generation = (this.generation = (this.generation ?? 0) + 1);
    this.readAsync().then((data) => {
      if (generation !== this.generation) return;
      this.lastSig = this.cache?.sig ?? null;
      for (const list of new Set([...this.lists, ...Object.keys(data.lists)])) if (!this.digests.has(list)) this.digests.set(list, digest(data.lists[list]));
    }, () => {});
    try {
      const watcher = fs.watch(this.root, (_event, name) => {
        if (!name || name === LISTS_FILE || CONFLICT_COPY.test(String(name))) this.emit();
      });
      watcher.on('error', () => {});
      this.watchers.push(watcher);
    } catch {
      // polling below still covers it
    }
    this.pollTimer = setInterval(() => this.emit(), pollMs);
  }

  stopWatching() {
    this.lastSig = null;
    this.generation = (this.generation ?? 0) + 1;
    clearTimeout(this.debounce);
    for (const watcher of this.watchers) {
      try {
        watcher.close();
      } catch {
        // already closed
      }
    }
    this.watchers = [];
    clearInterval(this.pollTimer);
    this.pollTimer = null;
  }
}

// Renderer-side cache over the shared lists. Every section reads lists through this, and
// hears about changes (its own saves, and teammates' saves picked up by the main process).
export class Store extends EventTarget {
  constructor(api) {
    super();
    this.api = api;
    this.cache = new Map();
    this.pending = new Map();
    api.onChanged((list) => this.refresh(list));
  }

  async all(list) {
    if (this.cache.has(list)) return this.cache.get(list);
    if (!this.pending.has(list)) {
      this.pending.set(list, this.api.list(list).then((rows) => {
        this.cache.set(list, rows);
        this.pending.delete(list);
        return rows;
      }, (err) => {
        this.pending.delete(list);
        throw err;
      }));
    }
    return this.pending.get(list);
  }

  peek(list) {
    return this.cache.get(list) ?? [];
  }

  has(list) {
    return this.cache.has(list);
  }

  // A change on disk (usually a teammate's save). The event says what came in: entries that
  // are new here, and ones that changed, so the app can tell you who added what.
  async refresh(list) {
    const before = this.cache.get(list);
    this.cache.delete(list);
    const rows = await this.all(list);
    let changes = null;
    if (before) {
      const old = new Map(before.map((r) => [r.id, r.updatedAt]));
      changes = {
        added: rows.filter((r) => !old.has(r.id)),
        changed: rows.filter((r) => old.has(r.id) && old.get(r.id) !== r.updatedAt),
      };
    }
    this.emit(list, 'refresh', changes);
    return rows;
  }

  async save(list, entry, options) {
    const result = await this.api.save(list, entry, options);
    if (result.ok) {
      const rows = [...(this.cache.get(list) ?? [])];
      const i = rows.findIndex((r) => r.id === result.entry.id);
      if (i >= 0) rows[i] = result.entry;
      else rows.push(result.entry);
      this.cache.set(list, rows);
      this.emit(list, result.created ? 'create' : 'update', result.entry);
    }
    return result;
  }

  async remove(list, id) {
    const result = await this.api.remove(list, id);
    if (result.ok) {
      this.cache.set(list, (this.cache.get(list) ?? []).filter((r) => r.id !== id));
      this.emit(list, 'remove', { id });
    }
    return result;
  }

  async restore(list, id) {
    const result = await this.api.restore(list, id);
    if (result.ok) {
      this.cache.set(list, [...(this.cache.get(list) ?? []).filter((r) => r.id !== id), result.entry]);
      this.emit(list, 'create', result.entry);
    }
    return result;
  }

  emit(list, kind, entry) {
    this.dispatchEvent(new CustomEvent('change', { detail: { list, kind, entry } }));
  }

  on(callback) {
    const handler = (e) => callback(e.detail);
    this.addEventListener('change', handler);
    return () => this.removeEventListener('change', handler);
  }
}

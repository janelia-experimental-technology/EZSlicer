// Stand-ins for Electron 45's main-process clipboard (async, W3C-style: ClipboardItems) and its ClipboardItem,
// for tests of what Hangar puts on it and reads off it (src/main/clipboard.js).

export class FakeItem {
  constructor(data) {
    this.data = data;
    this.types = Object.keys(data);
  }
  // as Electron's: a Blob for the type, and a rejection when the item has no such type
  async getType(type) {
    if (!(type in this.data)) throw new Error(`no ${type} on this item`);
    const v = this.data[type];
    return v instanceof Blob ? v : new Blob([v], { type });
  }
}

export function asyncClipboard(items = []) {
  return {
    items,
    async readText() { return this.items.find((i) => typeof i.data['text/plain'] === 'string')?.data['text/plain'] ?? ''; },
    async read() { return this.items; },
    async write(list) {
      if (!Array.isArray(list) || !list.every((i) => i instanceof FakeItem)) throw new TypeError('write takes a list of ClipboardItems');
      this.items = list;
    },
    async writeText(text) { this.items = [new FakeItem({ 'text/plain': String(text) })]; },
  };
}

// the 8-byte PNG signature and a little after it: enough to tell a picture went through untouched
export const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

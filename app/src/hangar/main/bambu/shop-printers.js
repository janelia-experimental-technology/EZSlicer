// The team's Bambu printers, through jET Shop on jetliquid (shop-client.js). jET Shop holds the printers' LAN access
// codes and the one connection to each printer, so no PC keeps a code: Hangar shows what jET Shop says about each
// printer (its `live` report, API 1.3), and Send hands the plate to jET Shop's send-now, which starts it at once when
// the printer is free and nothing is waiting ahead of it, or keeps it on the queue (jET Shop's docs/API.md).
//
// Same calls as the old direct connection (connect, refresh, jobInfo, command, print, onStatus), so the window's
// printer hub, cards and Send window keep working on it. A team printer (Hangar's printer list) is matched to its
// jET Shop printer by address, then by name.
import fs from 'node:fs';
import path from 'node:path';
import { errorCode, familyForTray, hmsOf } from './protocol.js';

export const NEEDS_SEND = [1, 3]; // jET Shop API 1.3: live, send now, the job, owners' pause/stop

// The old per-PC code file: removed the first time this Hangar starts (codes live only on jetliquid now).
export function forgetAccessCodes(userData) {
  const file = path.join(userData, 'printer-access.json');
  try {
    fs.rmSync(file, { force: true });
    return true;
  } catch {
    return false;
  }
}

// a team printer → its jET Shop printer
export function shopPrinterFor(snapshot, target) {
  const list = snapshot?.printers ?? [];
  const ip = String(target?.ip ?? '').trim();
  return (ip && list.find((x) => String(x.address ?? '').trim() === ip)) || (target?.name && list.find((x) => x.name === target.name)) || null;
}

// jET Shop's printer → the status the window has always had from its own connection (protocol.js mergeReport's
// shape), plus what jET Shop adds: shopId, shopState (e.g. finished-clear-bed), waiting, next.
export function statusFrom(snapshot, sp) {
  if (!snapshot?.reachable) return { error: `Can’t reach jET Shop${snapshot?.error ? ` (${snapshot.error})` : ''}.` };
  if (!sp) return { error: 'jET Shop doesn’t have this printer. Add it in Devices (its address has to match).' };
  if (sp.connected && sp.live === undefined) return { error: 'jET Shop on jetliquid is too old for this Hangar: it needs jET Shop 0.5.0 (API 1.3).' };
  if (!sp.live || !sp.connected) return { error: sp.error ? `jET Shop isn’t connected to it: ${sp.error}.` : 'jET Shop isn’t connected to it right now.' };
  const withFamily = (t) => ({ ...t, family: familyForTray(t) });
  const live = sp.live;
  return {
    ...live,
    updatedAt: Math.round(Number(live.updatedAt || 0) * 1000) || Date.now(), // jET Shop: seconds
    errorCode: errorCode(live.printError),
    hms: hmsOf(Array.isArray(live.hms) ? live.hms : []),
    ams: (live.ams ?? []).map((u) => ({ ...u, trays: (u.trays ?? []).map(withFamily) })),
    // The team's printers have no external spools, but they keep reporting the last filament set for the
    // holder; one shows only while a nozzle is actually drawing from it.
    external: (live.external ?? []).filter((t) => t.feeding).map(withFamily),
    shopId: sp.id,
    shopState: sp.state,
    bedClearedAt: sp.bedClearedAt ?? null,
    waiting: sp.waiting ?? 0,
    next: sp.next ?? null,
    via: 'shop',
  };
}

// what a filament's tray is, in jET Shop's slots: {ams, slot}, {external: true} or null
export const slotOf = (t) => (!t ? null : t.external ? { external: true } : Number.isInteger(Number(t.ams)) && Number.isInteger(Number(t.slot)) ? { ams: Number(t.ams), slot: Number(t.slot) } : null);

export class ShopPrinters {
  // shop(): the ShopApp (shop-client.js), or null when this Hangar has none. onStatus(id, status) as before.
  constructor({ shop, onStatus }) {
    this.shop = shop;
    this.onStatus = onStatus;
    this.targets = new Map(); // team printer id -> { id, name, ip, serial, model }
  }

  snapshot() {
    return this.shop()?.snapshot ?? null;
  }

  statusOf(id) {
    const snap = this.snapshot();
    return statusFrom(snap, shopPrinterFor(snap, this.targets.get(id)));
  }

  // jET Shop's snapshot changed: every printer the window watches gets its status again
  changed() {
    for (const id of this.targets.keys()) {
      const st = this.statusOf(id);
      if (!st.error) this.onStatus?.(id, st);
    }
  }

  // No codes on this PC any more: there's nothing to set.
  setAccessCode() {
    return { ok: false, error: 'Access codes live only on jetliquid now: jET Shop holds them.' };
  }

  hasAccessCodes() {
    return [];
  }

  // { ...status } or throws (the window shows the message, as when a printer didn't answer)
  async connect(printer) {
    this.targets.set(printer.id, { id: printer.id, name: printer.name, ip: String(printer.ip ?? '').trim(), serial: printer.serial, model: printer.model });
    if (!this.shop()) throw new Error('This Hangar has no jET Shop set up, and printers go through jET Shop.');
    if (!this.snapshot()?.at) await this.shop().refresh();
    const st = this.statusOf(printer.id);
    if (st.error) throw new Error(st.error);
    return st;
  }

  async refresh(id) {
    await this.shop()?.refresh();
    const st = this.statusOf(id);
    if (st.error) throw new Error(st.error);
    return st;
  }

  disconnect(id) {
    this.targets.delete(id);
  }

  // Hangar quitting (main.js before-quit): nothing to close, jET Shop holds the connections
  closeAll() {
    this.targets.clear();
  }

  // The plate picture and estimates of what it's printing (jET Shop reads the job's file).
  async jobInfo(id) {
    const st = this.statusOf(id);
    if (st.error || !st.shopId) return { key: st.jobKey ?? '', name: st.job ?? '', error: st.error || 'not in jET Shop' };
    const r = await this.shop().call('GET', `/api/v1/printers/${encodeURIComponent(st.shopId)}/job`);
    if (!r.ok) return { key: st.jobKey ?? '', name: st.job ?? '', error: r.data?.error?.message ?? `jET Shop answered ${r.status}` };
    return r.data;
  }

  // pause | resume | stop: jET Shop lets staff, and the person whose queued plate is on it
  async command(id, name) {
    const st = this.statusOf(id);
    if (st.error) throw new Error(st.error);
    const r = await this.shop().call('POST', `/api/v1/printers/${encodeURIComponent(st.shopId)}/${name}`);
    if (!r.ok) throw new Error(r.data?.error?.message ?? `jET Shop answered ${r.status}`);
    this.shop().refresh().catch(() => {});
    return { ok: true };
  }

  // Send: the plate goes to jET Shop, which starts it now or keeps it queued.
  // → { sent, queued, why, message, entry }; throws with jET Shop's words when it's refused (e.g. the wrong filament).
  async print(printer, file, { name, mapping = [], options = {}, bedClear = false, minutes = null, grams = null, filaments = null, machineModel = '' } = {}, onProgress) {
    this.targets.set(printer.id, { id: printer.id, name: printer.name, ip: String(printer.ip ?? '').trim(), serial: printer.serial, model: printer.model });
    const shop = this.shop();
    if (!shop) throw new Error('This Hangar has no jET Shop set up, and printers go through jET Shop.');
    const st = this.statusOf(printer.id);
    if (!st.shopId) throw new Error(st.error || 'jET Shop doesn’t have this printer.');
    onProgress?.({ step: 'upload', percent: 0 });
    const meta = {
      printer: st.shopId,
      name,
      slots: (mapping ?? []).map(slotOf),
      machineModel: machineModel || printer.model || '',
      options: { bedLevelling: options.bedLevelling !== false, flowCali: Boolean(options.flowCali), timelapse: Boolean(options.timelapse) },
      send: 'now',
      bedClear: Boolean(bedClear),
      wait: true,
      ...(minutes ? { minutes } : {}),
      ...(grams ? { grams } : {}),
      ...(Array.isArray(filaments) && filaments.length ? { filaments } : {}),
    };
    const r = await shop.enqueue(file, meta);
    if (!r.ok) throw new Error(r.error);
    const send = r.entry?.send ?? {};
    onProgress?.({ step: 'start' });
    return { sent: Boolean(send.sent || send.sending), queued: Boolean(send.queued), why: send.why ?? '', message: send.message ?? '', ahead: send.ahead ?? 0, entry: r.entry };
  }
}

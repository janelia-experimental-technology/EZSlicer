// jET Shop through the gateway (src/main/shop-client.js) and the Queue tab's time line (core/shop-plan.js).   npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ShopApp, multipart, shopAllowed } from '../../src/hangar/main/shop-client.js';
import { clockTicks, hm, rowPlan } from '../../src/hangar/renderer/js/core/shop-plan.js';

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

test('shop: only its own API is passed through, with the gateway cookie', async () => {
  assert.ok(shopAllowed('GET', '/api/v1/queue'));
  assert.ok(shopAllowed('PATCH', '/api/v1/queue/abc'));
  assert.ok(!shopAllowed('PUT', '/api/v1/queue'));
  assert.ok(!shopAllowed('GET', '/gateway/whoami'));
  assert.ok(!shopAllowed('GET', '/api/../x'));
  const seen = [];
  const app = new ShopApp({ host: () => 'http://gw:8040/shop', fetch: async (url, init) => { seen.push([String(url), init.credentials]); return json(200, { printers: [] }); } });
  const r = await app.call('POST', '/api/v1/printers/p1/bed-clear');
  assert.equal(r.ok, true);
  assert.deepEqual(seen, [['http://gw:8040/shop/api/v1/printers/p1/bed-clear', 'include']]);
  assert.equal((await app.call('GET', '/elsewhere')).status, 400);
});

test('shop: the queue needs API 1.1; jET Devices 1.0 is not enough', async () => {
  const at = (api) => new ShopApp({ host: () => 'http://gw/shop', fetch: async () => json(200, { app: 'jet-shop', api }) });
  assert.equal(await at('1.0').supported(), false);
  assert.equal(await at('1.1').supported(), true);
  assert.equal(await at('2.0').supported(), true);
  const down = new ShopApp({ host: () => 'http://gw/shop', fetch: async () => { throw new Error('ECONNREFUSED'); } });
  assert.equal(await down.supported(), false);
});

test('shop: a snapshot holds the printers and the queue; a failure keeps the last one and says why', async () => {
  let up = true;
  const seen = [];
  const app = new ShopApp({
    host: () => 'http://gw/shop',
    fetch: async (url) => {
      if (!up) return json(502, { error: { code: 'bad_gateway', message: 'jET Shop is restarting.' } });
      return String(url).includes('/printers') ? json(200, { cursor: 7, printers: [{ id: 'p1', state: 'ready' }] }) : json(200, { cursor: 7, entries: [{ id: 'e1', state: 'waiting' }] });
    },
    onChange: (s) => seen.push(s),
  });
  const s = await app.refresh();
  assert.deepEqual([s.reachable, s.printers.length, s.queue[0].id, app.cursor], [true, 1, 'e1', 7]);
  up = false;
  const t = await app.refresh();
  assert.deepEqual([t.reachable, t.printers.length, t.error], [false, 1, 'jET Shop is restarting.']);
  assert.equal(seen.length, 2);
});

test('shop: enqueue uploads the plate and its details as one multipart body', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shop-'));
  const file = path.join(dir, 'Cage lid.gcode.3mf');
  fs.writeFileSync(file, Buffer.from([0x50, 0x4b, 3, 4, 0, 255]));
  let sent;
  const app = new ShopApp({
    host: () => 'http://gw/shop',
    fetch: async (url, init) => {
      if (init?.method === 'POST') { sent = { url: String(url), init }; return json(201, { id: 'e9', name: 'Cage lid' }); }
      return json(200, { printers: [], entries: [] });
    },
  });
  const r = await app.enqueue(file, { printer: 'p1', name: 'Cage lid', slots: [{ ams: 0, slot: 2 }] });
  assert.deepEqual([r.ok, r.entry.id], [true, 'e9']);
  assert.equal(sent.url, 'http://gw/shop/api/v1/queue');
  assert.equal(sent.init.credentials, 'include');
  const boundary = sent.init.headers['Content-Type'].split('boundary=')[1];
  const body = sent.init.body;
  assert.ok(body.includes(Buffer.from(`--${boundary}--`)));
  assert.ok(body.includes(Buffer.from('"slots":[{"ams":0,"slot":2}]')));
  assert.ok(body.includes(Buffer.from('filename="Cage lid.gcode.3mf"')));
  assert.ok(body.includes(Buffer.from([0x50, 0x4b, 3, 4, 0, 255])), 'the plate bytes go through untouched');
  const gone = await app.enqueue(path.join(dir, 'missing.gcode.3mf'), {});
  assert.equal(gone.ok, false);
  assert.match(gone.error, /Slice it again/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('shop: refusals keep jET Shop’s own words', async () => {
  const app = new ShopApp({ host: () => 'http://gw/shop', fetch: async () => json(409, { error: { code: 'mismatch', message: 'Slot 2 has PLA, the plate wants ABS.' } }) });
  const r = await app.call('POST', '/api/v1/printers/p1/bed-clear');
  assert.deepEqual([r.ok, r.status, r.data.error.code], [false, 409, 'mismatch']);
  const { type } = multipart({ meta: {} });
  assert.match(type, /^multipart\/form-data; boundary=/);
});

test('queue time line: the current print, then each waiting plate after it', () => {
  const p = { state: 'printing', job: 'Bracket', progress: 50, remainingMin: 30, current: { id: 'e0' } };
  const bars = rowPlan(p, [{ id: 'e0', state: 'printing', minutes: 60 }, { id: 'e1', state: 'waiting', minutes: 45, name: 'Lid' }, { id: 'e2', state: 'waiting', minutes: 0, name: 'Clip' }]);
  assert.deepEqual(bars.map((b) => [b.kind, b.start, b.end]), [['current', -30, 30], ['waiting', 30, 75], ['waiting', 75, 105]]);
  assert.equal(bars[0].done, 0.5);
  const idle = rowPlan({ state: 'finished-clear-bed', job: 'Bracket' }, [{ id: 'e1', state: 'waiting', minutes: 20 }]);
  assert.deepEqual(idle.map((b) => [b.kind, b.start, b.end]), [['waiting', 0, 20]]);
  const paused = rowPlan({ state: 'paused-planned', job: 'X', progress: 50, remainingMin: 0 }, []);
  assert.equal(paused[0].paused, true);
  const held = rowPlan({ state: 'paused-planned', job: 'X', progress: 50, remainingMin: 0, current: { id: 'e0', minutes: 120 } }, []);
  assert.deepEqual([held[0].start, held[0].end], [-60, 60]);
  assert.deepEqual([hm(45), hm(60), hm(135)], ['45 min', '1 h', '2 h 15 min']);
});

test('queue board: the time line in clock times, on the round hour (midnight shows the day)', () => {
  const now = new Date(2026, 11, 8, 14, 47).getTime(); // Tue 2:47 PM, local
  const hourly = clockTicks(now, 60, 600, 36);
  assert.equal(hourly[0].m, 73, '4 PM: 3 PM is too close to "now" for its label');
  assert.ok(hourly.every((t) => Number.isInteger(Math.round(t.m)) && !t.minor));
  assert.equal(new Date(now + hourly[0].m * 60000).getHours(), 16);
  const midnight = hourly.find((t) => t.day);
  assert.ok(midnight && midnight.m === 553 && midnight.text === new Date(2026, 11, 9).toLocaleDateString(undefined, { weekday: 'short' }));
  const halves = clockTicks(now, 30, 120);
  assert.deepEqual(halves.map((t) => [t.m, t.minor]), [[13, false], [43, true], [73, false], [103, true]]);
  assert.equal(clockTicks(now, 1440, 3000).length, 2, 'a day apart: the midnights');
  assert.ok(clockTicks(now, 1440, 3000).every((t) => t.day));
});

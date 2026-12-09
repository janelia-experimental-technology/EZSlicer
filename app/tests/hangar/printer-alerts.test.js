// When a Bambu printer is worth an alert (renderer/js/components/printer-alerts.js), and its error codes
// as the printer writes them (main/bambu/protocol.js).   npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { printerAlerts } from '../../src/hangar/renderer/js/components/printer-alerts.js';
import { errorCode, hmsOf, mergeReport } from '../../src/hangar/main/bambu/protocol.js';

const st = (o) => ({ updatedAt: 1, job: 'Magnet Holder', jobKey: 'Magnet Holder|1|7', layer: 41, totalLayers: 100, state: 'Printing', stageId: 0, stage: '', errorCode: '', hms: [], ...o });
const kinds = (list) => list.map((a) => a.kind);

test('alerts: a pause added in the slicer, once, with the layer', () => {
  const before = st({});
  const now = st({ state: 'Paused', stageId: 30, stage: 'Paused by the G-code' });
  const [a] = printerAlerts('X1E', before, now);
  assert.equal(a.kind, 'pause');
  assert.equal(a.title, 'X1E reached its pause');
  assert.match(a.body, /“Magnet Holder” is paused at layer 41 of 100\. Put the parts in, then resume it\./);
  assert.deepEqual(printerAlerts('X1E', now, now, new Set([a.key])), [], 'not twice');
  // M400 U1 shows as stage 5 on some firmware
  assert.deepEqual(kinds(printerAlerts('X1E', before, st({ state: 'Paused', stageId: 5, stage: 'Paused (M400)' }))), ['pause']);
  // a second pause further up is told too
  assert.equal(printerAlerts('X1E', now, st({ state: 'Paused', stageId: 30, layer: 80 }), new Set([a.key])).length, 1);
});

test('alerts: a stop for a problem, a failed print, an error code; not someone pausing it', () => {
  const before = st({});
  const [p] = printerAlerts('H2D', before, st({ state: 'Paused', stageId: 6, stage: 'Paused: filament ran out' }));
  assert.equal(p.kind, 'problem');
  assert.equal(p.title, 'H2D stopped: filament ran out');
  assert.equal(p.tone, 'error');
  assert.deepEqual(printerAlerts('H2D', before, st({ state: 'Paused', stageId: 16, stage: 'Paused by someone' })), [], 'they know');
  const [f] = printerAlerts('H2D', before, st({ state: 'Failed', errorCode: '0300_400C' }));
  assert.equal(f.kind, 'failed');
  assert.match(f.body, /with error 0300_400C/);
  assert.deepEqual(printerAlerts('H2D', st({ state: 'Failed' }), st({ state: 'Failed' })), [], 'a failure from before (idle when Hangar started) isn’t news');
  assert.deepEqual(printerAlerts('H2D', undefined, st({ state: 'Failed' })), []);
  const [e] = printerAlerts('H2D', before, st({ errorCode: '0700_8010' }));
  assert.equal(e.kind, 'error');
  assert.deepEqual(printerAlerts('H2D', before, st({ state: 'Idle', errorCode: '0700_8010' })), [], 'not while idle');
  // HMS: fatal and serious only, the ones that come up together in one alert, with dashes
  const hms = [{ code: '0500_0600_0002_0054', level: 2, severity: 'serious' }, { code: '0701_2500_0002_0001', level: 2, severity: 'serious' }, { code: '0500_0400_0003_0001', level: 3, severity: 'common' }];
  const h = printerAlerts('H2D', before, st({ hms }));
  assert.deepEqual(h.map((a) => a.title), ['H2D: 2 serious HMS messages']);
  assert.match(h[0].body, /^0500-0600-0002-0054 and 0701-2500-0002-0001 at layer 41/);
  // the same messages in the next report, or when a new print starts with them still listed: quiet
  const told = new Set(h.map((a) => a.key));
  assert.deepEqual(printerAlerts('H2D', st({ hms }), st({ hms, updatedAt: 2 }), told), []);
  assert.deepEqual(printerAlerts('H2D', st({ hms }), st({ hms, updatedAt: 3, job: 'Next part', jobKey: 'Next part|1|8' }), told), [], 'they belong to the printer, not the print');
  // already there when Hangar connected: quiet; one that clears and comes back: told again
  assert.deepEqual(printerAlerts('H2D', undefined, st({ hms })), []);
  assert.equal(printerAlerts('H2D', st({ hms: [] }), st({ hms: hms.slice(0, 1), updatedAt: 4 }), told).length, 1);
  // a paused printer seen for the first time (Hangar just started): still worth telling
  assert.deepEqual(kinds(printerAlerts('X1E', undefined, st({ state: 'Paused', stageId: 30 }))), ['pause']);
});

test('error codes as the printer writes them', () => {
  assert.equal(errorCode(0x0300400c), '0300_400C');
  assert.equal(errorCode(0), '');
  assert.deepEqual(hmsOf([{ attr: 0x03000100, code: 0x00020007 }, { attr: 0, code: 0 }]), [{ code: '0300_0100_0002_0007', level: 2, severity: 'serious' }]);
  const s = mergeReport({}, { print: { gcode_state: 'PAUSE', stg_cur: 30, print_error: 0x0300400c, hms: [{ attr: 0x03000100, code: 0x00010001 }], layer_num: 41 } });
  assert.equal(s.state, 'Paused');
  assert.equal(s.stageId, 30);
  assert.equal(s.errorCode, '0300_400C');
  assert.equal(s.hms[0].severity, 'fatal');
});

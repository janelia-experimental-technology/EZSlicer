// No direct send to a printer that's printing (src/renderer/js/slicer/send-rule.js): the window
// greys Send out and makes Add to queue the coloured button; jET Shop's send-now keeps a plate for a busy
// printer on its queue too (bambu/shop-printers.js), so a stale window can't get round it.   npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { BUSY_STATES, isBusy, refuseBusy, resinState, sendBlocked } from '../../src/hangar/renderer/js/slicer/send-rule.js';

test('a printer with a job on it is busy; idle, finished, failed or offline ones are not', () => {
  for (const state of ['Printing', 'Preparing', 'Paused', 'Slicing']) assert.equal(isBusy({ state }), true, state);
  for (const state of ['Idle', 'Finished', 'Failed', 'Offline', 'Connecting', 'NeedsCode', 'Unknown']) assert.equal(isBusy({ state }), false, state);
  assert.equal(isBusy(null), false); // never connected: the send dialog connects and checks
  assert.equal(isBusy({ state: 'Printing', error: 'No answer' }), false); // stale: main.js checks live
  assert.deepEqual(BUSY_STATES, ['Printing', 'Preparing', 'Paused', 'Slicing']);
});

test('the hint says which printer and why, and points at the queue', () => {
  assert.equal(sendBlocked({ state: 'Idle' }, 'H2D'), null);
  assert.equal(sendBlocked({ state: 'Printing', job: 'enclosure3' }, 'H2D'), 'H2D is printing “enclosure3” — add it to the queue');
  assert.equal(sendBlocked({ state: 'Printing' }, 'X1E'), 'X1E is printing — add it to the queue');
  assert.match(sendBlocked({ state: 'Paused', job: 'lid' }, 'H2D'), /^H2D has a paused print “lid” — add it to the queue$/);
  assert.match(sendBlocked({ state: 'Preparing' }), /^That printer is starting a print/);
});

test('a resin printer reads the same (EZSlicer engine states)', () => {
  assert.equal(resinState({ state: 'printing' }), 'Printing');
  assert.equal(resinState({ state: 'paused' }), 'Paused');
  assert.equal(resinState({ state: 'busy' }), 'Preparing');
  assert.equal(resinState({ state: 'idle' }), 'Idle');
  assert.equal(isBusy({ state: resinState({ state: 'printing' }) }), true);
});

test('the main process refuses a busy printer with the hint', () => {
  assert.doesNotThrow(() => refuseBusy({ state: 'Idle' }, 'H2D'));
  assert.throws(() => refuseBusy({ state: 'Printing', job: 'enclosure3' }, 'H2D'), (err) => err.busy === true && err.message === 'H2D is printing “enclosure3” — add it to the queue instead.');
});

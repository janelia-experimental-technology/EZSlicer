// Engines Hangar runs itself: installing a pinned package (src/main/engines/install.js), the pinned
// packages in integrations.json, and starting an engine in engine mode (src/main/engines/manager.js).   npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipSync, strToU8 } from 'fflate';
import { installedExe, installPackage, packageDir } from '../../src/hangar/main/engines/install.js';
import { enginePackage, readIntegrations } from '../../src/hangar/main/engines/packages.js';
import { EngineHost, parseAnnouncement } from '../../src/hangar/main/engines/manager.js';

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-engine.mjs');

test('engines: 3D Print slices only through ezFDM (Hangar has no OrcaSlicer package of its own)', () => {
  const items = readIntegrations().integrations;
  assert.equal(items.find((i) => i.id === 'orcaslicer'), undefined);
  assert.equal(items.find((i) => i.id === 'ezfdm').how, 'engine');
  assert.throws(() => enginePackage('lists'), /no package/);
});

test('engines: a package installs once, at its version, and replaces older versions', { skip: process.platform !== 'win32' }, async () => {
  const local = fs.mkdtempSync(path.join(os.tmpdir(), 'hangar-pkg-'));
  const before = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = local;
  try {
    const make = (version) => {
      const zip = Buffer.from(zipSync({ [`thing-${version}/thing.exe`]: strToU8(`v${version}`) }));
      return { pkg: { name: 'Thing', version, asset: `thing-${version}.zip`, url: 'https://example.invalid/thing.zip', sha256: crypto.createHash('sha256').update(zip).digest('hex'), size: zip.length, exe: 'thing.exe', readyFile: '.thing.json', from: 'nowhere' }, zip };
    };
    const one = make('1.0.0');
    const fetch = (bytes) => async () => new Response(bytes);
    const r = await installPackage(one.pkg, { fetch: fetch(one.zip) });
    assert.equal(r.exe, path.join(packageDir(one.pkg), 'thing.exe'));
    assert.equal(installedExe(one.pkg), r.exe);
    // two calls at once share one install
    const two = make('2.0.0');
    let downloads = 0;
    const counting = async () => { downloads += 1; return new Response(two.zip); };
    const [a, b] = await Promise.all([installPackage(two.pkg, { fetch: counting }), installPackage(two.pkg, { fetch: counting })]);
    assert.equal(a.exe, b.exe);
    assert.equal(downloads, 1);
    assert.deepEqual(fs.readdirSync(path.join(local, 'jET Hangar', 'engine')), ['Thing-2.0.0'], 'the older version is gone');
    assert.equal(installedExe(one.pkg), null);
  } finally {
    process.env.LOCALAPPDATA = before;
    fs.rmSync(local, { recursive: true, force: true });
  }
});

test('engines: the announcement line', () => {
  assert.equal(parseAnnouncement(''), null);
  assert.equal(parseAnnouncement('starting...'), null);
  assert.equal(parseAnnouncement('{"engine":"x"}'), null, 'no port');
  assert.deepEqual(parseAnnouncement(' {"engine":"x","version":"1","api":"1.0","port":5000}\r'), { engine: 'x', version: '1', api: '1.0', port: 5000 });
});

test('engines: start hidden, read the announcement, talk with the token, stop', async () => {
  const host = new EngineHost({ startTimeout: 10000 });
  try {
    const e = await host.ensure('fake', { exe: process.execPath, args: [FAKE, '--engine', '--noise'] });
    assert.deepEqual([e.engine, e.version, e.api], ['fake', '0.1.0', '1.0']);
    assert.match(e.url, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.equal(await host.healthy('fake'), true);
    const k = await e.client.contract();
    assert.deepEqual([k.state, k.api, k.features], ['contract', '1.0', ['slice']]);
    // without the token it's refused
    const res = await fetch(`${e.url}/api/version`);
    assert.equal(res.status, 401);
    // asking again while it runs gives the same engine
    assert.equal(await host.ensure('fake', { exe: process.execPath, args: [FAKE, '--engine'] }), e);
    host.stop('fake');
    assert.equal(host.running('fake'), null);
  } finally {
    host.stopAll();
  }
});

test('engines: one that never announces itself, or quits, is reported', async () => {
  const host = new EngineHost({ startTimeout: 1500 });
  try {
    await assert.rejects(host.ensure('quiet', { exe: process.execPath, args: [FAKE, '--engine', '--silent'] }), /didn’t start within 2 s/);
    await assert.rejects(host.ensure('crash', { exe: process.execPath, args: [FAKE, '--engine', '--crash'] }), /stopped before it was ready \(exit 3\)/);
    await assert.rejects(host.ensure('missing', { exe: path.join(os.tmpdir(), 'no-such-engine.exe') }), /Couldn’t start the missing engine/);
  } finally {
    host.stopAll();
  }
});

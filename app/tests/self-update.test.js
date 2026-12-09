// EZSlicer updating itself from jET Releases (src/main/self-update.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { APP_ID, EXE, READY_FILE, choicesFor, downloadVersion, installRoot, packageFor, runMode, switchScript, SelfUpdate } from '../src/main/self-update.js';
import { Releases } from '../src/hangar/main/updates/releases.js';

const version = (v, extra = {}) => ({
  version: v,
  tag: `ezslicer-app-v${v}`,
  notes: `notes ${v}`,
  assets: [{ name: `EZSlicer-${v}-win-x64.zip`, size: 10, sha256: 'ab' }, { name: `EZSlicer-${v}-win-x64.zip.sha256`, size: 90, sha256: 'cd' }],
  ...extra,
});

test('Update now offers a newer safe version, and a newer dev version only to devs', () => {
  const app = { id: APP_ID, safe: version('0.3.0'), dev: version('0.4.0-dev.1'), previous: [] };
  assert.deepEqual(choicesFor(app, '0.2.0').update, { channel: 'safe', version: '0.3.0', notes: 'notes 0.3.0' });
  assert.equal(choicesFor(app, '0.3.0').update, null);
  assert.equal(choicesFor(app, '0.3.0', { dev: true }).update.channel, 'dev');
  assert.equal(choicesFor(app, '0.4.0', { dev: true }).update, null);
  assert.equal(choicesFor(null, '0.2.0').update, null);
  // a version without a package for Windows isn't offered
  assert.equal(choicesFor({ safe: { version: '9.0.0', assets: [] } }, '0.2.0').update, null);
});

test('installed, packaged or run from the source', () => {
  const env = { EZSLICER_INSTALL_ROOT: path.join(os.tmpdir(), 'ezslicer-root') };
  assert.equal(installRoot(env), env.EZSLICER_INSTALL_ROOT);
  assert.equal(runMode({ isPackaged: true, execPath: path.join(env.EZSLICER_INSTALL_ROOT, 'EZSlicer-0.2.0', EXE), env }), 'installed');
  assert.equal(runMode({ isPackaged: true, execPath: 'C:\\builds\\EZSlicer.exe', env }), 'packaged');
  assert.equal(runMode({ isPackaged: false, env }), 'source');
  assert.match(installRoot({ LOCALAPPDATA: 'C:\\Users\\x\\AppData\\Local' }), /EZSlicer[\\/]app$/);
});

test('the package for a version comes from jET Releases, through the gateway', () => {
  const releases = new Releases({ host: () => 'http://jetliquid-ww1:8040/releases', fetch: async () => {} });
  const pkg = packageFor(releases, version('0.3.0'), { env: { EZSLICER_INSTALL_ROOT: 'X:\\root' } });
  assert.equal(pkg.version, '0.3.0');
  assert.equal(pkg.asset, 'EZSlicer-0.3.0-win-x64.zip');
  assert.equal(pkg.url, 'http://jetliquid-ww1:8040/releases/api/v1/apps/ezslicer-app/packages/0.3.0/EZSlicer-0.3.0-win-x64.zip');
  assert.equal(pkg.root, 'X:\\root');
  assert.equal(pkg.exe, EXE);
  assert.equal(packageFor(releases, { version: '1.0.0', assets: [] }), null);
});

test('the switch waits for EZSlicer to close, moves current and starts the new version', () => {
  const s = switchScript('X:\\root\\EZSlicer-0.3.0', { pid: 1234, logFile: 'X:\\log.txt', root: 'X:\\root', args: ['--smoke', "--smoke-out=C:\\it's here"] });
  assert.match(s, /Wait-Process -Id 1234/);
  assert.match(s, /New-Item -ItemType Junction -Path \$current -Target \$target/);
  assert.match(s, /Join-Path \$current 'EZSlicer\.exe'/);
  assert.match(s, /'--smoke-out=C:\\it''s here'/); // quoted for PowerShell
  assert.ok(s.indexOf('Wait-Process') < s.indexOf('New-Item'));
});

test('a version is downloaded, checked and unpacked beside the others (a real zip from a local server)', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ezslicer-update-'));
  const build = path.join(tmp, 'build');
  fs.mkdirSync(path.join(build, 'resources'), { recursive: true });
  fs.writeFileSync(path.join(build, EXE), 'not really an exe');
  fs.writeFileSync(path.join(build, 'resources', 'app.asar'), 'asar');
  const zip = path.join(tmp, 'EZSlicer-0.3.0-win-x64.zip');
  execFileSync(path.join(process.env.SystemRoot || 'C:/Windows', 'System32', 'tar.exe'), ['-a', '-c', '-f', zip, '-C', build, '.']);
  const bytes = fs.readFileSync(zip);
  const sha = crypto.createHash('sha256').update(bytes).digest('hex');
  const v = { version: '0.3.0', assets: [{ name: path.basename(zip), size: bytes.length, sha256: sha }] };
  const server = http.createServer((req, res) => {
    if (req.url === '/releases/api/v1/apps') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify([{ id: APP_ID, name: 'EZSlicer', kind: 'installed', safe: v, dev: null, previous: [] }]));
    } else if (req.url === `/releases/api/v1/apps/${APP_ID}/packages/0.3.0/${path.basename(zip)}`) {
      res.setHeader('content-length', bytes.length);
      res.end(bytes);
    } else {
      res.statusCode = 404;
      res.end();
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const host = `http://127.0.0.1:${server.address().port}/releases`;
    const releases = new Releases({ host: () => host, fetch: globalThis.fetch });
    const env = { EZSLICER_INSTALL_ROOT: path.join(tmp, 'install') };
    const updates = new SelfUpdate({ releases, version: '0.2.0', fetch: globalThis.fetch, logDir: tmp, quit: () => {}, env, isPackaged: true });
    const check = await updates.check();
    assert.equal(check.ok, true);
    assert.equal(check.listed, true);
    assert.equal(check.update.version, '0.3.0');
    assert.equal(check.mode, 'packaged');
    const got = await downloadVersion(packageFor(releases, v, { env }), { fetch: globalThis.fetch, onProgress: () => {} });
    assert.ok(fs.existsSync(path.join(got.dir, EXE)), got.dir);
    assert.ok(fs.existsSync(path.join(got.dir, 'resources', 'app.asar')));
    assert.equal(JSON.parse(fs.readFileSync(path.join(got.dir, READY_FILE), 'utf8')).version, '0.3.0');
    // a second time: already there
    assert.equal((await downloadVersion(packageFor(releases, v, { env }), { fetch: globalThis.fetch })).already, true);
    // a package that doesn't match its SHA-256 isn't used
    const bad = { ...packageFor(releases, { ...v, version: '0.3.0' }, { env: { EZSLICER_INSTALL_ROOT: path.join(tmp, 'install2') } }), sha256: '0'.repeat(64) };
    await assert.rejects(downloadVersion(bad, { fetch: globalThis.fetch }));
    assert.equal(fs.existsSync(path.join(tmp, 'install2', 'EZSlicer-0.3.0', EXE)), false);
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

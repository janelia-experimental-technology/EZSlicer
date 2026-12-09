// Builds the app into dist/EZSlicer-win32-x64/EZSlicer.exe. EZSlicer's engine isn't packed: like jET Hangar, the
// app downloads the engine package Hangar pins (src/hangar/integrations.json) and Hangar's own Python on first
// use, and keeps them for this PC.
//
//   npm run package     then dist/EZSlicer-<version>-win-x64.zip and .sha256, the package jET Releases keeps (app
//                       ezslicer-app) and EZSlicer's Update now installs
import { packager } from '@electron/packager';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(APP, 'package.json'), 'utf8'));
const electronVersion = JSON.parse(fs.readFileSync(path.join(APP, 'node_modules', 'electron', 'package.json'), 'utf8')).version;
if (!fs.existsSync(path.join(APP, 'src', 'hangar', 'VENDORED.json'))) throw new Error('Run npm run sync-hangar first (src/hangar/ is missing).');

const [out] = await packager({
  dir: APP,
  out: path.join(APP, 'dist'),
  name: 'EZSlicer',
  executableName: 'EZSlicer',
  platform: 'win32',
  arch: 'x64',
  electronVersion,
  appVersion: pkg.version,
  icon: path.join(APP, 'src', 'assets', 'app', 'app-icon.ico'),
  overwrite: true,
  asar: { unpack: '**/occt-import-js/dist/*.wasm' },
  prune: true,
  ignore: [/^\/dist($|\/)/, /^\/tests($|\/)/, /^\/tools($|\/)/],
  win32metadata: { CompanyName: 'jET (Janelia Experimental Technology)', FileDescription: 'EZSlicer', ProductName: 'EZSlicer' },
});

fs.copyFileSync(path.join(APP, 'team-config.json'), path.join(out, 'resources', 'team-config.json'));
let commit = '';
try {
  commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: APP, encoding: 'utf8' }).trim();
} catch {
  // not a git checkout
}
fs.writeFileSync(path.join(out, 'version.txt'), `${pkg.version}\n${commit}\n`);

// the package for jET Releases: the folder's contents, zipped with Windows' own tar (bsdtar)
const zip = path.join(APP, 'dist', `EZSlicer-${pkg.version}-win-x64.zip`);
fs.rmSync(zip, { force: true });
execFileSync(path.join(process.env.SystemRoot || 'C:/Windows', 'System32', 'tar.exe'), ['-a', '-c', '-f', zip, '-C', out, '.'], { stdio: 'inherit', windowsHide: true });
const sha = crypto.createHash('sha256').update(fs.readFileSync(zip)).digest('hex');
fs.writeFileSync(`${zip}.sha256`, `${sha}  ${path.basename(zip)}\n`);
const engine = JSON.parse(fs.readFileSync(path.join(APP, 'src', 'hangar', 'integrations.json'), 'utf8')).integrations.find((x) => x.id === 'ezslicer');
console.log(`${path.relative(APP, path.join(out, 'EZSlicer.exe'))} (engine ${engine?.builtWith}, downloaded on first use)`);
console.log(`${path.relative(APP, zip)}  ${(fs.statSync(zip).size / 1e6).toFixed(1)} MB  sha256 ${sha}`);

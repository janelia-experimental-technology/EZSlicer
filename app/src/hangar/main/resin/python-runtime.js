// The Python that runs EZSlicer's resin engine. EZSlicer's engine is plain Python (no packages to
// install), so Hangar uses python.org's "embeddable" build: a 13 MB zip, downloaded the first
// time the resin slicer opens, checked against the SHA-256 below and unpacked for this PC:
//
//   %LOCALAPPDATA%\jET Hangar\engine\python-<version>\python.exe
//
// It's Hangar's own copy (it doesn't touch, or need, a Python someone installed). Settings
// "resinPython" or HANGAR_PYTHON can point at another python.exe (3.10 or newer) instead.
// To move to a newer Python: update PYTHON_RELEASE (version, url, size, and the sha256 of the
// file), run npm test and slice a test plate for each printer.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { installedExe, installPackage, packageDir } from '../engines/install.js';

export const PYTHON_RELEASE = Object.freeze({
  version: '3.14.7',
  asset: 'python-3.14.7-embed-amd64.zip',
  url: 'https://www.python.org/ftp/python/3.14.7/python-3.14.7-embed-amd64.zip',
  sha256: 'd297e5ff019966817ad8502465176139f2d3d840fa4ed84b13bed399a6ab1f15',
  size: 12673227,
  license: 'PSF License',
});

// As engines/install.js wants it (the same folder and ready file as before, so existing copies stay set up).
const asPackage = (release) => ({ name: 'python', label: 'Python', from: 'python.org', readyFile: '.hangar-python.json', exe: 'python.exe', ...release });

export const pythonDir = (release = PYTHON_RELEASE) => packageDir(asPackage(release));

// python.exe of Hangar's copy once it is completely set up; else null.
export function ownPython(release = PYTHON_RELEASE) {
  return installedExe(asPackage(release));
}

function run(file, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, timeout: 120000, ...options }, (err, stdout, stderr) => {
      if (err) reject(new Error(`${path.basename(file)} failed: ${String(stderr || err.message).trim().slice(0, 300)}`));
      else resolve(stdout);
    });
  });
}

// "3.12" → ok when it's 3.10 or newer (what EZSlicer needs)
export const recentEnough = (version) => {
  const [major, minor] = String(version).split('.').map(Number);
  return major > 3 || (major === 3 && minor >= 10);
};

export async function pythonVersion(exe) {
  const out = await run(exe, ['-c', 'import sys; print("%d.%d.%d" % sys.version_info[:3])'], { timeout: 15000 });
  return out.trim();
}

// Downloads, checks and unpacks Hangar's Python. fetch: Electron's net.fetch in the app.
// onProgress({ phase: 'download' | 'verify' | 'unpack' | 'done', received, total }).
export function setUpPython({ fetch, onProgress = () => {}, release = PYTHON_RELEASE } = {}) {
  return installPackage(asPackage(release), { fetch, onProgress });
}

// Older Hangars listed EZSlicer's engine folder in this Python's pythonXY._pth (EZSlicer 0.3.1 needed it:
// the embeddable build imports only from listed folders). From 0.3.2 the engine's launcher finds its own
// folder, so those lines are taken out again. Returns how many were removed.
export function tidyPythonPath(pythonExe) {
  const home = path.dirname(pythonExe);
  let name;
  try {
    name = fs.readdirSync(home).find((n) => /^python\d+\._pth$/i.test(n));
  } catch {
    return 0;
  }
  if (!name) return 0;
  const file = path.join(home, name);
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  const isEngine = (line) => /EZSlicer-Engine-[^/\\]+$/i.test(line.trim()) && /[/\\]/.test(line);
  const kept = lines.filter((line) => !isEngine(line));
  if (kept.length !== lines.length) fs.writeFileSync(file, kept.join('\r\n'));
  return lines.length - kept.length;
}

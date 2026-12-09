// Installing the programs Hangar runs itself (its engines: OrcaSlicer, Python, and the jET apps' engines as
// they ship them): download a pinned version, check its SHA-256 as it comes in, unpack it beside the
// final folder and move it into place in one step, so a half-done install is never used.
//
//   %LOCALAPPDATA%\jET Hangar\engine\<name>-<version>\<exe>      + a ready file saying what's there
//
// A package: { name, version, asset, url, sha256, size, exe, readyFile, from, license, source?, keepZip?,
//              prepare?(programDir), root?, keep?, protect? }. `from` names where it comes from in messages.
// root: the folder versions go in (default engineRoot()). Older versions of the same package are removed
// once the new one is in place, except the newest `keep - 1` of them (default keep 1) and any in `protect`.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';

// how long a download may wait for the server to answer, and then for each next piece
export const START_WAIT_MS = 30000;
export const STALL_MS = 60000;

export function engineRoot() {
  if (process.env.HANGAR_ENGINE_ROOT) return process.env.HANGAR_ENGINE_ROOT;
  return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'jET Hangar', 'engine');
}

export const packageDir = (pkg) => path.join(pkg.root ?? engineRoot(), `${pkg.name}-${pkg.version}`);

// The package's program, once it is completely set up; else null.
export function installedExe(pkg) {
  try {
    const ready = JSON.parse(fs.readFileSync(path.join(packageDir(pkg), pkg.readyFile), 'utf8'));
    const exe = path.join(packageDir(pkg), ready.exe ?? pkg.exe);
    return ready.version === pkg.version && fs.existsSync(exe) ? exe : null;
  } catch {
    return null;
  }
}

// The file `exe` in an unpacked package (the zip may wrap it in a folder or two).
export function findExeIn(dir, exe, depth = 2) {
  let names = [];
  try {
    names = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  const hit = names.find((d) => d.isFile() && d.name.toLowerCase() === exe.toLowerCase());
  if (hit) return path.join(dir, hit.name);
  if (depth <= 0) return null;
  for (const d of names.filter((x) => x.isDirectory() && !x.name.startsWith('.'))) {
    const found = findExeIn(path.join(dir, d.name), exe, depth - 1);
    if (found) return found;
  }
  return null;
}

export function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

function run(file, args) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, timeout: 600000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`${path.basename(file)} failed: ${String(stderr || err.message).trim().slice(0, 300)}`));
      else resolve(stdout);
    });
  });
}

async function unzip(zip, dest) {
  // tar.exe (bsdtar) ships with Windows 10 and later and unpacks zips quickly
  const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  if (fs.existsSync(tar)) return run(tar, ['-xf', zip, '-C', dest]);
  return run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Expand-Archive -LiteralPath '${zip.replace(/'/g, "''")}' -DestinationPath '${dest.replace(/'/g, "''")}' -Force`]);
}

const running = new Map(); // package name → its install in progress (one at a time per package)

export const installRunning = (pkg) => running.has(pkg.name);

// Downloads, checks and unpacks the package. fetch: Electron's net.fetch in the app (the PC's proxy
// settings) or Node's fetch in scripts. onProgress({ phase: 'download' | 'verify' | 'unpack' | 'done', received, total }).
export function installPackage(pkg, { fetch, onProgress = () => {} } = {}) {
  const exe = installedExe(pkg);
  if (exe) return Promise.resolve({ exe, dir: packageDir(pkg), already: true });
  if (!running.has(pkg.name)) running.set(pkg.name, install(pkg, { fetch, onProgress }).finally(() => running.delete(pkg.name)));
  return running.get(pkg.name);
}

async function install(pkg, { fetch, onProgress }) {
  const root = pkg.root ?? engineRoot();
  await fsp.mkdir(root, { recursive: true });
  const zip = path.join(root, pkg.asset);
  const part = `${zip}.part`;
  const label = pkg.label ?? pkg.name;

  // 1. download (or reuse a complete earlier download), checking the SHA-256 as it comes in
  let hash = null;
  if (fs.existsSync(zip)) {
    onProgress({ phase: 'verify', received: pkg.size, total: pkg.size });
    hash = await sha256File(zip);
    if (hash !== pkg.sha256) await fsp.rm(zip, { force: true });
  }
  if (hash !== pkg.sha256) {
    // a watchdog, not a time limit: the download stops only when nothing has come for a while
    // (off the work network a server can take the connection and never answer)
    const control = new AbortController();
    let watchdog = null;
    let stalled = '';
    const arm = (ms, why) => {
      clearTimeout(watchdog);
      watchdog = setTimeout(() => { stalled = why; control.abort(); }, ms);
    };
    arm(START_WAIT_MS, `no answer in ${Math.round(START_WAIT_MS / 1000)} s`);
    let res;
    try {
      res = await fetch(pkg.url, { redirect: 'follow', signal: control.signal });
    } catch (err) {
      clearTimeout(watchdog);
      throw new Error(`Couldn’t download ${label} from ${pkg.from} (${stalled || err.message}). On the work network?`);
    }
    if (!res.ok || !res.body) throw new Error(`Couldn’t download ${label} from ${pkg.from} (${res.status} ${res.statusText}).`);
    const total = Number(res.headers.get('content-length')) || pkg.size;
    const digest = crypto.createHash('sha256');
    const out = fs.createWriteStream(part);
    let received = 0;
    let lastReport = 0;
    try {
      const reader = res.body.getReader();
      for (;;) {
        arm(STALL_MS, `nothing for ${Math.round(STALL_MS / 1000)} s`);
        let chunk;
        try {
          chunk = await reader.read();
        } catch (err) {
          throw new Error(`The ${label} download stopped (${stalled || err.message}). On the work network? Try again.`);
        }
        const { done, value } = chunk;
        if (done) break;
        digest.update(value);
        received += value.length;
        if (!out.write(value)) await new Promise((r) => out.once('drain', r));
        const now = Date.now();
        if (now - lastReport > 150) {
          lastReport = now;
          onProgress({ phase: 'download', received, total });
        }
      }
    } finally {
      clearTimeout(watchdog);
      await new Promise((r) => out.end(r));
    }
    onProgress({ phase: 'download', received, total });
    hash = digest.digest('hex');
    if (hash !== pkg.sha256) {
      await fsp.rm(part, { force: true });
      throw new Error(`The ${label} download didn’t match its published checksum, so Hangar didn’t use it. Try again.`);
    }
    await fsp.rename(part, zip);
  }

  // 2. unpack beside the final folder, then move it into place in one step
  onProgress({ phase: 'unpack' });
  const staging = path.join(root, `.unpacking-${pkg.name}-${process.pid}-${Date.now()}`);
  await fsp.mkdir(staging, { recursive: true });
  try {
    await unzip(zip, staging);
    const found = findExeIn(staging, pkg.exe);
    if (!found) throw new Error(`The ${label} download has no ${pkg.exe} in it.`);
    const programDir = path.dirname(found);
    await pkg.prepare?.(programDir);
    const dest = packageDir(pkg);
    await fsp.rm(dest, { recursive: true, force: true });
    await fsp.rename(programDir, dest);
    await fsp.writeFile(path.join(dest, pkg.readyFile), JSON.stringify({
      version: pkg.version, exe: path.basename(found), sha256: pkg.sha256, url: pkg.url, source: pkg.source, license: pkg.license, at: new Date().toISOString(),
    }, null, 2));
    if (!pkg.keepZip) await fsp.rm(zip, { force: true }).catch(() => {});
    // older versions set up before: the newest keep - 1 stay (for going back), and anything protected
    const protect = new Set((pkg.protect ?? []).map((p) => path.basename(p).toLowerCase()));
    const older = [];
    for (const name of await fsp.readdir(root).catch(() => [])) {
      if (!name.startsWith(`${pkg.name}-`) || name === path.basename(dest) || protect.has(name.toLowerCase())) continue;
      const at = (await fsp.stat(path.join(root, name)).catch(() => null))?.mtimeMs ?? 0;
      older.push({ name, at });
    }
    older.sort((a, b) => b.at - a.at);
    for (const { name } of older.slice(Math.max(0, (pkg.keep ?? 1) - 1))) await fsp.rm(path.join(root, name), { recursive: true, force: true }).catch(() => {});
    onProgress({ phase: 'done' });
    return { exe: path.join(dest, path.basename(found)), dir: dest };
  } finally {
    await fsp.rm(staging, { recursive: true, force: true }).catch(() => {});
  }
}

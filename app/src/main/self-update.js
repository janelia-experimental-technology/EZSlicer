// EZSlicer installed per person and updating itself from jET Releases on jetliquid (app "ezslicer-app"), the way jET
// Hangar updates itself (its updates/hangar-install.js):
//
//   %LOCALAPPDATA%/EZSlicer/app/EZSlicer-<version>/EZSlicer.exe     one folder per version (the last 3 kept)
//   %LOCALAPPDATA%/EZSlicer/app/current  ->  one of them      a directory junction
//
// The desktop shortcut starts current/EZSlicer.exe, so moving to another version only moves the junction: a hidden
// helper waits for EZSlicer to close, points current at the new folder and starts EZSlicer again. Settings stay in
// %APPDATA%/jET EZSlicer whatever version runs. A copy run from somewhere else (a build in dist/, or the source) installs
// the same way, and the restart then runs the installed copy.
// EZSLICER_INSTALL_ROOT moves the install (tests). Downloads and the SHA-256 check are Hangar's engines/install.js.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installPackage, installedExe } from '../hangar/main/engines/install.js';
import { runHiddenPowerShell } from '../hangar/main/hidden.js';
import { zipAsset } from '../hangar/main/updates/releases.js';
import { compareRelease } from '../hangar/main/updates/versions.js';

export const APP_ID = 'ezslicer-app';
export const EXE = 'EZSlicer.exe';
export const KEEP = 3;
export const READY_FILE = '.ezslicer-install.json';

export function installRoot(env = process.env) {
  if (env.EZSLICER_INSTALL_ROOT) return env.EZSLICER_INSTALL_ROOT;
  return path.join(env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'EZSlicer', 'app');
}
export const currentDir = (env) => path.join(installRoot(env), 'current');
export const stableExe = (env) => path.join(currentDir(env), EXE);

const inside = (file, dir) => {
  const rel = path.relative(dir, file);
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
};

// 'installed' (from the per-person install), 'packaged' (a build run from elsewhere) or 'source'
export function runMode({ isPackaged, execPath = process.execPath, env = process.env }) {
  if (!isPackaged) return 'source';
  return inside(execPath, installRoot(env)) ? 'installed' : 'packaged';
}

export function currentTarget(env) {
  try {
    return fs.realpathSync(currentDir(env));
  } catch {
    return null;
  }
}

const short = (v) => String(v ?? '').replace(/^v(?=\d)/, '');

// The store's answer for this app → what this copy could move to. app: GET /api/v1/apps/ezslicer-app (or null);
// have: this copy's version; dev: the person has the dev role (then a newer dev version is offered too).
export function choicesFor(app, have, { dev = false } = {}) {
  const usable = (v) => (v && zipAsset(v) ? v : null);
  const safe = usable(app?.safe);
  const devV = dev ? usable(app?.dev) : null;
  const newer = (v) => Boolean(v) && compareRelease(short(v.version), short(have)) > 0;
  return {
    current: short(have),
    safe: safe ? short(safe.version) : '',
    dev: devV ? short(devV.version) : '',
    // what Update now installs: the safe version when it's newer, else (devs) a newer dev version
    update: newer(safe) ? { channel: 'safe', version: short(safe.version), notes: safe.notes ?? '' }
      : newer(devV) ? { channel: 'dev', version: short(devV.version), notes: devV.notes ?? '' } : null,
  };
}

// A version as engines/install.js installs it.
export function packageFor(releases, v, { env, execPath = process.execPath } = {}) {
  const asset = zipAsset(v);
  if (!asset) return null;
  const version = short(v.version);
  return {
    name: 'EZSlicer',
    label: 'EZSlicer',
    from: 'jET Releases',
    root: installRoot(env),
    exe: EXE,
    readyFile: READY_FILE,
    keep: KEEP,
    protect: [currentTarget(env), path.dirname(execPath)].filter(Boolean),
    version,
    asset: asset.name,
    size: asset.size,
    sha256: asset.sha256,
    url: releases.packageUrl(APP_ID, v.version, asset.name),
  };
}

export function downloadVersion(pkg, { fetch, onProgress }) {
  const ready = installedExe(pkg);
  if (ready) return Promise.resolve({ exe: ready, dir: path.dirname(ready), already: true });
  return installPackage(pkg, { fetch, onProgress });
}

// The helper's script: wait for EZSlicer to close, point current at the version, start it.
export function switchScript(versionDir, { pid, logFile, root, args = [] }) {
  const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
  return [
    '$ErrorActionPreference = "Continue"',
    `$log = ${q(logFile)}; $root = ${q(root)}; $target = ${q(versionDir)}; $current = Join-Path $root 'current'`,
    'function L($m) { Add-Content -Path $log -Value ("{0:u} {1}" -f (Get-Date), $m) }',
    `L "switch: waiting for EZSlicer (${Number(pid)}) to close"`,
    `try { Wait-Process -Id ${Number(pid)} -Timeout 60 -ErrorAction SilentlyContinue } catch {}`,
    'Start-Sleep -Milliseconds 800',
    `if (-not (Test-Path (Join-Path $target ${q(EXE)}))) { L "switch: no ${EXE} in $target"; exit 2 }`,
    'if (Test-Path $current) { cmd.exe /d /c rmdir "$current" }',
    'New-Item -ItemType Junction -Path $current -Target $target | Out-Null',
    'L "switch: current -> $target"',
    `Start-Process -FilePath (Join-Path $current ${q(EXE)})${args.length ? ` -ArgumentList ${args.map(q).join(',')}` : ''} -WorkingDirectory $current`,
  ].join('\r\n');
}

// Starts the hidden helper; resolves once it runs (then it's safe to quit).
export function switchAndRestart(versionDir, { pid = process.pid, logFile, args = [], env } = {}) {
  const script = switchScript(versionDir, { pid, logFile, root: installRoot(env), args });
  const file = path.join(os.tmpdir(), `ezslicer-switch-${process.pid}.ps1`);
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  fs.writeFileSync(file, `${String.fromCharCode(0xfeff)}${script}`, 'utf8');
  return runHiddenPowerShell(file);
}

// What main.js uses: check() for the window's "Update now", install() to do it.
export class SelfUpdate {
  // releases: Hangar's Releases client (jET Releases through the gateway); version: this copy's; isDev() → the
  // dev role; fetch for the package (with the gateway's sign-in cookie); quit(): leave EZSlicer now.
  constructor({ releases, version, isDev = () => false, fetch, logDir, quit, relaunchArgs = () => [], onProgress = () => {}, env = process.env, isPackaged = true }) {
    Object.assign(this, { releases, version, isDev, fetch, logDir, quit, relaunchArgs, onProgress, env, isPackaged });
    this.last = null;
    this.installing = null;
  }

  async check() {
    const r = await this.releases.apps();
    const app = r.apps?.[APP_ID] ?? null;
    this.last = {
      ok: Boolean(r.ok),
      stale: Boolean(r.stale),
      error: r.ok ? '' : r.error ?? 'jET Releases didn’t answer',
      listed: Boolean(app),
      mode: runMode({ isPackaged: this.isPackaged, env: this.env }),
      ...choicesFor(app, this.version, { dev: this.isDev() }),
      at: new Date().toISOString(),
    };
    return this.last;
  }

  // channel: 'safe' | 'dev'. Downloads beside the running copy, then switches and restarts.
  install(channel = 'safe') {
    if (this.installing) return this.installing;
    this.installing = (async () => {
      const r = await this.releases.apps();
      const app = r.apps?.[APP_ID];
      if (!app) throw new Error('EZSlicer isn’t in jET Releases yet.');
      const v = channel === 'dev' ? app.dev : app.safe;
      if (!v) throw new Error(`jET Releases has no ${channel} version of EZSlicer.`);
      const pkg = packageFor(this.releases, v, { env: this.env });
      if (!pkg) throw new Error(`EZSlicer ${short(v.version)} has no package for Windows.`);
      const progress = (p) => this.onProgress({ version: pkg.version, ...p });
      const got = await downloadVersion(pkg, { fetch: this.fetch, onProgress: progress });
      await switchAndRestart(got.dir, { logFile: path.join(this.logDir, 'update.log'), args: this.relaunchArgs(), env: this.env });
      setTimeout(() => this.quit(), 500);
      return { ok: true, restarting: true, version: pkg.version };
    })().finally(() => { this.installing = null; });
    return this.installing;
  }
}

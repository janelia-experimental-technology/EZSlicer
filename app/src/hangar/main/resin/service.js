// The resin slicer's engine: EZSlicer's headless engine (janelia-experimental-technology/EZSlicer, MIT),
// at the version integrations.json pins ("ezslicer": builtWith + package). Hangar installs that package
// (engines/install.js), runs it hidden with its own Python in engine mode (engines/manager.js), and talks
// to it over HTTP on 127.0.0.1 with the token it handed it. Hangar's own screen sends a request; this
// writes each part as an STL in screen millimetres, calls the engine, and passes its progress back.
//
//   <userData>/resin/parts/<hash>.stl      parts, named by their content (preview and slice
//                                         reuse them, so EZSlicer's support-plan cache matches)
//   <userData>/resin/jobs/<id>/plate.ctb    the sliced file, with layers/layer_00001.png … (smaller
//                                         than the screen) for the preview; the last few jobs are kept
//
// The engine's routes (EZSlicer docs/ENGINE.md) answer with the same messages Hangar's old bridge
// script did: preview, slice and send stream NDJSON (progress / support lines, then the result).
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { ownPython, tidyPythonPath, pythonDir, pythonVersion, recentEnough, setUpPython, PYTHON_RELEASE } from './python-runtime.js';
import { engineRoot, installedExe, installPackage } from '../engines/install.js';
import { enginePackage } from '../engines/packages.js';
import { EngineHost } from '../engines/manager.js';
import { compareRelease } from '../updates/versions.js';
import { backgroundOf, ctbPicture, pngBytes } from './plate-picture.js';

export const ENGINE_PACKAGE = enginePackage('ezslicer', { name: 'EZSlicer-Engine', readyFile: '.hangar-engine.json' });
export const RETRY_FETCH_MS = 5 * 60 * 1000; // after a failed fetch of a new engine version
const NATIVE_EXE = 'ezslicer-engine.exe'; // EZSlicer 0.4+: the engine is a program in the package
const JOBS_KEPT = 3;
const SENT_KEPT = 30; // plates sent to the printers, remembered with their pictures (recordSent)
const PARTS_KEPT_MS = 24 * 3600 * 1000;

// Hangar's old bridge commands → the engine's routes. stream: the route streams NDJSON progress.
export const ROUTES = {
  info: { method: 'GET', path: '/api/v1/info' },
  preview: { method: 'POST', path: '/api/v1/preview', stream: true },
  slice: { method: 'POST', path: '/api/v1/slice', stream: true },
  'printer-status-all': { method: 'POST', path: '/api/v1/printers/status-all' },
  'printer-discover': { method: 'POST', path: '/api/v1/printers/discover' },
  'printer-status': { method: 'POST', path: '/api/v1/printers/status' },
  'printer-send': { method: 'POST', path: '/api/v1/printers/send', stream: true },
  'printer-control': { method: 'POST', path: '/api/v1/printers/control' },
};

const canceled = () => Object.assign(new Error('Stopped.'), { canceled: true });

// Binary STL of a triangle soup (x y z per vertex, 9 numbers per triangle).
export function stlBytes(positions) {
  const tris = Math.floor(positions.length / 9);
  const buf = Buffer.alloc(84 + tris * 50);
  buf.write('Hangar resin part', 0, 'ascii');
  buf.writeUInt32LE(tris, 80);
  let o = 84;
  for (let t = 0; t < tris; t += 1) {
    o += 12; // normal: left at 0, the engine works it out from the winding
    for (let k = 0; k < 9; k += 1) {
      buf.writeFloatLE(positions[t * 9 + k], o);
      o += 4;
    }
    o += 2;
  }
  return buf;
}

// "writing layer 120/986" → 12 (percent of the whole slice, layers are most of the work)
export function progressOf(message) {
  const m = /writing layer (\d+)\/(\d+)/.exec(String(message));
  if (m) return Math.min(99, Math.round(8 + (Number(m[1]) / Number(m[2])) * 91));
  if (/planning supports|planned \d+ supports|reusing/.test(message)) return 5;
  if (/prepared mesh/.test(message)) return 2;
  return null;
}

// The words to show for an engine reply that isn't a success.
function failure(data, status) {
  return data?.error?.message || (data?.type === 'error' && data.message) || `the resin engine answered ${status}`;
}

export class ResinService {
  // pythonOverride(): a python.exe the user chose (Settings), or ''. engines: the EngineHost that runs
  // Hangar's engines (main.js passes its own, so they all stop when Hangar quits).
  constructor({ userData, pythonOverride = () => '', onProgress = () => {}, engines = new EngineHost(), fetch = globalThis.fetch, enginePackage = ENGINE_PACKAGE }) {
    this.root = path.join(userData, 'resin');
    this.pythonOverride = pythonOverride;
    this.onProgress = onProgress;
    this.engines = engines;
    this.fetch = fetch;
    // the engine package to use: the version chosen in Updates (from jET Releases), else integrations.json's pin
    this.pkgOf = typeof enginePackage === 'function' ? enginePackage : () => enginePackage;
    this.running = null; // the python.exe the engine was started with
    this.runningVersion = null; // and its version
    this.calls = new Map(); // kind ('preview' | 'slice' | …) -> AbortController of the call in progress
    this.fetchFailed = new Map(); // engine version -> when to try fetching it again (usablePackage)
    fs.mkdirSync(path.join(this.root, 'jobs'), { recursive: true });
    fs.mkdirSync(path.join(this.root, 'parts'), { recursive: true });
    this.tidy();
  }

  python() {
    const chosen = String(this.pythonOverride() || process.env.HANGAR_PYTHON || '').trim();
    const own = ownPython();
    if (chosen) return { exe: chosen, mine: Boolean(own) && path.resolve(chosen).toLowerCase() === path.resolve(own).toLowerCase() };
    return own ? { exe: own, mine: true } : null;
  }

  get pkg() {
    return this.pkgOf();
  }

  engineDir() {
    const marker = installedExe(this.pkg); // version.txt at the package's top
    return marker ? path.dirname(marker) : null;
  }

  // EZSlicer 0.4 and later ship their engine as a program (Rust), not Python: then no Python is needed.
  nativeExe(dir = this.engineDir()) {
    const exe = dir ? path.join(dir, NATIVE_EXE) : null;
    return exe && fs.existsSync(exe) ? exe : null;
  }

  async status() {
    const base = {
      engine: { name: 'EZSlicer', commit: `v${this.pkg.version}`, version: this.pkg.version, repository: this.pkg.source, installed: Boolean(this.engineDir()) },
      own: { ...PYTHON_RELEASE, dir: pythonDir() },
    };
    if (this.nativeExe()) return { ...base, found: true, native: true };
    const py = this.python();
    if (!py) return { ...base, found: false };
    try {
      const version = await pythonVersion(py.exe);
      if (!recentEnough(version)) return { ...base, found: false, exe: py.exe, error: `${py.exe} is Python ${version}; EZSlicer needs 3.10 or newer.` };
      return { ...base, found: base.engine.installed, exe: py.exe, python: version, mine: py.mine };
    } catch (err) {
      return { ...base, found: false, exe: py.exe, error: err.message };
    }
  }

  // Hangar's Python (unless another one was chosen), then EZSlicer's engine package.
  // The engine package first: a native engine (0.4+) needs nothing else.
  async setup({ fetch, onProgress = () => {} }) {
    const done = await installPackage(this.pkg, { fetch, onProgress });
    if (!this.nativeExe(done?.dir) && !this.python()) await setUpPython({ fetch, onProgress });
    return done;
  }

  // The engine version to run. The one asked for (chosen in Updates, else jET Releases' safe one) when
  // it's on this PC. When it isn't yet (jET Releases moved on), it's fetched here, the same small
  // download the Resin tab's setup makes, so the Printers tab keeps working without a visit to Resin.
  // Meanwhile, and off the network, the newest version already here runs instead. A failed fetch
  // isn't tried again for a few minutes (printer status asks every few seconds).
  async usablePackage() {
    const pkg = this.pkg;
    if (installedExe(pkg)) return pkg;
    const older = this.installedFallback(pkg);
    const fetchIt = () => {
      if (Date.now() < (this.fetchFailed.get(pkg.version) ?? 0)) return null;
      return installPackage(pkg, { fetch: this.fetch }).catch((err) => {
        this.fetchFailed.set(pkg.version, Date.now() + RETRY_FETCH_MS);
        throw err;
      });
    };
    if (older) {
      fetchIt()?.catch(() => {}); // the next call runs the new one once it's here
      return older;
    }
    const pending = fetchIt();
    if (!pending) throw new Error(`EZSlicer’s engine ${pkg.version} isn’t set up on this PC yet, and it couldn’t be fetched a moment ago.`);
    try {
      await pending;
    } catch (err) {
      throw new Error(`EZSlicer’s engine ${pkg.version} isn’t set up on this PC yet (${err.message})`);
    }
    return pkg;
  }

  // The newest other version of the engine set up on this PC (installPackage keeps a few), or null.
  installedFallback(pkg) {
    let names = [];
    try {
      names = fs.readdirSync(pkg.root ?? engineRoot());
    } catch {
      return null;
    }
    return names
      .filter((n) => n.startsWith(`${pkg.name}-`) && n !== `${pkg.name}-${pkg.version}`)
      .map((n) => ({ ...pkg, version: n.slice(pkg.name.length + 1) }))
      .filter((p) => installedExe(p))
      .sort((a, b) => compareRelease(b.version, a.version))[0] ?? null;
  }

  // The engine, started if it isn't running (or was started with another Python or version).
  async engine() {
    const pkg = await this.usablePackage();
    const dir = path.dirname(installedExe(pkg));
    const native = this.nativeExe(dir);
    if (native) {
      if ((this.running && this.running !== native) || (this.runningVersion && this.runningVersion !== pkg.version)) this.engines.stop('ezslicer');
      this.runningVersion = pkg.version;
      this.running = native;
      return this.engines.ensure('ezslicer', { exe: native, args: ['--engine'], cwd: dir, env: {} });
    }
    const py = this.python();
    if (!py) throw new Error('The resin slicer isn’t set up on this PC yet.');
    if ((this.running && this.running !== py.exe) || (this.runningVersion && this.runningVersion !== pkg.version)) this.engines.stop('ezslicer');
    this.runningVersion = pkg.version;
    if (py.mine) tidyPythonPath(py.exe); // the lines older Hangars added (the launcher needs none)
    this.running = py.exe;
    return this.engines.ensure('ezslicer', {
      exe: py.exe,
      // the package's own launcher: it puts its folder on the import path, which an embeddable Python won't
      args: [path.join(dir, 'ezslicer_engine.py'), '--engine'],
      cwd: dir,
      env: { PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1' },
    });
  }

  // One engine call, by the old bridge command's name. Messages before the last are progress; the last
  // is the answer. A newer call of the same kind stops the older one (hanging up stops a preview or slice).
  async run(kind, command, request, { onMessage = () => {} } = {}) {
    const route = ROUTES[command];
    if (!route) throw new Error(`The resin engine has no ${command}.`);
    this.calls.get(kind)?.abort();
    const stop = new AbortController();
    this.calls.set(kind, stop);
    try {
      const e = await this.engine();
      let res;
      try {
        res = await this.fetch(`${e.url}${route.path}`, {
          method: route.method,
          signal: stop.signal,
          headers: {
            Authorization: `Bearer ${e.token}`,
            Accept: route.stream ? 'application/x-ndjson' : 'application/json',
            ...(route.method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
          },
          body: route.method === 'POST' ? JSON.stringify(request ?? {}) : undefined,
        });
      } catch (err) {
        if (stop.signal.aborted) throw canceled();
        throw new Error(`Couldn’t reach the resin engine (${err.message}).`);
      }
      if (!route.stream || !res.ok) {
        const data = await res.json().catch(() => null);
        if (!res.ok || data?.type === 'error') throw new Error(failure(data, res.status));
        return data;
      }
      return await this.readStream(res, stop, onMessage);
    } finally {
      if (this.calls.get(kind) === stop) this.calls.delete(kind);
    }
  }

  async readStream(res, stop, onMessage) {
    const decoder = new TextDecoder();
    const reader = res.body.getReader();
    let buffer = '';
    let last = null;
    const line = (text) => {
      if (!text.trim()) return; // a keep-alive
      let msg;
      try {
        msg = JSON.parse(text);
      } catch {
        return;
      }
      if (msg.type === 'progress' || msg.type === 'support') onMessage(msg);
      else last = msg;
    };
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';
        lines.forEach(line);
      }
    } catch (err) {
      if (stop.signal.aborted) throw canceled();
      throw new Error(`The resin engine stopped answering (${err.message}).`);
    }
    if (buffer) line(buffer);
    if (!last) throw new Error('The resin engine finished without an answer.');
    if (last.type === 'error') throw new Error(last.message ?? failure(last, 200));
    return last;
  }

  cancel(kind) {
    for (const [k, stop] of this.calls) if (!kind || k === kind) stop.abort();
  }

  // parts: [{ name, positions: Float32Array in screen mm }] → model entries for the bridge
  async writeParts(parts) {
    const dir = path.join(this.root, 'parts');
    await fsp.mkdir(dir, { recursive: true });
    const models = [];
    for (const part of parts) {
      const positions = part.positions instanceof Float32Array ? part.positions : Float32Array.from(part.positions);
      const bytes = stlBytes(positions);
      const file = path.join(dir, `${crypto.createHash('sha1').update(bytes).digest('hex')}.stl`);
      if (!fs.existsSync(file)) await fsp.writeFile(file, bytes);
      else await fsp.utimes(file, new Date(), fs.statSync(file).mtime).catch(() => {}); // keep it from being tidied
      // its own supports (per-part supports, EZSlicer 0.6.5), when the plate asks for them
      models.push({ inputPath: file, name: part.name, transform: {}, ...(part.support ? { support: part.support } : {}) });
    }
    return models;
  }

  // The supports EZSlicer would make for these parts, for the 3D view.
  async preview(request) {
    const { parts, ...rest } = request;
    const models = await this.writeParts(parts);
    const supports = [];
    const answer = await this.run('preview', 'preview', { ...rest, models }, {
      onMessage: (m) => {
        if (m.type === 'support') supports.push(m.support);
        this.onProgress({ kind: 'preview', message: m.message ?? '', supports: supports.length });
      },
    });
    return answer;
  }

  async slice(request) {
    const { parts, name = 'plate', ...rest } = request;
    const id = `${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}`;
    const dir = path.join(this.root, 'jobs', id);
    await fsp.mkdir(path.join(dir, 'layers'), { recursive: true });
    const models = await this.writeParts(parts);
    const ext = rest.format === 'goo' ? 'goo' : 'ctb';
    const outputPath = path.join(dir, `plate.${ext}`);
    const started = Date.now();
    const answer = await this.run('slice', 'slice', { ...rest, models, outputPath, previewDir: path.join(dir, 'layers') }, {
      onMessage: (m) => this.onProgress({ kind: 'slice', id, message: m.message ?? '', percent: progressOf(m.message) }),
    }).catch(async (err) => {
      await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
      throw err;
    });
    const job = { id, name, format: ext, file: outputPath, bytes: fs.statSync(outputPath).size, layers: answer.layers, supports: answer.supports, materialMl: answer.materialMl, report: answer.report, seconds: (Date.now() - started) / 1000 };
    await fsp.writeFile(path.join(dir, 'job.json'), JSON.stringify(job, null, 2));
    this.tidy();
    return job;
  }

  job(id) {
    if (!/^[\w-]{10,80}$/.test(String(id))) return null;
    try {
      return JSON.parse(fs.readFileSync(path.join(this.root, 'jobs', id, 'job.json'), 'utf8'));
    } catch {
      return null;
    }
  }

  // layer n (1-based) as a PNG file, for app://hangar/resin-layers/<id>/<n>
  layerFile(id, n) {
    if (!this.job(id) || !/^\d{1,6}$/.test(String(n))) return null;
    const file = path.join(this.root, 'jobs', id, 'layers', `layer_${String(n).padStart(5, '0')}.png`);
    return fs.existsSync(file) ? file : null;
  }

  async saveTo(id, dest) {
    const job = this.job(id);
    if (!job) throw new Error('That slice is gone; slice again.');
    await fsp.copyFile(job.file, dest);
    return dest;
  }

  // keep the newest few jobs, and parts used in the last day
  // ---- plates sent to the printers, for the Printers tab's cards ----
  // <root>/sent/sent.json: [{ printer, name, picture, at }], newest first (SENT_KEPT of them). picture: a
  // PNG beside it, the plate's own preview (plate-picture.js), or null when the file has none. The printer
  // reports the name it was sent under, so its card can show what's printing. Sending a file of the
  // same name to that printer again replaces the entry. Only this PC's sends are known here.
  recordSent({ printerId, name, file }) {
    const dir = path.join(this.root, 'sent');
    fs.mkdirSync(dir, { recursive: true });
    let picture = null;
    try {
      const pic = ctbPicture(fs.readFileSync(file));
      if (pic) {
        picture = `${crypto.randomBytes(6).toString('hex')}.png`;
        fs.writeFileSync(path.join(dir, picture), pngBytes(pic, { clear: backgroundOf(pic) }));
      }
    } catch {
      picture = null;
    }
    const kept = [{ printer: String(printerId), name: String(name), picture, at: new Date().toISOString() },
      ...this.sentList().filter((e) => !(e.printer === String(printerId) && e.name === String(name)))].slice(0, SENT_KEPT);
    fs.writeFileSync(path.join(dir, 'sent.json'), JSON.stringify(kept, null, 2));
    const listed = new Set(kept.map((e) => e.picture).filter(Boolean));
    for (const f of fs.readdirSync(dir)) if (f.endsWith('.png') && !listed.has(f)) fs.rmSync(path.join(dir, f), { force: true });
  }

  sentList() {
    try {
      const list = JSON.parse(fs.readFileSync(path.join(this.root, 'sent', 'sent.json'), 'utf8'));
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }

  // The picture of the plate this PC sent to that printer under that name (a PNG data URL), or null.
  sentPicture(printerId, name) {
    const entry = this.sentList().find((e) => e.printer === String(printerId) && e.name === String(name));
    if (!entry?.picture) return null;
    try {
      return `data:image/png;base64,${fs.readFileSync(path.join(this.root, 'sent', entry.picture)).toString('base64')}`;
    } catch {
      return null;
    }
  }

  tidy() {
    try {
      const jobs = fs.readdirSync(path.join(this.root, 'jobs')).sort();
      for (const old of jobs.slice(0, Math.max(0, jobs.length - JOBS_KEPT))) fs.rmSync(path.join(this.root, 'jobs', old), { recursive: true, force: true });
      const parts = path.join(this.root, 'parts');
      for (const name of fs.readdirSync(parts)) {
        const file = path.join(parts, name);
        if (Date.now() - fs.statSync(file).atimeMs > PARTS_KEPT_MS && Date.now() - fs.statSync(file).mtimeMs > PARTS_KEPT_MS) fs.rmSync(file, { force: true });
      }
    } catch {
      // tidying is a convenience
    }
  }
}
